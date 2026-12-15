/* ---------- 校区定位（围栏拿不到时手动指定） ----------
 * 服务端围栏接口对部分学校是空的，没有中心点就规划不了。这里让人自己
 * 说校门在哪儿：手输，或者直接在地图上点一下。
 *
 * 这一带的底图是高德瓦片，Leaflet 的 latlng 数值就是 GCJ-02，所以点选
 * 出来的坐标标成 GCJ-02，交给后端统一转 BD-09。
 */
let pickMode = false;
let historyCenterPicking = false;
let locMarker = null;

function readLocInputs() {
  const lat = parseFloat($('llLat').value);
  const lng = parseFloat($('llLng').value);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  // -1 / 0 是占位哨兵（和点位解析同一套规则），填进来等于没填
  if (isPlaceholderCoord(lat) || isPlaceholderCoord(lng)) return null;
  return { lat: lat, lng: lng, coord: $('llCoord').value };
}

// 终点：留空 = 保持原来的闭环（跑完回起点）；填了 = 收在这里。
// 服务端要 BD-09，前端输入是底图坐标（GCJ-02），转换在后端做（与锚点同一套）。
let endPickMode = false;
let endMarker = null;
function readEndInputs() {
  const lat = parseFloat($('endLat').value);
  const lng = parseFloat($('endLng').value);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  if (isPlaceholderCoord(lat) || isPlaceholderCoord(lng)) return null;
  return { lat: lat, lng: lng };
}
function endBody() {
  // 沿线规划指定路段末点，只有主动选择绕圈时才允许首尾闭合。
  if (followingHistory() && $('histLap').checked) return {};
  const v = readEndInputs();
  return v ? { endLat: v.lat, endLng: v.lng } : {};
}
function drawEndMarker() {
  if (!map) return;
  if (endMarker) { map.removeLayer(endMarker); endMarker = null; }
  const v = readEndInputs();
  if (!v) { $('endInfo').textContent = '留空时跑完绕回起点'; return; }
  endMarker = L.circleMarker([v.lat, v.lng], {
    radius: 7, color: tok('--danger'), fillColor: tok('--danger'), fillOpacity: .85, weight: 2,
  }).addTo(map).bindTooltip('终点');
  $('endInfo').textContent = '终点已设：跑完收在这里';
}
function setEndPickMode(on) {
  endPickMode = !!on;
  $('endPick').textContent = endPickMode ? '点地图上的终点…' : '在地图上点终点';
  if (map) map.getContainer().style.cursor = (endPickMode || pickMode) ? 'crosshair' : '';
  if (endPickMode && drawMode) setDrawMode(false);
  if (endPickMode && pickMode) setPickMode(false);
  if (endPickMode && blockMode) setBlockMode(false);
  syncPickTools();
}

// 只把有值的字段塞进请求体；留空时后端照旧走围栏
function locBody() {
  const v = readLocInputs();
  return v ? { lat: v.lat, lng: v.lng, coord: v.coord } : {};
}

function setPickMode(on, target = 'start') {
  pickMode = !!on;
  historyCenterPicking = pickMode && target === 'center';
  $('llPick').textContent = pickMode ? '点地图上的位置…' : '在地图上点选';
  if (map) map.getContainer().style.cursor = pickMode ? 'crosshair' : '';
  // 和手绘、禁区互斥：一次点击不能被两个模式抢
  if (pickMode && drawMode) setDrawMode(false);
  if (pickMode && blockMode) setBlockMode(false);
  if (pickMode && endPickMode) setEndPickMode(false);
  syncPickTools();
}

function setPickLocation(lat, lng, fromMap) {
  $('llLat').value = lat.toFixed(6);
  $('llLng').value = lng.toFixed(6);
  if (fromMap) $('llCoord').value = 'gcj02';
  if (map) {
    if (locMarker) map.removeLayer(locMarker);
    // 用十字 + 常显标签，**不要**再用圆圈：打卡点是圆圈（绿/红/灰），
    // 锚点也画圆圈的话，用户会把橙色的那个数成「第 5 个打卡点」。
    locMarker = L.marker([lat, lng], {
      icon: L.divIcon({
        className: 'anchor-icon',
        html: '<div class="anchor-cross"></div><div class="anchor-label">校区中心</div>',
        iconSize: [64, 40], iconAnchor: [32, 20],
      }),
      keyboard: false,
    }).addTo(map);
  }
  $('llInfo').textContent = fromMap ? '已取到地图点（GCJ-02），提交时自动换算' : '';
}

