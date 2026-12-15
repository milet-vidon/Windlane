#![allow(
    clippy::cast_possible_truncation,
    reason = "浮点取整与窄化发生在坐标、像素和桶下标上，输入已由 1e4 级尺寸与 ±180° 坐标界定"
)]
#![allow(
    clippy::cast_precision_loss,
    reason = "整数转浮点是距离、像素与计数口径，值域远小于 2^53"
)]
#![allow(
    clippy::items_after_statements,
    reason = "局部 use 只服务于紧邻的几行，提到顶部会让可信范围变大"
)]
#![allow(
    clippy::needless_pass_by_value,
    reason = "参数按值收是接口约定（axum 提取器 / marker 语义），改引用会引入不必要的生命周期"
)]
#![allow(
    clippy::too_many_lines,
    reason = "这些是平铺的数据表、注册表或测试夹具，按行数切开反而看不出全貌"
)]

//! `/api/plan` 与 `/api/run`：参数解析、轨迹规划、预演与提交。

use crate::error::{Error, ErrorKind};
use crate::web::dto::run::PlanForm;
use crate::web::http::{json_err, json_err_kind, json_ok};
use crate::web::state::{Shared, lock_state};
use serde::Deserialize;
use serde_json::{Value, json};

/// 解析前端给的终点（可选）。和起点一样，进入规划器时统一为 BD-09。
///
/// 两个字段都没填、或都是 0，就当没指定终点——保持原来的闭环行为。
pub(crate) fn parse_end(f: &PlanForm) -> Option<(f64, f64)> {
    let (la, ln) = f.end_raw()?;
    input_to_bd09(la, ln, f.coord_sys()).ok()
}

/// 围栏判断和内部几何用 BD-09。平台查点时由 `points::for_area` 转回 GCJ-02。
pub(crate) fn input_to_bd09(lat: f64, lng: f64, sys: &str) -> Result<(f64, f64), Error> {
    if !(-90.0..=90.0).contains(&lat) || !(-180.0..=180.0).contains(&lng) {
        return Err(ErrorKind::fence(format!("经纬度超出范围: ({lat}, {lng})")));
    }
    if lat.abs() < 1e-9 && lng.abs() < 1e-9 {
        return Err(ErrorKind::fence(
            "(0, 0) 不是有效位置；请填校区经纬度，或点「在地图上点选」".into(),
        ));
    }
    Ok(match sys {
        "wgs84" => crate::api::coord::wgs84_to_bd09(lat, lng),
        "bd09" => (lat, lng),
        // 默认按 GCJ-02：国内能复制到的坐标九成来自高德/腾讯
        _ => crate::api::coord::gcj02_to_bd09(lat, lng),
    })
}

