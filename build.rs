//! Embed the application icon and package version in the Windows desktop executable.

use std::{env, error::Error, path::PathBuf, process::Command};

fn main() -> Result<(), Box<dyn Error>> {
    println!("cargo::rerun-if-changed=build.rs");
    let semver = env::var("CARGO_PKG_VERSION")?;
    let release = if semver == "1.0.0" { "1.0" } else { &semver };
    println!("cargo::rustc-env=WINDLANE_VERSION={release}");
    if env::var("TARGET")? != "x86_64-pc-windows-gnu" {
        return Ok(());
    }

    println!("cargo::rerun-if-changed=Cargo.toml");
    println!("cargo::rerun-if-changed=packaging/windows/windlane.rc");
    println!("cargo::rerun-if-changed=packaging/brand/windlane.ico");
    println!("cargo::rerun-if-env-changed=WINDRES");
    let output = PathBuf::from(env::var("OUT_DIR")?).join("windlane-resources.o");
    let compiler = env::var_os("WINDRES").unwrap_or_else(|| {
        if cfg!(windows) {
            "windres".into()
        } else {
            "x86_64-w64-mingw32-windres".into()
        }
    });
    let mut command = Command::new(compiler);
    for part in ["MAJOR", "MINOR", "PATCH"] {
        let value = env::var(format!("CARGO_PKG_VERSION_{part}"))?.parse::<u16>()?;
        command.arg(format!("-DWL_{part}={value}"));
    }
    let status = command
        .arg(format!("-DWL_VERSION={release}"))
        .args([
            "--codepage=65001",
            "--output-format=coff",
            "packaging/windows/windlane.rc",
        ])
        .arg(&output)
        .status()?;
    if !status.success() {
        return Err(format!("windres failed to compile Windlane resources ({status})").into());
    }
    println!("cargo::rustc-link-arg-bin=windlane={}", output.display());
    Ok(())
}
