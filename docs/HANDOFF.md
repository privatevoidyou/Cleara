# Cleara 项目接手与运维指南（Handoff）

> 更新日期：2026-12-22  
> 当前已发版版本：**`v0.7.4`**（Commit `5d18ebf`，已推送 `origin/main` + 标签 `v0.7.4`，并已部署至 Cloudflare Pages `https://cleara-app.pages.dev` 供客户端热更新）  
> 配套路线图：[`docs/ROADMAP.md`](./ROADMAP.md) · 发版命令速查：[`docs/DEPLOY_CLOUDFLARE_GITHUB.md`](./DEPLOY_CLOUDFLARE_GITHUB.md)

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
  - **官网与当前热更主源（Cloudflare Pages）**：`https://cleara-app.pages.dev`（项目名 `cleara-app`，Account ID `9e3a06857bfe06fd9992d9913c809967`）→ **当前线上版本 `v0.7.4`**（`13,043,200` 字节，SHA-256 `b838cb8681295cd2757041a00fe3cda5e41741694500d8b6972626d250716f3a`）。
  - **GitHub 开源主仓**：`https://github.com/privatevoidyou/Cleara`（远程名 `origin`，`main` 与 `v0.7.4` 已同步；GitHub Releases 附件停留在 `v0.7.0`，官网备用链指向 `/releases/latest` 避免 404）。
  - **腾讯 CNB 镜像**：`https://cnb.cool/mitumao/Cleara`（远程名 `cnb`，停留在 `v0.7.0`；`website/app.js` 仅当 `latest.json` 显式带 `portable.cnbUrl` 时才切 CNB；`scripts/publish-cnb.ps1` 已改为先匿名校验 MZ 再改 `website/` 并通过 `GIT_CONFIG_*` 环境变量传凭据）。

### 关键代码索引

| 模块路径 | 核心职责与已落地的安全/架构不变量 |
| :--- | :--- |
| `src-tauri/src/exec.rs` | 逐文件句柄级安全删除引擎（同句柄 `FileIdentity` 二次核验防 TOCTOU）、OS/凭据/浏览器核心/密码库硬红线、`FOFX_RECYCLEONDELETE` 防静默永久删、独占句柄探测精准区分 `recycle_limit` 与 `in_use`、实时 `cancel` 中止、`prune_empty_dirs_after_delete` 内核级 `RemoveDirectoryW` 清理严格为空的叶子目录壳。 |
| `src-tauri/src/job.rs` | 不可变冻结清理计划（`PlanId` + `FrozenFile` + `prune_bounds`）、多线程并发核验与取消、冻结文件反推高影响警示（`high_risk_item_ids`，彻底堵住父目录套壳漏报 `.vhdx`/聊天库/AI 记忆/模型缓存）、就地切换删除模式、执行中可随时 `cancel_clean` 急停。 |
| `src-tauri/src/scan.rs` & `deep.rs` | 一键清理 + 全盘四层深度清理（`recompute_deep_summaries`）；已排除 `pnpm\store` 与 `uv\cache` 硬链接仓；自定义规则拦截 `%USERPROFILE%\*`/`AppData\*` 越界通配；通用 Electron 扫描做指纹校验且默认不勾选；一键大文件排除 `AppData`、已装应用目录与禁止区；深度清理应用徽章已精简并在 `why` 保留完整覆盖名单供搜索。 |
| `src-tauri/src/chat.rs` & `agents.rs` | 只读 AI 顾问（零写工具）；5 家本机 CLI（Antigravity / Codex / Claude / OpenCode / WorkBuddy）严格只读 + 禁 MCP 沙箱 + `KillOnCloseJob` 子进程树清理 + GBK/UTF-8 混合解码 + `tokio::select!` 80ms 实时取消；`propose_items` 对 `.cache`/`.ollama`/`.vhdx`/`.git` 仓库及未知非缓存目录强制降级 `caution`。 |
| `src-tauri/src/booster.rs` | 托盘与主界面内存/端口加速；统一任务管理器口径的 **Private Working Set**（对齐 64 位 `NtQuerySystemInformation`）、1:1 互斥父子进程归组（隔离多产品大厂与共享工具目录）、跨全部 Windows 虚拟桌面 `WM_CLOSE` 且不强杀残留弹窗程序、整理后 120fps 弹簧滚落 `-MB` 差值胶囊与退潮残影。 |
| `src-tauri/src/updater.rs` | 多源自动更新（GitHub + Cloudflare + CNB 白名单）、同版本优先国内镜像、禁重定向探测 + 强制校验已缓存更新清单参数、64 位 SHA-256 校验、原地热替换失败自动 `old_bak -> cur_exe` 回滚。 |
| `src-tauri/src/settings.rs` & `util.rs` | `SETTINGS_LOCK` 单锁原子持久化、配置损坏 fail-closed、DPAPI 加密 API Key 且保留不可解密密文防误清空、UTF-8 字符边界安全脱敏（兼容中文用户名）、过滤 `subst` 虚拟盘、OneDrive 同步根 `canonical_key` 兜底。 |
| `src-tauri/src/startup.rs` & `win.rs` & `diagnose.rs` | 启动项 `StartupApproved` 同步开关（兼容 `.lnk` 目标与无引号带空格已卸载路径）；官方卸载区分静默卸载 `QuietUninstallString` 与交互向导；C 盘体检区分禁用分页文件与自动托管并支持快照对比。 |
| `src/state/store.ts` & `src/components/*` | Zustand 全局状态（带 `planSeq`/`modelSeq` 防并发竞态）、可磁吸折叠与 `Ctrl+J` 快捷键 AI 侧栏、流式 Markdown 代码块/复制/重试、深度清理行严格裁剪防重叠与盾牌点击展开、确认窗 `ConfirmSheet` 实时关占用应用重算、顶部与深度清理「停止清理」急停按钮。 |

