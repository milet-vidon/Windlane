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
