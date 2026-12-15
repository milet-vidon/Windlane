/* ---------- 复用历史路线 ----------
 * 选中的历史轨迹存在 histRoute 里：切换路线模式、重新查记录都不会清掉它，
 * 只有点「清除路线」才丢。它同时写进 localStorage，刷新页面也还在。
 * 历史模式下「真实提交」把这条轨迹作为 customPath 提交（GCJ-02，后端转 BD-09，
 * 与 OBS 轨迹的坐标口径一致）。 */
const HIST_KEY = 'pf.histRoute';
const SAVED_KEY = 'pf.savedRoutes';
let histRoute = cleanHistoryRoute(readStore(HIST_KEY, null));
let histLayer = null;
let replayTimer = null;

function readStore(key, dflt) {
  try { const v = JSON.parse(localStorage.getItem(key) || 'null'); return v ?? dflt; } catch { return dflt; }
}
function writeStore(key, v) {
  try { localStorage.setItem(key, JSON.stringify(v)); return true; } catch { return false; }
}

function renderHistInfo() {
  const el = $('histInfo');
  $('histActions').hidden = !histRoute;
  if (!histRoute) { el.textContent = '从「跑步记录」中选择一条记录，点击「用这条历史路线」，或载入已保存的路线。'; return; }
  el.textContent = `当前路线：${histRoute.label}，${histRoute.pts.length} 个点，约 ${(histRoute.meters / 1000).toFixed(2)} km`;
}

function setHistRoute(route) {
  stopReplay();
  histRoute = route;
  writeStore(HIST_KEY, route);
  renderHistInfo();
}

/* 实际提交给后端的 mode：历史路线勾了「操场绕圈」时按操场提交，后端用这条轨迹生成环。 */
function submitMode() {
  const m = $('rMode').value;
  return m === 'history' && $('histLap') && $('histLap').checked ? 'stadium' : m;
}

/* 当前路线模式要带给后端的 customPath（手绘或历史路线），其余模式不带。 */
function routeCustomPath() {
  const m = $('rMode').value;
  if (m === 'draw') { const d = useDrawing(); return d && d.length >= 2 ? d : undefined; }
  if (m === 'history') return activeHistoryPath();
  return undefined;
}

/* 历史模式但没有有效路线：必须拦住，否则后端会悄悄退回自动规划。 */
function historyMissing() {
  return $('rMode').value === 'history' && !(histRoute && histRoute.pts && histRoute.pts.length >= 2);
}

/* 记录详情里加一个「用这条历史路线」按钮：固定路线、同步里程、切到历史模式。 */
function addUseRouteButton(pts, rrid, d) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.textContent = '用这条历史路线';
  btn.style.marginTop = '8px';
  btn.onclick = () => {
    const route = cleanHistoryRoute({rrid, label: '记录 ' + rrid, pts});
    if (!route) return setOut('这条记录没有足够的有效坐标。', true);
    setHistRoute(route);
    $('rDist').value = (route.meters / 1000).toFixed(2);
    // 时长：取记录的总时长（秒→分），关掉自动生成，否则会被配速随机值覆盖
    const secs = Number(d && (d.totalTime ?? d.total_time));
    if (Number.isFinite(secs) && secs > 0) {
      $('rAutoDur').checked = false;
      $('rAutoDur').dispatchEvent(new Event('change'));
      $('rDur').value = (secs / 60).toFixed(2);
    }
    // 步数：优先记录里的步数；没有就用 平均步频 × 总时长 推算
    const stepsRec = Number(d && (d.steps ?? d.totalSteps ?? d.total_steps));
    const cadence = Number(d && (d.avgStepFreq ?? d.avg_step_freq ?? d.stepFreq));
    let steps = Number.isFinite(stepsRec) && stepsRec > 0 ? stepsRec : 0;
    if (!steps && Number.isFinite(cadence) && cadence > 0 && Number.isFinite(secs) && secs > 0) {
      steps = Math.round(cadence * secs / 60);
    }
    if (steps > 0) $('rSteps').value = String(Math.round(steps));
    expandAtlas(false);
    showWorkspace('plan',false);
    useHistoryRoute();
    $('controlColumn').scrollTop = 0;
    revealMap();
  };
  $('detail').appendChild(btn);
}

function ensureHistLayer() {
  initMap();
  if (!histLayer) histLayer = L.layerGroup().addTo(map);
  return histLayer;
}

function stopReplay() {
  if (replayTimer) { clearInterval(replayTimer); replayTimer = null; }
}

function previewHistRoute(scroll = true) {
  if (!histRoute) return setOut('先选一条历史路线', true);
  stopReplay();
  renderHistInfo();
  drawHistoryPath();
  focusHistoryPath();
  if (scroll) revealMap();
}

function replayHistRoute() {
  if (!histRoute) return setOut('先选一条历史路线', true);
  previewHistRoute();
  stopReplay();
  const pts = activeHistoryPath();
  const dot = L.circleMarker(pts[0], { radius: 8, color: '#fff', weight: 2, fillColor: '#d29922', fillOpacity: 1 }).addTo(histLayer);
  const step = Math.max(1, Math.ceil(pts.length / 300));
  let i = 0;
  replayTimer = setInterval(() => {
    i = Math.min(pts.length - 1, i + step);
    dot.setLatLng(pts[i]);
    $('histInfo').textContent = `回放中 ${Math.round(i / (pts.length - 1) * 100)}%`;
    if (i >= pts.length - 1) { stopReplay(); renderHistInfo(); }
  }, 40);
}

