#![allow(
    clippy::assert_is_empty,
    reason = "断言统一写成 assert_eq! 形态，与相邻的长度断言保持一致"
)]
#![allow(
    clippy::assigning_clones,
    reason = "克隆赋值是两段所有权独立的路径，改成 clone_from 会改变借用关系"
)]
#![allow(
    clippy::doc_markdown,
    reason = "文档里这些是专有名词和路径，加反引号会把正文切碎"
)]
#![allow(
    clippy::needless_pass_by_value,
    reason = "参数按值收是接口约定（axum 提取器 / marker 语义），改引用会引入不必要的生命周期"
)]
#![allow(
    clippy::similar_names,
    reason = "几何公式里 lat/lng/x/y 是通用记号，改名反而看不清式子"
)]

//! 控制台进程态：账号簿、每个账号的 `Client`、会话归属与设备作用域。

use crate::api::client::{Client, DeviceProfile};
use crate::api::flow::{RunOutcome, RunParams};
use crate::api::login::UserProfile;
use crate::api::{accounts, session};
use crate::error::{Error, ErrorKind};
use std::path::Path;
use std::sync::{Arc, Mutex};

pub(super) type Shared = Arc<Mutex<State>>;

/// 只保留最近一次在线预览。规划中先占用编号，旧请求即使较晚完成也无法覆盖它。
struct Preview {
    id: String,
    account_id: String,
    uid: String,
    ready: Option<(RunParams, RunOutcome)>,
}

pub(super) struct State {
    /// 账号库（落盘）。
    pub(super) book: crate::api::accounts::Book,
    /// 每个账号一个独立 Client，token 互不干扰。
    pub(super) clients: std::collections::HashMap<String, Client>,
    /// 当前选中的账号 id。
    pub(super) current: Option<String>,
    preview: Option<Preview>,
}

pub(super) enum AccountSessionAction {
    Logout,
    Delete,
}

impl State {
    /// 从磁盘恢复所有账号的登录态。
    ///
    /// 两条来源都要看：登录成功时会写 `session.json`，但 `accounts.json` 里那一
    /// 条不一定已经跟上（uid/token 为空）。只看 book 的话，重启一次就掉登录，
    /// 用户得重新过一次极验——而 session.json 里明明有完整 token。
    pub(super) fn restore() -> Self {
        let book = restore_account_book(&session::data_dir());
        let mut clients = std::collections::HashMap::new();
        for a in &book.accounts {
            if a.logged_in() {
                clients.insert(a.id.clone(), make_client(&a.uid, &a.token, &a.unid));
            }
        }
        let current = book
            .accounts
            .iter()
            .find(|a| a.logged_in())
            .map(|a| a.id.clone());
        if let Some(id) = &current {
            println!("[web] 恢复 {} 个账号，当前={id}", clients.len());
        }
        Self {
            book,
            clients,
            current,
            preview: None,
        }
    }

    /// 改了设备字段（机型）之后重建这个账号的 client：下一次请求就带新 cpuModel。
    ///
    /// 只重建 clients 里的条目，不动 book 里的凭据——设备字段和登录态是两回事。
    pub(super) fn rebuild_client(&mut self, uid: &str) {
        let found = self
            .book
            .accounts
            .iter()
            .find(|a| a.id == uid || a.username == uid)
            .map(|a| (a.id.clone(), a.uid.clone(), a.token.clone(), a.unid.clone()));
        if let Some((id, u, t, un)) = found {
            self.clients.insert(id, make_client(&u, &t, &un));
        }
    }

    /// 全部账号重建 client（改出口后调用）。返回重建个数。
    pub(super) fn rebuild_all_clients(&mut self) -> usize {
        let list: Vec<(String, String, String, String)> = self
            .book
            .accounts
            .iter()
            .map(|a| (a.id.clone(), a.uid.clone(), a.token.clone(), a.unid.clone()))
            .collect();
        let mut n = 0;
        for (id, u, t, un) in list {
            self.clients.insert(id, make_client(&u, &t, &un));
            n += 1;
        }
        n
    }

