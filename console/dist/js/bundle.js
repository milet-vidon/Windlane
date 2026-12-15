(() => {
// lib/client
const $ = id => document.getElementById(id);
/* 地图和 Canvas 上的颜色也要走令牌，但 Leaflet 是把 color 写进 SVG 的属性里，
   那里 var() 不生效，所以在运行期把令牌解析成真实色值再传进去。 */
const tok = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
/* 验证过的控制台口令保存在当前标签页，并通过 X-Pace-Token 请求头传递。 */
const CONSOLE_TOKEN_KEY = 'pace_console_token';
const bootstrap = document.querySelector('meta[name="windlane-bootstrap"]');
let consoleToken = bootstrap?.content || '';
bootstrap?.remove();
try {
  sessionStorage.removeItem('pf_token'); // 旧版曾直接保存网址中的口令
  if (consoleToken) sessionStorage.setItem(CONSOLE_TOKEN_KEY, consoleToken);
  else consoleToken = sessionStorage.getItem(CONSOLE_TOKEN_KEY) || '';
} catch (_) {}
function rememberConsoleToken(token) {
  consoleToken = token;
  try {
    if (token) sessionStorage.setItem(CONSOLE_TOKEN_KEY, token);
    else sessionStorage.removeItem(CONSOLE_TOKEN_KEY);
  } catch (_) {}
}
const authHeaders = () => (consoleToken ? { 'X-Pace-Token': consoleToken } : {});
/* 单个请求的超时：上游挂起时 fetch 会一直挂着，按钮停在 busy 态无法恢复；
   到点主动 abort，抛出明确的超时文案，而不是无限等待。
   取值要盖住最慢的合法请求：批量跑/单场提交里包含路网与瓦片拉取，串行时
   可能几十秒才返回。定太短（60s）会把"服务端还在提交、前端已判超时"变成
   用户重试导致的重复提交。 */
const API_TIMEOUT_MS = 180000;
const api = async (url, opt) => {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), API_TIMEOUT_MS);
  let r;
  try {
    r = await fetch(url, {
      ...(opt || {}),
      mode: 'same-origin',
      signal: ctrl.signal,
      headers: { ...authHeaders(), ...((opt && opt.headers) || {}) }
    });
  } catch (e) {
    clearTimeout(timer);
    if (e && e.name === 'AbortError') throw new Error('请求超时：后端长时间无响应，请刷新重试');
    throw new Error('网络请求失败：' + ((e && e.message) || e));
  }
  clearTimeout(timer);
  // 非 JSON 响应（网关错误页、空体、被代理截断）不能让 `r.json()` 抛
  // SyntaxError——那句 "Unexpected token u in JSON at position 0" 用户看不懂。
  // 把状态码和 content-type 带出来，至少能判断是「服务挂了」还是「路由错了」。
  const j = await r.json().catch(() => null);
  if (!j) {
    const error = new Error(`HTTP ${r.status}：响应不是 JSON（${r.headers.get('content-type') || '无 content-type'}）`);
    if (!r.ok) error.status = r.status;
    throw error;
  }
  if (!r.ok || !j.ok) {
    const error = new Error(j.error || '请求失败');
    error.status = r.status;
    error.kind = j.kind;
    throw error;
  }
  return j.data;
};
/* 按钮进入/退出「进行中」态：禁用 + 转圈，避免连点重复提交 */
const busy = (btn, on) => { if (btn) { btn.classList.toggle('busy', on); btn.disabled = on; } };

/* 构建号：从 /api/health 取真实版本号。
   原来这里写死 `9077a37 · 11-06 09:34`，早就和 HEAD 对不上了。
   纯静态预览（没起服务）时请求会失败，保持「本地控制台」不变。 */
(async () => {
  try {
    const r = await fetch('/api/health', { cache: 'no-store' });
    const j = await r.json();
    const v = j && (j.version || (j.data && j.data.version));
    if (!v) return;
    const text = `v${v} · 本地控制台`;
    ['buildTag', 'loginTag'].forEach(id => { const el = $(id); if (el) el.textContent = text; });
  } catch (_) { /* 无后端：留默认文案 */ }
})();

;
// lib/format
/* ---------- 格式化 ---------- */
const num = v => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const int = v => Math.round(num(v));
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function fmtDate(ms) {
  const n = num(ms);
  if (!n) return '—';
  const d = new Date(n < 1e12 ? n * 1000 : n);
  const p = x => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
function fmtDur(sec) {
  const s = int(sec);
  if (!s) return '—';
  const m = Math.floor(s / 60);
  return `${m}′${String(s % 60).padStart(2, '0')}″`;
}
function pace(km, sec) {
  if (!km || !sec) return '—';
  const p = Math.round(sec / km);
  const m = Math.floor(p / 60), s = p % 60;
  return `${m}′${String(s).padStart(2, '0')}″/km`;
}

;
// features/identity/session
/* ---------- 登录 ---------- */
$('btn').onclick = async () => {
  const u = $('u').value.trim(), p = $('p').value;
  if (!u || !p) return setMsg('手机号和密码都要填', 'err');
  $('btn').disabled = true;
  $('pickerBack').disabled = true;
  setMsg('登录中…');
  try {
    const me = await api('/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: u, password: p })
    });
    $('p').value = '';
    enter(me);
    await loadAccounts();
  } catch (e) {
    setMsg(e.message, 'err');
  } finally {
    $('btn').disabled = false;
    $('pickerBack').disabled = false;
  }
};
$('p').onkeydown = e => { if (e.key === 'Enter') $('btn').click(); };
function setMsg(t, cls) { const m = $('msg'); m.textContent = t; m.className = 'msg ' + (cls || ''); }

/* ---------- 进入主界面 ---------- */
function enter(me) {
  // 账号切换时清除上一次预览中的个人参考值，并使仍在等待的预览失效。
  if (recordsGeneration) resetRouteLayers();
  $('login').style.display = 'none';
  $('entry').hidden = true;
  $('app').style.display = 'block';
  $('ava').textContent = (me.name || me.username || '?').slice(0, 1);
  $('uname').textContent = me.name || me.username;
  $('uinfo').textContent = [me.campus_name || me.school, me.depart, me.grade_class].filter(Boolean).join(' · ') || '账号管理';
  initMap();
  requestAnimationFrame(() => map?.invalidateSize());
  loadRecords();
  loadEgress();
}

/* 出口 IP 自检（#10）：亮出提交时服务端用的公网出口 IP，不伪造、不选路。
   IP 字符串来自外部接口，只走 textContent/title，不进 innerHTML。
   失败显示「出口未知」——它是自检项，不影响提交，也不弹错。 */
async function loadEgress() {
  const t = $('egressTag');
  if (!t) return;
  try {
    const j = await api('/api/egress-ip');
    if (j && j.ok) {
      t.textContent = '出口 ' + j.ip;
      t.title = '提交出口 IP（探测源 ' + j.source + '）。';
    } else {
      t.textContent = '出口未知';
      t.title = '公网出口探测失败（不影响提交，可忽略；有代理或断外网时常见）';
    }
  } catch (_) {
    t.textContent = '出口未知';
    t.title = '公网出口探测失败（不影响提交，可忽略）';
  }
}
$('logout').onclick = async () => {
  // 退出登录 = 让服务端 token 失效 + 清本地登录态。
  // 账号和存盘密码都留着，下次打开页面点「重登」即可，不用重新输密码。
  discardPreview();
  const btn = $('logout');
  btn.disabled = true;
  btn.textContent = '退出中…';
  try {
    const r = await api('/api/logout', {
      method: 'POST',
      cache: 'no-store'
    });
    // 服务端可能没确认（网络/接口失败）。本地照清，但得让用户知道会话
    // 还活着——不说一声，半小时内重登就会撞 10121 锁一小时。
    if (!r.remoteLogout) {
      alert('本地已退出，但服务端没有确认（网络或接口失败）。\n半小时内别重登，否则可能被锁一小时。');
    }
  } catch (e) {
    alert('退出登录失败：' + e.message);
    btn.disabled = false;
    btn.textContent = '退出登录';
    return;
  }
  // 清掉本地残留，避免任何 form/地图状态带回来
  try { localStorage.clear(); sessionStorage.clear(); } catch (_) {}
  rememberConsoleToken(consoleToken);
  location.replace(location.origin + location.pathname);
};
$('reload').onclick = loadRecords;

;
// features/session/fields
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
  if ($('rDur').value !== d.toFixed(2)) previewInputsChanged();
  $('rDur').value = d.toFixed(2);
  return d;
}

// 与后端 checked_alt_range 一致，手动区间有效时整组优先。
function altBody() {
  const lo = parseFloat($('rAltMin').value);
  const hi = parseFloat($('rAltMax').value);
  if (lo > -500 && hi < 9000 && hi > lo + 1) return { altMin: lo, altMax: hi };
  return { altMin: 38, altMax: 49 };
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

// 预览只在本页内有效。记录回填后的表单值，校验时不再抽取时长或拼接路线。
const previewFields = [
  'rMode','rRunMode','rDist','rDur','rAutoDur','rPaceMin','rPaceMax','rWhen','rAt','rDays','rAgo',
  'rSteps','rWeight','rLane','rNoRoads','rAltMin','rAltMax','llCoord','llLat','llLng',
  'endLat','endLng','fenceSel','histFollow','histLap','histArea'
];
let currentPreview = null;
let submittingPreview = false;

function previewSettings() {
  return JSON.stringify([renderedAccount, routeRevision, ...previewFields.map(id => {
    const field = $(id);
    return [field.value, field.checked];
  })]);
}

function discardPreview(message) {
  const previous = currentPreview;
  currentPreview = null;
  $('runBtn').disabled = true;
  $('runBtn').title = '请先生成可提交的在线轨迹';
  if (!previous) return;
  if (!previous.previewId) busy($('planBtn'), false);
  if (message) setOut(message);
}

function previewInputsChanged() {
  if (currentPreview) discardPreview('设置已更改，请重新生成轨迹。');
}

function isCurrentPreview(preview) {
  if (currentPreview !== preview) return false;
  if (preview.settings === previewSettings()) return true;
  previewInputsChanged();
  return false;
}

for (const id of previewFields) {
  $(id).addEventListener('input', previewInputsChanged);
  $(id).addEventListener('change', previewInputsChanged);
}

;
// features/session/preview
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

;
// features/records/semester
/* ---------- 记分跑：学期进度 ---------- */
$('semBtn').onclick = async () => {
  const btn = $('semBtn');
  btn.disabled = true;
  $('semOut').innerHTML = '<div class="hint"><span class="spin"></span> 查询中…</div>';
  try {
    const r = await api('/api/semester');
    if (r.summaryError) {
      $('semOut').innerHTML = `<div class="msg err">${esc(r.summaryError)}</div>`;
      return;
    }
    const sm = r.summary || {};
    const g = r.goal || {};
    const done = sm.semesterValidDis || 0;
    const target = g.targetDis || 0;
    const pct = target > 0 ? Math.min(100, done / target * 100) : 0;
    $('semOut').innerHTML = `
      <div class="kv"><span>学期</span><b>${esc(sm.sname || '—')}</b></div>
      <div class="kv"><span>有效里程</span><b>${(done/1000).toFixed(2)} km</b></div>
      <div class="kv"><span>累计里程</span><b>${((sm.semesterDis||0)/1000).toFixed(2)} km</b></div>
      ${(g.goalMethod === 2 && !(sm.semesterCount || 0)) ? `
      <div class="kv"><span>次数</span><b class="warn">本校按里程考核，服务端不统计次数</b></div>` : `
      <div class="kv"><span>有效次数</span><b>${sm.semesterValidCount || 0} 次</b></div>
      <div class="kv"><span>累计次数</span><b>${sm.semesterCount || 0} 次</b></div>`}
      <div class="kv"><span>有效率</span><b class="${(sm.validRatio||0) < 0.9 ? 'warn' : 'ok'}">${((sm.validRatio||0)*100).toFixed(1)}%</b></div>
      ${target > 0 ? `
        <div class="kv"><span>目标</span><b>${(target/1000).toFixed(1)} km / ${g.targetCount || 0} 次</b></div>
        <div class="kv"><span>还差</span><b class="${pct >= 100 ? 'ok' : 'warn'}">${Math.max(0, (target-done)/1000).toFixed(2)} km</b></div>
        <div class="kv"><span>学期剩余</span><b class="${g.daysLeft < 7 ? 'err' : ''}">${g.daysLeft >= 0 ? g.daysLeft + ' 天' : '已结束'}</b></div>
        <div style="margin-top:10px;height:8px;background:var(--line-soft);border-radius:4px;overflow:hidden">
          <div style="width:${pct}%;height:100%;background:${pct>=100?'var(--ok)':'var(--accent)'}"></div>
        </div>
        <div class="hint" style="margin-top:6px">完成 ${pct.toFixed(1)}%</div>
      ` : '<div class="hint" style="margin-top:8px">未取到学期目标</div>'}
      ${r.goalError ? `<div class="msg warn" style="margin-top:6px">${esc(r.goalError)}</div>` : ''}`;
  } catch (e) {
    $('semOut').innerHTML = `<div class="msg err">${esc(e.message)}</div>`;
  } finally {
    btn.disabled = false;
  }
};

;
// features/session/submit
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

;
// features/geo/layers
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

;
// features/preferences/network
// ── 网络出口（代理） ──────────────────────────────────────────────
// 保存后重建所有 client，提交链路下一次请求就走新出口；探测接口本身仍直连。
async function egLoad() {
  try {
    const d = await api('/api/egress-ip');
    $('egIp').textContent = d.ok ? `${d.ip}（${d.source}）` : '未知';
    $('egProxy').textContent = d.proxy || '未设置（直连）';
    $('egProxy').className = d.proxy ? 'ok' : 'hint';
  } catch (e) {
    $('egIp').textContent = '读取失败';
  }
}
async function egSave(proxy) {
  try {
    const d = await api('/api/egress', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ proxy })
    });
    $('egMsg').className = 'msg ok';
    $('egMsg').textContent = `${d.note}（重建 ${d.rebuilt} 个会话）`;
    await egLoad();
  } catch (e) {
    $('egMsg').className = 'msg err';
    $('egMsg').textContent = '保存失败：' + e.message;
  }
}
if ($('egInput')) {
  $('egSave').onclick = () => {
    const v = $('egInput').value.trim();
    $('egMsg').textContent = '';
    egSave(v || null);
  };
  $('egProbe').onclick = () => { egLoad(); };
  egLoad();
}

