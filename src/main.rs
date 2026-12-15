//! Windlane 逐风的桌面应用与命令行入口。
#![cfg_attr(all(windows, feature = "desktop"), windows_subsystem = "windows")]

mod cli;
#[cfg(all(feature = "desktop", any(windows, target_os = "linux")))]
mod desktop;

use std::process::ExitCode;

#[cfg(all(feature = "desktop", any(windows, target_os = "linux")))]
fn launch() -> Result<(), String> {
    desktop::run().map_err(|e| e.to_string())
}

#[cfg(not(all(feature = "desktop", any(windows, target_os = "linux"))))]
fn launch() -> Result<(), String> {
    Err("这个构建仅支持命令行。请使用 windlane web 或安装桌面版。".into())
}

fn main() -> ExitCode {
    match cli::run(std::env::args().skip(1).collect()) {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            eprintln!("{message}");
            #[cfg(all(feature = "desktop", any(windows, target_os = "linux")))]
            if std::env::args_os().len() == 1 {
                desktop::show_error(&message);
            }
            ExitCode::from(2)
        }
    }
}
