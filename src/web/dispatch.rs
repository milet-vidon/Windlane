//! 已通过访问检查的请求在这里按 HTTP 方法与路径分发。
//! 只有明确需要 JSON 的路由会读取请求体，其他端点允许空请求体。

use serde_json::{Value, json};
use tiny_http::{Method, Request};

use super::http::{json_err, json_err_code, json_err_kind, json_ok, query_param, read_json};
use super::routes::{
    handle_accounts, handle_add_account, handle_batch, handle_blockers_get, handle_blockers_put,
    handle_cheat, handle_del_account, handle_device_get, handle_device_put, handle_egress_put,
    handle_fences, handle_login, handle_login_all, handle_login_one, handle_logout_one,
    handle_netcheck, handle_obs_fetch, handle_plan, handle_points, handle_raw,
    handle_record_detail, handle_records, handle_run, handle_semester, handle_starttimes,
    handle_switch, handle_toggle,
};
use super::state::{AccountSessionAction, Shared, lock_state};
use crate::api::session;
use crate::error::Error;

type JsonHandler = fn(Request, Shared, &Value) -> Result<(), Error>;

fn json_handler(path: &str) -> Option<JsonHandler> {
    match path {
        "/api/login" => Some(handle_login),
        "/api/accounts" => Some(handle_add_account),
        "/api/plan" => Some(handle_plan),
        "/api/run" => Some(handle_run),
        "/api/batch" => Some(handle_batch),
        "/api/egress" => Some(handle_egress_put),
        "/api/device" => Some(handle_device_put),
        "/api/blockers" => Some(|request, _, body| handle_blockers_put(request, body)),
        "/api/obs/fetch" => Some(handle_obs_fetch),
        "/api/raw" => Some(handle_raw),
        _ => None,
    }
}

pub(super) fn api(
    mut request: Request,
    state: Shared,
    path: &str,
    query: &str,
) -> Result<(), Error> {
    if request.method() == &Method::Post
        && let Some(handler) = json_handler(path)
    {
        // 不把无效 JSON 上抛给服务线程，否则 tiny_http 只能返回无说明的 500。
        return match read_json(&mut request) {
            Ok(body) => handler(request, state, &body),
            Err(error) => json_err_code(request, 400, &error.to_string()),
        };
    }

    match (request.method(), path) {
        (Method::Get, "/api/me") => current_account(request, &state),
        (Method::Post, "/api/logout") => logout(request, &state),
        (Method::Get, "/api/accounts") => handle_accounts(request, state),
        (Method::Post, "/api/accounts/login-all") => handle_login_all(request, state),
        (Method::Get, "/api/starttimes") => handle_starttimes(request),
        (Method::Get, "/api/semester") => handle_semester(request, state),
        (Method::Get, "/api/fences") => handle_fences(request, state, query),
        (Method::Get, "/api/points") => handle_points(request, state, query),
        (Method::Get, "/api/records") => handle_records(request, state, query),
        (Method::Get, "/api/device") => handle_device_get(request, state, query),
        (Method::Get, "/api/cheat") => handle_cheat(request, state, query),
        (Method::Get, "/api/blockers") => handle_blockers_get(request),
        (Method::Get, "/api/health") => json_ok(
            request,
            json!({"ok": true, "version": crate::VERSION, "product": "windlane"}),
        ),
        // 出口探测失败时仅显示出口未知，不阻塞其他功能。
        (Method::Get, "/api/egress-ip") => json_ok(request, crate::api::egress::cached_json()),
        (Method::Get, "/api/netcheck") => handle_netcheck(request),
        _ => resource(request, state, path, query),
    }
}

fn resource(request: Request, state: Shared, path: &str, query: &str) -> Result<(), Error> {
    if let Some(rest) = path.strip_prefix("/api/accounts/") {
        let (id, action) = rest.split_once('/').unwrap_or((rest, ""));
        return match (request.method(), action) {
            (Method::Delete, "") => {
                let force = query_param(query, "force").is_some_and(|v| v == "1" || v == "true");
                handle_del_account(request, state, id, force)
            }
            (Method::Post, "switch") => handle_switch(request, state, id),
            (Method::Post, "logout") => handle_logout_one(request, state, id),
            (Method::Post, "login") => handle_login_one(request, state, id),
            (Method::Post, "toggle") => handle_toggle(request, state, id),
            _ => json_err_code(request, 404, "unknown account action"),
        };
    }
    if let Some(rest) = path.strip_prefix("/api/record/") {
        return match rest.parse::<i64>() {
            Ok(rrid) => handle_record_detail(request, state, rrid),
            Err(_) => json_err_code(request, 400, "rrid 不是数字"),
        };
    }
    json_err_code(request, 404, "not found")
}

fn current_account(request: Request, state: &Shared) -> Result<(), Error> {
    let st = lock_state(state);
    match st.current_account() {
        Some(a) => json_ok(
            request,
            json!({
                "id": a.id, "uid": a.uid, "unid": a.unid,
                "name": a.name, "username": a.username, "school": a.school,
                "loggedIn": a.logged_in(),
            }),
        ),
        None => json_err(request, "未登录"),
    }
}

fn logout(request: Request, state: &Shared) -> Result<(), Error> {
    // 先通知服务端让 token 失效，再清本地。只清本地会使服务端继续认为账号已登录，
    // 再登录可能收到 10121（已在其他设备登录），并触发一小时的锁定。
    let mut st = lock_state(state);
    let Some(id) = st.current.clone() else {
        return json_ok(request, json!({"ok": true, "remoteLogout": false}));
    };
    let remote = st
        .clients
        .get_mut(&id)
        .is_some_and(|client| crate::api::login::logout(client).unwrap_or(false));
    if let Err(error) =
        st.end_account_session(&session::data_dir(), &id, AccountSessionAction::Logout)
    {
        return json_err_kind(request, &error);
    }
    json_ok(request, json!({"ok": true, "remoteLogout": remote}))
}

#[cfg(test)]
mod tests {
    use super::json_handler;

    #[test]
    fn only_document_endpoints_require_a_post_body() {
        for route in [
            "login",
            "accounts",
            "plan",
            "run",
            "batch",
            "egress",
            "device",
            "blockers",
            "obs/fetch",
            "raw",
        ] {
            assert!(json_handler(&format!("/api/{route}")).is_some(), "{route}");
        }
        for route in [
            "logout",
            "accounts/login-all",
            "accounts/42/switch",
            "record/1",
            "unknown",
        ] {
            assert!(json_handler(&format!("/api/{route}")).is_none(), "{route}");
        }
    }
}