;
// features/preferences/device
// ── 设备机型（按品牌分组的两个下拉） ──────────────────────────────
// 品牌 → 机型 两级联动，平台单独一个下拉（内置 17 条）。
// 只改 cpuModel，不动 device_id；映射按账号落在本机。
const DEV = { brands: [], platforms: [], model: '' };
function devRender(d) {
  DEV.model = d.model || '';
  $('devCpu').textContent = d.cpuModel || 'arm64-v8a';
  const hit = d.catalogHit;
  $('devSrc').textContent = d.model
    ? `${d.model}${hit ? ` · ${hit.brand} ${hit.name}` : '（官方目录未收录）'}`
    : '未设置（ABI 兜底）';
  $('devSrc').className = d.abiFallback ? 'hint' : 'ok';
}
function devFillSelect(el, placeholder, items, labelOf, valueOf) {
  el.innerHTML = '';
  el.appendChild(new Option(placeholder, ''));
  for (const it of items) el.appendChild(new Option(labelOf(it), valueOf(it)));
}
async function devInit() {
  try {
    const d = await api('/api/device');
    DEV.brands = d.brands || [];
    DEV.platforms = d.platforms || [];
    devRender(d);
    devFillSelect($('devBrand'), '品牌…', DEV.brands,
      b => `${b.name}（${b.count}）`, b => b.name);
    devFillSelect($('devPlatformSel'), '平台（可选）', DEV.platforms,
      p => `${p.name}（${p.code} → ${p.soc}）`, p => p.code);
    // 当前机型所属品牌预选，省得每次重新找
    if (d.catalogHit) {
      const opt = [...$('devBrand').options].find(o => o.value.toLowerCase() === String(d.catalogHit.brand).toLowerCase());
      if (opt) { $('devBrand').value = opt.value; await devPickBrand(opt.value); }
    }
  } catch (e) {
    $('devMsg').className = 'msg err';
    $('devMsg').textContent = '读取机型列表失败：' + e.message;
  }
}
async function devPickBrand(brand) {
  const sel = $('devModel');
  if (!brand) { devFillSelect(sel, '先选品牌', [], () => '', () => ''); return; }
  sel.innerHTML = '';
  sel.appendChild(new Option('加载中…', ''));
  try {
    const d = await api('/api/device?brand=' + encodeURIComponent(brand));
    devFillSelect(sel, '机型…', d.results || [],
      r => `${r.name} · ${r.model}`, r => r.model);
  } catch (e) {
    devFillSelect(sel, '读取失败', [], () => '', () => '');
    $('devMsg').className = 'msg err';
    $('devMsg').textContent = e.message;
  }
}
async function devSave(model, platform) {
  try {
    const d = await api('/api/device', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, platform: platform || undefined })
    });
    devRender(d);
    $('devMsg').className = 'msg ok';
    $('devMsg').textContent = d.note || '已保存';
  } catch (e) {
    $('devMsg').className = 'msg err';
    $('devMsg').textContent = '保存失败：' + e.message;
  }
}
if ($('devBrand')) {
  // 搜索直接用目录检索，输什么都在列表里出现；清空就回到按品牌浏览。
  let devTimer = null;
  $('devSearch').oninput = () => {
    clearTimeout(devTimer);
    const q = $('devSearch').value.trim();
    devTimer = setTimeout(async () => {
      if (!q) { await devPickBrand($('devBrand').value); return; }
      try {
        const d = await api('/api/device?q=' + encodeURIComponent(q));
        devFillSelect($('devModel'), '搜索结果', d.results || [],
          r => `${r.name} · ${r.model}`, r => r.model);
      } catch (e) {
        $('devMsg').className = 'msg err';
        $('devMsg').textContent = e.message;
      }
    }, 300);
  };
  $('devBrand').onchange = () => { $('devSearch').value = ''; devPickBrand($('devBrand').value); };
  $('devApply').onclick = () => {
    const model = $('devModel').value;
    if (!model) { $('devMsg').className = 'msg err'; $('devMsg').textContent = '先选一个机型'; return; }
    devSave(model, $('devPlatformSel').value);
  };
  $('devClear').onclick = () => {
    $('devMsg').textContent = '';
    devSave(null);
  };
  devInit();
}

;
// features/identity/accounts
/* ---------- 账号管理 ---------- */

// An account change also changes which saved session owns the current map.
let renderedAccount;
async function loadAccounts() {
  try {
    const r = await api('/api/accounts');
    const current = r.current ?? r.accounts?.find(a => a.current)?.id ?? '';
    if (renderedAccount !== undefined && current !== renderedAccount) {
      // Do not keep another user's map or record details on screen.
      discardPreview();
      location.reload();
      return r;
    }
    renderedAccount = current;
    renderAccounts(r);
    return r;
  } catch (e) {
    $('accList').innerHTML = `<div class="msg err">${esc(e.message)}</div>`;
  }
}

function renderAccounts(r) {
  $('accCount').textContent = `${r.count} 个 · ${r.ready} 个就绪`;
  const list = $('accList');
  if (!r.accounts || !r.accounts.length) {
    list.innerHTML = '<div class="empty">还没有账号 · 在下面填手机号和密码，点「添加」</div>';
    return;
  }
  list.innerHTML = r.accounts.map(a => {
    const dot = a.loggedIn ? 'var(--ok)' : (a.enabled ? 'var(--warn)' : 'var(--dim)');
    const state = a.loggedIn ? '已登录'
      : (a.hasPassword ? (a.enabled ? '待登录' : '已停用') : '无密码');
    return `<div class="accrow${a.current ? ' current' : ''}" data-id="${esc(a.id)}">
      <span class="dot" style="background:${dot}"></span>
      <div class="accname">
        <b>${esc(a.label)}${a.current ? '<small>当前</small>' : ''}</b>
        <div class="hint">${esc(a.username)} · ${esc(a.school || '—')} · ${state}</div>
      </div>
      <button class="ghost mini" data-act="switch"  data-id="${esc(a.id)}" ${a.current ? 'disabled' : ''}>切换</button>
      <button class="ghost mini" data-act="login"   data-id="${esc(a.id)}" ${a.hasPassword ? '' : 'disabled'}>重登</button>
      <button class="ghost mini" data-act="logout"  data-id="${esc(a.id)}" ${a.loggedIn ? '' : 'disabled'}>退出</button>
      <button class="ghost mini" data-act="toggle"  data-id="${esc(a.id)}">${a.enabled ? '停用' : '启用'}</button>
      <button class="ghost mini" data-act="del"     data-id="${esc(a.id)}" style="color:var(--danger)">删除</button>
    </div>`;
  }).join('');

  list.querySelectorAll('button[data-act]').forEach(b => {
    b.onclick = () => accountAction(b.dataset.act, b.dataset.id);
  });
}

/* 账号写操作进行中标记：一次请求没结算前，连点其余写按钮直接忽略，
   避免切换/重登/退出/停用/删除并发打到后端。 */
let accActionBusy = false;
async function accountAction(act, id) {
  if (accActionBusy) return;
  if (id === renderedAccount || act === 'switch' || act === 'login') previewInputsChanged();
  accActionBusy = true;
  // 记下每个按钮原本的可用状态：失败或用户取消时按原样恢复，
  // 不能一律恢复成可用（「退出」对未登录账号本来就该是禁用的）。
  const btns = Array.from(document.querySelectorAll('#accList button[data-act]'));
  const prevDisabled = btns.map(b => b.disabled);
  btns.forEach(b => { b.disabled = true; });
  const m = $('accMsg');
  try {
    if (act === 'del') {
      if (!confirm('删除这个账号？\n\n会先退出登录再删（不然服务端会话留活，下次登要锁一小时），存盘的密码也会一起删掉。\n\n只是想换账号的话，用旁边的「退出」——密码留着，随时重登。')) return;
      m.textContent = '退出登录中…';
      const url = '/api/accounts/' + encodeURIComponent(id);
      let r = await api(url, { method: 'DELETE' });
      // 服务端没确认退出时后端不会真删，先让用户知道后果再决定
      if (r.needConfirm) {
        if (!confirm((r.warning || '服务端未确认退出登录。') + '\n\n仍要删除这个账号？')) {
          m.textContent = '已取消删除，账号还在';
          m.className = 'msg';
          return;
        }
        r = await api(url + '?force=1', { method: 'DELETE' });
      }
      m.textContent = r.remoteLogout
        ? '已退出登录并删除'
        : (r.removed ? '已删除（服务端未确认退出，建议半小时内别重登）' : '已取消删除');
    } else if (act === 'switch') {
      await api('/api/accounts/' + encodeURIComponent(id) + '/switch', { method: 'POST' });
      m.textContent = '已切换';
      await boot();
    } else if (act === 'login') {
      m.textContent = '登录中…';
      const r = await api('/api/accounts/' + encodeURIComponent(id) + '/login', { method: 'POST' });
      m.textContent = '登录成功：' + (r.name || r.uid);
    } else if (act === 'logout') {
      // 退出登录：通知服务端让 token 失效，本地只清登录态，密码留着。
      // 不走这一步直接删账号的话，服务端会话还活着，账号仍被标记「已登录」，
      // 下次登录触发 10121 并锁一小时。
      const r = await api('/api/accounts/' + encodeURIComponent(id) + '/logout', { method: 'POST' });
      m.textContent = r.remoteLogout
        ? '已退出登录，密码已保留，随时可以重登'
        : '本地已退出，服务端未确认（半小时内别重登）';
    } else if (act === 'toggle') {
      await api('/api/accounts/' + encodeURIComponent(id) + '/toggle', { method: 'POST' });
      m.textContent = '';
    }
    m.className = 'msg';
    await loadAccounts();
  } catch (e) {
    m.textContent = e.message;
    m.className = 'msg err';
  } finally {
    // 成功路径已经由 loadAccounts() 重渲染出新按钮，这里的旧按钮已脱落，
    // 恢复它们无副作用；失败/取消路径则靠这一步把按钮放回原状态。
    btns.forEach((b, i) => { b.disabled = prevDisabled[i]; });
    accActionBusy = false;
  }
}

;
// features/session/schedule
/* ---------- 何时跑 ---------- */
$('rWhen').onchange = () => {
  const v = $('rWhen').value;
  $('wrapAt').style.display   = (v === 'at') ? '' : 'none';
  $('wrapDays').style.display = (v === 'at' || v === 'rand') ? '' : 'none';
  $('wrapAgo').style.display  = (v === 'ago') ? '' : 'none';
};

/** 问后端要补跑时刻。返回 {startMs, startText, stopText, clamped} 或 null（现在跑）。 */
async function resolveStartAt() {
  const mode = $('rWhen').value;
  if (mode === 'now') return null;
  const dur = Math.round(parseFloat($('rDur').value) * 60) || 720;
  const qs = new URLSearchParams({ mode, dur: String(dur) });
  if (mode === 'at') {
    qs.set('hhmm', $('rAt').value || '07:30');
    qs.set('days', $('rDays').value || '0');
  } else if (mode === 'ago') {
    qs.set('minutes', $('rAgo').value || '60');
  } else if (mode === 'rand') {
    qs.set('days', $('rDays').value || '0');
  }
  const r = await api('/api/starttimes?' + qs.toString());
  if (r.clamped) {
    if (!confirm(`你选的时间会让结束时刻落在未来。\n\n已自动提前到：${r.startText}\n结束：${r.stopText}\n\n继续？`)) {
      throw new Error('已取消');
    }
  }
  return r;
}

;
// features/identity/actions
$('accAdd').onclick = async () => {
  const u = $('accUser').value.trim();
  const p = $('accPass').value;
  const m = $('accMsg');
  if (!u || !p) { m.textContent = '手机号和密码都要填'; m.className = 'msg err'; return; }
  previewInputsChanged();
  const btn = $('accAdd');
  busy(btn, true);
  m.textContent = '登录中（极验本地求解，可能要几秒）…';
  m.className = 'msg';
  try {
    const r = await api('/api/accounts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: u, password: p })
    });
    m.textContent = `已添加：${r.name || r.uid}`;
    $('accUser').value = '';
    $('accPass').value = '';
    await loadAccounts();
    await boot();
  } catch (e) {
    m.textContent = e.message;
    m.className = 'msg err';
  } finally {
    busy(btn, false);
  }
};

