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
