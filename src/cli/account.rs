//! 账号操作与会话加载。

use super::terminal::{EXIT_AUTH, exit_code_for};
use windlane::api::client::{Client, Credentials, DeviceProfile};

pub(super) fn client() -> Client {
    require_session("未登录：先执行 `windlane web` 在网页里登录一次")
}

pub(super) fn require_session(message: &str) -> Client {
    let saved = windlane::api::session::load_session();
    if !saved.is_valid() {
        eprintln!("{message}");
        std::process::exit(EXIT_AUTH);
    }
    Client::new(DeviceProfile::default()).with_credentials(Credentials {
        uid: Some(saved.uid),
        token: Some(saved.token),
        unid: Some(saved.unid),
    })
}

pub(super) fn login(username: &str, password: &str) {
    use windlane::api::{client, login as login_api, session};
    let mut c = client::Client::new(client::DeviceProfile::default());
    match login_api::login(&mut c, username, password) {
        Ok(login_api::LoginOutcome::Ok(prof)) => {
            let creds = &c.creds;
            let sess = session::Session {
                uid: creds.uid.clone().unwrap_or_default(),
                token: creds.token.clone().unwrap_or_default(),
                unid: creds.unid.clone().unwrap_or_default(),
                username: username.to_string(),
                name: prof.name.clone(),
                campus_name: prof.campus_name.clone(),
                depart: prof.depart.clone(),
                grade_class: prof.grade_class.clone(),
                device_id: String::new(),
            };
            if let Err(e) = session::save_session(&sess) {
                eprintln!("session 写入失败: {e}");
                std::process::exit(exit_code_for(&e));
            }
            println!(
                "✅ 登录成功：{}（{} / {}）",
                sess.name, sess.campus_name, username
            );
        }
        Ok(login_api::LoginOutcome::NeedCaptcha { message, .. }) => {
            eprintln!("需要过滑动验证码（{message}），请在网页里登录一次");
            std::process::exit(1);
        }
        Err(e) => {
            eprintln!("登录失败: {e}");
            std::process::exit(exit_code_for(&e));
        }
    }
}

/// 用本地保存的密码重新登录，刷新 token。
///
/// 密码在 accounts.json 里是加密存的，这里解出来直接用，不用重新输入。
pub(super) fn relogin() {
    use windlane::api::{accounts, client, login as login_api, session};

    let mut book = accounts::load();
    // 读时迁移：旧 v1 密文（零 IV、确定性）升级成 v2 随机 salt+IV，落盘一次。
    if accounts::upgrade_legacy_passwords(&mut book) > 0
        && let Err(e) = accounts::save(&book)
    {
        eprintln!("旧密码升级落盘失败（不影响本次登录）: {e}");
    }
    let Some(acc) = book.accounts.first().cloned() else {
        eprintln!("本地没有账号记录");
        std::process::exit(1);
    };
    if acc.password_enc.is_empty() {
        eprintln!("账号 {} 没存密码，需要重新输入", acc.username);
        std::process::exit(1);
    }
    let password = match accounts::open_password(&acc.password_enc) {
        Ok(p) => p,
        Err(e) => {
            eprintln!("密码解密失败: {e}");
            std::process::exit(exit_code_for(&e));
        }
    };

    let mut c = client::Client::new(client::DeviceProfile::default());
    match login_api::login(&mut c, &acc.username, &password) {
        Ok(login_api::LoginOutcome::Ok(prof)) => {
            let creds = &c.creds;
            let sess = session::Session {
                uid: creds.uid.clone().unwrap_or_default(),
                token: creds.token.clone().unwrap_or_default(),
                unid: creds.unid.clone().unwrap_or_default(),
                username: acc.username.clone(),
                name: prof.name.clone(),
                campus_name: prof.campus_name.clone(),
                depart: prof.depart.clone(),
                grade_class: prof.grade_class.clone(),
                device_id: String::new(),
            };
            if let Err(e) = session::save_session(&sess) {
                eprintln!("session 写入失败: {e}");
            }
            if let Some(a) = book.get_mut(&acc.id) {
                a.uid.clone_from(&sess.uid);
                a.token.clone_from(&sess.token);
                a.unid.clone_from(&sess.unid);
            }
            let _ = accounts::save(&book);
            println!("✅ 重新登录成功：{} ({})", sess.name, acc.username);
        }
        Ok(login_api::LoginOutcome::NeedCaptcha { message, .. }) => {
            eprintln!("需要过滑动验证码（{message}），请在网页里登录一次");
            std::process::exit(1);
        }
        Err(e) => {
            eprintln!("登录失败: {e}");
            std::process::exit(exit_code_for(&e));
        }
    }
}

/// 通知服务端注销当前账号，成功后清掉本地 token。
///
/// 只删本地 session 不等于退出登录——服务端的 token 仍然有效，
/// 换台设备照样能用。这里真的打一次 logout 接口。
pub(super) fn logout() {
    let book = windlane::api::accounts::load();
    // 账号簿没记录时退回无头登录存的 session（login 命令只写 session）。
    let (uid, token, account_unid, username) = if let Some(a) = book.accounts.first() {
        (
            a.uid.clone(),
            a.token.clone(),
            a.unid.clone(),
            a.username.clone(),
        )
    } else {
        let s = windlane::api::session::load_session();
        if !s.is_valid() {
            eprintln!("本地没有登录态，无需注销");
            return;
        }
        (
            s.uid.clone(),
            s.token.clone(),
            s.unid.clone(),
            s.username.clone(),
        )
    };
    let mut client = Client::new(DeviceProfile::default()).with_credentials(Credentials {
        token: Some(token),
        uid: Some(uid),
        unid: Some(account_unid),
    });

    match windlane::api::login::logout(&mut client) {
        Ok(true) => println!("✅ 服务端已注销 {username}"),
        Ok(false) => println!("服务端没有返回明确的注销结果，可能是 token 已失效"),
        Err(e) => {
            eprintln!("注销请求失败: {e}");
            std::process::exit(exit_code_for(&e));
        }
    }

    // 本地也要清，否则下次还会带着这枚已经作废的 token 去请求
    if let Err(e) = windlane::api::accounts::clear_tokens() {
        eprintln!("本地 token 清理失败: {e}");
    } else {
        println!("本地 token 已清除");
    }
    windlane::api::session::clear_session();
}
