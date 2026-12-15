//! Native Windows and Linux windows with one in-process, loopback-only backend.
mod instance;

use instance::Instance;
use std::error::Error;
use std::path::Path;
use tao::{
    dpi::LogicalSize,
    event::{Event, WindowEvent},
    event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy},
    window::{Icon, Window, WindowBuilder},
};
use tray_icon::{
    TrayIcon, TrayIconBuilder,
    menu::{Menu, MenuEvent, MenuItem},
};
#[cfg(windows)]
use wry::{WebContext, WebView, WebViewBuilder, http::HeaderMap};

const TITLE: &str = "逐风 Windlane";
const LOGO: &[u8] = include_bytes!("../../packaging/brand/icon.png");
type Result<T> = std::result::Result<T, Box<dyn Error>>;

#[derive(Clone, Copy, Debug)]
enum Action {
    Show,
    Minimize,
    Quit,
}

pub(super) fn run() -> Result<()> {
    let directory = windlane::api::session::data_dir().join("desktop");
    let Some(instance) = Instance::acquire(&directory)? else {
        return Ok(());
    };
    #[cfg(target_os = "linux")]
    gtk::init()?;
    let events = EventLoopBuilder::<Action>::with_user_event().build();
    instance.listen(events.create_proxy())?;
    let logo = image::load_from_memory(LOGO)?.into_rgba8();
    let icon = Icon::from_rgba(logo.to_vec(), logo.width(), logo.height())?;
    let mut size = LogicalSize::new(1340.0_f64, 850.0_f64);
    if let Some(screen) = events.primary_monitor() {
        let area = screen.size().to_logical::<f64>(screen.scale_factor());
        size.width = size.width.min(area.width * 0.93);
        size.height = size.height.min(area.height * 0.89);
    }
    let window = WindowBuilder::new()
        .with_title(TITLE)
        .with_visible(false)
        .with_inner_size(size)
        .with_min_inner_size(LogicalSize::new(720.0, 540.0))
        .with_window_icon(Some(icon))
        .build(&events)?;
    let handshake = windlane::web::start_desktop(&directory)?;
    let (origin, key) = handshake.split_once('\n').ok_or("无法启动本机工作台")?;
    let view = create_view(&directory.join("webview"), &window, origin, key)?;
    drop(handshake);
    let tray = create_tray(&logo, events.create_proxy()).ok();
    window.set_visible(true);
    window.set_focus();
    // Keep all resources alive for the native event loop and release them on close.
    let mut resources = Some((tray, view, instance));
    events.run(move |event, _, flow| {
        *flow = ControlFlow::Wait;
        match event {
            Event::UserEvent(Action::Show) => {
                window.set_visible(true);
                window.set_minimized(false);
                window.set_focus();
            }
            Event::UserEvent(Action::Minimize) => window.set_minimized(true),
            Event::UserEvent(Action::Quit)
            | Event::WindowEvent {
                event: WindowEvent::CloseRequested,
                ..
            } => {
                *flow = ControlFlow::Exit;
            }
            Event::LoopDestroyed => drop(resources.take()),
            _ => {}
        }
    });
}

#[cfg(windows)]
fn create_view(
    data: &Path,
    window: &Window,
    origin: &str,
    key: &str,
) -> Result<(WebView, WebContext)> {
    let mut context = WebContext::new(Some(data.to_owned()));
    let trusted = origin.to_owned();
    let mut headers = HeaderMap::new();
    headers.insert("x-pace-token", key.parse()?);
    let builder = WebViewBuilder::new_with_web_context(&mut context)
        .with_background_color((255, 247, 235, 255))
        .with_devtools(false)
        .with_hotkeys_zoom(true)
        .with_navigation_handler(move |url| {
            url.split('#').next() == Some(trusted.as_str()) || url == "about:blank"
        })
        .with_new_window_req_handler(|_, _| wry::NewWindowResponse::Deny)
        .with_drag_drop_handler(|_| true);
    let view = builder
        .build(window)
        .map_err(|e| format!("请安装或修复 Microsoft Edge WebView2 运行时后重试。\n{e}"))?;
    view.load_url_with_headers(origin, headers)?;
    Ok((view, context))
}

