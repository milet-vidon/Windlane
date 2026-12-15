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
