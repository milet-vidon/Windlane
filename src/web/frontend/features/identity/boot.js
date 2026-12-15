/* ---------- 启动 ---------- */
function showLogin() {
  document.querySelectorAll('dialog[open]').forEach(dialog => dialog.close());
  $('entry').hidden = false;
  $('app').style.display = 'none';
  $('picker').style.display = 'none';
  $('login').style.display = '';
}

function showConsoleUnlock(rejected) {
  showLogin();
  $('consoleMsg').textContent = rejected ? '控制台口令不正确，请重试' : '';
  rememberConsoleToken('');
  $('accountLogin').hidden = true;
  $('consoleUnlock').hidden = false;
  $('consoleToken').focus();
}

async function boot(candidate) {
  let me;
  try {
    me = await api('/api/me', candidate ? { headers: { 'X-Pace-Token': candidate } } : undefined);
  } catch (e) {
    // Only the console password failure is 401 + console_auth; a vendor session
    // expiring is 401 + auth and must show its message instead of the unlock box.
    if (e.status === 401 && e.kind === 'console_auth') {
      showConsoleUnlock(candidate || consoleToken);
      return;
    }
    if (e.status !== 200) {
      if (candidate) {
        $('consoleMsg').textContent = e.message;
      } else {
        showLogin();
        setMsg(e.message, 'err');
      }
      return;
    }
  }
  if (candidate) {
    rememberConsoleToken(candidate);
    devInit();
    egLoad();
  }
  $('consoleUnlock').hidden = true;
  $('accountLogin').hidden = false;
  if (me) {
    $('picker').style.display = 'none';
    enter(me);
    await loadAccounts();
    return;
  }
  // 未登录时优先显示已有账号的选择界面。
  showLogin();
  try {
    const r = await api('/api/accounts');
    const usable = (r.accounts || []).filter(a => a.hasPassword);
    if (usable.length) showPicker(usable, r);
  } catch (e) {
    if (e.status === 401 && e.kind === 'console_auth') showConsoleUnlock(consoleToken);
    else setMsg(e.message, 'err');
  }
}

$('consoleUnlock').onsubmit = async (e) => {
  e.preventDefault();
  const input = $('consoleToken');
  const btn = $('consoleUnlockBtn');
  if (!input.value || btn.disabled) return;
  const candidate = input.value;
  input.value = '';
  $('consoleMsg').textContent = '';
  btn.disabled = true;
  try {
    await boot(candidate);
  } finally {
    btn.disabled = false;
  }
};

function showPicker(list, r) {
  $('login').style.display = 'none';
  $('entry').hidden = false;
  const box = $('picker');
  box.style.display = 'flex';
  box.innerHTML = `
    <div class="pick-card">
      <div class="eyebrow">WINDLANE <i></i> RUNNING</div>
      <h1>选择账号</h1>
      <p class="sub">选择已保存的账号，继续查看跑步记录。</p>
      <div class="pick-group">
      ${list.map(a => `
        <button class="pick-item" data-id="${esc(a.id)}">
          <span class="pick-avatar" aria-hidden="true">${esc(Array.from(a.label || a.username || '·')[0])}</span>
          <span class="pick-content"><b>${esc(a.label)}</b>
            <span class="sub2"><span>${esc(a.username)}</span><span>${esc(a.school || '—')}</span></span></span>
          <span class="pick-arrow">${windIcon('arrow-right')}</span>
        </button>`).join('')}
      </div>
      <button class="ghost" id="pickOther">${windIcon('plus')}用其他账号登录</button>
      <div class="msg" id="pickMsg" role="status"></div>
    </div>`;

  box.querySelectorAll('button[data-id]').forEach(b => {
    b.onclick = async () => {
      if (b.disabled) return;
      // 登录请求没结算前禁用本卡片所有账号按钮，避免双击/连点重复提交
      box.querySelectorAll('button[data-id]').forEach(x => { x.disabled = true; });
      $('pickOther').disabled = true;
      const m = $('pickMsg');
      m.textContent = '登录中…';
      m.className = 'msg';
      try {
        const res = await api('/api/accounts/' + encodeURIComponent(b.dataset.id) + '/login', { method: 'POST' });
        box.style.display = 'none';
        $('picker').innerHTML = '';
        const account = list.find(item => String(item.id) === b.dataset.id);
        enter({ name: res.name || account?.label, uid: res.uid, school: account?.school });
        await loadAccounts();
      } catch (e) {
        $('pickOther').disabled = false;
        m.textContent = e.message;
        m.className = 'msg err';
        box.querySelectorAll('button[data-id]').forEach(x => { x.disabled = false; });
      }
    };
  });
  $('pickOther').onclick = () => {
    box.style.display = 'none';
    box.innerHTML = '';
    $('login').style.display = 'flex';
    $('pickerBack').hidden = false;
    $('pickerBack').onclick = () => {
      $('p').value = '';
      setMsg('');
      showPicker(list, r);
    };
    $('u').focus();
  };
}

boot();
