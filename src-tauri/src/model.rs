use crate::util::FileIdentity;
use serde::{Deserialize, Serialize};
use std::fmt;

/// 风险等级：safe / suggest / caution / ban
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ScanItem {
    pub id: String,
    pub cat: String,
    pub name: String,
    pub tot: String,
    pub mb: f64,
    pub files: u64,
    pub risk: String,
    pub path: String,
    pub acc: String,
    pub lock: String,
    pub why: String,
    pub default_on: bool,
    pub pending: bool,
    #[serde(default)]
    pub samples: Vec<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Category {
    pub id: String,
    pub name: String,
    pub icon: String,
    pub group: u32,
    pub items: Vec<ScanItem>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ScanResult {
    pub categories: Vec<Category>,
    pub total_mb: f64,
    pub default_mb: f64,
    pub elapsed_ms: u64,
    pub scanned_paths: usize,
    pub truncated: bool,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ScanProgress {
    pub done: usize,
    pub total: usize,
    pub name: String,
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct PlanProgress {
    pub done_items: usize,
    pub total_items: usize,
    pub item_name: String,
    pub files: u64,
    pub bytes: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DiskInfo {
    pub drive: String,
    pub fs: String,
    pub total_gb: f64,
    pub free_gb: f64,
    pub used_gb: f64,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    #[serde(default)]
    pub id: String,
    pub name: String,
    pub publisher: String,
    #[serde(default)]
    pub version: String,
    pub location: String,
    pub size_mb: f64,
    pub size_text: String,
    pub drive: String,
    #[serde(default)]
    pub can_uninstall: bool,
    #[serde(default)]
    pub uninstall_hint: String,
    pub reason: String,
    #[serde(default)]
    pub source: String,
    #[serde(default)]
    pub estimated: bool,
    #[serde(default)]
    pub icon_data: String,
    /// game | social | media | dev | system | tool
    #[serde(default)]
    pub category: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DirMeasure {
    pub path: String,
    pub bytes: u64,
    pub files: u64,
    pub size_mb: f64,
    pub size_text: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AgentInfo {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub found: bool,
    pub detail: String,
    pub endpoint: String,
    pub models: Vec<String>,
    #[serde(default)]
    pub catalog: Vec<ModelInfo>,
    #[serde(default)]
    pub default_model: String,
    #[serde(default)]
    pub default_effort: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ModelInfo {
    pub id: String,
    pub label: String,
    pub tools: bool,
    pub context: u64,
    pub reasoning: bool,
    pub reasoning_levels: Vec<String>,
    #[serde(default)]
    pub default_reasoning_level: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ProbeResult {
    pub ok: bool,
    pub status: u16,
    pub models: Vec<ModelInfo>,
    pub error: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct CustomRule {
    pub id: String,
    pub name: String,
    #[serde(default = "default_custom_cat")]
    pub cat: String,
    #[serde(default = "default_custom_risk")]
    pub risk: String,
    pub patterns: Vec<String>,
    #[serde(default)]
    pub older_than_days: u64,
    #[serde(default)]
    pub name_contains: String,
    #[serde(default)]
    pub why: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

fn default_custom_cat() -> String {
    "app".into()
}

fn default_custom_risk() -> String {
    "caution".into()
}

fn default_true() -> bool {
    true
}

fn default_theme() -> String {
    "frost-light".into()
}

fn default_delete_mode() -> String {
    "permanent".into()
}

fn default_language() -> String {
    "auto".into()
}

fn default_tray_double_click() -> String {
    "quick_trim".into()
}

fn default_auto_trim_ram_cd_mins() -> u32 {
    5
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub mode: String,
    pub base_url: String,
    #[serde(default)]
    pub api_key: String,
    #[serde(default)]
    pub has_api_key: bool,
    #[serde(default)]
    pub api_key_hint: String,
    #[serde(default)]
    pub clear_api_key: bool,
    pub model: String,
    #[serde(default)]
    pub reasoning_effort: String,
    #[serde(default = "default_delete_mode")]
    pub delete_mode: String,
    pub redact_paths: bool,
    pub scan_big_files: bool,
    #[serde(default)]
    pub whitelist: Vec<String>,
    #[serde(default)]
    pub custom_rules: Vec<CustomRule>,
    /// 视觉皮肤：frost-light | smoked-dark | warm-sand | glacier-dark | glacier-light
    #[serde(default = "default_theme")]
    pub theme: String,
    /// 界面语言：auto（跟随系统）| zh-CN | en-US
    #[serde(default = "default_language")]
    pub language: String,
    /// 关闭主窗口时是否隐藏到系统托盘以保持内存加速常驻
    #[serde(default = "default_true")]
    pub minimize_to_tray: bool,
    /// 是否在托盘图标上实时绘制当前内存占用百分比与状态条
    #[serde(default = "default_true")]
    pub tray_ram_icon: bool,
    /// 双击托盘图标动作：quick_trim（整理后台内存）| open_main（打开主窗口）| disabled（无动作）
    #[serde(default = "default_tray_double_click")]
    pub tray_double_click: String,
    /// 内存占用持续达到 90% 时自动无损整理的冷却 CD（分钟）：0=关闭 | 5=5 分钟 | 10=10 分钟
    #[serde(default = "default_auto_trim_ram_cd_mins")]
    pub auto_trim_ram_cd_mins: u32,
    /// 可选：Cloudflare R2 / Pages 国内加速更新镜像域名（HTTPS）
    #[serde(default)]
    pub update_mirror_url: String,
    /// 是否每 24 小时在后台静默检查新版本（默认开启）
    #[serde(default = "default_true")]
    pub auto_check_updates: bool,
    /// 上次成功检查更新的 Unix 秒时间戳（0 表示尚未检查）
    #[serde(default)]
    pub last_update_check_at: u64,
}

impl fmt::Debug for Settings {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Settings")
            .field("mode", &self.mode)
            .field("base_url", &self.base_url)
            .field("api_key", &if self.api_key.is_empty() { "" } else { "[REDACTED]" })
            .field("has_api_key", &self.has_api_key)
            .field("model", &self.model)
            .field("delete_mode", &self.delete_mode)
            .field("theme", &self.theme)
            .field("language", &self.language)
            .field("minimize_to_tray", &self.minimize_to_tray)
            .finish()
    }
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            mode: "auto".into(),
            base_url: String::new(),
            api_key: String::new(),
            has_api_key: false,
            api_key_hint: String::new(),
            clear_api_key: false,
            model: String::new(),
            reasoning_effort: String::new(),
            delete_mode: default_delete_mode(),
            redact_paths: true,
            scan_big_files: true,
            whitelist: Vec::new(),
            custom_rules: Vec::new(),
            theme: default_theme(),
            language: default_language(),
            minimize_to_tray: true,
            tray_ram_icon: true,
            tray_double_click: default_tray_double_click(),
            auto_trim_ram_cd_mins: default_auto_trim_ram_cd_mins(),
            update_mirror_url: String::new(),
            auto_check_updates: true,
            last_update_check_at: 0,
        }
    }
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AppMeta {
    pub version: String,
    pub just_updated: bool,
    pub install_kind: String,
}

#[derive(Deserialize, Clone, Debug)]
pub struct ChatMsg {
    pub role: String,
    pub content: String,
    #[serde(default)]
    pub images: Vec<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Proposal {
    pub id: String,
    pub name: String,
    pub path: String,
    pub tot: String,
    pub mb: f64,
    pub files: u64,
    pub risk: String,
    pub why: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct UninstallProposal {
    pub app_id: String,
    pub name: String,
    pub publisher: String,
    pub size_text: String,
    pub source: String,
    pub location: String,
    pub can_uninstall: bool,
    #[serde(default)]
    pub uninstall_hint: String,
    pub reason: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ChatReply {
    pub content: String,
    pub tools: Vec<String>,
    pub offline: bool,
    pub model: String,
    #[serde(default)]
    pub provider: String,
    pub proposals: Vec<Proposal>,
    #[serde(default)]
    pub uninstall_proposals: Vec<UninstallProposal>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub focus_drives: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub updated_scan: Option<ScanResult>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub updated_deep_scan: Option<DeepScanResult>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ExtractProposalsResult {
    pub proposals: Vec<Proposal>,
    pub rejected_count: usize,
    #[serde(default)]
    pub rejected_reasons: Vec<String>,
    #[serde(default)]
    pub has_app_root: bool,
    pub message: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ChatStreamEvent {
    pub request_id: String,
    pub kind: String,
    pub text: String,
    pub tool: String,
    pub model: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct JournalEntry {
    pub batch_id: String,
    pub time: u64,
    pub item_id: String,
    pub item_name: String,
    pub cat: String,
    pub files: u64,
    pub bytes: u64,
    #[serde(default)]
    pub skipped: u64,
    pub failed: u64,
    pub elevated: bool,
    #[serde(default)]
    pub delete_mode: String,
    pub sample: Vec<String>,
    #[serde(default)]
    pub failed_sample: Vec<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct JobItem {
    pub id: String,
    pub name: String,
    pub cat: String,
    pub path: String,
    /// 深度清理按时间筛选（天数，0 表示不限），仅对支持的条目生效
    #[serde(default)]
    pub min_age_days: u64,
    /// 用户已在界面主动解锁高风险只读保护项（如游戏资源包 / 虚拟磁盘）
    #[serde(default)]
    pub allow_locked: bool,
}

/// 预览阶段冻结的单个普通文件记录（执行时严格核对唯一身份，绝不重新枚举）
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct FrozenFile {
    pub path: String,
    pub size: u64,
    pub identity: FileIdentity,
    pub item_id: String,
    pub item_name: String,
    pub cat: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct FrozenJob {
    pub plan_id: String,
    pub batch_id: String,
    pub created_at: u64,
    pub delete_mode: String,
    pub needs_admin: bool,
    pub requires_ack: bool,
    #[serde(default)]
    pub whitelist: Vec<String>,
    #[serde(default)]
    pub empty_recycle_bin: bool,
    #[serde(default)]
    pub had_recycle_item: bool,
    #[serde(default)]
    pub recycle_bytes: u64,
    #[serde(default)]
    pub recycle_items: u64,
    #[serde(default)]
    pub files: Vec<FrozenFile>,
    /// 每条清理项对应的空目录回收边界：(prune_root_prefix, allow_remove_root_itself)
    #[serde(default)]
    pub prune_bounds: std::collections::HashMap<String, Vec<(String, bool)>>,
}

/// 清理过程中因占用、受系统保护、回收站上限或临时变动而温和跳过的条目
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SkipEntry {
    pub path: String,
    pub reason: String,
    /// in_use | no_permission | changed | recycle_limit
    pub kind: String,
}

/// 清理实时进度事件
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct CleanProgress {
    /// elevating | recycle | cleaning | locks | done
    pub phase: String,
    #[serde(default)]
    pub item_id: String,
    pub item_name: String,
    #[serde(default)]
    pub item_done_files: u64,
    #[serde(default)]
    pub item_total_files: u64,
    #[serde(default)]
    pub item_freed_bytes: u64,
    #[serde(default)]
    pub completed_ids: Vec<String>,
    pub done_files: u64,
    pub total_files: u64,
    pub freed_bytes: u64,
    pub skipped_files: u64,
    pub current_file: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct JobResult {
    pub batch_id: String,
    pub entries: Vec<JournalEntry>,
    pub deleted_files: u64,
    pub deleted_bytes: u64,
    #[serde(default)]
    pub skipped_in_use: u64,
    #[serde(default)]
    pub skipped_no_permission: u64,
    #[serde(default)]
    pub skipped_changed: u64,
    #[serde(default)]
    pub skipped_recycle_limit: u64,
    #[serde(default)]
    pub cancelled: bool,
    #[serde(default)]
    pub skipped_items: Vec<SkipEntry>,
    pub failed: Vec<(String, String)>,
    pub locked_by: Vec<String>,
    pub elevated: bool,
    pub error: String,
    /// 清理后后端实盘复检同步后的 AI 推荐清单（自动移除与本次清理重合且已清空的推荐项，并更新缩减后的体积）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub synced_proposals: Option<Vec<Proposal>>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct BlockingApp {
    pub id: String,
    pub name: String,
    pub exe_names: Vec<String>,
    pub pid_count: usize,
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct CloseAppsResult {
    pub closed_procs: usize,
    pub denied_count: usize,
    pub freed_bytes: u64,
    pub remaining_exes: Vec<String>,
    pub message: String,
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Plan {
    pub plan_id: String,
    pub delete_mode: String,
    pub files: u64,
    pub bytes: u64,
    pub needs_admin: bool,
    pub requires_ack: bool,
    pub big_count: usize,
    #[serde(default)]
    pub media_count: usize,
    #[serde(default)]
    pub chat_db_count: usize,
    #[serde(default)]
    pub ai_data_count: usize,
    #[serde(default)]
    pub model_cache_count: usize,
    #[serde(default)]
    pub mobile_backup_count: usize,
    #[serde(default)]
    pub locked_unlock_count: usize,
    #[serde(default)]
    pub high_risk_item_ids: Vec<String>,
    #[serde(default)]
    pub running_chat_apps: Vec<String>,
    #[serde(default)]
    pub blocking_apps: Vec<BlockingApp>,
    pub blocked: Vec<(String, String)>,
    pub unsupported: Vec<String>,
    /// 核对时发现磁盘已清空（0 个可清理文件）的条目 ID，供前端平滑移出避免误弹空清理提示
    #[serde(default)]
    pub empty_item_ids: Vec<String>,
}

// ======================= 全盘深度清理 =======================

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct DeepAgeBuckets {
    pub all_bytes: u64,
    pub all_files: u64,
    pub d90_bytes: u64,
    pub d90_files: u64,
    pub d180_bytes: u64,
    pub d180_files: u64,
    pub d365_bytes: u64,
    pub d365_files: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct DeepRootStat {
    pub path: String,
    pub label: String,
    pub bytes: u64,
    pub files: u64,
    pub size_text: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DeepCleanItem {
    pub id: String,
    /// social | browser | media | game | netdisk | dev | big | other_app
    pub group: String,
    pub app_name: String,
    /// cache | chat_media | installer | big_file | protected_db | game_body
    pub kind: String,
    pub drive: String,
    pub name: String,
    pub tot: String,
    pub mb: f64,
    pub files: u64,
    pub risk: String,
    pub path: String,
    #[serde(default)]
    pub roots: Vec<String>,
    #[serde(default)]
    pub root_stats: Vec<DeepRootStat>,
    #[serde(default)]
    pub parent_group: String,
    #[serde(default)]
    pub extensions: Vec<String>,
    #[serde(default)]
    pub base_min_age_days: u64,
    #[serde(default)]
    pub min_age_hours: u64,
    #[serde(default)]
    pub max_depth: usize,
    pub acc: String,
    pub why: String,
    pub read_only: bool,
    pub prefer_recycle: bool,
    #[serde(default)]
    pub guide: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub age_buckets: Option<DeepAgeBuckets>,
    #[serde(default)]
    pub samples: Vec<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DeepDriveSummary {
    pub drive: String,
    pub fs: String,
    pub total_gb: f64,
    pub free_gb: f64,
    pub used_gb: f64,
    pub cleanable_mb: f64,
    pub safe_mb: f64,
    pub media_mb: f64,
    pub big_mb: f64,
    pub protected_db_mb: f64,
    pub item_count: usize,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DeepGroupSummary {
    pub id: String,
    pub name: String,
    pub cleanable_mb: f64,
    pub protected_db_mb: f64,
    pub item_count: usize,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DeepScanResult {
    pub items: Vec<DeepCleanItem>,
    pub drives: Vec<DeepDriveSummary>,
    pub groups: Vec<DeepGroupSummary>,
    pub total_cleanable_mb: f64,
    pub safe_cache_mb: f64,
    pub chat_media_mb: f64,
    pub big_files_mb: f64,
    pub protected_db_mb: f64,
    pub elapsed_ms: u64,
    pub truncated: bool,
}

// ======================= 开机启动项 =======================

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct StartupItem {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub display_name: String,
    #[serde(default)]
    pub exe_path: String,
    #[serde(default)]
    pub icon_data: String,
    /// security | updater | app | orphan
    #[serde(default)]
    pub category: String,
    #[serde(default)]
    pub protected: bool,
    #[serde(default)]
    pub protected_reason: String,
    #[serde(default)]
    pub duplicate: bool,
    pub command: String,
    pub location: String,
    pub scope: String,
    pub kind: String,
    pub enabled: bool,
    pub needs_admin: bool,
    pub target_exists: bool,
    #[serde(default)]
    pub impact_hint: String,
}

// ======================= C 盘空间体检与增长追踪 =======================

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DiagnoseEntry {
    pub name: String,
    pub path: String,
    pub bytes: u64,
    pub size_text: String,
    pub recent_7d_bytes: u64,
    pub recent_30d_bytes: u64,
    #[serde(default)]
    pub delta_bytes: Option<i64>,
    #[serde(default)]
    pub tag: String,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub can_open: bool,
    #[serde(default)]
    pub locked: bool,
    #[serde(default)]
    pub hardlink_note: bool,
    #[serde(default)]
    pub group_id: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DiagnoseGroup {
    pub id: String,
    pub name: String,
    pub summary: String,
    pub bytes: u64,
    pub size_text: String,
    pub share: f64,
    pub recent_30d_bytes: u64,
    #[serde(default)]
    pub delta_bytes: Option<i64>,
    pub items: Vec<DiagnoseEntry>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DiagnoseAction {
    pub id: String,
    pub title: String,
    pub priority_label: String,
    /// high | medium | low
    pub priority: String,
    pub estimate_text: String,
    pub estimate_bytes: u64,
    pub why: String,
    pub steps: Vec<String>,
    /// virtual_memory | system_protection | cleanmgr | storage_sense | installed_apps | nav | open_path | ask_ai | none
    pub action_kind: String,
    pub action_label: String,
    #[serde(default)]
    pub action_target: String,
    #[serde(default)]
    pub command: String,
    #[serde(default)]
    pub command_hint: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotDiffSummary {
    pub baseline_time: u64,
    pub baseline_label: String,
    pub baseline_used_bytes: u64,
    pub used_delta_bytes: i64,
    pub growers: Vec<DiagnoseEntry>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct VirtualMemoryInfo {
    pub auto_managed: bool,
    pub configured_entries: Vec<String>,
    pub active_entries: Vec<String>,
    pub c_pagefile_bytes: u64,
    pub pagefile_on_os_volume: bool,
    pub hiberboot_enabled: bool,
    pub ram_total_mb: u64,
    pub commit_used_mb: u64,
    pub commit_limit_mb: u64,
    pub pending_reboot: bool,
    pub orphan_pagefiles: Vec<(String, u64)>,
    pub alt_drives: Vec<(String, f64)>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DiskDiagnoseResult {
    pub drive: String,
    pub scanned_at: u64,
    pub elapsed_ms: u64,
    pub elevated: bool,
    pub truncated: bool,
    pub total_bytes: u64,
    pub used_bytes: u64,
    pub free_bytes: u64,
    pub accounted_bytes: u64,
    pub other_bytes: u64,
    pub pagefile_bytes: u64,
    pub hiberfil_bytes: u64,
    #[serde(default)]
    pub best_alt_drive: String,
    #[serde(default)]
    pub best_alt_free_gb: f64,
    pub snapshot_count: usize,
    pub shadow_readable: bool,
    #[serde(default)]
    pub virtual_memory: Option<VirtualMemoryInfo>,
    #[serde(default)]
    pub duplicate_driver_bytes: u64,
    #[serde(default)]
    pub duplicate_driver_groups: usize,
    pub caveats: Vec<String>,
    pub groups: Vec<DiagnoseGroup>,
    pub recent_growers: Vec<DiagnoseEntry>,
    #[serde(default)]
    pub vs_prev: Option<SnapshotDiffSummary>,
    #[serde(default)]
    pub vs_first: Option<SnapshotDiffSummary>,
    pub actions: Vec<DiagnoseAction>,
}

// ======================= 内存加速（常驻托盘与进程整理） =======================

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct BoosterConfig {
    pub checked: std::collections::BTreeSet<String>,
    pub whitelist: std::collections::BTreeSet<String>,
    pub trim_memory: bool,
    pub kill_tree: bool,
    pub deep_trim: bool,
}

impl Default for BoosterConfig {
    fn default() -> Self {
        Self {
            checked: std::collections::BTreeSet::new(),
            whitelist: std::collections::BTreeSet::new(),
            trim_memory: true,
            kill_tree: true,
            deep_trim: false,
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct MemStatus {
    pub percent: u32,
    pub total_bytes: u64,
    pub used_bytes: u64,
    pub avail_bytes: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct BoosterGroup {
    pub key: String,
    pub name: String,
    pub window_title: String,
    pub exe_name: String,
    pub path: String,
    /// foreground | tray | background
    pub kind: String,
    #[serde(default)]
    pub icon_data: String,
    pub process_count: usize,
    pub private_bytes: u64,
    #[serde(default)]
    pub working_set_bytes: u64,
    pub size_text: String,
    pub children_names: Vec<String>,
    #[serde(default)]
    pub ports: Vec<u16>,
    pub checked: bool,
    /// 一键整理内存时若自动免打扰，展示简短透明原因（如「正在使用 · 免打扰」「放音中 · 免打扰」）
    #[serde(default)]
    pub trim_exempt_reason: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ListeningPort {
    pub pid: u32,
    /// 十进制字符串传递 64 位 Win32 FILETIME，防止 JS Number 53 位精度截断导致端口校验误拒
    pub created_100ns: String,
    pub port: u16,
    pub protocol: String,
    pub local_addr: String,
    pub scope: String,
    pub name: String,
    pub exe_name: String,
    pub path: String,
    pub parent_name: String,
    #[serde(default)]
    pub icon_data: String,
    pub private_bytes: u64,
    pub size_text: String,
    pub protected: bool,
    #[serde(default)]
    pub protected_reason: String,
    pub whitelisted: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct BoosterSnapshot {
    pub memory: MemStatus,
    pub elevated: bool,
    pub app_count: usize,
    pub bg_count: usize,
    pub bg_group_count: usize,
    pub port_count: usize,
    pub groups: Vec<BoosterGroup>,
    pub ports: Vec<ListeningPort>,
    pub whitelist: Vec<String>,
    pub config: BoosterConfig,
    /// 当前生效的「内存 ≥ 90% 自动释放」冷却时长（分钟：0=关闭 | 5 | 10）
    #[serde(default = "default_auto_trim_ram_cd_mins")]
    pub auto_trim_ram_cd_mins: u32,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct BoostReport {
    pub closed_groups: usize,
    pub closed_procs: usize,
    pub closed_bytes: u64,
    pub retained_groups: usize,
    pub trimmed_procs: usize,
    pub trimmed_bytes: u64,
    pub deep_trimmed: bool,
    pub denied_count: usize,
    pub real_avail_gain: u64,
    pub before_percent: u32,
    pub after_percent: u32,
    pub summary: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckResult {
    pub current_version: String,
    pub latest_version: String,
    pub tag: String,
    pub has_update: bool,
    pub source: String,
    pub source_label: String,
    pub install_kind: String,
    pub file_name: String,
    pub download_url: String,
    pub size_bytes: u64,
    pub sha256: String,
    pub notes: String,
    pub published_at: String,
    pub release_page: String,
    pub fallback_used: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProgress {
    pub phase: String,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub percent: u32,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct UpdateApplyResult {
    pub launched: bool,
    pub should_exit: bool,
    pub saved_path: String,
    pub message: String,
}

// ======================= AI 会话持久化 / 白名单 / 累计统计 =======================

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct PersistedChatMsg {
    pub id: String,
    /// "me" | "ai"
    pub role: String,
    pub content: String,
    #[serde(default)]
    pub tools: Vec<String>,
    #[serde(default)]
    pub model: String,
    /// 仅存轻量图片数量，不将大体积 Base64 正文落盘
    #[serde(default)]
    pub image_count: usize,
    #[serde(default)]
    pub proposals: Vec<Proposal>,
    #[serde(default)]
    pub uninstall_proposals: Vec<UninstallProposal>,
    #[serde(default)]
    pub error: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct AiSessionSnapshot {
    #[serde(default)]
    pub version: u32,
    #[serde(default)]
    pub updated_at: u64,
    #[serde(default)]
    pub messages: Vec<PersistedChatMsg>,
    #[serde(default)]
    pub proposals: Vec<Proposal>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct CleanStats {
    #[serde(default)]
    pub total_bytes: u64,
    #[serde(default)]
    pub total_files: u64,
    #[serde(default)]
    pub total_batches: u64,
    #[serde(default)]
    pub permanent_bytes: u64,
    #[serde(default)]
    pub recycle_bytes: u64,
    #[serde(default)]
    pub first_clean_at: u64,
    #[serde(default)]
    pub last_clean_at: u64,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct WhitelistUpdateResult {
    pub settings: Settings,
    pub added: Vec<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct UninstallLeftover {
    pub id: String,
    pub name: String,
    pub location: String,
    pub uninstall_cmd: String,
    /// "user" | "machine"
    pub scope: String,
    pub location_label: String,
    pub needs_admin: bool,
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct CleanLeftoversResult {
    pub deleted_count: usize,
    pub skipped_admin_count: usize,
    pub failed: Vec<(String, String)>,
    pub remaining: Vec<UninstallLeftover>,
    pub message: String,
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct StartupCleanupResult {
    pub deleted_count: usize,
    pub skipped_admin_count: usize,
    pub failed: Vec<(String, String)>,
    pub message: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AppResidualDir {
    pub id: String,
    pub path: String,
    /// "install_dir" | "appdata_cache" | "program_data"
    pub kind: String,
    pub kind_label: String,
    pub size_bytes: u64,
    pub size_text: String,
    pub files: u64,
    pub reason: String,
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct CleanAppResidualsResult {
    pub deleted_files: u64,
    pub freed_bytes: u64,
    pub removed_dirs: usize,
    pub skipped_count: u64,
    pub failed_count: u64,
    pub delete_mode: String,
    pub message: String,
}
