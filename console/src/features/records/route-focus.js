// 地图位置只在历史模式内借用，普通规划的手动坐标和坐标系独立保留。
const previousLocationFields = ['llCoord','llLat','llLng','endLat','endLng','fenceSel'];
let previousLocation = null;
let historySelection = null;
let routeRevision = 0;

function historyMode() {
  return $('rMode').value === 'history' && !!histRoute;
}
function followingHistory() {
  return historyMode() && $('histFollow').checked;
}
function historyOwnsMap() {
  return historyMode() && !$('runPanel').hidden;
}
function activeHistoryPath() {
  return (followingHistory() && historySelection?.source === histRoute
    ? historySelection.path : histRoute?.pts);
}
function useHistoryRoute() {
  $('histFollow').checked = true;
  $('histLap').checked = false;
  $('rMode').value = 'history';
  $('rMode').dispatchEvent(new Event('change'));
}
function clearHistoryPointSummary() {
  $('histPointDetails').hidden = true;
  $('histPointDetails').open = false;
  $('histPointList').textContent = '';
  $('histPoints').hidden = true;
  $('histPoints').textContent = '';
}
function supersedeRouteRequest() {
  discardPreview();
  cancelHistoryQuery();
  ++routeRevision;
  if ($('planBtn').disabled) busy($('planBtn'), false);
  $('histQuery').disabled = false;
  $('llFetch').disabled = false;
  $('llFetch').textContent = '查围栏/点位';
}
function resetRouteLayers() {
  supersedeRouteRequest();
  stopReplay();
  stopOtherMapModes();
  clearTimeout(locSyncTimer);
  if (histLayer) histLayer.clearLayers();
  for (const obj of [previewLayer,trackLayer]) if (obj && map) map.removeLayer(obj);
  previewLayer = trackLayer = lastFence = null;
  lastCheckpoints = [];
  $('histNameBox').hidden = true;
  clearHistoryPointSummary();
  $('histMapStatus').hidden = true;
  setOut('');
}

function syncHistoryMode() {
  const active = historyMode();
  if (!active && !historySelection && !previousLocation) return;
  resetRouteLayers();
  if (active) initMap();
  const follow = followingHistory();
  if (follow && !previousLocation) {
    previousLocation = Object.fromEntries(previousLocationFields.map(id => [id,$(id).value]));
  }
  for (const id of previousLocationFields) $(id).disabled = follow;
  $('histAreaBox').hidden = !follow;
  $('locCoordLabel').textContent = follow ? '校区中心坐标系' : '起点坐标系';
  $('histReset').hidden = !follow;
  $('histSave').textContent = '保存路线';
  $('histFit').hidden = !follow;
  $('histHelp').textContent = follow
    ? '在原线 50 米内点击，起终点会自动吸附。蓝色为选中路段，虚线为其余路段。'
    : '可在地图设置中自由定位。历史路线形状不随定位移动。';
  $('llClear').textContent = follow ? '恢复原起点' : '清空';
  $('endClear').textContent = follow ? '恢复原终点' : '清除终点';
  if (!follow && previousLocation) {
    for (const [id,value] of Object.entries(previousLocation)) $(id).value = value;
    previousLocation = null;
    syncLocToMap();
    drawEndMarker();
  }
  const edited = historySelection?.source === histRoute && (historySelection.start || historySelection.end);
  historySelection = active ? {source:histRoute, start:null, end:null, path:histRoute.pts} : null;
  if (active && (follow || edited)) updateHistoryDistance(histRoute.meters);
  if (follow) syncHistoryLocation();
  else historyArea = null;
  renderHistInfo();
  syncVenues();
  syncHistoryVisibility();
  if (follow) queueHistoryQuery();
  if (!active && !readLocInputs() && layer?.getLayers().length) {
    const lines = layer.getLayers().filter(l => l instanceof L.Polyline);
    if (lines.length) fitRegion(lines[0].getBounds(),24);
  }
}