function savedRoutes() {
  const list = readStore(SAVED_KEY, []);
  return Array.isArray(list) ? list.map(cleanHistoryRoute).filter(Boolean) : [];
}

function renderSavedSelect() {
  $('histSaved').innerHTML = '<option value="">已保存的路线…</option>' +
    savedRoutes().map((r, i) => `<option value="${i}">${esc(r.label)}（${(r.meters / 1000).toFixed(2)} km）</option>`).join('');
}

function saveHistRoute() {
  if (!histRoute) return setOut('先选一条历史路线再保存', true);
  const name = $('histName').value;
  const saved = cleanHistoryRoute({ ...histRoute, pts:activeHistoryPath(), label: name.trim() || histRoute.label });
  if (!saved) return setOut('当前路线没有可保存的路段。',true);
  const list = savedRoutes();
  list.unshift(saved);
  if (!writeStore(SAVED_KEY, list.slice(0, 20))) return setOut('无法保存，请检查浏览器的本地存储空间或权限。',true);
  $('histNameBox').hidden = true;
  renderSavedSelect();
  $('histSaved').value = '0';
  setOut('已保存 ' + saved.label);
}

$('histPreview').onclick = previewHistRoute;
$('histReplay').onclick = replayHistRoute;
$('histSave').onclick = () => {
  if (!histRoute) return setOut('请先选择一条历史路线。',true);
  $('histNameBox').hidden = false;
  $('histName').value = (histRoute.label + (activeHistoryPath() === histRoute.pts ? '' : ' · 选段')).slice(0,60);
  $('histName').focus();
  $('histName').select();
};
$('histNameSave').onclick = saveHistRoute;
$('histNameCancel').onclick = () => { $('histNameBox').hidden = true; $('histSave').focus(); };
$('histName').onkeydown = e => {
  if (e.isComposing) return;
  if (e.key === 'Enter') { e.preventDefault(); saveHistRoute(); }
  if (e.key === 'Escape') { e.stopPropagation(); $('histNameCancel').click(); }
};
$('histLoad').onclick = () => {
  const i = $('histSaved').value;
  if (i === '') return setOut('先在下拉框里选一条已保存的路线', true);
  const r = savedRoutes()[Number(i)];
  if (!r) return;
  setHistRoute(r);
  $('rDist').value = (r.meters / 1000).toFixed(2);
  useHistoryRoute();
  revealMap();
  setOut('已载入 ' + r.label);
};
$('histClear').onclick = () => {
  stopReplay();
  if (histLayer) histLayer.clearLayers();
  setHistRoute(null);
  syncHistoryMode();
  setOut('已清除历史路线');
};

renderHistInfo();
renderSavedSelect();

/* ---------- 复用历史路线：提交前的打卡点预检 ----------
 * 服务端自检要求每个打卡点距轨迹 ≤0.5 m（CP_MISS，致命），而吸附只管 20 m 以内。
 * 历史轨迹没经过打卡点时，不必等服务端拒绝，这里先拦住并列出是哪几个点。
 * 打卡点和历史轨迹都是 GCJ-02，直接比较即可。 */
const HIST_CP_TOL_M = 20;

/* 点到线段的距离（米）：以 p 为原点做局部等距投影，几十米尺度够用。 */
function pointSegDistM(p, a, b) {
  const k = Math.cos(p[0] * Math.PI / 180);
  const toXY = q => [(q[1] - p[1]) * 111320 * k, (q[0] - p[0]) * 110540];
  const A = toXY(a), B = toXY(b);
  const dx = B[0] - A[0], dy = B[1] - A[1];
  const len2 = dx * dx + dy * dy;
  let t = len2 ? -(A[0] * dx + A[1] * dy) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(A[0] + t * dx, A[1] + t * dy);
}

function distToRouteM(p, pts) {
  if (pts.length === 1) return metersBetween(p, pts[0]);
  let best = Infinity;
  for (let i = 1; i < pts.length; i++) best = Math.min(best, pointSegDistM(p, pts[i - 1], pts[i]));
  return best;
}

/* 返回 true 表示拦住提交（已在界面给出原因）。 */
async function historyCheckBlocks() {
  if (!histRoute) return true;
  const qs = pointQueryParams();
  let cps;
  try {
    cps = (await api('/api/points?' + qs.toString())).points || [];
  } catch (e) {
    setOut('取不到打卡点，先不提交：' + e.message, true);
    return true;
  }
  const miss = cps
    .map(p => ({ name: p.name || ('#' + p.index), d: distToRouteM([p.gcjLat, p.gcjLng], activeHistoryPath()) }))
    .filter(x => x.d > HIST_CP_TOL_M);
  if (!miss.length) return false;
  setOut(`这条历史路线没经过 ${miss.length} 个打卡点，服务端自检会拒绝提交：` +
    miss.map(x => `${x.name}（距 ${Math.round(x.d)} m）`).join('、') +
    '。请换一条经过这些点的历史路线，或改用「操场绕圈」/「自动规划」。', true);
  return true;
}
