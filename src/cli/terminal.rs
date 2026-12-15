//! 终端交互与脚本使用的退出状态。

/// Not logged in / credentials missing. Same value as `ErrorKind::Auth` below.
pub(super) const EXIT_AUTH: i32 = 4;

/// Exit code for a failed command, by error category. `0` is success and `2` is a
/// usage error (handled at the argument parsers); `cheat` documents its own
/// `0/2/3`, so these start at 4. Scripts should branch on these instead of on text.
pub(super) fn exit_code_for(e: &windlane::error::Error) -> i32 {
    use windlane::error::ErrorKind;
    match e {
        ErrorKind::Auth(_) => EXIT_AUTH,
        ErrorKind::RateLimit(_) => 5,
        ErrorKind::Network(_) => 6,
        ErrorKind::Protocol { .. } => 7,
        ErrorKind::Fence(_) => 8,
        _ => 1,
    }
}

pub(super) fn confirm() -> bool {
    use std::io::Write;
    print!("确认提交？[y/N] ");
    let _ = std::io::stdout().flush();
    let mut line = String::new();
    std::io::stdin().read_line(&mut line).is_ok() && accepts(&line)
}

fn accepts(reply: &str) -> bool {
    matches!(reply.trim(), "y" | "Y" | "yes")
}

pub(super) fn help() {
    println!("Windlane 逐风 {}\n", windlane::VERSION);
    print!("{}", include_str!("help.txt"));
}

#[cfg(test)]
mod tests {
    #[test]
    fn only_explicit_confirmation_proceeds() {
        for reply in ["y", "Y", " yes\n"] {
            assert!(super::accepts(reply));
        }
        for reply in ["", " ", "n", "N", "no", "yesterday", "YES"] {
            assert!(!super::accepts(reply));
        }
    }
}
