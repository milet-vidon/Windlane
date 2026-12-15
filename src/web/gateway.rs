//! 页面资源与 API 共用的请求入口。业务分发前统一完成口令、来源和本机访问检查。

use serde_json::json;
use tiny_http::{Method, Request};

use super::assets::{INDEX_HTML, STATIC_ASSETS};
use super::console_auth::{auth_token, check_auth, origin_matches_host};
use super::dispatch;
use super::http::{json_err, json_err_code, respond_json, respond_static};
use super::state::Shared;
use crate::error::Error;

pub(super) fn handle(request: Request, state: Shared) -> Result<(), Error> {
    // 路由参数借用同一份 URL，保留原有的问号切分规则。
    let target = request.url().to_owned();
    let mut parts = target.split('?');
    let path = parts.next().unwrap_or("/");
    if !path.starts_with("/api/") {
        return page(request, path);
    }
    if let Err(denial) = authorize(&request, auth_token().as_deref()) {
        return denial.respond(request);
    }
    dispatch::api(request, state, path, parts.next().unwrap_or_default())
}

// 未解锁时也需要首页及其样式、脚本。只有 GET 可以读取内嵌资源。
fn page(request: Request, path: &str) -> Result<(), Error> {
    if request.method() == &Method::Get {
        if path == "/" {
            // A native shell attaches the process secret to its first navigation.
            // Never disclose the key to a page that did not already present it.
            if let Some(token) = auth_token()
                && token.len() == 64
                && token.bytes().all(|b| b.is_ascii_hexdigit())
                && check_auth(&request, Some(&token)).is_ok()
            {
                let page = INDEX_HTML.replacen(
                    "<!-- native-session -->",
                    &format!(r#"<meta name="windlane-bootstrap" content="{token}">"#),
                    1,
                );
                return respond_static(request, page.as_bytes(), "text/html; charset=utf-8");
            }
            return respond_static(request, INDEX_HTML.as_bytes(), "text/html; charset=utf-8");
        }
        if let Some((_, bytes, mime)) = STATIC_ASSETS.iter().find(|(route, ..)| *route == path) {
            return respond_static(request, bytes, mime);
        }
    }
    json_err_code(request, 404, "not found")
}

#[derive(Debug)]
enum Denial {
    Access(u16, String),
    CrossSite,
}

impl Denial {
    fn respond(self, request: Request) -> Result<(), Error> {
        match self {
            // 业务会话失效也返回 401，前端通过 kind 区分控制台解锁和重新登录。
            Self::Access(401, msg) => respond_json(
                request,
                401,
                json!({"ok": false, "error": msg, "kind": "console_auth"}),
            ),
            Self::Access(code, msg) => json_err_code(request, code, &msg),
            Self::CrossSite => json_err(request, "拒绝跨站写请求：控制台默认只接受本机页面调用"),
        }
    }
}

fn authorize(request: &Request, token: Option<&str>) -> Result<(), Denial> {
    check_auth(request, token).map_err(|(code, msg)| Denial::Access(code, msg))?;
    // 没有口令时，本机的浏览器也可能收到外部页面发起的写请求。
    let read_only = matches!(
        request.method(),
        Method::Get | Method::Head | Method::Options
    );
    if token.is_none() && !read_only {
        let value = |name| {
            request
                .headers()
                .iter()
                .find(|h| h.field.equiv(name))
                .map(|h| h.value.as_str())
        };
        if !origin_matches_host(value("Origin"), value("Host")) {
            return Err(Denial::CrossSite);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{Denial, authorize};
    use crate::web::http::header;
    use tiny_http::{Method, Request, TestRequest};

    fn local(method: Method, origin: &str) -> Request {
        TestRequest::new()
            .with_method(method)
            .with_path("/api/accounts?test=1")
            .with_header(header("host", "127.0.0.1:9999"))
            .with_header(header("origin", origin))
            .into()
    }

    #[test]
    fn same_origin_writes_pass_but_different_ports_and_null_are_rejected() {
        for method in [Method::Post, Method::Delete] {
            let same = local(method.clone(), "http://127.0.0.1:9999");
            assert!(authorize(&same, None).is_ok());
            for origin in ["http://127.0.0.1:9998", "null", "https://other.example"] {
                let other = local(method.clone(), origin);
                assert!(matches!(authorize(&other, None), Err(Denial::CrossSite)));
            }
        }
    }

    #[test]
    fn read_only_requests_still_require_console_authentication() {
        for method in [Method::Get, Method::Head, Method::Options] {
            let request = local(method, "https://other.example");
            assert!(authorize(&request, None).is_ok());
            assert!(matches!(
                authorize(&request, Some("test-only")),
                Err(Denial::Access(401, _))
            ));
        }
    }
}