$('accLoginAll').onclick = async () => {
  const m = $('accMsg');
  previewInputsChanged();
  const btn = $('accLoginAll');
  busy(btn, true);
  m.textContent = '批量登录中…';
  m.className = 'msg';
  try {
    const r = await api('/api/accounts/login-all', { method: 'POST' });
    m.textContent = `完成：${r.ok}/${r.total} 个成功`;
    const bad = (r.results || []).filter(x => !x.ok);
    if (bad.length) {
      m.textContent += ' · 失败：' + bad.map(x => x.error).slice(0, 3).join('；');
      m.className = 'msg warn';
    }
    await loadAccounts();
  } catch (e) {
    m.textContent = e.message;
    m.className = 'msg err';
  } finally {
    busy(btn, false);
  }
};

$('accBatch').onclick = async () => {
  const dist = parseFloat($('rDist').value);
  const dur = readDur(dist);
  const mode = parseInt($('rRunMode').value, 10) || 1;
  const modeName = {1: '记分跑', 4: '户外跑'}[mode] || '记分跑';
  if (!(dist > 0) || !(dur > 0)) { $('accMsg').textContent = '请在路线设置中填好距离和时长'; return; }
  if ($('rMode').value === 'history') { $('accMsg').textContent = '复用历史路线暂不支持批量提交，请用「真实提交」单账号提交'; return; }
  let st = null;
  try { st = await resolveStartAt(); } catch (e) { if (e.message !== '已取消') return; }
  const when = st ? `${st.startText} ~ ${st.stopText}` : '现在开始';
  if (!confirm(`所有已登录账号都跑 ${dist} km / ${dur} 分钟（${modeName}）？\n时间：${when}\n\n账号之间间隔 8 秒，避免同 IP 高频。`)) return;

  const m = $('accMsg');
  const btn = $('accBatch');
  busy(btn, true);
  m.textContent = '批量提交中，别关页面…';
  m.className = 'msg';
  try {
    const r = await api('/api/batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        distance: dist, duration: dur,
        runMode: mode === 1 ? 1 : 2,
        // 跑法选什么就发什么：1 记分跑 / 4 户外跑（自由跑，实测同一类）。
        sportType: mode, gapMs: 8000,
        ...altBody(),
        // 批量跑同样要带中心点：不带的话后端只能用默认兜底坐标（成都），
        // 外地的打卡点会围出一个上千公里的闭环（#85）。
        ...locBody(),
        startAtMs: (st ? st.startMs : undefined)
      })
    });
    const lines = (r.results || []).map(x => {
      if (x.ok && x.submitted) return `✓ ${esc(x.id)} → 记录 #${esc(x.recordId)}`;
      if (x.ok) return `· ${esc(x.id)} 未提交`;
      return `✗ ${esc(x.id)} → ${esc(x.error)}`;
    });
    m.innerHTML = `<b>完成：${r.submitted}/${r.total} 个已提交</b><pre class="mono" style="font-size:11px;white-space:pre-wrap;max-height:240px;overflow:auto;margin-top:6px">${lines.join('\n')}</pre>`;
    m.className = r.submitted === r.total ? 'msg ok' : 'msg warn';
    await loadAccounts();
  } catch (e) {
    m.textContent = e.message;
    m.className = 'msg err';
  } finally {
    busy(btn, false);
  }
};

;
// features/geo/map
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

;
// features/geo/coordinates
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

;
// features/geo/drawing
/* ---------- 手绘轨迹 ---------- */

// 手绘状态。strokes 是若干条独立笔画，用户可能分几次画完整个圈。
let drawMode = false;
let strokes = [];
let currentStroke = null;
let drawLayer = null;
let isPointerDown = false;

// 两点间距离（米），haversine。前端只用它显示里程，精度够。
function metersBetween(a, b) {
  const R = 6371000;
  const rad = d => d * Math.PI / 180;
  const dLat = rad(b[0] - a[0]);
  const dLng = rad(b[1] - a[1]);
  const x = dLng * Math.cos(rad((a[0] + b[0]) / 2));
  return R * Math.sqrt(x * x + dLat * dLat);
}
// 橡皮：按住划过的地方，删掉半径内的手绘点。
//
// 手绘最常见的修正是「某一段画歪了 / 穿进楼里了」。整笔撤销太粗（一笔就是
// 半圈），清空重画更亏。这里只删局部点，删断的地方按段拆成独立笔画，
// 用户补一笔接回去即可。
let eraseMode = false;
let isErasing = false;
const ERASE_RADIUS_M = 12;

function eraseAt(lat, lng) {
  let touched = false;
  for (let si = strokes.length - 1; si >= 0; si--) {
    const st = strokes[si];
    const pieces = [];
    let seg = [];
    for (const q of st) {
      if (metersBetween(q, [lat, lng]) <= ERASE_RADIUS_M) {
        touched = true;
        if (seg.length >= 2) pieces.push(seg);
        seg = [];
      } else {
        seg.push(q);
      }
    }
    if (seg.length >= 2) pieces.push(seg);
    // 没改动就别动这一笔（pieces 会等于原笔，但对象不同，比较段数+首尾更稳）
    if (!(pieces.length === 1 && pieces[0].length === st.length)) {
      strokes.splice(si, 1, ...pieces);
    }
  }
  if (touched) redrawStrokes();
}

function strokesLength() {
  let m = 0;
  for (const st of strokes) {
    for (let i = 1; i < st.length; i++) m += metersBetween(st[i - 1], st[i]);
  }
  return m;
}
function redrawStrokes() {
  if ($('rMode').value === 'draw') previewInputsChanged();
  if (!map) return;
  if (drawLayer) map.removeLayer(drawLayer);
  drawLayer = L.featureGroup().addTo(map);
  for (const st of strokes) {
    L.polyline(st, { color: tok('--accent'), weight: 4, opacity: 0.95 }).addTo(drawLayer);
    // 起点单独标一下，用户要知道从哪开跑
    L.circleMarker(st[0], {
      radius: 5, color: tok('--warn'), fillColor: tok('--warn'), fillOpacity: 0.9, weight: 2
    }).addTo(drawLayer).bindTooltip('起点');
  }
  const m = strokesLength();
  let txt = strokes.length
    ? `${strokes.length} 笔 · ${(m / 1000).toFixed(2)} km`
    : '还没画';

  // 记分跑要求顺序经过全部打卡点，画的时候就告诉用户漏了哪个
  if (strokes.length && lastCheckpoints.length) {
    const flat = [];
    for (const st of strokes) flat.push(...st);
    let hit = 0;
    const missed = [];
    for (const c of lastCheckpoints) {
      // 手绘点是 Leaflet 给的 GCJ-02，这里也必须拿打卡点的 GCJ-02 来算距离。
      // 原来写的是 [c.lat, c.lng]（BD-09），两套坐标系混算，500 米上下的偏差
      // 会让「经过/漏掉」判反。坐标拿不到的按「漏掉」计，分母保持一致。
      const ll = coordOf(c);
      if (!ll) { missed.push(`#${c.index}`); continue; }
      let best = Infinity;
      // 点位到任一采样点的距离；采样点本身就够密（3 m 一个）
      for (const q of flat) {
        const d = metersBetween(ll, q);
        if (d < best) best = d;
      }
      if (best < 25) hit++;
      else missed.push(`#${c.index}`);
    }
    txt += ` · 点位 ${hit}/${lastCheckpoints.length}`;
    if (missed.length) txt += `（漏 ${missed.join(',')}）`;
  }
  // 手绘长度只作参考，生成后以预览显示的实际里程为准。
  if (strokes.length) {
    const targetKm = parseFloat($('rDist') && $('rDist').value);
    const drawnKm = m / 1000;
    if (Number.isFinite(targetKm) && targetKm > 0) {
      const diff = targetKm - drawnKm;
      if (diff > 0) {
        txt += ` · 目标 ${targetKm.toFixed(2)} km，还差 ${Math.ceil(diff * 1000)} m`;
      } else {
        txt += ` · 已画到目标 ${targetKm.toFixed(2)} km，请以生成后的实际里程为准`;
      }
    }
  }
  $('drawInfo').textContent = txt;
}

function setDrawMode(on) {
  if (on) stopOtherMapModes('draw');
  drawMode = on;
  if (!map) return;
  if (on) {
    map.dragging.disable();
    map.getContainer().style.cursor = 'crosshair';
    $('drawStart').textContent = '暂停绘制';
  } else {
    map.dragging.enable();
    map.getContainer().style.cursor = '';
    $('drawStart').textContent = '继续绘制';
  }
  syncPickTools();
}
function clearDrawing() {
  strokes = [];
  currentStroke = null;
  isPointerDown = false;
  redrawStrokes();
}
function useDrawing() {
  const usable = strokes.filter(s => s.length >= 2);
  if (!usable.length) { alert('先画一条线'); return null; }
  // 多笔按顺序首尾拼成一条，供后端重采样
  const merged = [];
  for (const st of usable) {
    if (merged.length && metersBetween(merged[merged.length - 1], st[0]) < 30) {
      merged.push(...st.slice(1));
    } else {
      merged.push(...st);
    }
  }
  return merged;
}

function initDrawing() {
  if (!map || map.__drawBound) return;
  map.__drawBound = true;
  const el = map.getContainer();

  const toLatLng = ev => {
    const r = el.getBoundingClientRect();
    return map.containerPointToLatLng(L.point(ev.clientX - r.left, ev.clientY - r.top));
  };

  el.addEventListener('pointerdown', ev => {
    if (blockMode) {
      ev.preventDefault();
      blockStart = toLatLng(ev);
      blockTemp = L.rectangle(L.latLngBounds(blockStart, blockStart), {
        color: '#f85149', weight: 2, fillOpacity: .2,
      }).addTo(map);
      return;
    }
    if (!drawMode) return;
    if (eraseMode) {
      ev.preventDefault();
      isErasing = true;
      try { el.setPointerCapture(ev.pointerId); } catch (e) {}
      const p = toLatLng(ev);
      eraseAt(p.lat, p.lng);
      return;
    }
    ev.preventDefault();
    isPointerDown = true;
    el.setPointerCapture(ev.pointerId);
    const ll = toLatLng(ev);
    currentStroke = [[ll.lat, ll.lng]];
    strokes.push(currentStroke);
    redrawStrokes();
  });

  el.addEventListener('pointermove', ev => {
    if (blockMode && blockStart && blockTemp) {
      blockTemp.setBounds(L.latLngBounds(blockStart, toLatLng(ev)));
      return;
    }
    if (isErasing) {
      ev.preventDefault();
      const p = toLatLng(ev);
      eraseAt(p.lat, p.lng);
      return;
    }
    if (!drawMode || !isPointerDown || !currentStroke) return;
    ev.preventDefault();
    const ll = toLatLng(ev);
    const last = currentStroke[currentStroke.length - 1];
    // 太密的点丢掉，不然一条线几千个点，报文会爆
    if (metersBetween(last, [ll.lat, ll.lng]) < 3) return;
    currentStroke.push([ll.lat, ll.lng]);
    redrawStrokes();
  });

  const finish = ev => {
    if (blockMode && blockStart && blockTemp) {
      const b = blockTemp.getBounds();
      blockTemp.remove();
      blockTemp = null;
      blockStart = null;
      // 太小的当成误点，不记
      const dN = metersBetween([b.getSouth(), b.getWest()], [b.getNorth(), b.getEast()]);
      if (dN >= 8) {
        previewInputsChanged();
        localBlockers.push(blockerRectFromBounds(b));
        drawBlockers();
      }
      return;
    }
    if (isErasing) {
      isErasing = false;
      try { el.releasePointerCapture(ev.pointerId); } catch (e) {}
      redrawStrokes();
      return;
    }
    if (!isPointerDown) return;
    isPointerDown = false;
    currentStroke = null;
    try { el.releasePointerCapture(ev.pointerId); } catch (e) {}
    redrawStrokes();
  };
  el.addEventListener('pointerup', finish);
  el.addEventListener('pointercancel', finish);
  el.addEventListener('pointerleave', finish);

  $('drawStart').onclick = () => setDrawMode(!drawMode);
  $('drawUndo').onclick = () => { strokes.pop(); redrawStrokes(); };
  $('drawErase').onclick = () => {
    eraseMode = !eraseMode;
    $('drawErase').textContent = eraseMode ? '橡皮（开）' : '橡皮';
    // 没有现成的按钮激活类，直接用强调色标一下，省得改一套 CSS
    $('drawErase').style.color = eraseMode ? 'var(--accent)' : '';
    $('drawErase').style.borderColor = eraseMode ? 'var(--accent)' : '';
    setOut(eraseMode ? '橡皮已开：按住划过要删的那一段（12m 内）' : '橡皮已关，回到绘制');
  };
  $('drawClear').onclick = clearDrawing;
  $('drawUse').onclick = () => {
    const merged = useDrawing();
    if (!merged) return;
    setDrawMode(false);
    $('drawInfo').textContent =
      `已采用 ${(strokesLength() / 1000).toFixed(2)} km，请点「生成轨迹」核对路线`;
  };
}

/* 两个轨迹开关：勾上立刻上图，取消立刻摘下来，不用重新规划 */
document.addEventListener('change', (e) => {
  const id = e.target && e.target.id;
  if (id === 'showTrack' && trackLayer) {
    e.target.checked ? trackLayer.addTo(map) : map.removeLayer(trackLayer);
  }
  if (id === 'showRec' && layer && !historyOwnsMap()) {
    e.target.checked ? layer.addTo(map) : map.removeLayer(layer);
  }
});

