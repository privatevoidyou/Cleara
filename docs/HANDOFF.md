# Cleara 项目接手与运维指南（Handoff）

> 更新日期：2026-12-25  
> 当前已发版版本：**`v0.8.6`**（已推送 `origin/main` + 标签 `v0.8.6`，通过 GitHub Actions 云端自动构建、单测并发布 Release，客户端直接原地远程更新）  
> 配套路线图：[`docs/ROADMAP.md`](./ROADMAP.md) · 发版命令速查：[`docs/DEPLOY_CLOUDFLARE_GITHUB.md`](./DEPLOY_CLOUDFLARE_GITHUB.md) · 一键发版脚本：[`scripts/release.ps1`](../scripts/release.ps1)

这份文档用于任意新会话或新协作者**零上下文直接接手 Cleara 的开发、安全底线、架构不变量、版本演进路线与远端热更发布**。

---

## 1. 核心产品哲学与用户约定（接手必读！）

1. **核心定位与安全哲学**
   - **「AI 推荐 + 把除 Windows 系统组件与账号凭据外的删除选择权交还用户」**，以**用户信任**为第一原则。
   - **受众定位**：既满足开发者/极客对透明可控与 AI 诊断的挑剔，也面向**普通大众 Windows 用户**（覆盖微信/QQ/剪映/手机整机备份/旧驱动包/重复安装包等高频场景，文案坚持大白话，绝不堆砌开发黑话）。
   - **硬封死（Rust 底层 `exec.rs` 绝对不可突破的红线）**：
     - OS 核心：`C:\Windows`、`Program Files` / `Program Files (x86)` 下 Windows 内置组件、`ProgramData\Microsoft`、`ProgramData\Package Cache`、盘符根与系统顶级目录、`$Recycle.Bin`、`System Volume Information`、`ntuser.dat` / `pagefile.sys` 等核心文件。
     - 凭据与密钥：Windows DPAPI / Vault / Certificates、Cleara 自身配置与安装目录、`.ssh` / `.gnupg` / `.aws` / `.kube` / `.azure` / `.gcloud`、AI 工具登录凭据与主配置文件（`auth.json`/`config.toml`/`credentials.json`/`models.json`/`cc-switch.db` 等）、Telegram `tdata`、聊天全局路由配置（`All Users\config` / `userdatainfo.ini`）、Chromium/Firefox 浏览器核心登录凭据与书签文件（`Login Data`/`Cookies`/`Local State`/`Bookmarks`/`logins.json`/`key4.db` 等）、KeePass `.kdbx`、Bitwarden / 1Password 本地库、`.git-credentials` / `.npmrc` / `.pypirc` / `.netrc` / `gh\hosts.yml`。
   - **把选择权留给用户（绝不硬锁，但绝不自动勾选 + 亮红叹号 `!` 警示 + 强制二次确认）**：
     - 微信/QQ/企微/飞书/钉钉文字聊天数据库、手机电脑端整机备份（iPhone/华为/小米）、Claude Code 项目记忆 / Codex 会话 / Antigravity 任务记录、`~/.cache` / Ollama / LM Studio 大模型权重、游戏核心资源大包、`.vhdx/.vmdk` 虚拟磁盘、含 `.git` 的项目仓库及 AI 提议的未知非缓存目录。
   - **默认删除模式**：全局默认 **`permanent`（彻底删除即时释放空间）**，在 `ConfirmSheet` 确认弹窗内提供一键**仅本次切换为「移入回收站」**（不静默改动全局设置）。