pub(crate) fn handle_plan(
    request: tiny_http::Request,
    state: Shared,
    body: &serde_json::Value,
) -> Result<(), Error> {
    // 在第一次网络请求之前绑定账号，新请求会使旧预览失效。
    let preview = lock_state(&state).begin_preview();
    let f = PlanForm::parse(body);
    let distance_km = f.distance_km();
    let duration_min = f.duration_min();
    // 手填步数作为本次生成的步频偏好，在线和本地预览采用同一口径。
    let steps = f.steps();
    let sport_type = f.sport_type();
    let run_mode = f.run_mode();
    let start_at_ms = f.start_at_ms();

    // 中心点：请求里给的坐标 → 围栏环心 → 明确报错。
    //
    // 这里原来兜底 `(30.5, 104.0)`（成都）。校区在东北某平原校区，围栏一旦拉不到
    // 就规划出一条跨省轨迹，用户看到的是「能生成、但点全错」。兜底坐标不该
    // 出现在业务路径上——报错比假轨迹有用。
    //
    // 顺带修掉上一版的问题：原来持着 state 锁调 fetch_fences 做网络请求，
    // 会把 /api/accounts 之类的请求全部堵住，页面看起来像卡死。
    let (lat, lng) = if let Some((a, b)) = f.center() {
        match input_to_bd09(a, b, f.coord_sys()) {
            Ok(c) => c,
            Err(e) => return json_err_kind(request, &e),
        }
    } else {
        let Some((_, client)) = preview.as_ref() else {
            return json_err(
                request,
                "未登录时必须在表单里填写校区经纬度，否则不知道往哪儿规划",
            );
        };
        match crate::api::fence::fetch_fences(client)
            .and_then(|fs| crate::api::fence::center_from_fences(&fs))
        {
            Ok(c) => c,
            Err(e) => return json_err_kind(request, &e),
        }
    };

    if distance_km <= 0.0 || distance_km > 42.0 {
        return json_err(request, "距离需在 0~42 公里之间");
    }
    if duration_min <= 0.0 || duration_min > 120.0 {
        return json_err(request, "时长需在 0~120 分钟之间（超过服务端必然驳回）");
    }

    let p = crate::api::flow::RunParams {
        area_id: f.area_id,
        center_lat: lat,
        center_lng: lng,
        distance_m: distance_km * 1000.0,
        duration_sec: crate::number::round_to_i64(duration_min * 60.0).unwrap_or(0),
        sport_type,
        steps,
        run_mode,
        free_run: sport_type != 1,
        start_at_ms,
        custom_path: custom_path_bd09(&f),
        end: parse_end(&f),
        alt_range: f.alt_range(),
        prefer_stadium: f.prefer_stadium(),
        weight_kg: f.weight_kg(),
        prefer_roads: f.prefer_roads(),
        ..Default::default()
    };
    // ---- 已登录：走真实流程拿围栏和打卡点 ----
    if let Some((id, client)) = preview {
        let mut logs = Vec::new();
        let mut conflict = None;
        let result = crate::api::flow::preview_with_area_report(
            &client,
            &p,
            &mut |s| logs.push(s.to_owned()),
            |area, ctx| {
                conflict = Some((
                    super::map_data::fence_view(area),
                    super::map_data::point_views(ctx, Some(area)),
                ));
            },
        );
        match result {
            Ok(o) => {
                let data = online_preview(&o, &p, &id, &logs);
                if !lock_state(&state).save_preview(&id, p, o) {
                    return json_err(request, "账号已切换或已有更新的预览，请重新生成轨迹");
                }
                return json_ok(request, data);
            }
            Err(e) => {
                if let Some((fence, checkpoints)) = conflict {
                    return json_ok(
                        request,
                        json!({
                            "ok":false, "online":true, "blocked":true, "error":e.to_string(),
                            "logs":logs, "fence":fence, "checkpoints":checkpoints,
                        }),
                    );
                }
                // 把日志一起带出去。自检失败时日志里逐条写着哪个检查没过，
                // 只回一句「自检未通过」等于让用户猜。
                return json_ok(
                    request,
                    json!({
                        "ok": false,
                        "error": format!("真实流程失败：{e}"),
                        "logs": logs,
                    }),
                );
            }
        }
    }

    respond_local(request, &f, &p)
}

/// 分段的连续模拟值，不从取整后的桶或账号历史反推。暂停不参与运动范围。
fn gait_preview(sim: &crate::track::SimResult) -> Value {
    fn range(values: &[f64], scale: f64) -> Value {
        let mut moving = values.iter().copied().filter(|v| v.is_finite() && *v > 0.0);
        let Some(first) = moving.next() else {
            return Value::Null;
        };
        let (min, max) = moving.fold((first, first), |(lo, hi), v| (lo.min(v), hi.max(v)));
        json!({"min": min * scale, "max": max * scale})
    }
    let Some(total) = sim.motion.last() else {
        return Value::Null;
    };
    json!({
        "cadenceSpm": range(&sim.cadences, 1.0),
        "stepLengthCm": range(&sim.strides, 100.0),
        "speedMps": range(&sim.speeds, 1.0),
        "distanceM": (total.distance_m * 100.0).round() / 100.0,
        "avgSpeedMps": total.distance_m / total.elapsed_s,
        "avgCadenceSpm": sim.avg_cadence,
        "avgStepLengthCm": total.distance_m * 100.0 / total.steps,
    })
}

