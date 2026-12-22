# Cleara 项目接手与运维指南（Handoff）

> 更新日期：2026-12-22  
> 当前已发版版本：**`v0.7.9`**（已推送 `origin/main` + 标签 `v0.7.9`，并已部署至 Cloudflare Pages `https://cleara-app.pages.dev` 供客户端热更新）  
> 配套路线图：[`docs/ROADMAP.md`](./ROADMAP.md) · 发版命令速查：[`docs/DEPLOY_CLOUDFLARE_GITHUB.md`](./DEPLOY_CLOUDFLARE_GITHUB.md) · 一键发版脚本：[`scripts/release.ps1`](../scripts/release.ps1)

这份文档用于任意新会话或新协作者**零上下文直接接手 Cleara 的开发、安全底线、多版本优化路线与远端热更发布**。

---

## 1. 核心产品哲学与用户约定（接手必读！）

1. **核心定位与安全哲学**
   - **「AI 推荐 + 把除 Windows 系统组件与账号凭据外的删除选择权交还用户」**，以**用户信任**为第一原则。
   - **硬封死（Rust 底层 `exec.rs` 绝对不可突破的红线）**：
     - OS 核心：`C:\Windows`、`Program Files` / `Program Files (x86)` 下 Windows 内置组件、`ProgramData\Microsoft`、`ProgramData\Package Cache`、盘符根与系统顶级目录、`$Recycle.Bin`、`System Volume Information`、`ntuser.dat` / `pagefile.sys` 等核心文件。
     - 凭据与密钥：Windows DPAPI / Vault / Certificates、Cleara 自身配置与安装目录、`.ssh` / `.gnupg` / `.aws` / `.kube` / `.azure` / `.gcloud`、AI 工具登录凭据与主配置文件（`auth.json`/`config.toml`/`credentials.json`/`models.json`/`cc-switch.db` 等）、Telegram `tdata`、聊天全局路由配置（`All Users\config` / `userdatainfo.ini`）、Chromium/Firefox 浏览器核心登录凭据与书签文件（`Login Data`/`Cookies`/`Local State`/`Bookmarks`/`logins.json`/`key4.db` 等）、KeePass `.kdbx`、Bitwarden / 1Password 本地库、`.git-credentials` / `.npmrc` / `.pypirc` / `.netrc` / `gh\hosts.yml`。
   - **把选择权留给用户（绝不硬锁，但绝不自动勾选 + 亮红叹号 `!` 警示 + 强制二次确认）**：
     - 微信/QQ/企微/飞书/钉钉文字聊天数据库、Claude Code 项目记忆 / Codex 会话 / Antigravity 任务记录、`~/.cache` / Ollama / LM Studio 大模型权重、游戏核心资源大包、`.vhdx/.vmdk` 虚拟磁盘、含 `.git` 的项目仓库及 AI 提议的未知非缓存目录。
   - **默认删除模式**：全局默认 **`permanent`（彻底删除即时释放空间）**，在 `ConfirmSheet` 确认弹窗内提供一键**仅本次切换为「移入回收站」**（不静默改动全局设置）。

2. **协作与发版偏好**
   - **发版方式**：用户明确要求**「以后都推送远端，我来自己热更」**——每个版本做完并通过全量测试后，直接编译 Release 便携包、更新 `release-assets/` & `website/releases/latest/`、提交并推送 `origin/main` + 版本标签至 GitHub、部署 Cloudflare Pages (`cleara-app`)，用户通过客户端内热更新体验。
   - **沟通风格**：用户明确要求**不要讨好、保持中肯直白**，始终从真实用户信任与长期留存角度挑刺和提建议。
   - **UI / 动效规范**：
     - 凡新增交互控件、滑块、复杂动效或页面结构重构，**先在 artifact 目录做出可交互 HTML 原型给用户实测挑选**，拍板后再改 `src/`。
     - 动效坚持 120fps `requestAnimationFrame` 阻尼弹簧 + GPU `transform`，禁止拖拽期间反复重建 DOM。
     - 视觉克制高级（用户偏爱 **暖沙纸雾 `Warm Sand`** 与精工质感，反感廉价大蓝条、生硬刻度、标题 Emoji 与开发黑话如 “DPAPI”、“重解析点”）。

