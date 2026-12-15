//! 离线轨迹检查与场地参数。

/// 完全离线的轨迹体检：不登录、不联网，只看本地合成的数据像不像真跑。
pub(super) fn check(dist_km: f64, dur_min: f64) {
    use windlane::track::{
        KinParams, SimParams, StadiumSpec,
        detect::{PointRule, inspect},
        simulate,
    };

    let total_m = dist_km * 1000.0;
    let total_sec = super::args::duration_seconds(dur_min);
    let start_ms = windlane::crypto::envelope::now_ms();

    println!("离线体检：{dist_km:.1} km / {dur_min:.0} 分钟");
    println!("（不登录、不发请求，只验证本地合成数据）\n");

    // 用操场轨迹，几何确定，便于看点位间距
    let spec = StadiumSpec::new(30.5, 104.0).with_lane(1);
    let lap = windlane::track::lap_length(1);
    let laps = (total_m / lap).max(0.5);
    let xy = windlane::track::stadium_track(&spec, laps, 5.0);
    println!("  轨迹点      {}", xy.len());
    println!("  绕圈        {laps:.2} 圈（单圈 {lap:.1} m）");

    // 上报采样：等时间 5 秒（与 `flow::dry_run` 同一条路径）
    let times =
        windlane::track::sample_times(total_sec, start_ms, windlane::track::SAMPLE_INTERVAL_SEC);
    let track_points = windlane::track::sample_by_time(
        &xy,
        &times,
        start_ms.cast_unsigned(),
        &KinParams::default(),
        1.0,
        8.0,
        &[],
        &[],
    );
    #[expect(clippy::cast_possible_truncation, reason = "轨迹实测值按米取整后使用")]
    let real_len = windlane::track::geo::path_length(
        &track_points
            .iter()
            .map(|q| (q.lat, q.lon))
            .collect::<Vec<_>>(),
    )
    .round() as i64;
    let cad = windlane::track::cadence_stats(&track_points);
    println!(
        "  上报节奏    {} 点 / {:.2}s {:.1}m 一点（真机 {:.2}s {:.1}m）",
        cad.points,
        cad.mean_dt_sec,
        cad.mean_dd_m,
        windlane::track::REAL_MEAN_INTERVAL_SEC,
        14.9,
    );
    let pts3: Vec<(f64, f64, i64)> = track_points
        .iter()
        .map(|q| (q.lat, q.lon, q.time_ms))
        .collect();

    // 合成
    #[expect(
        clippy::cast_precision_loss,
        reason = "离线体检使用公里级路线，整米数可精确表示"
    )]
    let sp = SimParams {
        total_distance_m: real_len as f64,
        total_sec,
        start_ms,
        seed: start_ms.cast_unsigned(),
        ..Default::default()
    };
    let sim = match simulate(&pts3, &sp) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("合成失败: {e}");
            return;
        }
    };

    println!("  实际里程    {real_len:.1} m");
    print_motion_summary(&sim);

    // 反检测体检
    let rep = inspect(
        &pts3.iter().map(|(a, b, _)| (*a, *b)).collect::<Vec<_>>(),
        &sim.speed_buckets,
        PointRule::default(),
        start_ms + windlane::track::startup_sec(total_sec) * 1000,
    );
    println!("\n=== 点位体检（模拟 7.4.01 本地规则）===");
    println!("  {}", rep.summary());
    for line in rep.lines().iter().take(8) {
        println!("  · {line}");
    }
    println!(
        "\n  判定: {}",
        if rep.blocked() {
            "✗ 会被判异常"
        } else {
            "✓ 通过"
        }
    );

    // 分桶统计
    let caps: Vec<f64> = sim.speed_buckets.iter().map(|b| b.distance).collect();
    print_bucket_summary(&caps);
}

pub(super) fn print_motion_summary(sim: &windlane::track::SimResult) {
    println!("  总步数      {}", sim.total_steps);
    println!("  平均步频    {:.1} 步/分", sim.avg_cadence);
    if let Some(total) = sim.motion.last() {
        println!("  模拟里程    {:.2} m", total.distance_m);
        println!(
            "  平均步长    {:.1} 厘米/步",
            total.distance_m * 100.0 / total.steps
        );
        println!(
            "  平均速度    {:.2} m/s",
            total.distance_m / total.elapsed_s
        );
    }
}

fn print_bucket_summary(caps: &[f64]) {
    if !caps.is_empty() {
        let mx = caps.iter().copied().fold(f64::MIN, f64::max);
        let mn = caps.iter().copied().fold(f64::MAX, f64::min);
        #[expect(clippy::cast_precision_loss, reason = "最多两小时的采样桶数小于 2^53")]
        let avg = caps.iter().sum::<f64>() / caps.len() as f64;
        println!(
            "  分桶        {} 个，{:.1}~{:.1} m（均值 {:.1}）",
            caps.len(),
            mn,
            mx,
            avg
        );
    }
}

pub(super) fn stadium(laps: f64, lane: u8) {
    use windlane::track::{StadiumSpec, arc_and_curvature, lap_length, path_length, stadium_track};

    let spec = StadiumSpec::new(30.5, 104.0).with_lane(lane);
    let pts = stadium_track(&spec, laps, 5.0);
    let len = path_length(&pts);
    let (_, k) = arc_and_curvature(&pts);
    let max_k = k.iter().copied().fold(0.0f64, f64::max);

    println!("操场第 {lane} 道");
    println!("  单圈      {:.2} m", lap_length(lane));
    println!("  {laps:.1} 圈      {len:.1} m");
    println!("  采样点    {}", pts.len());
    println!(
        "  最大曲率  {max_k:.5} /m（理论 {:.5}）",
        1.0 / (36.5 + 0.3 + 1.22 * (f64::from(lane) - 1.0))
    );
    println!();
    println!(
        "建议：{:.0}m 跑 {:.0} 秒（配速 {:.2} 分/km）",
        len,
        (len / 2.78).round(),
        1000.0 / 2.78 / 60.0
    );
}
