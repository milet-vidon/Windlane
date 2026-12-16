//! 自动路线的横向扰动。只修改空间坐标，保持采样时刻和锚点不变。

use rand::{RngExt, SeedableRng, rngs::StdRng};

use super::{TrackPoint, chord_crosses_ring, chord_hits_blocker, fence_route, geo};

const MAX_OFFSET_M: f64 = 0.8;
const CORRELATION_M: f64 = 20.0;

pub(crate) fn add_lateral_noise(
    points: &mut [TrackPoint],
    seed: u64,
    pinned: &[usize],
    fence: &[(f64, f64)],
    blockers: &[Vec<(f64, f64)>],
    max_speed_mps: f64,
) {
    let mut rng = StdRng::seed_from_u64(seed);
    let mut offset = 0.0;
    // 用原折线计算方向，避免上一个点的位移传递到下一个点的法向。
    let original: Vec<_> = points.iter().map(|p| (p.lat, p.lon)).collect();
    for (index, w) in original.windows(3).enumerate() {
        let i = index + 1;
        let (a, b, c) = (w[0], w[1], w[2]);
        let incoming = geo::distance(a, b);
        let shorter = incoming.min(geo::distance(b, c));
        if pinned.contains(&i) || shorter < 0.01 {
            offset = 0.0;
            continue;
        }

        // 沿弧长平滑随机偏移。短段的横移限制在段长的 8% 以内。
        let weight = 1.0 - (-incoming / CORRELATION_M).exp();
        offset += weight * (rng.random_range(-MAX_OFFSET_M..MAX_OFFSET_M) - offset);
        let shift = offset.clamp(-0.08 * shorter, 0.08 * shorter);
        let mlat = geo::M_PER_DEG_LAT;
        let mlng = geo::m_per_deg_lng(b.0);
        let dy = (c.0 - a.0) * mlat;
        let dx = (c.1 - a.1) * mlng;
        let len = dx.hypot(dy);
        if len < 0.01 {
            continue;
        }
        let candidate = (b.0 + dx / len * shift / mlat, b.1 - dy / len * shift / mlng);

        // 左邻点已处理，右邻点尚未处理。每次移动都检查新形成的两条线段。
        if fence.len() >= 3 && !fence_route::point_in_poly(fence, candidate) {
            continue;
        }
        if [points[i - 1], points[i + 1]].into_iter().any(|p| {
            let neighbor = (p.lat, p.lon);
            // 首末段可能短于标准间隔，按实测时间限制这一次位移。
            let dt = p.time_ms.abs_diff(points[i].time_ms) as f64 / 1000.0;
            let max_gap_m = max_speed_mps * dt.min(super::SAMPLE_INTERVAL_SEC);
            geo::distance(neighbor, candidate) > max_gap_m
                || chord_crosses_ring(neighbor, candidate, fence)
                || chord_hits_blocker(neighbor, candidate, blockers)
        }) {
            continue;
        }
        points[i].lat = candidate.0;
        points[i].lon = candidate.1;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn line() -> Vec<TrackPoint> {
        (0..41)
            .map(|i| TrackPoint {
                lat: 30.0 + f64::from(i) * 15.0 / geo::M_PER_DEG_LAT,
                lon: 104.0,
                time_ms: i64::from(i) * 5000,
            })
            .collect()
    }

    fn coords(p: &TrackPoint) -> (f64, f64) {
        (p.lat, p.lon)
    }

    #[test]
    fn noise_is_bounded_reproducible_and_keeps_anchors_and_pauses() {
        let mut base = line();
        base[7].lat = base[6].lat;
        let generate = |seed| {
            let mut points = base.clone();
            add_lateral_noise(&mut points, seed, &[20], &[], &[], 6.3);
            points
        };
        let noisy = generate(42);
        assert!(noisy.iter().map(coords).eq(generate(42).iter().map(coords)));
        assert!(noisy.iter().map(coords).ne(generate(43).iter().map(coords)));
        for i in [0, 6, 7, 20, base.len() - 1] {
            assert_eq!(coords(&noisy[i]), coords(&base[i]));
        }
        let mut moved = 0;
        for (original, point) in base.iter().zip(&noisy) {
            assert_eq!(original.time_ms, point.time_ms);
            let shift = geo::distance(coords(original), coords(point));
            assert!(shift <= MAX_OFFSET_M + 1e-8);
            moved += usize::from(shift > 0.01);
        }
        assert!(moved > 20);
    }

    #[test]
    fn noise_respects_fence_blockers_and_gap_limit() {
        let mut points = line();
        let side = 0.20 / geo::m_per_deg_lng(30.0);
        let rect = |left, right| vec![(29.9, left), (30.1, left), (30.1, right), (29.9, right)];
        let fence = rect(104.0 - side, 104.1);
        let blockers = [rect(104.0 + side, 104.1)];
        add_lateral_noise(&mut points, 42, &[], &fence, &blockers, 15.002 / 5.0);
        for pair in points.windows(2) {
            let (a, b) = (coords(&pair[0]), coords(&pair[1]));
            assert!(fence_route::point_in_poly(&fence, b));
            assert!(!chord_hits_blocker(a, b, &blockers));
            assert!(geo::distance(a, b) <= 15.002);
        }
    }

    #[test]
    fn noise_honors_short_intervals_on_either_side() {
        for times in [[0, 3000, 8000], [0, 5000, 8000]] {
            let mut points = line();
            points.truncate(3);
            for (p, t) in points.iter_mut().zip(times) {
                p.time_ms = t;
            }
            // 3 秒走 15 米已经达到指定的 5 m/s，向任一侧偏移都会超速。
            let middle = coords(&points[1]);
            add_lateral_noise(&mut points, 42, &[], &[], &[], 5.0);
            assert_eq!(coords(&points[1]), middle);
        }
    }
}
