#![allow(
    clippy::cast_precision_loss,
    reason = "整数转浮点是距离、像素与计数口径，值域远小于 2^53"
)]
#![allow(
    clippy::needless_pass_by_value,
    reason = "参数按值收是接口约定（axum 提取器 / marker 语义），改引用会引入不必要的生命周期"
)]

//! `/api/points` `/api/fences` `/api/blockers`：点位、围栏与手绘禁区。

use crate::api::fence::{self, FencePick};
use crate::error::{Error, ErrorKind};
use crate::web::dto::map_data::BlockersForm;
use crate::web::http::{json_err, json_err_kind, json_ok, query_param};
use crate::web::state::{Shared, lock_state};
use serde_json::{Value, json};

/// 地图和预览共用同一份选中场地的几何，不再固定取列表的第一项。
pub(super) fn fence_view(f: &FencePick) -> Value {
    let gcj_rings: Vec<Vec<_>> = f
        .selected
        .polygons
        .iter()
        .map(|ring| {
            ring.iter()
                .map(|&(lat, lon)| crate::api::coord::bd09_to_gcj02(lat, lon))
                .collect()
        })
        .collect();
    json!({
        "id": f.selected.fence_id,
        "name": f.selected.name,
        "runAreaId": f.selected.run_area_id,
        "fallback": f.fallback,
        "distance": f.distance_m,
        "ring": f.selected.polygons.first(),
        "ringGcj": gcj_rings.first(),
        "allPolygons": f.selected.polygons,
        "allPolygonsGcj": gcj_rings,
    })
}

pub(super) fn point_view(
    i: usize,
    bd: (f64, f64),
    gcj: Option<(f64, f64)>,
    raw: Option<&Value>,
    area: Option<&FencePick>,
) -> Value {
    let (ga, go) = gcj.unwrap_or_else(|| crate::api::coord::bd09_to_gcj02(bd.0, bd.1));
    json!({
        "index": i+1, "lat": bd.0, "lng": bd.1, "gcjLat":ga,"gcjLng":go,
        "name":raw.and_then(|v|v.get("pointName")).and_then(Value::as_str).unwrap_or(""),
        "isFixed":raw.and_then(|v|v.get("isFixed")).and_then(Value::as_i64).unwrap_or(-1),
        "insideFence":area.and_then(|f| f.contains_point(bd)),
    })
}

/// 单独查点与规划中止时展示同一批点位，顺序、点名和必经标记保持一致。
pub(super) fn point_views(
    ctx: &crate::api::points::PointsContext,
    area: Option<&FencePick>,
) -> Vec<Value> {
    ctx.coords
        .iter()
        .enumerate()
        .map(|(i, &xy)| {
            point_view(
                i,
                xy,
                ctx.gcj_coords.get(i).copied(),
                ctx.points.get(i),
                area,
            )
        })
        .collect()
}

fn selected_area(query: &str) -> Result<Option<i64>, Error> {
    query_param(query, "areaId")
        .map(|v| {
            v.parse::<i64>()
                .ok()
                .filter(|id| *id > 0)
                .ok_or_else(|| ErrorKind::client("打卡区域编号无效，请重新选择".into()))
        })
        .transpose()
}

