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
