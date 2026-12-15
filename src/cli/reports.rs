//! 导出记录的本地分析与报表。

fn read_json(path: &str) -> serde_json::Value {
    let text = match std::fs::read_to_string(path) {
        Ok(t) => t,
        Err(e) => {
            eprintln!("读不到 {path}: {e}");
            std::process::exit(1);
        }
    };
    match serde_json::from_str(&text) {
        Ok(v) => v,
        Err(e) => {
            eprintln!("{path} 不是合法 JSON: {e}");
            std::process::exit(1);
        }
    }
}

/// 读 `export-records` 的产物给 audit/suggest/tracks 用。
///
/// 三条命令的输入形状一样，解析和报错也应当一样——抽出来免得三份各写一遍，
/// 日后改字段别名要改三处。
fn read_audit_records(
    file: Option<&str>,
    usage: &str,
) -> Vec<windlane::api::crosscheck::RunRecord> {
    use windlane::api::crosscheck as cc;
    let Some(path) = file else {
        eprintln!(
            "用法: {usage}\n文件可以是 JSON 数组，也可以是 {{\"records\":[...]}}，（`windlane export-records` 导出的就是后者）。"
        );
        std::process::exit(2);
    };
    let v = read_json(path);
    let records = cc::parse_records(&v);
    if records.is_empty() {
        eprintln!("没读到记录：需要至少有 startTime（或 beginTime）和 totalDis（或 distance）。");
        std::process::exit(1);
    }
    records
}

/// `audit` / `suggest` 共用：前者只打发现，后者多打一段动作建议。
pub(super) fn audit(with_suggestions: bool, file: Option<&str>) {
    use windlane::api::audit;
    use windlane::api::crosscheck as cc;

    let usage = if with_suggestions {
        "windlane suggest <records.json>"
    } else {
        "windlane audit <records.json>"
    };
    let records = read_audit_records(file, usage);
    let m = audit::metrics(&records);

    println!("[时区] {}", m.tz_desc);
    println!("[记录] {} 条，跨 {} 天", m.count, m.span_days);
    println!(
        "[连续] 最长 {} 天，当前一段 {} 天",
        m.streak_best, m.streak_cur
    );
    println!(
        "[起跑时刻] 最集中 {:02}:00，占 {:.0}%",
        m.hour,
        m.hour_share * 100.0
    );
    println!(
        "[里程] 均值 {:.0}m，离散 {:.1}%",
        m.dist_mean,
        m.dist_cv * 100.0
    );
    println!(
        "[配速] 均值 {}/km，离散 {:.1}%",
        cc::format_pace(m.pace_mean),
        m.pace_cv * 100.0
    );
    match m.overlap {
        Some((a, b, ov)) => {
            let tail = if m.reversed.map(|(ri, rj, _)| (ri, rj)) == Some((a, b)) {
                "（反向，真人行为）"
            } else {
                "（同向）"
            };
            println!(
                "[重合] 第 {} 条 vs 第 {} 条 {:.0}%{tail}（{:.0}m 缓冲，不含时间对齐）",
                a + 1,
                b + 1,
                ov * 100.0,
                cc::OVERLAP_RADIUS_M
            );
        }
        None => println!("[重合] 带轨迹的记录不足两条，算不了"),
    }

    let found = audit::findings(&m);
    println!();
    if found.is_empty() {
        println!("[发现] 没有命中阈值。");
    } else {
        for f in &found {
            let tag = match f.level {
                audit::Level::Warn => "!",
                audit::Level::Info => "·",
            };
            println!("{tag} [{}] {}", f.code, f.text);
        }
    }

    if with_suggestions {
        println!();
        println!("[建议]");
        for (i, s) in audit::suggestions(&m, &found).iter().enumerate() {
            println!("  {}. {s}", i + 1);
        }
    }
    println!("\n阈值是经验值不是协议规则：命中只说明「审核的人会先看这条」，不代表会被判异常。");
    println!("检查码 `AUDIT_*` 与 preflight 的 `PACE_*` 不是一套东西，别混。");
}

