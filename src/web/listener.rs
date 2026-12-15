//! 监听本机控制台、按启动方式打开浏览器，并限制同时执行的请求数量。

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use tiny_http::{Response, Server};

use super::console_auth::auth_token;
use super::handle;
use super::http::header;
use super::state::{Shared, State};
use crate::error::{Error, ErrorKind};

/// 在 `addr` 上启动 Web 控制台并一直服务；只有监听失败才返回。
///
/// # Errors
///
/// 失败时返回 [`Error`]：`ErrorKind` 区分登录态、限频、网络、厂商拒绝、围栏几何
/// 与本机 IO，调用方按类别决定提示与是否重试。
pub fn serve(addr: &str) -> Result<(), Error> {
    serve_console(addr, false)
}

const DESKTOP_ADDR: &str = "127.0.0.1:9999";

/// 双击或无参数启动时，在本机监听成功后打开默认浏览器。
///
/// # Errors
///
/// 无法监听本机端口时返回错误。未安装浏览器时仍可手动访问控制台。
pub fn serve_desktop() -> Result<(), Error> {
    serve_console(DESKTOP_ADDR, true)
}

fn serve_console(addr: &str, desktop: bool) -> Result<(), Error> {
    let server = match Server::http(addr) {
        Ok(server) => server,
        Err(_) if desktop && desktop_running() => {
            open_browser();
            return Ok(());
        }
        Err(e) => return Err(ErrorKind::client(format!("监听 {addr} 失败: {e}"))),
    };
    let state: Shared = Arc::new(Mutex::new(State::restore()));

    println!("Web 控制台已启动: http://{addr}");
    match auth_token() {
        Some(_) => println!("已启用口令（PACE_FORGE_TOKEN），远程访问需在请求头带 X-Pace-Token"),
        None => println!(
            "未设置 PACE_FORGE_TOKEN：只接受本机访问。\
             要让同网段设备访问，请先 `export PACE_FORGE_TOKEN=你的口令`"
        ),
    }
    println!("按 Ctrl+C 停止");
    if desktop {
        std::thread::spawn(open_browser);
    }

    accept_requests(&server, &state);
    Ok(())
}

fn accept_requests(server: &Server, state: &Shared) {
    for request in server.incoming_requests() {
        let Some(slot) = try_admit() else {
            eprintln!("请求超过 {MAX_INFLIGHT} 个在跑，直接回 503");
            let _ = request.respond(
                Response::from_string("{\"error\":\"控制台繁忙，请稍后重试\"}")
                    .with_status_code(503)
                    .with_header(header("Content-Type", "application/json; charset=utf-8")),
            );
            continue;
        };
        let state = Arc::clone(state);
        std::thread::spawn(move || {
            let _slot = slot;
            // 单个请求里的 panic 只杀这一个线程，不带走整个进程和正在跑的批次。
            // 之前 release 配的是 panic="abort"，一处 unwrap 失败就等于全崩。
            let guard = std::panic::AssertUnwindSafe(|| handle(request, state));
            match std::panic::catch_unwind(guard) {
                Ok(Ok(())) => {}
                Ok(Err(e)) => eprintln!("请求处理失败: {e}"),
                Err(_) => eprintln!("请求处理 panic（已隔离，进程继续）"),
            }
        });
    }
}

/// Start a loopback listener inside a native app process.
///
/// Returns the local URL and a per-process bootstrap secret separated by a newline.
/// The native wrapper serializes calls and keeps the result for activity recreation.
///
/// # Errors
/// Fails if the sandbox cannot be used or no local port can be opened.
pub fn start_embedded(directory: &std::path::Path) -> std::io::Result<String> {
    use std::net::{Ipv4Addr, TcpListener};
    let data_dir = directory
        .to_str()
        .ok_or_else(|| std::io::Error::other("invalid directory"))?;
    if !directory.is_absolute() || !directory.is_dir() {
        return Err(std::io::Error::other("application directory unavailable"));
    }
    // Keep the origin stable for WebView localStorage. Do not connect to another
    // process if it already owns the preferred port.
    let file = directory.join("web-port");
    let previous = std::fs::read_to_string(&file)
        .ok()
        .and_then(|v| v.parse::<u16>().ok())
        .filter(|p| *p >= 1024)
        .unwrap_or(0);
    let socket = TcpListener::bind((Ipv4Addr::LOCALHOST, previous))
        .or_else(|_| TcpListener::bind((Ipv4Addr::LOCALHOST, 0)))?;
    let addr = socket.local_addr()?;
    let server = Server::from_listener(socket, None).map_err(std::io::Error::other)?;
    let secret = format!(
        "{:032x}{:032x}",
        rand::random::<u128>(),
        rand::random::<u128>()
    );
    let mut cfg = crate::config::Config::default();
    cfg.server.data_dir = data_dir.into();
    cfg.server.token.clone_from(&secret);
    crate::config::store(cfg);
    let state: Shared = Arc::new(Mutex::new(State::restore()));
    std::fs::write(file, addr.port().to_string())?;
    std::thread::Builder::new()
        .name("windlane-console".into())
        .spawn(move || {
            accept_requests(&server, &state);
        })?;
    Ok(format!("http://{addr}/\n{secret}"))
}

