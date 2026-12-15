#![allow(
    clippy::cast_possible_truncation,
    reason = "浮点取整与窄化发生在坐标、像素和桶下标上，输入已由 1e4 级尺寸与 ±180° 坐标界定"
)]
#![allow(
    clippy::cast_possible_wrap,
    reason = "i64/usize 互转只发生在时间戳与下标，值域小于 2^31"
)]
#![allow(
    clippy::cast_precision_loss,
    reason = "整数转浮点是距离、像素与计数口径，值域远小于 2^53"
)]
#![allow(
    clippy::cast_sign_loss,
    reason = "先转无符号的都是长度、计数与时间差，负数在此前已过滤"
)]
#![allow(
    clippy::doc_markdown,
    reason = "文档里这些是专有名词和路径，加反引号会把正文切碎"
)]

//! 将带时间戳的轨迹转换为 run-metrics 的分段目标，再从同一批模拟结果计算步数和距离桶。

use run_metrics::{CADENCE_SPM, GaitSample, GaitTarget, STEP_CM, feasible_speed, generate};

use super::biomech::preferred_cadence;
use super::buckets::{SpeedBucket, StepBucket};
use super::geo::distance;
use super::kinematics::{KinParams, pace_profile};
use crate::error::{Error, ErrorKind};

/// 合成参数。
#[derive(Debug, Clone)]
pub struct SimParams {
    /// 目标里程（米）。
    pub total_distance_m: f64,
    /// 目标时长（秒）。
    pub total_sec: i64,
    /// 起跑时间戳（毫秒）。
    pub start_ms: i64,
    /// 目标步数换算为步频偏好，最终步数受运动约束影响。
    pub target_steps: Option<i32>,
    /// 速度剖面下限（m/s）。
    pub v_floor: f64,
    /// 速度剖面上限（m/s）。
    pub v_ceil: f64,
    /// 保留供路线采样使用，步态生成仅读取最终轨迹。
    pub kin: KinParams,
    /// 兼容旧接口，固定轨迹的步态生成无需随机种子。
    pub seed: u64,
}

impl Default for SimParams {
    fn default() -> Self {
        Self {
            total_distance_m: 2000.0,
            total_sec: 720,
            start_ms: 0,
            target_steps: None,
            v_floor: 0.8,
            v_ceil: 4.0,
            kin: KinParams::default(),
            seed: 0,
        }
    }
}

/// 自起点起算的连续累计值。暂停期间仅时间增加。
#[derive(Debug, Clone, Copy, Default)]
pub struct MotionTotal {
    /// 已经过的秒数，保留采样时间戳的毫秒精度。
    pub elapsed_s: f64,
    /// 对模拟速度积分得到的里程（米）。
    pub distance_m: f64,
    /// 对模拟步频积分得到的步数，保留小数。
    pub steps: f64,
}

impl MotionTotal {
    // 段内速度和步频均为常量，因此累计值可沿任一坐标轴线性插值。
    fn interpolate(self, next: Self, fraction: f64) -> Self {
        if fraction >= 1.0 {
            return next;
        }
        let lerp = |a: f64, b: f64| a + (b - a) * fraction;
        Self {
            elapsed_s: lerp(self.elapsed_s, next.elapsed_s),
            distance_m: lerp(self.distance_m, next.distance_m),
            steps: lerp(self.steps, next.steps),
        }
    }
}

/// 合成结果。
#[derive(Debug, Clone)]
pub struct SimResult {
    /// 每个轨迹点对应的累计模拟数据，包含起点。仅有汇总数据时为空。
    pub motion: Vec<MotionTotal>,
    /// 分段模拟速度（m/s）。
    pub speeds: Vec<f64>,
    /// 分段模拟步频（步/分）。
    pub cadences: Vec<f64>,
    /// 分段模拟步长（米）。
    pub strides: Vec<f64>,
    /// 由模型算出的总步数。
    pub total_steps: i32,
    /// 全程平均步频（步/分），按连续步数与包含暂停的时长计算。
    pub avg_cadence: f64,
    /// 速度桶（10 秒一桶）。
    pub speed_buckets: Vec<SpeedBucket>,
    /// 步频桶。
    pub step_buckets: Vec<StepBucket>,
    /// 原始轨迹的实测里程（米），不受模拟速度限幅影响。
    pub actual_length_m: f64,
}