---

## 3. 已完成里程碑速览（`v0.7.2` → `v0.7.4`）

- **`v0.7.2` (`c60c538`)**：核心安全承诺对齐（全局默认 `permanent` + 确认窗秒切回收站 + 聊天库/AI 记忆/模型权重/虚拟磁盘红叹号分层）、内存加速 1A（Private Working Set 真实统计 + 120fps 弹簧行内 `-MB` 差值）、AI 面板 3A（磁吸拖拽折叠 + `Ctrl+J` + 边缘呼出把手）。
- **`v0.7.3` (`6d80902`)**：全代码库 4 路双重自检两批修复（30+ 项前后端/系统/安全/AI CLI 沙箱/官网防 404 修复）、修复深度清理超长应用标签挤压文件名与右侧徽章重叠问题、同步 [README.md](file:///f:/computer_cleaner/README.md) 与官网文案。
- **`v0.7.4` (`5d18ebf`)**：信任与安全止血版——6 大安全机制全部落地并新增 4 组回归单测（当前全量验证：**92 Rust tests passed, 0 failed, 1 ignored, 0 compiler warnings**；前端 `tsc -b && vite build` + `npm test` 全部通过）。

---

## 4. 下一步演进计划（按用户确认的优先级逐版推进）

详细清单同步维护在 [`docs/ROADMAP.md`](./ROADMAP.md)。接下来直接按顺序推进 **`v0.7.5`**，完成后发远端供用户热更，再进入 **`v0.8.0`**：

### 下一版：`v0.7.5` — 顺手度质变版（下一会话直接从这里开工！）

1. **AI 推荐与聊天记录本地持久化**
   - **现状痛点**：目前 `state.proposals`（Rust 内存）与前端 `chat` 均未持久化，一旦按需提权重启、热更新或隔天打开，AI 排查出的几十条推荐与对话全丢。
   - **实现思路**：在 `%APPDATA%\cleaner\`（与 `settings.json` / `journal.jsonl` 同目录，做重解析点校验 + 原子写入 + 上限裁剪，例如最多保留最近 40 条对话与当前有效 `proposals`，并在加载时复检 `agent_path_allowed` 且剔除已不存在路径，图片仅存轻量元信息或限制体积防膨胀）；清空聊天/清空建议同步落盘。
2. **行内一键「不再提示（加入白名单）」**
   - **现状痛点**：用户想永久忽略某个目录，现在得复制路径再去「设置 → 清理与安全」手动粘贴。
   - **实现思路**：在 `DeepCleanView.tsx`、`Main.tsx`（一键清理与 AI 推荐）的展开详情栏与右键菜单新增「不再提示（加入白名单）」按钮；调用后端新增的原子白名单追加命令（或 `save_settings` 合并去重），立即把该条目从当前扫描/深度扫描/AI 推荐视图移除并给出可撤销 Toast。
3. **确认弹窗 `ConfirmSheet` 支持展开全量条目与临门一脚剔除**
   - **现状痛点**：[ConfirmSheet.tsx](file:///f:/computer_cleaner/src/components/ConfirmSheet.tsx#L230-L265) 写死 `.slice(0, 8)`，一次清理 20+ 条 AI 建议时后面全被截断，且发现某一条不想删时必须关窗回去重找。
   - **实现思路**：提供「展开全部 N 项 / 收起」按钮，并为每条提供小 `×`「本次移除」按钮——点移除后用剩余 `pendingQueuedItems` 原地重新冻结计划（只剩 0 项时自动关闭确认窗），同时同步取消对应列表勾选。
4. **首次无本机 AI 时默认折叠右侧 AI 栏**
   - **现状痛点**：80% 没装 Claude/Codex/Antigravity/Ollama 的普通用户打开时，右侧 380px 是一块大“未连接”空白区，还挤窄主列表。
   - **实现思路**：区分“用户主动展开/折叠过（`localStorage` 已有显式偏好）”与“首次未设置”；首次初始化 `detectAgents()` 完毕后，若 `resolveActiveProvider` 显示 `!connected` 且用户未手动展开过，则自动温和折叠右侧 AI 栏（保留右侧边缘清爽「AI 助手」呼出把手）；一旦探测到本机可用 AI 或用户点击任意「问 AI」，立即自动展开。
5. **清理记录后悔药与累计释放统计**
   - **实现思路**：在清理完成横幅与「设置 → 清理记录」里，对于 `deleteMode === 'recycle'` 的批次直接提供「打开回收站还原」按钮；基于 `journal.jsonl` 汇总累计已释放空间（或在 `settings`/轻元数据中累计持久计数，避免日志 600 条裁剪后丢失总量），在合适位置克制呈现。

### 后续版：`v0.8.0` — 日常留存与生态签名版

> 注：涉及首页结构重构、托盘动态图标/快捷呼出、卸载残留扫描等较大 UI 改动，开工前**务必先按约定在 artifact 目录出可交互 HTML 原型给用户确认**！

1. **统一「首页 / 快速清理 / 全盘深度清理」定位**：解决“一键清理 734 MB vs 深度清理 33 GB”的第一眼割裂，打造打开即有掌控感的首屏仪表盘或统一纯缓存引擎。
2. **托盘内存与端口小窗高频日常化**：动态绘制实时内存占用%托盘图标（绿/橙/红状态）、可选全局快捷键（如 `Ctrl+Alt+M` 呼出小窗）、顶部搜索框支持跨软件/端口号（如 `3000`/`5173`/`8080`）直接搜出并一键结束占用端口。
3. **卸载后自动扫残留 → 交由 AI 顾问判断**：官方卸载完成后自动扫描原 `InstallLocation` / `AppData` / `ProgramData` 关联残留目录，推入清单或直接交给只读 AI 评估可删性。
4. **C 盘“谁在悄悄吃空间”静默周对比**：利用现有 `diagnose.rs` 快照机制，在启动/清理后静默留存轻量快照，自动呈现近 7 天/30 天新增占用 Top 目录。
5. **开源代码签名（SignPath.io）**：面向 MIT 开源项目申请免费 Authenticode 代码签名证书，接入 GitHub Actions 自动签名，彻底消除新用户下载触发 Windows SmartScreen 蓝屏拦截。

---

## 5. 常用验证与远端热更发版命令

```powershell
# 1. 全量本地验证（每次改完必跑，保证 0 报错 0 警告）
node --check website/app.js; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; npm.cmd run build; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; npm.cmd test; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; Set-Location src-tauri; cargo test -- --test-threads=1; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; Set-Location ..

# 2. 编译单文件 Release 便携版
npm.cmd run tauri build -- --no-bundle

# 3. 同步版本号需检查这 8 处：
#    package.json / package-lock.json / src-tauri/Cargo.toml / src-tauri/tauri.conf.json
#    src/state/store.ts (3 处 fallback) / website/index.html / website/download-config.js / website/app.js

# 4. 生成 release-assets/ 与 website/releases/latest/ 并推送 GitHub + 部署 Cloudflare Pages（详见 docs/DEPLOY_CLOUDFLARE_GITHUB.md）
#    ⚠️ 注意用 git add -u（不要把未跟踪的 promo/ 提交进去），严禁提交 .github/workflows/
npx.cmd wrangler pages deploy website --project-name cleara-app --branch main --commit-dirty=true

# 5. 部署后核验线上热更接口
Invoke-RestMethod -Uri 'https://cleara-app.pages.dev/releases/latest/latest.json'
```

---

## 6. 新开对话框直接粘贴的开场白

新窗口里直接发这一句即可无缝接力：

> 请先阅读 `docs/HANDOFF.md` 和 `docs/ROADMAP.md` 接手上下文。当前已是 `v0.7.4`，我们继续按路线图做 **`v0.7.5`（顺手度质变版）**，做完测试通过后直接推远端和 Cloudflare Pages 让我热更。
