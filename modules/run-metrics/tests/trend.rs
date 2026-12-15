//! 两次居中移动平均的回归测试。
#![allow(clippy::unwrap_used, reason = "合法样本分析失败即测试失败")]

use run_metrics::{AnalysisError, Interval, analyze, analyze_trend};

fn interval(duration_s: f64, distance_m: f64) -> Interval {
    Interval {
        duration_s,
        distance_m,
        steps: 20,
    }
}

#[test]
fn repeated_average_dampens_an_isolated_peak_without_changing_raw_values() {
    let mut input = [interval(10.0, 20.0); 7];
    input[3].distance_m = 50.0;
    let before = analyze(&input, 30.).unwrap();
    let after = analyze_trend(&input, 30.).unwrap();
    assert_eq!(before.step_length_cm, after.step_length_cm);
    assert_eq!(before.cadence_spm, after.cadence_spm);
    // A single 3 m/s excess is spread over five intervals with weights 1:2:3:2:1.
    let extra = [0., 1., 2., 3., 2., 1., 0.];
    for (i, row) in after.intervals.iter().enumerate() {
        assert_eq!(row.speed_mps, before.intervals[i].speed_mps);
        assert_eq!(row.cadence_spm, before.intervals[i].cadence_spm);
        assert_eq!(row.step_length_cm, before.intervals[i].step_length_cm);
        assert!((row.smoothed_speed_mps - 2.0 - extra[i] / 3.0).abs() < 1e-9);
    }
}

#[test]
fn both_passes_use_elapsed_time_and_stop_at_pauses() {
    let a = [
        interval(2., 4.),
        interval(1., 5.),
        interval(3., 3.),
        interval(1., 0.),
        interval(1., 10.),
        interval(1., 10.),
    ];
    let trend = analyze_trend(&a, 4.).unwrap();
    // Original sample intervals are [0,2], [2,3], [3,6]. Partial coverage matters twice.
    let (x, y, z) = (3., 9.5 / 4., 5.5 / 3.5);
    let expected = [
        (2. * x + y) / 3.,
        (1.5 * x + y + 1.5 * z) / 4.,
        (0.5 * y + 3. * z) / 3.5,
        0.,
        10.,
        10.,
    ];
    for (row, expect) in trend.intervals.iter().zip(expected) {
        assert!((row.smoothed_speed_mps - expect).abs() < 1e-9);
    }
}

#[test]
fn handles_empty_singleton_noisy_and_invalid_inputs() {
    assert_eq!(analyze_trend(&[], 10.).unwrap().intervals, []);
    let a = [interval(5., 12.5)];
    assert_eq!(analyze_trend(&a, 90.), analyze(&a, 90.));
    assert_eq!(analyze_trend(&a, -1.), Err(AnalysisError::InvalidWindow));
    let mixed = [interval(10., 12.), interval(15., 90.), interval(12., 1.)];
    assert_eq!(analyze_trend(&mixed, 5.), analyze(&mixed, 5.));
}