3. **本地环境与 Git 防坑红线**
   - **Shell 环境**：Windows PowerShell 5.1，**不支持 `&&` / `||`**，串联命令必须用 `; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE };`。
   - **GitHub OAuth 权限限制**：本机 GitHub 凭据不含 `workflow` scope，**严禁**把 `.github/workflows/` 提交并推往 GitHub（工作流模板保留在 `scripts/github-release-workflow.yml`）。
   - **未跟踪目录 `promo/`**：仓库根目录存在未跟踪的 `promo/` 目录，提交时**绝不要盲目 `git add -A`**，应使用 `git add -u` 加显式指定的新文件，保持 `promo/` 不进 Git 历史。
   - **本机未装 `gh` CLI**：当前 GitHub 仅推送 `main` 与 tag；热更与官网下载均走 Cloudflare Pages 实时提供（`website/app.js` 已修复防 404 兜底）。
   - **本机系统代码页**：开发机开启了 Windows UTF-8 Beta ACP（`CP_ACP = 65001`），因此 `util::decode_windows_bytes` 已采用 `UTF-8 -> CP_ACP/CP_OEMCP/CP936 (MB_ERR_INVALID_CHARS)` 严格回退链。

---

## 2. 项目架构与关键模块索引

- **工作目录**：`f:\computer_cleaner`
- **技术栈**：Tauri 2 + Rust (`src-tauri/`) + React 19 + TypeScript + Vite (`src/`)，默认零管理员权限（`asInvoker`），单文件绿色便携版约 **12.4 MB**。
- **线上三源架构**：
  - **官网与当前热更主源（Cloudflare Pages）**：`https://cleara-app.pages.dev`（项目名 `cleara-app`，Account ID `9e3a06857bfe06fd9992d9913c809967`）→ **当前线上版本 `v0.7.9`**（`13,668,352` 字节，SHA-256 `9e16aec43e3e130a31677fa3568ecb28a1efb7691b43d128dcbc62dda23aca3e`）。
  - **GitHub 开源主仓**：`https://github.com/privatevoidyou/Cleara`（远程名 `origin`，`main` 与 `v0.7.9` 已同步；若配置 `$env:GITHUB_TOKEN` 可由 `scripts/release.ps1 -PublishGitHub` 一键补齐 GitHub Releases 附件，免装 `gh` CLI）。
  - **腾讯 CNB 镜像**：`https://cnb.cool/mitumao/Cleara`（远程名 `cnb`；配置 `$env:CNB_TOKEN` 后可由 `scripts/release.ps1 -PublishCnb` 一键同步 CNB 代码、Release 与 `latest.json` `cnbUrl`）。

### 关键代码索引