2. **协作与发版偏好**
   - **发版方式（云端构建零本地缓存）**：用户明确要求**「后续的构建都丢到 GitHub 上去做，不要占用本地盘符空间，我直接远程更新」**——**严禁再在本地运行 `cargo build` / `cargo test` / `tauri build` 生成动辄十几 GB 的 `src-tauri/target`**！本地仅做轻量前端检查（`node --check website\app.js`、`npm.cmd run build`、`npm.cmd test`）与版本同步（同步 9 处版本锚点 + `src-tauri/Cargo.lock` 中 `cleara` 版本），然后提交并推送 `origin/main` + `vX.Y.Z` 标签，由 GitHub Actions `.github/workflows/release.yml` 在云端完成 Rust 单测、单文件便携包编译与 GitHub Release 发布（必要时仅下载约 11 MB 的云端成品同步 Cloudflare Pages），用户直接在客户端内远程热更新。
   - **沟通风格**：用户明确要求**不要讨好、保持中肯直白**，始终从真实用户信任与长期留存角度挑刺和提建议。
   - **UI / 动效规范**：
     - 凡新增交互控件、滑块、复杂动效或页面结构重构，**先在 artifact 目录做出可交互 HTML 原型给用户实测挑选**，拍板后再改 `src/`。
     - 动效坚持 120fps `requestAnimationFrame` 阻尼弹簧 + GPU `transform`，禁止拖拽期间反复重建 DOM。
     - 视觉克制高级（用户偏爱 **暖沙纸雾 `Warm Sand`** 与精工质感，反感廉价大蓝条、生硬刻度、标题 Emoji 与开发黑话如 “UAC”、“CLI”、“DPAPI”、“TOCTOU”、“重解析点”）。
   - **零打扰更新提醒原则**：绝不在托盘后台静默轮询或系统弹窗打扰用户；仅在**用户主动打开主界面**（含首次启动显示主窗或从托盘点开主界面触发 `main-shown`）且有新版时，通过顶部可关闭的轻提示条与单次直达 Toast 提醒升级（若用户未点开主界面则完全静默）。
   - **赞赏码放置约束**：赞赏码仅放在 GitHub `README.md` / `README_EN.md`（及客户端关于页默认折叠卡片内），**官网 `website/` 绝不放赞赏码**。
   - **双语维护约束**：自 `v0.7.9` 起全软件与官网均支持 **简体中文 / English**，后续新增任何用户可见文案、提示或后端分类条目，**务必同步补齐中英双语**（`useI18n()` / `tx()` + `src/lib/localizeData.ts`），不要重新引入半中半英。

3. **本地环境与 Git 防坑红线**
   - **Shell 环境**：Windows PowerShell 5.1，**不支持 `&&` / `||`**，串联命令必须用 `; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE };`。
   - **PowerShell 脚本策略**：直接运行 `npm` 会被 `npm.ps1` 执行策略拦截，命令行请统一使用 **`npm.cmd`**（如 `npm.cmd run build`、`npm.cmd test`）与 `npx.cmd`。
   - **Node 单测 ESM 规则**：`npm.cmd test` 使用 `node --experimental-strip-types` 直接跑 `scripts/test-*.ts`，凡被单测直接导入的 `src/lib/*.ts` 内部相对值导入**必须保留 `.ts` 后缀**（`tsconfig.json` 已开启 `allowImportingTsExtensions`）。
   - **GitHub CLI (`gh`) 与工作流推送权限**：本机已安装并授权官方 `gh` CLI（账户 `privatevoidyou`，权限 `repo, workflow, read:org, gist` 且已 `gh auth setup-git`），可直接通过命令行管理 GitHub Releases、查/重跑 Actions、推送 `.github/workflows/*.yml`（无需再去网页手动粘贴）。
   - **未跟踪目录 `promo/`**：仓库根目录存在未跟踪的 `promo/` 目录，提交时**绝不要盲目 `git add -A`**，应使用 `git add -u` 加显式指定的新文件，保持 `promo/` 不进 Git 历史。
   - **发版脚本版本锚点**：`scripts/release.ps1 -BumpVersion` 会正则校验并同步 9 处版本锚点，修改官网或 `storeShared.ts` 时切勿破坏 `id="portable-ver-pill">vX.Y.Z<`、`fallbackVersion || 'X.Y.Z'`、`fallbackVersion: 'X.Y.Z'` 等锚点格式。
   - **本机系统代码页**：开发机开启了 Windows UTF-8 Beta ACP（`CP_ACP = 65001`），因此 `util::decode_windows_bytes` 采用 `UTF-8 -> CP_ACP/CP_OEMCP/CP936 (MB_ERR_INVALID_CHARS)` 严格回退链。

---

## 2. 项目架构与关键模块索引

