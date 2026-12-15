//! A GUI entry point for the GNU build, which uses Microsoft's separate WebView2 loader.
//! Materialize both files in a versioned per-user directory, then launch the desktop app.
#![windows_subsystem = "windows"]

use std::ffi::OsString;
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::process::{self, Command};

const APP: &[u8] = include_bytes!(env!("WINDLANE_EXE"));
const LOADER: &[u8] = include_bytes!(env!("WINDLANE_LOADER"));

fn install(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let matches = || fs::read(path).is_ok_and(|data| data == bytes);
    if matches() {
        return Ok(());
    }
    // Write next to the destination. Racing launches may only see a complete file.
    let temporary = path.with_extension(format!("{}.tmp", process::id()));
    let mut output = fs::File::create_new(&temporary)?;
    let result = output.write_all(bytes);
    drop(output);
    let result = result.and_then(|()| fs::rename(&temporary, path));
    if let Err(error) = result {
        let _ = fs::remove_file(&temporary);
        if !matches() {
            return Err(error);
        }
    }
    Ok(())
}

fn local_data() -> io::Result<PathBuf> {
    std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
        .ok_or_else(|| io::Error::other("无法访问本地应用数据目录"))
}

fn run(args: &[OsString]) -> io::Result<i32> {
    let home = local_data()?
        .join("Windlane")
        .join("runtime")
        .join(env!("WINDLANE_BUILD"));
    fs::create_dir_all(&home)?;
    let exe = home.join("windlane.exe");
    install(&home.join("WebView2Loader.dll"), LOADER)?;
    install(&exe, APP)?;
    let mut app = Command::new(&exe);
    if args.is_empty() {
        app.current_dir(&home);
    }
    Ok(app.args(args).status()?.code().unwrap_or(1))
}

fn main() {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    match run(&args) {
        Ok(code) => process::exit(code),
        Err(error) => {
            let message = format!("无法打开逐风。请检查应用目录权限和可用空间。\n{error}");
            eprintln!("{message}");
            if args.is_empty() {
                show_error(&message);
            }
            process::exit(1);
        }
    }
}

fn show_error(message: &str) {
    #[link(name = "user32")]
    unsafe extern "system" {
        fn MessageBoxW(owner: usize, message: *const u16, title: *const u16, flags: u32) -> i32;
    }
    let wide = |s: &str| s.encode_utf16().chain([0]).collect::<Vec<_>>();
    let title = wide("逐风 Windlane");
    let body = wide(message);
    // SAFETY: Both strings remain NUL terminated and allocated throughout this synchronous call.
    unsafe {
        MessageBoxW(0, body.as_ptr(), title.as_ptr(), 0x10);
    }
}