;
// features/geo/exclusions
/* ---------- 禁区标注 ----------
 * OSM 在国内校园基本是空白（实测这个校区整个 bbox 只有 15 个 way、76 个
 * node，一栋楼都没有），Overpass 拉不到建筑轮廓，轨迹就只能按几何直线走，
 * 从教学楼、宿舍楼中间穿过去。
 *
 * 这里让人在地图上圈一次：拖出矩形盖住楼，存到本地 blockers.json，
 * 之后所有规划都会绕开（fence_route::avoid_blockers）。
 */
let blockMode = false, blockStart = null, blockTemp = null, localBlockers = [];
let blockLayer = null;

function blockerRectFromBounds(b) {
  return [
    [b.getSouth(), b.getWest()],
    [b.getSouth(), b.getEast()],
    [b.getNorth(), b.getEast()],
    [b.getNorth(), b.getWest()],
  ];
}

function drawBlockers() {
  if (!blockLayer) return;
  blockLayer.clearLayers();
  localBlockers.forEach(poly => {
    L.polygon(poly, { color: tok('--bad'), weight: 2, dashArray: '5 3', fillOpacity: .18 })
      .addTo(blockLayer);
  });
  const n = localBlockers.length;
  $('blockInfo').textContent = blockMode
    ? (n ? `拖拽继续圈，共 ${n} 块；画完点「保存禁区」` : '在地图上按住拖出一个矩形，把楼盖住')
    : (n ? `已标注 ${n} 块禁区（轨迹会绕开）` : '还没标注禁区');
}

function setBlockMode(v) {
  if (v) stopOtherMapModes('block');
  blockMode = v;
  $('blockStart').textContent = v ? '停止标注' : '标注禁区（画楼）';
  if (map) map.getContainer().style.cursor = v ? 'crosshair' : '';
  if (!v && blockTemp) { blockTemp.remove(); blockTemp = null; }
  blockStart = null;
  syncPickTools();
  drawBlockers();
}

async function loadBlockers() {
  try {
    const r = await api('/api/blockers');
    localBlockers = (r.polys || []).map(p => p.map(q => [q[0], q[1]]));
    drawBlockers();
  } catch (e) {
    $('blockInfo').textContent = '读取已存禁区失败：' + e.message;
  }
}

function initBlockers() {
  if (!map || map.__blockBound) return;
  map.__blockBound = true;
  blockLayer = L.layerGroup().addTo(map);
  $('blockStart').onclick = () => setBlockMode(!blockMode);
  $('blockUndo').onclick = () => {
    if (!localBlockers.length) return;
    previewInputsChanged();
    localBlockers.pop();
    drawBlockers();
  };
  $('blockSave').onclick = async () => {
    const btn = $('blockSave');
    if (btn.disabled) return;
    // 打卡点回钉会撤销避让（`pin_checkpoints` 无条件把点插回路径），所以
    // 一块盖住打卡点的禁区等于对那个点无效——绕出去又被钉回来。审计链是
    // 「先推再钉」三步互相打架，更彻底的做法是路图求解时就把必经点当输入，
    // 做不到就直接报错，不留静默穿墙。
    // 这里至少在保存那一刻就把话说清楚，别等生成完才发现墙上有个洞。
    if (lastCheckpoints.length && localBlockers.length) {
      const covered = [];
      lastCheckpoints.forEach((c, i) => {
        const ll = coordOf(c);
        if (!ll) return;
        if (localBlockers.some(poly => pointInPoly(poly, ll[0], ll[1]))) {
          const name = (c.pointName || c.name || '').trim();
          covered.push(name ? `#${i + 1} ${name}` : `#${i + 1}`);
        }
      });
      if (covered.length && !confirm(
        `${covered.length} 个打卡点落在你要保存的禁区里：\n\n${covered.join('\n')}\n\n` +
        `这些点必须经过（服务端按轨迹是否到过点位判定），而绕行会被打卡点回钉撤销——` +
        `所以这几块禁区对它们无效，轨迹仍会穿过去。\n\n` +
        `想真正绕开就把禁区缩小、或者挪开不要压住打卡点。\n\n仍然保存？`
      )) return;
    }
    busy(btn, true);
    try {
      const r = await api('/api/blockers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ polys: localBlockers }),
      });
      previewInputsChanged();
      $('blockInfo').textContent = `已保存 ${r.saved} 块禁区，之后的轨迹会绕开`;
      setBlockMode(false);
    } catch (e) {
      $('blockInfo').textContent = '保存失败：' + e.message;
    } finally {
      busy(btn, false);
    }
  };
  loadBlockers();
}

;
// features/records/timeline
/* ---------- 记录列表 ---------- */
let recordsGeneration = 0;
let detailGeneration = 0;
async function loadRecords() {
  const generation = ++recordsGeneration;
  ++detailGeneration;
  fillRecords([], '正在读取记录…');
  $('list').innerHTML = '<div class="empty"><span class="spin"></span> 加载中…</div>';
  try {
    const data = await api('/api/records?page=1&size=20&type=1');
    if (generation !== recordsGeneration) return;
    const rows = pickRows(data);
    fillRecords(rows);
    if (!rows.length) {
      $('list').innerHTML = '<div class="empty">这个学期还没有跑步记录</div>';
      return;
    }
    $('list').innerHTML = rows.map((r, i) => recHtml(r, i)).join('');
    filterRecords(recordFilter);
    [...document.querySelectorAll('.rec')].forEach((el, i) => {
      el.onclick = () => { selectRec(rows[i], el); revealMap(); };
      // 键盘用户也要能开记录：原来是纯 div + onclick，Tab 根本走不到
      el.onkeydown = (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          selectRec(rows[i], el);
          revealMap();
        }
      };
    });
    // rrid 点一下复制。它挂在 .rec 里面，不拦一下的话点它也会选中整条记录。
    [...document.querySelectorAll('.rec .rid')].forEach(el => {
      el.onclick = async (ev) => {
        ev.stopPropagation();
        const id = el.dataset.rrid;
        try {
          await navigator.clipboard.writeText(id);
          const t = el.textContent;
          el.textContent = '已复制 ' + id;
          setTimeout(() => { el.textContent = t; }, 1200);
        } catch {
          // 非 https 或没权限时 clipboard 不可用，退回选中文本让用户手动复制
          const r = document.createRange();
          r.selectNodeContents(el);
          const sel = getSelection();
          sel.removeAllRanges();
          sel.addRange(r);
        }
      };
    });
    const first = $('list').querySelector('.rec:not([hidden])');
    if (first) selectRec(rows[Number(first.dataset.i)],first);
    else $('detail').textContent = '没有符合筛选条件的记录';
  } catch (e) {
    if (generation !== recordsGeneration) return;
    fillRecords([], '暂时无法加载记录');
    $('list').innerHTML = '<div class="empty" style="color:var(--bad)">' + esc(e.message) + '</div>';
  }
}

/* 里程读数：统一成公里。
 * 服务端给米（totalDis=2000），个别接口给公里（2.5），单看数字分不清，
 * 用 200 做阈值：跑步记录不可能小于 0.2 km，小于它的一定是公里口径。
 * 后端已经补了 distanceKm，这里是第二道保险（后端没更新时前端也能显示对）。 */
function km(obj, ...keys) {
  if (obj && obj.distanceKm != null && keys[0] === 'totalDistance') return num(obj.distanceKm);
  for (const k of keys) {
    const v = num(obj?.[k]);
    if (v > 0) return v < 200 ? v : v / 1000;
  }
  return 0;
}

/* 列表响应结构在不同版本里可能是 {records:[...]} / {list:[...]} / 直接数组 */
function pickRows(d) {
  if (Array.isArray(d)) return d;
  for (const k of ['records', 'list', 'rows', 'data', 'items']) {
    if (Array.isArray(d?.[k])) return d[k];
  }
  return [];
}

function recHtml(r, i) {
  // 服务端字段是 totalDis（米），后端已归一化出 totalDistance/distanceKm；
  // 这里再兜一层并做量级判断，免得哪天出口改名又变回 0.00 km。
  const dist = km(r, 'totalDistance', 'totalDis', 'total_distance', 'distance');
  const secs = int(r.totalTime ?? r.total_time ?? r.runTime);
  // 服务端判定字段是 complete（bool）。以前读 isValid / status===1，
  // 而服务端根本不给这两个 —— undefined 恒为假，于是每条都显示「未达标」，
  // 哪怕 complete=true、statusInfo 写着「太棒了，恭喜您完成了跑步」。
  const valid = r.complete ?? r.completed ?? r.isValid ?? r.is_valid ?? false;
  const start = r.startTime ?? r.start_time;
  // rrid 必须显示出来。之前它只在代码里当参数用，界面上从来没有过——
  // 结果让用户「把那条记录的 rrid 发我」时，他根本没有任何地方能看到它。
  // 报 issue 时这是唯一能把一条记录指认出来的东西。
  const rid = r.rrid ?? r.id ?? r.recordId;
  return `<div class="rec" data-i="${i}" role="button" tabindex="0"
    aria-label="${dist.toFixed(2)} 公里，${fmtDur(secs)}，${valid ? '有效' : '未达标'}">
    <div class="r1">
      <span class="dist">${dist.toFixed(2)} km</span>
      <span class="tag ${valid ? 'ok' : 'bad'}">${valid ? '有效' : '未达标'}</span>
    </div>
    <div class="r2">
      <span>${fmtDate(start)}</span>
      <span>${fmtDur(secs)}</span>
      <span>${pace(dist, secs)}</span>
    </div>
    ${rid ? `<div class="rid" data-rrid="${esc(rid)}" title="点击复制 rrid">rrid ${esc(rid)}</div>` : ''}
  </div>`;
}

/* ---------- 单条详情 ---------- */
async function selectRec(r, el) {
  const generation = ++detailGeneration;
  if (el) syncRecordSelection(Number(el.dataset.i));
  document.querySelectorAll('.rec').forEach(x => x.classList.remove('sel'));
  if (el) el.classList.add('sel');
  const rrid = r.rrid ?? r.id ?? r.recordId;
  layer.clearLayers();
  $('detail').innerHTML = '<span class="spin"></span> 加载轨迹…';
  if (!rrid) { $('detail').textContent = '这条记录没有 rrid'; return; }

  try {
    const d = await api('/api/record/' + rrid);
    if (generation !== detailGeneration) return;
    let pts = findTrack(d), obs;
    // 服务端详情不带轨迹点（jsonFromObs=1 时 App 也去查手机本地库），
    // 但轨迹对象一直在 OBS 里：key 是 run_data/{rrid/1000000}/{rrid}.json。
    // 拉下来 → gzip 解压 → 取 run_data.allLocJson → 就能画线。
    //
    // 兜底判据是「**有没有有效点位**」，不是「数组里有没有东西」：
    // findTrack → parseCoordArray 只会吐出通过 valid() 的点，所以 pts.length
    // 就是有效点数，0 才代表接口真的没带坐标。以前写的是 pts.length <= 1，
    // 而 -1,-1 也算有效点（|-1| ≤ 90 当然过），114 个假点把数组塞满，
    // 这里永远判不出「没点位」，OBS 兜底就再也走不到了。
    if (pts.length === 0) {
      $('detail').innerHTML = '<span class="spin"></span> 从 OBS 拉轨迹…';
      obs = await obsTrack(rrid, d);
      if (generation !== detailGeneration) return;
      pts = obs.pts;
    }
    const ranges = await detailGaitRanges(d, obs?.samples);
    if (generation !== detailGeneration) return;
    rememberGaitDetail(r, d, ranges);
    const html = detailHtml(d, pts.length, ranges, r);
    if (pts.length > 1) {
      const line = L.polyline(pts, { color: '#316ee5', weight: 5, opacity: .9 }).addTo(layer);
      L.circleMarker(pts[0], { radius: 6, color: '#ff9200', fillOpacity: 1 }).addTo(layer);
      L.circleMarker(pts[pts.length - 1], { radius: 6, color: '#f85149', fillOpacity: 1 }).addTo(layer);
      if (!historyOwnsMap()) fitRegion(line.getBounds(), 24);
      map.invalidateSize();
      $('detail').innerHTML = html;
      addUseRouteButton(pts, rrid, d);
    } else {
      // 画不出线时**不要移动地图**。这里原来 setView 到成都 (30.5,104.0)，
      // 一个东北某平原校区的记录点进去，地图直接跳到四川，比不画线更迷惑。
      // 保持当前视图即可，用户自己知道这条记录在哪跑的。
      $('detail').innerHTML = html +
        (pts.length === 1
          ? '<div style="margin-top:8px;color:var(--dim)">这条记录只有 1 个有效点位，连不成线。' +
            '（按「有有效点位就不去 OBS」的规则，这里不再兜底。）</div>'
          : '<div style="margin-top:8px;color:var(--dim)">OBS 里也没有这条记录的轨迹对象：' +
            '要么当时上传失败，要么 objectKey 对不上（旧版时区不稳，实测 11-07 那批 ' +
            'UTC+8 的 key 全是 404）。这条记录在哪儿都画不出线。</div>');
    }
  } catch (e) {
    if (generation !== detailGeneration) return;
    $('detail').innerHTML = '<span style="color:var(--bad)">' + esc(e.message) + '</span>';
  }
}

function gaitRangeText(range, unit, sample) {
  if (!range) return '—';
  const value = n => Number(n.toFixed(1));
  const limits = range.count === 1 ? value(range.min) : `最低 ${value(range.min)}，最高 ${value(range.max)}`;
  return `${limits} ${unit}（${range.count} ${sample}）`;
}