    /// 当前账号。
    pub(super) fn current_account(&self) -> Option<&crate::api::accounts::Account> {
        self.current.as_ref().and_then(|id| self.book.get(id))
    }

    /// 当前账号是否可发请求。
    pub(super) fn logged_in(&self) -> bool {
        self.current_account()
            .is_some_and(super::super::api::accounts::Account::logged_in)
    }

    /// 当前账号的 Client。
    pub(super) fn client(&self) -> Option<&Client> {
        self.current.as_ref().and_then(|id| self.clients.get(id))
    }

    /// 某账号的 Client。
    pub(super) fn client_of(&self, id: &str) -> Option<&Client> {
        self.clients.get(id)
    }

    /// 切换账号或重新登录都会结束原会话的预览，即使再次选中了相同账号。
    pub(super) fn set_current(&mut self, id: Option<String>) {
        self.preview = None;
        self.current = id;
    }

    fn preview_session(&self) -> Option<(&accounts::Account, &Client)> {
        let account = self.current_account()?;
        let client = self.client()?;
        (account.logged_in()
            && client.creds.uid.as_deref() == Some(&account.uid)
            && client.creds.token.as_deref() == Some(&account.token))
        .then_some((account, client))
    }

    /// 在释放状态锁、发起规划请求前确定会话。离线预览没有可提交的编号。
    pub(super) fn begin_preview(&mut self) -> Option<(String, Client)> {
        self.preview = None;
        let (account, client) = self.preview_session()?;
        let client = client.clone();
        let id = crate::api::client::uuid_v4();
        self.preview = Some(Preview {
            id: id.clone(),
            account_id: account.id.clone(),
            uid: account.uid.clone(),
            ready: None,
        });
        Some((id, client))
    }

    fn preview_client(&self, id: &str) -> Option<&Client> {
        let preview = self.preview.as_ref()?;
        let (account, client) = self.preview_session()?;
        (preview.id == id && preview.account_id == account.id && preview.uid == account.uid)
            .then_some(client)
    }

    /// 只允许当前预览完成一次，保存后不可替换用户看到的结果。
    pub(super) fn save_preview(
        &mut self,
        id: &str,
        params: RunParams,
        outcome: RunOutcome,
    ) -> bool {
        if self.preview_client(id).is_none() {
            return false;
        }
        let Some(preview) = self.preview.as_mut() else {
            return false;
        };
        if preview.ready.is_some() {
            return false;
        }
        preview.ready = Some((params, outcome));
        true
    }

    /// 在同一次加锁期间核对归属并移出预览，网络请求开始前即不可重复使用。
    pub(super) fn take_preview(
        &mut self,
        id: &str,
        expected_uid: Option<&str>,
    ) -> Result<(String, Client, RunParams, RunOutcome), Error> {
        // 兼容原有 expectUid，比较的是本地账号 id。
        if expected_uid.is_some_and(|want| self.current.as_deref() != Some(want)) {
            return Err(ErrorKind::client(
                "当前账号与指定账号不一致，请核对账号并重新生成轨迹".into(),
            ));
        }
        let invalid =
            || ErrorKind::client("预览已失效或已使用，请确认登录账号并重新生成轨迹".into());
        let client = self.preview_client(id).ok_or_else(invalid)?.clone();
        let preview = self.preview.as_mut().ok_or_else(invalid)?;
        let (params, outcome) = preview
            .ready
            .take()
            .ok_or_else(|| ErrorKind::client("轨迹尚未生成成功，请重新生成轨迹".into()))?;
        let owner = preview.account_id.clone();
        self.preview = None;
        Ok((owner, client, params, outcome))
    }

