// 真实提交只消费已确认的在线预览。取消确认保留预览，发送后即使超时也不重试。
$('runBtn').disabled = true;
$('runBtn').onclick = async () => {
  if (submittingPreview) return;
  const preview = currentPreview;
  if (!preview?.previewId) return setOut('请先生成可提交的在线轨迹。', true);
  if (!isCurrentPreview(preview)) return;
  const {previewId, startTimeMs, stopTimeMs, actualLength, steps, sportType} = preview;
  const modeName = sportType === 4 ? '户外跑' : '记分跑';
  const displayTime = ms => new Date(ms).toLocaleString('zh-CN', {hour12:false});
  const duration = fmtDur((stopTimeMs - startTimeMs) / 1000);
  if (!confirm(`确认按预览路线提交${modeName}？\n${actualLength} 米 · ${duration} · ${steps} 步\n${displayTime(startTimeMs)} 至 ${displayTime(stopTimeMs)}\n\n提交后 10 分钟内不能再跑。`)) return;
  if (!isCurrentPreview(preview)) return;

  const btn = $('runBtn');
  discardPreview();
  submittingPreview = true;
  $('planBtn').disabled = true;
  busy(btn, true);
  setOut('提交中，别关页面…');
  try {
    const r = await api('/api/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({previewId})
    });
    setOut('');
    $('planOut').innerHTML = `
      <div class="msg ok" style="font-size:15px;font-weight:600">
        ${r.submitted ? '✓ 提交成功' : '未提交'}</div>
      <div class="kv"><span>记录 id</span><b>${esc(r.recordId ?? '—')}</b></div>
      <div class="kv"><span>里程</span><b>${r.distance} m</b></div>
      <div class="kv"><span>步数</span><b>${r.steps}</b></div>
      <div class="kv"><span>步频</span><b>${(r.cadence||0).toFixed(1)} 步/分</b></div>
      <div class="kv"><span>明细 key</span><b>${r.obsKeys || 0} 个已上传</b></div>
      ${r.logs && r.logs.length ? `<details style="margin-top:8px"><summary style="cursor:pointer;color:var(--dim)">流程日志</summary><pre class="mono" style="font-size:11px;max-height:240px;overflow:auto;white-space:pre-wrap">${esc(r.logs.join('\n'))}</pre></details>` : ''}`;
    loadRecords();
  } catch (e) {
    $('planOut').innerHTML = `<div class="msg err">未确认提交成功，请先查看跑步记录。</div><pre class="mono" style="font-size:11px;white-space:pre-wrap;max-height:300px;overflow:auto">${esc(e.message)}</pre>`;
  } finally {
    submittingPreview = false;
    $('planBtn').disabled = false;
    busy(btn, false);
    btn.disabled = true;
  }
};

function setOut(t, err) {
  const o = $('planOut');
  // 入参都是纯文本（静态提示或异常文案），在这里统一转义，避免调用方漏包
  o.innerHTML = t ? `<div class="msg ${err ? 'err' : ''}">${esc(t)}</div>` : '';
}