function detailHtml(d, n, ranges = {}, row = {}) {
  const g = (k, alt) => d[k] ?? alt;
  const dist = km(d, 'totalDistance', 'totalDis', 'total_distance');
  const vdist = km(d, 'validDistance', 'validDis', 'valid_distance');
  const secs = int(g('totalTime', g('total_time')));
  const vsecs = int(g('validTime', g('valid_time')));
  const cal = int(g('calorie'));
  const {cadence, stride, estimated} = gaitAverage({...row, ...d});
  const reason = g('unCompleteReason', g('uncomplete_reason'));
  // reasonList 是逐条规则的判定：complete=false 的那几条就是没达标的原因
  const reasons = Array.isArray(d.reasonList)
    ? d.reasonList.filter(x => x && x.complete === false && x.reason).map(x => x.reason)
    : [];
  // rrid 放第一行：报 issue 时它是最常被要的东西，藏在列表里翻起来麻烦
  const rid = g('rrid', g('recordId', g('id')));
  const rows = [
    ...(rid ? [['记录编号', 'rrid ' + rid]] : []),
    ['总距离', dist.toFixed(2) + ' km'],
    ['有效距离', vdist.toFixed(2) + ' km'],
    ['总时长', fmtDur(secs)],
    ['有效时长', fmtDur(vsecs)],
    ['配速', pace(dist, secs)],
    ['全程平均步频', cadence ? cadence.toFixed(1) + ' 步/分' : '—'],
    ['10 秒步频', gaitRangeText(ranges.cadence, '步/分', '个有步数的完整时段')],
    ['全程平均步长', stride ? stride.toFixed(1) + ' 厘米/步' + (estimated ? '（估算）' : '') : '—'],
    ['每公里平均步长', gaitRangeText(ranges.stride, '厘米/步', '个完整公里')],
    ['消耗', cal ? cal + ' 千卡' : '—'],
    ['轨迹点', n ? n + ' 个' : '无'],
  ];
  if (reasons.length) rows.push(['未通过规则', reasons.join('、')]);
  else if (reason) rows.push(['未达标原因', String(reason)]);
  // jsonFromObs=1 表示这条记录的轨迹在 App 本地库里，服务端不存点——详情页
  // 拉不到坐标是正常的，不是上传失败（见 docs/notes/TRAJECTORY-DISPLAY.md）。
  if (d.jsonFromObs === 1 && n === 0) {
    rows.push(['轨迹来源', 'App 本地库（服务端不存轨迹点）']);
  }
  const highlights = [
    ['距离', dist.toFixed(2) + ' km'],['时长',fmtDur(secs)],
    ['配速',pace(dist, secs)],['消耗',cal ? cal + ' 千卡' : '—']
  ];
  const cells = highlights.map(([k,v]) => `<div><span>${k}</span><b>${esc(String(v))}</b></div>`).join('');
  const all = rows.map(([k,v]) => `<span>${k}</span><span>${esc(String(v))}</span>`).join('');
  const note = reasons.length ? reasons.join('、') : reason;
  return `<div class="quick-grid">${cells}</div>
    <details><summary>完整数据${note ? ' · 未达标' : ''}</summary><div class="kv">${all}</div></details>`;
}

;
// features/records/trace
/* ---------- 从 OBS 拉轨迹 ----------
 * 服务端详情接口对工具提交的记录不返回坐标（jsonFromObs=1 → App 查本地库），
 * 但轨迹对象确实在对象存储里，key 规则是 run_data/{rrid/1000000}/{rrid}.json。
 * 用后端 /api/obs/fetch 换 Get 签名下载，浏览器侧用 DecompressionStream('gzip')
 * 解压，再取 run_data.allLocJson。
 */
async function ungzipB64(b64) {
  const bin = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
  const out = new Blob([bin]).stream().pipeThrough(new DecompressionStream('gzip'));
  return await new Response(out).text();
}

// 详情可能直接带数组或 JSON 字符串。OBS 把步频和分圈各自压成 gzip + base64。
// 每项只用第一份可用数据，避免同一时段重复计数。损坏的列不影响轨迹或其他列。
async function readGaitRange(sources, measure) {
  for (let rows of sources) {
    if (typeof rows === 'string' && rows.trim()) {
      try {
        rows = JSON.parse(rows.trimStart().startsWith('[') ? rows : await ungzipB64(rows));
      } catch { continue; }
    }
    if (!Array.isArray(rows)) continue;
    let min = Infinity, max = 0, count = 0;
    for (const row of rows) {
      if (!row || typeof row !== 'object') continue;
      const value = measure(row);
      if (!Number.isFinite(value) || value <= 0) continue;
      min = Math.min(min, value);
      max = Math.max(max, value);
      count++;
    }
    if (count) return {min, max, count};
  }
  return null;
}

async function detailGaitRanges(d, obs) {
  const number = v => typeof v === 'number' || (typeof v === 'string' && v.trim()) ? Number(v) : NaN;
  // 末段可能按 10 秒补齐时间戳。分清相对毫秒与绝对时间，排除越过终点的窗口。
  const timestamp = v => v >= 1e12 ? v : v >= 1e9 ? v * 1000 : NaN;
  const runStart = timestamp(number(d.startTime ?? d.start_time));
  const runStop = timestamp(number(d.stopTime ?? d.stop_time));
  const durationMs = number(d.totalTime ?? d.total_time) * 1000;
  const lastMs = runStop || (durationMs > 0 ? runStart + durationMs : NaN);
  const [cadence, stride] = await Promise.all([
    readGaitRange([d.stepsPerTenSec, d.step_freq_json, d.stepFreqJson, obs?.step_freq_json], row => {
      const start = number(row.beginTime), end = number(row.endTime), steps = number(row.stepsNum);
      if (!Number.isSafeInteger(start) || start < 0 || end - start !== 10000) return null;
      if (start >= 1e12) {
        if (start < runStart || end > lastMs) return null;
      } else if (durationMs > 0 && end > durationMs) return null;
      return Number.isSafeInteger(steps) ? steps * 6 : null;
    }),
    readGaitRange([d.laps, d.laps_json, d.lapsJson, obs?.laps_json], lap => {
      if (lap.isFullLap != null && lap.isFullLap !== true) return null;
      const meters = number(lap.distance);
      if (lap.distance == null ? lap.isFullLap !== true : meters !== 1000) return null;
      const stride = number(lap.avgStride);
      if (stride > 0) return stride;
      const steps = number(lap.step);
      return Number.isSafeInteger(steps) && steps > 0 ? meters * 100 / steps : null;
    })
  ]);
  return {cadence, stride};
}

/// 把毫秒戳按给定时区偏移格成 YYYYMMDDHH，用来拼 objectKey。
function stampHour(ms, offSec) {
  const d = new Date(ms + offSec * 1000);
  const p = n => String(n).padStart(2, '0');
  return d.getUTCFullYear() + p(d.getUTCMonth() + 1) + p(d.getUTCDate()) + p(d.getUTCHours());
}

/// 从对象存储拉轨迹。**候选 key 逐个试**。
///
/// 这里原来只试 `run_data/{rrid/1000000}/{rrid}.json` 一种，但上传侧用的
/// 是 `run_data/{YYYYMMDDHH}/{uuid}.json`——两套根本不是同一个东西。
/// 一个用 rrid 当文件名、拿前 4 位当「小时段」；另一个用时间戳当小时段、
/// uuid 当文件名。只试一种，另一边传上去就等于白传。
///
/// 所以按可能性从高到低排一串候选，命中就停。真机记录的 key 规则始终
/// 没有硬证据（obs.rs 和前端注释各说一套，都说自己是实测），穷举比我
/// 们继续猜便宜——每个对象才几 KB。
async function obsTrack(rrid, detail) {
  const d = detail || {};
  const uuid = d.uuid || d.runUuid || d.run_uuid || d.fileId;
  const st = num(d.startTime) || num(d.start_time);

  const cands = [];
  // ① 真机格式（前端注释的说法）：rrid 前 4 位当小时段
  cands.push('run_data/' + Math.floor(rrid / 1000000) + '/' + rrid + '.json');
  // ② 我们上传的格式：本地时区（UTC+8）小时段 + uuid
  if (uuid && st) cands.push('run_data/' + stampHour(st, 8 * 3600) + '/' + uuid + '.json');
  // ③ 同一套的 UTC 版本（上传时两份都传了）
  if (uuid && st) cands.push('run_data/' + stampHour(st, 0) + '/' + uuid + '.json');
  // ④ rrid 前 6 位（万一小时段是 YYYYMM 而不是 YYYYMMDD）
  cands.push('run_data/' + Math.floor(rrid / 10000) + '/' + rrid + '.json');
  // ⑤ 兜底目录
  if (uuid && st) cands.push('runData/' + (d.uid || '') + '/' + (d.sportType || 1) + '/' + Math.floor(st / 1000) + '_' + uuid + '.txt');

  let samples;
  for (const key of cands) {
    try {
      const j = await api('/api/obs/fetch', { method: 'POST', body: JSON.stringify({ key }) });
      const obj = j.data ?? j;
      if (!samples && (obj?.step_freq_json || obj?.laps_json)) samples = obj;
      if (!obj?.run_data) continue;
      const wrap = JSON.parse(await ungzipB64(obj.run_data));
      const raw = wrap.allLocJson;
      const arr = typeof raw === 'string' ? JSON.parse(raw) : raw;
      if (!Array.isArray(arr) || arr.length < 2) continue;
      // 走和 findTrack 同一个解析器：gLat/gLng 优先、占位（-1/0）剔除、
      // 输出 [lat, lng]。
      // 原来这里是 `num(p.gLat) || num(p.lat)` + `.filter(p => p.lat && p.lng)`：
      // 判的是「有没有值」，而 -1 是真值，于是 -1,-1 全留下来，整条轨迹
      // 又被画回几内亚湾——兜底路径本身也是坏的。
      const pts = parseCoordArray(arr);
      if (pts.length > 1) {
        console.log('[obs] 命中 key:', key, '点数', pts.length);
        return {pts, samples:obj};
      }
    } catch (e) {
      // 404 就是没这个对象，继续试下一个
    }
  }
  console.warn('[obs] 全部候选 key 都没取到轨迹:', cands);
  return {pts:[], samples};
}

/* ---------- 轨迹自动探测 ----------
 * 服务端字段名不稳定，递归扫描 JSON：
 *   1. 形如 "lng,lat,lng,lat,..." 的字符串
 *   2. 形如 [[lng,lat], ...] 的数组
 *   3. 形如 [{lat,lng|lon|latitude,longitude}, ...] 的对象数组
 *      —— 真机那批点位是 {lat:-1, lng:-1, gLat, gLng}，字段名与占位值都由
 *      coordOf 处理（gLat/gLng 优先，-1/0 一律当占位丢弃）。
 * 取**有效点数最多**的那一个（parseCoordArray 只返回通过 valid() 的点，
 * 所以「数组很长但全是 -1」不会再赢过一段短的真轨迹）。
 */
function findTrack(obj) {
  let best = [];
  const visit = (v, depth) => {
    if (depth > 6 || v == null) return;
    if (typeof v === 'string') {
      const pts = parseCoordString(v);
      if (pts.length > best.length) best = pts;
      return;
    }
    if (Array.isArray(v)) {
      const pts = parseCoordArray(v);
      if (pts.length > best.length) best = pts;
      v.forEach(x => visit(x, depth + 1));
      return;
    }
    if (typeof v === 'object') {
      Object.values(v).forEach(x => visit(x, depth + 1));
    }
  };
  visit(obj, 0);
  return best;
}

/// 占位坐标的哨兵值。
///
/// 真机的点位对象长这样（OBS 里 25 个字段那份，见
/// re/zjwh740/evidence/obs_real_20261002.json）：
///   { lat: -1.0, lng: -1.0, gLat: "48.123456", gLng: "104.123456", ... }
/// `lat`/`lng` 固定填 -1，是 App 的「未定位」哨兵；真实坐标在 gLat/gLng。
/// 服务端另有一批响应把 lat/lon 填 0（api/coord.rs 顶部注释写了）。
/// 这两个值都不是坐标，不能拿来画图、也不能算「有点位」。
function isPlaceholderCoord(v) {
  return v === 0 || v === -1;
}

function valid(lat, lng) {
  return Number.isFinite(lat) && Number.isFinite(lng) &&
         Math.abs(lat) <= 90 && Math.abs(lng) <= 180 &&
         !isPlaceholderCoord(lat) && !isPlaceholderCoord(lng);
}

/// 取一个坐标字段的数值。空值给 NaN（不是 0，0 在这里是哨兵），字符串
/// "48.123456" 也认——真机把 gLat/gLng 序列化成字符串，这里必须能转。
function coordNum(v) {
  if (v === null || v === undefined || v === '') return NaN;
  return Number(v);
}

