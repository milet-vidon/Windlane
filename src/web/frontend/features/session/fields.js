$('rMode').onchange = () => {
  const v = $('rMode').value;
  // 选用记录、载入收藏、重新进入历史模式都默认用记分跑。之后仍可主动更换跑法。
  if (v === 'history') {
    $('rRunMode').value = '1';
    // input 同步可视单选卡，等下方同步轨迹和中心后统一查询一次。
    $('rRunMode').dispatchEvent(new Event('input'));
    $('histFollow').checked = true;
  }
  $('laneWrap').style.display = v === 'stadium' ? '' : 'none';
  $('drawWrap').style.display = v === 'draw' ? '' : 'none';
  $('histWrap').style.display = v === 'history' ? '' : 'none';
  syncHistoryMode();
  if (v === 'history') {
    // 历史路线不清空：histRoute 是固定的，切回来还在
    setDrawMode(false);
    if (!histRoute) setOut('在跑步记录里选择路线或载入已保存的路线。');
    return;
  }
  if (v === 'draw') {
    // 选择手绘后保留工具栏可见，按下开始绘制再定位地图。
    initMap();
    setTimeout(() => {
      initDrawing();
      if (map) map.invalidateSize();
    }, 60);
    setOut('选择「开始绘制」，在地图上按住拖动。');
  } else {
    setDrawMode(false);
    if (v === 'stadium') {
      setOut('已切到操场绕圈：算法按道次生成标准跑道');
    } else {
      setOut('已切到自动规划：算法按围栏和点位算路线');
    }
  }
};

/* ---------- 时长自动生成 ----------
 * 每次都 12:00 整，时长一模一样，一眼就是脚本。改成按配速区间随机：
 *   duration(分) = 距离(km) × 配速(分/km)，配速在 [min, max] 里均匀取
 * 5.5~6.6 分/km 跑 2 km 就是 11:00~13:12，天然浮动。
 */
function paceRange() {
  const a = parseFloat($('rPaceMin').value);
  const b = parseFloat($('rPaceMax').value);
  const lo = Number.isFinite(a) && a >= 2 && a <= 12 ? a : 5.5;
  const hi = Number.isFinite(b) && b >= 2 && b <= 12 ? b : 6.6;
  return [Math.min(lo, hi), Math.max(lo, hi)];
}

function autoDur(dist) {
  const [lo, hi] = paceRange();
  const pace = lo + Math.random() * (hi - lo);
  // 落到 1 秒粒度，看起来就是真跑出来的
  return Math.max(3, Math.round(dist * pace * 60) / 60);
}

function fmtPaceMin(v) {
  if (!(v > 0)) return '—';
  const m = Math.floor(v), sec = Math.round((v - m) * 60);
  return m + "'" + String(sec).padStart(2, '0') + '"';
}

/// 取本次要用的时长（分钟）。勾了自动就现随机一个并回填输入框。
function readDur(dist) {
  if (!$('rAutoDur').checked) return parseFloat($('rDur').value) || 0;
  const d = autoDur(dist);
  $('rDur').value = d.toFixed(2);
  return d;
}

/// 海拔区间：两个都填、且上界大于下界 1m 以上才发。
/// 后端 parse_alt_range 会再校验一次，这里只是不把明显没意义的请求发出去。
function altBody() {
  const lo = parseFloat($('rAltMin').value);
  const hi = parseFloat($('rAltMax').value);
  if (!isFinite(lo) || !isFinite(hi) || hi <= lo + 1) return {};
  return { altMin: lo, altMax: hi };
}

function syncDurHint() {
  const auto = $('rAutoDur').checked;
  $('rDur').readOnly = auto;
  if (auto) {
    const dist = parseFloat($('rDist').value) || 2;
    const [lo, hi] = paceRange();
    $('durHint').textContent = `（${fmtPaceMin(lo)}~${fmtPaceMin(hi)}/km → ${(dist * lo).toFixed(1)}~${(dist * hi).toFixed(1)} 分）`;
  } else {
    $('durHint').textContent = '';
  }
}

['rAutoDur', 'rPaceMin', 'rPaceMax', 'rDist'].forEach(id => {
  const el = $(id);
  if (el) {
    el.oninput = syncDurHint;
    el.onchange = syncDurHint;
    // 改目标距离时，手绘面板那行「还差 X m」也要跟着变，
    // 不然用户画完再去调距离，看到的还是旧差值。
    el.addEventListener('input', () => { if (strokes.length) redrawStrokes(); });
  }
});
syncDurHint();
