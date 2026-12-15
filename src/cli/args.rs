//! 将 CLI 参数转换为命令。这里不读取会话、不访问网络，解析失败由入口统一处理。

use windlane::api::audit::parse_tracks_args;

pub(super) fn take_config_path(args: &mut Vec<String>) -> Result<Option<String>, String> {
    let Some(index) = args.iter().position(|item| item == "--config") else {
        return Ok(None);
    };
    if args
        .get(index + 1)
        .is_none_or(|path| path.starts_with("--"))
    {
        return Err("参数错误：--config 后面要跟一个配置文件路径".into());
    }
    Ok(args.drain(index..=index + 1).nth(1))
}

// 登录参数通过借用传递，不为整条命令派生 Debug，避免误输出密码。
pub(super) enum Command<'a> {
    Desktop,
    Web(&'a str),
    Help,
    Version,
    Devices,
    Login(&'a str, &'a str),
    Logout,
    Relogin,
    Semester,
    Record(i64),
    Review(u32),
    Status,
    Export {
        count: u32,
        path: &'a str,
        force: bool,
    },
    Crosscheck(Option<&'a str>),
    Audit {
        path: Option<&'a str>,
        suggest: bool,
    },
    Tracks {
        path: Option<String>,
        top: Option<usize>,
    },
    Check(Measures),
    Preview(Measures),
    Stadium {
        laps: f64,
        lane: u8,
    },
    Run {
        measures: Measures,
        outdoor: bool,
        yes: bool,
    },
    At {
        time: &'a str,
        days: i64,
        measures: Measures,
        yes: bool,
    },
    Ago {
        minutes: i64,
        measures: Measures,
        yes: bool,
    },
    Random {
        days: i64,
        measures: Measures,
        yes: bool,
    },
    Activities,
    Activity {
        sport: i64,
        score: i64,
        minutes: bool,
        days: Option<i64>,
        yes: bool,
    },
    ActivityRecords {
        sport: i64,
        count: i64,
    },
}

pub(super) struct Measures {
    pub km: f64,
    pub minutes: f64,
}

fn decimal(raw: Option<&String>, default: f64, name: &str) -> Result<f64, String> {
    let Some(text) = raw else { return Ok(default) };
    text.parse::<f64>()
        .ok()
        .filter(|v| v.is_finite())
        .ok_or_else(|| format!("参数错误：{name} 「{text}」不是有效数字"))
}

fn integer(raw: Option<&String>, default: i64, name: &str) -> Result<i64, String> {
    raw.map_or(Ok(default), |text| {
        text.parse()
            .map_err(|_| format!("参数错误：{name} 「{text}」不是整数"))
    })
}

fn days(args: &[String]) -> Result<Option<i64>, String> {
    let Some(i) = args.iter().position(|a| a == "--days") else {
        return Ok(None);
    };
    let raw = args.get(i + 1).ok_or("参数错误：--days 后面要跟一个整数")?;
    raw.parse()
        .map(Some)
        .map_err(|_| format!("参数错误：--days 的值「{raw}」不是整数"))
}

#[expect(
    clippy::cast_possible_truncation,
    reason = "命令行分钟数先四舍五入，再转成整数秒"
)]
pub(super) fn duration_seconds(minutes: f64) -> i64 {
    (minutes * 60.0).round() as i64
}

#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "沿用命令行的道次窄化方式，道次范围仍由场地模块处理"
)]
fn lane(raw: Option<&String>) -> Result<u8, String> {
    Ok(integer(raw, 1, "道次")? as u8)
}

impl Measures {
    fn parse(args: &[String], offset: usize) -> Result<Self, String> {
        Ok(Self {
            km: decimal(args.get(offset), 2.0, "距离(km)")?,
            minutes: decimal(args.get(offset + 1), 12.0, "时长(min)")?,
        })
    }

    fn checked(args: &[String], offset: usize) -> Result<Self, String> {
        let values = Self::parse(args, offset)?;
        if !(0.0..=42.0).contains(&values.km) {
            return Err(format!(
                "参数错误：距离要在 0~42 公里之间，收到 {}",
                values.km
            ));
        }
        if !(0.0..=120.0).contains(&values.minutes) {
            return Err(format!(
                "参数错误：时长要在 0~120 分钟之间，收到 {}",
                values.minutes
            ));
        }
        Ok(values)
    }
}

fn export(args: &[String]) -> Result<Command<'_>, String> {
    let mut positional = args
        .iter()
        .map(String::as_str)
        .filter(|arg| !arg.starts_with("--"));
    let count = positional.next();
    let path = positional.next().unwrap_or("records.json");
    if positional.next().is_some() {
        return Err("参数过多：export-records [N] [out.json] [--force]".into());
    }
    let count = count.map_or(Ok(20), |s| {
        s.parse::<u32>()
            .map_err(|_| format!("条数不是整数：「{s}」"))
    })?;
    if !(1..=100).contains(&count) {
        return Err(format!("条数必须在 1..100 之间，收到 {count}"));
    }
    Ok(Command::Export {
        count,
        path,
        force: args.iter().any(|a| a == "--force"),
    })
}