#[cfg(target_os = "linux")]
fn create_view(
    data: &Path,
    window: &Window,
    origin: &str,
    key: &str,
) -> Result<webkit2gtk::WebView> {
    use gtk::prelude::*;
    use tao::platform::unix::WindowExtUnix;
    use webkit2gtk::{
        NavigationPolicyDecision, NavigationPolicyDecisionExt, PolicyDecisionExt,
        PolicyDecisionType, URIRequest, URIRequestExt, WebContext, WebContextExt, WebView,
        WebViewExt, WebsiteDataManager,
    };
    let store = WebsiteDataManager::builder()
        .base_data_directory(data.to_string_lossy())
        .base_cache_directory(data.join("cache").to_string_lossy())
        .build();
    let engine = WebContext::builder().website_data_manager(&store).build();
    // WebKit starts subprocesses during view construction. Configure isolation first.
    engine.set_sandbox_enabled(true);
    let settings = webkit2gtk::Settings::builder()
        .enable_html5_local_storage(true)
        .enable_javascript(true)
        .allow_file_access_from_file_urls(false)
        .enable_developer_extras(false)
        .javascript_can_open_windows_automatically(false)
        .build();
    let view = WebView::builder()
        .web_context(&engine)
        .settings(&settings)
        .build();
    let trusted = origin.to_owned();
    view.connect_decide_policy(move |_, decision, kind| {
        let allowed = match kind {
            PolicyDecisionType::NavigationAction => decision
                .dynamic_cast_ref::<NavigationPolicyDecision>()
                .and_then(NavigationPolicyDecisionExt::navigation_action)
                .and_then(|action| action.request())
                .and_then(|req| req.uri())
                .is_some_and(|uri| uri.split('#').next() == Some(trusted.as_str())),
            PolicyDecisionType::NewWindowAction => false,
            _ => return false,
        };
        if !allowed {
            decision.ignore();
        }
        !allowed
    });
    let request = URIRequest::new(origin);
    request
        .http_headers()
        .ok_or("无法创建窗口请求")?
        .append("X-Pace-Token", key);
    window
        .default_vbox()
        .ok_or("未找到 GTK 窗口容器")?
        .pack_start(&view, true, true, 0);
    view.load_request(&request);
    view.show();
    Ok(view)
}

fn create_tray(logo: &image::RgbaImage, proxy: EventLoopProxy<Action>) -> Result<TrayIcon> {
    let show = MenuItem::new("显示逐风", true, None);
    let minimize = MenuItem::new("最小化", true, None);
    let quit = MenuItem::new("退出逐风", true, None);
    let menu = Menu::with_items(&[&show, &minimize, &quit])?;
    let actions = [
        (show.id().clone(), Action::Show),
        (minimize.id().clone(), Action::Minimize),
        (quit.id().clone(), Action::Quit),
    ];
    #[cfg(windows)]
    {
        use tray_icon::{MouseButton, MouseButtonState, TrayIconEvent};
        let handle = proxy.clone();
        TrayIconEvent::set_event_handler(Some(move |event| {
            if matches!(
                event,
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                }
            ) {
                let _ = handle.send_event(Action::Show);
            }
        }));
    }
    MenuEvent::set_event_handler(Some(move |event: MenuEvent| {
        if let Some((_, action)) = actions.iter().find(|(id, _)| *id == event.id) {
            let _ = proxy.send_event(*action);
        }
    }));
    let icon = tray_icon::Icon::from_rgba(logo.to_vec(), logo.width(), logo.height())?;
    Ok(TrayIconBuilder::new()
        .with_icon(icon)
        .with_tooltip(TITLE)
        .with_menu(Box::new(menu))
        .build()?)
}

#[cfg(windows)]
pub(super) fn show_error(message: &str) {
    rfd::MessageDialog::new()
        .set_title(TITLE)
        .set_description(message)
        .set_level(rfd::MessageLevel::Error)
        .show();
}

#[cfg(target_os = "linux")]
pub(super) fn show_error(message: &str) {
    use gtk::prelude::*;
    if gtk::init().is_ok() {
        let dialog = gtk::MessageDialog::new(
            None::<&gtk::Window>,
            gtk::DialogFlags::MODAL,
            gtk::MessageType::Error,
            gtk::ButtonsType::Close,
            message,
        );
        dialog.set_title(TITLE);
        dialog.run();
        dialog.close();
    }
}
