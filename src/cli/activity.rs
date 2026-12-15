//! 运动项目和记录。

use super::{account, terminal::exit_code_for};

pub(super) fn list() {
    use windlane::api::ai;
    let client = account::client();
    match ai::fetch_list(&client) {
        Ok(list) => {
            println!("AI 运动项目（{} 个）：", list.len());
            for s in &list {
                println!("  {:>3}  {}", s.id, s.name);
            }
        }
        Err(e) => {
            eprintln!("拉项目列表失败: {e}");
            std::process::exit(exit_code_for(&e));
        }
    }
}

pub(super) fn submit(sport: i64, score: i64, minutes: bool, days: Option<i64>, yes: bool) {
    use windlane::api::ai::{self, AiMode};
    if sport <= 0 || score <= 0 {
        eprintln!(
            "用法: windlane ai <项目id> <成绩> [--minutes] [--days N] [-y]\n先用 ai-list 查项目 id"
        );
        std::process::exit(2);
    }
    let client = account::client();
    let mode = if minutes {
        AiMode::Minutes(score)
    } else {
        AiMode::Count(score)
    };
    let info = ai::fetch_info(&client, sport);
    let name = ai::fetch_list(&client)
        .ok()
        .and_then(|l| l.into_iter().find(|s| s.id == sport).map(|s| s.name))
        .unwrap_or_else(|| format!("项目{sport}"));
    let kind = if info.sport_type == 2 {
        "计时类"
    } else {
        "计次类"
    };
    let score_txt = if minutes {
        format!("{score} 分钟")
    } else {
        format!("{score} 个")
    };

    // 补签：N 天前 7-20 点随机时刻（与 rand 补跑同一套时间合同）。
    let at = match days {
        Some(d) => {
            use rand::RngExt;
            use windlane::api::start_time as st_mod;
            let now = windlane::crypto::envelope::now_ms();
            #[expect(
                clippy::cast_precision_loss,
                clippy::cast_possible_truncation,
                reason = "沿用项目次数折算时长的浮点取整顺序"
            )]
            let dur_s = if minutes {
                score * 60
            } else {
                ((score as f64 / 90.0) * 60.0) as i64
            }
            .max(30);
            let r: f64 = rand::rng().random();
            match st_mod::random_in_day(now, d, dur_s, r) {
                Ok(st) => Some(st.ms),
                Err(e) => {
                    eprintln!("{e}");
                    std::process::exit(exit_code_for(&e));
                }
            }
        }
        None => None,
    };
    let when = match at {
        Some(ms) => windlane::api::start_time::format_ms(
            ms,
            windlane::api::start_time::default_tz_offset_min(),
        ),
        None => "现在（刚练完）".to_string(),
    };
    println!("AI 运动：{name}（{kind}）{score_txt}，时间 {when}");
    if !yes && !super::terminal::confirm() {
        println!("已取消");
        return;
    }
    match ai::upload(&client, sport, mode, at) {
        Ok(v) => println!("✅ 提交成功：{}", v.get("data").unwrap_or(&v)),
        Err(e) => {
            eprintln!("提交失败: {e}");
            std::process::exit(exit_code_for(&e));
        }
    }
}

pub(super) fn records(sport: i64, n: i64) {
    use windlane::api::ai;
    if sport <= 0 {
        eprintln!("用法: windlane ai-records <项目id> [条数]");
        std::process::exit(2);
    }
    let client = account::client();
    match ai::fetch_records(&client, sport, n.max(1)) {
        Ok(data) => {
            let tz = windlane::api::start_time::default_tz_offset_min();
            let fmt = |ms: i64| windlane::api::start_time::format_ms(ms, tz);
            let groups = data
                .get("list")
                .and_then(|x| x.as_array())
                .cloned()
                .unwrap_or_default();
            if groups.is_empty() {
                println!("该项目暂无记录");
                return;
            }
            for g in &groups {
                let day = g
                    .get("scoreDate")
                    .and_then(serde_json::Value::as_i64)
                    .unwrap_or(0);
                println!(
                    "{}（{} 次）",
                    fmt(day),
                    g.get("frequency")
                        .and_then(serde_json::Value::as_i64)
                        .unwrap_or(0)
                );
                for r in g
                    .get("recordInfos")
                    .and_then(|x| x.as_array())
                    .cloned()
                    .unwrap_or_default()
                {
                    println!(
                        "  #{} {}  score={}  用时={}s  status={}",
                        r.get("id").and_then(serde_json::Value::as_i64).unwrap_or(0),
                        r.get("name").and_then(|x| x.as_str()).unwrap_or(""),
                        r.get("score")
                            .map(std::string::ToString::to_string)
                            .unwrap_or_default(),
                        r.get("timeConsume")
                            .and_then(serde_json::Value::as_i64)
                            .unwrap_or(0)
                            / 1000,
                        r.get("status")
                            .and_then(serde_json::Value::as_i64)
                            .unwrap_or(0),
                    );
                }
            }
        }
        Err(e) => {
            eprintln!("拉记录失败: {e}");
            std::process::exit(exit_code_for(&e));
        }
    }
}
