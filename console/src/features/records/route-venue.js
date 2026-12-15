// 校区中心只用于查点和定位。历史折线及其起终点独立保存在 historySelection。
let historyArea = null;
let historyQueryTimer = null;

function historyAreaBody() {
  if (followingHistory()) return historyArea?.source === histRoute ? {areaId:historyArea.id} : {};
  const selected = $('fenceSel');
  if (selected.disabled || selected.value === '') return {};
  const id = Number(window.__fences?.[selected.value]?.id);
  return Number.isSafeInteger(id) && id > 0 ? {areaId:id} : {};
}

function currentHistoryCenter() {
  if (!followingHistory() || historyArea?.source !== histRoute) return null;
  return historyArea.manual || historyArea.center;
}

function syncHistoryVenue(choice = {}) {
  const path = activeHistoryPath();
  const fences = window.__fences;
  const areas = rankHistoryVenues(fences, path);
  const prev = historyArea?.source === histRoute ? historyArea : null;
  const selected = choice.auto ? null : choice.id ?? (prev?.pinned ? prev.id : null);
  const area = areas.find(item => item.id === selected) || areas[0];
  const select = $('histArea');
  const waiting = !Array.isArray(fences);
  select.innerHTML = areas.length ? areas.map(item =>
    '<option value="' + item.id + '">' + esc(item.name) + ' · ' +
      Math.round(100 * item.coverage) + '% 路程</option>'
  ).join('') : '<option value="">' + (waiting ? '正在加载场地' : '没有匹配场地') + '</option>';
  select.disabled = areas.length < 2;
  select.value = area ? String(area.id) : '';
  const pinned = area && selected === area.id;
  const manual = choice.manual ?? (pinned && prev?.id === area.id ? prev.manual : null);
  historyArea = area ? {...area, pinned, manual, source:histRoute} : null;
  $('fenceSel').value = area ? String(area.index) : '';
  const center = currentHistoryCenter() || path[0];
  $('llCoord').value = 'gcj02';
  $('llLat').value = center[0].toFixed(6);
  $('llLng').value = center[1].toFixed(6);
  $('histCenterPick').disabled = !area;
  $('histCenterAuto').disabled = !pinned;
  $('histCenterMode').textContent = manual ? '手动选点' : pinned ? '手选场地' : area ? '自动匹配' : '路线起点';
  const hint = $('histAreaHint');
  if (area) {
    const ring = fences[area.index].ringGcj;
    const outside = [!area.containsStart && '起点',!pointInPoly(ring,...path.at(-1)) && '终点'].filter(Boolean);
    const offset = manual ? projectToHistory(center,path).meters : area.nearMeters;
    hint.textContent = '橙色十字为查点中心，距所选路线约 ' + Math.round(offset) + ' 米。' +
      (outside.length ? '当前路段的' + outside.join('、') + '在所选区域外。' : '');
  } else {
    hint.textContent = waiting ? (window.__fences === null ? '场地加载失败，请点「查询打卡点」重试。' : '正在读取校区围栏…') : fences.length
      ? '未找到与轨迹重合的场地。核对路线，或关闭沿线选点后手动定位。'
      : '未配置场地，使用历史路线起点查询。';
  }
  $('llInfo').textContent = area ? '查点使用校区中心，起点和终点取自历史轨迹。' : hint.textContent;
  syncVenues();
}

function invalidateHistoryResults() {
  if (!followingHistory()) return;
  resetRouteLayers();
  drawHistoryPath();
  $('llInfo').textContent = '已更新，请重新查询点位或预览。';
}

function cancelHistoryQuery() {
  clearTimeout(historyQueryTimer);
  historyQueryTimer = null;
}

// 仅对最终选择查一次。切路线、手动查询和预览都让旧定时器及迟到结果失效。
function queueHistoryQuery() {
  cancelHistoryQuery();
  if (!followingHistory()) return;
  const sport = $('rRunMode').value;
  const status = $('histPoints');
  if (sport === '4') {
    status.hidden = false;
    status.textContent = '户外跑不查询打卡点。选择记分跑可恢复自动查询。';
    return;
  }
  if (!Array.isArray(window.__fences) || (window.__fences.length && !currentHistoryCenter())) return;
  if (sport !== '1' || !(Number($('rDist').value) > 0)) return;
  const rev = routeRevision;
  const key = pointQueryParams().toString();
  status.hidden = false;
  status.classList.toggle('warn',false);
  status.textContent = '正在按历史轨迹查询打卡点…';
  historyQueryTimer = setTimeout(() => {
    historyQueryTimer = null;
    if (rev !== routeRevision || !followingHistory() || $('rRunMode').value !== '1' ||
        key !== pointQueryParams().toString()) return;
    fetchFencesAndPoints({automatic:true});
  }, 400);
}

function changeHistoryVenue(choice) {
  if (!followingHistory()) return;
  resetRouteLayers();
  syncHistoryVenue(choice);
  drawHistoryPath();
  renderHistInfo();
  queueHistoryQuery();
}

function keepSelectedArea(first) {
  if (!historyArea?.pinned || historyArea.source !== histRoute) return true;
  const ring = window.__fences?.[historyArea.index]?.ringGcj;
  if (pointInPoly(ring,...first)) return true;
  historyStatus('新起点不在「' + historyArea.name + '」内，已保留当前起点。请在场内选点或先切换区域。',true);
  return false;
}

function selectHistoryCenter(point) {
  if (!followingHistory() || !historyArea) return false;
  const ring = window.__fences?.[historyArea.index]?.ringGcj;
  if (!pointInPoly(ring,...point)) {
    historyStatus('请在「' + historyArea.name + '」范围内选择校区中心。',true);
    return false;
  }
  changeHistoryVenue({id:historyArea.id, manual:point});
  return true;
}

$('histArea').onchange = () => {
  const id = Number($('histArea').value);
  if (id > 0 && id !== historyArea?.id) changeHistoryVenue({id});
};
$('histCenterAuto').onclick = () => changeHistoryVenue({auto:true});
$('histCenterPick').onclick = () => {
  if (!followingHistory() || !historyArea) return;
  setPickMode(!historyCenterPicking,'center');
  if (historyCenterPicking) revealMap();
};