impl SimResult {
    /// 按距起点的秒数查询累计值。超出轨迹时取端点，无时间轴或输入非有限时返回 `None`。
    #[must_use]
    pub fn motion_at_time(&self, elapsed_s: f64) -> Option<MotionTotal> {
        self.motion_at(elapsed_s, |m| m.elapsed_s)
    }

    /// 按模拟里程（米）查询累计值。途中暂停时取首次到达的时刻，终点包含末尾暂停。
    /// 超出轨迹时取端点，无时间轴或输入非有限时返回 `None`。
    #[must_use]
    pub fn motion_at_distance(&self, distance_m: f64) -> Option<MotionTotal> {
        self.motion_at(distance_m, |m| m.distance_m)
    }

    fn motion_at(&self, value: f64, axis: impl Fn(MotionTotal) -> f64) -> Option<MotionTotal> {
        if !value.is_finite() {
            return None;
        }
        let first = *self.motion.first()?;
        let last = *self.motion.last()?;
        if value <= axis(first) {
            return Some(first);
        }
        if value >= axis(last) {
            return Some(last);
        }
        // 右端取第一个达到目标的点。若有连续暂停，左端一定严格小于目标。
        let right = self.motion.partition_point(|&m| axis(m) < value);
        let a = self.motion[right - 1];
        let b = self.motion[right];
        Some(a.interpolate(b, (value - axis(a)) / (axis(b) - axis(a))))
    }

    /// 尾桶可能超过十秒，统一按步/分计算一阶自相关。常数序列的自相关无定义。
    pub(crate) fn step_autocorrelation(&self) -> Option<f64> {
        if self.step_buckets.len() < 4 {
            return None;
        }
        let mut rates = Vec::with_capacity(self.step_buckets.len());
        for bucket in &self.step_buckets {
            let ms = bucket.end_time.checked_sub(bucket.begin_time)?;
            if ms <= 0 {
                return None;
            }
            rates.push(f64::from(bucket.steps_num) * 60_000.0 / ms as f64);
        }
        rates
            .iter()
            .any(|r| (r - rates[0]).abs() > 1e-9)
            .then(|| super::kinematics::lag1_autocorr(&rates))
    }
}

/// 按相邻点的距离和时间生成模拟步态。无位移的区间是暂停，前后分开平滑。
///
/// # Errors
/// 轨迹为空、时间轴与参数不一致、坐标非有限或没有运动区间时返回错误。
pub fn simulate(points: &[(f64, f64, i64)], p: &SimParams) -> Result<SimResult, Error> {
    if points.len() < 2 {
        return Err(ErrorKind::fence("轨迹点不足，无法合成".into()));
    }
    let end_ms = points[points.len() - 1].2;
    let expected_end = p
        .total_sec
        .checked_mul(1000)
        .and_then(|dt| p.start_ms.checked_add(dt));
    if p.total_sec <= 0 || points[0].2 != p.start_ms || expected_end != Some(end_ms) {
        return Err(ErrorKind::fence(
            "轨迹起止时间与指定的起点或时长不一致".into(),
        ));
    }
    let (samples, total_len) = track_samples(points, p.target_steps, p.v_floor, p.v_ceil)?;
    if total_len == 0.0 {
        return Err(ErrorKind::fence("轨迹长度为 0".into()));
    }
    let mut motion = Vec::with_capacity(points.len());
    let mut total = MotionTotal::default();
    motion.push(total);
    for (w, sample) in points.windows(2).zip(&samples) {
        let dt = (w[1].2 - w[0].2) as f64 / 1000.0;
        total.elapsed_s = (w[1].2 - p.start_ms) as f64 / 1000.0;
        total.distance_m += sample.speed_mps * dt;
        total.steps += sample.cadence_spm * dt / 60.0;
        motion.push(total);
    }
    let (speed_buckets, step_buckets) = bucket_samples(&motion, p, end_ms);
    Ok(SimResult {
        motion,
        speeds: samples.iter().map(|s| s.speed_mps).collect(),
        cadences: samples.iter().map(|s| s.cadence_spm).collect(),
        strides: samples.iter().map(|s| s.step_length_cm / 100.0).collect(),
        total_steps: total.steps.round() as i32,
        avg_cadence: total.steps * 60.0 / total.elapsed_s,
        speed_buckets,
        step_buckets,
        actual_length_m: total_len,
    })
}