    /// 用新登录结果更新一个账号。
    pub(super) fn apply_login(&mut self, id: &str, p: &UserProfile) {
        if let Some(a) = self.book.get_mut(id) {
            a.uid = p.uid.clone();
            a.token = p.token.clone();
            a.unid = p.unid.clone();
            a.name = p.name.clone();
            a.school = p.campus_name.clone();
            a.last_login_ms = crate::crypto::envelope::now_ms();
            // 能登录成功就说明凭据有效，标记启用；否则 login-all 会一直跳过它
            a.enabled = true;
        }
        self.clients
            .insert(id.to_string(), make_client(&p.uid, &p.token, &p.unid));
        self.set_current(Some(id.to_string()));
        let _ = crate::api::accounts::save(&self.book);
        // 同步写一份 session.json，让 CLI 也能直接用（原来只有 Web 有登录态，
        // CLI 永远报「未登录」）。
        let sess = crate::api::session::Session {
            username: self
                .book
                .get(id)
                .map(|account| account.username.clone())
                .unwrap_or_default(),
            uid: p.uid.clone(),
            token: p.token.clone(),
            unid: p.unid.clone(),
            name: p.name.clone(),
            campus_name: p.campus_name.clone(),
            depart: p.depart.clone(),
            grade_class: p.grade_class.clone(),
            ..Default::default()
        };
        let _ = crate::api::session::save_session(&sess);
    }

    pub(super) fn persist(&self) {
        if let Err(e) = crate::api::accounts::save(&self.book) {
            eprintln!("保存账号库失败: {e}");
        }
    }

    pub(super) fn end_account_session(
        &mut self,
        dir: &Path,
        id: &str,
        action: AccountSessionAction,
    ) -> Result<bool, Error> {
        let mut book = self.book.clone();
        match action {
            AccountSessionAction::Logout => {
                let account = book
                    .get_mut(id)
                    .ok_or_else(|| ErrorKind::client("账号不存在".into()))?;
                account.token.clear();
                account.uid.clear();
                account.unid.clear();
            }
            AccountSessionAction::Delete => {
                if !book.remove(id) {
                    return Err(ErrorKind::client("账号不存在".into()));
                }
            }
        }
        // 先清理会话，再保存账号库，避免 Web 重启时恢复已退出或删除的账号。
        session::clear_session_if_below(dir, |cached| {
            session_owner(&self.book, cached)
                .is_some_and(|index| self.book.accounts[index].id == id)
        })?;
        accounts::save_in_dir(dir, &book)?;

        self.book = book;
        self.clients.remove(id);
        let was_current = self.current.as_deref() == Some(id);
        if was_current {
            self.set_current(None);
        }
        Ok(was_current)
    }
}

pub(super) fn restore_account_book(dir: &Path) -> accounts::Book {
    let mut book = accounts::load_in_dir(dir);
    // 读时迁移：旧 v1 密文升级成 v2（随机 salt+IV），有升级才落盘一次。
    if accounts::upgrade_legacy_passwords(&mut book) > 0 {
        let _ = accounts::save_in_dir(dir, &book);
    }
    let cached = session::load_session_below(dir);
    if !cached.is_valid() {
        return book;
    }
    if let Some(index) = session_owner(&book, &cached) {
        let account = &mut book.accounts[index];
        if !account.logged_in() {
            account.uid = cached.uid;
            account.token = cached.token;
            account.unid = cached.unid;
        }
    } else {
        // 旧版本可能只存了 session.json，补回账号行，密码留空。
        book.accounts.push(accounts::Account {
            id: cached.uid.clone(),
            username: cached.username,
            uid: cached.uid,
            token: cached.token,
            unid: cached.unid,
            name: cached.name,
            school: cached.campus_name,
            enabled: true,
            ..Default::default()
        });
    }
    book
}

