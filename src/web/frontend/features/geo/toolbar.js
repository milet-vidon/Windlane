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
