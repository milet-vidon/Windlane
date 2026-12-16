#![allow(
    clippy::cast_possible_truncation,
    reason = "浮点取整与窄化发生在坐标、像素和桶下标上，输入已由 1e4 级尺寸与 ±180° 坐标界定"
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
    clippy::cloned_instead_of_copied,
    reason = "元素类型不是 Copy（含 String / Map），copied 编译不过"
)]
#![allow(
    clippy::many_single_char_names,
    reason = "这里就是数学公式，单字母是行内记号"
)]

//! 将几何曲率和配速安排转换成运动目标，用 `run_metrics` 生成平滑的速度序列。

use run_metrics::{GaitTarget, feasible_speed, generate};

use super::geo::{M_PER_DEG_LAT, distance, m_per_deg_lng};

/// 运动学参数。
#[derive(Clone, Copy, Debug)]
pub struct KinParams {
    /// 弯道向心加速度上限（m/s²），压住入弯速度。
    pub a_c_max: f64,
    /// 收速时的最大制动减速度（m/s²），取人体舒适斜率。
    pub brake_max: f64,
    /// 入弯前向远处探多少米来预判限速。
    pub lookahead_m: f64,
    /// 起步热身秒数：速度从 0.85× 匀加速爬到巡航。
    pub warmup_s: f64,
    /// 旧版 OU 参数，保留用于源码兼容，新生成器不读取。
    pub theta: f64,
    /// 旧版噪声强度，保留用于源码兼容，新生成器不读取。
    pub sigma: f64,
    /// 终点冲刺：最后这一段距离（米）开始提速，0 表示不冲刺。
    ///
    /// 真实跑者最后 100~200m 会提起速来，全程配速完全均匀反而不自然。
    pub kick_m: f64,
    /// 冲刺时相对巡航速度的提升幅度（0.12 = 快 12%）。
    pub kick_gain: f64,
}

impl Default for KinParams {
    fn default() -> Self {
        Self {
            a_c_max: 4.0,
            brake_max: 1.5,
            lookahead_m: 40.0,
            warmup_s: 20.0,
            theta: 0.043,
            sigma: 0.353,
            kick_m: 150.0,
            kick_gain: 0.12,
        }
    }
}

/// 弯道限速：由向心加速度上限反解 `v = sqrt(a_c / κ)`。
#[must_use]
pub fn turn_speed_limit(a_c_max: f64, curvature: f64) -> f64 {
    if curvature <= 1e-9 {
        f64::INFINITY
    } else {
        (a_c_max / curvature).sqrt()
    }
}

/// 三点法的曲率（1/米）。
///
/// 平面近似：把经纬度按等距圆柱投影换算成米，再算转角除以平均边长。
fn curvature_at(a: (f64, f64), b: (f64, f64), c: (f64, f64), mid_lat: f64) -> f64 {
    // 必须取「沿运动方向」的两条边：a→b 和 b→c。
    // 早先取的是 b→a 和 b→c（都从 b 出发），直线上两者方向相反，
    // atan2 会给出 π 而不是 0，于是直线被算成超急弯。
    let (x1, y1) = (
        (b.1 - a.1) * m_per_deg_lng(mid_lat),
        (b.0 - a.0) * M_PER_DEG_LAT,
    );
    let (x2, y2) = (
        (c.1 - b.1) * m_per_deg_lng(mid_lat),
        (c.0 - b.0) * M_PER_DEG_LAT,
    );
    // 两条边的夹角
    let len1 = (x1 * x1 + y1 * y1).sqrt();
    let len2 = (x2 * x2 + y2 * y2).sqrt();
    if len1 < 1e-9 || len2 < 1e-9 {
        return 0.0;
    }
    let cross = (x1 * y2 - y1 * x2).abs();
    let dot = x1 * x2 + y1 * y2;
    let angle = cross.atan2(dot);
    // 曲率 ≈ 转角 / 平均边长
    angle / f64::midpoint(len1, len2)
}

/// 轨迹的逐点累计弧长与曲率。
#[must_use]
pub fn arc_and_curvature(points: &[(f64, f64)]) -> (Vec<f64>, Vec<f64>) {
    let n = points.len();
    let mut s = Vec::with_capacity(n);
    let mut k = vec![0.0; n];
    if n == 0 {
        return (s, k);
    }
    s.push(0.0);
    for i in 1..n {
        s.push(s[i - 1] + distance(points[i - 1], points[i]));
    }
    if n >= 3 {
        for i in 1..n - 1 {
            let mid_lat = points[i].0;
            k[i] = curvature_at(points[i - 1], points[i], points[i + 1], mid_lat);
        }
        // 端点沿用相邻值
        k[0] = k[1];
        k[n - 1] = k[n - 2];
    }
    (s, k)
}