pub(super) fn session_owner(book: &accounts::Book, cached: &session::Session) -> Option<usize> {
    if !cached.is_valid() {
        return None;
    }
    book.accounts
        .iter()
        .position(|account| account.id == cached.uid || account.uid == cached.uid)
        .or_else(|| {
            book.accounts.iter().position(|account| {
                account.uid.is_empty()
                    && !cached.username.is_empty()
                    && account.username == cached.username
            })
        })
}

/// 对某个账号发一次服务端退出，失败也返回 false 而不是报错。
///
/// 优先用内存里的 client；没有（进程刚重启、或者这个账号还没被激活过）
/// 就用存盘的 uid/token 临时建一个，只为发这一个请求。
///
/// 这一步不能省。重启后直接删账号时内存里没有 client，如果就此跳过，
/// 服务端会话仍然活着，账号在服务端还是「已登录」——下次登录 10121 并
/// 锁一小时。用户视角就是「我明明删了，怎么还锁我」。
pub(super) fn remote_logout(state: &mut State, id: &str) -> bool {
    if let Some(client) = state.clients.get_mut(id) {
        return crate::api::login::logout(client).unwrap_or(false);
    }
    let Some(account) = state.book.get(id).filter(|account| account.logged_in()) else {
        return false;
    };
    let mut client = make_client(&account.uid, &account.token, &account.unid);
    crate::api::login::logout(&mut client).unwrap_or(false)
}

pub(super) fn make_client(uid: &str, token: &str, unid: &str) -> Client {
    // 每个账号独立的 device_id，避免被按设备聚合。
    //
    // 作用域必须和登录时完全一致：登录前不知道 uid，用的是手机号。
    // 之前这里传 uid、登录时传手机号，同一个账号会算出两套 device_id，
    // 服务端当成两台手机，直接触发 10121「此账号已在其他设备登录」并把
    // 账号锁一小时。
    let mut c = Client::new(DeviceProfile::for_account(&device_scope(uid)));
    c.creds = crate::api::client::Credentials {
        uid: Some(uid.to_string()),
        token: Some(token.to_string()),
        unid: Some(unid.to_string()),
    };
    c
}

/// 设备作用域：一个账号有且只有一套 `device_id`。
///
/// 账号库里 id 是 uid、username 是手机号。登录前后拿到的标识不同，但必须
/// 映射到同一个作用域，否则就是「换手机登录」。
pub(super) fn device_scope(id_or_username: &str) -> String {
    let book = crate::api::accounts::load();
    // id 命中就直接用 username，保证和登录时一致
    if let Some(a) = book.accounts.iter().find(|a| a.id == id_or_username)
        && !a.username.is_empty()
    {
        return a.username.clone();
    }
    // 传进来本来就是手机号
    id_or_username.to_string()
}

/// 取全局状态锁，**中毒也恢复**。
///
/// 默认的 `lock()` 在某次持锁线程 panic 之后会永久返回 `Err`——`PoisonError`
/// 是粘的，之后每一个请求都跟着失败，整个控制台只能重启。对一个本机单进程
/// 控制台来说，"数据可能不一致" 远好过 "必须重启"，所以这里强制取回内层值
/// 并留一行日志，至少让现象可见。
pub(super) fn lock_state(state: &Shared) -> std::sync::MutexGuard<'_, State> {
    state.lock().unwrap_or_else(|e| {
        eprintln!("! [state] 状态锁已中毒（有线程持锁时 panic 过），强制恢复继续");
        e.into_inner()
    })
}

#[cfg(test)]
mod tests {
    use super::device_scope;
    use super::*;
    use crate::test_support::{TestDir, assert_isolated};
    impl State {
        /// 只有测试在用：真实启动走 `restore`。
        pub(super) fn new() -> Self {
            Self {
                book: crate::api::accounts::Book::default(),
                clients: std::collections::HashMap::new(),
                current: None,
                preview: None,
            }
        }
    }
    fn saved_account(id: &str, uid: &str, username: &str) -> accounts::Account {
        accounts::Account {
            id: id.into(),
            uid: uid.into(),
            username: username.into(),
            token: format!("test-key-{id}"),
            unid: "test-unid".into(),
            password_enc: "saved-password".into(),
            name: "同名测试账号".into(),
            enabled: true,
            ..Default::default()
        }
    }

