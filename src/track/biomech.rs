#![allow(
    clippy::cast_precision_loss,
    reason = "整数转浮点是距离、像素与计数口径，值域远小于 2^53"
)]
#![allow(
    clippy::cloned_instead_of_copied,
    reason = "元素类型不是 Copy（含 String / Map），copied 编译不过"
)]

//! 单段步态与单位换算。多段生成由 `run_metrics::generate` 同时处理速度与步频。
//!
//! 模型中的速度满足 `v = (cadence / 60) · stride`。
//! Windlane 用米表示一步长度，`run_metrics` 用厘米。

use run_metrics::{GaitTarget, generate};

/// 标准正态抽样（Box-Muller）。
///
/// 不引 `rand_distr`：它要额外拉依赖，而这里只需要一个标准正态。
fn normal_sample(rng: &mut impl rand::RngExt) -> f64 {
    let u1 = rng.random::<f64>().max(1e-12);
    let u2 = rng.random::<f64>();
    (-2.0 * u1.ln()).sqrt() * (std::f64::consts::TAU * u2).cos()
}

/// `run_metrics::generate` 需要调用方给出偏好，逐风采用该库示例中的 156 步/分。
const DEFAULT_CADENCE_SPM: f64 = 156.0;

/// 显式配置回归系数时采用的最低速度（米/秒）。
pub const GAIT_REGRESSION_FLOOR_MPS: f64 = 2.0;

fn cadence_preference(speed_mps: f64, intercept: Option<f64>, slope: Option<f64>) -> f64 {
    // 仅对主动配置系数的用户沿用原公式，单独指定一项时补齐另一项。
    let intercept = intercept.filter(|v| v.is_finite());
    let slope = slope.filter(|v| v.is_finite());
    if intercept.is_none() && slope.is_none() {
        return DEFAULT_CADENCE_SPM;
    }
    intercept.unwrap_or(34.4) + slope.unwrap_or(44.5) * speed_mps.max(GAIT_REGRESSION_FLOOR_MPS)
}

/// 从本次配置计算步频偏好，实际步频由生成器结合速度与步长限制决定。
pub(super) fn preferred_cadence(speed_mps: f64) -> f64 {
    let cfg = crate::config::global();
    cadence_preference(speed_mps, cfg.run.cad_intercept, cfg.run.cad_slope)
}

/// 步态：步频与步幅。
#[derive(Clone, Copy, Debug)]
pub struct Gait {
    /// 每分钟落步次数。
    pub cadence: f64,
    /// 一步跨出的长度（米）。
    pub stride: f64,
}

/// 求一个运动分段的步态。单段解与时长无关，统一传入 1 秒。
pub(super) fn gait_with_preference(speed_mps: f64, cadence_spm: f64) -> Gait {
    let target = GaitTarget {
        duration_s: 1.0,
        speed_mps,
        cadence_spm,
    };
    let sample = generate(&[target], super::GAIT_WINDOW_S)
        .ok()
        .and_then(|mut rows| rows.pop());
    match sample {
        Some(row) => Gait {
            cadence: row.cadence_spm,
            stride: row.step_length_cm / 100.0,
        },
        None => Gait {
            cadence: f64::NAN,
            stride: f64::NAN,
        },
    }
}

/// 按目标速度（米/秒）和疲劳度（0～1）生成单段步态。
///
/// 疲劳度只影响基准步频偏好。步频和步长还原的是限速后的速度
/// （0.91～4.0 米/秒）。输入不可计算时两项均为 `NaN`。
#[must_use]
pub fn gait(v: f64, fatigue: f64) -> Gait {
    gait_with_preference(v, preferred_cadence(v) * (1.0 - 0.05 * fatigue))
}

/// 由速度与疲劳度取步幅（米）。
#[must_use]
pub fn stride_for(v: f64, fatigue: f64) -> f64 {
    gait(v, fatigue).stride
}

/// 以速度与步幅反解的步频为偏好，求模型允许的步频（步/分）。
#[must_use]
pub fn cadence_for(v: f64, stride: f64) -> f64 {
    gait_with_preference(v, 60.0 * v / stride.max(1e-6)).cadence
}

/// 由步频与步幅计算速度（m/s）。
#[must_use]
pub fn speed_from(cadence: f64, stride: f64) -> f64 {
    (cadence / 60.0) * stride
}

/// 疲劳度（0..0.6）：已跑 0.5km 后开始线性抬升，封顶 0.6。
#[must_use]
pub fn fatigue_from_km(km: f64) -> f64 {
    if km <= 0.5 {
        0.0
    } else {
        ((km - 0.5) * 1.5).min(0.6)
    }
}