/// 使用提交点中已经转换并取整的坐标，逐点保留起点、转弯和终点。
fn preview_coords(points: &[Value]) -> Vec<Value> {
    points
        .iter()
        .map(|p| json!([p["gLat"], p["gLng"]]))
        .collect()
}

fn online_preview(
    o: &crate::api::flow::RunOutcome,
    p: &crate::api::flow::RunParams,
    preview_id: &str,
    logs: &[String],
) -> Value {
    let outdoor = p.free_run;
    // 围栏多边形
    let fence = o.fence.as_ref().map(super::map_data::fence_view);

    // 打卡点 + 是否被轨迹覆盖
    let track_xy: Vec<(f64, f64)> = o.track.iter().map(|t| (t.lat, t.lon)).collect();
    let cps: Vec<Value> = o
        .points
        .coords
        .iter()
        .enumerate()
        .map(|(i, &(a, b))| {
            let nearest = track_xy
                .iter()
                .map(|q| crate::track::geo::distance((a, b), *q))
                .fold(f64::MAX, f64::min);
            let mut point = super::map_data::point_view(
                i,
                (a, b),
                o.points.gcj_coords.get(i).copied(),
                o.points.points.get(i),
                o.fence.as_ref(),
            );
            point["passed"] = json!(nearest < 15.0);
            point["nearest"] = json!((nearest * 10.0).round() / 10.0);
            point
        })
        .collect();

    let passed = cps.iter().filter(|c| c["passed"] == true).count();
    let ac = o.sim.step_autocorrelation().unwrap_or(0.0);
    json!({
        "online": true,
        "previewId": preview_id,
        "startTimeMs": o.start_ms,
        "stopTimeMs": o.start_ms + p.duration_sec * 1000,
        "distance": p.distance_m / 1000.0,
        "duration": p.duration_sec as f64 / 60.0,
        "actualLength": o.real_length_m,
        "steps": o.total_steps,
        "gait": gait_preview(&o.sim),
        "avgCadence": (o.avg_cadence * 10.0).round() / 10.0,
        "pointCount": o.submission_points.len(),
        "bucketCount": o.sim.step_buckets.len(),
        "stepAutocorr": (ac * 1000.0).round() / 1000.0,
        "blocked": o.report.blocked(),
        "issueSummary": o.report.summary(),
        "issues": o.report.lines(),
        "fence": fence,
        "checkpoints": cps,
        "checkpointTotal": o.points.coords.len(),
        "checkpointPassed": passed,
        "coords": preview_coords(&o.submission_points),
        "mode": "online",
        "trackMode": o.track_mode,
        "stadiumFallback": o.stadium_fallback,
        "policy": {
            "minDistance": o.policy.min_distance,
            "validTime": o.policy.valid_time,
        },
        "logs": logs,
        "outdoor": outdoor,
        "note": if outdoor {
            "户外跑跳过围栏和打卡点查询。未提交。"
        } else if cps.is_empty() {
            "没有可核对的打卡点。未提交。"
        } else {
            "点位来自平台，路线覆盖情况为本机估算。未提交。"
        },
    })
}

