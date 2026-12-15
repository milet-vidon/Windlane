//! 本模块来自随项目提供的 `run-metrics` 0.1.0 源码和测试，独立于地图和账号。
//! 用 [`generate`] 按运动目标生成受限的模拟分段，或用 [`analyze`]、[`analyze_trend`]
//! 分析实测区间。实测距离、时长和步数均为该段的增量，结果与输入逐段对应。
//!
//! ```
//! use run_metrics::{analyze, Interval};
//! let readings = [
//!     Interval { duration_s: 10.0, distance_m: 24.0, steps: 24 },
//!     Interval { duration_s: 10.0, distance_m: 30.0, steps: 25 },
//! ];
//! let report = analyze(&readings, 30.0)?;
//! assert_eq!(report.cadence_spm.unwrap().min, 144.0);
//! assert_eq!(report.step_length_cm.unwrap().max, 120.0);
//! assert_eq!(report.intervals[0].speed_mps, 2.4);
//! assert_eq!(report.intervals[0].smoothed_speed_mps, 2.7);
//! # Ok::<(), run_metrics::AnalysisError>(())
//! ```

use std::fmt;

mod generation;
mod summary;
pub use generation::{CADENCE_SPM, GaitSample, GaitTarget, STEP_CM, feasible_speed, generate};
pub use summary::{DEFAULT_MIN_STEP_CM, Distribution, GaitSummary};

/// 一段实测数据。零距离表示暂停，零步数表示该段没有可用的计步数据。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Interval {
    /// 本段时长（秒）。
    pub duration_s: f64,
    /// 本段距离（米）。
    pub distance_m: f64,
    /// 本段步数。
    pub steps: u32,
}

/// 同一指标的上下界。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Extrema {
    /// 最小值。
    pub min: f64,
    /// 最大值。
    pub max: f64,
}

/// 实测区间的步态和速度。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Metrics {
    /// 步/分钟。
    pub cadence_spm: Option<f64>,
    /// 厘米/步。
    pub step_length_cm: Option<f64>,
    /// 本段距离除以时长，米/秒。
    pub speed_mps: f64,
    /// 本段时间中点处的平滑速度，米/秒。
    pub smoothed_speed_mps: f64,
}

/// 实测数据的整次分析结果，缺失值不计入极值。
#[derive(Debug, Clone, PartialEq)]
pub struct Analysis {
    /// 原始步频范围（步/分钟）。
    pub cadence_spm: Option<Extrema>,
    /// 原始步长范围（厘米/步）。
    pub step_length_cm: Option<Extrema>,
    /// 按输入顺序排列的各段指标。
    pub intervals: Vec<Metrics>,
}

/// 生成或分析时的参数与数值错误。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AnalysisError {
    /// 平滑窗口不是有限正数。
    InvalidWindow,
    /// 步长统计下限不是有限非负数。
    InvalidStepFloor,
    /// 目标步频或速度不是有限数。
    InvalidTarget {
        /// 出错分段在输入切片中的下标。
        index: usize,
    },
    /// 时长不是有限正数。
    InvalidDuration {
        /// 出错分段在输入切片中的下标。
        index: usize,
    },
    /// 距离不是有限非负数。
    InvalidDistance {
        /// 出错分段在输入切片中的下标。
        index: usize,
    },
    /// 计算溢出或累加时丢失了分段。
    OutOfRange {
        /// 出错分段在输入切片中的下标。
        index: usize,
    },
}

impl fmt::Display for AnalysisError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match *self {
            Self::InvalidStepFloor => write!(f, "步长统计下限必须是有限的非负数（厘米）"),
            Self::InvalidWindow => write!(f, "平滑窗口必须是有限的正数（秒）"),
            Self::InvalidTarget { index } => {
                write!(f, "第 {} 段目标步频和速度必须是有限数", index + 1)
            }
            Self::InvalidDuration { index } => write!(f, "第 {} 段时长必须是有限的正数", index + 1),
            Self::InvalidDistance { index } => {
                write!(f, "第 {} 段距离必须是有限的非负数", index + 1)
            }
            Self::OutOfRange { index } => write!(f, "第 {} 段超出可计算的数值范围", index + 1),
        }
    }
}

impl std::error::Error for AnalysisError {}

fn extrema(mut values: impl Iterator<Item = f64>) -> Option<Extrema> {
    let first = values.next()?;
    let mut range = Extrema {
        min: first,
        max: first,
    };
    for x in values {
        range.min = range.min.min(x);
        range.max = range.max.max(x);
    }
    Some(range)
}

/// 返回实测分段的原始极值和居中移动平均速度。`window_s` 为完整窗口宽度（秒）。
/// 缺少计步的区间仍可用于速度计算。零距离段的步长缺失，若有步数仍计算步频。
/// 空输入返回空结果。每一项指标独立忽略缺失值。
///
/// # Errors
/// 窗口和时长必须为有限正数，距离必须为有限非负数。无法表示的计算结果会报错。
pub fn analyze(input: &[Interval], window_s: f64) -> Result<Analysis, AnalysisError> {
    if !window_s.is_finite() || window_s <= 0.0 {
        return Err(AnalysisError::InvalidWindow);
    }
    let mut intervals = input
        .iter()
        .enumerate()
        .map(|(index, &row)| measure(index, row))
        .collect::<Result<Vec<_>, _>>()?;

    smooth_sections(input, &mut intervals, window_s)?;
    Ok(Analysis {
        cadence_spm: extrema(intervals.iter().filter_map(|m| m.cadence_spm)),
        step_length_cm: extrema(intervals.iter().filter_map(|m| m.step_length_cm)),
        intervals,
    })
}