function updateHistoryDistance(meters) {
  $('rDist').value = (meters / 1000).toFixed(2);
  $('rDist').dispatchEvent(new Event('change'));
}

function syncHistoryLocation() {
  const path = activeHistoryPath();
  $('endLat').value = path.at(-1)[0].toFixed(6);
  $('endLng').value = path.at(-1)[1].toFixed(6);
  if (locMarker) { map.removeLayer(locMarker); locMarker = null; }
  if (endMarker) { map.removeLayer(endMarker); endMarker = null; }
  $('endInfo').textContent = '终点取自当前路段。可在地图上重新选择。';
  syncHistoryVenue();
}
// 查询和预览均会替换点位。后发请求优先，避免过期响应恢复旧标记。
function beginRouteRequest() {
  if (historyMode()) {
    resetRouteLayers();
    drawHistoryPath();
  } else {
    supersedeRouteRequest();
  }
  $('llInfo').textContent = '';
  return routeRevision;
}

function historyStatus(text, warn = false) {
  const status = $('histMapStatus');
  status.textContent = text;
  status.classList.toggle('warn', warn);
  status.hidden = !text || !historyOwnsMap();
}
function showHistoryLength() {
  if (!followingHistory() || !historySelection || !historyOwnsMap()) return historyStatus('');
  const {start,end,path} = historySelection;
  const label = start || end ? '已选路段' : '跟随历史路线';
  const length = (routeLenM(path)/1000).toFixed(2);
  const line = label + ' · ' + length + ' km';
  $('histHelp').textContent = (start || end ? line + '。虚线为未选路段。' : '') + '在原路线 50 米内点击即可吸附。';
  $('histSave').textContent = start || end ? '保存选段' : '保存路线';
  historyStatus(line);
}
function drawHistoryPath() {
  if (!historyOwnsMap()) return;
  const lay = ensureHistLayer();
  lay.clearLayers();
  const path = activeHistoryPath();
  const line = (list,style) => L.polyline(list, {interactive:false, ...style}).addTo(lay);
  if (path !== histRoute.pts) line(histRoute.pts, {color:'#586a86',weight:4,dashArray:'5 7',opacity:.75});
  line(path,{color:'#fff',weight:8,opacity:.92});
  line(path,{color:'#285ce3',weight:5,opacity:.96});
  const marker = (p,fillColor,radius) => L.circleMarker(p, {
    color:'#fff',fillColor,radius,weight:2,fillOpacity:1,interactive:false
  }).addTo(lay);
  const close = metersBetween(path[0],path.at(-1)) < 3;
  marker(path[0],'#ff9200',close ? 11 : 8);
  marker(path.at(-1),'#eb4743',close ? 5 : 8);
  const center = currentHistoryCenter();
  if (center) {
    L.marker(center, {interactive:false,keyboard:false,icon:L.divIcon({
      className:'anchor-icon', iconSize:[64,40],iconAnchor:[32,10],
      html:'<div class="anchor-cross"></div><div class="anchor-label">校区中心</div>'
    })}).addTo(lay);
  }
  showHistoryLength();
}
function focusHistoryPath() {
  if (!historyOwnsMap()) return;
  map.invalidateSize({pan:false});
  const bounds = L.latLngBounds(histRoute.pts);
  const center = currentHistoryCenter();
  if (center) bounds.extend(center);
  fitRegion(bounds, 30);
}

