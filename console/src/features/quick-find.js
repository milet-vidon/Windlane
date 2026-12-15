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
