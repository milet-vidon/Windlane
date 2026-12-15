//! 目标限幅、平滑与匀速步态的回归测试。
#![allow(clippy::unwrap_used, reason = "合法样本生成失败即测试失败")]

use run_metrics::{GaitSample, GaitTarget, generate};

fn target(cadence_spm: f64, speed_mps: f64) -> GaitTarget {
    GaitTarget {
        duration_s: 10.0,
        cadence_spm,
        speed_mps,
    }
}

fn close(actual: f64, expected: f64) {
    assert!((actual - expected).abs() < 1e-9, "{actual} != {expected}");
}

fn check_bounds(row: &GaitSample) {
    assert!((84.0..=180.0).contains(&row.cadence_spm));
    assert!((65.0..=180.0).contains(&row.step_length_cm));
    assert!((0.8..=4.0).contains(&row.speed_mps));
    close(row.cadence_spm * row.step_length_cm / 6000.0, row.speed_mps);
}

#[test]
fn generated_rows_jointly_satisfy_all_three_bounds() {
    let requests = [
        target(200.0, -1.0),
        target(-5.0, 1.4),
        target(180.0, 1.3),
        target(150.0, 3.0),
        target(84.0, 4.0),
        target(210.0, 5.4),
    ];
    let rows = generate(&requests, 10.0).unwrap();
    assert_eq!(rows.len(), requests.len());
    let expected = [
        (84.0, 0.91),
        (84.0, 1.4),
        (120.0, 1.3),
        (150.0, 3.0),
        (24000.0 / 180.0, 4.0),
        (180.0, 4.0),
    ];
    for (row, (cadence, speed)) in rows.iter().zip(expected) {
        check_bounds(row);
        close(row.cadence_spm, cadence);
        close(row.speed_mps, speed);
    }
}

#[test]
fn variable_durations_and_extreme_targets_stay_in_range() {
    let mut targets = Vec::new();
    for speed in [f64::MIN, 0.8, 0.91, 1.95, 2.52, 4.0, f64::MAX] {
        for cadence in [f64::MIN, 84.0, 150.0, 180.0, f64::MAX] {
            for duration_s in [0.3, 2.5, 12.7] {
                targets.push(GaitTarget {
                    duration_s,
                    ..target(cadence, speed)
                });
            }
        }
    }
    for window in [0.1, 3.5, 30.0, 900.0] {
        let rows = generate(&targets, window).unwrap();
        assert_eq!(rows.len(), targets.len());
        for row in &rows {
            check_bounds(row);
        }
    }
}

#[test]
fn caps_peak_before_two_pass_smoothing_then_fits_cadence() {
    let mut requests: Vec<_> = (0..7).map(|_| target(180.0, 1.0)).collect();
    requests[3].speed_mps = 1000.0;
    let rows = generate(&requests, 30.0).unwrap();
    assert_eq!(rows.len(), requests.len());
    // 单段越界不会抬高整条曲线。旧算法的中心峰值是 2 m/s。
    requests[3].speed_mps = 4.0;
    assert_eq!(rows, generate(&requests, 30.0).unwrap());
    assert!(rows[3].speed_mps < 2.0);
    assert!(
        rows[..4]
            .windows(2)
            .all(|w| w[0].speed_mps < w[1].speed_mps)
    );
    close(rows.iter().map(|r| r.speed_mps * 10.0).sum(), 100.0);
    for (row, mirror) in rows.iter().zip(rows.iter().rev()) {
        check_bounds(row);
        close(row.speed_mps, mirror.speed_mps);
        close(row.step_length_cm, 65.0);
    }
}