/// 从弧长 `s0` 出发，在 lookahead 内取最小的「可刹停速度」。
///
/// 对每个前方曲率限速 `v_c`（距离 d），当前速度最多允许
/// `sqrt(v_c² + 2·b·d)`，取所有候选最小值。
#[must_use]
pub fn speed_limit_ahead(s_list: &[f64], k_list: &[f64], s0: f64, p: &KinParams) -> f64 {
    let mut v_max = f64::INFINITY;
    let first = s_list.partition_point(|&s| s <= s0);
    for (i, &si) in s_list.iter().enumerate().skip(first) {
        let d = si - s0;
        if d > p.lookahead_m {
            break;
        }
        let vc = turn_speed_limit(p.a_c_max, k_list[i].abs());
        if vc.is_finite() {
            let ok = (vc * vc + 2.0 * p.brake_max * d).sqrt();
            if ok < v_max {
                v_max = ok;
            }
        }
    }
    v_max
}

/// 由路线与时长生成分段速度（米/秒）。给定目标后结果确定，旧版的随机种子和
/// 随机停顿参数只为调用兼容保留。目标里程不可行时，返回限速后的运动剖面。
#[expect(clippy::too_many_arguments, reason = "保留原有速度剖面接口")]
#[must_use]
pub fn pace_profile(
    points: &[(f64, f64)],
    v0: f64,
    dts: &[f64],
    dist_goal: f64,
    _seed: u64,
    p: &KinParams,
    floor: f64,
    ceil: f64,
    _stall_gain: f64,
) -> Vec<f64> {
    route_speeds(points, v0, dts, dist_goal, p, (floor, ceil), None)
}

pub(super) struct PacePlan {
    pub startup_steps: usize,
    pub startup_ratio: f64,
    pub seed: u64,
}

/// 为巡航段安排交替的快慢目标。按实际秒数划段，两轮几何采样沿用同一组目标。
/// 目标先受弯道和速度上下界约束，随后由 run-metrics 平滑并同步计算步态。
fn cruise_factors(dts: &[f64], from_s: f64, to_s: f64, seed: u64) -> Option<Vec<f64>> {
    use rand::{RngExt, SeedableRng, rngs::StdRng};

    let span = to_s - from_s;
    if seed == 0 || span < 4.0 * super::GAIT_WINDOW_S {
        return None;
    }
    let mut factors = vec![1.0; dts.len()];
    // 每一对快慢段共享一个里程预算，避免只剩一段长加速或压低收尾速度。
    let count = (span / 185.0).round().max(1.0);
    let pair_s = span / count;
    let mut rng = StdRng::seed_from_u64(seed);
    let mut elapsed = 0.0;
    let mut end = from_s;
    let (mut split, mut fast, mut slow) = (0.0, 1.0, 1.0);
    for (factor, &dt) in factors.iter_mut().zip(dts) {
        let t = elapsed + dt * 0.5;
        elapsed += dt;
        if t < from_s || t >= to_s {
            continue;
        }
        if t >= end {
            let share = rng.random_range(0.43..0.57);
            let gain = rng.random_range(0.19..0.25);
            split = end + pair_s * share;
            end += pair_s;
            fast = 1.0 + gain * (1.0 - share);
            slow = 1.0 - gain * share;
        }
        *factor = if t < split { fast } else { slow };
    }
    Some(factors)
}