    fn fixture(name: &str) -> (TestDir, State) {
        let temp = TestDir::new(name);
        let dir = temp.data();
        assert_isolated(&dir, "Web 账号会话");
        let mut state = State::new();
        state.book.upsert(saved_account("first", "uid-a", "user-a"));
        state
            .book
            .upsert(saved_account("second", "uid-b", "user-b"));
        state.current = Some("first".into());
        accounts::save_in_dir(&dir, &state.book).unwrap();
        (temp, state)
    }

    fn cache_session(dir: &Path, uid: &str, username: &str) {
        let cached = session::Session {
            uid: uid.into(),
            username: username.into(),
            token: "test-cached-key".into(),
            unid: "test-cached-unid".into(),
            name: "同名测试账号".into(),
            ..Default::default()
        };
        session::save_session_below(dir, &cached).unwrap();
    }

    fn preview_fixture() -> (TestDir, State) {
        let (temp, mut state) = fixture("web-preview");
        for account in &state.book.accounts {
            let device = DeviceProfile::for_account_in(temp.home(), &account.id);
            let client = Client::new(device).with_credentials(crate::api::client::Credentials {
                uid: Some(account.uid.clone()),
                token: Some(account.token.clone()),
                unid: Some(account.unid.clone()),
            });
            state.clients.insert(account.id.clone(), client);
        }
        (temp, state)
    }

    // 只合成本地测试分段，预览的保存与消费不依赖联网规划。
    fn sample_preview() -> (RunParams, RunOutcome) {
        let params = RunParams {
            distance_m: 25.0,
            duration_sec: 10,
            steps: Some(26),
            start_at_ms: Some(1234),
            ..Default::default()
        };
        let timed = [(0.0, 0.0, 1234), (25.0 / 111_320.0, 0.0, 11_234)];
        let sim = crate::track::simulate(
            &timed,
            &crate::track::SimParams {
                total_distance_m: params.distance_m,
                total_sec: params.duration_sec,
                start_ms: timed[0].2,
                target_steps: params.steps,
                ..Default::default()
            },
        )
        .unwrap();
        let outcome = RunOutcome {
            policy: crate::api::policy::PolicyInfo::default(),
            fence: None,
            points: crate::api::points::PointsContext::default(),
            track_points: timed.len(),
            actual_length_m: sim.actual_length_m,
            total_steps: sim.total_steps,
            avg_cadence: sim.avg_cadence,
            report: crate::track::Report { issues: vec![] },
            track: timed
                .into_iter()
                .map(|(lat, lon, time_ms)| crate::track::TrackPoint { lat, lon, time_ms })
                .collect(),
            sim,
            start_ms: timed[0].2,
            real_length_m: 25,
            obs_keys: vec![],
            submitted: false,
            record_id: None,
            submission_points: vec![
                serde_json::json!({"totalTime":0}),
                serde_json::json!({"totalTime":10}),
            ],
            fixed: vec![],
            track_mode: "route",
            stadium_fallback: false,
        };
        (params, outcome)
    }

