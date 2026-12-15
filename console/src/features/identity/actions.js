$('accAdd').onclick = async () => {
  const u = $('accUser').value.trim();
  const p = $('accPass').value;
  const m = $('accMsg');
  if (!u || !p) { m.textContent = '手机号和密码都要填'; m.className = 'msg err'; return; }
  previewInputsChanged();
  const btn = $('accAdd');
  busy(btn, true);
  m.textContent = '登录中（极验本地求解，可能要几秒）…';
  m.className = 'msg';
  try {
    const r = await api('/api/accounts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: u, password: p })
    });
    m.textContent = `已添加：${r.name || r.uid}`;
    $('accUser').value = '';
    $('accPass').value = '';
    await loadAccounts();
    await boot();
  } catch (e) {
    m.textContent = e.message;
    m.className = 'msg err';
  } finally {
    busy(btn, false);
  }
};

$('accLoginAll').onclick = async () => {
  const m = $('accMsg');
  previewInputsChanged();
  const btn = $('accLoginAll');
  busy(btn, true);
  m.textContent = '批量登录中…';
  m.className = 'msg';
  try {
    const r = await api('/api/accounts/login-all', { method: 'POST' });
    m.textContent = `完成：${r.ok}/${r.total} 个成功`;
    const bad = (r.results || []).filter(x => !x.ok);
    if (bad.length) {
      m.textContent += ' · 失败：' + bad.map(x => x.error).slice(0, 3).join('；');
      m.className = 'msg warn';
    }
    await loadAccounts();
  } catch (e) {
    m.textContent = e.message;
    m.className = 'msg err';
  } finally {
    busy(btn, false);
  }
};

$('accBatch').onclick = async () => {
  const dist = parseFloat($('rDist').value);
  const dur = readDur(dist);
  const mode = parseInt($('rRunMode').value, 10) || 1;
  const modeName = {1: '记分跑', 4: '户外跑'}[mode] || '记分跑';
  if (!(dist > 0) || !(dur > 0)) { $('accMsg').textContent = '请在路线设置中填好距离和时长'; return; }
  if ($('rMode').value === 'history') { $('accMsg').textContent = '复用历史路线暂不支持批量提交，请用「真实提交」单账号提交'; return; }
  let st = null;
  try { st = await resolveStartAt(); } catch (e) { if (e.message !== '已取消') return; }
  const when = st ? `${st.startText} ~ ${st.stopText}` : '现在开始';
  if (!confirm(`所有已登录账号都跑 ${dist} km / ${dur} 分钟（${modeName}）？\n时间：${when}\n\n账号之间间隔 8 秒，避免同 IP 高频。`)) return;

  const m = $('accMsg');
  const btn = $('accBatch');
  busy(btn, true);
  m.textContent = '批量提交中，别关页面…';
  m.className = 'msg';
  try {
    const r = await api('/api/batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        distance: dist, duration: dur,
        runMode: mode === 1 ? 1 : 2,
        // 跑法选什么就发什么：1 记分跑 / 4 户外跑（自由跑，实测同一类）。
        sportType: mode, gapMs: 8000,
        ...altBody(),
        // 批量跑同样要带中心点：不带的话后端只能用默认兜底坐标（成都），
        // 外地的打卡点会围出一个上千公里的闭环（#85）。
        ...locBody(),
        startAtMs: (st ? st.startMs : undefined)
      })
    });
    const lines = (r.results || []).map(x => {
      if (x.ok && x.submitted) return `✓ ${esc(x.id)} → 记录 #${esc(x.recordId)}`;
      if (x.ok) return `· ${esc(x.id)} 未提交`;
      return `✗ ${esc(x.id)} → ${esc(x.error)}`;
    });
    m.innerHTML = `<b>完成：${r.submitted}/${r.total} 个已提交</b><pre class="mono" style="font-size:11px;white-space:pre-wrap;max-height:240px;overflow:auto;margin-top:6px">${lines.join('\n')}</pre>`;
    m.className = r.submitted === r.total ? 'msg ok' : 'msg warn';
    await loadAccounts();
  } catch (e) {
    m.textContent = e.message;
    m.className = 'msg err';
  } finally {
    busy(btn, false);
  }
};