/// 从任意点位对象里取出 [lat, lng]（有效坐标）；取不到给 null。
///
/// 规则：**成对**按优先级找，第一对通过 valid() 的就是它——
///   ① gLat/gLng   真机与 OBS 的真实坐标（GCJ-02，可能是字符串）
///   ② gcjLat/gcjLng  /api/plan 的打卡点（GCJ-02，对得上高德瓦片）
///   ③ glat/glng、glat/glon   围栏 / 采样点的 GCJ-02 写法
///   ④ lat/lng、lat/lon、latitude/longitude   兜底（多为 BD-09，且常是占位）
/// 必须成对取：gLat 是 GCJ-02、lat 是 BD-09，跨套拼出来的点会差几百米。
/// 一对都过不了 valid()（比如全是 -1）就返回 null——这个点没有坐标。
/// 点是否在多边形内（射线法）。和 Rust 那边 `fence_route::contains`
/// 同一套判定，用于在**保存禁区时**就发现「这块盖住了打卡点」。
function pointInPoly(poly, lat, lng) {
  if (!Array.isArray(poly) || poly.length < 3) return false;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const yi = poly[i][0], xi = poly[i][1];
    const yj = poly[j][0], xj = poly[j][1];
    if (((yi > lat) !== (yj > lat)) && (lng < (xj - xi) * (lat - yi) / (yj - yi) + xi)) {
      inside = !inside;
    }
  }
  return inside;
}

function coordOf(p) {
  if (!p || typeof p !== 'object') return null;
  const pairs = [
    [p.gLat, p.gLng],
    [p.gcjLat, p.gcjLng],
    [p.glat, p.glng], [p.glat, p.glon],
    [p.lat, p.lng], [p.lat, p.lon],
    [p.latitude, p.longitude], [p.latitude, p.lon],
  ];
  for (const [a, b] of pairs) {
    const lat = coordNum(a), lng = coordNum(b);
    if (valid(lat, lng)) return [lat, lng];
  }
  return null;
}

function parseCoordString(s) {
  if (s.length < 20 || !/[\d.]/.test(s)) return [];
  // 常见：lng,lat,lng,lat,... 或 lng,lat;lng,lat
  const nums = s.split(/[;,\s]+/).map(Number).filter(n => Number.isFinite(n));
  if (nums.length < 4) return [];
  const out = [];
  for (let i = 0; i + 1 < nums.length; i += 2) {
    const a = nums[i], b = nums[i + 1];
    // 判断哪个是纬度：国内 lat 在 18~54，lng 在 73~136
    if (valid(b, a) && Math.abs(b) < 60) out.push([b, a]);
    else if (valid(a, b) && Math.abs(a) < 60) out.push([a, b]);
  }
  return out;
}

function parseCoordArray(arr) {
  if (!arr.length) return [];
  const first = arr[0];
  if (Array.isArray(first) && first.length >= 2) {
    const out = [];
    for (const p of arr) {
      const a = Number(p[0]), b = Number(p[1]);
      if (valid(b, a) && Math.abs(b) < 60) out.push([b, a]);
      else if (valid(a, b) && Math.abs(a) < 60) out.push([a, b]);
    }
    return out;
  }
  if (first && typeof first === 'object') {
    const out = [];
    for (const p of arr) {
      // 字段名交给 coordOf：gLat/gLng 优先，占位（-1/0）剔除。
      // 以前这里只认 lat/latitude + lng/lon/longitude，真机那批点位
      // lat=-1,lng=-1 全部通过 valid()，114 个假点照样当成有效轨迹。
      const ll = coordOf(p);
      if (ll) out.push(ll);
    }
    return out;
  }
  return [];
}

;
// features/records/gait
// 全程均值。总步数缺失时才用平均步频和时长估算步长，单位为厘米/步。
function gaitAverage(row) {
  const seconds = num(row.totalTime ?? row.total_time ?? row.runTime);
  const steps = num(row.totalSteps ?? row.total_steps ?? row.steps);
  const reported = num(row.avgStepFreq ?? row.avg_step_freq ?? row.stepFreq);
  const cadence = reported > 0 ? reported : seconds > 0 && steps > 0 ? steps * 60 / seconds : null;
  // distanceKm 可能只保留两位小数，优先使用原始里程。
  const distance = km(row, 'totalDis', 'totalDistance', 'total_distance', 'distance') || num(row.distanceKm);
  const count = steps > 0 ? steps : cadence && seconds > 0 ? cadence * seconds / 60 : 0;
  const stride = distance > 0 && count > 0 ? distance * 100000 / count : null;
  const secondsPerKm = distance > 0 && seconds > 0 ? seconds / distance : null;
  return {cadence, stride, secondsPerKm, estimated: stride != null && steps <= 0};
}

// 只保留当前列表对象对应的数字。刷新记录或换账号后，即使 rrid 相同也不会复用。
const gaitDetails = new WeakMap();
function rememberGaitDetail(row, detail, ranges) {
  gaitDetails.set(row, {average: gaitAverage({...row, ...detail}), ranges});
}

function gaitQuantile(values, p) {
  values.sort((a,b) => a-b);
  const pos = (values.length-1)*p;
  const lo = Math.floor(pos);
  return values[lo] + (values[Math.ceil(pos)]-values[lo])*(pos-lo);
}

function estimateGaitRange(samples, metric) {
  // 每次跑步等权，避免里程长的记录或某一段的极端值决定上下限。
  const segments = samples.map(s => s.ranges?.[metric]).filter(r => r?.count >= 2);
  if (segments.length >= 3) {
    return {
      kind:'segments', count:segments.length,
      min:gaitQuantile(segments.map(s => s.min), 0.5),
      max:gaitQuantile(segments.map(s => s.max), 0.5)
    };
  }
  // 列表只有全程均值。至少 5 条时四分位数才不依赖最小、最大那两条。
  const means = samples.map(s => s.average[metric]).filter(v => v > 0 && Number.isFinite(v));
  if (means.length < 5) return null;
  return {
    kind:'averages', count:means.length,
    min:gaitQuantile(means, 0.25), max:gaitQuantile(means, 0.75)
  };
}

function gaitReference(rows, secondsPerKm, sportType, sourceId) {
  const samples = [];
  const seen = new Set();
  for (const row of rows) {
    const id = String(row.rrid ?? row.id ?? row.recordId ?? '');
    if (id && (id === String(sourceId) || seen.has(id))) continue;
    // 记录列表默认查询记分跑。只比较同跑法、每公里用时相差不超过 15% 的记录。
    if (num(row.sportType ?? row.sport_type ?? 1) !== sportType) continue;
    const sample = gaitDetails.get(row) ?? {average:gaitAverage(row)};
    const pace = sample.average.secondsPerKm;
    if (!(pace > 0 && secondsPerKm > 0) || Math.abs(pace - secondsPerKm) > secondsPerKm * 0.15) continue;
    if (!sample.average.cadence && !sample.average.stride && !sample.ranges?.cadence && !sample.ranges?.stride) continue;
    samples.push(sample);
    if (id) seen.add(id);
  }
  return {cadence:estimateGaitRange(samples,'cadence'), stride:estimateGaitRange(samples,'stride')};
}

function gaitRangeValue(range, digits = 1) {
  if (!Number.isFinite(range?.min) || !Number.isFinite(range?.max) || range.max < range.min) return '';
  const [lo, hi] = [range.min, range.max].map(v => Number(v.toFixed(digits)));
  return lo === hi ? String(lo) : `${lo}～${hi}`;
}

function gaitPreviewHtml(rows, secondsPerKm, sportType, sourceId) {
  const ref = gaitReference(rows, secondsPerKm, sportType, sourceId);
  if (!ref.cadence && !ref.stride) return '';
  const line = (range, name, interval, unit) => {
    if (!range) return '';
    const label = range.kind === 'segments' ? interval + name + '范围' : '平均' + name + '参考';
    return `<div class="kv"><span>${label} · ${range.count} 次</span><b>${gaitRangeValue(range)} ${unit}</b></div>`;
  };
  const kinds = [ref.cadence?.kind, ref.stride?.kind];
  const notes = ['仅比较跑法相同、配速相差 15% 以内的记录，不参与本次模拟。'];
  if (kinds.includes('segments')) notes.push('范围两端分别取各次分段最低值、最高值的中位数。');
  if (kinds.includes('averages')) notes.push('平均值参考取各次均值的中间 50%。');
  return '<details><summary>历史参考</summary>'
    + line(ref.cadence,'步频','10 秒','步/分') + line(ref.stride,'步长','整公里','厘米/步')
    + `<div class="note">${notes.join('')}</div></details>`;
}

;
// features/geo/route-shape
// 所有输入和输出都是底图上的 [纬度, 经度]。保留轨迹记录的顺序，不在拐弯处抄近路。
const HISTORY_PICK_METERS = 50;
const HISTORY_CLOSE_METERS = 25;
const withinHistoryRadius = (meters, limit) => meters <= limit + 1e-6;

function routeLenM(pts) {
  let length = 0;
  for (let i = 1; i < pts.length; i++) length += metersBetween(pts[i - 1], pts[i]);
  return length;
}

function cleanHistoryRoute(route) {
  if (!Array.isArray(route?.pts)) return null;
  const pts = [];
  for (const pair of route.pts) {
    if (!Array.isArray(pair) || pair.length < 2 ||
        !pair.slice(0,2).every(x => typeof x === 'number' || typeof x === 'string')) continue;
    const lat = coordNum(pair[0]), lng = coordNum(pair[1]);
    if (!valid(lat, lng)) continue;
    const prev = pts.at(-1);
    if (!prev || prev[0] !== lat || prev[1] !== lng) pts.push([lat, lng]);
  }
  const meters = routeLenM(pts);
  if (meters < 1) return null;
  return {rrid: String(route.rrid ?? ''), label: String(route.label || '历史路线'), pts, meters};
}

// 以点击处为原点，按纬度换算经度比例。返回在线段上的比例，供裁剪复用。
function segmentFraction(p, a, b) {
  const k = Math.cos(p[0] * Math.PI / 180);
  const dx = (b[1] - a[1]) * k, dy = b[0] - a[0];
  const length2 = dx * dx + dy * dy;
  if (!length2) return 0;
  const t = ((p[1] - a[1]) * k * dx + (p[0] - a[0]) * dy) / length2;
  return Math.max(0, Math.min(1, t));
}

function projectToHistory(p, pts, after = -1) {
  let best = null;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    const t = segmentFraction(p, a, b);
    const point = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    const meters = metersBetween(p, point);
    const pos = i - 1 + t;
    // 多圈轨迹会重复经过同一位置。距离相同时，优先取选定起点后的第一次经过。
    if (!best || meters < best.meters - 0.01 ||
        (Math.abs(meters - best.meters) <= 0.01 && best.pos <= after && pos > after)) {
      best = {point, pos, meters};
    }
  }
  return best;
}

function historySection(pts, start, end) {
  if (!start && !end) return pts;
  const a = start || {point:pts[0],pos:0};
  const closed = pts.length > 2 && withinHistoryRadius(metersBetween(pts[0],pts.at(-1)),HISTORY_CLOSE_METERS);
  const b = end || (closed ? a : {point:pts.at(-1),pos:pts.length - 1});
  const wrap = b.pos <= a.pos;
  if (wrap && !closed) return null;
  const lo = Math.floor(a.pos) + 1, hi = Math.ceil(b.pos);
  const middle = wrap ? pts.slice(lo).concat(pts.slice(0,hi)) : pts.slice(lo,hi);
  const section = [a.point, ...middle, b.point].filter((q,i,list) =>
    !i || q[0] !== list[i-1][0] || q[1] !== list[i-1][1]);
  return routeLenM(section) >= 1 ? section : null;
}

// 局部平面上的多边形重心和面积。先平移到首点，避免直接对经纬度求积损失精度。
function historyVenueShape(ring) {
  const [lat,lng] = ring[0];
  let twiceArea = 0, x = 0, y = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i+1) % ring.length];
    const cross = (a[0]-lat)*(b[1]-lng) - (a[1]-lng)*(b[0]-lat);
    twiceArea += cross;
    x += (a[0]+b[0]-2*lat) * cross;
    y += (a[1]+b[1]-2*lng) * cross;
  }
  if (!twiceArea) return null;
  const center = [lat+x/(3*twiceArea), lng+y/(3*twiceArea)];
  const area = Math.abs(twiceArea) * Math.cos(lat*Math.PI/180) * (Math.PI*6371000/180)**2 / 2;
  return {center,area};
}

// 用围栏边界与线段的交点分段，按场内长度计覆盖率。即使轨迹采样稀疏或围栏凹陷也适用。
function historyVenueOverlap(ring,segments,total) {
  const edges = ring.map((p,i) => [p,ring[(i+1) % ring.length]]);
  const inside = p => pointInPoly(ring,...p) && !edges.some(([a,b]) => {
    const t = segmentFraction(p,a,b);
    return Math.hypot(p[0]-a[0]-t*(b[0]-a[0]), p[1]-a[1]-t*(b[1]-a[1])) < 1e-12;
  });
  let distance = 0, middle = null, gap = Infinity;
  for (const {a,b,length,offset} of segments) {
    const dx = b[0]-a[0], dy = b[1]-a[1];
    const cuts = [0,1];
    for (const [c,d] of edges) {
      const ex = d[0]-c[0], ey = d[1]-c[1];
      const det = dx*ey - dy*ex;
      if (!det) continue;
      const t = ((c[0]-a[0])*ey - (c[1]-a[1])*ex) / det;
      const u = ((c[0]-a[0])*dy - (c[1]-a[1])*dx) / det;
      if (t > 0 && t < 1 && u >= 0 && u <= 1) cuts.push(t);
    }
    cuts.sort((l,r) => l-r);
    for (let i = 1; i < cuts.length; i++) {
      const span = cuts[i]-cuts[i-1];
      if (span < 1e-10) continue;
      const sample = (cuts[i]+cuts[i-1])/2;
      const point = [a[0]+dx*sample, a[1]+dy*sample];
      if (!inside(point)) continue;
      distance += span*length;
      const half = (total/2-offset)/length;
      if (half >= cuts[i-1] && half <= cuts[i]) {
        const halfway = [a[0]+dx*half,a[1]+dy*half];
        if (inside(halfway)) { middle = halfway; gap = 0; }
      }
      const delta = Math.abs(offset + length*sample - total/2);
      if (delta < gap) { middle = point; gap = delta; }
    }
  }
  return {coverage:Math.min(1,distance/total),middle,inside};
}