- **工作目录**：`f:\computer_cleaner`
- **技术栈**：Tauri 2 + Rust (`src-tauri/`) + React 19 + TypeScript + Vite (`src/`)，默认零管理员权限（`asInvoker`），单文件绿色便携版约 **11.3 MB**（含 `http2` + 动态 `system-proxy` + 内嵌赞赏码与完整双语，开启 `opt-level = "z"` + LTO + strip）。
- **线上三源架构**：
  - **官网与当前热更主源（Cloudflare Pages）**：`https://cleara-app.pages.dev`（项目名 `cleara-app`，Account ID `9e3a06857bfe06fd9992d9913c809967`）→ **当前线上版本 `v0.8.5`**（`11,993,600` 字节，SHA-256 `dbfae6d6cc915aa809176d3a06fa1d2e723b8d105150e11cbf7627ab0c3bf955`）。
  - **GitHub 开源主仓**：`https://github.com/privatevoidyou/Cleara`（远程名 `origin`，`main` 与 `v0.8.5` 已同步；`.github/workflows/release.yml` 已上线自动构建并发布 GitHub Releases 附便携包 + `SHA256SUMS.txt` + `latest.json`）。
  - **腾讯 CNB 镜像**：`https://cnb.cool/mitumao/Cleara`（远程名 `cnb`，客户端 `v0.7.11` 已原生接入 CNB 三源直连检测；配置 `$env:CNB_TOKEN` 后可由 `scripts/release.ps1 -PublishCnb` 一键同步 CNB 代码、Release 与 `latest.json` `cnbUrl`）。

### 关键代码与资产索引

| 模块路径 | 核心职责与已落地的安全/架构不变量 |
| :--- | :--- |
| `src-tauri/src/exec.rs` | 逐文件句柄级安全删除引擎（同句柄 `FileIdentity` 二次核验防 TOCTOU）、OS/凭据/浏览器核心/密码库硬红线、`FOFX_RECYCLEONDELETE` 防静默永久删、独占句柄探测精准区分 `recycle_limit` 与 `in_use`、实时 `cancel` 中止、`prune_empty_dirs_after_delete` 内核级 `RemoveDirectoryW` 清理严格为空的叶子目录壳。 |
| `src-tauri/src/job.rs` | 不可变冻结清理计划（`PlanId` + `FrozenFile` + `prune_bounds`）、多线程并发核验与取消、冻结文件反推高影响警示（`high_risk_item_ids`，彻底堵住父目录套壳漏报 `.vhdx`/聊天库/AI 记忆/模型缓存）、就地切换删除模式、执行中可随时 `cancel_clean` 急停。 |
| `src-tauri/src/scan.rs` & `deep/{mod,specs,discovery,tests}.rs` & `mass_rules.rs` | 一键清理 + 全盘四层深度清理（`deep/` 已按 `specs`/`discovery`/`mod` 解耦）；`mass_rules.rs` 独立承载国民大众软件全覆盖规则（iPhone/华为/小米手机备份红叹号警示、NVIDIA/AMD 旧驱动解压包、剪映/CapCut/必剪/达芬奇、WPS/Office/Teams/TIM、豆包/元宝/Kimi、Spotify/酷我/芒果 TV/直播、米哈游/鸣潮/战网/加速器、输入法与远程日志、UWP 商店缓存）及两级厂商目录 + `EBWebView` 通用嗅探；`deep_dup_installers` 识别下载目录重复安装包副本。 |
| `src-tauri/src/chat/{mod,safety,tools,parse,cli,tests}.rs` & `agents.rs` & `ai_session.rs` | 只读 AI 顾问（零写工具）；`chat/` 已按 `safety`/`tools`/`parse`/`cli`/`mod` 解耦；`system_prompt_for_lang` 根据用户界面语言动态切换中文/英文回复；`propose_items` 对 `.cache`/`.ollama`/`.vhdx`/`.git` 仓库及未知非缓存目录强制降级 `caution`；`ai_session.rs` 独立原子持久化最近 40 条对话与当前有效 `proposals`，重启恢复时强制复检。 |
| `src-tauri/src/booster/{mod,ffi,pe_icon,config,process,actions,tests}.rs` | 托盘与主界面内存/端口加速；已按 `ffi`/`pe_icon`/`config`/`process`/`actions` 解耦；统一任务管理器口径的 **Private Working Set**、1:1 互斥父子进程归组、跨全部虚拟桌面 `WM_CLOSE` 且不强杀残留弹窗程序、托盘悬停内存% 每 15 秒轻量刷新并随语言实时切换中英文。 |
| `src-tauri/src/startup.rs` & `leftovers.rs` & `win.rs` & `diagnose.rs` | 启动项 `StartupApproved` 同步开关 + 50+ 大众软件中文名 + 大白话影响说明 `impact_hint` + 失效残留单条/批量彻底清除；`leftovers.rs` 负责一键清理孤儿卸载注册表记录 + 官方卸载后自动追扫精准匹配的磁盘残留目录（`scan_app_residuals`）；C 盘体检支持快照对比与分页文件一键配置。 |
| `src-tauri/src/updater.rs` & `settings.rs` & `journal.rs` & `util.rs` | 多源并发自动更新（GitHub + Cloudflare + CNB 白名单 + 64 位 SHA-256 校验 + 热替换失败回滚）；`SETTINGS_LOCK` 单锁原子持久化（含 `language` / `theme` / 原子加白名单与撤销 / 本机账户加密 API Key）；`util.rs` 提供 `GetUserDefaultUILanguage` / `normalize_language` / `is_english_ui`；`journal.rs` 独立持久维护 `clean_stats.json` 累计释放统计。 |
| `src/lib/{cleanHub,i18n,localizeData,provider,skins,aiModels,aiSession,risk}.ts` | 前端核心纯逻辑层：`cleanHub.ts` 实现渐进合一「空间清理」中心的两阶段去重（第 1 阶段快扫 + 第 2 阶段全盘深挖无缝衔接且不重复计费）与统一勾选汇总；`i18n.ts` 基于 `useSyncExternalStore` 实现零依赖响应式多语言（主窗口 + 托盘悬浮窗同步监听 `language-changed` 事件免重启秒切）；`localizeData.ts` 对后端扫描/深度/启动项/C 盘体检/内存加速/卸载残留/云模型预设提供即时客户端本地化；`src/lib` 关键逻辑由 `scripts/test-core.ts` 与 `scripts/test-effort.ts` 覆盖单测。 |
| `src/state/{store,storeShared,slices/*}.ts` & `src/styles/*.css` & `src/components/settings/*` | 前端全部三大巨石文件已完成架构拆解：`app.css` 拆为 8 个同层叠顺序域样式表；`store.ts` 拆为 `storeShared.ts` + `scan/clean/chat/settings` 4 个 Zustand 切片；`SettingsPage.tsx` 拆为 `settings/` 5 个模块（含通用页语言切换与关于页可展开赞赏卡片）。 |
| `README.md` / `README_EN.md` / `website/*` / `{docs,src}/assets/sponsor-*.jpg` | 开源门面、双语官网与赞赏资产：GitHub 中英双语 README（`docs/assets/` 保留赞赏码）、官网 `website/`（顶部 `中文 / EN` 切换 + 互动演示双语，**不放赞赏码**）、客户端关于页内置轻量化 480px 赞赏码（`src/assets/`，共约 90 KB，默认折叠）。 |

