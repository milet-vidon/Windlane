let lastCheckpoints = [];
let lastFence = null;
// 预览轨迹单独一层，默认不上图（见 drawPreview）
let trackLayer = null;

/// 围栏环 → 底图坐标（GCJ-02）。
///
/// 后端 `Fence.ring` 统一是 **BD-09**（服务端下发 lat/lng 时按百度系解释，
/// 只有 `glat/glon` 那套会先转 BD-09）。而这里铺的是高德瓦片，Leaflet 的
/// latlng 数值就是 GCJ-02——直接把 BD-09 塞进去，整圈围栏会偏出去几百米，
/// 看着像「围栏飘了」。所以后端两个接口都额外给了 `ringGcj` /
/// `allPolygonsGcj`，这里优先用；老响应没有这个字段时才退回 `ring`
/// （那时会偏，但至少画得出来）。
function fenceRing(f) {
  if (!f) return [];
  if (Array.isArray(f.ringGcj) && f.ringGcj.length) return f.ringGcj;
  return f.ring || [];
}

/// 围栏是否已经从 BD-09 转到了底图坐标。用来在界面上区分
/// 「偏是因为数据没转」和「偏是因为围栏本身就这样」。
function fenceIsGcj(f) {
  return !!(f && Array.isArray(f.ringGcj) && f.ringGcj.length);
}

function drawPreview(coords, fence, checkpoints, keepView = false) {
  if (!map) return;
  // 后端在手绘、操场、部分预览分支返回的是 `checkpoints: []`——空数组在 JS 里
  // 是 truthy，原来这句会把「查围栏/点位」已经拿到的点位整个覆盖成空，
  // 图上点位全消失、手绘面板的「点位 N/M」也归零。只有非空点集才算新状态。
  if (!coords || historyMode()) {
    lastCheckpoints = [];
  }
  if (historyMode()) {
    clearHistoryPointSummary();
    showHistoryLength();
  }
  if (Array.isArray(checkpoints) && checkpoints.length) lastCheckpoints = checkpoints;
  const cps = lastCheckpoints;
  if (fence) lastFence = fence;
  if (previewLayer) { map.removeLayer(previewLayer); previewLayer = null; }

  const group = L.featureGroup();

  // 围栏
  const fring = fenceRing(fence);
  if (fring.length >= 3) {
    const poly = L.polygon(fring, {
      color: tok('--warn'), weight: 2, fillOpacity: 0.05, dashArray: '6 4'
    }).bindPopup('围栏：' + esc(fence.name) +
      (fenceIsGcj(fence) ? '' : '<br><span style="color:var(--danger)">坐标系未转换，可能整体偏移</span>'));
    group.addLayer(poly);
  }

  // 轨迹单独一层，默认不显示。
  // 原来它跟围栏、打卡点挤在同一个 group 里，规划完就一直挂着，切记录也
  // 不消失，叠两三条就看不见底下的路。
  if (trackLayer) { map.removeLayer(trackLayer); trackLayer = null; }
  if (coords && coords.length) {
    // 直接绘制预览返回的全部 GCJ-02 采样点，保留弯道和终点。
    trackLayer = L.featureGroup();
    L.polyline(coords, { color: tok('--accent'), weight: 4, opacity: 0.9, smoothFactor: 0 }).addTo(trackLayer);
    const mark = (point, label, color, radius) => L.circleMarker(point, {
      radius, color:'#fff', weight:2, fillColor:color, fillOpacity:1
    }).bindTooltip(label).addTo(trackLayer);
    mark(coords[0], '预览起点', '#ff9200', 9);
    mark(coords.at(-1), '预览终点', '#eb4743', 6);
    // 生成成功就把线亮出来：这个复选框默认不勾，用户点完「生成轨迹」只看到
    // 自检通过、地图上一片空白，会以为生成失败（#2 报的就是这个）。想隐藏
    // 再取消勾选即可，下一次生成会重新亮。
    const cbTrack = $('showTrack');
    if (cbTrack && !cbTrack.checked) cbTrack.checked = true;
    trackLayer.addTo(map);
  }

  // 打卡点
  if (cps && cps.length) {
    for (const c of cps) {

  // 高德瓦片是 GCJ-02 网格，所以打点要用 gcjLat/gcjLng（/api/plan 两个
      // 都给了：lat/lng 是 BD-09，gcjLat/gcjLng 是 GCJ-02）。字段名与有效性
      // 统一交给 coordOf，取不到有效坐标就跳过，不拿占位值往图上画。
      const ll = coordOf(c);
      if (!ll) continue;
      // passed 三态：true 经过、false 没经过、null 还没生成轨迹（「查围栏/点位」
      // 那条路进来时没有轨迹可比）。把 null 说成「未经过」是错的判断，
      // 用户会以为点位被算法漏掉了。
      const known = c.passed === true || c.passed === false;
      const color = c.insideFence === false || c.passed === false ? tok('--danger')
        : c.passed === true ? tok('--ok') : tok('--dim');
      const state = c.passed === true ? '✓ 轨迹经过'
        : (c.passed === false ? `✗ 未经过（最近 ${c.nearest}m）` : '未生成轨迹，无法判断是否经过');
      const area = c.insideFence === false ? '场外' : c.insideFence === true ? '场内' : '归属未知';
      group.addLayer(L.circleMarker(ll, {
        radius: 7, color: color, fillColor: color, fillOpacity: 0.85, weight: 2,
        // 没有轨迹时用虚线圈，跟「已判定」的点在图上区分开
        dashArray: known ? null : '3 3',
      }).bindPopup(
        `打卡点 #${c.index}${c.name ? ' ' + esc(c.name) : ''}<br>${checkpointKind(c)} · ${area}<br>${state}`
      ));
    }
  }

  // 用户手填的中心点单独标出来。
  //
  // 规划器会往打卡点靠，所以轨迹中心常常离填的坐标有几百米。只画轨迹的话
  // 用户会觉得「坐标没生效」——把锚点也画上，一眼就能看出是「锚点在这、
  // 轨迹在那」，而不是「我的输入被忽略了」。
  const anchor = readLocInputs();
  if (anchor && !followingHistory()) {
    const ag = toGcj02(anchor.lat, anchor.lng, anchor.coord);
    group.addLayer(L.circleMarker(ag, {
      radius: 9, color: tok('--fg'), fillColor: tok('--fg'), fillOpacity: .18, weight: 3,
    }).bindPopup('你指定的中心点（' + anchor.coord.toUpperCase() + ' 数值）'));
  }

  previewLayer = group.addTo(map);
  if (historyMode() && !historyOwnsMap()) {
    map.removeLayer(previewLayer);
    if (trackLayer) map.removeLayer(trackLayer);
    return;
  }
  if (followingHistory()) {
    if (keepView) return;
    if (!coords && cps.some(p => p.insideFence === false)) return fitHistoryPoints();
    if (!trackLayer) return focusHistoryPath();
  }
  const bounds = group.getBounds();
  if (trackLayer) bounds.extend(trackLayer.getBounds());
  fitRegion(bounds, 30);
}