/// 同一套分段计算供整场模拟和只有原始轨迹的点位导出调用。后者时长可以包含毫秒尾数。
pub(crate) fn track_samples(
    points: &[(f64, f64, i64)],
    target_steps: Option<i32>,
    v_floor: f64,
    v_ceil: f64,
) -> Result<(Vec<GaitSample>, f64), Error> {
    let mut targets = Vec::with_capacity(points.len().saturating_sub(1));
    let mut total_len = 0.0;
    let mut moving_s = 0.0;
    for (i, w) in points.windows(2).enumerate() {
        let (lat, lon, start) = w[0];
        let (next_lat, next_lon, end) = w[1];
        if end <= start {
            return Err(ErrorKind::fence(format!("第 {} 段时间戳未递增", i + 1)));
        }
        let duration_s = end.abs_diff(start) as f64 / 1000.0;
        let d = distance((lat, lon), (next_lat, next_lon));
        if !d.is_finite() {
            return Err(ErrorKind::fence(format!("第 {} 段距离无效", i + 1)));
        }
        total_len += d;
        if d > 0.0 {
            moving_s += duration_s;
        }
        targets.push(GaitTarget {
            duration_s,
            speed_mps: d / duration_s,
            cadence_spm: 0.0,
        });
    }
    // 手填步数只确定偏好。生成后再缩放会破坏速度、步频和步长的联合限制。
    let cadence = target_steps
        .filter(|&steps| steps > 0 && moving_s > 0.0)
        .map_or_else(
            || {
                preferred_cadence(if moving_s > 0.0 {
                    total_len / moving_s
                } else {
                    0.0
                })
            },
            |steps| f64::from(steps) * 60.0 / moving_s,
        );
    let samples = generate_samples(&mut targets, cadence, v_floor, v_ceil)?;
    Ok((samples, total_len))
}

/// 按同一基准步频生成多段步态。零速段作为暂停保留，分别平滑暂停前后的运动。
fn generate_samples(
    targets: &mut [GaitTarget],
    cadence: f64,
    v_floor: f64,
    v_ceil: f64,
) -> Result<Vec<GaitSample>, Error> {
    if !v_floor.is_finite() || !v_ceil.is_finite() || v_floor > v_ceil {
        return Err(ErrorKind::fence("速度范围无效".into()));
    }
    if !cadence.is_finite()
        || targets
            .iter()
            .any(|t| !t.duration_s.is_finite() || t.duration_s <= 0.0 || !t.speed_mps.is_finite())
    {
        return Err(ErrorKind::fence("步频、分段速度或时长无效".into()));
    }
    let mut samples = Vec::with_capacity(targets.len());
    for section in targets.chunk_by_mut(|a, b| (a.speed_mps == 0.0) == (b.speed_mps == 0.0)) {
        if section[0].speed_mps == 0.0 {
            samples.resize(
                samples.len() + section.len(),
                GaitSample {
                    speed_mps: 0.0,
                    cadence_spm: 0.0,
                    step_length_cm: 0.0,
                },
            );
            continue;
        }
        // 直线等速采样的经纬度浮点误差可能干扰生成器对匀速分段的精确判断。
        let first = section[0].speed_mps;
        let steady = section.iter().all(|r| (r.speed_mps - first).abs() < 1e-8);
        for target in &mut *section {
            let speed = if steady { first } else { target.speed_mps };
            target.speed_mps = speed.clamp(v_floor, v_ceil);
            target.cadence_spm = cadence;
        }
        samples.extend(
            generate(section, super::GAIT_WINDOW_S)
                .map_err(|e| ErrorKind::fence(format!("步态生成失败：{e}")))?,
        );
    }
    Ok(samples)
}

