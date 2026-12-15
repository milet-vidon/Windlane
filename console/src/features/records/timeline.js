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