// 浏览其他记录时暂时隐藏规划图层，回到规划页恢复选段。
function syncHistoryVisibility() {
  if (!map) return;
  const plan = historyOwnsMap();
  $('showRec').closest('label').hidden = plan;
  $('historyLegend').hidden = !plan;
  if (layer) {
    if (plan || !$('showRec').checked) map.removeLayer(layer);
    else layer.addTo(map);
  }
  if (drawLayer) {
    if (plan) map.removeLayer(drawLayer);
    else drawLayer.addTo(map);
  }
  if (!historyMode()) return;
  stopReplay();
  renderHistInfo();
  if (!plan) {
    if (histLayer) map.removeLayer(histLayer);
    if (previewLayer) map.removeLayer(previewLayer);
    if (trackLayer) map.removeLayer(trackLayer);
    historyStatus('');
    const recLine = layer?.getLayers().find(l => l instanceof L.Polyline);
    if (recLine) fitRegion(recLine.getBounds(), 24);
    return;
  }
  if (histLayer) histLayer.addTo(map);
  drawHistoryPath();
  if (previewLayer) previewLayer.addTo(map);
  if (trackLayer && $('showTrack').checked) trackLayer.addTo(map);
  focusHistoryPath();
}

function changeHistoryPoint(which, click) {
  if (!followingHistory()) return false;
  const pts = histRoute.pts;
  let {start,end} = historySelection;
  const hit = click ? projectToHistory(click,pts,which === 'end' ? start?.pos ?? 0 : -1) : null;
  if (hit && !withinHistoryRadius(hit.meters,HISTORY_PICK_METERS)) {
    historyStatus('离路线约 ' + Math.round(hit.meters) + ' 米，请在蓝线或虚线 50 米内选点',true);
    return false;
  }
  if (which === 'start') start = hit;
  else end = hit;
  const path = historySection(pts, start, end);
  if (!path) {
    historyStatus('请按原来的行进方向选点，终点需在起点之后',true);
    return false;
  }
  if (which === 'start' && !keepSelectedArea(path[0])) return false;
  // 手机上路线面板位于地图上方。选段说明高度变化时，让手指下的地图保持不动。
  const card = $('atlasCard');
  const keepView = click && card && !card.classList.contains('expanded') &&
    matchMedia('(max-width:850px)').matches;
  const before = keepView ? card.getBoundingClientRect().top : 0;
  resetRouteLayers();
  historySelection = {source:histRoute, start, end, path};
  if (start || end) $('histLap').checked = false;
  updateHistoryDistance(routeLenM(path));
  syncHistoryLocation();
  renderHistInfo();
  drawHistoryPath();
  queueHistoryQuery();
  if (start || end) setOut('已沿原路线更新距离。请核对所选路段的时长和步数。');
  if (keepView) window.scrollBy({top:card.getBoundingClientRect().top-before,behavior:'instant'});
  return true;
}

function checkpointKind(point) {
  return point.isFixed === 1 ? '必经' : point.isFixed === 0 ? '普通' : '类型未知';
}

// 所选区域来自本地场地列表，平台下发的所有点保留原顺序。区域和距路线远近分别统计。
function pointAreaReport(points, fence, stopped = false) {
  const requested = historyAreaBody().areaId;
  const responseId = Number(fence?.id ?? fence?.runAreaId);
  const mismatch = Boolean(requested && responseId > 0 && requested !== responseId);
  const outside = points.filter(p => p.insideFence === false).length;
  const inside = points.filter(p => p.insideFence === true).length;
  const unknown = points.length - outside - inside;
  const fixed = points.filter(p => p.isFixed === 1).length;
  const normal = points.filter(p => p.isFixed === 0).length;
  const selected = requested && window.__fences?.find(f => Number(f.id) === requested);
  const label = requested ? '所选区域「' + (selected?.name || requested) + '」' :
    fence ? '匹配区域「' + (fence.name || responseId) + '」' : '未取到围栏';
  const count = inside + outside ? '场内 ' + inside + '/' + points.length + ' · 场外 ' + outside + ' 个' : '';
  const parts = [label, count];
  if (unknown) parts.push('归属未知 ' + unknown + ' 个');
  if (fixed + normal) parts.push('必经 ' + fixed + ' 个', '普通 ' + normal + ' 个');
  if (!points.length) parts.push('本次没有返回点位');
  const blocked = Boolean(requested && outside && $('rRunMode').value !== '4');
  const warning = mismatch ? '区域与所选区域不一致，请核对。'
    : blocked ? (stopped ? '本次已停止规划。' : '有场外点，记分跑将停止规划。') + '红色场外点仅供核对。'
    : outside ? '红色点在当前场地外。' : '';
  return {outside, mismatch, blocked, count, summary:parts.filter(Boolean).join(' · ') + '。' + warning};
}

