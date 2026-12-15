/* ---------- 登录 ---------- */
$('btn').onclick = async () => {
  const u = $('u').value.trim(), p = $('p').value;
  if (!u || !p) return setMsg('手机号和密码都要填', 'err');
  $('btn').disabled = true;
  $('pickerBack').disabled = true;
  setMsg('登录中…');
  try {
    const me = await api('/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: u, password: p })
    });
    $('p').value = '';
    enter(me);
    await loadAccounts();
  } catch (e) {
    setMsg(e.message, 'err');
  } finally {
    $('btn').disabled = false;
    $('pickerBack').disabled = false;
  }
};
$('p').onkeydown = e => { if (e.key === 'Enter') $('btn').click(); };
function setMsg(t, cls) { const m = $('msg'); m.textContent = t; m.className = 'msg ' + (cls || ''); }

/* ---------- 进入主界面 ---------- */
function enter(me) {
  // 账号切换时清除上一次预览中的个人参考值，并使仍在等待的预览失效。
  if (recordsGeneration) resetRouteLayers();
  $('login').style.display = 'none';
  $('entry').hidden = true;
  $('app').style.display = 'block';
  $('ava').textContent = (me.name || me.username || '?').slice(0, 1);
  $('uname').textContent = me.name || me.username;
  $('uinfo').textContent = [me.campus_name || me.school, me.depart, me.grade_class].filter(Boolean).join(' · ') || '账号管理';
  initMap();
  requestAnimationFrame(() => map?.invalidateSize());
  loadRecords();
  loadEgress();
}

/* 出口 IP 自检（#10）：亮出提交时服务端用的公网出口 IP，不伪造、不选路。
   IP 字符串来自外部接口，只走 textContent/title，不进 innerHTML。
   失败显示「出口未知」——它是自检项，不影响提交，也不弹错。 */
async function loadEgress() {
  const t = $('egressTag');
  if (!t) return;
  try {
    const j = await api('/api/egress-ip');
    if (j && j.ok) {
      t.textContent = '出口 ' + j.ip;
      t.title = '提交出口 IP（探测源 ' + j.source + '）。';
    } else {
      t.textContent = '出口未知';
      t.title = '公网出口探测失败（不影响提交，可忽略；有代理或断外网时常见）';
    }
  } catch (_) {
    t.textContent = '出口未知';
    t.title = '公网出口探测失败（不影响提交，可忽略）';
  }
}
$('logout').onclick = async () => {
  // 退出登录 = 让服务端 token 失效 + 清本地登录态。
  // 账号和存盘密码都留着，下次打开页面点「重登」即可，不用重新输密码。
  discardPreview();
  const btn = $('logout');
  btn.disabled = true;
  btn.textContent = '退出中…';
  try {
    const r = await api('/api/logout', {
      method: 'POST',
      cache: 'no-store'
    });
    // 服务端可能没确认（网络/接口失败）。本地照清，但得让用户知道会话
    // 还活着——不说一声，半小时内重登就会撞 10121 锁一小时。
    if (!r.remoteLogout) {
      alert('本地已退出，但服务端没有确认（网络或接口失败）。\n半小时内别重登，否则可能被锁一小时。');
    }
  } catch (e) {
    alert('退出登录失败：' + e.message);
    btn.disabled = false;
    btn.textContent = '退出登录';
    return;
  }
  // 清掉本地残留，避免任何 form/地图状态带回来
  try { localStorage.clear(); sessionStorage.clear(); } catch (_) {}
  rememberConsoleToken(consoleToken);
  location.replace(location.origin + location.pathname);
};
$('reload').onclick = loadRecords;