/// 顺序遍历时间轴，在桶边界插值累计值，保持线性复杂度。
/// 保留原有桶数，不足十秒的尾段并入最后一桶。对累计量取整再求差，避免舍入漂移。
fn bucket_samples(
    motion: &[MotionTotal],
    p: &SimParams,
    end_ms: i64,
) -> (Vec<SpeedBucket>, Vec<StepBucket>) {
    let count = (p.total_sec / 10).max(1) as usize;
    let mut speed = Vec::with_capacity(count);
    let mut steps = Vec::with_capacity(count);
    let mut index = 1;
    let mut begin_time = p.start_ms;
    let mut previous_cm = 0.0;
    let mut previous_steps = 0;
    for i in 0..count {
        let end_time = if i + 1 == count {
            end_ms
        } else {
            begin_time + 10_000
        };
        let t = (end_time - p.start_ms) as f64 / 1000.0;
        while motion[index].elapsed_s < t {
            index += 1;
        }
        let a = motion[index - 1];
        let b = motion[index];
        let total = a.interpolate(b, (t - a.elapsed_s) / (b.elapsed_s - a.elapsed_s));
        let cm = (total.distance_m * 100.0).round();
        let rounded_steps = total.steps.round() as i32;
        speed.push(SpeedBucket {
            distance: (cm - previous_cm) / 100.0,
            begin_time,
            end_time,
            flag: p.start_ms,
            id: 0,
            state: 0,
            queue_num: 0,
        });
        steps.push(StepBucket {
            steps_num: rounded_steps - previous_steps,
            begin_time,
            end_time,
            flag: p.start_ms,
            id: 0,
            max_diff: 0,
            min_diff: 1000,
            avg_diff: 0,
            state: 0,
            queue_num: 0,
        });
        previous_cm = cm;
        previous_steps = rounded_steps;
        begin_time = end_time;
    }
    (speed, steps)
}

/// 由轨迹几何 + 目标时长反推带时间戳的轨迹。
///
/// **这一步是必须的**。早先的实现拿到的是「等距点位 + 等距时间戳」，
/// 于是逐段速度恒定（因为 d/dt 不变），但报文里的 `speedPerTenSec`
/// 却有起伏——两者放在一起就是自相矛盾的数据。
///
/// 正确关系：`dt_i = d_i / v_i`。速度快的段用时短，累计出来的时间戳
/// 才会与速度序列一致。
#[must_use]
pub fn retime(
    points: &[(f64, f64)],
    total_sec: i64,
    start_ms: i64,
    seed: u64,
    kin: &KinParams,
    v_floor: f64,
    v_ceil: f64,
) -> (Vec<i64>, Vec<f64>, i64) {
    let n = points.len();
    if n < 2
        || total_sec < (n - 1) as i64
        || total_sec
            .checked_mul(1000)
            .and_then(|dt| start_ms.checked_add(dt))
            .is_none()
    {
        return (Vec::new(), Vec::new(), 0);
    }
    // 段距离
    let mut d_seg = Vec::with_capacity(n - 1);
    for i in 1..n {
        d_seg.push(distance(points[i - 1], points[i]));
    }
    let total_len: f64 = d_seg.iter().sum();
    if total_len <= 0.0 {
        return (Vec::new(), Vec::new(), 0);
    }

    // 先用平均速度生成剖面（时间参数化用均匀 dt 近似）
    let dt_avg = total_sec as f64 / (n - 1) as f64;
    let dts0 = vec![dt_avg; n - 1];
    let v0 = total_len / total_sec.max(1) as f64;
    let speeds = pace_profile(
        points, v0, &dts0, total_len, seed, kin, v_floor, v_ceil, 1.0,
    );

    // 由速度反推每段用时，并用最大余数法分配，保证总时长精确。
    //
    // 早先的写法是先算浮点用时再四舍五入，然后试图"末点对齐"——但缩放会
    // 制造相等时间戳，递增修正把末点推过目标，自检直接判 TRACK_STOP。
    // 用权重 + 最大余数法，Σdt 从构造上就等于目标，不存在累积误差。
    let want_total = total_sec * 1000;
    if speeds.len() != n - 1 {
        return (Vec::new(), Vec::new(), 0);
    }
    let w: Vec<f64> = d_seg
        .iter()
        .zip(&speeds)
        .map(|(seg, v)| seg / v * 1000.0)
        .collect();
    let wsum: f64 = w.iter().sum();
    let dts_ms: Vec<i64> = if wsum > 0.0 {
        // 每段至少 1 秒，不是 1ms。
        //
        // 报文的 totalTime 字段单位是**秒**（`(time_ms - start_ms) / 1000`），
        // 毫秒精度在报文里必然丢失。原来每段只保证 ≥1ms，慢速段落在同一秒
        // 里 → 反解后时间戳重复 → 自检 TRACK_TIME_ORDER 致命、服务端也会
        // 看到 0 时长段。这里直接按秒对齐。
        let min_seg = 1000i64;
        let usable = (want_total - (n as i64 - 1) * min_seg).max(0) as f64;
        let raw: Vec<f64> = w.iter().map(|x| usable * x / wsum).collect();
        let mut base: Vec<i64> = raw.iter().map(|x| x.floor().max(0.0) as i64).collect();
        let mut need = usable as i64 - base.iter().sum::<i64>();
        if need > 0 {
            let mut rem: Vec<(f64, usize)> = raw
                .iter()
                .enumerate()
                .map(|(i, &x)| (x - x.floor(), i))
                .collect();
            rem.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));
            for (_, idx) in rem {
                if need <= 0 {
                    break;
                }
                base[idx] += 1;
                need -= 1;
            }
        }
        base.iter().map(|x| x + min_seg).collect()
    } else {
        // 无权重时均分，同样保证每段 ≥1 秒
        let each = (want_total / (n as i64 - 1)).max(1000);
        vec![each; n - 1]
    };

    let mut times = Vec::with_capacity(n);
    let mut t = start_ms;
    times.push(t);
    for dt in &dts_ms {
        t += *dt;
        times.push(t);
    }

    (times, speeds, total_len as i64)
}