/// 旧版 OU（Ornstein-Uhlenbeck）步频序列，保留供独立调用。
/// 轨迹生成使用 `run_metrics::generate`。
#[must_use]
pub fn ou_cadence_series(
    cad_targets: &[f64],
    dts: &[f64],
    seed: u64,
    reversion: f64,
    volatility: f64,
    floor: f64,
    ceil: f64,
) -> Vec<f64> {
    use rand::SeedableRng;
    use rand::rngs::StdRng;

    let mut rng = StdRng::seed_from_u64(seed);
    let mut series = Vec::with_capacity(cad_targets.len());
    let mut c = cad_targets.first().copied().unwrap_or(150.0);

    for (i, &target) in cad_targets.iter().enumerate() {
        let dt = dts.get(i).copied().unwrap_or(1.0);
        c += reversion * (target - c) * dt + volatility * dt.sqrt() * normal_sample(&mut rng);
        c = c.clamp(floor, ceil);
        series.push(c);
    }
    series
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_gait_matches_run_metrics_example_preference() {
        for speed_mps in [0.8, 1.3, 2.0, 2.5, 3.5, 4.5] {
            let target = GaitTarget {
                duration_s: 10.0,
                speed_mps,
                cadence_spm: 156.0,
            };
            let expected = run_metrics::generate(&[target], 30.0).unwrap()[0];
            let g = gait(speed_mps, 0.0);
            assert_eq!(g.cadence, expected.cadence_spm);
            assert_eq!(g.stride, expected.step_length_cm / 100.0);
            assert!((speed_from(g.cadence, g.stride) - expected.speed_mps).abs() < 1e-9);
        }
    }

    /// 在可行速度范围内，用步频与步长可以还原目标速度。
    #[test]
    fn identity_always_holds() {
        for v in [1.5, 2.0, 2.5, 3.0, 3.5, 4.0] {
            for fatigue in [0.0, 0.5, 1.0] {
                let g = gait(v, fatigue);
                let back = g.cadence / 60.0 * g.stride;
                assert!(
                    (back - v).abs() < 1e-9,
                    "v={v} fatigue={fatigue} 重建速度 {back} 不符"
                );
            }
        }
    }

    #[test]
    fn only_explicit_coefficients_enable_regression() {
        assert_eq!(cadence_preference(2.5, None, None), 156.0);
        assert_eq!(
            cadence_preference(2.5, Some(f64::NAN), Some(f64::INFINITY)),
            156.0
        );
        assert_eq!(cadence_preference(2.5, Some(45.0), None), 45.0 + 44.5 * 2.5);
        assert_eq!(cadence_preference(2.5, None, Some(40.0)), 34.4 + 40.0 * 2.5);
        assert_eq!(cadence_preference(1.3, Some(45.0), Some(40.0)), 125.0);
    }

    #[test]
    fn gait_stays_in_envelope() {
        for v in [-1.0, 0.0, 0.91, 1.9, 2.5, 3.5, 4.0, 5.0, 6.3] {
            for fat in [0.0, 0.3, 0.6] {
                let g = gait(v, fat);
                assert!((0.65..=1.8).contains(&g.stride), "stride={}", g.stride);
                assert!((84.0..=180.0).contains(&g.cadence), "cad={}", g.cadence);
                let speed = speed_from(g.cadence, g.stride);
                assert!((speed - v.clamp(0.91, 4.0)).abs() < 1e-9);
                assert!((cadence_for(speed, g.stride) - g.cadence).abs() < 1e-9);
            }
        }
    }

    #[test]
    fn slow_run_cadence_is_limited_by_minimum_step_length() {
        let g = gait(1.3, 0.0);
        assert_eq!(g.cadence, 120.0);
        assert_eq!(g.stride, 0.65);
        assert_eq!(stride_for(0.0, 0.0), 0.65);
        assert_eq!(gait(0.0, 0.0).cadence, 84.0);
    }

    #[test]
    fn invalid_single_target_is_not_a_valid_gait() {
        for g in [gait(f64::NAN, 0.0), gait(2.0, f64::INFINITY)] {
            assert!(g.cadence.is_nan() && g.stride.is_nan());
        }
    }

    #[test]
    fn ou_series_is_bounded_and_deterministic() {
        let n = 200;
        let targets: Vec<f64> = (0..n).map(|i| 170.0 + 0.1 * i as f64).collect();
        let dts = vec![5.0; n];
        let a = ou_cadence_series(&targets, &dts, 42, 0.25, 0.5, 110.0, 220.0);
        assert_eq!(a.len(), n);
        for c in &a {
            assert!((110.0..=220.0).contains(c), "cadence={c}");
        }
        let b = ou_cadence_series(&targets, &dts, 42, 0.25, 0.5, 110.0, 220.0);
        assert_eq!(a, b, "同种子必须同结果");
    }

    /// OU 序列必须有自相关：相邻点差值的方差应远小于白噪声。
    #[test]
    fn ou_is_not_white_noise() {
        let n = 300;
        let targets = vec![160.0; n];
        let dts = vec![10.0; n];
        let s = ou_cadence_series(&targets, &dts, 7, 0.12, 0.8, 100.0, 220.0);
        let diffs: Vec<f64> = s.windows(2).map(|w| (w[1] - w[0]).abs()).collect();
        let mean_diff = diffs.iter().sum::<f64>() / diffs.len() as f64;
        let spread =
            s.iter().cloned().fold(f64::MIN, f64::max) - s.iter().cloned().fold(f64::MAX, f64::min);
        assert!(
            mean_diff < spread * 0.5,
            "相邻差值 {mean_diff:.3} 相对整体波动 {spread:.3} 过大，不像均值回归"
        );
    }

    #[test]
    fn fatigue_is_monotonic_and_capped() {
        assert_eq!(fatigue_from_km(0.4), 0.0);
        assert!(fatigue_from_km(1.0) > 0.0);
        assert_eq!(fatigue_from_km(5.0), 0.6);
        // 上限 0.6 在 0.9km 处就到（(0.9-0.5)*1.5 = 0.6），
        // 所以要在到达上限之前比单调性
        assert!(fatigue_from_km(0.8) > fatigue_from_km(0.6));
        assert_eq!(fatigue_from_km(0.9), 0.6);
    }
}