/// 计算跑后速度趋势。串联两次同宽的居中时间平均，保留原始分段速度和步态。
/// 等长分段在完整窗口内部的权重近似三角形，越靠近中心权重越高。
/// `window_s` 是单次窗口的宽度。两次运算都在暂停处分开。
///
/// # Errors
/// 输入校验同 [analyze]，计算溢出时返回错误。
pub fn analyze_trend(input: &[Interval], window_s: f64) -> Result<Analysis, AnalysisError> {
    let mut result = analyze(input, window_s)?;
    // 将第一遍的均速按各自区间时长做积分，仅用于计算第二遍时间平均。
    // 不使用这个临时积分值重新估计步长、里程或步数。
    let first_pass: Vec<_> = input
        .iter()
        .zip(&result.intervals)
        .map(|(&row, m)| Interval {
            distance_m: m.smoothed_speed_mps * row.duration_s,
            ..row
        })
        .collect();
    smooth_sections(&first_pass, &mut result.intervals, window_s)?;
    Ok(result)
}

fn smooth_sections(
    input: &[Interval],
    intervals: &mut [Metrics],
    window_s: f64,
) -> Result<(), AnalysisError> {
    // 零距离段保持原速 0。每一段连续运动都有独立的时间轴。
    let mut offset = 0;
    for section in input.split(|row| row.distance_m == 0.0) {
        let end = offset + section.len();
        smooth(section, &mut intervals[offset..end], window_s, offset)?;
        offset = end + 1;
    }
    Ok(())
}

fn measure(index: usize, row: Interval) -> Result<Metrics, AnalysisError> {
    let Interval {
        duration_s,
        distance_m,
        steps,
    } = row;
    if !duration_s.is_finite() || duration_s <= 0.0 {
        return Err(AnalysisError::InvalidDuration { index });
    }
    if !distance_m.is_finite() || distance_m < 0.0 {
        return Err(AnalysisError::InvalidDistance { index });
    }
    let speed_mps = distance_m / duration_s;
    let cadence_spm = (steps > 0).then(|| f64::from(steps) * 60.0 / duration_s);
    let step_length_cm =
        (steps > 0 && distance_m > 0.0).then(|| distance_m / f64::from(steps) * 100.0);
    if !speed_mps.is_finite()
        || cadence_spm.is_some_and(|v| !v.is_finite())
        || step_length_cm.is_some_and(|v| !v.is_finite())
    {
        return Err(AnalysisError::OutOfRange { index });
    }
    Ok(Metrics {
        cadence_spm,
        step_length_cm,
        speed_mps,
        smoothed_speed_mps: speed_mps,
    })
}

// 窗口两端都只向前移动。每个游标记录已经完全经过的区间，
// 在边界所在区间按时间比例计算部分距离。两次线性扫描只需常数额外空间。
#[derive(Default)]
struct Cursor {
    index: usize,
    elapsed_s: f64,
    distance_m: f64,
}

impl Cursor {
    fn distance_at(&mut self, intervals: &[Interval], t: f64) -> f64 {
        while let Some(row) = intervals.get(self.index) {
            let end = self.elapsed_s + row.duration_s;
            if t < end {
                let portion = (t - self.elapsed_s) / row.duration_s;
                return self.distance_m + portion * row.distance_m;
            }
            self.elapsed_s = end;
            self.distance_m += row.distance_m;
            self.index += 1;
        }
        self.distance_m
    }
}

fn smooth(
    input: &[Interval],
    out: &mut [Metrics],
    window_s: f64,
    offset: usize,
) -> Result<(), AnalysisError> {
    let mut total_s = 0.0;
    let mut total_m = 0.0;
    for (i, row) in input.iter().enumerate() {
        // 累加溢出或精度丢失会使窗口宽度或位移为零。
        let next_time = total_s + row.duration_s;
        let next_distance = total_m + row.distance_m;
        if !next_time.is_finite()
            || next_time <= total_s
            || !next_distance.is_finite()
            || next_distance <= total_m
        {
            return Err(AnalysisError::OutOfRange { index: offset + i });
        }
        total_s = next_time;
        total_m = next_distance;
    }

    let mut left = Cursor::default();
    let mut right = Cursor::default();
    let mut start_s = 0.0;
    for (i, (row, metrics)) in input.iter().zip(out).enumerate() {
        let end_s = start_s + row.duration_s;
        // 窗口完全落在本段时，平均速度就是原速。
        if window_s > row.duration_s {
            let margin = (window_s - row.duration_s) / 2.0;
            let from = (start_s - margin).max(0.0);
            let to = (end_s + margin).min(total_s);
            let meters = right.distance_at(input, to) - left.distance_at(input, from);
            metrics.smoothed_speed_mps = meters / (to - from);
            if !metrics.smoothed_speed_mps.is_finite() {
                return Err(AnalysisError::OutOfRange { index: offset + i });
            }
        }
        start_s = end_s;
    }
    Ok(())
}
