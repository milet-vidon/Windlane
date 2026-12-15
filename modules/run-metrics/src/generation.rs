use crate::{AnalysisError, Extrema};

/// 模拟步频范围（步/分钟）。
pub const CADENCE_SPM: Extrema = Extrema {
    min: 84.0,
    max: 180.0,
};
/// 模拟步长范围（厘米/步）。
pub const STEP_CM: Extrema = Extrema {
    min: 65.0,
    max: 180.0,
};
const SPEED_MPS: Extrema = Extrema { min: 0.8, max: 4.0 };
const CM_PER_MIN_PER_MPS: f64 = 100.0 * 60.0;
// 只有匀速且步频偏好恒定时才用这段轻微的渐变，单位为步/分。
const STEADY_DRIFT_SPM: f64 = 1.0;

/// 一个连续运动区间的目标。步频是基准偏好，实际值随速度变化。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct GaitTarget {
    /// 本段时长（秒）。
    pub duration_s: f64,
    /// 目标速度（米/秒）。
    pub speed_mps: f64,
    /// 偏好步频（步/分钟）。
    pub cadence_spm: f64,
}

/// 单段模拟结果。步频和步长是连续量，速度等于两者的乘积除以 6000。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct GaitSample {
    /// 模拟速度（米/秒）。
    pub speed_mps: f64,
    /// 模拟步频（步/分钟）。
    pub cadence_spm: f64,
    /// 模拟步长（厘米/步）。
    pub step_length_cm: f64,
}

/// 将目标速度限制在速度、步频和步长的共同可行范围内（米/秒）。
#[must_use]
pub fn feasible_speed(speed_mps: f64) -> f64 {
    // 三项约束取交集。84 步/分 × 65 厘米/步使最低可行速度达到 0.91 米/秒。
    let min = CADENCE_SPM.min * STEP_CM.min / CM_PER_MIN_PER_MPS;
    let max = CADENCE_SPM.max * STEP_CM.max / CM_PER_MIN_PER_MPS;
    speed_mps.clamp(SPEED_MPS.min.max(min), SPEED_MPS.max.min(max))
}

fn cadence_bounds(speed_mps: f64) -> Extrema {
    let cm_per_min = speed_mps * CM_PER_MIN_PER_MPS;
    Extrema {
        min: CADENCE_SPM.min.max(cm_per_min / STEP_CM.max),
        max: CADENCE_SPM.max.min(cm_per_min / STEP_CM.min),
    }
}

fn fit_gait(speed_mps: f64, preferred_spm: f64) -> GaitSample {
    // 平滑可能引入舍入误差。先确定最终速度，再用步长的上下限反推可选步频。
    let speed_mps = feasible_speed(speed_mps);
    let bounds = cadence_bounds(speed_mps);
    let cadence_spm = preferred_spm.clamp(bounds.min, bounds.max);
    let step_length_cm =
        (speed_mps * CM_PER_MIN_PER_MPS / cadence_spm).clamp(STEP_CM.min, STEP_CM.max);
    GaitSample {
        speed_mps,
        cadence_spm,
        step_length_cm,
    }
}

impl GaitTarget {
    fn blend(&mut self, other: Self, weight: f64) {
        self.speed_mps += weight * (other.speed_mps - self.speed_mps);
        self.cadence_spm += weight * (other.cadence_spm - self.cadence_spm);
    }
}

#[expect(clippy::manual_midpoint, reason = "计算前已校验所有正时长之和有限")]
fn midpoint_gap(a: &GaitTarget, b: &GaitTarget) -> f64 {
    (a.duration_s + b.duration_s) * 0.5
}

// 对速度和偏好步频各自最小化 Σ dt·(输出-目标)² + Σ k·(相邻输出差)²。
// k = (窗口² - 中点间隔²) / 中点间隔。相邻项在两侧相抵，时长加权和保持不变。
// 前向消元只保存回代用的混合比例，避免直接相减两个很大的对角系数。
fn smooth(rows: &mut [GaitTarget], window_s: f64, weights: &mut [f64]) {
    let mut carry = 0.0;
    for (i, weight) in weights.iter_mut().enumerate() {
        let current = rows[i];
        let next = &mut rows[i + 1];
        let gap = midpoint_gap(&current, next);
        let mass = current.duration_s + carry;
        // 直接计算 mass/k，避免把很大的窗口宽度平方。
        let ratio = gap / window_s;
        let mass_over_k = (mass / (window_s - gap)) * (ratio / (1.0 + ratio));
        *weight = 1.0 / (1.0 + mass_over_k);
        carry = mass * *weight;
        next.blend(current, carry / (next.duration_s + carry));
    }
    for (i, &weight) in weights.iter().enumerate().rev() {
        let next = rows[i + 1];
        rows[i].blend(next, weight);
    }
}

