//! 分开报告测量极值与典型范围，单段异常不必决定典型范围的两端。
use crate::{Analysis, AnalysisError, Extrema};

/// 默认步长统计下限，单位为厘米/步。原始读数保持不变。
pub const DEFAULT_MIN_STEP_CM: f64 = 60.0;

/// 单项指标的有效样本数与范围。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Distribution {
    /// 纳入统计的分段数。
    pub count: usize,
    /// 所有纳入统计的有效值的最小值和最大值。
    pub observed: Option<Extrema>,
    /// 第 5 至第 95 百分位数。样本少于 21 段时不估算。
    pub central_90: Option<Extrema>,
}

impl Distribution {
    fn from_values(mut values: Vec<f64>) -> Self {
        values.sort_unstable_by(f64::total_cmp);
        let count = values.len();
        let observed = values.first().map(|&min| Extrema {
            min,
            max: values[count - 1],
        });
        // n >= 21 才能使两端各自最极端的一个观测值完全不参与插值。
        let central_90 = (count >= 21).then(|| Extrema {
            min: percentile(&values, 5),
            max: percentile(&values, 95),
        });
        Self {
            count,
            observed,
            central_90,
        }
    }
}

fn percentile(sorted: &[f64], p: usize) -> f64 {
    let pos = (sorted.len() - 1) * p;
    let low = pos / 100;
    #[expect(
        clippy::cast_precision_loss,
        reason = "余数在 0 到 99 之间，可精确表示"
    )]
    let t = (pos % 100) as f64 / 100.0;
    sorted[low] + (sorted[low + 1] - sorted[low]) * t
}

/// 单次跑步的分段统计。各分段等权，缺失项独立处理。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct GaitSummary {
    /// 步频分布（步/分钟）。
    pub cadence_spm: Distribution,
    /// 应用下限后的步长分布（厘米/步）。
    pub step_length_cm: Distribution,
    /// 低于门槛的有效步长数量，缺失的读数另计。
    pub below_min_step: usize,
}

impl Analysis {
    /// 只对步长摘要应用下限，恰好等于下限时保留。
    /// 原始极值仍在 [Analysis] 中，步频统计与速度趋势不受此设置影响。
    ///
    /// # Errors
    /// 下限必须是有限的非负数。设为零时使用全部有效步长。
    pub fn gait_summary(&self, min_step_cm: f64) -> Result<GaitSummary, AnalysisError> {
        if !min_step_cm.is_finite() || min_step_cm < 0.0 {
            return Err(AnalysisError::InvalidStepFloor);
        }
        let mut steps = Vec::new();
        let mut cadence = Vec::new();
        let mut below_min_step = 0;
        for row in &self.intervals {
            if let Some(v) = row.cadence_spm {
                cadence.push(v);
            }
            if let Some(v) = row.step_length_cm {
                if v < min_step_cm {
                    below_min_step += 1;
                } else {
                    steps.push(v);
                }
            }
        }
        Ok(GaitSummary {
            cadence_spm: Distribution::from_values(cadence),
            step_length_cm: Distribution::from_values(steps),
            below_min_step,
        })
    }
}
