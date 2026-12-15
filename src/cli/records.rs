//! 读取已登录账号的记录和学期信息。

use super::{account, terminal::exit_code_for};

use windlane::api::records;

pub(super) fn detail(rrid: i64) {
    let client = account::client();
    match records::get_record(&client, rrid) {
        Ok(v) => println!("{}", serde_json::to_string_pretty(&v).unwrap_or_default()),
        Err(e) => {
            eprintln!("回读失败: {e}");
            std::process::exit(exit_code_for(&e));
        }
    }
}

/// 逐条查审核状态：列表接口不返回 `status`，只能一条条拉详情。
///
/// 起因很具体：一条记录提交后**第 3 天**才被驳回（`APP 参数数据异常 201`），
/// 而列表接口里所有记录看起来都是「正常」。不逐条拉详情，根本不知道哪条被
/// 标记、违规计数有没有涨。
pub(super) fn review(n: u32) {
    let c = account::client();
    let list = match records::list_records(&c, 1, n, 0) {
        Ok(v) => v,
        Err(e) => {
            eprintln!("拉取记录失败: {e}");
            std::process::exit(exit_code_for(&e));
        }
    };
    let rows = list
        .get("records")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    println!("审核状态（最近 {} 条，只读）\n", rows.len());
    println!(
        "{:>14} {:>7} {:>8} {:>6}  备注",
        "rrid", "状态", "里程(m)", "申诉"
    );
    let mut flagged = 0;
    for r in &rows {
        let rrid = r
            .get("rrid")
            .and_then(serde_json::Value::as_i64)
            .unwrap_or(0);
        let dis = r
            .get("totalDis")
            .and_then(serde_json::Value::as_f64)
            .unwrap_or(0.0);
        let Ok(d) = records::get_record(&c, rrid) else {
            continue;
        };
        let status = d
            .get("status")
            .and_then(serde_json::Value::as_i64)
            .unwrap_or(-1);
        let cheat = d
            .get("isCheat")
            .and_then(serde_json::Value::as_i64)
            .unwrap_or(0);
        let appeal = d
            .get("appealStatus")
            .and_then(serde_json::Value::as_i64)
            .unwrap_or(-1);
        let info: String = d
            .get("statusInfo")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .chars()
            .take(26)
            .collect();
        let flag = if status == 0 && cheat == 0 {
            "正常"
        } else {
            flagged += 1;
            "可疑"
        };
        println!("{rrid:>14} {flag:>7} {dis:>8.0} {appeal:>6}  {info}");
    }
    println!();
    if flagged == 0 {
        println!("没有发现被标记的记录。");
    } else {
        println!("⚠ {flagged} 条被标记：审核是跑批的，提交成功不等于安全，隔几天再看一次。");
    }
}

/// 违规名单自查。提交成功不代表没被标记——跑批判定是事后做的。
pub(super) fn status() {
    use windlane::api::cheat::Status;
    let client = account::client();
    let mut last = String::new();
    match windlane::api::cheat::query(&client, 1, &mut |l| {
        last = l.to_string();
    }) {
        Ok(report) => {
            println!("{last}");
            // 「未知」不能报成「清白」——退出码区分开，脚本里才判得对。
            match report.status() {
                Status::Flagged => std::process::exit(2),
                Status::Unknown | Status::Stale => std::process::exit(3),
                Status::NoRecord => {}
            }
        }
        Err(e) => {
            eprintln!("查询失败: {e}");
            std::process::exit(exit_code_for(&e));
        }
    }
}

pub(super) fn semester() {
    use windlane::api::semester;
    let client = account::client();

    let goal = semester::fetch_goal(&client, 1);
    match semester::fetch_summary(&client) {
        Ok(sm) => {
            println!("{}", sm.summary());
            println!("  有效比例 {:.1}%", sm.valid_ratio() * 100.0);
            // 实测（goalMethod=2 的学校）：里程正常返回，次数两项服务端自己给 0——
            // 它按里程考核，不统计次数。不说明的话看起来像没查到。
            let by_distance = goal.as_ref().is_ok_and(|g| g.goal_method == 2);
            if by_distance && sm.semester_count == 0 && sm.semester_valid_count == 0 {
                println!("  · 本校按里程考核，服务端不统计次数（上面的 0 次不是查询失败）");
                // 服务端不给，就按记录列表自己数：每条带 validDis/sportType，
                // 按学期起止筛一遍即可（不做日上限假设，次数不受上限影响）。
                if let Ok(g) = goal.as_ref()
                    && g.begin_ms > 0
                {
                    match semester::derived_count(&client, g.begin_ms, g.end_ms) {
                        Ok((runs, days)) => println!(
                            "  · 本地按记录反算：{runs} 次计分跑分布在 {days} 天（仅供参考）"
                        ),
                        Err(e) => println!("  · 本地反算失败：{e}"),
                    }
                }
            }
        }
        Err(e) => {
            eprintln!("查学期汇总失败: {e}");
            std::process::exit(exit_code_for(&e));
        }
    }

    match goal {
        Ok(g) => {
            let now = windlane::crypto::envelope::now_ms();
            if !g.in_term(now) {
                println!("⚠ 当前不在学期内");
            }
            if g.target_dis > 0.0 {
                println!(
                    "学期目标 {:.1}km / {} 次，还剩 {} 天",
                    g.target_dis / 1000.0,
                    g.target_count,
                    g.days_left(now)
                );
            } else if g.days_left(now) >= 0 {
                println!(
                    "· 服务端没有下发学期目标里程（semesterGoal=0），学期还剩 {} 天",
                    g.days_left(now)
                );
            } else {
                println!("· 未取到学期目标");
            }
        }
        Err(e) => eprintln!("查学期目标失败: {e}"),
    }
}
