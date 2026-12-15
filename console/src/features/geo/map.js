/* ---------- 地图 ---------- */
let map, layer, marker, previewLayer;
// Retain the fitted view across a panel resize until the user pans or zooms.
let fittedRegion = null;
function fitRegion(bounds, margin) {
  if (!map || !bounds?.isValid()) return;
  const top = $('atlasTools').hidden ? margin : 59;
  const bottom = followingHistory() && historyOwnsMap()
    ? Math.min(map.getSize().y*.27,matchMedia('(max-width:850px)').matches ? 96 : 57) : margin;
  map.fitBounds(bounds, {
    paddingTopLeft:[margin,top], paddingBottomRight:[margin,bottom],
    animate:false, maxZoom:18
  });
  fittedRegion = {bounds, margin};
}
function resizeAtlas() {
  if (!map || !$('map').clientWidth) return;
  map.invalidateSize({pan:false});
  if (fittedRegion) fitRegion(fittedRegion.bounds,fittedRegion.margin);
}
function initMap() {
  if (map) return;
  // 和 App 用同一套底图：App 里就是高德（DEX 里 com/amap/api/ 2564 处、
  // autonavi 600 处，com/baidu/mapapi/ 是空的）。
  //
  // 关键：高德瓦片是按 GCJ-02 网格切的，Leaflet 会把传进去的经纬度直接
  // 当作瓦片坐标算 z/x/y。所以喂给 Leaflet 的必须是 GCJ-02——点位用
  // gcjLat/gcjLng，手绘出来的也是 GCJ-02，不能混用 BD-09。
  // 初始视野不能钉死任何一所学校。这里原来写的是开发时那所校区的坐标，
  // 别人一打开就看到自己没去过的城市。先给全国范围，登录后由
  // fitToAccountArea() 按真实围栏自动缩到本校。
  map = L.map('map', { zoomControl: true }).setView([34.5, 108.9], 4);

  map.on('dragstart zoomstart', () => { fittedRegion = null; });
  const roadMap = L.tileLayer(
    'https://webrd0{s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x={x}&y={y}&z={z}',
    { subdomains: '1234', maxZoom: 18, attribution: '© 高德地图' }
  );
  const satellite = L.tileLayer(
    'https://webst0{s}.is.autonavi.com/appmaptile?style=6&x={x}&y={y}&z={z}',
    { subdomains: '1234', maxZoom: 18, attribution: '© 高德地图' }
  );
  // 卫星图叠加路网标注，看着更像 App
  const satelliteLabel = L.tileLayer(
    'https://webst0{s}.is.autonavi.com/appmaptile?style=8&x={x}&y={y}&z={z}',
    { subdomains: '1234', maxZoom: 18 }
  );
  const satLayer = L.layerGroup([satellite, satelliteLabel]);

  for (const tiles of [roadMap, satellite]) {
    tiles.on('tileerror', () => { if (map.hasLayer(tiles)) $('tileWarning').hidden = false; });
    tiles.on('tileload', () => { if (map.hasLayer(tiles)) $('tileWarning').hidden = true; });
  }
  roadMap.addTo(map);
  L.control.layers({ '高德路网': roadMap, '高德卫星': satLayer }, null,
    { position: 'topright' }).addTo(map);
  layer = L.layerGroup();
  if (!$('showRec') || $('showRec').checked) layer.addTo(map);
  initDrawing();
  initBlockers();
  // 定位控件单独初始化：原先挂在 initDrawing 末尾，而 initDrawing 开头有
  // `map.__drawBound` 守卫，一旦地图被重复初始化就再也不执行，「定位」按钮
  // 的点击处理器根本没绑上，点了毫无反应。
  initLoc();
  fitToAccountArea();
}