/// 同时在处理的请求上限。
///
/// `tiny_http` 没有读超时。慢连接占满名额后直接返回 503，防止线程数无界增长。
const MAX_INFLIGHT: usize = 64;

static INFLIGHT: AtomicUsize = AtomicUsize::new(0);

/// 请求处理名额：拿到才算被允许起线程，线程结束自动归还。
struct InflightGuard;

impl Drop for InflightGuard {
    fn drop(&mut self) {
        INFLIGHT.fetch_sub(1, Ordering::SeqCst);
    }
}

fn try_admit() -> Option<InflightGuard> {
    let prev = INFLIGHT.fetch_add(1, Ordering::SeqCst);
    if prev >= MAX_INFLIGHT {
        INFLIGHT.fetch_sub(1, Ordering::SeqCst);
        None
    } else {
        Some(InflightGuard)
    }
}

// A second click may reopen our own local console. Do not navigate to an unrelated
// application, or follow redirects from a different service occupying port 9999.
fn desktop_running() -> bool {
    use std::io::Read;
    let Ok(response) = ureq::AgentBuilder::new()
        .redirects(0)
        .timeout(std::time::Duration::from_millis(1200))
        .build()
        .get(&format!("http://{DESKTOP_ADDR}/api/health"))
        .call()
    else {
        return false;
    };
    response.status() == 200
        && serde_json::from_reader::<_, serde_json::Value>(response.into_reader().take(2048))
            .is_ok_and(|body| body["data"]["ok"] == true && body["data"]["product"] == "windlane")
}

fn open_browser() {
    // 仅打开固定的本机地址，不向系统启动器传递用户提供的参数。
    use std::process::{Command, Stdio};
    let url = format!("http://{DESKTOP_ADDR}/");
    #[cfg(windows)]
    let mut opener = {
        use std::os::windows::process::CommandExt;
        let root = std::env::var_os("SystemRoot").unwrap_or_else(|| r"C:\Windows".into());
        let mut cmd = Command::new(std::path::PathBuf::from(root).join(r"System32\cmd.exe"));
        cmd.raw_arg(format!(r#"/d /c start "" {url}"#));
        cmd
    };
    #[cfg(not(windows))]
    let mut opener = {
        let mut cmd = Command::new(if cfg!(target_os = "macos") {
            "open"
        } else {
            "xdg-open"
        });
        cmd.arg(&url);
        cmd
    };
    if !opener
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|status| status.success())
    {
        eprintln!("请在浏览器中手动打开 {url}");
    }
}

#[cfg(test)]
mod tests {
    use super::{INFLIGHT, MAX_INFLIGHT, try_admit};
    use std::sync::atomic::Ordering;

    /// 名额发满后新请求立刻被拒；处理完归还后名额恢复。
    #[test]
    fn inflight_cap_is_enforced_and_released() {
        assert_eq!(INFLIGHT.load(Ordering::SeqCst), 0, "测试开始时计数应为 0");
        let mut held = Vec::new();
        while let Some(g) = try_admit() {
            held.push(g);
        }
        assert_eq!(held.len(), MAX_INFLIGHT, "同时持有的名额应恰好等于上限");
        assert!(try_admit().is_none(), "满了以后不该再发名额");
        drop(held);
        assert_eq!(INFLIGHT.load(Ordering::SeqCst), 0, "全部归还后计数应归零");
        assert!(try_admit().is_some(), "归还后应立刻能再拿到名额");
    }
}
