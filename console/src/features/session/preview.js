// 范围只计运动分段，均值按全程计算。模拟总步数已取整，不用于反推连续步态。
function simulatedGaitHtml({gait, steps, actualLength, avgCadence}, targetSteps) {
  const distance = gait?.distanceM;
  const distanceHtml = Number.isFinite(distance) && Math.abs(distance - actualLength) > 1
    ? `<div class="kv"><span>模拟里程</span><b>${distance} m</b></div>
       <div class="note">分段速度受限，平均速度和平均步长按模拟里程计算。</div>` : '';
  const target = targetSteps > 0 && steps !== targetSteps ? `（目标 ${targetSteps} 步）` : '';
  const count = Number.isSafeInteger(steps) && steps > 0
    ? `<div class="kv"><span>本次模拟步数</span><b>${steps} 步${target}</b></div>` : '';
  const metric = (name, data, mean, unit, digits = 1) => {
    const range = gaitRangeValue(data, digits);
    const avg = Number.isFinite(mean) ? mean.toFixed(digits) : '';
    const row = (label, value) => `<div class="kv"><span>${label}</span><b>${value} ${unit}</b></div>`;
    // 匀速等情况下，范围和均值按显示精度完全相同，只展示一次。
    const showRange = range && (!avg || range !== String(Number(avg)));
    return (avg ? row('模拟平均' + name, avg) : '')
      + (showRange ? row('模拟' + name + '范围', range) : '');
  };
  // 仅没有 gait 对象的旧服务使用旧口径。新响应缺少某项时，保留该项已有的分段范围。
  const summary = gait ?? {
    avgCadenceSpm:avgCadence,
    avgStepLengthCm:steps > 0 && actualLength > 0 ? 100 * actualLength / steps : null
  };
  return distanceHtml + count
    + metric('步频', summary.cadenceSpm, summary.avgCadenceSpm, '步/分')
    + metric('步长', summary.stepLengthCm, summary.avgStepLengthCm, '厘米/步')
    + metric('速度', summary.speedMps, summary.avgSpeedMps, '米/秒', 2);
}

function previewIssue(r, targetKm) {
  if (r.online !== true) return '本地预览无法提交，请登录后重新生成轨迹。';
  if (r.blocked) return '请处理自检问题后重新生成轨迹。';
  if (r.actualLength + 1e-7 < targetKm * 1000) return '实际里程未达到目标，请调整路线后重新生成轨迹。';
  if (typeof r.previewId !== 'string' || !r.previewId.trim() ||
      !Number.isFinite(r.actualLength) || !Number.isSafeInteger(r.steps) || r.steps <= 0 ||
      !Number.isSafeInteger(r.startTimeMs) || !Number.isSafeInteger(r.stopTimeMs) ||
      r.startTimeMs <= 0 || r.stopTimeMs <= r.startTimeMs || !Number.isFinite(new Date(r.stopTimeMs).getTime()) ||
      !Array.isArray(r.coords) || r.coords.length < 2 || r.coords.length !== r.pointCount ||
      !r.coords.every(p => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]) &&
        Math.abs(p[0]) <= 90 && Math.abs(p[1]) <= 180)) {
    return '预览数据不完整，请重新生成轨迹。';
  }
  return '';
}

$('planBtn').onclick = async () => {
  if (submittingPreview) return;
  discardPreview();
  if (followingHistory() && !Array.isArray(window.__fences)) {
    const route = histRoute;
    await fitToAccountArea();
    if (route !== histRoute || !followingHistory() || !Array.isArray(window.__fences)) return;
  }
  if (followingHistory() && window.__fences.length && !currentHistoryCenter() && $('rRunMode').value === '1') {
    return setOut('这条轨迹没有匹配到场地，请先核对校区中心。',true);
  }
  beginRouteRequest();
  const dist = parseFloat($('rDist').value);
  const dur = readDur(dist);
  const sportType = parseInt($('rRunMode').value, 10) || 1;
  const sourceId = $('rMode').value === 'history' ? histRoute?.rrid : null;
  const steps = Number($('rSteps').value);
  if (!(dist > 0) || !(dur > 0)) return setOut('距离和时长要填正数', true);
  if (!Number.isInteger(steps) || steps < 0 || steps > 2147483647) return setOut('目标步数需填有效的正整数，留空可自动估算。', true);
  if (historyMissing()) return setOut('复用历史路线模式下还没选路线：去记录里点「用这条历史路线」', true);

  const preview = {settings:previewSettings(), sportType};
  currentPreview = preview;
  const btn = $('planBtn');
  busy(btn, true);
  setOut('生成中…');
  try {
    const st = await resolveStartAt();
    if (!isCurrentPreview(preview)) return;
    const customPath = routeCustomPath();
    if ($('rMode').value === 'draw' && !customPath) return setOut('请先绘制路线。',true);
    const r = await api('/api/plan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        distance: dist, duration: dur,
        steps,
        mode: submitMode(), weight: parseFloat($('rWeight').value) || undefined, lane: parseInt($('rLane').value, 10) || 1,
        preferRoads: !$('rNoRoads').checked,
        sportType,
        runMode: sportType === 1 ? 1 : 2,
        ...altBody(),
        startAtMs: (st ? st.startMs : undefined),
        ...locBody(),
        ...historyAreaBody(),
        ...endBody(),
        customPath
      })
    });
    if (!isCurrentPreview(preview)) return;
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
    const historyHtml = gaitPreviewHtml(recordRows, dur * 60 / dist, sportType, sourceId);
    if (historyMode() && !r.online) {
      drawPreview(activeHistoryPath(),null,[]);
      setOut('未连到在线规划服务，当前只显示选中的历史路线。');
      $('planOut').insertAdjacentHTML('beforeend', historyHtml);
      return;
    }
    setOut('');
    const modeTxt = historyMode() ? ($('histLap').checked ? '历史路线绕圈' : '历史路线')
      : r.mode === 'stadium' ? `操场第 ${r.lane} 道`
      : (r.mode === 'draw' ? '手绘轨迹' : '自由路线');
    const issue = previewIssue(r, dist);
    const acTxt = Number.isFinite(r.stepAutocorr) ? r.stepAutocorr.toFixed(3) : '—';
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
    const outdoor = r.outdoor ?? (sportType === 4);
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
      ${issue ? `<div class="msg warn">${issue}</div>` : ''}
      <div class="kv"><span>实际里程</span><b>${r.actualLength} m</b></div>
      ${simulatedGaitHtml(r, steps)}
      ${historyHtml}
      ${fenceHtml}
      ${cpHtml}
      ${policyHtml}
      <div class="kv"><span>轨迹点数</span><b>${r.pointCount}</b></div>
      <div class="kv"><span>地图</span><b class="ok">${r.coords && r.coords.length ? `已画 ${r.coords.length} 点（取消勾选「预览轨迹」可隐藏）` : '没有轨迹点可画'}</b></div>
      <div class="kv"><span>时间桶</span><b>${r.bucketCount}</b></div>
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
    if (!issue && isCurrentPreview(preview)) {
      const {previewId, startTimeMs, stopTimeMs, actualLength, steps} = r;
      Object.assign(preview, {previewId, startTimeMs, stopTimeMs, actualLength, steps});
      $('runBtn').title = '确认后提交本次预览的完整轨迹';
      $('runBtn').disabled = false;
    }
  } catch (e) {
    if (isCurrentPreview(preview)) setOut(e.message === '已取消' ? '已取消生成轨迹。' : e.message, true);
  } finally {
    if (currentPreview === preview) {
      if (!preview.previewId) currentPreview = null;
      busy(btn, false);
    }
  }
};