function historyPointSummary(checkpoints, fence, report = pointAreaReport(checkpoints || [], fence)) {
  if (!historyMode()) return;
  const path = activeHistoryPath();
  const points = (checkpoints || []).map((p,i) => {
    const ll = coordOf(p);
    const meters = ll ? projectToHistory(ll,path).meters : null;
    return {name:'#' + (p.index ?? i+1) + ' ' + (p.name || '未命名点'), ll, meters, inside:p.insideFence, kind:checkpointKind(p)};
  });
  const far = points.filter(p => p.ll && !withinHistoryRadius(p.meters,HISTORY_PICK_METERS)).length;
  const close = points.filter(p => p.ll && p.meters < 15).length;
  const missing = points.filter(p => !p.ll).length;
  const msg = $('histPoints');
  const {mismatch, outside, count} = report;
  msg.hidden = false;
  msg.classList.toggle('warn', Boolean(mismatch || outside || close < points.length || missing));
  msg.textContent = report.summary + (points.length
    ? '距原线 15 米内 ' + close + '/' + points.length + '（地图估算）' +
      (far ? '，超过 50 米 ' + far + ' 个' : '') + (missing ? '，坐标缺失 ' + missing + ' 个' : '') + '。' : '');
  if (mismatch || outside || far) {
    historyStatus(mismatch ? '区域与所选区域不一致' :
      (outside ? count : '距路线超 50 米 ' + far + ' 个'),true);
  } else if (points.length && followingHistory() && !historyCenterPicking) {
    historyStatus((count ? '场内 ' + points.filter(p => p.inside === true).length + '/' + points.length + ' · ' : '') +
      '距原线 15 米内 ' + close + '/' + points.length,close !== points.length);
  }
  $('histPointDetails').hidden = !points.length;
  $('histPointList').innerHTML = points.map(p => {
    const location = p.inside === true ? '场内' : p.inside === false ? '场外' : '归属未知';
    const distance = p.ll ? '距路线 ' + Math.round(p.meters) + ' 米' : '坐标缺失';
    return '<li' + (p.inside === false ? ' class="outside"' : '') + '><strong>' + esc(p.name) +
      '</strong><span>' + p.kind + ' · ' + location + ' · ' + distance + '</span></li>';
  }).join('');
  $('histFitPoints').disabled = missing === points.length;
}
function fitHistoryPoints() {
  if (!historyOwnsMap()) return;
  const bounds = L.latLngBounds(activeHistoryPath());
  for (const cp of lastCheckpoints) {
    const ll = coordOf(cp);
    if (ll) bounds.extend(ll);
  }
  fitRegion(bounds,30);
}
$('histFitPoints').onclick = () => {
  fitHistoryPoints();
  revealMap();
};

$('histChooseStart').onclick = () => $('llPick').click();
$('histChooseEnd').onclick = () => $('endPick').click();
$('histQuery').onclick = () => { $('llFetch').click(); revealMap(); };
$('histFit').onclick = focusHistoryPath;
$('histReset').onclick = () => {
  if (!followingHistory()) return;
  $('histLap').checked = false;
  syncHistoryMode();
};
$('histFollow').onchange = syncHistoryMode;
$('histLap').onchange = () => {
  if (historyMode()) {
    resetRouteLayers();
    drawHistoryPath();
    queueHistoryQuery();
    if ($('histLap').checked) setOut('绕圈模式会尝试把路线闭合。若要沿原路段规划，请取消绕圈。');
  }
};
