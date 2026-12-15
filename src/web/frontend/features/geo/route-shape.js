// 所有输入和输出都是底图上的 [纬度, 经度]。保留轨迹记录的顺序，不在拐弯处抄近路。
const HISTORY_PICK_METERS = 50;
const HISTORY_CLOSE_METERS = 25;
const withinHistoryRadius = (meters, limit) => meters <= limit + 1e-6;

function routeLenM(pts) {
  let length = 0;
  for (let i = 1; i < pts.length; i++) length += metersBetween(pts[i - 1], pts[i]);
  return length;
}

function cleanHistoryRoute(route) {
  if (!Array.isArray(route?.pts)) return null;
  const pts = [];
  for (const pair of route.pts) {
    if (!Array.isArray(pair) || pair.length < 2 ||
        !pair.slice(0,2).every(x => typeof x === 'number' || typeof x === 'string')) continue;
    const lat = coordNum(pair[0]), lng = coordNum(pair[1]);
    if (!valid(lat, lng)) continue;
    const prev = pts.at(-1);
    if (!prev || prev[0] !== lat || prev[1] !== lng) pts.push([lat, lng]);
  }
  const meters = routeLenM(pts);
  if (meters < 1) return null;
  return {rrid: String(route.rrid ?? ''), label: String(route.label || '历史路线'), pts, meters};
}

// 以点击处为原点，按纬度换算经度比例。返回在线段上的比例，供裁剪复用。
function segmentFraction(p, a, b) {
  const k = Math.cos(p[0] * Math.PI / 180);
  const dx = (b[1] - a[1]) * k, dy = b[0] - a[0];
  const length2 = dx * dx + dy * dy;
  if (!length2) return 0;
  const t = ((p[1] - a[1]) * k * dx + (p[0] - a[0]) * dy) / length2;
  return Math.max(0, Math.min(1, t));
}

function projectToHistory(p, pts, after = -1) {
  let best = null;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    const t = segmentFraction(p, a, b);
    const point = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    const meters = metersBetween(p, point);
    const pos = i - 1 + t;
    // 多圈轨迹会重复经过同一位置。距离相同时，优先取选定起点后的第一次经过。
    if (!best || meters < best.meters - 0.01 ||
        (Math.abs(meters - best.meters) <= 0.01 && best.pos <= after && pos > after)) {
      best = {point, pos, meters};
    }
  }
  return best;
}

function historySection(pts, start, end) {
  if (!start && !end) return pts;
  const a = start || {point:pts[0],pos:0};
  const closed = pts.length > 2 && withinHistoryRadius(metersBetween(pts[0],pts.at(-1)),HISTORY_CLOSE_METERS);
  const b = end || (closed ? a : {point:pts.at(-1),pos:pts.length - 1});
  const wrap = b.pos <= a.pos;
  if (wrap && !closed) return null;
  const lo = Math.floor(a.pos) + 1, hi = Math.ceil(b.pos);
  const middle = wrap ? pts.slice(lo).concat(pts.slice(0,hi)) : pts.slice(lo,hi);
  const section = [a.point, ...middle, b.point].filter((q,i,list) =>
    !i || q[0] !== list[i-1][0] || q[1] !== list[i-1][1]);
  return routeLenM(section) >= 1 ? section : null;
}

// 局部平面上的多边形重心和面积。先平移到首点，避免直接对经纬度求积损失精度。
function historyVenueShape(ring) {
  const [lat,lng] = ring[0];
  let twiceArea = 0, x = 0, y = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i+1) % ring.length];
    const cross = (a[0]-lat)*(b[1]-lng) - (a[1]-lng)*(b[0]-lat);
    twiceArea += cross;
    x += (a[0]+b[0]-2*lat) * cross;
    y += (a[1]+b[1]-2*lng) * cross;
  }
  if (!twiceArea) return null;
  const center = [lat+x/(3*twiceArea), lng+y/(3*twiceArea)];
  const area = Math.abs(twiceArea) * Math.cos(lat*Math.PI/180) * (Math.PI*6371000/180)**2 / 2;
  return {center,area};
}

