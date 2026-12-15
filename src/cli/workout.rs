//! 在线预览、运动时刻与确认流程。

use super::{account, terminal::exit_code_for};

use windlane::api::flow;

pub(super) fn preview(dist_km: f64, dur_min: f64) {
    let client = account::require_session(
        "未登录：先通过 Web 控制台登录一次（会话存在 $HOME/.pace-forge/session.json）",
    );

    // 中心点必须从真实围栏反推。
    //
    // CLI 原来走 RunParams::default()，center 是 (0.0, 0.0)——赤道的几内亚湾。
    // 围栏选择按「最近」兜底，会选中 2677 公里外的学校，再交给
    // route_through_in_order 就算出 7640 公里、152 万个点的鬼轨迹。
    // 有 PACE_CENTER_LAT/LNG 锚点用锚点；学校没配围栏又没锚点时报可操作的错误，
    // 不再对空数组取 [0]（issue #36）。
    let (clat, clng) = match windlane::api::fence::fetch_center(&client) {
        Ok(c) => c,
        Err(e) => {
            eprintln!("拿不到围栏中心点，无法规划轨迹: {e}");
            std::process::exit(exit_code_for(&e));
        }
    };
    println!("围栏中心: ({clat:.5}, {clng:.5})");

    let p = flow::RunParams {
        center_lat: clat,
        center_lng: clng,
        distance_m: dist_km * 1000.0,
        duration_sec: super::args::duration_seconds(dur_min),
        prefer_stadium: windlane::config::global().run.prefer_stadium,
        ..Default::default()
    };

    println!("预演：{dist_km:.1} km / {dur_min:.0} 分钟（不发任何写请求）\n");
    let mut log = |s: &str| println!("{s}");
    match flow::dry_run(&client, &p, &mut log) {
        Ok(o) => {
            println!("\n=== 完成 ===");
            println!("  规划点数    {}", o.track_points);
            println!("  实际里程    {:.1} m", o.actual_length_m);
            println!("  总步数      {}", o.total_steps);
            println!("  平均步频    {:.1} 步/分", o.avg_cadence);
            println!("  自检        {}", o.report.summary());
            println!(
                "  已提交      {}",
                if o.submitted {
                    "是"
                } else {
                    "否（预演）"
                }
            );
        }
        Err(e) => {
            eprintln!("\n预演失败: {e}");
            std::process::exit(exit_code_for(&e));
        }
    }
}

/// 通用提交：`start_at` 为 `None` 表示补一条**刚跑完**的记录
///（结束时刻 = 服务器现在，起跑时刻倒推一整个时长）。
///
/// `free_sport`：`Some(4)` 户外跑（= 自由跑，App 同一类）——不拉围栏/打卡点、
/// 报文省略 fivePointJson（neko 实测映射）；`None` 保持原来的刷跑行为。
pub(super) fn run_with_start(
    dist_km: f64,
    dur_min: f64,
    start_at: Option<i64>,
    yes: bool,
    free_sport: Option<i32>,
) {
    let client = account::client();

    // 中心点同样必须从真实围栏反推，不能用默认的 (0,0)。
    // PACE_CENTER_LAT / PACE_CENTER_LNG 显式给了锚点就优先用（自由跑换城市跑、
    // 或学校没配围栏时用）；否则拉围栏取中心。空围栏无锚点不 panic（issue #36）。
    let (clat, clng) = match windlane::api::fence::fetch_center(&client) {
        Ok(c) => c,
        Err(e) => {
            if free_sport.is_some() {
                eprintln!(
                    "自由跑拿不到围栏中心（{e}）：请设 PACE_CENTER_LAT / PACE_CENTER_LNG 指定锚点"
                );
            } else {
                eprintln!("拿不到围栏中心点，无法规划轨迹: {e}");
            }
            std::process::exit(1);
        }
    };

    let cfg = windlane::config::global();
    let p = flow::RunParams {
        center_lat: clat,
        center_lng: clng,
        distance_m: dist_km * 1000.0,
        duration_sec: super::args::duration_seconds(dur_min),
        start_at_ms: start_at,
        custom_path: None,
        sport_type: free_sport.unwrap_or(1),
        free_run: free_sport.is_some(),
        // 户外跑没有服务端时间窗口；记分跑(runMode=1)有，脚本跑容易被 11016 挡掉。
        // 自由跑固定 runMode=2（neko 实测 0/2~6 服务端都当自由跑，无时段限制）。
        run_mode: if free_sport.is_some() {
            2
        } else {
            cfg.run.run_mode
        },
        sample_step_m: cfg.run.step_m,
        prefer_stadium: cfg.run.prefer_stadium,
        ..Default::default()
    };

    let mode_label = match free_sport {
        Some(_) => "户外跑",
        _ => "刷跑",
    };
    println!("{mode_label}：{dist_km:.1} km / {dur_min:.0} 分钟\n");
    let mut log = |s: &str| println!("{s}");
    let mut confirm = |o: &flow::RunOutcome| -> bool {
        println!();
        println!("=== 待提交 ===");
        println!("  轨迹点   {}", o.track.len());
        println!("  里程     {:.1} m", o.actual_length_m);
        println!("  步数     {}", o.total_steps);
        println!("  步频     {:.1} 步/分", o.avg_cadence);
        println!("  自检     {}", o.report.summary());
        if yes {
            println!("  （-y 已跳过确认）");
            return true;
        }
        println!();
        super::terminal::confirm()
    };

    match flow::run_full(&client, &p, &mut log, &mut confirm) {
        Ok(o) => {
            if o.submitted {
                println!("\n✅ 提交成功，记录 id={:?}", o.record_id);
                println!("   {} 秒内不要再跑", flow::SILENCE_SEC);
                // 提交成功 ≠ 安全：服务端是**事后回扫**判定的（上游 issue #51 实测
                // windlane 生成的记录提交时六项全绿，4~7 天后仍被判 isCheat=1、
                // 申诉通道关闭；同账号真机记录一条都没被标）。这里把复查办法直接
                // 印出来，免得过几天发现被判违规却不知道从哪查。
                if let Some(rrid) = o.record_id {
                    println!(
                        "   ⚠ 事后复查：4 天后跑 `windlane records 1` 看记录 {rrid} 还在不在，"
                    );
                    println!("     或 `windlane cheat` 看违规条数（被回扫了会 +1，申诉也会关掉）");
                }
            } else {
                println!("\n已取消");
            }
        }
        Err(e) => {
            eprintln!("\n失败: {e}");
            std::process::exit(exit_code_for(&e));
        }
    }
}

