// 全程均值。总步数缺失时才用平均步频和时长估算步长，单位为厘米/步。
function gaitAverage(row) {
  const seconds = num(row.totalTime ?? row.total_time ?? row.runTime);
  const steps = num(row.totalSteps ?? row.total_steps ?? row.steps);
  const reported = num(row.avgStepFreq ?? row.avg_step_freq ?? row.stepFreq);
  const cadence = reported > 0 ? reported : seconds > 0 && steps > 0 ? steps * 60 / seconds : null;
  // distanceKm 可能只保留两位小数，优先使用原始里程。
  const distance = km(row, 'totalDis', 'totalDistance', 'total_distance', 'distance') || num(row.distanceKm);
  const count = steps > 0 ? steps : cadence && seconds > 0 ? cadence * seconds / 60 : 0;
  const stride = distance > 0 && count > 0 ? distance * 100000 / count : null;
  const secondsPerKm = distance > 0 && seconds > 0 ? seconds / distance : null;
  return {cadence, stride, secondsPerKm, estimated: stride != null && steps <= 0};
}

// 只保留当前列表对象对应的数字。刷新记录或换账号后，即使 rrid 相同也不会复用。
const gaitDetails = new WeakMap();
function rememberGaitDetail(row, detail, ranges) {
  gaitDetails.set(row, {average: gaitAverage({...row, ...detail}), ranges});
}

function gaitQuantile(values, p) {
  values.sort((a,b) => a-b);
  const pos = (values.length-1)*p;
  const lo = Math.floor(pos);
  return values[lo] + (values[Math.ceil(pos)]-values[lo])*(pos-lo);
}

function estimateGaitRange(samples, metric) {
  // 每次跑步等权，避免里程长的记录或某一段的极端值决定上下限。
  const segments = samples.map(s => s.ranges?.[metric]).filter(r => r?.count >= 2);
  if (segments.length >= 3) {
    return {
      kind:'segments', count:segments.length,
      min:gaitQuantile(segments.map(s => s.min), 0.5),
      max:gaitQuantile(segments.map(s => s.max), 0.5)
    };
  }
  // 列表只有全程均值。至少 5 条时四分位数才不依赖最小、最大那两条。
  const means = samples.map(s => s.average[metric]).filter(v => v > 0 && Number.isFinite(v));
  if (means.length < 5) return null;
  return {
    kind:'averages', count:means.length,
    min:gaitQuantile(means, 0.25), max:gaitQuantile(means, 0.75)
  };
}

function gaitReference(rows, secondsPerKm, sportType, sourceId) {
  const samples = [];
  const seen = new Set();
  for (const row of rows) {
    const id = String(row.rrid ?? row.id ?? row.recordId ?? '');
    if (id && (id === String(sourceId) || seen.has(id))) continue;
    // 记录列表默认查询记分跑。只比较同跑法、每公里用时相差不超过 15% 的记录。
    if (num(row.sportType ?? row.sport_type ?? 1) !== sportType) continue;
    const sample = gaitDetails.get(row) ?? {average:gaitAverage(row)};
    const pace = sample.average.secondsPerKm;
    if (!(pace > 0 && secondsPerKm > 0) || Math.abs(pace - secondsPerKm) > secondsPerKm * 0.15) continue;
    if (!sample.average.cadence && !sample.average.stride && !sample.ranges?.cadence && !sample.ranges?.stride) continue;
    samples.push(sample);
    if (id) seen.add(id);
  }
  return {cadence:estimateGaitRange(samples,'cadence'), stride:estimateGaitRange(samples,'stride')};
}

function gaitRangeValue(range, digits = 1) {
  if (!Number.isFinite(range?.min) || !Number.isFinite(range?.max) || range.max < range.min) return '';
  const [lo, hi] = [range.min, range.max].map(v => Number(v.toFixed(digits)));
  return lo === hi ? String(lo) : `${lo}～${hi}`;
}

function gaitPreviewHtml(rows, secondsPerKm, sportType, sourceId) {
  const ref = gaitReference(rows, secondsPerKm, sportType, sourceId);
  if (!ref.cadence && !ref.stride) return '';
  const line = (range, name, interval, unit) => {
    if (!range) return '';
    const label = range.kind === 'segments' ? interval + name + '范围' : '平均' + name + '参考';
    return `<div class="kv"><span>${label} · ${range.count} 次</span><b>${gaitRangeValue(range)} ${unit}</b></div>`;
  };
  const kinds = [ref.cadence?.kind, ref.stride?.kind];
  const notes = ['仅比较跑法相同、配速相差 15% 以内的记录，不参与本次模拟。'];
  if (kinds.includes('segments')) notes.push('范围两端分别取各次分段最低值、最高值的中位数。');
  if (kinds.includes('averages')) notes.push('平均值参考取各次均值的中间 50%。');
  return '<details><summary>历史参考</summary>'
    + line(ref.cadence,'步频','10 秒','步/分') + line(ref.stride,'步长','整公里','厘米/步')
    + `<div class="note">${notes.join('')}</div></details>`;
}