// 把视野挪到当前账号真实所在的校区。
//
// 没有围栏的学校（issue #2 那种 geoFences=null）拿不到边界，这时保持全国
// 视图不动——宁可不缩放，也不要猜一个坐标。
/// 围栏中心（BD-09 的多边形 → 简单平均）。
function fenceCenter(f) {
  const ring = Array.isArray(f && f.ring) ? f.ring : [];
  if (!ring.length) return null;
  let la = 0, ln = 0;
  for (const p of ring) {
    const a = Array.isArray(p) ? p[0] : p && p[0];
    const b = Array.isArray(p) ? p[1] : p && p[1];
    if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
    la += a; ln += b;
  }
  return [la / ring.length, ln / ring.length];
}

/// 把账号下发的围栏填进「校区/场地」下拉。
///
/// 下拉列表使用索引，刷新时按正式编号保留选择，不能把同一索引对应的新场地当作旧场地。
function fillFenceSelect(fences) {
  const sel = $('fenceSel');
  if (!sel) return;
  const previous = historyAreaBody().areaId;
  sel.innerHTML = '<option value="">按起点自动匹配</option>';
  fences.forEach((f, i) => {
    const o = document.createElement('option');
    o.value = String(i);
    const nm = (f.name || '').trim();
    o.textContent = nm ? `${i + 1}. ${nm}` : `${i + 1}. ${Math.round((f.ring || []).length)} 点多边形`;
    sel.appendChild(o);
  });
  sel.dataset.count = String(fences.length);
  window.__fences = fences;
  if (followingHistory()) {
    syncHistoryVenue();
    invalidateHistoryResults();
    queueHistoryQuery();
    return;
  }
  if (previous) {
    const index = fences.findIndex(f => Number(f.id) === previous);
    if (index >= 0) sel.value = String(index);
    else invalidateVenueResults();
  }
  syncVenues();
  if (fences.length > 1) {
    $('llInfo').textContent = `账号下有 ${fences.length} 个校区/场地，可在地图设置中切换`;
  }
}

let loadingVenues = null;
function fitToAccountArea() {
  if (!loadingVenues) loadingVenues = loadAccountVenues().finally(() => { loadingVenues = null; });
  return loadingVenues;
}
async function loadAccountVenues() {
  try {
    const r = await api('/api/fences');
    const fences = r.fences || [];
    fillFenceSelect(fences);
    if (!fences.length || !map || historyMode()) return;
    const g = L.featureGroup();
    let added = 0;
    for (const f of fences) {
      const ring = fenceRing(f);
      if (ring.length < 3) continue;
      g.addLayer(L.polygon(ring, { opacity: 0, fillOpacity: 0 }));
      added++;
    }
    if (!added) return;
    const b = g.getBounds();
    if (!fittedRegion) fitRegion(b, 40);
  } catch (e) {
    if (!Array.isArray(window.__fences)) window.__fences = null;
    if (followingHistory()) {
      $('histAreaHint').textContent = '场地加载失败，请点「查询打卡点」重试。' + e.message;
    }
  }
}


function invalidateVenueResults() {
  resetRouteLayers();
  if (historyMode()) drawHistoryPath();
  else if (strokes.length) redrawStrokes();
}

// 普通模式显式选区后同时更新起点，并在所有单次查询中携带该场地编号。
document.addEventListener('change', (e) => {
  if (!e.target || e.target.id !== 'fenceSel') return;
  if (followingHistory()) return syncHistoryVenue();
  invalidateVenueResults();
  const idx = e.target.value;
  if (idx === '') {
    $('llInfo').textContent = '已取消选区，按起点自动匹配。';
    return;
  }
  const f = (window.__fences || [])[Number(idx)];
  const c = f && fenceCenter(f);
  if (!c) {
    $('llInfo').textContent = '场地边界缺失，请核对场地和起点。';
    return;
  }
  const [gl, go] = bd09ToGcj02(c[0], c[1]);
  setPickLocation(gl, go, false);
  $('llCoord').value = 'gcj02';
  $('llInfo').textContent = `已切到「${(f.name || '场地 ' + (Number(idx) + 1)).trim()}」` +
    (historyAreaBody().areaId ? '。记分跑遇到场外点会停止规划。' : '');
  if (map && Number.isFinite(gl) && Number.isFinite(go)) {
    fittedRegion = null;
    map.setView([gl, go], Math.max(map.getZoom(), 16));
  }
});
