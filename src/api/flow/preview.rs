//! 单次预览的规划和提交。预览完成后不再调整坐标、时间或步态。
use std::cell::OnceCell;

use super::{
    Client, Error, ErrorKind, FencePick, Log, PlanResult, PointsContext, PolicyInfo, RunOutcome,
    RunParams, SampleStage, TrackPoint, TrackStage, plan_stage, sample_stage, stage_policy,
    submit_prepared,
};
use crate::api::submit::point_coords;
use crate::track::{self, roadnet::RoadNet, tileroad::RoadGraph};

/// 只在一次预览期间共享，里程校正不重复请求已查询的底图或禁区。
#[derive(Default)]
pub(super) struct PlanningMaps {
    pub roads: OnceCell<Option<RoadNet>>,
    pub tiles: OnceCell<Option<RoadGraph>>,
    pub blockers: OnceCell<Vec<Vec<(f64, f64)>>>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum PlanningMode {
    Preview,
    LocalStadium(u8),
}

fn local_stadium(p: &RunParams, lane: u8, start_ms: i64) -> TrackStage {
    let spec = track::StadiumSpec::new(p.center_lat, p.center_lng).with_lane(lane);
    let laps = (p.distance_m / track::lap_length(lane)).max(0.5);
    let path = track::stadium_track(&spec, laps, p.sample_step_m);
    TrackStage {
        cps: vec![],
        blockers_used: vec![],
        fence_ring: vec![],
        track: PlanResult {
            actual_length_m: track::path_length(&path),
            points: path
                .into_iter()
                .map(|(lat, lon)| TrackPoint {
                    lat,
                    lon,
                    time_ms: start_ms,
                })
                .collect(),
            checkpoints: vec![],
        },
        track_mode: "stadium",
        stadium_fallback: false,
    }
}

/// 本地预览和命令行体检共用的轨迹采样与里程校正。
///
/// # Errors
///
/// 参数无效、不可规划或实测长度不足时返回错误。
pub fn local_preview_track(
    p: &RunParams,
    start_ms: i64,
    lane: u8,
) -> Result<Vec<TrackPoint>, Error> {
    p.validate()?;
    let mode = if p.prefer_stadium && p.end.is_none() && p.custom_path.is_none() {
        PlanningMode::LocalStadium(lane)
    } else {
        PlanningMode::Preview
    };
    let (_, sample) = plan_sampled(
        p,
        &PolicyInfo::default(),
        &PointsContext::default(),
        None,
        start_ms,
        mode,
        &mut |_| {},
    )?;
    Ok(sample.track_points)
}

/// 按前端 metersBetween 的口径核对地图上每一段，包含坐标转换和七位小数取整。
fn map_length(track: &[TrackPoint]) -> f64 {
    let mut coords = track.iter().map(point_coords);
    let Some(mut prev) = coords.next() else {
        return 0.0;
    };
    coords
        .map(|next| {
            let dy = (next.0 - prev.0).to_radians();
            let dx =
                (next.1 - prev.1).to_radians() * f64::midpoint(prev.0, next.0).to_radians().cos();
            prev = next;
            6_371_000.0 * dx.hypot(dy)
        })
        .sum()
}

/// 内部轨迹、地图折线和按整米提交的里程都要达标，不能把差几厘米的轨迹四舍五入成达标。
fn measured_length(track: &[TrackPoint]) -> f64 {
    let raw: f64 = track
        .windows(2)
        .map(|w| track::distance((w[0].lat, w[0].lon), (w[1].lat, w[1].lon)))
        .sum();
    raw.min(raw.round()).min(map_length(track))
}

pub(super) fn plan_sampled(
    p: &RunParams,
    policy: &PolicyInfo,
    points: &PointsContext,
    fence: Option<&FencePick>,
    start_ms: i64,
    mode: PlanningMode,
    log: &mut Log,
) -> Result<(TrackStage, SampleStage), Error> {
    let maps = PlanningMaps::default();
    let mut request = p.clone();
    let mut best = 0.0_f64;
    for _ in 0..8 {
        let stage = match mode {
            PlanningMode::LocalStadium(lane) => local_stadium(&request, lane, start_ms),
            PlanningMode::Preview => plan_stage(&request, points, fence, start_ms, &maps, log)?,
        };
        let sample = sample_stage(p, policy, &stage, start_ms, log)?;
        let length = measured_length(&sample.track_points);
        if length + 1e-7 >= p.distance_m {
            return Ok((stage, sample));
        }
        if stage.track_mode == "draw" {
            return Err(ErrorKind::client(format!(
                "手绘或历史路线采样后实测 {length:.2} 米，未达到目标 {:.2} 米。请延长路线后重新预览。",
                p.distance_m
            )));
        }
        best = best.max(length);
        // 弯道按时间取点后弦长会变短。只增加规划预算，保留同一个种子和原始目标。
        request.distance_m += (p.distance_m - length) + 1.0;
        if request.distance_m > p.distance_m * 2.0 {
            break;
        }
        log(&format!(
            "[length] 采样后实测 {length:.2}m，重新规划 {:.2}m",
            request.distance_m
        ));
    }
    Err(ErrorKind::client(format!(
        "采样后最长路线为 {best:.2} 米，未达到目标 {:.2} 米。请调整路线或时长后重新预览。",
        p.distance_m
    )))
}

/// 保存前和取用后都核对一次，避免把不同次预览的参数、点位或统计混在一起。
pub(super) fn validate(p: &RunParams, out: &RunOutcome) -> Result<(), Error> {
    p.validate()?;
    let track = &out.track;
    if out.submitted
        || out.report.blocked()
        || track.len() < 2
        || track.len() != out.submission_points.len()
        || track.len() != out.sim.motion.len()
        || out
            .submission_points
            .last()
            .and_then(|q| q["totalDis"].as_f64())
            .is_none_or(|m| m + 1e-7 < p.distance_m || (m - out.sim.actual_length_m).abs() > 0.0001)
        || track.first().map(|t| t.time_ms) != Some(out.start_ms)
        || track.last().map(|t| t.time_ms) != Some(out.start_ms + p.duration_sec * 1000)
        || out.real_length_m != out.sim.actual_length_m.round() as i64
        || out.total_steps != out.sim.total_steps
        || measured_length(track) + 1e-7 < p.distance_m
        || (out.real_length_m as f64) + 1e-7 < p.distance_m
        || track.iter().zip(&out.submission_points).any(|(t, q)| {
            let (lat, lng) = point_coords(t);
            q["gLat"].as_f64() != Some(lat)
                || q["gLng"].as_f64() != Some(lng)
                || q["flag"].as_i64() != Some(out.start_ms)
                || q["totalTime"].as_i64() != Some((t.time_ms - out.start_ms) / 1000)
        })
    {
        return Err(ErrorKind::client(
            "预览无效或实测里程不足，请重新生成轨迹".into(),
        ));
    }
    Ok(())
}

pub(crate) fn submit_preview(
    client: &Client,
    p: &RunParams,
    mut out: RunOutcome,
    log: &mut Log,
) -> Result<RunOutcome, Error> {
    validate(p, &out)?;
    // 更新时间和账号状态。影响预览的规则发生变化时，必须由用户先查看新结果。
    let current = stage_policy(client, p, log)?;
    let saved = &out.policy;
    if current.policy != saved.policy
        || current.min_distance != saved.min_distance
        || current.valid_time != saved.valid_time
        || current.pace_range != saved.pace_range
        || current.step_range != saved.step_range
        || current.min_run_time != saved.min_run_time
        || current.must_points != saved.must_points
    {
        return Err(ErrorKind::client("跑步规则已更新，请重新生成轨迹".into()));
    }
    out.policy = PolicyInfo {
        freeze_run_time: current.freeze_run_time.or(saved.freeze_run_time),
        ..current
    };
    submit_prepared(client, p, out, log, &mut |_| true)
}

#[cfg(test)]
mod tests {
    use super::*;