---

## 3. 已完成里程碑速览（`v0.7.2` → `v0.8.5`）

- **`v0.7.2` (`c60c538`)**：核心安全承诺对齐（全局默认 `permanent` + 确认窗秒切回收站 + 高影响数据红叹号分层）、内存加速 1A（Private Working Set + 120fps 弹簧差值）、AI 面板 3A（磁吸拖拽折叠 + `Ctrl+J`）。
- **`v0.7.3` (`6d80902`)**：全代码库 4 路双重自检两批修复（30+ 项前后端/安全/AI CLI 沙箱/官网防 404 修复）。
- **`v0.7.4` (`5d18ebf`)**：信任与安全止血版——AI 风险降级、冻结文件反推红叹号、清理中途急停刹车、`exec.rs` 浏览器凭据与密码库红线、区分回收站超上限与占用、删后清理空目录壳。
- **`v0.7.5` (`ca63ee6`)**：顺手度质变版——AI 对话/推荐本地持久化、行内/右键一键加白名单+撤销、确认窗全量展开与单条移出重算、零 AI 首次自动折叠、回收站后悔药与独立累计释放统计。
- **`v0.7.6` (`307bf14`)**：国民大众全覆盖与卸载残留清理版——开机启动失效残留彻底清除与一键关建议项、孤儿卸载注册表安全移除、`mass_rules.rs` 国民级软件全覆盖及两级厂商/`EBWebView` 通用嗅探。
- **`v0.7.7` (`763df87` / `41287a4`)**：底层架构模块化拆解与一键发版脚本版——Rust 三大巨石模块（`chat/`、`booster/`、`deep/`）与前端三大巨石文件（`app.css`、`store.ts`、`SettingsPage.tsx`）全量解耦；新增 `scripts/release.ps1`。
- **`v0.7.8` (`fc7fb8a`)**：大众体验闭环与「零 AI」普通用户自检版——卸载后自动追扫磁盘残留目录卡片、深度清理重复安装包副本识别、开机启动大白话影响说明、一键清理至深度清理平滑引导、零 AI 点击「问 AI」温和引导。
- **`v0.7.9` (`45e11f1`)**：国际开源门面与软件多语言（i18n）版——重写 `README.md` + 新增 `README_EN.md`（讲清「为什么做 Cleara」并挂微信/支付宝赞赏码）；全软件零依赖中英双语切换（主界面 + 托盘悬浮窗 + 托盘右键菜单/提示 + AI 回复语言 + 后端数据本地化，设置页免重启秒切）；客户端关于页同步加入赞赏码及中英切换；发版脚本线上双直链 SHA-256 校验新增边缘传播重试。
- **`v0.7.10`**：全栈自检质量止血、安全加固与无打扰更新提醒版——
  - **无打扰更新提醒**：取消后台 30 分钟轮询；仅在用户打开主界面（启动展示主窗或从托盘点开触发 `main-shown`）且存在新版时，以顶部可关闭轻提示条 + 单次直达 Toast 提醒，不点开主窗绝不打扰；延长跨源竞速宽限窗口至 `4500ms`，彻底解决 GitHub Releases 落后于 Cloudflare 时新版被掩盖的问题。
  - **前端 P0/P1 修复**：稳定 `useI18n().t` 引用彻底消除开机启动页无限 IPC 循环与卸载残留面板重复中止扫描；重写 `localizeData.ts` 对齐全部真实快速/深度/诊断/端口/确认窗条目（修复 `app_steam` 误译、补齐 45+ 深度项与诊断步骤）；修复清理后嵌套 `ageBuckets`（`d365 ⊆ d180 ⊆ d90 ⊆ all`）统计回写与语言切换并发写 `settings.json` 竞态。
  - **后端安全与引擎加固**：`scan_app_residuals` / `clean_app_residuals` 接入严格设置加载、`validate_delete_mode`、服务端快照绑定、单文件 `FileIdentity` 防 TOCTOU 与活跃同名软件校验；收紧 `chat/safety.rs` 聊天缓存段作用域与 `\nt_qq\` 通配、移除 Codex/Claude 重试时重新放开 MCP、封堵 `<untrusted_disk_snapshot>` 注入；锁定热更新 `install_kind`/`file_name`、修复预发布版号比较与 `IFileOperation` 整批误判 `RecycleLimit`、阻止离线 U 盘 `.lnk` 误判失效启动项；移除官网赞赏码。
  - **体积极致瘦身与 CI 修复**：移除 `blake3` 及未用 `windows` 特性并启用 `opt-level = "z"` + `lto = true` + `strip = true`，单文件便携包降至 **10.9 MB**；修复 `scripts/github-release-workflow.yml` 致命语法与发版/CNB 脚本隐患。
- **`v0.7.11`**：实机验收交互与无代理热更专项打磨版——
  - **无代理更新可靠性升级**：为 `reqwest` 开启 `system-proxy` + `http2` 并改为按需新建客户端（运行中开关系统代理免重启生效）；更新检测升级为 **GitHub + Cloudflare Pages + 腾讯 CNB 直连**三源 `JoinSet` 并发，绝不再因旧源提前返回而漏掉新版本，且失败源完整写入 `cleara.log`。
  - **C 盘虚拟内存迁移交互重构**：将原固定黑/白样式按钮重构为实时高亮的三选一状态卡片（当前已选方案立即点亮并显示 `✓ 当前生效` / `✓ 已写入 · 重启生效`，仅被点击按钮显示 `写入中…`，防止重复点击写入）；记忆当前已配置分区并标绿点，同时清晰展示「当前生效」与「重启后生效」并消除目标盘分页文件误报为“历史废弃”的问题。
  - **开机启动平滑刷新**：手动刷新时原地保留列表、仅刷新按钮显示 `刷新中…`，彻底杜绝列表闪动。
- **`v0.7.12`**：托盘日常高频入口、残留 AI 闭环、C 盘周对比与 SignPath 流水线就绪版——
  - **托盘内存与端口加速全面进化**：新增纯 Rust 32×32 动态实时内存% 托盘图标（`booster/tray_icon.rs`，含绿/琥珀/红三段负载条，仅百分比变化时重绘，设置可开关）；新增原生 Win32 全局快捷键 `Ctrl+Alt+M` 秒开/收起托盘小窗（设置可开关、`Esc` 一键隐藏）；支持直接输入端口号（如 `3000` / `:5173`）跨标签自动切到端口秒杀与快捷定位胶囊。
  - **卸载残留直连 AI & C 盘静默周对比**：`AppResidualCard` 追扫出目录后可直接「交给 AI 逐项核对」（携带全部真实路径与大小）或单行「问 AI」；新增 `maybe_capture_weekly_disk_snapshot`，仅在用户打开主界面且满 7 天无新快照时以 <= 6s 轻量预算静默补录 C 盘基准快照。
  - **性能、大白话文案与 SignPath 准备**：`win::all_chat_app_roots()` 将 5 大聊天软件跨盘探测从 5 次合并为单次遍历；清理界面剩余专业黑话；官网互动演示默认首屏切回「深度清理」对齐零 AI 离线可用定位；`scripts/github-release-workflow.yml` 升级为 `Build（只读） -> SignPath 签名 & 签名后算哈希 -> Publish` 三段式流水线（**107 Rust tests passed, 0 failed, 1 ignored, 0 compiler warnings**）。
- **`v0.8.0`**：渐进合一「空间清理」中心（方案 A）与托盘双击自由定制版——
  - **统一「空间清理」入口（方案 A 落地）**：将左侧「一键清理」与「深度清理」合二为一。点击一次「开始全盘扫描」，第 1 阶段 2 秒出系统缓存与常规垃圾，第 2 阶段自动在同一页面下方无缝补全 C/D/E/F 全盘微信/QQ/飞书、旧安装包、大缓存与大文件；通过纯模块 `src/lib/cleanHub.ts` 自动按路径与 ID 去重（不重复统计、不重复清理），勾选后在顶部一次核对并混合清理全部所选；「C 盘体检」一键跳转平滑衔接渐进扫描。
  - **托盘双击动作自由定制（取代 `Ctrl+Alt+M`）**：移除生硬的全局组合快捷键，改为更顺手的托盘鼠标交互——单击托盘实时内存图标打开加速与端口小窗；双击默认后台静默整理内存（托盘图标亮起翡翠绿光晕反馈 1.8 秒，零弹窗、零关软件），并可在「设置 → 通用」自由切换为「整理内存 / 打开主窗 / 无动作（关闭双击后单击 0ms 瞬开）」，含防连击抖动保护。
  - **测试与质量保障**：新增 `cleanHub` 渐进合并、去重与年龄筛选单测；将 `updater::tests` 固定测试版本升至 `v99.0.0` 防未来升级碰撞；全量 **107 项 Rust 单测 + 全部前端单测全绿、0 编译告警**。
- **`v0.8.1`**：Antigravity（`agy`）本机 AI 助手热修复与聊天气泡修正版——
  - 修复 `run_agy_readonly` 向 `agy --settings` 写入其 schema 不接受的 `"mcpServers"` 字段导致 `unknown setting "mcpServers"` 退出码 1 的回归（`permissions.deny` 的 `"*"` 与 `"mcp(*)"` 已完整禁用全部工具与 MCP，并新增 Rust 单测锁定该结构、本机实测 `agy.exe` 返回 `EXIT=0 / SUCCESS`）。
  - 修复 AI 回复报错时把用户刚发出的提问气泡一并染红的 CSS 样式问题（`.msg.err` 收窄为 `.msg.ai.err`），**108 项 Rust 单测全绿、0 编译告警**。
- **`v0.8.2`**：本机 AI CLI 兼容性加固与「空间清理」渐进合一边界修复版——
  - 修复 Antigravity（如 `Orchestrator` 等不支持 `--effort` 的模型）与 Codex 传入思考强度参数时直接退出报错的隐患：保留全部只读沙箱与 MCP 隔离不变，支持自动去掉 `--effort` / `model_reasoning_effort` 重试；并阻止 Antigravity 专属带档位后缀的 Claude 模型 ID（`claude-*-high` 等）在 `auto` 模式下串到 Claude / Codex。
  - 修复 `v0.8.0` 渐进合一「空间清理」4 处边界问题：清理第 1 阶段时作废未扫完的第 2 阶段旧快照防覆盖、`toggleAllInCat` 排除已去重隐藏项、`TopBar` 仅深度扫描时副标题不留空、`DeepCleanView` 嵌入模式下「清空勾选」仅在实际有勾选项时显示（**108 项 Rust 单测 + 全部前端单测全绿、0 编译告警**）。
- **`v0.8.3`**：内存 ≥ 90% 自动释放（带冷却 CD）与「空间清理 ↔ AI 推荐」重合项实盘同步版——
  - **内存 ≥ 90% 自动释放（带 CD）**：新增后台纯 Rust 轻监测状态机（`booster/auto_trim.rs`），每 15 秒执行单次 `GlobalMemoryStatusEx` 采样；启动 30 秒宽限期后，当内存持续 2 次采样 ≥ 90% 且已过冷却 CD（默认 **5 分钟**，可在「设置 → 通用」与「内存加速 → 高级选项」切换 `关闭 / 5 分钟 CD / 10 分钟 CD`，手动整理也会刷新 CD），自动在后台执行无损闲置内存整理（绝不关闭任何软件，自动豁免前台活跃窗口、音视频放音与白名单，托盘翠绿闪光轻提示、零弹窗打扰）。
  - **AI 推荐与空间清理重合项无感同步**：`run_cleanup` 结束后立即按本次触达目录边界对现存 AI 推荐做实盘复检（已清空的重合目录或空目录壳自动剔除、部分缩减项实时刷新剩余体积并回写 `ai_session.json`，通过 `JobResult.syncedProposals` 权威同步前端）；`ai_session` 启动加载同步过滤空目录壳；`plan_cleanup` 对核对时已为空的条目归入 `emptyItemIds` 供前端静默移出确认窗与列表，彻底消除先清空间再去 AI 推荐弹空提示或快照拒绝报错（**113 项 Rust 单测 + 全部前端单测全绿、0 编译告警**）。
- **`v0.8.4`**：全来源 AI 只读识图打通版——
  - **全来源发图放行**：`providerSupportsImages` 放行全部已连接 AI 来源（Antigravity / Codex / Claude Code / OpenCode / WorkBuddy 及全部 HTTP 网关/云端模型），移除此前对非 Codex 本机 CLI 的硬性禁用。
  - **严格只读沙箱下的多 CLI 看图**：Antigravity CLI 仅在消息含截图时以 `agentMode: ""` + `toolPermission: "request-review"` + 仅限临时空目录 `read_file` 放行看图，继续 `deny` 全部命令、写文件、联网与 MCP（纯文本仍保持 `deny: ["*"]`）；Claude Code / WorkBuddy 走 `--tools ""` 零工具 `stream-json` base64 多模态协议；OpenCode 走零工具 `-f` 附件模式；新增看图流式状态提示与纯文本模型报错引导（**115 项 Rust 单测 + 全部前端单测全绿、0 编译告警**）。
- **`v0.8.5`**：AI 对话单条删除与清理体验打磨版——
  - **单条消息删除 + 撤销**：每条非欢迎/非流式消息（含历史报错气泡、深色提问气泡与纯截图气泡）均提供「删除」按钮并即时同步落盘 `ai_session.json`，误删可点击 Toast 一键「撤销」恢复；重试失败回复时自动移除旧红框与重复提问防堆积。
  - **顶部「清空」升级 + 对比度修复**：将聊天顶栏「清空」升级为带垃圾桶图标的胶囊按钮并支持一键「撤销」全部恢复；修复深色用户提问气泡底部「复制 / 删除」操作按钮文字对比度过低看不清的问题（**115 项 Rust 单测 + 全部前端单测全绿、0 编译告警**）。
- **`v0.8.6`**：AI 顾问指定盘符严格隔离、项目编译缓存智能识别与纯云端构建发版——
  - **指定盘符严格范围约束**：新增中英双语盘符意图识别（`detect_requested_drives`，支持 `F盘` / `D:` / `drive E` 等且防 `app`/`src`/`http:` 误判）；当用户明确排查非 C 盘（如 F 盘）时，跳过 C 盘热点、仅对该盘大目录做二级下钻并显式探测常见编译缓存（`src-tauri\target` / `target` / `node_modules` / `.venv`），过滤快照与后端 `propose_items_scoped` 拦截跨盘路径，绝不夹带 C/D 盘条目。
  - **项目编译缓存识别 + 源码目录防误删**：`is_known_cache_or_temp_path` 识别 Rust/Tauri `src-tauri\target`、`target\debug|release|incremental|deps|build`、`.next\cache`、`.turbo` 等编译缓存（不再误降级为「谨慎」）；`agent_path_allowed` 拦截带工程标识的源码目录（如 `<repo>\src`、`src-tauri\src`），严防误推源码。
  - **「AI 推荐」盘符筛选与新建议置顶**：左侧「AI 推荐」新增多盘符筛选胶囊并按本轮 `focusDrives` 自动聚焦到所问盘符（支持仅清空当前盘符建议、一键勾选/清理严格限定在当前可见盘符内），新推荐置顶展示不被旧 C/D 盘历史建议掩盖。

---

## 4. 下一步演进计划（SignPath.io 代码签名 & 开源门面打磨）

详细条目同步维护在 [`docs/ROADMAP.md`](./ROADMAP.md)：

1. **GitHub Actions 与 SignPath 免费代码签名**
   - 完整零费用操作手册见 [`docs/SIGNPATH_SETUP.md`](./SIGNPATH_SETUP.md)；仓库合规前置文件 [`SECURITY.md`](../SECURITY.md)（含 Code Signing Policy）、[`CODE_OF_CONDUCT.md`](../CODE_OF_CONDUCT.md) 与 `.github/ISSUE_TEMPLATE/`（Bug 反馈 + 软件清理规则提议表单）已全部补齐；`.github/workflows/release.yml` 已在 GitHub Actions 跑绿并发布 `v0.8.0`。
   - 向 `https://signpath.org/apply` 申请免费开源签名通过后，只需用 `gh secret set` 配好 3 个 Secret（`SIGNPATH_API_TOKEN`、`SIGNPATH_ORG_ID`、`SIGNPATH_PROJECT_SLUG`）即可自动启用 Authenticode 签名消除 SmartScreen 蓝屏提示。