| 模块路径 | 核心职责与已落地的安全/架构不变量 |
| :--- | :--- |
| `src-tauri/src/exec.rs` | 逐文件句柄级安全删除引擎（同句柄 `FileIdentity` 二次核验防 TOCTOU）、OS/凭据/浏览器核心/密码库硬红线、`FOFX_RECYCLEONDELETE` 防静默永久删、独占句柄探测精准区分 `recycle_limit` 与 `in_use`、实时 `cancel` 中止、`prune_empty_dirs_after_delete` 内核级 `RemoveDirectoryW` 清理严格为空的叶子目录壳。 |
| `src-tauri/src/job.rs` | 不可变冻结清理计划（`PlanId` + `FrozenFile` + `prune_bounds`）、多线程并发核验与取消、冻结文件反推高影响警示（`high_risk_item_ids`，彻底堵住父目录套壳漏报 `.vhdx`/聊天库/AI 记忆/模型缓存）、就地切换删除模式、执行中可随时 `cancel_clean` 急停。 |
| `src-tauri/src/scan.rs` & `deep/{mod,specs,discovery,tests}.rs` & `mass_rules.rs` | 一键清理 + 全盘四层深度清理（`deep/` 已按规则表 `specs`、通用嗅探与大文件 `discovery`、遍历引擎 `mod` 解耦）；`mass_rules.rs` 独立承载国民大众软件全覆盖规则（iPhone/华为/小米手机备份红叹号警示、NVIDIA/AMD 旧驱动解压包、剪映/CapCut/必剪/达芬奇、WPS/Office/Teams/TIM、豆包/元宝/Kimi、Spotify/酷我/芒果 TV/直播、米哈游/鸣潮/战网/加速器、输入法与远程日志、UWP 商店缓存）及两级厂商目录 + `EBWebView`（WebView2）通用嗅探；已排除 `pnpm\store`、`uv\cache` 与 Spotify 离线歌单自动勾选。 |
| `src-tauri/src/chat/{mod,safety,tools,parse,cli,tests}.rs` & `agents.rs` & `ai_session.rs` | 只读 AI 顾问（零写工具）；`chat/` 已按安全守卫 `safety`、只读工具 `tools`、SSE/CLI 解析 `parse`、本机 CLI 沙箱与 `KillOnCloseJob` 管控 `cli`、主编排 `mod` 解耦；`propose_items` 对 `.cache`/`.ollama`/`.vhdx`/`.git` 仓库及未知非缓存目录强制降级 `caution`；`ai_session.rs` 独立原子持久化最近 40 条对话与当前有效 `proposals`，重启恢复时强制复检 `agent_path_allowed`、存在性、白名单与风险等级。 |
| `src-tauri/src/booster/{mod,ffi,pe_icon,config,process,actions,tests}.rs` | 托盘与主界面内存/端口加速；已按 Win32/NT FFI 与保护表 `ffi`、PE 描述与原生图标 PNG 编码 `pe_icon`、配置读写 `config`、进程/窗口/端口枚举归组 `process`、瘦身与温和关闭动作 `actions` 解耦；统一任务管理器口径的 **Private Working Set**、1:1 互斥父子进程归组、跨全部虚拟桌面 `WM_CLOSE` 且不强杀残留弹窗程序、托盘悬停内存% 每 15 秒轻量刷新。 |
| `src-tauri/src/updater.rs` | 多源自动更新（GitHub + Cloudflare + CNB 白名单）、同版本优先国内镜像、禁重定向探测 + 强制校验已缓存更新清单参数、64 位 SHA-256 校验、原地热替换失败自动 `old_bak -> cur_exe` 回滚。 |
| `src-tauri/src/settings.rs` & `journal.rs` & `util.rs` | `SETTINGS_LOCK` 单锁原子持久化（含 `add_whitelist_paths`/`remove_whitelist_paths` 原子加白名单与撤销）、配置损坏 fail-closed、本机账户加密 API Key 且保留不可解密密文防误清空；`journal.rs` 同步维护独立 `clean_stats.json` 累计释放统计（日志裁剪/清空不丢总量）；UTF-8 字符边界安全脱敏、过滤 `subst` 虚拟盘、OneDrive 同步根 `canonical_key` 兜底。 |
| `src-tauri/src/startup.rs` & `leftovers.rs` & `win.rs` & `diagnose.rs` | 启动项 `StartupApproved` 同步开关 + 50+ 大众软件中文名 + 失效残留单条/批量彻底清除（含离线移动盘防误删与核心项保护）；`leftovers.rs` 严格核验并清理已卸载软件孤儿注册表安装记录；官方卸载区分静默卸载与交互向导；C 盘体检区分禁用分页文件与自动托管并支持快照对比。 |
| `src/state/{store,storeShared,slices/*}.ts` & `src/styles/{app,layout,clean,chat,settings,diagnose,booster,deep,motion}.css` & `src/components/settings/*` | 前端全部三大巨石文件已完成架构拆解：`app.css` 拆为 8 个同层叠顺序域样式表（入口仅 9 行）；`store.ts`（118 行）拆为 `storeShared.ts` + `scan/clean/chat/settings` 4 个 Zustand 切片；`SettingsPage.tsx`（474 行）拆为 `settings/{shared,AppearanceTab,AgentTab,CleanSafetyTabs,SystemAboutTabs}`，状态内聚按需加载；`vite.config.ts` 自动注入 `__APP_VERSION__`。 |

---

## 3. 已完成里程碑速览（`v0.7.2` → `v0.7.9`）