/// 校验合成结果的自洽性。
///
/// 服务端会做同样的检查，所以本地先过一遍，不合格就不提交。
#[must_use]
pub fn validate(r: &SimResult, p: &SimParams) -> Vec<String> {
    let mut errs = Vec::new();

    // 允许 5% 偏差：轨迹几何由 planner 决定，这里只检查两者没有严重脱节
    let tol = (p.total_distance_m * 0.05).max(20.0);
    if (r.actual_length_m - p.total_distance_m).abs() > tol {
        errs.push(format!(
            "里程偏离：实测 {:.1}m vs 目标 {:.0}m",
            r.actual_length_m, p.total_distance_m
        ));
    }

    if r.speed_buckets.len() != (p.total_sec as usize / 10).max(1) {
        errs.push(format!(
            "速度桶数量不符：{} 个，应为 {}",
            r.speed_buckets.len(),
            (p.total_sec as usize / 10).max(1)
        ));
    }

    let step_sum: i32 = r.step_buckets.iter().map(|b| b.steps_num).sum();
    if step_sum != r.total_steps {
        errs.push(format!("步数分桶和 {step_sum} ≠ 总数 {}", r.total_steps));
    }

    if r.speeds.len() != r.cadences.len() || r.speeds.len() != r.strides.len() {
        errs.push("步态各项分段数不一致".to_owned());
    } else {
        for (i, ((&speed, &cadence), &stride)) in
            r.speeds.iter().zip(&r.cadences).zip(&r.strides).enumerate()
        {
            if speed == 0.0 && cadence == 0.0 && stride == 0.0 {
                continue;
            }
            if !speed.is_finite()
                || (feasible_speed(speed) - speed).abs() > 1e-8
                || !(CADENCE_SPM.min..=CADENCE_SPM.max).contains(&cadence)
                || !(STEP_CM.min / 100.0..=STEP_CM.max / 100.0).contains(&stride)
                || (cadence * stride / 60.0 - speed).abs() > 1e-8
            {
                errs.push(format!("第 {} 段速度、步频或步长不符合运动约束", i + 1));
            }
        }
    }

    errs
}

#[cfg(test)]
mod tests {
    use super::*;

    const START_MS: i64 = 1_730_000_000_123;

    fn params(total_sec: i64, total_distance_m: f64, target_steps: Option<i32>) -> SimParams {
        SimParams {
            total_distance_m,
            total_sec,
            start_ms: START_MS,
            target_steps,
            ..Default::default()
        }
    }

    // 输入是自起点起算的毫秒数与累计米数。使用非零纬度，覆盖经纬度运算的舍入误差。
    fn point(ms: i64, meters: f64) -> (f64, f64, i64) {
        (
            30.5 + meters / crate::track::geo::M_PER_DEG_LAT,
            104.0,
            START_MS + ms,
        )
    }

    fn close(actual: f64, expected: f64) {
        assert!((actual - expected).abs() < 1e-7, "{actual} ≠ {expected}");
    }

    fn assert_valid(result: &SimResult, p: &SimParams) {
        let errors = validate(result, p);
        assert!(errors.is_empty(), "步态自检失败 {errors:?}");
    }