/// `tracks`：两两重合矩阵。同向同线是复制特征，反向是真人行为，分开列。
pub(super) fn tracks(file: Option<&str>, top: Option<usize>) {
    // `--top` 只在打印层生效：判定、阈值、findings 一个字节都不动。
    use windlane::api::audit;
    use windlane::api::crosscheck as cc;

    let records = read_audit_records(file, "windlane tracks <records.json>");
    let pairs = audit::overlap_pairs(&records, cc::OVERLAP_RADIUS_M);
    let with_track = records.iter().filter(|r| r.track.len() >= 2).count();

    println!("[时区] {}", cc::tz_description());
    println!(
        "[重合] {} 条记录，其中 {} 条带轨迹（{:.0}m 缓冲，仅空间形状）",
        records.len(),
        with_track,
        cc::OVERLAP_RADIUS_M
    );
    if pairs.is_empty() {
        println!("带轨迹的记录不足两条，没有可比的对。");
        return;
    }
    // 100 条记录就是 4950 对，全打出来没法看；`--top N` 只留两种：
    // ① 同向且达到告警阈值的（真复制）；② 反向的（真人行为，但值得知道）。
    let shown: Vec<&(usize, usize, f64, bool)> = match top {
        Some(n) => {
            let mut v: Vec<&(usize, usize, f64, bool)> = pairs
                .iter()
                .filter(|(_, _, ov, rev)| *rev || *ov >= audit::OVERLAP_WARN)
                .collect();
            v.truncate(n);
            v
        }
        None => pairs.iter().collect(),
    };
    println!();
    if top.is_some() && shown.len() < pairs.len() {
        println!(
            "  只列 {} 对（共 {} 对；同向未达 {:.0}% 的、以及超出 --top 的都省略）",
            shown.len(),
            pairs.len(),
            audit::OVERLAP_WARN * 100.0
        );
    }
    println!("  #a  #b    重合度  方向");
    for (i, j, ov, rev) in &shown {
        let flag = if *rev { "反向（正常）" } else { "同向" };
        println!(
            "  {:>2}  {:>2}   {:>6.1}%  {flag}",
            i + 1,
            j + 1,
            ov * 100.0
        );
    }
    let cloned = pairs
        .iter()
        .filter(|(_, _, ov, rev)| *ov >= audit::OVERLAP_WARN && !*rev)
        .count();
    println!();
    if cloned > 0 {
        println!(
            "! [AUDIT_OVERLAP] 有 {cloned} 对同向重合 ≥ {:.0}%，建议下一条换方向或换线。",
            audit::OVERLAP_WARN * 100.0
        );
    } else {
        println!("没发现同向高重合的对。");
    }
}

/// 跨记录自检：读一份记录 JSON，打印横向指标。纯离线，不登录。
pub(super) fn crosscheck(file: Option<&str>) {
    use windlane::api::crosscheck as cc;
    let Some(path) = file else {
        eprintln!(
            "用法: windlane crosscheck <records.json>\n文件可以是 JSON 数组，也可以是包含 records/list 数组的对象。"
        );
        std::process::exit(2);
    };
    let v = read_json(path);
    let imported = match cc::parse_local_records(&v) {
        Ok(imported) => imported,
        Err(error) => {
            eprintln!("{path}：{error}");
            std::process::exit(1);
        }
    };
    for issue in &imported.issues {
        eprintln!("{path}：{issue}");
    }
    let records = &imported.records;
    if records.is_empty() {
        eprintln!("{path}：没有可统计的有效记录。");
        std::process::exit(1);
    }
    let tz = cc::tz_offset_sec();
    println!("[时区] {}", cc::tz_description());
    let first = records.iter().map(|r| r.start_ms).min().unwrap_or(0);
    let last = records.iter().map(|r| r.start_ms).max().unwrap_or(0);
    let (y1, m1, d1) = cc::local_date(first, tz);
    let (y2, m2, d2) = cc::local_date(last, tz);
    let span = cc::calendar_span(first, last, tz);
    println!(
        "[记录] {} 条，{y1}-{m1:02}-{d1:02} ~ {y2}-{m2:02}-{d2:02}（跨 {span} 天）",
        records.len()
    );

    let (best, cur) = cc::streak_days(records, tz);
    println!("[连续] 最长 {best} 天，当前一段 {cur} 天");

    let (hour, share) = cc::start_hour_concentration(records, tz);
    println!("[起跑时刻] 最集中 {hour:02}:00，占 {:.0}%", share * 100.0);

    let dists: Vec<f64> = records.iter().map(|r| r.distance_m).collect();
    let (dm, dcv) = cc::dispersion(&dists);
    println!("[里程] 均值 {:.0}m，离散 {:.1}%", dm, dcv * 100.0);

    #[expect(
        clippy::cast_precision_loss,
        reason = "原始秒数与整数上界都需在浮点域比较配速"
    )]
    let paces: Vec<f64> = records
        .iter()
        .filter_map(|record| {
            let pace = (record.duration_sec as f64 * 1000.0) / record.distance_m;
            (pace > 0.0 && pace < i64::MAX as f64).then_some(pace)
        })
        .collect();
    if paces.is_empty() {
        println!("[配速] 无可用记录");
    } else {
        let (pm, pcv) = cc::dispersion(&paces);
        println!(
            "[配速] 均值 {}/km，离散 {:.1}%",
            cc::format_pace(pm),
            pcv * 100.0
        );
    }

    match cc::max_pair_overlap(records, cc::OVERLAP_RADIUS_M) {
        Some((a, b, ov, pairs)) => println!(
            "[重合] 第 {} 条 vs 第 {} 条 最高 {:.0}%（{pairs} 对，{:.0}m 缓冲；仅空间形状，不含时间对齐）",
            imported.row_numbers[a],
            imported.row_numbers[b],
            ov * 100.0,
            cc::OVERLAP_RADIUS_M
        ),
        None => println!("[重合] 带轨迹的记录不足两条，算不了"),
    }
    let near_midnight = cc::near_midnight_count(records, tz);
    if near_midnight > 0 {
        println!("[提示] {near_midnight} 条记录起跑时刻距本地零点不足 1 小时，日期归属受时区影响");
    }
    println!("\n只给数，不给阈值：判不判异常取决于各校规则和自己的实测定论。");
}