// 用围栏边界与线段的交点分段，按场内长度计覆盖率。即使轨迹采样稀疏或围栏凹陷也适用。
function historyVenueOverlap(ring,segments,total) {
  const edges = ring.map((p,i) => [p,ring[(i+1) % ring.length]]);
  const inside = p => pointInPoly(ring,...p) && !edges.some(([a,b]) => {
    const t = segmentFraction(p,a,b);
    return Math.hypot(p[0]-a[0]-t*(b[0]-a[0]), p[1]-a[1]-t*(b[1]-a[1])) < 1e-12;
  });
  let distance = 0, middle = null, gap = Infinity;
  for (const {a,b,length,offset} of segments) {
    const dx = b[0]-a[0], dy = b[1]-a[1];
    const cuts = [0,1];
    for (const [c,d] of edges) {
      const ex = d[0]-c[0], ey = d[1]-c[1];
      const det = dx*ey - dy*ex;
      if (!det) continue;
      const t = ((c[0]-a[0])*ey - (c[1]-a[1])*ex) / det;
      const u = ((c[0]-a[0])*dy - (c[1]-a[1])*dx) / det;
      if (t > 0 && t < 1 && u >= 0 && u <= 1) cuts.push(t);
    }
    cuts.sort((l,r) => l-r);
    for (let i = 1; i < cuts.length; i++) {
      const span = cuts[i]-cuts[i-1];
      if (span < 1e-10) continue;
      const sample = (cuts[i]+cuts[i-1])/2;
      const point = [a[0]+dx*sample, a[1]+dy*sample];
      if (!inside(point)) continue;
      distance += span*length;
      const half = (total/2-offset)/length;
      if (half >= cuts[i-1] && half <= cuts[i]) {
        const halfway = [a[0]+dx*half,a[1]+dy*half];
        if (inside(halfway)) { middle = halfway; gap = 0; }
      }
      const delta = Math.abs(offset + length*sample - total/2);
      if (delta < gap) { middle = point; gap = delta; }
    }
  }
  return {coverage:Math.min(1,distance/total),middle,inside};
}

// 纯本地推荐。center 是用于查看场地的参考位置，nearMeters 是它到原折线的最短距离。
function rankHistoryVenues(fences,path) {
  if (!Array.isArray(fences) || !Array.isArray(path)) return [];
  const pair = p => {
    if (!Array.isArray(p) || p.length < 2 ||
        !p.slice(0,2).every(v => typeof v === 'number' || typeof v === 'string')) return null;
    const point = [coordNum(p[0]),coordNum(p[1])];
    return valid(...point) ? point : null;
  };
  const points = path.map(pair), segments = [];
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i-1], b = points[i];
    if (!a || !b) continue; // 不跨缺失位置连线
    const length = metersBetween(a,b);
    if (!length) continue;
    segments.push({a,b,length,offset:total});
    total += length;
  }
  if (!total) return [];
  const matches = [];
  fences.forEach((f,index) => {
    if (typeof f?.id !== 'number' && typeof f?.id !== 'string') return;
    const id = Number(f.id);
    if (!Number.isSafeInteger(id) || id <= 0 || !Array.isArray(f.ringGcj)) return;
    const ring = Array.from(f.ringGcj,pair);
    if (ring.length < 3 || ring.includes(null)) return;
    const shape = historyVenueShape(ring);
    if (!shape) return;
    const {coverage,middle,inside} = historyVenueOverlap(ring,segments,total);
    if (!middle) return;
    let center = middle, nearMeters = 0;
    // 大校区、外落的凹多边形重心和远离路线的中心都退回场内的原折线中段。
    if (inside(shape.center) && ring.every(p => metersBetween(shape.center,p) <= 175)) {
      let nearest = Infinity;
      for (const {a,b} of segments) {
        const t = segmentFraction(shape.center,a,b);
        nearest = Math.min(nearest,metersBetween(shape.center,[a[0]+t*(b[0]-a[0]),a[1]+t*(b[1]-a[1])]));
      }
      if (nearest <= HISTORY_PICK_METERS) { center = shape.center; nearMeters = nearest; }
    }
    const name = String(f.name || '').trim() || ('区域 ' + id);
    const containsStart = Boolean(points[0] && inside(points[0]));
    matches.push({id,index,name,center,coverage,containsStart,nearMeters,area:shape.area});
  });
  // 轨迹至少 85% 在场内时优先具体场地，避免进出场的短路段让大校区排在田径场之前。
  matches.sort((a,b) => (a.coverage >= .85 && b.coverage >= .85 ? a.area-b.area : 0) ||
    b.coverage-a.coverage || a.area-b.area || a.index-b.index);
  const ranked = new Map();
  for (const {area,...match} of matches) if (!ranked.has(match.id)) ranked.set(match.id,match);
  return [...ranked.values()];
}
