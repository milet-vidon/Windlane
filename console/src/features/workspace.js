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