    fn assert_samples(result: &SimResult, expected: &[GaitSample]) {
        assert_eq!(result.speeds.len(), expected.len());
        assert_eq!(result.cadences.len(), expected.len());
        assert_eq!(result.strides.len(), expected.len());
        for (i, row) in expected.iter().enumerate() {
            close(result.speeds[i], row.speed_mps);
            close(result.cadences[i], row.cadence_spm);
            close(result.strides[i] * 100.0, row.step_length_cm);
        }
    }

    #[test]
    fn short_single_segment_keeps_measured_distance_when_speed_is_limited() {
        for (meters, speed, cadence, steps) in [(3.2, 0.91, 84.0, 6), (24.0, 4.0, 180.0, 12)] {
            let p = params(4, meters, Some(100));
            let r = simulate(&[point(0, 0.0), point(4_000, meters)], &p).unwrap();
            close(r.actual_length_m, meters);
            close(r.speeds[0], speed);
            close(r.cadences[0], cadence);
            close(r.strides[0], speed * 60.0 / cadence);
            close(r.motion[1].distance_m, speed * 4.0);
            close(r.motion[1].steps, cadence * 4.0 / 60.0);
            // 低速样本为 5.6 步。取整到 6 步后再反算会误报 90 步/分。
            close(r.avg_cadence, cadence);
            assert_eq!(r.total_steps, steps);
            assert_eq!(r.speed_buckets.len(), 1);
            assert_eq!(r.step_buckets.len(), 1);
            close(r.speed_buckets[0].distance, speed * 4.0);
            assert_eq!(r.step_buckets[0].end_time, START_MS + 4_000);
            assert_valid(&r, &p);
        }
    }

    #[test]
    fn steady_route_matches_generator_and_keeps_feasible_step_total() {
        let points: Vec<_> = (0..=6)
            .map(|i| point(i64::from(i) * 10_000, f64::from(i) * 25.0))
            .collect();
        let mut p = params(60, 150.0, Some(156));
        let target = GaitTarget {
            duration_s: 10.0,
            speed_mps: 2.5,
            cadence_spm: 156.0,
        };
        let expected = generate(&[target; 6], 30.0).unwrap();
        let r = simulate(&points, &p).unwrap();
        assert_samples(&r, &expected);
        assert!(r.cadences.windows(2).all(|w| w[0] < w[1]));
        assert_eq!(r.total_steps, 156);
        assert_eq!(r.step_buckets.iter().map(|b| b.steps_num).sum::<i32>(), 156);
        assert_valid(&r, &p);
        p.seed = 73;
        assert_samples(&simulate(&points, &p).unwrap(), &expected);

        p.target_steps = Some(230);
        let capped = simulate(&points, &p).unwrap();
        assert!(capped.cadences.iter().all(|c| (179.0..=180.0).contains(c)));
        assert!(capped.total_steps <= 180);
        assert_valid(&capped, &p);
    }

    #[test]
    fn default_preference_uses_speed_over_moving_time() {
        let points = [point(0, 0.0), point(10_000, 0.0), point(20_000, 28.0)];
        let target = GaitTarget {
            duration_s: 10.0,
            speed_mps: 2.8,
            cadence_spm: preferred_cadence(2.8),
        };
        let expected = generate(&[target], 30.0).unwrap()[0];
        for steps in [None, Some(0), Some(-1)] {
            let r = simulate(&points, &params(20, 28.0, steps)).unwrap();
            close(r.cadences[1], expected.cadence_spm);
            close(r.strides[1] * 100.0, expected.step_length_cm);
        }
    }

    fn track_with_pauses() -> [(f64, f64, i64); 7] {
        [
            point(0, 0.0),
            point(5_000, 0.0),
            point(10_000, 10.0),
            point(14_000, 10.0),
            point(20_000, 10.0),
            point(30_000, 45.0),
            point(35_000, 45.0),
        ]
    }

    #[test]
    fn pauses_are_zero_and_split_smoothing_and_step_preference() {
        let points = track_with_pauses();
        // 运动 15 秒共 39 步，暂停前后均按 156 步/分求解，整次均值含暂停。
        let p = params(35, 45.0, Some(39));
        let r = simulate(&points, &p).unwrap();
        assert_eq!(r.speeds.len(), points.len() - 1);
        for i in [0, 2, 3, 5] {
            close(r.speeds[i], 0.0);
            close(r.cadences[i], 0.0);
            close(r.strides[i], 0.0);
        }
        close(r.speeds[1], 2.0);
        close(r.speeds[4], 3.5);
        close(r.cadences[1], 156.0);
        close(r.cadences[4], 156.0);
        assert_eq!(
            r.step_buckets
                .iter()
                .map(|b| b.steps_num)
                .collect::<Vec<_>>(),
            [13, 0, 26]
        );
        close(r.speed_buckets[1].distance, 0.0);
        assert_eq!(r.total_steps, 39);
        close(r.avg_cadence, 39.0 * 60.0 / 35.0);
        assert_valid(&r, &p);
    }

