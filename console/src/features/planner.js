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