// 纯本地推荐。center 是用于查看场地的参考位置，nearMeters 是它到原折线的最短距离。
function rankHistoryVenues(fences,path) {
  if (!Array.isArray(fences) || !Array.isArray(path)) return [];
  const pair = p => {
    if (!Array.isArray(p) || p.length < 2 ||
        !p.slice(0,2).every(v => typeof v === 'number' || typeof v === 'string')) return null;
    const point = [coordNum(p[0]),coordNum(p[1])];
    return valid(...point) ? point : null;
  };
  const points = path.map(pair), segments = [];
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i-1], b = points[i];
    if (!a || !b) continue; // 不跨缺失位置连线
    const length = metersBetween(a,b);
    if (!length) continue;
    segments.push({a,b,length,offset:total});
    total += length;
  }
  if (!total) return [];
  const matches = [];
  fences.forEach((f,index) => {
    if (typeof f?.id !== 'number' && typeof f?.id !== 'string') return;
    const id = Number(f.id);
    if (!Number.isSafeInteger(id) || id <= 0 || !Array.isArray(f.ringGcj)) return;
    const ring = Array.from(f.ringGcj,pair);
    if (ring.length < 3 || ring.includes(null)) return;
    const shape = historyVenueShape(ring);
    if (!shape) return;
    const {coverage,middle,inside} = historyVenueOverlap(ring,segments,total);
    if (!middle) return;
    let center = middle, nearMeters = 0;
    // 大校区、外落的凹多边形重心和远离路线的中心都退回场内的原折线中段。
    if (inside(shape.center) && ring.every(p => metersBetween(shape.center,p) <= 175)) {
      let nearest = Infinity;
      for (const {a,b} of segments) {
        const t = segmentFraction(shape.center,a,b);
        nearest = Math.min(nearest,metersBetween(shape.center,[a[0]+t*(b[0]-a[0]),a[1]+t*(b[1]-a[1])]));
      }
      if (nearest <= HISTORY_PICK_METERS) { center = shape.center; nearMeters = nearest; }
    }
    const name = String(f.name || '').trim() || ('区域 ' + id);
    const containsStart = Boolean(points[0] && inside(points[0]));
    matches.push({id,index,name,center,coverage,containsStart,nearMeters,area:shape.area});
  });
  // 轨迹至少 85% 在场内时优先具体场地，避免进出场的短路段让大校区排在田径场之前。
  matches.sort((a,b) => (a.coverage >= .85 && b.coverage >= .85 ? a.area-b.area : 0) ||
    b.coverage-a.coverage || a.area-b.area || a.index-b.index);
  const ranked = new Map();
  for (const {area,...match} of matches) if (!ranked.has(match.id)) ranked.set(match.id,match);
  return [...ranked.values()];
}

;
// features/records/library
/* ---------- 复用历史路线 ----------
 * 选中的历史轨迹存在 histRoute 里：切换路线模式、重新查记录都不会清掉它，
 * 只有点「清除路线」才丢。它同时写进 localStorage，刷新页面也还在。
 * 生成预览时把历史路线作为 customPath 传给后端，单次提交沿用预览的完整轨迹。 */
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

/* 生成轨迹的 mode：历史路线勾选「操场绕圈」时按操场规划。 */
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

;
// features/records/route-venue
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

;
// features/records/route-focus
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

;
// features/geo/toolbar
/* The map shortcuts forward actions to the original controls. */
function syncVenues() {
  const original = $('fenceSel');
  const picker = $('venue');
  picker.replaceChildren(...Array.from(original.options, (o,i) =>
    new Option(i ? o.textContent.replace(/^\d+\.\s*/,'') : '选择场地',o.value)
  ));
  picker.value = original.value;
  $('placePicker').hidden = followingHistory() || picker.options.length < 2;
}
$('venue').onchange = () => {
  const control = $('fenceSel');
  control.value = $('venue').value;
  control.dispatchEvent(new Event('change',{bubbles:true}));
};
$('fenceSel').addEventListener('change', syncVenues);
$('viewMap').onclick = () => revealMap();
$('pickStart').onclick = () => $('llPick').click();
$('pickEnd').onclick = () => $('endPick').click();
$('mapDone').onclick = () => stopOtherMapModes();
function stopOtherMapModes(keep) {
  if (pickMode) setPickMode(false);
  if (endPickMode) setEndPickMode(false);
  if (drawMode && keep !== 'draw') setDrawMode(false);
  if (blockMode && keep !== 'block') setBlockMode(false);
}
function syncPickTools() {
  const editing = pickMode || endPickMode || drawMode || blockMode;
  $('pickStart').setAttribute('aria-pressed',String(pickMode && !historyCenterPicking));
  $('histCenterPick').setAttribute('aria-pressed',String(historyCenterPicking));
  $('pickEnd').setAttribute('aria-pressed',String(endPickMode));
  $('mapDone').hidden = !editing;
  $('mapDone').textContent = drawMode ? '暂停绘制' : blockMode ? '停止标注' : '取消选点';
  if (followingHistory() && historySelection) {
    if (historyCenterPicking) historyStatus('在所选场地内点击，设置查点中心。轨迹保持原样。');
    else if (pickMode || endPickMode) historyStatus('请在原路线 50 米内选择' + (pickMode ? '起点' : '终点'));
    else showHistoryLength();
  }
  if (map) {
    map.getContainer().classList.toggle('history-pick', followingHistory() && (pickMode || endPickMode));
    map.getContainer().style.cursor = editing ? 'crosshair' : '';
    if (blockMode || drawMode) map.dragging.disable();
    else map.dragging.enable();
  }
}
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && !document.querySelector('dialog[open]')) stopOtherMapModes();
});

;
// features/workspace
/* Keep map and form mounted while switching views so edits and layers survive. */
function windIcon(key) {
  return '<svg class="icon" aria-hidden="true"><use href="#i-' + key + '"/></svg>';
}
function showWorkspace(view, scroll = true) {
  const timeline = view === 'records';
  if (timeline) stopOtherMapModes();
  else if ($('recordsPane').hidden === false) {
    $('recordSearch').value = '';
    filterRecords('all');
  }
  $('atlasTools').hidden = timeline;
  $('recordsPane').hidden = !timeline;
  $('runPanel').hidden = timeline;
  if (historyMode()) syncHistoryVisibility();
  document.querySelectorAll('[data-workspace]').forEach(btn => {
    btn.setAttribute('aria-pressed', String(btn.dataset.workspace === view));
  });
  if (scroll) {
    $('controlColumn').scrollTop = 0;
    if (matchMedia('(max-width:850px)').matches) window.scrollTo({top:0,behavior:'smooth'});
  }
  if (map) requestAnimationFrame(resizeAtlas);
}
function expandAtlas(on) {
  $('atlasCard').classList.toggle('expanded',on);
  const button = $('expandMap');
  button.setAttribute('aria-pressed',String(on));
  button.title = on ? '还原地图' : '放大地图';
  button.setAttribute('aria-label',button.title);
  button.innerHTML = windIcon(on ? 'shrink' : 'expand');
  if (map) requestAnimationFrame(resizeAtlas);
}
function revealMap() {
  if (matchMedia('(max-width:850px)').matches && !$('atlasCard').classList.contains('expanded')) {
    $('atlasCard').scrollIntoView({behavior:'smooth',block:'start'});
  }
}
function openSheet(id) {
  const sheet = $(id);
  if (!sheet.open) sheet.showModal();
  if (id === 'jumpDialog') startQuickFind();
}
document.querySelectorAll('[data-workspace]').forEach(button => {
  button.onclick = () => showWorkspace(button.dataset.workspace);
});
document.querySelectorAll('[data-open]').forEach(button => {
  button.onclick = () => openSheet(button.dataset.open);
});
document.querySelectorAll('dialog').forEach(sheet => {
  sheet.querySelector('[data-close]').onclick = () => sheet.close();
  sheet.addEventListener('click', e => {
    if (e.target !== sheet) return;
    const b = sheet.getBoundingClientRect();
    if (e.clientX < b.left || e.clientX > b.right || e.clientY < b.top || e.clientY > b.bottom) sheet.close();
  });
});
$('semBtn').addEventListener('click', () => openSheet('semesterDialog'));
$('expandMap').onclick = () => expandAtlas(!$('atlasCard').classList.contains('expanded'));
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && !document.querySelector('dialog[open]') && $('atlasCard').classList.contains('expanded')) expandAtlas(false);
});
$('returnPlanner').onclick = () => {
  expandAtlas(false);
  showWorkspace('plan');
};
for (const id of ['llPick','endPick','drawStart','blockStart']) {
  $(id).addEventListener('click', () => queueMicrotask(() => {
    if (drawMode || pickMode || blockMode || endPickMode) revealMap();
  }));
}
if (typeof ResizeObserver !== 'undefined') {
  const observer = new ResizeObserver(resizeAtlas);
  observer.observe($('map'));
}
$('passwordToggle').onclick = () => {
  const reveal = $('p').type === 'password';
  $('p').type = reveal ? 'text' : 'password';
  const btn = $('passwordToggle');
  btn.innerHTML = windIcon(reveal ? 'eye-off' : 'eye');
  btn.setAttribute('aria-pressed',String(reveal));
  btn.setAttribute('aria-label', reveal ? '隐藏密码' : '显示密码');
};

/* Summary and record controls use only the currently loaded API page. */
let recordRows = [];
let recordFilter = 'all';
let selectedIndex = -1;
function recordFacts(row) {
  return {
    distance: km(row,'totalDistance','totalDis','total_distance','distance'),
    seconds:int(row.totalTime ?? row.total_time ?? row.runTime),
    valid:!!(row.complete ?? row.completed ?? row.isValid ?? row.is_valid ?? false),
    date:fmtDate(row.startTime ?? row.start_time)
  };
}
function fillRecords(rows, state) {
  recordRows = rows;
  selectedIndex = -1;
  const items = rows.map(recordFacts);
  const kmSum = items.reduce((sum,r)=>sum+r.distance,0);
  const timed = items.filter(r=>r.seconds>0 && r.distance>0);
  const avg = pace(timed.reduce((s,r)=>s+r.distance,0),timed.reduce((s,r)=>s+r.seconds,0));
  $('summaryLabel').textContent = items.length ? '近 '+items.length+' 条跑步记录' : state || '暂无跑步记录';
  $('recentKm').textContent = items.length ? kmSum.toFixed(2) : '—';
  $('recentPace').textContent = avg.replace('/km','');
  $('recentValid').textContent = items.length ? items.filter(r=>r.valid).length : '—';
  $('recordCount').textContent = rows.length || '';
  const picker = $('recordSelect');
  picker.replaceChildren();
  items.forEach((item,i) => picker.add(new Option(item.date+'  ·  '+item.distance.toFixed(2)+' km', String(i))));
  if (!items.length) {
    picker.add(new Option(state || '暂无记录',''));
    $('detail').textContent = state || '没有可显示的记录';
    if (layer) layer.clearLayers();
  }
  renderDistanceBars(items);
  if ($('jumpDialog').open) paintQuickResults();
  picker.disabled = !items.length;
  syncRecordSelection(-1);
  $('recordEmpty').hidden = true;
}
function syncRecordSelection(index) {
  selectedIndex = index;
  markDistanceBar(index);
  if (index >= 0) $('recordSelect').value = String(index);
  updateRecordArrows();
  $('list').querySelectorAll('.rec').forEach((el,i) => el.setAttribute('aria-pressed',String(i===index)));
}
function recordNeighbor(direction) {
  const all = Array.from($('list').querySelectorAll('.rec:not([hidden])'), row => Number(row.dataset.i));
  if (direction < 0) return all.reverse().find(i => i < selectedIndex);
  return all.find(i => i > selectedIndex);
}
function updateRecordArrows() {
  $('recordPrev').disabled = recordNeighbor(-1) == null;
  $('recordNext').disabled = recordNeighbor(1) == null;
}
function pickRecord(index) {
  const el = $('list').querySelector('.rec[data-i="'+index+'"]');
  if (!el || !recordRows[index]) return;
  if (el.hidden) {
    $('recordSearch').value = '';
    filterRecords('all');
  }
  if (historyOwnsMap()) showWorkspace('records',false);
  selectRec(recordRows[index],el);
  if (!$('recordsPane').hidden && !matchMedia('(max-width:850px)').matches) el.scrollIntoView({block:'nearest'});
}
function filterRecords(nextState) {
  recordFilter = nextState;
  const text = $('recordSearch').value.toLowerCase().trim();
  document.querySelectorAll('[data-state]').forEach(b => b.setAttribute('aria-pressed',String(b.dataset.state===recordFilter)));
  let count = 0;
  $('list').querySelectorAll('.rec').forEach((el,i) => {
    const valid = recordFacts(recordRows[i]).valid;
    const matches = recordFilter==='all' || valid===(recordFilter==='valid');
    el.hidden = !matches || !el.textContent.toLowerCase().includes(text);
    const option = $('recordSelect').options[i];
    if (option) option.hidden = option.disabled = el.hidden;
    if (!el.hidden) count++;
  });
  $('recordEmpty').hidden = !recordRows.length || count>0;
  $('recordSelect').disabled = !count;
  updateRecordArrows();
  $('list').scrollTop = 0;
}
$('recordSearch').oninput = () => filterRecords(recordFilter);
document.querySelectorAll('[data-state]').forEach(b=>b.onclick=()=>filterRecords(b.dataset.state));
$('recordSelect').onchange = () => pickRecord(Number($('recordSelect').value));
$('recordPrev').onclick = () => pickRecord(recordNeighbor(-1));
$('recordNext').onclick = () => pickRecord(recordNeighbor(1));

