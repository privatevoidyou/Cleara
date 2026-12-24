//! 内存高占用（≥90%）自动无损整理状态机与冷却（CD）控制。
//!
//! 设计原则：
//! - 仅在持续达到阈值（默认连续 2 次 15 秒采样 ≥ 90%）时触发，过滤瞬时 1 秒抖动毛刺
//! - 触发后强制进入冷却 CD（支持 5 分钟 / 10 分钟 / 关闭），防止高频反复修剪工作集造成磁盘抖动
//! - 绝不关闭任何应用程序，仅安全修剪非前台、非放音、非白名单的闲置进程工作集

pub const AUTO_TRIM_THRESHOLD_PCT: u32 = 90;
pub const AUTO_TRIM_POLL_SECS: u64 = 15;
pub const AUTO_TRIM_STARTUP_GRACE_SECS: u64 = 30;
pub const AUTO_TRIM_REQUIRED_HITS: u32 = 2;

/// 规范化自动释放冷却时长（分钟）：0=关闭，5=5 分钟 CD，10=10 分钟 CD
pub fn normalize_auto_trim_cd_mins(raw: u32) -> u32 {
    match raw {
        0 => 0,
        1..=7 => 5,
        _ => 10,
    }
}

#[derive(Debug, Default)]
pub struct AutoTrimMonitor {
    consecutive_hits: u32,
    last_trim_at_secs: Option<u64>,
}

impl AutoTrimMonitor {
    pub fn new() -> Self {
        Self::default()
    }

    /// 记录一次已执行的内存整理（含手动加速与自动整理），重置连续命中计数并刷新冷却起点
    pub fn record_trim(&mut self, elapsed_secs: u64) {
        self.consecutive_hits = 0;
        self.last_trim_at_secs = Some(match self.last_trim_at_secs {
            Some(prev) => prev.max(elapsed_secs),
            None => elapsed_secs,
        });
    }

    /// 每次定时采样调用；返回 true 表示满足阈值、持续命中且已过冷却 CD，应立即执行一次无损后台整理
    pub fn poll(&mut self, elapsed_secs: u64, mem_pct: u32, cd_mins: u32) -> bool {
        let cd = normalize_auto_trim_cd_mins(cd_mins);
        if cd == 0 {
            self.consecutive_hits = 0;
            return false;
        }
        if elapsed_secs < AUTO_TRIM_STARTUP_GRACE_SECS {
            self.consecutive_hits = 0;
            return false;
        }
        if mem_pct < AUTO_TRIM_THRESHOLD_PCT {
            self.consecutive_hits = 0;
            return false;
        }
        let cd_secs = u64::from(cd) * 60;
        if let Some(last) = self.last_trim_at_secs {
            if elapsed_secs.saturating_sub(last) < cd_secs {
                self.consecutive_hits = 0;
                return false;
            }
        }
        self.consecutive_hits = self.consecutive_hits.saturating_add(1);
        if self.consecutive_hits >= AUTO_TRIM_REQUIRED_HITS {
            self.consecutive_hits = 0;
            self.last_trim_at_secs = Some(elapsed_secs);
            return true;
        }
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_cd_mins_clamps_to_supported_presets() {
        assert_eq!(normalize_auto_trim_cd_mins(0), 0);
        assert_eq!(normalize_auto_trim_cd_mins(1), 5);
        assert_eq!(normalize_auto_trim_cd_mins(5), 5);
        assert_eq!(normalize_auto_trim_cd_mins(7), 5);
        assert_eq!(normalize_auto_trim_cd_mins(8), 10);
        assert_eq!(normalize_auto_trim_cd_mins(10), 10);
        assert_eq!(normalize_auto_trim_cd_mins(60), 10);
    }

    #[test]
    fn auto_trim_requires_grace_sustained_hits_and_enforces_cooldown() {
        let mut m = AutoTrimMonitor::new();
        // 启动宽限期内不触发
        assert!(!m.poll(0, 95, 5));
        assert!(!m.poll(15, 95, 5));

        // 单次毛刺后回落不触发
        assert!(!m.poll(30, 91, 5));
        assert!(!m.poll(45, 85, 5));
        assert!(!m.poll(60, 92, 5));

        // 连续第 2 次 ≥ 90% 触发自动整理
        assert!(m.poll(75, 90, 5));

        // 5 分钟 CD（300 秒）内持续高于 90% 绝不重复触发
        assert!(!m.poll(90, 95, 5));
        assert!(!m.poll(200, 96, 5));
        assert!(!m.poll(360, 94, 5));

        // CD 届满后需重新连续两次 ≥ 90% 才会再次触发
        assert!(!m.poll(375, 92, 5));
        assert!(m.poll(390, 91, 5));

        // 切换 10 分钟 CD 后在 600 秒内严格阻塞
        assert!(!m.poll(700, 95, 10));
        assert!(!m.poll(989, 95, 10));
        assert!(!m.poll(990, 95, 10));
        assert!(m.poll(1005, 95, 10));
    }

    #[test]
    fn manual_trim_refreshes_cooldown_and_zero_disables() {
        let mut m = AutoTrimMonitor::new();
        assert!(!m.poll(45, 92, 5));
        // 用户手动整理内存，刷新 CD 起点并清零命中
        m.record_trim(50);
        assert!(!m.poll(60, 92, 5));
        assert!(!m.poll(349, 92, 5));
        assert!(!m.poll(350, 92, 5));
        assert!(m.poll(365, 92, 5));

        // 关闭开关时永不触发
        assert!(!m.poll(1000, 99, 0));
        assert!(!m.poll(1015, 99, 0));
    }
}