/// 离线预览只用于本地查看，不分配可提交的编号。
fn respond_local(
    request: tiny_http::Request,
    f: &PlanForm,
    p: &crate::api::flow::RunParams,
) -> Result<(), Error> {
    let distance_km = f.distance_km();
    let duration_min = f.duration_min();
    let sport_type = p.sport_type;
    let total_sec = p.duration_sec;
    let start_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| crate::number::u128_to_i64_saturating(d.as_millis()));

    let mode = f.mode.as_deref().unwrap_or("free");
    let lane = f.lane();

    let track_points = match crate::api::flow::local_preview_track(p, start_ms, lane) {
        Ok(points) => points,
        Err(e) => return json_err_kind(request, &e),
    };
    let real_len = crate::track::geo::path_length(
        &track_points
            .iter()
            .map(|q| (q.lat, q.lon))
            .collect::<Vec<_>>(),
    )
    .round() as i64;
    let pts3: Vec<(f64, f64, i64)> = track_points
        .iter()
        .map(|q| (q.lat, q.lon, q.time_ms))
        .collect();

    // ── 分段步态模拟 ──
    let sim_params = crate::track::SimParams {
        total_distance_m: real_len as f64,
        total_sec,
        start_ms,
        target_steps: p.steps,
        seed: crate::number::i64_to_u64(start_ms).unwrap_or(0),
        ..Default::default()
    };
    let sim = match crate::track::simulate(&pts3, &sim_params) {
        Ok(s) => s,
        Err(e) => return json_err_kind(request, &e),
    };
    let steps = sim.total_steps;

    // ── 提交前自检 ──
    let cp_tuples: Vec<(f64, f64, String)> = Vec::new();
    let check = crate::track::Check {
        points: &track_points,
        sim: &sim,
        params: &sim_params,
        checkpoints: &cp_tuples,
        total_distance_m: real_len,
        total_time_sec: total_sec,
        total_steps: steps,
        start_time_ms: start_ms,
        stop_time_ms: start_ms + total_sec * 1000,
        pace_range: None,
        step_range: None,
        expected_interval_sec: Some(crate::track::SAMPLE_INTERVAL_SEC),
    };
    let report = crate::track::inspect(&check);

    // ── 报文 ──
    //
    let params = crate::api::submit::SubmitParams {
        weight_kg: f.weight_kg(),
        uid: "preview".into(),
        unid: "0".into(),
        uuid: "00000000-0000-4000-8000-000000000000".into(),
        sport_type,
        total_distance_m: real_len,
        total_time_sec: total_sec,
        total_steps: steps,
        start_time_ms: start_ms,
        stop_time_ms: start_ms + total_sec * 1000,
        sel_distance_m: crate::number::f64_to_i64(real_len as f64 * 0.9).unwrap_or(0),
        sel_run_time_sec: crate::number::f64_to_i64(total_sec as f64 * 0.9).unwrap_or(0),
        policy: "preview".into(),
        run_area_id: 0,
        alt_range: f.alt_range(),
        geo_fences_json: "[]".into(),
        total_ascent: 0,
    };

    let sub = match crate::api::submit::build(&params, &track_points, &[], &sim) {
        Ok(s) => s,
        Err(e) => return json_err_kind(request, &e),
    };
    let issues: Vec<String> = report.lines();
    let ac = sim.step_autocorrelation().unwrap_or(0.0);
    json_ok(
        request,
        json!({
            "distance": distance_km,
            "duration": duration_min,
            "steps": steps,
            "gait": gait_preview(&sim),
            "predictedSpeed": sub.save_record["speed"],
            "predictedCalorie": sub.save_record["calorie"],
            "avgStepFreq": sub.save_record["avgStepFreq"],
            "complete": sub.save_record["complete"],
            "signature": sub.save_record["signature"],
            "payloadBytes": serde_json::to_string(&sub.save_record).map_or(0, |s| s.len()),
            "pointCount": sub.points.len(),
            "actualLength": real_len,
            "bucketCount": sim.step_buckets.len(),
            "checkpoints": cp_tuples.len(),
            "coords": preview_coords(&sub.points),
            "mode": mode,
            // 离线预览不是真实提交的几何：操场模式这里画的是固定尺寸标准跑道，
            // 在线提交时是从打卡点反推的椭圆。前端据此提示一句。
            "preview": true,
            "lane": lane,
            "avgCadence": (sim.avg_cadence * 10.0).round() / 10.0,
            "stepAutocorr": (ac * 1000.0).round() / 1000.0,
            "blocked": report.blocked(),
            "issueSummary": report.summary(),
            "issues": issues,
            "note": "本地预演，未提交到服务器",
        }),
    )
}