fn show_plan(st: windlane::api::start_time::StartTime, dur_min: f64) {
    let dur_s = super::args::duration_seconds(dur_min);
    println!(
        "开始 {}",
        windlane::api::start_time::format_ms(
            st.ms,
            windlane::api::start_time::default_tz_offset_min()
        )
    );
    println!(
        "结束 {}",
        windlane::api::start_time::format_ms(
            st.stop_ms(dur_s),
            windlane::api::start_time::default_tz_offset_min()
        )
    );
    if st.clamped {
        println!("注意：原时刻会让结束时间落在未来，已自动提前");
    }
}

pub(super) fn at(hhmm: &str, days: i64, dist_km: f64, dur_min: f64, yes: bool) {
    use windlane::api::start_time as st_mod;
    let (h, m) = match st_mod::parse_hhmm(hhmm) {
        Ok(v) => v,
        Err(e) => {
            eprintln!("{e}");
            std::process::exit(exit_code_for(&e));
        }
    };
    let now = windlane::crypto::envelope::now_ms();
    let dur_s = super::args::duration_seconds(dur_min);
    let st = match st_mod::specified(now, days, h, m, dur_s) {
        Ok(v) => v,
        Err(e) => {
            eprintln!("{e}");
            std::process::exit(exit_code_for(&e));
        }
    };
    show_plan(st, dur_min);
    run_with_start(dist_km, dur_min, Some(st.ms), yes, None);
}

pub(super) fn ago(mins: i64, dist_km: f64, dur_min: f64, yes: bool) {
    use windlane::api::start_time as st_mod;
    let now = windlane::crypto::envelope::now_ms();
    let dur_s = super::args::duration_seconds(dur_min);
    let st = match st_mod::ago(now, mins, dur_s) {
        Ok(v) => v,
        Err(e) => {
            eprintln!("{e}");
            std::process::exit(exit_code_for(&e));
        }
    };
    show_plan(st, dur_min);
    run_with_start(dist_km, dur_min, Some(st.ms), yes, None);
}

pub(super) fn random(days: i64, dist_km: f64, dur_min: f64, yes: bool) {
    use rand::RngExt;
    use windlane::api::start_time as st_mod;
    let now = windlane::crypto::envelope::now_ms();
    let dur_s = super::args::duration_seconds(dur_min);
    let r: f64 = rand::rng().random();
    let st = match st_mod::random_in_day(now, days, dur_s, r) {
        Ok(v) => v,
        Err(e) => {
            eprintln!("{e}");
            std::process::exit(exit_code_for(&e));
        }
    };
    show_plan(st, dur_min);
    run_with_start(dist_km, dur_min, Some(st.ms), yes, None);
}