/// 只查围栏 + 打卡点，不生成轨迹。
///
/// 以前围栏和打卡点**只**出现在 `/api/plan` 的响应里，也就是说用户得先
/// 画一条线、跑完一次规划才能看见自己学校的电子围栏和必到点在哪儿——
/// issue #3 里「得先在手绘图上生成轨迹之后才能看到点位」说的就是这个。
/// 查点位本身是一次只读的 GET，没理由绑在规划上。
///
/// 锚点优先级：query 的 `lat`/`lng` > 围栏质心。两边都没有就没法查
/// （服务端必须知道你在哪个校区），明确报错而不是猜一个坐标。
pub(crate) fn handle_points(
    request: tiny_http::Request,
    state: Shared,
    query: &str,
) -> Result<(), Error> {
    let client = {
        let st = lock_state(&state);
        if !st.logged_in() {
            return json_err(request, "请先登录");
        }
        let Some(c) = st.client() else {
            return json_err(request, "当前账号没有可用会话，请重新登录");
        };
        c.clone()
    };

    let preferred = match selected_area(query) {
        Ok(id) => id,
        Err(err) => return json_err_kind(request, &err),
    };
    let fences = match fence::fetch_fences(&client) {
        Ok(fs) => fs,
        Err(e) => return json_err_kind(request, &e),
    };
    let lat = query_param(query, "lat");
    let lng = query_param(query, "lng");
    let (anchor, source) = match (lat, lng) {
        (None, None) if preferred.is_none() => match fence::center_from_fences(&fences) {
            Ok(center) => (center, "围栏中心"),
            Err(e) => return json_err_kind(request, &e),
        },
        (Some(a), Some(b)) => {
            let (Ok(a), Ok(b)) = (a.parse::<f64>(), b.parse::<f64>()) else {
                return json_err(request, "起点坐标无效，请重新选点");
            };
            let sys = query_param(query, "coord");
            match super::run::input_to_bd09(a, b, sys.as_deref().unwrap_or("gcj02")) {
                Ok(xy) => (xy, "地图选定的位置"),
                Err(e) => return json_err_kind(request, &e),
            }
        }
        _ => return json_err(request, "请同时提供起点经纬度"),
    };
    let pick = match fence::select_for_area(&fences, anchor, preferred) {
        Ok(f) => f,
        Err(e) => return json_err_kind(request, &e),
    };
    let distance_m = match query_param(query, "distance") {
        None => 2000,
        Some(km) => match km
            .parse::<f64>()
            .ok()
            .and_then(|d| crate::number::round_to_i64(d * 1000.0))
            .filter(|d| *d > 0)
        {
            Some(d) => d,
            None => return json_err(request, "查询距离必须是正数"),
        },
    };
    let ctx = match crate::api::points::for_area(&client, anchor, pick.as_ref(), distance_m) {
        Ok(ctx) => ctx,
        Err(e) => return json_err_kind(request, &e),
    };
    let points = point_views(&ctx, pick.as_ref());
    json_ok(
        request,
        json!({
            "count":points.len(), "points":points, "fence":pick.as_ref().map(fence_view),
            "anchorFrom":source, "distance":distance_m, "queryCoord":"gcj02",
        }),
    )
}

pub(crate) fn handle_fences(
    request: tiny_http::Request,
    state: Shared,
    _query: &str,
) -> Result<(), Error> {
    // 先把 client 克隆出来再放锁。Client 是 Clone，网络请求几十秒，
    // 持着 Mutex 做 IO 会让 /api/accounts 之类的请求全部排队，
    // 页面看起来就是「服务假死」。
    let client = {
        let st = lock_state(&state);
        if !st.logged_in() {
            return json_err(request, "请先登录");
        }
        let Some(c) = st.client() else {
            return json_err(request, "当前账号没有可用会话，请重新登录");
        };
        c.clone()
    };
    match crate::api::fence::fetch_fences(&client) {
        Ok(fs) => {
            let list: Vec<Value> = fs
                .iter()
                .map(|f| {
                    // 同上：`ring` 是 BD-09，底图吃 GCJ-02。两个都给，
                    // 前端优先用 `ringGcj`（老前端读 `ring` 也不会崩）。
                    let ring_gcj: Vec<Value> = f
                        .ring
                        .iter()
                        .map(|&(la, lo)| {
                            let (gl, go) = crate::api::coord::bd09_to_gcj02(la, lo);
                            json!([gl, go])
                        })
                        .collect();
                    json!({
                        "id": f.id,
                        "name": f.name,
                        "ring": f.ring,
                        "ringGcj": ring_gcj,
                    })
                })
                .collect();
            json_ok(request, json!({"count": list.len(), "fences": list}))
        }
        Err(e) => json_err_kind(request, &e),
    }
}