    #[test]
    fn motion_queries_respect_pauses_and_boundaries() {
        let points = track_with_pauses();
        let mut r = simulate(&points, &params(35, 45.0, Some(39))).unwrap();
        assert_eq!(r.motion.len(), points.len());
        let at_start = r.motion_at_time(-1.0).unwrap();
        close(at_start.elapsed_s, 0.0);
        close(at_start.distance_m, 0.0);
        close(at_start.steps, 0.0);
        close(r.motion_at_distance(0.0).unwrap().elapsed_s, 0.0);
        let during_pause = r.motion_at_time(16.5).unwrap();
        close(during_pause.elapsed_s, 16.5);
        close(during_pause.distance_m, 10.0);
        close(during_pause.steps, 13.0);
        let arrival = r.motion_at_distance(during_pause.distance_m).unwrap();
        close(arrival.elapsed_s, 10.0);
        let after_pause = r.motion_at_distance(27.5).unwrap();
        close(after_pause.elapsed_s, 25.0);
        close(after_pause.steps, 26.0);
        close(
            r.motion_at_distance(r.motion[5].distance_m)
                .unwrap()
                .elapsed_s,
            35.0,
        );
        close(r.motion_at_distance(50.0).unwrap().elapsed_s, 35.0);
        close(r.motion_at_time(36.0).unwrap().steps, 39.0);
        assert!(r.motion_at_time(f64::NAN).is_none());
        assert!(r.motion_at_distance(f64::INFINITY).is_none());
        r.motion.clear();
        assert!(r.motion_at_time(0.0).is_none());
        assert!(r.motion_at_distance(0.0).is_none());
    }

    #[test]
    fn longer_final_bucket_does_not_distort_cadence_correlation() {
        let p = params(85, 212.5, Some(204));
        let mut r = simulate(&[point(0, 0.0), point(85_000, 212.5)], &p).unwrap();
        assert_eq!(r.step_buckets.len(), 8);
        assert_eq!(r.step_buckets[0].steps_num, 24);
        assert_eq!(r.step_buckets[7].steps_num, 36);
        assert_eq!(r.step_autocorrelation(), None);
        r.step_buckets[0].steps_num = 23;
        r.step_buckets[7].steps_num = 33;
        close(
            r.step_autocorrelation().unwrap(),
            super::super::kinematics::lag1_autocorr(&[
                138., 144., 144., 144., 144., 144., 144., 132.,
            ]),
        );
    }

    #[test]
    fn irregular_segments_match_generator_and_integrate_across_bucket_boundaries() {
        let points = [
            point(0, 0.0),
            point(6_250, 7.5),
            point(21_250, 63.0),
            point(37_000, 99.54),
        ];
        let p = params(37, 99.54, Some(93));
        let targets =
            [(6.25, 1.2), (15.0, 3.7), (15.75, 2.32)].map(|(duration_s, speed_mps)| GaitTarget {
                duration_s,
                speed_mps,
                cadence_spm: 93.0 * 60.0 / 37.0,
            });
        let expected = generate(&targets, 30.0).unwrap();
        let r = simulate(&points, &p).unwrap();
        assert_samples(&r, &expected);
        close(r.actual_length_m, 99.54);
        close(r.motion[1].elapsed_s, 6.25);
        close(r.motion[2].elapsed_s, 21.25);
        assert_eq!(r.speed_buckets.len(), 3);
        assert_eq!(r.step_buckets.len(), 3);
        // 在 10、20、37 秒分别求各段已覆盖的时长。检验累计积分取整，尾部 7 秒归入末桶。
        let prefixes = [
            (10_000, [6.25, 3.75, 0.0]),
            (20_000, [6.25, 13.75, 0.0]),
            (37_000, [6.25, 15.0, 15.75]),
        ];
        let mut begin = START_MS;
        let mut meters = 0.0;
        let mut count = 0;
        for (i, (end, seconds)) in prefixes.into_iter().enumerate() {
            let speed = &r.speed_buckets[i];
            let steps = &r.step_buckets[i];
            assert_eq!((speed.begin_time, speed.end_time), (begin, START_MS + end));
            assert_eq!((steps.begin_time, steps.end_time), (begin, START_MS + end));
            meters += speed.distance;
            count += steps.steps_num;
            let distance: f64 = expected
                .iter()
                .zip(seconds)
                .map(|(row, dt)| row.speed_mps * dt)
                .sum();
            let exact_steps: f64 = expected
                .iter()
                .zip(seconds)
                .map(|(row, dt)| row.cadence_spm * dt / 60.0)
                .sum();
            let t = end as f64 / 1000.0;
            let by_time = r.motion_at_time(t).unwrap();
            let by_distance = r.motion_at_distance(by_time.distance_m).unwrap();
            close(by_time.distance_m, distance);
            close(by_time.steps, exact_steps);
            close(by_distance.elapsed_s, t);
            close(by_distance.steps, exact_steps);
            close(meters, (distance * 100.0).round() / 100.0);
            assert_eq!(count, exact_steps.round() as i32);
            begin = START_MS + end;
        }
        assert_eq!(count, r.total_steps);
        assert_valid(&r, &p);
    }

