$('planBtn').onclick = async () => {
  if (followingHistory() && !Array.isArray(window.__fences)) {
    const route = histRoute;
    await fitToAccountArea();
    if (route !== histRoute || !followingHistory() || !Array.isArray(window.__fences)) return;
  }
  if (followingHistory() && window.__fences.length && !currentHistoryCenter() && $('rRunMode').value === '1') {
    return setOut('这条轨迹没有匹配到场地，请先核对校区中心。',true);
  }
  const revision = beginRouteRequest();
  let st = null;
  try { st = await resolveStartAt(); } catch (e) { if (revision === routeRevision && e.message !== '已取消') setOut(e.message, true); return; }
  if (revision !== routeRevision) return;
  const dist = parseFloat($('rDist').value);
  const dur = readDur(dist);
  const stepsRaw = $('rSteps').value.trim();
  const steps = stepsRaw === '' ? null : parseInt(stepsRaw, 10);
  if (!(dist > 0) || !(dur > 0)) return setOut('距离和时长要填正数', true);
  if (historyMissing()) return setOut('复用历史路线模式下还没选路线：去记录里点「用这条历史路线」', true);

  const btn = $('planBtn');
  busy(btn, true);
  setOut('生成中…');
  try {
    const r = await api('/api/plan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        distance: dist, duration: dur,
        steps: (Number.isFinite(steps) && steps > 0) ? steps : 0,
        mode: submitMode(), weight: parseFloat($('rWeight').value) || undefined, lane: parseInt($('rLane').value, 10) || 1,
        preferRoads: !$('rNoRoads').checked,
        sportType: parseInt($('rRunMode').value, 10) || 1,
        runMode: (parseInt($('rRunMode').value, 10) || 1) === 1 ? 1 : 2,
        ...altBody(),
        startAtMs: (st ? st.startMs : undefined),
        ...locBody(),
        ...historyAreaBody(),
        ...endBody(),
        customPath: routeCustomPath()
      })
    });
    if (revision !== routeRevision) return;
    if (r.ok === false) {
      if (Array.isArray(r.checkpoints)) {
        // 场外点导致整批停止时，仅展示本次原始分配，避免把旧轨迹当成此次预览。
        const report = pointAreaReport(r.checkpoints,r.fence,true);
        drawPreview(null,r.fence,r.checkpoints);
        historyPointSummary(r.checkpoints,r.fence,report);
        $('llInfo').textContent = report.summary;
      } else if (historyOwnsMap()) focusHistoryPath();
      setOut(r.error || '规划未成功。请检查当前路线。',true);
      if (r.logs?.length) {
        const details = document.createElement('details');
        const title = document.createElement('summary');
        title.textContent = '流程日志';
        const log = document.createElement('pre');
        log.textContent = r.logs.join('\n');
        details.append(title,log);
        $('planOut').appendChild(details);
      }
      return;
    }
    if (historyMode() && !r.online) {
      drawPreview(activeHistoryPath(),null,[]);
      setOut('未连到在线规划服务，当前只显示选中的历史路线。');
      return;
    }
    setOut('');
    const modeTxt = historyMode() ? ($('histLap').checked ? '历史路线绕圈' : '历史路线')
      : r.mode === 'stadium' ? `操场第 ${r.lane} 道`
      : (r.mode === 'draw' ? '手绘轨迹' : '自由路线');
    const acTxt = r.stepAutocorr != null
      ? `${r.stepAutocorr.toFixed(3)} ${r.stepAutocorr < 0.1 ? '(偏低)' : '(正常)'}`
      : '-';
    const issueHtml = (r.issues && r.issues.length)
      ? r.issues.map(t => {
          const cls = t.includes('致命') ? 'err' : (t.includes('警告') ? 'warn' : '');
          return `<div class="msg ${cls}" style="margin-top:4px">${esc(t)}</div>`;
        }).join('')
      : '<div class="msg" style="margin-top:6px">自检全部通过</div>';
    const policyHtml = r.policy
      ? `<div class="kv"><span>规则最小里程</span><b>${r.policy.minDistance} m</b></div>
         <div class="kv"><span>规则有效时长</span><b>${r.policy.validTime} s</b></div>`
      : '';
    const outdoor = r.outdoor ?? ($('rRunMode').value === '4');
    const fenceHtml = outdoor ? '' : r.fence
      ? `<div class="kv"><span>围栏</span><b class="${r.fence.fallback ? 'warn' : 'ok'}">${esc(r.fence.name)}${r.fence.fallback ? `（兜底 ${Math.round(r.fence.distance)}m）` : ''}</b></div>`
      : '<div class="kv"><span>围栏</span><b class="warn">未取到</b></div>';
    const cpHtml = outdoor ? '<div class="kv"><span>打卡点</span><b>户外跑不查点</b></div>'
      : r.checkpointTotal === 0 ? '<div class="kv"><span>打卡点</span><b class="warn">未获取到点位</b></div>'
      : r.checkpointTotal != null
      ? `<div class="kv"><span>打卡点</span><b class="${r.checkpointPassed === r.checkpointTotal ? 'ok' : 'err'}">${r.checkpointPassed || 0} / ${r.checkpointTotal} 经过</b></div>`
      : '';
    $('planOut').innerHTML = `
      <div class="kv"><span>模式</span><b>${r.online ? '已连服务端' : '本地合成'} · ${modeTxt}</b></div>
      ${fenceHtml}
      ${cpHtml}
      ${policyHtml}
      <div class="kv"><span>实际里程</span><b>${r.actualLength} m</b></div>
      <div class="kv"><span>轨迹点数</span><b>${r.pointCount}</b></div>
      <div class="kv"><span>地图</span><b class="ok">${r.coords && r.coords.length ? `已画 ${r.coords.length} 点（取消勾选「预览轨迹」可隐藏）` : '没有轨迹点可画'}</b></div>
      <div class="kv"><span>时间桶</span><b>${r.bucketCount}</b></div>
      <div class="kv"><span>平均步频</span><b>${(r.avgCadence ?? 0).toFixed(1)} 步/分</b></div>
      <div class="kv"><span>步数自相关</span><b>${acTxt}</b></div>
      ${(() => {
        // 实际走的支路。请求里选「操场绕圈」不代表真绕成操场——打卡点不像
        // 操场时算法会退回路线规划，不显示出来用户会以为自己跑的是标准跑道。
        if (!r.trackMode) return '';
        const m = { stadium: '操场绕圈', route: '围栏路线', draw: '手绘轨迹' }[r.trackMode] || r.trackMode;
        if (historyMode() && r.trackMode === 'draw') return '<div class="kv"><span>实际路线</span><b>历史轨迹</b></div>';
        const warn = r.stadiumFallback;
        return `<div class="kv"><span>实际路线</span><b class="${warn ? 'err' : 'ok'}">${esc(m)}${warn ? '（操场判定失败，已退回路线规划）' : ''}</b></div>`;
      })()}
      <div class="kv"><span>自检</span><b class="${r.blocked ? 'err' : 'ok'}">${esc(r.issueSummary)}</b></div>
      ${issueHtml}
      ${r.logs && r.logs.length ? `<details style="margin-top:8px"><summary style="cursor:pointer;color:var(--dim)">流程日志（${r.logs.length} 条）</summary><pre class="mono" style="font-size:11px;max-height:200px;overflow:auto;white-space:pre-wrap">${esc(r.logs.join('\n'))}</pre></details>` : ''}
      <div class="note">${esc(r.note)}</div>`;
    drawPreview(r.coords, r.fence, r.checkpoints);
    if (!outdoor) historyPointSummary(r.checkpoints, r.fence);
  } catch (e) {
    if (revision === routeRevision) setOut(e.message, true);
  } finally {
    if (revision === routeRevision) busy(btn, false);
  }
};