- **`v0.7.2` (`c60c538`)**：核心安全承诺对齐（全局默认 `permanent` + 确认窗秒切回收站 + 聊天库/AI 记忆/模型权重/虚拟磁盘红叹号分层）、内存加速 1A（Private Working Set 真实统计 + 120fps 弹簧行内 `-MB` 差值）、AI 面板 3A（磁吸拖拽折叠 + `Ctrl+J` + 边缘呼出把手）。
- **`v0.7.3` (`6d80902`)**：全代码库 4 路双重自检两批修复（30+ 项前后端/系统/安全/AI CLI 沙箱/官网防 404 修复）、修复深度清理超长应用标签挤压文件名与右侧徽章重叠问题、同步 [README.md](file:///f:/computer_cleaner/README.md) 与官网文案。
- **`v0.7.4` (`5d18ebf`)**：信任与安全止血版——6 大安全机制全部落地并新增 4 组回归单测。
- **`v0.7.5` (`ca63ee6`)**：顺手度质变版——AI 对话/推荐本地持久化（`ai_session.rs`）、行内/右键一键白名单+撤销、确认窗全量展开与单条移出重算、无本机 AI 首次自动折叠、回收站后悔药与独立累计释放统计（`clean_stats.json`）、托盘悬停刷新与黑话清理。
- **`v0.7.6` (`307bf14`)**：国民大众全覆盖与卸载残留清理版——新增 `leftovers.rs` / `mass_rules.rs` / `LeftoversPanel.tsx`，实现开机启动失效残留彻底清除与一键关闭建议项、一键清理孤儿卸载记录安全移除、国民级大众软件全收录及两级厂商/`EBWebView` 通用嗅探升级。
- **`v0.7.7` (`763df87` / `41287a4`)**：底层架构模块化拆解与一键发版脚本版——完成 Rust 三大巨石模块（`chat/`、`booster/`、`deep/`）与前端三大巨石文件（`app.css` → 8 域样式表、`store.ts` → 4 切片、`SettingsPage.tsx` → `settings/` 5 模块）全量拆分，新增 `scripts/release.ps1`（同步双别名便携包 + 不可变 URL + 线上双直链 SHA-256 实测）。
- **`v0.7.8` (`fc7fb8a`)**：大众体验闭环与「零 AI」普通用户自检版——新增卸载后自动追扫磁盘残留目录与一键移入回收站清理卡片（`leftovers.rs` + `AppResidualCard.tsx`）、深度清理重复下载安装包副本专项识别（`deep_dup_installers`）、开机启动项大白话「关掉会怎样」影响说明（`impact_hint`）、一键清理至深度清理平滑引导、以及零 AI 用户点击「问 AI」防报错温和引导。
- **`v0.7.9`**：国际开源门面与软件多语言（i18n）版——重写 `README.md` + 新增 `README_EN.md` 讲清「为什么做 Cleara」并配微信/支付宝赞赏码；新增全软件零依赖中英双语切换（`src/lib/i18n.ts` + `src/lib/localizeData.ts` + Rust `GetUserDefaultUILanguage` / 托盘菜单实时重建 / AI 回复语言同步，支持主窗口与托盘悬浮窗免重启秒切）；在设置「关于」与官网 `website/` 同步加入赞赏码与中英切换；发版脚本线上 SHA-256 校验新增边缘节点重试（全量验证：**104 Rust tests passed, 0 failed, 1 ignored, 0 compiler warnings**）。

---

## 4. 下一步演进计划（SignPath.io 代码签名 → `v0.8.0`）

详细清单同步维护在 [`docs/ROADMAP.md`](./ROADMAP.md)：
1. **本机实测验收 + 启动 SignPath.io 免费开源代码签名申请**：在 `v0.8.0` 对外宣发前彻底解决无签名 EXE 的 Windows SmartScreen 蓝屏拦截墙（如希望 GitHub 介绍页加 1–2 张亮眼实机截图，把截图放入 `docs/assets/` 并挂进 `README.md` / `README_EN.md` 即可）。
2. **下一功能大版本：`v0.8.0` — 日常留存与生态签名版**（涉及首页结构重构、托盘动态图标/快捷呼出等较大 UI 改动前，务必先在 artifact 目录出可交互 HTML 原型给用户确认）。

---

## 5. 常用验证与一键发版命令（`scripts/release.ps1`）

```powershell
# 1. 一键审计本地 9 处版本号与 Cloudflare / GitHub / CNB 三源线上状态
powershell -ExecutionPolicy Bypass -File scripts/release.ps1 -AuditOnly

# 2. 同步版本号 + 全量前后端测试 + 编译打包 release-assets/ & website/releases/latest/
powershell -ExecutionPolicy Bypass -File scripts/release.ps1 -Version 0.7.8 -BumpVersion -NotesFile release-notes.txt

# 3. 推送 Git（⚠️ 严禁 git add -A，保持 promo/ 不进 Git，严禁提交 .github/workflows/）
git add -u; git status -sb

# 4. 一键部署 Cloudflare Pages（若配置 $env:GITHUB_TOKEN / $env:CNB_TOKEN 可同时加 -PublishGitHub -PublishCnb 三源对齐）
powershell -ExecutionPolicy Bypass -File scripts/release.ps1 -Version 0.7.8 -SkipChecks -SkipBuild -DeployPages
```

---

## 6. 新开对话框直接粘贴的开场白

新窗口里直接发这一句即可无缝接力：

> 请先阅读 `docs/HANDOFF.md` 和 `docs/ROADMAP.md` 接手上下文。当前已完成 `v0.7.9`（GitHub 双语门面 + 赞赏码 + 软件/官网全量中英双语），接下来我们准备 **SignPath 开源代码签名接入与 `v0.8.0` 规划/原型设计**。