function clearLoc() {
  invalidateVenueResults();
  $('fenceSel').value = '';
  syncVenues();
  $('llLat').value = '';
  $('llLng').value = '';
  if (locMarker && map) { map.removeLayer(locMarker); locMarker = null; }
  $('llInfo').textContent = '已清空，改回用围栏中心';
}

// 把输入框里的坐标同步到地图：画标记 + 把视野移过去。
// 少了这一步，用户填完坐标看地图还是原来那片区域，会以为没生效。
/* ---------- 坐标系换算（与 api/coord.rs 同一套公式） ----------
 * 地图用的是高德瓦片，Leaflet 的 latlng 必须按 GCJ-02 网格解释。用户在
 * 下拉里选百度（BD-09）或 GPS 原始（WGS-84）时，直接把数字丢给 setView
 * 会跳到偏几百米的地方——看着像「没跳到我说的地方」。所以先换算再定位。
 */
const COORD_PI = Math.PI;
const COORD_A = 6378245.0;
const COORD_EE = 0.00669342162296594323;
const COORD_X_PI = Math.PI * 3000.0 / 180.0;

function _outOfChina(lat, lng) {
  return lng < 72.004 || lng > 137.8347 || lat < 0.8293 || lat > 55.8271;
}
function _tLat(x, y) {
  let r = -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
  r += (20.0 * Math.sin(6.0 * x * COORD_PI) + 20.0 * Math.sin(2.0 * x * COORD_PI)) * 2.0 / 3.0;
  r += (20.0 * Math.sin(y * COORD_PI) + 40.0 * Math.sin(y / 3.0 * COORD_PI)) * 2.0 / 3.0;
  r += (160.0 * Math.sin(y / 12.0 * COORD_PI) + 320 * Math.sin(y * COORD_PI / 30.0)) * 2.0 / 3.0;
  return r;
}
function _tLng(x, y) {
  let r = 300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
  r += (20.0 * Math.sin(6.0 * x * COORD_PI) + 20.0 * Math.sin(2.0 * x * COORD_PI)) * 2.0 / 3.0;
  r += (20.0 * Math.sin(x * COORD_PI) + 40.0 * Math.sin(x / 3.0 * COORD_PI)) * 2.0 / 3.0;
  r += (150.0 * Math.sin(x / 12.0 * COORD_PI) + 300.0 * Math.sin(x / 30.0 * COORD_PI)) * 2.0 / 3.0;
  return r;
}
function wgs84ToGcj02(lat, lng) {
  if (_outOfChina(lat, lng)) return [lat, lng];
  let dLat = _tLat(lng - 105.0, lat - 35.0);
  let dLng = _tLng(lng - 105.0, lat - 35.0);
  const radLat = lat / 180.0 * COORD_PI;
  let magic = Math.sin(radLat);
  magic = 1 - COORD_EE * magic * magic;
  const sqrtMagic = Math.sqrt(magic);
  dLat = (dLat * 180.0) / ((COORD_A * (1 - COORD_EE)) / (magic * sqrtMagic) * COORD_PI);
  dLng = (dLng * 180.0) / (COORD_A / sqrtMagic * Math.cos(radLat) * COORD_PI);
  return [lat + dLat, lng + dLng];
}
function gcj02ToBd09(lat, lng) {
  const z = Math.sqrt(lng * lng + lat * lat) + 0.00002 * Math.sin(lat * COORD_X_PI);
  const t = Math.atan2(lat, lng) + 0.000003 * Math.cos(lng * COORD_X_PI);
  return [z * Math.sin(t) + 0.006, z * Math.cos(t) + 0.0065];
}
function bd09ToGcj02(lat, lng) {
  const x = lng - 0.0065, y = lat - 0.006;
  const z = Math.sqrt(x * x + y * y) - 0.00002 * Math.sin(y * COORD_X_PI);
  const t = Math.atan2(y, x) - 0.000003 * Math.cos(x * COORD_X_PI);
  return [z * Math.sin(t), z * Math.cos(t)];
}

// 任意坐标系 → GCJ-02（地图能直接定位的那套）
function toGcj02(lat, lng, sys) {
  if (sys === 'bd09') return bd09ToGcj02(lat, lng);
  if (sys === 'wgs84') return wgs84ToGcj02(lat, lng);
  return [lat, lng];
}