/// 把手绘或历史路线的 GCJ-02 坐标转换为规划器使用的 BD-09。
pub(crate) fn custom_path_bd09(f: &PlanForm) -> Option<Vec<(f64, f64)>> {
    f.custom_path().map(|pts| {
        pts.into_iter()
            .map(|(lat, lng)| crate::api::coord::gcj02_to_bd09(lat, lng))
            .collect()
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PreviewRequest {
    preview_id: String,
    expect_uid: Option<String>,
}

pub(crate) fn handle_run(
    request: tiny_http::Request,
    state: Shared,
    body: &Value,
) -> Result<(), Error> {
    let Ok(form) = PreviewRequest::deserialize(body) else {
        return json_err(request, "请先在线生成轨迹，提交时只需提供预览编号");
    };
    let expected_uid = form.expect_uid.as_deref().filter(|v| !v.is_empty());
    let preview = lock_state(&state).take_preview(&form.preview_id, expected_uid);
    let (account_id, client, p, outcome) = match preview {
        Ok(ready) => ready,
        Err(e) => return json_err(request, &e.to_string()),
    };
    let mut logs = Vec::new();
    let result =
        crate::api::flow::submit_preview(&client, &p, outcome, &mut |s| logs.push(s.to_owned()));
    match result {
        Ok(o) => {
            // 请求期间可能切换账号，只更新实际提交的账号。
            if o.submitted {
                let mut st = lock_state(&state);
                if let Some(account) = st.book.get_mut(&account_id) {
                    account.last_submit_ms = crate::crypto::envelope::now_ms();
                    st.persist();
                }
            }
            json_ok(
                request,
                json!({
                "submitted": o.submitted,
                "recordId": o.record_id,
                "distance": o.real_length_m,
                "steps": o.total_steps,
                "cadence": o.avg_cadence,
                "points": o.submission_points.len(),
                "obsKeys": o.obs_keys.len(),
                "logs": logs,
                }),
            )
        }
        Err(e) => json_err(request, &format!("{e}\n---\n{}", logs.join("\n"))),
    }
}

#[cfg(test)]
mod tests {
    use super::input_to_bd09;
    use crate::api::coord::{bd09_to_gcj02, gcj02_to_bd09};
    use crate::track::geo::distance;
    use crate::web::dto::run::PlanForm;

    #[test]
    fn map_retains_every_submission_point_including_the_last() {
        let points: Vec<_> = (0..602)
            .map(|i| serde_json::json!({"gLat": 30.0 + f64::from(i) / 10000.0, "gLng":104.0}))
            .collect();
        let coords = super::preview_coords(&points);
        assert_eq!(coords.len(), points.len());
        for (p, xy) in points.iter().zip(coords) {
            assert_eq!(xy[0], p["gLat"]);
            assert_eq!(xy[1], p["gLng"]);
        }
    }

    #[test]
    fn submission_cannot_override_saved_route_or_duration() {
        use super::PreviewRequest;
        use serde_json::{from_value, json};
        assert!(from_value::<PreviewRequest>(json!({"previewId":"test"})).is_ok());
        for body in [
            json!({"distance": 2,"duration":12}),
            json!({"previewId":"test", "customPath":[[30,100],[30,101]]}),
            json!({"previewId":"test", "duration":13}),
        ] {
            assert!(from_value::<PreviewRequest>(body).is_err());
        }
    }

    #[test]
    fn preview_uses_generated_ranges_in_display_units_without_pauses() {
        let p = crate::track::SimParams {
            start_ms: 0,
            total_sec: 30,
            total_distance_m: 53.0,
            target_steps: Some(60),
            ..Default::default()
        };
        let at = |m: f64, time| (m / crate::track::geo::M_PER_DEG_LAT, 104.0, time);
        let points = [
            at(0.0, 0),
            at(13.0, 10_000),
            at(13.0, 20_000),
            at(53.0, 30_000),
        ];
        let sim = crate::track::simulate(&points, &p).unwrap();
        let gait = super::gait_preview(&sim);
        for (key, lo, hi) in [
            ("speedMps", 1.3, 4.0),
            ("cadenceSpm", 120.0, 180.0),
            ("stepLengthCm", 65.0, 400.0 / 3.0),
        ] {
            assert!((gait[key]["min"].as_f64().unwrap() - lo).abs() < 1e-7);
            assert!((gait[key]["max"].as_f64().unwrap() - hi).abs() < 1e-7);
        }
        assert_eq!(gait["distanceM"], 53.0);
        for (key, expected) in [
            ("avgSpeedMps", 53.0 / 30.0),
            ("avgCadenceSpm", 100.0),
            ("avgStepLengthCm", 106.0),
        ] {
            assert!((gait[key].as_f64().unwrap() - expected).abs() < 1e-7);
        }
    }

    /// 围栏环必须从 BD-09 转到 GCJ-02，且转换量级要**明显可见**。
    ///
    /// issue #3 里「电子围栏还是处于偏离状态」的根因就是这个：`Fence.ring`
    /// 是 BD-09，前端铺的是高德瓦片（GCJ-02），以前直接画，整圈偏几百米。
    /// 这条测试钉住两件事：
    ///
    /// 1. `ringGcj` 的每个点都等于 `bd09_to_gcj02(ring)`（不是原样拷贝）；
    /// 2. 偏移量在百米量级——如果哪天有人把转换删了，位移会变成 0，
    ///    这条立刻红。
    #[test]
    fn fence_ring_must_be_converted_to_gcj() {
        // 东北某平原校区一带（issue 里那位用户的学校）
        let ring_bd = [
            (47.3794, 103.9502),
            (47.3800, 103.9510),
            (47.3790, 103.9520),
        ];
        let ring_gcj: Vec<(f64, f64)> = ring_bd.iter().map(|&(a, b)| bd09_to_gcj02(a, b)).collect();

        assert_eq!(ring_gcj.len(), ring_bd.len(), "点数不能变");
        for (i, (&(ba, bo), &(ga, go))) in ring_bd.iter().zip(&ring_gcj).enumerate() {
            assert_ne!((ba, bo), (ga, go), "第 {i} 点没有转换（原样拷贝）");
            let d = crate::track::geo::distance((ba, bo), (ga, go));
            assert!(
                (80.0..=1200.0).contains(&d),
                "第 {i} 点 BD-09→GCJ-02 位移 {d:.1}m，不在百米量级——\n\
             这条判断的依据是真机围栏整体偏几百米；如果位移接近 0，\n\
             说明转换被删了，或者两个坐标系被搞混了"
            );
        }
    }

    /// 往返一次要回到原点。
    ///
    /// 容差 1e-5 度（≈1.1m）不是凑数：BD-09 ↔ GCJ-02 是有名的**近似**变换，
    /// 官方从不公开逆变换，业界这套多项式的往返误差本身就在 0.1~1m 量级
    /// （实测这里 1.6e-6 度 ≈ 0.18m）。容差设成 1e-6 是在要求这个近似算法
    /// 精确可逆，那做不到，也不该由这条测试来保证。
    #[test]
    fn fence_ring_roundtrip_rounds_back() {
        let p = (47.3794, 103.9502);
        let (ga, go) = bd09_to_gcj02(p.0, p.1);
        let (ba, bo) = gcj02_to_bd09(ga, go);
        assert!(
            (ba - p.0).abs() < 1e-5 && (bo - p.1).abs() < 1e-5,
            "往返 ({} {}) → ({} {}) 偏差过大",
            p.0,
            p.1,
            ba,
            bo
        );
    }

    // ---- merged from former `mod alt_range_tests` ----

    /// 合法的海拔区间原样返回。
    #[test]
    fn accepts_valid_range() {
        let v = serde_json::json!({"altMin": 100, "altMax": 140});
        assert_eq!(PlanForm::parse(&v).alt_range(), Some((100.0, 140.0)));
        // 沿海校区：区间窄但仍有意义（比 GPS 高程噪声 0.8m 宽就行）
        let v = serde_json::json!({"altMin": 5.0, "altMax": 9.0});
        assert_eq!(PlanForm::parse(&v).alt_range(), Some((5.0, 9.0)));
    }

    /// 上下界搞反、只填一个、超出地形范围，一律当没填（退回默认），
    /// 不报错——用户填这个是无所谓的，填错不该让整次生成失败。
    #[test]
    fn ignores_bad_input_without_failing() {
        let cases = [
            serde_json::json!({"altMin": 140, "altMax": 100}), // 反了
            serde_json::json!({"altMin": 100}),                // 缺一个
            serde_json::json!({"altMax": 100}),                // 缺一个
            serde_json::json!({}),                             // 都没填
            serde_json::json!({"altMin": -600, "altMax": 100}), // 死海以下
            serde_json::json!({"altMin": 100, "altMax": 12000}), // 高于珠峰
            serde_json::json!({"altMin": 100, "altMax": 100.5}), // 区间太窄
            serde_json::json!({"altMin": "高", "altMax": "低"}), // 不是数字
        ];
        for c in cases {
            assert_eq!(PlanForm::parse(&c).alt_range(), None, "该拒绝的没拒绝: {c}");
        }
    }

    // ---- merged from former `mod center_input_tests` ----

    /// 三个坐标系喂同一个地点，转成 BD-09 后彼此相差几百米——这正是
    /// 不转换的代价。若哪天有人把转换删了，这条会立刻炸。
    #[test]
    fn each_coord_system_lands_somewhere_different() {
        let (lat, lng) = (47.3864, 103.9586);
        let gcj = input_to_bd09(lat, lng, "gcj02").unwrap();
        let wgs = input_to_bd09(lat, lng, "wgs84").unwrap();
        let bd = input_to_bd09(lat, lng, "bd09").unwrap();

        // bd09 原样透传
        assert_eq!(bd, (lat, lng));

        // BD-09 相对 GCJ-02 的偏移随纬度变化（经度方向被 cos(lat) 压缩，
        // 这个纬度上实测 855m），所以只断言量级，不断言具体值。
        let d_gcj = distance((lat, lng), gcj);
        assert!(
            d_gcj > 100.0 && d_gcj < 1500.0,
            "gcj02→bd09 偏移异常: {d_gcj}m"
        );

        // WGS-84 多叠一层，和 GCJ-02 的结果必须真的不一样——两者若被
        // 当成同一套处理，说明转换链有一环没接上。
        let d_wgs = distance((lat, lng), wgs);
        assert!(
            d_wgs > 100.0 && d_wgs < 2000.0,
            "wgs84→bd09 偏移异常: {d_wgs}m"
        );
        assert!(
            (d_wgs - d_gcj).abs() > 50.0,
            "两套转换结果几乎重合，可能有一层没生效: {d_wgs}m vs {d_gcj}m"
        );
    }

    #[test]
    fn rejects_invalid_center() {
        // (0,0) 是几内亚湾，不是任何一所学校
        assert!(input_to_bd09(0.0, 0.0, "gcj02").is_err());
        assert!(input_to_bd09(91.0, 123.0, "gcj02").is_err());
        assert!(input_to_bd09(47.0, 181.0, "gcj02").is_err());
        assert!(input_to_bd09(-91.0, 0.0, "wgs84").is_err());
    }

    #[test]
    fn unknown_system_falls_back_to_gcj02() {
        // 前端下拉以外的值不该让整个请求炸掉，按最常见的 GCJ-02 处理
        let a = input_to_bd09(47.3864, 103.9586, "whatever").unwrap();
        let b = input_to_bd09(47.3864, 103.9586, "gcj02").unwrap();
        assert_eq!(a, b);
    }
}