    const START: i64 = 1_790_913_882_164;

    #[test]
    fn distance_is_checked_on_the_final_samples_in_both_coordinate_systems() {
        for (lat, lng, km, sec, stadium) in [
            (30.5, 104.0, 2.0, 720, true),
            (30.5, 104.0, 2.0, 720, false),
            (31.2, 121.5, 1.5, 555, true),
            (30.5, 104.0, 3.5, 1260, false),
            (39.9, 116.4, 6.0, 2160, true),
        ] {
            let p = RunParams {
                center_lat: lat,
                center_lng: lng,
                distance_m: km * 1000.0,
                duration_sec: sec,
                prefer_stadium: stadium,
                prefer_roads: false,
                ..Default::default()
            };
            let track = local_preview_track(&p, START, 1).unwrap();
            assert_eq!(track.first().unwrap().time_ms, START);
            assert_eq!(track.last().unwrap().time_ms, START + sec * 1000);
            assert!(map_length(&track) >= p.distance_m);
            let raw = track::path_length(&track.iter().map(|q| (q.lat, q.lon)).collect::<Vec<_>>());
            assert!(raw >= p.distance_m && raw.round() >= p.distance_m);
        }
    }

    #[test]
    fn auto_preview_adds_noise_before_measuring_the_full_requested_distance() {
        let p = RunParams {
            distance_m: 3500.0,
            duration_sec: 1260,
            prefer_roads: false,
            prefer_stadium: false,
            seed: 42,
            ..Default::default()
        };
        let policy = PolicyInfo {
            daily_cap_m: 2000,
            ..Default::default()
        };
        let (mut stage, sample) = plan_sampled(
            &p,
            &policy,
            &PointsContext::default(),
            None,
            START,
            PlanningMode::Preview,
            &mut |_| {},
        )
        .unwrap();
        assert!(measured_length(&sample.track_points) >= p.distance_m);
        // 对同一条规划好的折线跳过变速和横向扰动，核对首尾、时刻和中间坐标。
        stage.track_mode = "draw";
        let clean = sample_stage(&p, &policy, &stage, START, &mut |_| {}).unwrap();
        assert_eq!(sample.timed.first(), clean.timed.first());
        assert_eq!(sample.timed.last(), clean.timed.last());
        assert_ne!(sample.timed, clean.timed);
        assert!(
            sample
                .timed
                .iter()
                .map(|q| q.2)
                .eq(clean.timed.iter().map(|q| q.2))
        );
    }