function syncLocToMap() {
  if (followingHistory()) return focusHistoryPath();
  if (!map) return;
  const v = readLocInputs();
  if (!v) {
    if (locMarker) { map.removeLayer(locMarker); locMarker = null; }
    $('llInfo').textContent = '';
    return;
  }
  // 换算到 GCJ-02 再定位：地图是高德瓦片，数值必须按 GCJ-02 解释
  try {
    const g = toGcj02(v.lat, v.lng, v.coord);
    if (locMarker) map.removeLayer(locMarker);
    locMarker = L.marker(g, {
      icon: L.divIcon({
        className: 'anchor-icon',
        html: '<div class="anchor-cross"></div><div class="anchor-label">校区中心</div>',
        iconSize: [64, 40], iconAnchor: [32, 20],
      }),
      keyboard: false,
    }).addTo(map);
    // 容器显示出来之前尺寸是 0，setView 会算错中心，先让它重新量一次
    map.invalidateSize();
    // 已经放大得比 15 级更近就别缩回去，避免每次都把手动缩放重置
    const z = Math.max(map.getZoom() || 15, 15);
    fittedRegion = null;
    map.setView(g, z);
    $('llInfo').textContent = v.coord === 'gcj02'
      ? '已定位到 ' + g[0].toFixed(5) + ', ' + g[1].toFixed(5)
      : '已定位到 ' + g[0].toFixed(5) + ', ' + g[1].toFixed(5) +
        '（' + v.coord.toUpperCase() + ' 已换算到高德底图）';
  } catch (e) {
    $('llInfo').textContent = '定位失败：' + e.message;
  }
}

let locSyncTimer = null;

function pointQueryParams() {
  const loc = locBody();
  // 历史选段已按六位小数写入表单。普通模式保留用户的原始精度。
  if (followingHistory() && loc.coord) {
    loc.lat = loc.lat.toFixed(6);
    loc.lng = loc.lng.toFixed(6);
  }
  const params = new URLSearchParams({...historyAreaBody(), ...loc});
  if ($('rDist')?.value) params.set('distance', $('rDist').value);
  return params;
}

/// 查围栏 + 打卡点（不生成轨迹）。
///
/// 查点和预览传同一份原始坐标，避免前端单独换算和舍入导致缓存分叉。
async function fetchFencesAndPoints({automatic = false} = {}) {
  if (followingHistory() && !Array.isArray(window.__fences)) {
    await fitToAccountArea();
    return;
  }
  const revision = automatic ? routeRevision : beginRouteRequest();
  if (followingHistory() && window.__fences.length && !currentHistoryCenter()) {
    return setOut('历史路线未匹配到场地。请核对路线，或关闭沿线选点后手动定位。',true);
  }
  const info = $('llInfo');
  const btn = $('llFetch');
  $('histQuery').disabled = true;
  if (btn) { btn.disabled = true; btn.textContent = '查询中…'; }
  if (info) info.textContent = '正在查询围栏和打卡点…';
  if (followingHistory()) {
    $('planBtn').disabled = true;
    $('histPoints').hidden = false;
    $('histPoints').textContent = '正在查询打卡点…';
  }
  try {
    const qs = pointQueryParams();
    const r = await api('/api/points?' + qs.toString());
    if (revision !== routeRevision) return;
    // 原始点位按下发顺序显示。仅查询时不判断轨迹是否经过。
    const points = (r.points || []).map(p => ({...p, passed:null, nearest:null}));
    const report = pointAreaReport(points,r.fence);
    drawPreview(null, r.fence, points, automatic);
    historyPointSummary(points, r.fence, report);
    const bits = [report.summary];
    if (!followingHistory()) bits.push('橙十字＝校区中心');
    else bits.push(currentHistoryCenter() ? '按校区中心查询' : '按历史起点查询');
    if (!followingHistory() && r.anchorFrom) bits.push('锚点：' + r.anchorFrom);
    if (info) info.textContent = bits.join(' · ');
    if (!historyMode() && (report.blocked || report.mismatch)) setOut(report.summary,true);
    else if (!points.length) setOut('本次查询没有返回点位。');
  } catch (e) {
    if (revision !== routeRevision) return;
    if (info) info.textContent = '查询失败：' + e.message;
    if (historyMode()) {
      $('histPoints').hidden = false;
      $('histPoints').textContent = '查询失败，历史路线已保留。' + e.message;
      $('histPoints').classList.add('warn');
    }
  } finally {
    if (revision === routeRevision) {
      if (followingHistory()) $('planBtn').disabled = false;
      $('histQuery').disabled = false;
      if (btn) { btn.disabled = false; btn.textContent = '查围栏/点位'; }
    }
  }
}

