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
