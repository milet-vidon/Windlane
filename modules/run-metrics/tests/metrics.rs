//! 测量缺失、暂停与速度积分的回归测试。
#![allow(clippy::unwrap_used, reason = "测试样本应提供断言中的测量值")]

use run_metrics::{Interval, analyze};

fn segment(duration_s: f64, distance_m: f64, steps: u32) -> Interval {
    Interval {
        duration_s,
        distance_m,
        steps,
    }
}

fn close(actual: f64, expected: f64) {
    assert!(
        (actual - expected).abs() < 1e-9,
        "expected {expected}, got {actual}"
    );
}

#[test]
fn extrema_skip_missing_metrics_independently() {
    let input = [
        segment(2.0, 5.0, 4),
        segment(1.0, 4.0, 0),
        segment(3.0, 0.0, 9),
        segment(4.0, 6.0, 8),
    ];
    let result = analyze(&input, 20.0).unwrap();
    let cadence = result.cadence_spm.unwrap();
    let length = result.step_length_cm.unwrap();
    close(cadence.min, 120.0);
    close(cadence.max, 180.0);
    close(length.min, 75.0);
    close(length.max, 125.0);

    let rows = &result.intervals;
    assert_eq!(rows.len(), 4);
    close(rows[0].cadence_spm.unwrap(), 120.0);
    close(rows[0].step_length_cm.unwrap(), 125.0);
    assert!(rows[1].cadence_spm.is_none());
    assert!(rows[1].step_length_cm.is_none());
    close(rows[2].cadence_spm.unwrap(), 180.0);
    assert!(rows[2].step_length_cm.is_none());

    // Missing steps do not interrupt smoothing. Zero distance does.
    for (row, expected) in rows.iter().zip([3.0, 3.0, 0.0, 1.5]) {
        close(row.smoothed_speed_mps, expected);
    }
}

#[test]
fn smoothing_weights_partial_overlaps_and_clips_both_edges() {
    let input = [
        segment(2.0, 4.0, 4),
        segment(1.0, 5.0, 3),
        segment(3.0, 3.0, 6),
    ];
    let result = analyze(&input, 4.0).unwrap();
    // Clipped windows in seconds are [0, 3], [0.5, 4.5], [2.5, 6].
    let expected = [(2.0, 9.0 / 3.0), (5.0, 9.5 / 4.0), (1.0, 5.5 / 3.5)];
    assert_eq!(result.intervals.len(), expected.len());
    for (row, (raw, smoothed)) in result.intervals.iter().zip(expected) {
        close(row.speed_mps, raw);
        close(row.smoothed_speed_mps, smoothed);
    }
}

#[test]
fn constant_speed_is_preserved_without_step_data() {
    let input = [
        segment(0.25, 0.75, 0),
        segment(5.0, 15.0, 0),
        segment(1.25, 3.75, 0),
    ];
    for window in [0.125, 2.0, 60.0] {
        let result = analyze(&input, window).unwrap();
        assert!(result.cadence_spm.is_none());
        assert!(result.step_length_cm.is_none());
        assert_eq!(result.intervals.len(), input.len());
        for row in result.intervals {
            close(row.smoothed_speed_mps, 3.0);
        }
    }
}

#[test]
fn empty_input_has_no_rows_or_extrema() {
    let result = analyze(&[], 1.0).unwrap();
    assert_eq!(result.intervals, []);
    assert!(result.cadence_spm.is_none());
    assert!(result.step_length_cm.is_none());
}

#[test]
fn rejects_invalid_durations_distances_and_windows() {
    let valid = [segment(1.0, 1.0, 1)];
    for bad in [0.0, -1.0, f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        assert!(analyze(&[], bad).is_err());
        assert!(analyze(&valid, bad).is_err());
        assert!(analyze(&[segment(bad, 1.0, 1)], 1.0).is_err());
        if bad != 0.0 {
            assert!(analyze(&[segment(1.0, bad, 1)], 1.0).is_err());
        }
    }
}

#[test]
fn consecutive_pauses_and_single_segment_runs_are_preserved() {
    let pause = segment(5.0, 0.0, 0);
    let input = [
        pause,
        segment(10.0, 20.0, 24),
        pause,
        pause,
        segment(10.0, 30.0, 25),
        pause,
    ];
    let report = analyze(&input, 100.0).unwrap();
    assert_eq!(report.intervals.len(), input.len());
    for (row, expected) in report.intervals.iter().zip([0.0, 2.0, 0.0, 0.0, 3.0, 0.0]) {
        close(row.speed_mps, expected);
        close(row.smoothed_speed_mps, expected);
    }
}

#[test]
fn cursor_results_match_direct_time_integration() {
    // 独立对照算法对每个窗口遍历所有区间，直接计算它们的交集。
    let input = (0..120)
        .map(|i| segment(0.3 + f64::from(i * 7 % 23) / 5.0, 1.0 + f64::from(i % 5), 0))
        .collect::<Vec<_>>();
    for width in [0.05, 0.9, 3.4, 10.0, 30.0, 1000.0] {
        let report = analyze(&input, width).unwrap();
        let mut start = 0.0;
        for (row, output) in input.iter().zip(report.intervals) {
            let center = start + row.duration_s / 2.0;
            let (lo, hi) = (center - width / 2.0, center + width / 2.0);
            let (mut time, mut meters, mut seconds) = (0.0_f64, 0.0, 0.0);
            for interval in &input {
                let end = time + interval.duration_s;
                let overlap = (hi.min(end) - lo.max(time)).max(0.0);
                meters += overlap * interval.distance_m / interval.duration_s;
                seconds += overlap;
                time = end;
            }
            close(output.smoothed_speed_mps, meters / seconds);
            start += row.duration_s;
        }
    }
}

#[test]
fn cannot_silently_produce_infinite_rates_or_lose_intervals_to_rounding() {
    use run_metrics::AnalysisError::OutOfRange;
    assert_eq!(
        analyze(&[segment(f64::MIN_POSITIVE, 10.0, 1)], 10.0),
        Err(OutOfRange { index: 0 })
    );
    let input = [
        segment(2.0, 0.0, 0),
        segment(1e20, 1.0, 0),
        segment(1.0, 1.0, 0),
    ];
    assert_eq!(analyze(&input, 30.0), Err(OutOfRange { index: 2 }));
}