/// 将热身、弯道和冲刺换算为本次目标。起步里程比例只在生成前使用，
/// 平滑后不再压缩起步段或插入停顿，否则会覆盖生成器的速度限制。
pub(super) fn route_speeds(
    points: &[(f64, f64)],
    v0: f64,
    dts: &[f64],
    dist_goal: f64,
    p: &KinParams,
    (floor, ceil): (f64, f64),
    plan: Option<PacePlan>,
) -> Vec<f64> {
    let duration_s: f64 = dts.iter().sum();
    if dts.is_empty()
        || !duration_s.is_finite()
        || dts.iter().any(|&dt| dt <= 0.0)
        || !dist_goal.is_finite()
        || !v0.is_finite()
        || !floor.is_finite()
        || !ceil.is_finite()
        || floor > ceil
    {
        return Vec::new();
    }
    let (lo, hi) = (feasible_speed(floor), feasible_speed(ceil));
    let mean = (dist_goal / duration_s).clamp(lo, hi);
    let cadence_spm = super::biomech::preferred_cadence(mean);
    let (head, ratio, cruise_seed) =
        plan.map_or((0, 0.0, 0), |p| (p.startup_steps, p.startup_ratio, p.seed));
    let head_s = dts.iter().take(head).sum::<f64>();
    let (start_speed, cruise) = if head_s > 0.0 && head_s < duration_s && ratio > 0.0 && ratio < 1.0
    {
        let initial = (dist_goal * ratio / head_s).clamp(lo, hi);
        (
            initial,
            (dist_goal - initial * head_s) / (duration_s - head_s),
        )
    } else {
        (v0, v0)
    };
    let (arc, curvature) = arc_and_curvature(points);
    let kick_s = if p.kick_m > 0.0 && dist_goal > 2.0 * p.kick_m {
        p.kick_m / mean
    } else {
        0.0
    };
    let factors = cruise_factors(
        dts,
        head_s.max(p.warmup_s),
        duration_s - kick_s,
        cruise_seed,
    );
    let mut elapsed = 0.0;
    let mut targets = Vec::with_capacity(dts.len());
    for (i, &dt) in dts.iter().enumerate() {
        let mut speed = if i < head {
            start_speed
        } else {
            cruise * factors.as_ref().map_or(1.0, |f| f[i])
        };
        let midpoint = elapsed + dt * 0.5;
        if midpoint < p.warmup_s {
            speed *= 0.85 + 0.15 * midpoint / p.warmup_s;
        }
        if kick_s > 0.0 {
            let remaining = (duration_s - midpoint) * mean;
            speed *= 1.0 + p.kick_gain * (1.0 - remaining / p.kick_m).max(0.0);
        }
        if let Some(&s) = arc.get(i) {
            speed = speed.min(speed_limit_ahead(&arc, &curvature, s, p));
        }
        targets.push(GaitTarget {
            duration_s: dt,
            speed_mps: speed.clamp(lo, hi),
            cadence_spm,
        });
        elapsed += dt;
    }

    // 在平滑前按距边界的余量分配里程差。所有目标都留在区间内，
    // generate 的两次时长加权平滑会保持这份总里程。
    let distance: f64 = targets.iter().map(|r| r.speed_mps * r.duration_s).sum();
    let gap = mean * duration_s - distance;
    let bound = if gap > 0.0 { hi } else { lo };
    let room = bound * duration_s - distance;
    if room.abs() > 1e-9 {
        let fraction = (gap / room).clamp(0.0, 1.0);
        for r in &mut targets {
            r.speed_mps += fraction * (bound - r.speed_mps);
        }
    }
    // 变速时先用较短的窗口安排采样间距。最终步态仍按 30 秒平滑两遍，
    // 两处都用长窗口会把中段的提速和放缓几乎全部抹平。
    let window_s = if factors.is_some() {
        12.0
    } else {
        super::GAIT_WINDOW_S
    };
    generate(&targets, window_s)
        .unwrap_or_default()
        .into_iter()
        .map(|s| s.speed_mps)
        .collect()
}

/// lag-1 自相关系数。
///
/// `r1 = Σ(x[i]-μ)(x[i+1]-μ) / Σ(x[i]-μ)²`，取值 [-1, 1]。
/// 白噪声的期望值是 0（样本小时会在 ±2/√n 内波动）；OU 过程因为有均值回归
/// 和惯性，真实跑步数据的 lag-1 通常落在 0.3~0.8。
///
/// 之前这里只有「相邻差 < 波动幅度 × 系数」这种断言，白噪声也能过，
/// 等于没测。要看序列有没有时间相关性，必须用自相关本身。
#[must_use]
pub fn lag1_autocorr(xs: &[f64]) -> f64 {
    if xs.len() < 3 {
        return 0.0;
    }
    let n = xs.len() as f64;
    let mean = xs.iter().sum::<f64>() / n;
    let mut num = 0.0;
    let mut den = 0.0;
    for i in 0..xs.len() {
        let d = xs[i] - mean;
        den += d * d;
        if i + 1 < xs.len() {
            num += d * (xs[i + 1] - mean);
        }
    }
    if den <= 1e-12 {
        return 0.0;
    }
    (num / den).clamp(-1.0, 1.0)
}