;
// features/records/overview
// Each bar represents one of the loaded records, keyed to the original list even after sorting.
function mileageSeries(items) {
  const peak = Math.max(0, ...items.map(item => item.distance));
  return items.map((item,index) => ({
    index,
    date:item.date,
    caption:item.date + ' · ' + item.distance.toFixed(2) + ' km',
    height:peak > 0 ? 100 * Math.max(0,item.distance) / peak : 0
  })).sort((a,b) => a.date.localeCompare(b.date) || b.index-a.index);
}

function renderDistanceBars(items) {
  const chart = $('distanceBars');
  chart.replaceChildren();
  for (const item of mileageSeries(items)) {
    const bar = document.createElement('button');
    bar.type = 'button';
    bar.dataset.record = String(item.index);
    bar.title = item.caption;
    bar.setAttribute('aria-label','查看 ' + item.caption);
    const indicator = document.createElement('i');
    indicator.style.height = item.height + '%';
    bar.append(indicator);
    bar.onclick = () => {
      pickRecord(item.index);
      revealMap();
    };
    chart.append(bar);
  }
}

function showBarInfo(button) {
  $('barInfo').textContent = button?.title || (recordRows.length ? '选择一条记录' : '暂无数据');
}

function markDistanceBar(index) {
  const chart = $('distanceBars');
  for (const bar of chart.children) {
    bar.setAttribute('aria-pressed', String(Number(bar.dataset.record) === index));
  }
  showBarInfo(chart.querySelector('[aria-pressed="true"]'));
}

const distanceBars = $('distanceBars');
for (const event of ['pointerover','focusin']) {
  distanceBars.addEventListener(event, e => {
    const bar = e.target.closest('button');
    if (bar) showBarInfo(bar);
  });
}
for (const event of ['pointerleave','focusout']) {
  distanceBars.addEventListener(event, () => showBarInfo(distanceBars.querySelector('[aria-pressed="true"]')));
}

;
// features/quick-find
// The command list only navigates. No submission or account mutation can run from a search.
function quickResults(query, rows) {
  const words = query.trim().toLowerCase().split(/\s+/);
  const entries = [
    {label:'路线规划', icon:'route', hint:'跑法、距离、配速', go:()=>showWorkspace('plan')},
    {label:'跑步记录', icon:'history', hint:'历史路线', go:()=>showWorkspace('records')},
    {label:'轨迹地图', icon:'map', hint:'全屏查看', go:()=>expandAtlas(true)},
    {label:'学期进度', icon:'chart', hint:'里程与目标', go:()=>$('semBtn').click()},
    {label:'设置', icon:'settings', hint:'设备与网络', go:()=>openSheet('settingsDialog')},
    {label:'账号管理', icon:'user', hint:'切换账号', go:()=>openSheet('accountsDialog')}
  ];
  rows.forEach((row,index) => {
    const item = recordFacts(row);
    const id = row.rrid ?? row.id ?? row.recordId ?? '';
    entries.push({
      label:item.date, icon:'calendar', hint:item.distance.toFixed(2)+' km', id,
      go:()=>{
        if (recordRows[index] !== row) return openSheet('jumpDialog');
        showWorkspace('records');
        pickRecord(index);
        revealMap();
      }
    });
  });
  return entries.filter(({label, hint, id}) => {
    const text = [label,hint,id].join(' ').toLowerCase();
    return words.every(word=>text.includes(word));
  });
}

function startQuickFind() {
  $('jumpInput').value = '';
  paintQuickResults();
  $('jumpInput').focus();
}

function paintQuickResults() {
  const box = $('jumpList');
  box.replaceChildren();
  const hits = quickResults($('jumpInput').value, recordRows);
  if (!hits.length) {
    const empty = document.createElement('p');
    empty.className = 'empty';
    empty.textContent = '没有匹配的功能或跑步记录';
    box.append(empty);
  }
  for (const {label,icon,hint,go} of hits) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.innerHTML = windIcon(icon) + '<span>' + esc(label) + '</span><small>' + esc(hint) + '</small>';
    btn.onclick = () => {
      $('jumpDialog').close();
      go();
    };
    box.append(btn);
  }
  box.scrollTop = 0;
}

$('jumpInput').oninput = paintQuickResults;
$('jumpDialog').addEventListener('keydown',e=>{
  if (e.isComposing) return;
  const items = [...$('jumpList').querySelectorAll('button')];
  if (!items.length) return;
  if (e.target === $('jumpInput') && e.key === 'Enter') {
    e.preventDefault();
    items[0].click();
  }
  if (!['ArrowDown','ArrowUp'].includes(e.key)) return;
  e.preventDefault();
  const at = items.indexOf(e.target);
  const next = e.key==='ArrowDown' ? (at+1)%items.length : at<1 ? items.length-1 : at-1;
  items[next].focus();
});
document.addEventListener('keydown', e => {
  if (e.isComposing || !(e.metaKey || e.ctrlKey) || e.key.toLowerCase()!=='k') return;
  if (!$('entry').hidden || document.querySelector('dialog[open]')) return;
  e.preventDefault();
  openSheet('jumpDialog');
});

;
// features/planner
// Keep the original selects authoritative. History playback can change them directly.
(() => {
  const panel = document.getElementById('runPanel');
  if (!panel) return;
  function notify(control) {
    control.dispatchEvent(new Event('input', { bubbles: true }));
    control.dispatchEvent(new Event('change', { bubbles: true }));
  }
  for (const group of panel.querySelectorAll('[data-select]')) {
    const select = document.getElementById(group.dataset.select);
    const radios = group.querySelectorAll('input[type="radio"]');
    function paint() {
      for (const radio of radios) radio.checked = radio.value === select.value;
    }
    group.addEventListener('change', event => {
      if (!event.target.checked || select.value === event.target.value) return;
      select.value = event.target.value;
      notify(select);
    });
    select.addEventListener('change', paint);
    select.addEventListener('input', paint);
    paint();
    select.hidden = true;
    group.hidden = false;
  }

  const distance = panel.querySelector('#rDist');
  const presets = panel.querySelectorAll('[data-km]');
  const steps = panel.querySelectorAll('[data-step]');
  function paintDistance() {
    const value = distance.valueAsNumber;
    distance.style.setProperty('--distance-width', Math.min(5, Math.max(3, distance.value.length)) + 'ch');
    for (const button of presets) {
      button.setAttribute('aria-pressed', String(value === Number(button.dataset.km)));
    }
    for (const button of steps) {
      button.disabled = button.dataset.step === '-1'
        ? value <= Number(distance.min) : value >= Number(distance.max);
    }
  }
  function setDistance(value) {
    distance.value = value.toFixed(1);
    notify(distance);
  }
  for (const button of presets) {
    button.addEventListener('click', () => setDistance(Number(button.dataset.km)));
  }
  for (const button of steps) {
    button.addEventListener('click', () => {
      // Use the native field to handle its limits and historical values off the 0.1 km grid.
      if (button.dataset.step === '-1') distance.stepDown();
      else distance.stepUp();
      if (Number.isFinite(distance.valueAsNumber)) setDistance(distance.valueAsNumber);
    });
  }
  distance.addEventListener('input', paintDistance);
  function clearAreaResult() {
    if (followingHistory()) {
      invalidateHistoryResults();
      queueHistoryQuery();
    }
    else if (previewLayer || trackLayer || $('llFetch').disabled || $('planBtn').disabled) {
      invalidateVenueResults();
      $('llInfo').textContent = '已更新，请重新查询点位或预览。';
    }
  }
  distance.addEventListener('input', clearAreaResult);
  $('rRunMode').addEventListener('change', clearAreaResult);
  distance.addEventListener('change', paintDistance);
  // Both record selection and loading a saved route assign .value without an input event.
  function refreshHistoryDisplay() {
    paintDistance();
    syncDurHint();
  }
  panel.querySelector('#rMode').addEventListener('change', refreshHistoryDisplay);
  panel.querySelector('#histLoad').addEventListener('click', refreshHistoryDisplay);
  paintDistance();
})();

;
// features/identity/boot
/* ---------- 启动 ---------- */
function showLogin() {
  document.querySelectorAll('dialog[open]').forEach(dialog => dialog.close());
  $('entry').hidden = false;
  $('app').style.display = 'none';
  $('picker').style.display = 'none';
  $('login').style.display = '';
}

function showConsoleUnlock(rejected) {
  showLogin();
  $('consoleMsg').textContent = rejected ? '控制台口令不正确，请重试' : '';
  rememberConsoleToken('');
  $('accountLogin').hidden = true;
  $('consoleUnlock').hidden = false;
  $('consoleToken').focus();
}

async function boot(candidate) {
  let me;
  try {
    me = await api('/api/me', candidate ? { headers: { 'X-Pace-Token': candidate } } : undefined);
  } catch (e) {
    // Only the console password failure is 401 + console_auth; a vendor session
    // expiring is 401 + auth and must show its message instead of the unlock box.
    if (e.status === 401 && e.kind === 'console_auth') {
      showConsoleUnlock(candidate || consoleToken);
      return;
    }
    if (e.status !== 200) {
      if (candidate) {
        $('consoleMsg').textContent = e.message;
      } else {
        showLogin();
        setMsg(e.message, 'err');
      }
      return;
    }
  }
  if (candidate) {
    rememberConsoleToken(candidate);
    devInit();
    egLoad();
  }
  $('consoleUnlock').hidden = true;
  $('accountLogin').hidden = false;
  if (me) {
    $('picker').style.display = 'none';
    enter(me);
    await loadAccounts();
    return;
  }
  // 未登录时优先显示已有账号的选择界面。
  showLogin();
  try {
    const r = await api('/api/accounts');
    const usable = (r.accounts || []).filter(a => a.hasPassword);
    if (usable.length) showPicker(usable, r);
  } catch (e) {
    if (e.status === 401 && e.kind === 'console_auth') showConsoleUnlock(consoleToken);
    else setMsg(e.message, 'err');
  }
}

$('consoleUnlock').onsubmit = async (e) => {
  e.preventDefault();
  const input = $('consoleToken');
  const btn = $('consoleUnlockBtn');
  if (!input.value || btn.disabled) return;
  const candidate = input.value;
  input.value = '';
  $('consoleMsg').textContent = '';
  btn.disabled = true;
  try {
    await boot(candidate);
  } finally {
    btn.disabled = false;
  }
};

function showPicker(list, r) {
  $('login').style.display = 'none';
  $('entry').hidden = false;
  const box = $('picker');
  box.style.display = 'flex';
  box.innerHTML = `
    <div class="pick-card">
      <h1>选择账号</h1>
      <p class="sub">选择已保存的账号，继续查看跑步记录。</p>
      <div class="pick-group">
      ${list.map(a => `
        <button class="pick-item" data-id="${esc(a.id)}">
          <span class="pick-avatar" aria-hidden="true">${esc(Array.from(a.label || a.username || '·')[0])}</span>
          <span class="pick-content"><b>${esc(a.label)}</b>
            <span class="sub2"><span>${esc(a.username)}</span><span>${esc(a.school || '—')}</span></span></span>
          <span class="pick-arrow">${windIcon('arrow-right')}</span>
        </button>`).join('')}
      </div>
      <button class="ghost" id="pickOther">${windIcon('plus')}用其他账号登录</button>
      <div class="msg" id="pickMsg" role="status"></div>
    </div>`;

  box.querySelectorAll('button[data-id]').forEach(b => {
    b.onclick = async () => {
      if (b.disabled) return;
      // 登录请求没结算前禁用本卡片所有账号按钮，避免双击/连点重复提交
      box.querySelectorAll('button[data-id]').forEach(x => { x.disabled = true; });
      $('pickOther').disabled = true;
      const m = $('pickMsg');
      m.textContent = '登录中…';
      m.className = 'msg';
      try {
        const res = await api('/api/accounts/' + encodeURIComponent(b.dataset.id) + '/login', { method: 'POST' });
        box.style.display = 'none';
        $('picker').innerHTML = '';
        const account = list.find(item => String(item.id) === b.dataset.id);
        enter({ name: res.name || account?.label, uid: res.uid, school: account?.school });
        await loadAccounts();
      } catch (e) {
        $('pickOther').disabled = false;
        m.textContent = e.message;
        m.className = 'msg err';
        box.querySelectorAll('button[data-id]').forEach(x => { x.disabled = false; });
      }
    };
  });
  $('pickOther').onclick = () => {
    box.style.display = 'none';
    box.innerHTML = '';
    $('login').style.display = 'flex';
    $('pickerBack').hidden = false;
    $('pickerBack').onclick = () => {
      $('p').value = '';
      setMsg('');
      showPicker(list, r);
    };
    $('u').focus();
  };
}

boot();

})();