// 匀速时先确定可行步频，再在可行范围内逐渐变化，避免整条曲线都被同一边界截断。
fn steady_gait(rows: &[GaitTarget], total_s: f64) -> Vec<GaitSample> {
    let speed = rows[0].speed_mps;
    let bounds = cadence_bounds(speed);
    let base = rows[0].cadence_spm.clamp(bounds.min, bounds.max);
    let start = bounds.min.max(base - STEADY_DRIFT_SPM);
    let end = bounds.max.min(base + STEADY_DRIFT_SPM);
    let mut elapsed = 0.0;
    rows.iter()
        .map(|r| {
            let progress = (elapsed + 0.5 * r.duration_s) / total_s;
            elapsed += r.duration_s;
            fit_gait(speed, start + (end - start) * progress)
        })
        .collect()
}

fn generate_section(rows: &mut [GaitTarget], window_s: f64, output: &mut Vec<GaitSample>) {
    let first = rows[0];
    if rows.len() == 1 {
        output.push(fit_gait(first.speed_mps, first.cadence_spm));
        return;
    }
    let mut weights = vec![0.0; rows.len() - 1];
    smooth(rows, window_s, &mut weights);
    smooth(rows, window_s, &mut weights);

    let total: f64 = rows.iter().map(|r| r.duration_s).sum();
    let mean: f64 = rows
        .iter()
        .map(|r| r.speed_mps * (r.duration_s / total))
        .sum();
    for r in rows {
        let base = r.cadence_spm;
        // 速度是步频与步长的乘积。用速度比的平方根，让两者分担相对变化。
        let change = base * ((r.speed_mps / mean).sqrt() - 1.0);
        // 接近边界时逐渐减小调整量，再由 fit_gait 保证步长也在范围内。
        let room = if change >= 0.0 {
            CADENCE_SPM.max - base
        } else {
            base - CADENCE_SPM.min
        };
        let cadence = if room > 0.0 {
            base + room * (change / room).tanh()
        } else {
            base
        };
        output.push(fit_gait(r.speed_mps, cadence));
    }
}

/// 生成连续运动的模拟分段，每个目标对应一个输出。步频限定为 84～180 步/分，
/// 步长 65～180 厘米，速度 0.8～4.0 米/秒。三项同时成立时最低速度是 0.91。
/// 对限速后的速度和步频偏好做两次按时长加权的平滑，保持限速后的总距离。
/// 相邻中点间距达到窗口宽度时分开计算。步频随相对速度变化，多段目标完全相同
/// 时改为不超过 ±1 步/分的缓慢渐变。单段直接按约束求解。
/// 零速目标也按运动下限处理，暂停前后应分开调用。
///
/// ```
/// use run_metrics::{GaitTarget, generate};
/// let target = GaitTarget { duration_s: 10.0, speed_mps: 1.3, cadence_spm: 180.0 };
/// let row = generate(&[target], 30.0)?[0];
/// assert_eq!(row.cadence_spm, 120.0);
/// assert_eq!(row.step_length_cm, 65.0);
/// # Ok::<(), run_metrics::AnalysisError>(())
/// ```
///
/// # Errors
/// 时长和窗口必须是有限正数，目标速度和步频必须为有限数。时间积分溢出时返回错误。
#[expect(clippy::float_cmp, reason = "仅在限幅后每段目标完全相同时使用匀速分支")]
pub fn generate(targets: &[GaitTarget], window_s: f64) -> Result<Vec<GaitSample>, AnalysisError> {
    if !window_s.is_finite() || window_s <= 0.0 {
        return Err(AnalysisError::InvalidWindow);
    }
    let mut rows = targets.to_vec();
    let mut total_s = 0.0;
    for (index, target) in rows.iter_mut().enumerate() {
        if !target.speed_mps.is_finite() || !target.cadence_spm.is_finite() {
            return Err(AnalysisError::InvalidTarget { index });
        }
        if !target.duration_s.is_finite() || target.duration_s <= 0.0 {
            return Err(AnalysisError::InvalidDuration { index });
        }
        let end_s = total_s + target.duration_s;
        if !end_s.is_finite() || end_s <= total_s {
            return Err(AnalysisError::OutOfRange { index });
        }
        total_s = end_s;
        target.speed_mps = feasible_speed(target.speed_mps);
        target.cadence_spm = target.cadence_spm.clamp(CADENCE_SPM.min, CADENCE_SPM.max);
    }
    if rows.len() > 1
        && rows
            .iter()
            .all(|r| r.speed_mps == rows[0].speed_mps && r.cadence_spm == rows[0].cadence_spm)
    {
        return Ok(steady_gait(&rows, total_s));
    }
    let mut output = Vec::with_capacity(rows.len());
    for section in rows.chunk_by_mut(|a, b| midpoint_gap(a, b) < window_s) {
        generate_section(section, window_s, &mut output);
    }
    Ok(output)
}
