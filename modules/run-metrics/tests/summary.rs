//! 分位数、有效样本与统计门槛的回归测试。
#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    reason = "测试样本应提供断言中的统计值"
)]

use run_metrics::{Extrema, Interval, analyze};

fn minute(distance_m: f64, steps: u32) -> Interval {
    Interval {
        duration_s: 60.0,
        distance_m,
        steps,
    }
}

fn assert_range(range: Option<Extrema>, min: f64, max: f64) {
    let actual = range.expect("expected a range");
    assert!(
        (actual.min - min).abs() < 1e-9,
        "expected {min}, got {actual:?}"
    );
    assert!(
        (actual.max - max).abs() < 1e-9,
        "expected {max}, got {actual:?}"
    );
}

#[test]
fn threshold_is_inclusive_and_only_filters_measured_lengths() {
    let input = [
        minute(200.0, 160), // 125 cm
        minute(30.0, 120),  // 25 cm
        minute(0.0, 180),   // cadence only
        minute(200.0, 0),   // no gait measurements
        minute(120.0, 160), // 75 cm
    ];
    let report = analyze(&input, 180.0).unwrap();
    let original = report.clone();

    let filtered = report.gait_summary(75.0).unwrap();
    assert_eq!(filtered.below_min_step, 1);
    assert_eq!(filtered.step_length_cm.count, 2);
    assert_range(filtered.step_length_cm.observed, 75.0, 125.0);
    assert_eq!(filtered.cadence_spm.count, 4);
    assert_range(filtered.cadence_spm.observed, 120.0, 180.0);
    assert!(filtered.cadence_spm.central_90.is_none());
    assert!(filtered.step_length_cm.central_90.is_none());

    let none_left = report.gait_summary(126.0).unwrap();
    assert_eq!(none_left.below_min_step, 3);
    assert_eq!(none_left.step_length_cm.count, 0);
    assert!(none_left.step_length_cm.observed.is_none());
    assert!(none_left.step_length_cm.central_90.is_none());
    assert_eq!(none_left.cadence_spm.count, 4);
    assert_range(none_left.cadence_spm.observed, 120.0, 180.0);

    let all = report.gait_summary(0.0).unwrap();
    assert_eq!(all.below_min_step, 0);
    assert_eq!(all.step_length_cm.count, 3);
    assert_eq!(all.step_length_cm.observed, original.step_length_cm);
    assert_eq!(all.cadence_spm.observed, original.cadence_spm);
    assert_eq!(report, original);
}

#[test]
fn central_ranges_require_21_valid_samples_per_metric() {
    let mut input: Vec<_> = (160..180)
        .map(|steps| minute(f64::from(steps), steps))
        .collect();
    input.push(minute(45.0, 180)); // 25 cm
    input.push(minute(150.0, 0));
    let report = analyze(&input, 30.0).unwrap();

    let filtered = report.gait_summary(100.0).unwrap();
    assert_eq!(filtered.cadence_spm.count, 21);
    assert_range(filtered.cadence_spm.central_90, 161.0, 179.0);
    assert_eq!(filtered.step_length_cm.count, 20);
    assert!(filtered.step_length_cm.central_90.is_none());
    assert_range(filtered.step_length_cm.observed, 100.0, 100.0);

    let all = report.gait_summary(0.0).unwrap();
    assert_eq!(all.step_length_cm.count, 21);
    assert_range(all.step_length_cm.observed, 25.0, 100.0);
    assert_range(all.step_length_cm.central_90, 100.0, 100.0);
}

#[test]
fn percentiles_interpolate_between_sorted_samples_after_filtering() {
    // In descending order, cadence is 171..150 and step length is 142..100 by 2 cm.
    let input: Vec<_> = (0..22)
        .rev()
        .map(|i| {
            let steps = 150 + i;
            minute(f64::from(steps * (100 + 2 * i)) / 100.0, steps)
        })
        .collect();
    let report = analyze(&input, 30.0).unwrap();
    let all = report.gait_summary(0.0).unwrap();

    // For 22 samples P5 and P95 fall at zero-based indices 1.05 and 19.95.
    assert_range(all.cadence_spm.observed, 150.0, 171.0);
    assert_range(all.cadence_spm.central_90, 151.05, 169.95);
    assert_range(all.step_length_cm.observed, 100.0, 142.0);
    assert_range(all.step_length_cm.central_90, 102.1, 139.9);

    let filtered = report.gait_summary(101.0).unwrap();
    assert_eq!(filtered.step_length_cm.count, 21);
    assert_range(filtered.step_length_cm.observed, 102.0, 142.0);
    assert_range(filtered.step_length_cm.central_90, 104.0, 140.0);
    assert_range(filtered.cadence_spm.central_90, 151.05, 169.95);
}

#[test]
fn empty_and_missing_measurements_have_no_ranges() {
    let missing = [minute(0.0, 0), minute(150.0, 0)];
    for input in [&[][..], &missing[..]] {
        let report = analyze(input, 30.0).unwrap();
        let summary = report.gait_summary(80.0).unwrap();
        assert_eq!(summary.below_min_step, 0);
        for metric in [summary.cadence_spm, summary.step_length_cm] {
            assert_eq!(metric.count, 0);
            assert!(metric.observed.is_none());
            assert!(metric.central_90.is_none());
        }
    }
}

#[test]
fn invalid_thresholds_are_rejected_even_without_samples() {
    let valid = [minute(150.0, 150)];
    for input in [&[][..], &valid[..]] {
        let report = analyze(input, 30.0).unwrap();
        for bad in [-0.01, f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            assert!(report.gait_summary(bad).is_err(), "accepted {bad}");
        }
    }
}