2. **GitHub 门面实机截图**
   - 用户实机体验 `v0.8.0` 全新「空间清理」中心与托盘小窗后，挑 1～2 张干净实机截图放进 `docs/assets/` 并嵌入 `README.md` / `README_EN.md` 顶部增强第一眼信任感。

---

## 5. 常用验证与一键发版命令（`scripts/release.ps1`）

```powershell
# 1. 一键审计本地 9 处版本号与 Cloudflare / GitHub / CNB 三源线上状态
powershell -ExecutionPolicy Bypass -File scripts/release.ps1 -AuditOnly

# 2. 单独跑全量质量闸门（注意 PowerShell 5.1 必须用 ; 和 npm.cmd）
node --check website\app.js; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; npm.cmd run build; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; npm.cmd test; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; Push-Location src-tauri; try { cargo test -- --test-threads=1 } finally { Pop-Location }

# 3. 同步版本号 + 全量校验 + 编译打包 release-assets/ & website/releases/latest/
powershell -ExecutionPolicy Bypass -File scripts/release.ps1 -Version 0.8.0 -BumpVersion -NotesFile release-notes.txt

# 4. 推送 Git（⚠️ 严禁 git add -A，保持 promo/ 不进 Git，严禁提交 .github/workflows/）
git add -u; git status -sb

# 5. 一键部署 Cloudflare Pages 并实测双直链 SHA-256（含 6 次边缘传播重试）
#    若配置了 $env:GITHUB_TOKEN / $env:CNB_TOKEN 可同时加 -PublishGitHub -PublishCnb 三源对齐
powershell -ExecutionPolicy Bypass -File scripts/release.ps1 -Version 0.8.0 -SkipChecks -SkipBuild -DeployPages
```

---

## 6. 新开对话框直接粘贴的开场白

新窗口里直接发这一句即可无缝接力：

> 请先阅读 `docs/HANDOFF.md` 和 `docs/ROADMAP.md` 接手上下文。当前已发布并上线 `v0.8.2`（渐进合一「空间清理」中心 + 托盘双击动作自由定制 + 全量本机 AI CLI 兼容加固 + GitHub Actions 自动发版已上线 + SignPath 申请已提交），接下来按优先级推进 **SignPath.io 过审后接入自动签名**、**GitHub 门面实机截图** 或用户的新需求。