/// 白噪声的 lag-1 自相关置信上界（95%），约 2/√n。
#[must_use]
pub fn noise_upper_bound(n: usize) -> f64 {
    if n < 4 {
        return 1.0;
    }
    2.0 / (n as f64).sqrt()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn impossible_average_speeds_stay_within_joint_limits() {
        let dts = [3.0, 5.0, 5.0, 4.0, 3.0];
        for (goal, limit) in [(10.0, 0.91), (120.0, 4.0)] {
            let speeds = pace_profile(
                &[],
                goal / 20.0,
                &dts,
                goal,
                42,
                &KinParams::default(),
                0.2,
                8.0,
                1.0,
            );
            assert_eq!(speeds.len(), dts.len());
            assert!(speeds.iter().all(|v| (v - limit).abs() < 1e-9));
        }
    }

    /// 一个带直角弯的折线，用于验证弯道降速。
    fn l_shaped(n: usize) -> Vec<(f64, f64)> {
        let mut pts = Vec::with_capacity(n);
        let half = n / 2;
        for i in 0..n {
            let d = i as f64 * 5.0; // 每点 5 米
            if i < half {
                pts.push((30.5, 104.0 + d / m_per_deg_lng(30.5)));
            } else {
                let turn = (half as f64) * 5.0;
                pts.push((
                    30.5 + (d - turn) / M_PER_DEG_LAT,
                    104.0 + turn / m_per_deg_lng(30.5),
                ));
            }
        }
        pts
    }

    #[test]
    fn curvature_zero_on_straight() {
        let pts: Vec<(f64, f64)> = (0..20)
            .map(|i| (30.5, 104.0 + f64::from(i) * 1e-5))
            .collect();
        let (_, k) = arc_and_curvature(&pts);
        for (i, v) in k.iter().enumerate() {
            assert!(v.abs() < 1e-4, "直线第 {i} 点曲率 {v} 应接近 0");
        }
    }

    #[test]
    fn curvature_high_at_corner() {
        let pts = l_shaped(40);
        let (_, k) = arc_and_curvature(&pts);
        let max_k = k.iter().cloned().fold(0.0f64, f64::max);
        assert!(max_k > 1e-3, "直角弯应有明显曲率，实测 max={max_k}");
    }

    #[test]
    fn speed_limits_on_corner() {
        let pts = l_shaped(40);
        let (s, k) = arc_and_curvature(&pts);
        let p = KinParams::default();
        // 弯道处的限速应低于直道
        let corner_i = k
            .iter()
            .enumerate()
            .max_by(|a, b| a.1.partial_cmp(b.1).unwrap())
            .unwrap()
            .0;
        let v_corner = turn_speed_limit(p.a_c_max, k[corner_i].abs());
        assert!(
            v_corner.is_finite() && v_corner < 20.0,
            "弯道限速 {v_corner}"
        );
        // 弯道前 40m 的点应感受到可刹停约束
        let before = s.get(corner_i.saturating_sub(6)).copied().unwrap_or(0.0);
        let lim = speed_limit_ahead(&s, &k, before, &p);
        assert!(lim.is_finite(), "弯道前应有限速约束");
    }

    #[test]
    fn profile_hits_target_distance() {
        let pts: Vec<(f64, f64)> = (0..200)
            .map(|i| (30.5, 104.0 + f64::from(i) * 5.0 / m_per_deg_lng(30.5)))
            .collect();
        let dts = vec![2.0; 199];
        let target = 1000.0;
        let w = pace_profile(
            &pts,
            2.8,
            &dts,
            target,
            42,
            &KinParams::default(),
            1.0,
            6.0,
            1.0,
        );
        let total: f64 = w.iter().zip(&dts).map(|(v, dt)| v * dt).sum();
        assert!(
            (total - target).abs() < 1.0,
            "总里程 {total} 偏离目标 {target}"
        );
    }

    #[test]
    fn profile_respects_envelope() {
        let pts: Vec<(f64, f64)> = (0..100)
            .map(|i| (30.5, 104.0 + f64::from(i) * 5.0 / m_per_deg_lng(30.5)))
            .collect();
        let dts = vec![2.0; 99];
        let w = pace_profile(
            &pts,
            2.5,
            &dts,
            500.0,
            1,
            &KinParams::default(),
            1.5,
            4.0,
            1.0,
        );
        assert_eq!(w.len(), dts.len());
        assert!(w.iter().all(|v| (1.5..=4.0).contains(v)));
    }

    #[test]
    fn startup_targets_follow_the_supplied_two_pass_generator() {
        let dts = [5.0, 10.0, 10.0, 10.0, 5.0];
        let kin = KinParams {
            warmup_s: 0.0,
            kick_m: 0.0,
            ..Default::default()
        };
        // 起步 5 秒走 5 米，其余 35 秒走 95 米。平滑后保留 100 米。
        let speeds = route_speeds(
            &[],
            2.5,
            &dts,
            100.0,
            &kin,
            (0.8, 6.0),
            Some(PacePlan {
                startup_steps: 1,
                startup_ratio: 0.05,
                seed: 42,
            }),
        );
        let targets: Vec<_> = dts
            .iter()
            .enumerate()
            .map(|(i, &duration_s)| GaitTarget {
                duration_s,
                speed_mps: if i == 0 { 1.0 } else { 95.0 / 35.0 },
                cadence_spm: 156.0,
            })
            .collect();
        let expected = generate(&targets, 30.0).unwrap();
        assert_eq!(speeds.len(), expected.len());
        assert!(speeds.windows(2).all(|pair| pair[0] < pair[1]));
        for (speed, sample) in speeds.iter().zip(expected) {
            assert!((speed - sample.speed_mps).abs() < 1e-9);
        }
        assert!((speeds.iter().zip(dts).map(|(v, dt)| v * dt).sum::<f64>() - 100.0).abs() < 1e-9);
    }

    #[test]
    fn white_noise_is_not_autocorrelated() {
        use rand::rngs::StdRng;
        use rand::{RngExt, SeedableRng};
        let mut rng = StdRng::seed_from_u64(42);
        let noise: Vec<f64> = (0..500).map(|_| rng.random_range(-1.0..1.0)).collect();
        let r1 = lag1_autocorr(&noise);
        let bound = noise_upper_bound(noise.len());
        assert!(
            r1.abs() < bound,
            "白噪声自相关 {r1:.3} 超出上界 {bound:.3}，说明函数把噪声当成了信号"
        );
    }

    /// 最后一段应该比中段快（终点冲刺）。
    #[test]
    fn finishes_with_a_kick() {
        let pts: Vec<(f64, f64)> = (0..400)
            .map(|i| (30.5, 104.0 + f64::from(i) * 5.0 / m_per_deg_lng(30.5)))
            .collect();
        let dts = vec![1.8; 399];
        let kin = KinParams::default();
        let w = pace_profile(&pts, 2.8, &dts, 2000.0, 11, &kin, 1.0, 8.0, 1.0);
        let n = w.len();
        let mid_avg: f64 = w[n / 3..n * 2 / 3].iter().sum::<f64>() / (n / 3) as f64;
        let tail_avg: f64 = w[n - 20..].iter().sum::<f64>() / 20.0;
        assert!(
            tail_avg > mid_avg * 1.03,
            "尾段 {tail_avg:.3} 应明显快于中段 {mid_avg:.3}"
        );
    }

    /// 关掉冲刺时速度应回到平稳状态。
    #[test]
    fn kick_can_be_disabled() {
        let pts: Vec<(f64, f64)> = (0..200)
            .map(|i| (30.5, 104.0 + f64::from(i) * 5.0 / m_per_deg_lng(30.5)))
            .collect();
        let dts = vec![1.8; 199];
        let p = KinParams {
            kick_m: 0.0,
            ..Default::default()
        };
        let w = pace_profile(&pts, 2.8, &dts, 1000.0, 11, &p, 1.0, 8.0, 1.0);
        let n = w.len();
        let mid: f64 = w[n / 3..n * 2 / 3].iter().sum::<f64>() / (n / 3) as f64;
        let tail: f64 = w[n - 20..].iter().sum::<f64>() / 20.0;
        assert!(
            (tail - mid).abs() / mid < 0.06,
            "关闭冲刺后尾段 {tail:.3} 应接近中段 {mid:.3}"
        );
    }

    #[test]
    fn profile_is_independent_of_random_seed() {
        let pts: Vec<(f64, f64)> = (0..80)
            .map(|i| (30.5, 104.0 + f64::from(i) * 5.0 / m_per_deg_lng(30.5)))
            .collect();
        let dts = vec![2.0; 79];
        let a = pace_profile(
            &pts,
            2.8,
            &dts,
            400.0,
            99,
            &KinParams::default(),
            1.0,
            6.0,
            1.0,
        );
        let b = pace_profile(
            &pts,
            2.8,
            &dts,
            400.0,
            23,
            &KinParams::default(),
            1.0,
            6.0,
            1.0,
        );
        assert_eq!(a, b);
    }
}
