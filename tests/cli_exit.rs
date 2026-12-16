#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    reason = "集成测试里的断言与夹具，失败就该 panic"
)]
//! 命令行退出码约定的端到端回归：起真实的二进制，看它退几。

// Integration tests panic on purpose; the workspace lints deny that only in production code.

use std::{fs, process::Command};

/// An empty data dir, so the command sees no saved session and never touches the network.
fn empty_data_dir(tag: &str) -> std::path::PathBuf {
    let directory = std::env::temp_dir().join(format!(
        "windlane-exit-{tag}-{}-{:016x}",
        std::process::id(),
        rand::random::<u64>(),
    ));
    fs::create_dir(&directory).unwrap();
    directory
}

fn run(args: &[&str], data_dir: &std::path::Path) -> (i32, String) {
    let output = Command::new(env!("CARGO_BIN_EXE_windlane"))
        .args(args)
        .env("PACE_FORGE_DATA_DIR", data_dir)
        .output()
        .unwrap();
    (
        output.status.code().expect("terminated by signal"),
        String::from_utf8_lossy(&output.stderr).into_owned(),
    )
}

#[test]
fn offline_check_meets_the_requested_distance_after_sampling() {
    let home = empty_data_dir("check");
    for (km, minutes, target) in [("2", "12", 2000.0), ("3.5", "21", 3500.0)] {
        let output = Command::new(env!("CARGO_BIN_EXE_windlane"))
            .args(["check", km, minutes])
            .env("PACE_FORGE_DATA_DIR", &home)
            .output()
            .unwrap();
        assert!(output.status.success(), "{output:?}");
        let text = String::from_utf8(output.stdout).unwrap();
        let measured: f64 = text
            .lines()
            .find_map(|line| line.trim().strip_prefix("实际里程"))
            .and_then(|s| s.split_whitespace().next())
            .unwrap()
            .parse()
            .unwrap();
        assert!(measured >= target, "{text}");
    }
    fs::remove_dir_all(home).unwrap();
}

/// Missing login is the `auth` category (4), not the catch-all 1, so scripts know to re-login.
#[test]
fn not_logged_in_exits_with_the_auth_code() {
    let (code, stderr) = run(&["semester"], &empty_data_dir("auth"));
    assert_eq!(code, 4, "{stderr}");
    assert!(stderr.contains("未登录"), "{stderr}");
}

/// A usage error keeps the conventional 2.
#[test]
fn usage_error_exits_with_two() {
    let (code, stderr) = run(&["no-such-subcommand"], &empty_data_dir("usage"));
    assert_eq!(code, 2, "{stderr}");
}

#[test]
fn version_and_help_use_the_packaged_name() {
    let home = empty_data_dir("identity");
    for arg in ["version", "-V", "--version", "help", "-h", "--help"] {
        let output = Command::new(env!("CARGO_BIN_EXE_windlane"))
            .arg(arg)
            .current_dir(&home)
            .env("HOME", &home)
            .env("USERPROFILE", &home)
            .env("PACE_FORGE_DATA_DIR", &home)
            .env_remove("PACE_CONFIG")
            .output()
            .unwrap();
        assert!(output.status.success(), "{arg}");
        let text = String::from_utf8(output.stdout).unwrap();
        if matches!(arg, "version" | "-V" | "--version") {
            assert_eq!(text.trim(), concat!("windlane ", env!("WINDLANE_VERSION")));
        } else {
            assert!(text.contains("Windlane 逐风"));
            assert!(text.contains("windlane web [addr]"));
            assert!(text.contains("~/.pace-forge/config.toml"));
        }
    }
    fs::remove_dir_all(home).unwrap();
}
