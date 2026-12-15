//! 导出记录并保护已有文件。

use super::{account, terminal::exit_code_for};

use windlane::api::{crosscheck as cc, records};

/// 导出最近 N 条记录（带轨迹）成一份 JSON，直接喂给 `crosscheck`。
///
/// 列表接口不带轨迹，逐条拉详情；详情里有没有轨迹取决于服务端配置，没有就
/// 留空——`crosscheck` 会把它排除在重合度之外，其余指标照算。
pub(super) fn save(n: u32, out_path: &str, force: bool) {
    if std::path::Path::new(out_path).exists() && !force {
        eprintln!("{out_path} 已存在，加 --force 覆盖，或换一个文件名");
        std::process::exit(2);
    }

    let c = account::client();

    let list = match records::list_records(&c, 1, n, 1) {
        Ok(v) => v,
        Err(e) => {
            eprintln!("拉记录列表失败: {e}");
            std::process::exit(exit_code_for(&e));
        }
    };
    let rows = list
        .get("records")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    if rows.is_empty() {
        eprintln!("列表是空的：确认账号有计分跑记录，或换用网页里的记录页。");
        std::process::exit(1);
    }

    let mut out: Vec<serde_json::Value> = Vec::with_capacity(rows.len());
    let mut with_track = 0usize;
    for (i, row) in rows.iter().enumerate() {
        let rrid = row
            .get("rrid")
            .or_else(|| row.get("recordId"))
            .or_else(|| row.get("id"))
            .and_then(serde_json::Value::as_i64);
        let detail = rrid
            .and_then(|r| match records::get_record(&c, r) {
                Ok(d) => Some(d),
                Err(e) => {
                    eprintln!("! 第 {} 条（rrid={r}）详情拉取失败: {e}", i + 1);
                    None
                }
            })
            .unwrap_or_else(|| row.clone());
        let track = cc::extract_track(&detail);
        if track.len() >= 2 {
            with_track += 1;
        }
        let start = ["startTime", "start_time", "beginTime"]
            .iter()
            .find_map(|k| detail.get(*k).and_then(serde_json::Value::as_i64))
            .or_else(|| {
                detail
                    .get("startTime")
                    .and_then(|v| v.as_str())
                    .and_then(|s| s.parse::<i64>().ok())
            })
            .unwrap_or(0);
        let dist = detail
            .get("totalDistance")
            .and_then(serde_json::Value::as_f64)
            .or_else(|| detail.get("totalDis").and_then(serde_json::Value::as_f64))
            .unwrap_or(0.0);
        let dur = detail
            .get("totalTime")
            .and_then(serde_json::Value::as_i64)
            .unwrap_or(0);
        let pts: Vec<serde_json::Value> = track
            .iter()
            .map(|(la, ln)| serde_json::json!([la, ln]))
            .collect();
        out.push(serde_json::json!({
            "rrid": rrid,
            "startTime": start,
            "totalDis": dist,
            "totalTime": dur,
            "points": pts,
        }));
        log_export(i + 1, rows.len(), rrid, track.len());
    }

    let body =
        serde_json::json!({ "exportedAt": windlane::crypto::envelope::now_ms(), "records": out });
    let result = serde_json::to_vec_pretty(&body)
        .map_err(std::io::Error::other)
        .and_then(|bytes| write_record_export(std::path::Path::new(out_path), &bytes, force));
    match result {
        Ok(()) => println!(
            "已导出 {} 条到 {out_path}（带轨迹 {with_track} 条）。\n下一步: windlane crosscheck {out_path}",
            out.len()
        ),
        Err(e) if !force && e.kind() == std::io::ErrorKind::AlreadyExists => {
            eprintln!("{out_path} 已存在，加 --force 覆盖，或换一个文件名");
            std::process::exit(2);
        }
        Err(e) => {
            eprintln!("写 {out_path} 失败: {e}");
            std::process::exit(1);
        }
    }
}

fn write_record_export(path: &std::path::Path, bytes: &[u8], force: bool) -> std::io::Result<()> {
    use std::io::Write;

    if force {
        return std::fs::write(path, bytes);
    }
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)?;
    if let Err(error) = file.write_all(bytes) {
        drop(file);
        let _ = std::fs::remove_file(path);
        return Err(error);
    }
    Ok(())
}

fn log_export(i: usize, total: usize, rrid: Option<i64>, pts: usize) {
    println!(
        "  [{i}/{total}] rrid={} 轨迹 {pts} 点",
        rrid.map_or_else(|| "-".into(), |r| r.to_string())
    );
}

#[cfg(test)]
// Tests panic on purpose; the workspace lints deny that only in production code.
#[cfg_attr(
    test,
    expect(clippy::unwrap_used, clippy::panic, reason = "assertions in tests")
)]
mod record_export_tests {
    use super::write_record_export;
    use std::{fs, io::ErrorKind, sync::Barrier, thread};

    #[test]
    fn concurrent_exports_keep_the_first_file_unless_forced() {
        let directory = std::env::temp_dir().join(format!(
            "windlane-export-{}-{:016x}",
            std::process::id(),
            rand::random::<u64>(),
        ));
        fs::create_dir(&directory).unwrap();
        let path = directory.join("records.json");
        let start = Barrier::new(2);
        let (left, right) = thread::scope(|scope| {
            let other = scope.spawn(|| {
                start.wait();
                write_record_export(&path, b"left", false)
            });
            start.wait();
            let result = write_record_export(&path, b"right", false);
            (other.join().unwrap(), result)
        });
        let saved = fs::read(&path);
        let forced = write_record_export(&path, b"replacement", true);
        let replacement = fs::read(&path);
        fs::remove_dir_all(directory).unwrap();

        let (error, expected) = match (left, right) {
            (Ok(()), Err(error)) => (error, b"left".as_slice()),
            (Err(error), Ok(())) => (error, b"right".as_slice()),
            _ => panic!("exactly one export should succeed"),
        };
        assert_eq!(error.kind(), ErrorKind::AlreadyExists);
        assert_eq!(saved.unwrap(), expected);
        forced.unwrap();
        assert_eq!(replacement.unwrap(), b"replacement");
    }
}
