/* ---------- 记分跑：学期进度 ---------- */
$('semBtn').onclick = async () => {
  const btn = $('semBtn');
  btn.disabled = true;
  $('semOut').innerHTML = '<div class="hint"><span class="spin"></span> 查询中…</div>';
  try {
    const r = await api('/api/semester');
    if (r.summaryError) {
      $('semOut').innerHTML = `<div class="msg err">${esc(r.summaryError)}</div>`;
      return;
    }
    const sm = r.summary || {};
    const g = r.goal || {};
    const done = sm.semesterValidDis || 0;
    const target = g.targetDis || 0;
    const pct = target > 0 ? Math.min(100, done / target * 100) : 0;
    $('semOut').innerHTML = `
      <div class="kv"><span>学期</span><b>${esc(sm.sname || '—')}</b></div>
      <div class="kv"><span>有效里程</span><b>${(done/1000).toFixed(2)} km</b></div>
      <div class="kv"><span>累计里程</span><b>${((sm.semesterDis||0)/1000).toFixed(2)} km</b></div>
      ${(g.goalMethod === 2 && !(sm.semesterCount || 0)) ? `
      <div class="kv"><span>次数</span><b class="warn">本校按里程考核，服务端不统计次数</b></div>` : `
      <div class="kv"><span>有效次数</span><b>${sm.semesterValidCount || 0} 次</b></div>
      <div class="kv"><span>累计次数</span><b>${sm.semesterCount || 0} 次</b></div>`}
      <div class="kv"><span>有效率</span><b class="${(sm.validRatio||0) < 0.9 ? 'warn' : 'ok'}">${((sm.validRatio||0)*100).toFixed(1)}%</b></div>
      ${target > 0 ? `
        <div class="kv"><span>目标</span><b>${(target/1000).toFixed(1)} km / ${g.targetCount || 0} 次</b></div>
        <div class="kv"><span>还差</span><b class="${pct >= 100 ? 'ok' : 'warn'}">${Math.max(0, (target-done)/1000).toFixed(2)} km</b></div>
        <div class="kv"><span>学期剩余</span><b class="${g.daysLeft < 7 ? 'err' : ''}">${g.daysLeft >= 0 ? g.daysLeft + ' 天' : '已结束'}</b></div>
        <div style="margin-top:10px;height:8px;background:var(--line-soft);border-radius:4px;overflow:hidden">
          <div style="width:${pct}%;height:100%;background:${pct>=100?'var(--ok)':'var(--accent)'}"></div>
        </div>
        <div class="hint" style="margin-top:6px">完成 ${pct.toFixed(1)}%</div>
      ` : '<div class="hint" style="margin-top:8px">未取到学期目标</div>'}
      ${r.goalError ? `<div class="msg warn" style="margin-top:6px">${esc(r.goalError)}</div>` : ''}`;
  } catch (e) {
    $('semOut').innerHTML = `<div class="msg err">${esc(e.message)}</div>`;
  } finally {
    btn.disabled = false;
  }
};