#[test]
fn irregular_intervals_preserve_distance_and_match_two_segment_solution() {
    let input = [
        GaitTarget {
            duration_s: 2.0,
            ..target(140.0, 1.0)
        },
        GaitTarget {
            duration_s: 8.0,
            ..target(170.0, 3.5)
        },
    ];
    let [a, b] = generate(&input, 10.0).unwrap()[..] else {
        unreachable!()
    };
    // 中点间隔 5 秒，k = 15。每次平滑将速度差缩小为 1 / (1 + k·(1/2 + 1/8))。
    close(b.speed_mps - a.speed_mps, 2.5 * (8.0_f64 / 83.0).powi(2));
    close(a.speed_mps * 2.0 + b.speed_mps * 8.0, 30.0);
    assert!(a.cadence_spm < b.cadence_spm && b.cadence_spm - a.cadence_spm < 2.0);
    check_bounds(&a);
    check_bounds(&b);
}

#[test]
fn cadence_and_length_share_speed_changes() {
    let input: Vec<_> = (0..40)
        .map(|i| target(150.0, if i < 20 { 2.0 } else { 3.0 }))
        .collect();
    let rows = generate(&input, 30.0).unwrap();
    for pair in rows.windows(2) {
        let [a, b] = pair else { unreachable!() };
        let delta = b.speed_mps - a.speed_mps;
        assert!(delta > 0.0 && delta < 0.2);
        assert!(b.cadence_spm > a.cadence_spm);
        let delta_cm = b.step_length_cm - a.step_length_cm;
        assert!(delta_cm > 0.0 && delta_cm < delta * 6000.0 / 150.0);
    }
    close(rows.iter().map(|r| r.speed_mps * 10.0).sum(), 1000.0);
}

#[test]
fn uniform_pace_keeps_speed_and_allows_small_repeatable_cadence_changes() {
    let input = [target(156.0, 2.5); 12];
    let rows = generate(&input, 30.0).unwrap();
    assert_eq!(rows, generate(&input, 30.0).unwrap());
    for row in &rows {
        check_bounds(row);
        close(row.speed_mps, 2.5);
        assert!((155.0..=157.0).contains(&row.cadence_spm));
    }
    assert!(rows.windows(2).all(|w| w[1].cadence_spm > w[0].cadence_spm));
    let minimum = generate(&[target(156.0, 0.8); 12], 30.0).unwrap();
    for row in minimum {
        close(row.speed_mps, 0.91);
        close(row.cadence_spm, 84.0);
        close(row.step_length_cm, 65.0);
    }
}

#[test]
fn uniform_slow_pace_uses_the_feasible_cadence_even_across_long_intervals() {
    let input = [1.0, 100.0, 1.0].map(|duration_s| GaitTarget {
        duration_s,
        ..target(180.0, 1.3)
    });
    let rows = generate(&input, 30.0).unwrap();
    for row in &rows {
        check_bounds(row);
        close(row.speed_mps, 1.3);
        assert!((119.0..=120.0).contains(&row.cadence_spm));
    }
    close(rows[1].cadence_spm, 119.5);
    assert!(rows.windows(2).all(|w| w[0].cadence_spm < w[1].cadence_spm));
}

#[test]
fn smoothing_depends_on_time_ratios_even_for_large_finite_windows() {
    let with_scale = |scale: f64| {
        let input = [1.0, 3.0].map(|speed| GaitTarget {
            duration_s: 4.0 * scale,
            ..target(150.0, speed)
        });
        generate(&input, 10.0 * scale).unwrap()
    };
    for (a, b) in with_scale(1.0).iter().zip(with_scale(1e307)) {
        close(a.speed_mps, b.speed_mps);
        close(a.cadence_spm, b.cadence_spm);
    }
}

#[test]
fn rejects_invalid_inputs_without_skipping_rows() {
    assert_eq!(generate(&[], 10.0).unwrap(), []);
    for bad in [0.0, -1.0, f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        assert!(generate(&[], bad).is_err());
        let mut invalid = target(150.0, 3.0);
        invalid.duration_s = bad;
        assert!(generate(&[target(150.0, 3.0), invalid], 10.0).is_err());
        if !bad.is_finite() {
            assert!(generate(&[target(bad, 3.0)], 10.0).is_err());
            assert!(generate(&[target(150.0, bad)], 10.0).is_err());
        }
    }
}