function initLoc() {
  if (!map || map.__locBound) return;
  map.__locBound = true;

  // 明确的「定位」：填完数字点一下，地图立刻跳过去。
  // 防抖那套是打字时顺手跟着动，但用户要的是一个确定的动作，
  // 点下去必须立刻有反应，不能等 500 毫秒。
  $('llGo').onclick = () => {
    const v = readLocInputs();
    if (!v) {
      $('llInfo').textContent = '纬度和经度都要填，范围别越界';
      return;
    }
    syncLocToMap();
  };
  $('llPick').onclick = () => setPickMode(!pickMode || historyCenterPicking);
  $('endPick').onclick = () => setEndPickMode(!endPickMode);
  $('endClear').onclick = () => {
    if (followingHistory()) return changeHistoryPoint('end',null);
    previewInputsChanged();
    $('endLat').value = '';
    $('endLng').value = '';
    drawEndMarker();
  };
  ['endLat', 'endLng'].forEach(id => { $(id).onchange = drawEndMarker; });
  $('llClear').onclick = () => followingHistory() ? changeHistoryPoint('start',null) : clearLoc();

  // 打字过程中不要每敲一位就跳一次地图，停下来再同步
  ['llLat', 'llLng'].forEach(id => {
    $(id).oninput = () => {
      invalidateVenueResults();
      $('llInfo').textContent = '';
      clearTimeout(locSyncTimer);
      locSyncTimer = setTimeout(syncLocToMap, 500);
    };
    // 回车等同点「定位」，输完直接敲回车最顺手
    $(id).onkeydown = ev => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        clearTimeout(locSyncTimer);
        $('llGo').click();
      }
    };
  });
  $('llCoord').onchange = () => { invalidateVenueResults(); syncLocToMap(); };

  // 点选改走 Leaflet 的 click：它自己区分了「拖动地图」和「点一下」，
  // 比在 pointerdown 上抢事件可靠——拖动结束时的 pointerdown 会被误判成点选。
  map.on('click', ev => {
    if (followingHistory() && historyCenterPicking) {
      selectHistoryCenter([ev.latlng.lat, ev.latlng.lng]);
      return;
    }
    if (followingHistory() && (pickMode || endPickMode)) {
      changeHistoryPoint(endPickMode ? 'end' : 'start', [ev.latlng.lat, ev.latlng.lng]);
      return;
    }
    if (endPickMode) {
      previewInputsChanged();
      const ll = ev.latlng;
      $('endLat').value = ll.lat.toFixed(6);
      $('endLng').value = ll.lng.toFixed(6);
      setEndPickMode(false);
      drawEndMarker();
      return;
    }
    if (!pickMode) return;
    invalidateVenueResults();
    setPickLocation(ev.latlng.lat, ev.latlng.lng, true);
    setPickMode(false);
  });

  // 绑定成功留个可见痕迹：看不到这句说明控件没初始化，别去猜别的原因
  const info = $('llInfo');
  // 只查围栏 + 打卡点，不生成轨迹。
  //
  // 这按钮存在的理由：围栏和点位以前只出现在 /api/plan 的响应里，所以想
  // 看见自己学校的电子围栏，必须先画一条线、跑完一次规划——issue #3 里
  // 「得先在手绘图上生成轨迹之后才能看到点位」就是这件事。查询本身是只读
  // GET，不该绑在规划上。
  const fetchBtn = $('llFetch');
  if (fetchBtn && !fetchBtn.__bound) {
    fetchBtn.__bound = true;
    fetchBtn.addEventListener('click', fetchFencesAndPoints);
  }

  const ncBtn = $('netcheckBtn');
  if (ncBtn && !ncBtn.__bound) {
    ncBtn.__bound = true;
    ncBtn.addEventListener('click', runNetcheck);
  }

  if (info && !info.textContent) info.textContent = '填经纬度后点「定位」';
}

/* 网络自检：生成卡住时先点这个，确认是 Overpass 还是瓦片那条链路不通 */
async function runNetcheck() {
  const btn = $('netcheckBtn'), out = $('ncOut');
  busy(btn, true);
  out.style.display = 'block';
  out.textContent = '检测中…（Overpass 每项最多 8 秒，瓦片 6 秒）';
  try {
    const d = await api('/api/netcheck', { cache: 'no-store' });
    const lines = (d.items || []).map(it =>
      `${it.ok ? '✓' : '✗'} ${it.name}  ${it.ms}ms${it.ok ? '' : '  ' + (it.detail || '')}`);
    lines.push('');
    lines.push(d.hint || '');
    lines.push(`版本 ${d.version || '未知'}`);
    out.textContent = lines.join('\n');
  } catch (e) {
    out.textContent = '自检失败：' + ((e && e.message) || e);
  } finally {
    busy(btn, false);
  }
}