    #[test]
    fn only_newest_preview_can_finish_and_be_consumed_once() {
        let (_temp, mut state) = preview_fixture();
        let (old, _) = state.begin_preview().unwrap();
        let (id, _) = state.begin_preview().unwrap();
        assert_ne!(old, id);
        assert!(state.take_preview(&id, None).is_err());
        let (params, outcome) = sample_preview();
        assert!(state.save_preview(&id, params.clone(), outcome.clone()));
        assert!(!state.save_preview(&old, params.clone(), outcome.clone()));
        assert!(!state.save_preview(&id, params.clone(), outcome.clone()));
        assert!(state.take_preview(&old, None).is_err());
        // expectUid 沿用本地 id，拒绝错误参数后，正确的编号仍然可以消费。
        assert!(state.take_preview(&id, Some("uid-a")).is_err());
        let (owner, client, saved, plan) = state.take_preview(&id, Some("first")).unwrap();
        assert_eq!(owner, "first");
        assert_eq!(client.creds.uid.as_deref(), Some("uid-a"));
        assert_eq!(saved.steps, params.steps);
        assert_eq!(saved.start_at_ms, Some(plan.start_ms));
        assert_eq!(plan.track[1].time_ms, outcome.track[1].time_ms);
        assert_eq!(plan.sim.speeds, outcome.sim.speeds);
        assert_eq!(plan.submission_points, outcome.submission_points);
        assert!(state.take_preview(&id, None).is_err());
        assert!(!state.save_preview(&id, params, outcome));
    }

    #[test]
    fn simultaneous_submissions_take_the_same_preview_only_once() {
        let (_temp, mut state) = preview_fixture();
        let (id, _) = state.begin_preview().unwrap();
        let (params, outcome) = sample_preview();
        assert!(state.save_preview(&id, params, outcome));
        let shared = Arc::new(Mutex::new(state));
        let take = || lock_state(&shared).take_preview(&id, None).is_ok();
        std::thread::scope(|scope| {
            let other = scope.spawn(take);
            assert_ne!(take(), other.join().unwrap());
        });
    }

    #[test]
    fn replacement_switch_and_relogin_invalidate_saved_and_pending_previews() {
        let (_temp, mut state) = preview_fixture();
        let (params, outcome) = sample_preview();
        let (old, _) = state.begin_preview().unwrap();
        assert!(state.save_preview(&old, params.clone(), outcome.clone()));
        let (pending, _) = state.begin_preview().unwrap();
        assert!(state.take_preview(&old, None).is_err());
        state.set_current(Some("second".into()));
        state.set_current(Some("first".into()));
        assert!(!state.save_preview(&pending, params.clone(), outcome.clone()));

        let (id, _) = state.begin_preview().unwrap();
        assert!(state.save_preview(&id, params, outcome));
        state.set_current(Some("first".into()));
        assert!(state.take_preview(&id, None).is_err());
    }

    #[test]
    fn preview_requires_a_matching_authenticated_client() {
        let (_temp, mut state) = preview_fixture();
        let (id, _) = state.begin_preview().unwrap();
        let (params, outcome) = sample_preview();
        assert!(state.save_preview(&id, params, outcome));
        state.clients.get_mut("first").unwrap().creds.uid = Some("uid-b".into());
        assert!(state.take_preview(&id, None).is_err());
        assert!(state.begin_preview().is_none());
        state.set_current(None);
        assert!(state.begin_preview().is_none());
    }

    #[test]
    fn ending_session_discards_only_the_owners_preview() {
        for action in [AccountSessionAction::Logout, AccountSessionAction::Delete] {
            let (temp, mut state) = preview_fixture();
            let (id, _) = state.begin_preview().unwrap();
            let (params, outcome) = sample_preview();
            assert!(state.save_preview(&id, params, outcome));
            state
                .end_account_session(&temp.data(), "second", AccountSessionAction::Logout)
                .unwrap();
            assert!(state.preview.is_some());
            state
                .end_account_session(&temp.data(), "first", action)
                .unwrap();
            assert!(state.preview.is_none());
            assert!(state.take_preview(&id, None).is_err());
        }
    }