pub(super) fn parse(raw: &[String]) -> Result<Command<'_>, String> {
    let Some((verb, args)) = raw.split_first() else {
        return Ok(Command::Desktop);
    };
    let first = args.first().map(String::as_str);
    let yes = args
        .iter()
        .any(|arg| matches!(arg.as_str(), "-y" | "--yes"));

    Ok(match verb.as_str() {
        "web" => Command::Web(first.unwrap_or("127.0.0.1:9999")),
        "version" | "-V" | "--version" => Command::Version,
        "help" | "-h" | "--help" => Command::Help,
        "devices" => Command::Devices,
        "login" => {
            let username = first.unwrap_or_default();
            let password = args.get(1).map_or("", String::as_str);
            if username.is_empty() || password.is_empty() {
                return Err("用法: windlane login <手机号> <密码>".into());
            }
            Command::Login(username, password)
        }
        "logout" => Command::Logout,
        "relogin" => Command::Relogin,
        "semester" => Command::Semester,
        "cheat" => Command::Status,
        "record" => {
            let id = integer(args.first(), 0, "记录id")?;
            if id <= 0 {
                return Err("用法: windlane record <rrid>".into());
            }
            Command::Record(id)
        }
        "review" => Command::Review(first.and_then(|n| n.parse().ok()).unwrap_or(10)),
        "export-records" => export(args)?,
        "crosscheck" => Command::Crosscheck(first),
        "audit" | "suggest" => Command::Audit {
            path: first,
            suggest: verb == "suggest",
        },
        "tracks" => {
            let (path, top) = parse_tracks_args(args)
                .map_err(|e| format!("{e}\n用法: windlane tracks <records.json> [--top N]"))?;
            Command::Tracks { path, top }
        }
        "check" => Command::Check(Measures::checked(args, 0)?),
        "dry" => Command::Preview(Measures::checked(args, 0)?),
        "stadium" => Command::Stadium {
            laps: decimal(args.first(), 5.0, "圈数")?,
            lane: lane(args.get(1))?,
        },
        "run" | "run-free" => Command::Run {
            measures: Measures::checked(args, 0)?,
            outdoor: verb == "run-free",
            yes,
        },
        "at" => Command::At {
            time: first.unwrap_or_default(),
            measures: Measures::checked(args, 1)?,
            days: days(args)?.unwrap_or(0),
            yes,
        },
        "ago" => Command::Ago {
            minutes: integer(args.first(), 60, "分钟数")?,
            measures: Measures::checked(args, 1)?,
            yes,
        },
        "rand" => Command::Random {
            // 兼容已有命令的检查顺序，时刻与范围校验由原处理函数负责。
            measures: Measures::parse(args, 0)?,
            days: days(args)?.unwrap_or(0),
            yes,
        },
        "ai-list" => Command::Activities,
        "ai" => Command::Activity {
            sport: integer(args.first(), 0, "项目id")?,
            score: integer(args.get(1), 0, "成绩(次数或分钟)")?,
            minutes: args.iter().any(|arg| arg == "--minutes"),
            days: days(args)?,
            yes,
        },
        "ai-records" => Command::ActivityRecords {
            sport: integer(args.first(), 0, "项目id")?,
            count: integer(args.get(1), 20, "条数")?,
        },
        other => return Err(format!("未知命令: {other}\n用 `windlane help` 查看用法")),
    })
}

#[cfg(test)]
mod tests {
    use super::{Command, Measures, parse, take_config_path};

    fn args(line: &str) -> Vec<String> {
        line.split_whitespace().map(str::to_owned).collect()
    }

    #[test]
    fn desktop_and_explicit_web_are_distinct() {
        assert!(matches!(parse(&[]), Ok(Command::Desktop)));
        assert!(matches!(
            parse(&args("web")),
            Ok(Command::Web("127.0.0.1:9999"))
        ));
        assert!(matches!(
            parse(&args("web localhost:8123")),
            Ok(Command::Web("localhost:8123"))
        ));
    }

    #[test]
    fn config_may_appear_anywhere_without_shifting_operands() {
        for line in [
            "--config local.toml check 3 19",
            "check --config local.toml 3 19",
            "check 3 19 --config local.toml",
        ] {
            let mut input = args(line);
            assert_eq!(
                take_config_path(&mut input),
                Ok(Some("local.toml".to_owned()))
            );
            assert!(matches!(
                parse(&input),
                Ok(Command::Check(Measures {
                    km: 3.0,
                    minutes: 19.0
                }))
            ));
        }
        assert!(take_config_path(&mut args("web --config --help")).is_err());
    }

    #[test]
    fn numeric_defaults_apply_only_to_absent_operands() {
        assert!(matches!(
            parse(&args("check")),
            Ok(Command::Check(Measures {
                km: 2.0,
                minutes: 12.0
            }))
        ));
        for line in [
            "check NaN",
            "check -1",
            "check 43",
            "dry 2 121",
            "check 2 x",
            "record 0",
            "tracks x --top",
            "login",
            "unknown",
        ] {
            assert!(parse(&args(line)).is_err(), "{line}");
        }
    }

    #[test]
    fn export_limits_and_overwrite_choice_are_applied_before_io() {
        assert!(matches!(
            parse(&args("export-records")),
            Ok(Command::Export {
                count: 20,
                path: "records.json",
                force: false
            })
        ));
        assert!(matches!(
            parse(&args("export-records --force 8 saved.json")),
            Ok(Command::Export {
                count: 8,
                path: "saved.json",
                force: true
            })
        ));
        for line in [
            "export-records 0",
            "export-records 101",
            "export-records many",
            "export-records 4 a b",
        ] {
            assert!(parse(&args(line)).is_err(), "{line}");
        }
    }
}