    #[test]
    fn stadium_cruise_still_varies_after_gait_smoothing() {
        let p = RunParams {
            center_lat: 30.5,
            center_lng: 104.0,
            distance_m: 2000.0,
            duration_sec: 720,
            prefer_stadium: true,
            prefer_roads: false,
            seed: 42,
            ..Default::default()
        };
        let points = local_preview_track(&p, START, 1).unwrap();
        let timed: Vec<_> = points.iter().map(|q| (q.lat, q.lon, q.time_ms)).collect();
        let sim = track::simulate(
            &timed,
            &track::SimParams {
                total_distance_m: measured_length(&points).round(),
                total_sec: p.duration_sec,
                start_ms: START,
                ..Default::default()
            },
        )
        .unwrap();
        // 单独看第 4 至第 11 分钟，排除热身和最后冲刺对极差的影响。
        let cruise: Vec<_> = points
            .iter()
            .skip(1)
            .zip(&sim.speeds)
            .filter(|(q, _)| (240_000..=660_000).contains(&(q.time_ms - START)))
            .map(|(_, &speed)| speed)
            .collect();
        let mut anchor = cruise[0];
        let mut increasing = true;
        let mut swings = 0;
        for speed in cruise {
            if increasing {
                anchor = anchor.min(speed);
            } else {
                anchor = anchor.max(speed);
            }
            if (speed - anchor).abs() > 0.08 {
                swings += 1;
                increasing = !increasing;
                anchor = speed;
            }
        }
        assert!(swings >= 4, "巡航段应有两次明显的提速和放缓");
        assert!(sim.actual_length_m >= p.distance_m);
    }

    #[test]
    fn fixed_path_keeps_endpoints_and_rejects_an_unreachable_goal() {
        let start = (30.5, 104.0);
        let end = (30.520_02, 104.0);
        let mut p = RunParams {
            custom_path: Some(vec![start, end]),
            end: Some(end),
            ..Default::default()
        };
        let track = local_preview_track(&p, START, 1).unwrap();
        let first = track.first().unwrap();
        let last = track.last().unwrap();
        assert!(track::distance((first.lat, first.lon), start) < 1e-6);
        assert!(track::distance((last.lat, last.lon), end) < 1e-6);
        assert!(track.iter().all(|q| (q.lon - start.1).abs() < 1e-10));
        p.seed = 99;
        let repeated = local_preview_track(&p, START, 1).unwrap();
        let xy = |q: &TrackPoint| (q.lat, q.lon);
        assert!(track.iter().map(xy).eq(repeated.iter().map(xy)));
        p.distance_m = 2500.0;
        let err = local_preview_track(&p, START, 1).unwrap_err();
        assert!(err.to_string().contains("请延长路线"));
    }

    #[test]
    fn rounding_to_a_whole_meter_does_not_hide_a_shortfall() {
        let track = [0.0, 1999.8].map(|meters| TrackPoint {
            lat: 30.5 + meters / track::geo::M_PER_DEG_LAT,
            lon: 104.0,
            time_ms: START,
        });
        let raw = track::distance((track[0].lat, track[0].lon), (track[1].lat, track[1].lon));
        assert_eq!(raw.round() as i64, 2000);
        assert!(measured_length(&track) < 2000.0);
    }
}