    #[test]
    fn rejects_invalid_tracks_times_and_limits() {
        let mut p = params(10, 25.0, None);
        let start = point(0, 0.0);
        let end = point(10_000, 25.0);
        assert!(simulate(&[], &p).is_err());
        assert!(simulate(&[start], &p).is_err());
        assert!(simulate(&[start, point(10_000, 0.0)], &p).is_err());
        assert!(simulate(&[point(1, 0.0), end], &p).is_err());
        assert!(simulate(&[start, point(9_999, 25.0)], &p).is_err());
        for ms in [0, 10_000, 10_001] {
            assert!(simulate(&[start, point(ms, 12.0), end], &p).is_err());
        }
        for invalid in [f64::NAN, f64::INFINITY] {
            assert!(simulate(&[start, point(5_000, invalid), end], &p).is_err());
            p.v_ceil = invalid;
            assert!(simulate(&[start, end], &p).is_err());
            p.v_ceil = 4.0;
        }
        p.v_ceil = p.v_floor - 0.1;
        assert!(simulate(&[start, end], &p).is_err());
        for sec in [0, -1, i64::MAX] {
            assert!(simulate(&[start, end], &params(sec, 25.0, None)).is_err());
        }
    }

    // ---- merged from former `mod time_precision_tests` ----

    /// 相邻采样点必须至少相隔 1 秒。
    ///
    /// 报文 totalTime 单位是秒，不足 1 秒的间隔反解后会把两个点压成同一
    /// 时刻——自检报 TRACK_TIME_ORDER，服务端看到 0 时长段。
    #[test]
    fn segments_are_at_least_one_second() {
        let n = 273;
        let pts: Vec<(f64, f64)> = (0..n)
            .map(|i| (31.2304 + i as f64 * 7.0 / 111_320.0, 101.4737))
            .collect();
        let (times, _, _) = retime(
            &pts,
            720,
            1_790_000_000_000,
            42,
            &KinParams::default(),
            1.39,
            8.33,
        );
        assert_eq!(times.len(), n);
        for w in times.windows(2) {
            let dt = w[1] - w[0];
            assert!(dt >= 1000, "间隔 {dt}ms < 1 秒，报文里会重复");
        }
        // 末点不能被推过总时长
        let span = (times[n - 1] - times[0]) / 1000;
        assert!((span - 720).abs() <= 2, "总时长 {span}s 偏离目标 720s");
    }

    /// 慢速段也要满足 1 秒下限（这条最容易破）。
    #[test]
    fn slow_segments_still_have_one_second() {
        let n = 400;
        let pts: Vec<(f64, f64)> = (0..n)
            .map(|i| (31.2304 + f64::from(i) * 5.0 / 111_320.0, 101.4737))
            .collect();
        // 2 公里跑 40 分钟 = 0.83 m/s，接近下限
        let (times, _, _) = retime(
            &pts,
            2400,
            1_790_000_000_000,
            7,
            &KinParams::default(),
            0.5,
            2.0,
        );
        for w in times.windows(2) {
            assert!(w[1] - w[0] >= 1000, "慢速段间隔不足 1 秒");
        }
    }
}