    #[test]
    fn reloading_after_logout_keeps_saved_account_without_login() {
        let (temp, mut state) = fixture("web-logout-restart");
        let dir = temp.data();
        // 模拟旧版 Web 只在会话文件里保存了 UID 和令牌。
        cache_session(&dir, "uid-a", "");

        assert!(
            state
                .end_account_session(&dir, "first", AccountSessionAction::Logout)
                .unwrap()
        );
        assert!(state.current.is_none());
        assert!(!dir.join("session.json").exists());

        let restored = restore_account_book(&dir);
        let first = restored.get("first").unwrap();
        assert!(!first.logged_in());
        assert!(first.unid.is_empty());
        assert_eq!(first.password_enc, "saved-password");
        assert!(restored.get("second").unwrap().logged_in());
    }

    #[test]
    fn reloading_after_delete_does_not_resurrect_the_account() {
        let (temp, mut state) = fixture("web-delete-restart");
        let dir = temp.data();
        cache_session(&dir, "uid-b", "user-b");

        assert!(
            !state
                .end_account_session(&dir, "second", AccountSessionAction::Delete)
                .unwrap()
        );
        assert_eq!(state.current.as_deref(), Some("first"));
        assert!(!dir.join("session.json").exists());

        let restored = restore_account_book(&dir);
        assert!(restored.get("first").unwrap().logged_in());
        assert_eq!(restored.accounts.len(), 1);
        assert!(restored.get("second").is_none());
    }

    #[test]
    fn logout_preserves_a_legacy_session_until_its_owner_logs_out() {
        let (temp, mut state) = fixture("web-logout-other-session");
        let dir = temp.data();
        let second = state.book.get_mut("second").unwrap();
        second.uid.clear();
        second.token.clear();
        cache_session(&dir, "uid-b", "user-b");

        state
            .end_account_session(&dir, "first", AccountSessionAction::Logout)
            .unwrap();

        let restored = restore_account_book(&dir);
        assert!(!restored.get("first").unwrap().logged_in());
        assert!(restored.get("second").unwrap().logged_in());
        assert_eq!(session::load_session_below(&dir).uid, "uid-b");

        state
            .end_account_session(&dir, "second", AccountSessionAction::Logout)
            .unwrap();
        assert!(!dir.join("session.json").exists());
        assert!(
            !restore_account_book(&dir)
                .get("second")
                .unwrap()
                .logged_in()
        );
    }

    #[test]
    fn malformed_session_is_preserved_and_does_not_prevent_logout() {
        let (temp, mut state) = fixture("web-logout-corrupt-session");
        let dir = temp.data();
        let path = dir.join("session.json");
        std::fs::write(&path, b"\xffmalformed").unwrap();

        state
            .end_account_session(&dir, "first", AccountSessionAction::Logout)
            .unwrap();

        assert_eq!(std::fs::read(path).unwrap(), b"\xffmalformed");
        assert!(!restore_account_book(&dir).get("first").unwrap().logged_in());
    }

    #[test]
    fn session_io_error_leaves_account_state_unchanged() {
        let (temp, mut state) = fixture("web-logout-session-error");
        let dir = temp.data();
        std::fs::create_dir(dir.join("session.json")).unwrap();

        assert!(
            state
                .end_account_session(&dir, "first", AccountSessionAction::Logout)
                .is_err()
        );
        assert!(state.book.get("first").unwrap().logged_in());
        assert!(
            accounts::load_in_dir(&dir)
                .get("first")
                .unwrap()
                .logged_in()
        );
    }

    // ---- merged from former `mod device_scope_tests` ----

    /// 登录前后必须算出同一个设备作用域。
    ///
    /// 登录前只知道手机号、登录后只知道 uid。两者若映射到不同 scope，
    /// 就会生成两套 device_id，服务端当成两台手机，触发 10121
    /// 「此账号已在其他设备登录」并把账号锁一小时。
    #[test]
    fn device_scope_is_stable_across_login() {
        assert_eq!(device_scope("13900000000"), "13900000000");
        assert_eq!(device_scope("99999"), "99999");
        for _ in 0..3 {
            assert_eq!(device_scope("13900000000"), device_scope("13900000000"));
        }
    }
}