// ---------- 真跑：提交 ----------

pub(crate) fn handle_blockers_get(request: tiny_http::Request) -> Result<(), Error> {
    let polys = crate::track::roadnet::load_local_blockers();
    json_ok(
        request,
        json!({
            "count": polys.len(),
            "polys": polys
                .iter()
                .map(|p| p.iter().map(|q| vec![q.0, q.1]).collect::<Vec<_>>())
                .collect::<Vec<_>>()
        }),
    )
}

/// 保存本地手绘禁区。body: {"polys":[[[lat,lng],...], ...]}
///
/// 用法：OSM 在国内校园没有建筑轮廓，规划出来的轨迹会从楼里穿过去。
/// 在地图上把楼圈成矩形，存一份，之后所有规划都会绕开。
pub(crate) fn handle_blockers_put(request: tiny_http::Request, body: &Value) -> Result<(), Error> {
    let form = BlockersForm::parse(body);
    let Some(arr) = form.polys_array() else {
        return json_err(request, "polys 必须是数组");
    };
    let arr = arr.clone();
    if arr.len() > 200 {
        return json_err(request, "禁区最多 200 块");
    }
    let mut polys: Vec<Vec<(f64, f64)>> = Vec::new();
    for poly in arr {
        let Some(pts) = poly.as_array() else {
            return json_err(request, "每块禁区要是 [[lat,lng], ...]");
        };
        let pts: Vec<(f64, f64)> = pts
            .iter()
            .filter_map(|p| {
                let a = p.as_array()?;
                Some((a.first()?.as_f64()?, a.get(1)?.as_f64()?))
            })
            .collect();
        if pts.len() < 3 {
            return json_err(request, "每块禁区至少要 3 个点");
        }
        for p in &pts {
            if !(-90.0..=90.0).contains(&p.0) || !(-180.0..=180.0).contains(&p.1) {
                return json_err(request, "坐标超出经纬度范围");
            }
        }
        polys.push(pts);
    }
    match crate::track::roadnet::save_local_blockers(&polys) {
        Ok(()) => json_ok(request, json!({"saved": polys.len()})),
        Err(e) => json_err_kind(request, &e),
    }
}

#[cfg(test)]
mod area_tests {
    use super::*;
    use crate::api::fence::Fence;
    #[test]
    fn area_id_is_optional_but_invalid_values_are_not_a_different_area() {
        assert_eq!(selected_area("").unwrap(), None);
        assert_eq!(selected_area("lat=32&areaId=17").unwrap(), Some(17));
        assert!(selected_area("areaId=0").is_err());
        assert!(selected_area("areaId=foo").is_err());
    }

    #[test]
    fn query_and_preview_describe_the_selected_fence_even_if_it_is_not_first() {
        let make = |id, y| Fence {
            name: format!("场地{id}"),
            id: Some(id),
            pass_points: Vec::new(),
            ring: vec![(y, 118.), (y, 118.02), (y + 0.02, 118.02), (y + 0.02, 118.)],
        };
        let fs = [make(11, 30.), make(12, 32.)];
        let inside = (32.01, 118.01);
        let pick = fence::select_for_area(&fs, inside, None).unwrap().unwrap();
        let view = fence_view(&pick);
        assert_eq!(view["id"], 12);
        assert_eq!(view["name"], "场地12");
        assert_eq!(view["ring"], json!(fs[1].ring));
        assert_eq!(view["ringGcj"], view["allPolygonsGcj"][0]);
        let raw = json!({"pointName":"示例点","isFixed":1});
        for (point, expected) in [(inside, true), ((30.01, 118.01), false)] {
            let p = point_view(0, point, None, Some(&raw), Some(&pick));
            assert_eq!(p["insideFence"], expected);
            assert_eq!(p["name"], "示例点");
            assert_eq!(p["lat"], point.0);
            assert_eq!(p["isFixed"], 1);
        }
        assert!(point_view(0, inside, None, None, None)["insideFence"].is_null());
    }
}
