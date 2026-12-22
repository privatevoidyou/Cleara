<p align="center">
  <img src="src-tauri/icons/128x128@2x.png" width="84" alt="Cleara logo" />
</p>

<h1 align="center">Cleara</h1>

<p align="center">
  <b>全盘深度清理 × 零管理员安全底线 × 只读 AI 深度排查 × 常驻托盘内存加速</b><br/>
  免费开源、零广告的 Windows 10/11 全盘软件缓存清理、C 盘体检、软件官方卸载与托盘内存/端口加速工具
</p>

<p align="center">
  <sub>Tauri 2 · Rust · React 19 · TypeScript · 原生 Win32 API · 单文件免安装便携版 · 默认零管理员权限启动 · 绝不删 C:\Windows</sub>
</p>

<p align="center">
  <a href="https://cleara-app.pages.dev"><b>官方网站直下（Cloudflare Pages）</b></a> ·
  <a href="https://github.com/privatevoidyou/Cleara/releases"><b>GitHub Releases 下载</b></a>
</p>

---

## 核心安全底线：绝不把用户的电脑或聊天记录搞崩

- **默认零管理员权限运行（`asInvoker`）**：双击即开，不弹吓人的 UAC 管理员警告；仅在「开机启动项（系统级）」「C 盘虚拟内存 / 休眠管理」或「内存深度回收 Standby List」等系统维护场景提供可选的「按需提权」入口；即使处于管理员态，文件删除引擎依然死守同样严格的系统红线。
- **精准硬封死 OS 与凭证红线（不把用户当傻瓜）**：后端删除引擎 [exec.rs](./src-tauri/src/exec.rs) 写死系统与安全红线——绝对禁止删除 `C:\Windows`、`Program Files` / `Program Files (x86)` 下的 Windows 内置系统组件、`ProgramData\Microsoft` 与 `ProgramData\Package Cache`、Windows 凭证库（DPAPI）、`.ssh` / `.gnupg` / `.aws` / `.kube`、AI 工具登录态配置文件（`auth.json`、`config.toml`、`credentials.json`、`models.json`）、Telegram `tdata` 密钥目录、聊天全局路由配置以及个人库根目录本身；同时**把除系统与凭证外的删除选择权交还用户**——清晰标明「是什么、删了有什么后果」，交由用户勾选并二次确认后删除（或一键临时切换为移入回收站）。
- **高影响个人数据红叹号警示（绝不自动勾选）**：微信（`Msg` / `db_storage`）、QQ / QQNT（`nt_db` / `Msg3.0.db`）、企业微信、飞书的文字聊天数据库，Claude Code 项目记忆 / Codex 会话 / Antigravity 任务记录、`~/.cache` 本地大模型权重以及游戏本体大包 / `.vhdx` 虚拟磁盘，均**默认不勾选且绝不并入「一键勾选建议清理」或「全选聊天媒体」**；勾选或确认清理时会亮起**红色感叹号（`!`）高影响警示**并要求强制二次知情确认。
- **句柄级防误删执行与随时急停**：清理前冻结每个文件唯一 `FileIdentity`，按冻结出的实际文件反推高影响红叹号，删除时同句柄二次核验消除 TOCTOU 窗口；清理过程支持随时点击**「停止清理」**立刻刹车，正在占用的文件与超回收站上限文件均精准区分并安全跳过，删后自动安全清理严格为空的叶子目录壳。

---

## 全新「深度清理」（全盘符 × 四层安全分区 × 多账号拆分 × 高影响红叹号把关）

- **不止 C 盘，全盘符扫描与四层清晰分区**：自动遍历本机 `C:` / `D:` / `E:` / `F:` 全部固定磁盘，按 **🟢 安全与建议缓存 / 🟡 聊天媒体与 AI 记录 / 🟠 全盘大文件（按文件夹归组） / 🔒 聊天数据库、模型权重与游戏大包（默认锁定 / 红叹号警示）** 四区展示，并提供**「一键勾选建议清理」**（仅勾选纯可重建缓存，绝不误选 `~/.cache` 模型权重或聊天/AI 个人数据）。
- **覆盖市面主流软件 + 通用 Electron 缓存自动嗅探**：
  - **社交与办公**：跨盘自动探测微信（v3/v4）、QQ / QQNT、飞书、企业微信、钉钉（多账号自动独立拆分，展示各目录实测大小与 Top 5 最大文件样本）、Discord、Slack、腾讯会议、WPS、Office
  - **主流浏览器**：Edge、Chrome、Firefox、Brave、360 极速/安全、QQ 浏览器、Opera、Vivaldi、搜狗（仅纯缓存，不碰密码/Cookie/书签）
  - **影音与创作**：剪映、Adobe Premiere/AE/PS 媒体缓存、B 站、抖音、网易云、QQ 音乐、酷狗、汽水音乐、爱奇艺、腾讯视频、优酷、Figma、OBS
  - **游戏与显卡**：Steam 全盘库、Epic、WeGame、战网、Riot、EA、Ubisoft、米哈游启动器缓存与 NVIDIA/AMD/Intel/DX 着色器
  - **网盘与开发**：百度/夸克/阿里云盘、迅雷、30 天前旧安装包（`.exe/.msi/.iso`）、VS Code / Cursor / Windsurf / Trae / JetBrains / npm / yarn / bun / pip / Go / NuGet / Cargo 缓存（自动排除 `pnpm` / `uv` 硬链接主仓）+ 自动识别其他桌面应用 Electron/Chromium 缓存
  - **全盘大文件（按目录折叠归组 + 游戏大包默认锁定）**：跨全部固定盘符将 ≥ 200 MB 大文件按所属文件夹折叠归组；自动识别穿越火线 `.rez`、英雄联盟 `.wad.client`、Unreal `.pak/.ucas`、Unity 资源及虚拟机/WSL `.vhdx/.vmdk` 镜像并默认锁定保护（如需清理须手动解锁，且解锁后仅删除命中的具体大资源文件，绝不误伤同目录其他文件）
- **聊天媒体与 AI 记录分层**：微信/QQ/飞书的图片、视频、接收文件与朋友圈缓存，以及 Claude Code / Codex / Antigravity 会话记忆均默认**绝不勾选**（AI 记录独立分区，不会被「全选聊天媒体」误扫），支持 **全部 / 90 天前 / 180 天前 / 1 年前** 实时按时间筛选；全局默认彻底删除以即时释放空间，并在确认弹窗内提供一键临时切换**「改用移入回收站（可后悔找回）」**（也可在设置中设为默认）。

---

## 零成本双源分发与原地自动更新（GitHub Releases + Cloudflare Pages）

- **单文件绿色便携版**：体积约 **12 MB**，双击即开、免安装、零 UAC 弹窗。
- **多源自动更新 + 原地热替换**：内置 [`updater.rs`](./src-tauri/src/updater.rs) 多源更新器，同时探测 GitHub Releases 与官方国内镜像（Cloudflare Pages / CNB），同版本优先走国内镜像高速下载，任一通道受限时自动无缝回落；强制 64 位 SHA-256 边下边校验，通过后自动完成便携版原地无缝替换与重启。
- **云端自动化构建**：附带完整发布工作流模板 [`scripts/github-release-workflow.yml`](./scripts/github-release-workflow.yml)，静态官网 [`website/`](./website/) 已部署于 [https://cleara-app.pages.dev](https://cleara-app.pages.dev)，完整维护指南见 [`docs/DEPLOY_CLOUDFLARE_GITHUB.md`](./docs/DEPLOY_CLOUDFLARE_GITHUB.md)。

---

## 为什么做 Cleara：传统清理工具的死角，交给「AI 安全注入闭环」

传统的清理工具（靠写死规则列表）有两个顽疾：**要么扫不全**（面对各种陌生软件残留、隐藏点目录、浏览器上百个旧站点数据库束手无策），**要么不敢清**（用户对着一堆英文文件夹完全不知道删了会不会崩系统）。

而直接把终端/删除权限交给 AI 又太危险——一次幻觉或路径拼接失误就可能毁掉整个盘。

**Cleara 的核心解法是「只读 AI 深度分析 + 后端严格核验注入 + 原生安全接口执行」**：

```mermaid
flowchart LR
  A["用户提问 / 粘贴截图<br/>(全盘大缓存、.codex 历史、陌生目录)"] --> B["只读 AI 助手<br/>(统一接入 Antigravity / Codex / Claude / OpenCode / Magpie / CC Switch / 豆包 / 硅基流动)"]
  B --> C["全盘深度雷达只读探测<br/>全盘汇总 / 多盘热点 / 目录实测 / 已装软件 / 启动项"]
  C --> D{"后端安全守卫实时核验<br/>仅拦截 OS 系统组件 / .ssh·DPAPI 凭证 / Telegram 密钥"}
  D -->|合法用户可选项| E["批量注入左侧「AI 推荐」(单轮最多 40 项)<br/>(默认不勾选 · 高影响项亮红叹号 · 支持一键改回收站)"]
  D -->|真实已装软件| F["生成回复下方「官方卸载卡片」<br/>(严格匹配实时 appId)"]
  E --> G["句柄级 FileIdentity 核验清理<br/>(占用自动跳过 · 绝不跟随软链接)"]
  F --> H["二次确认后调用官方卸载程序<br/>或 Windows「已安装的应用」"]
```

### AI 注入能为你做什么？

1. **全盘深度雷达 + 批量注入左侧清单（选择权交还用户）**
   - 点击预设提问或直接问 *“扫一下我全盘还有哪些能删的大文件/隐藏缓存”*，AI 会先调用 `get_deep_scan_summary` 拿到 `C:` / `D:` / `E:` / `F:` 全盘深度雷达与多盘 Top 热点，再结合 `inspect_directory` 逐层核实 `.codex\sessions` / `.claude\projects` 等 AI 历史记录、`ProgramData\NVIDIA Corporation\Downloader` 等第三方缓存、聊天媒体与用户各盘旧文件。
   - 所有处于 OS/凭证红线之外的可清理项，AI 可通过 `propose_cleanup_items` **单轮批量注入最多 40 项到左侧「AI 推荐」分组**，每项用大白话写清「它是什么、删掉后会发生什么」。默认**绝不自动勾选**；涉及聊天数据库、AI 会话记忆、模型权重或虚拟磁盘时自动亮起**红色感叹号高影响警示**，确认弹窗强制要求知情确认，并提供一键切换 **「改用移入回收站（可后悔找回）」**。
2. **直接贴截图排查（多模态识图 + 真盘核验注入）**
   - 看到 Edge / Chrome 网站存储里几百个早就不用的旧网站，或者资源管理器里某个说不清来源的大文件夹？在接入支持识图的模型或本机 CLI 时，直接 **`Ctrl+V` 粘贴截图 / 拖入图片**发给 AI。
   - AI 读取截图中的站点域名或目录名后，自动调用带关键词筛选和最后修改时间的 `inspect_directory` 去磁盘上核对**真实存在的路径**（绝不凭空瞎编路径），把可安全清理的旧站点数据库（如按域名命名的 `IndexedDB` 目录）或弃用配置注入左侧「AI 推荐」；对于无法绕过内部索引的目录（如 `WebStorage` 桶），则坦诚引导去 `edge://settings/content/all` 处理。
3. **问完「这软件能卸吗」，直接出「官方安全卸载卡片」**
   - 遇到预装软件（如厂商文档包、陌生运行库、不认识的后台工具），右键点 **「问 AI」**。
   - AI 先调用 `list_installed_apps` 核对本机真实安装记录与卸载入口，再通过 `propose_uninstall_apps` 在回复下方直接渲染**一键官方卸载卡片**——无需再到处翻找卸载按钮，点两下二次确认，直接走后端白名单官方卸载接口（无官方入口的自动复制软件名并打开 Windows「已安装的应用」）。
4. **统一 AI 模型中心 & 沉浸式可折叠侧栏（本机 CLI + 本地网关 + 主流大模型一键预设，完全支持离线）**
   - 默认 `自动选择` 模式按 **`Antigravity CLI (agy) → Codex CLI → Claude Code → OpenCode CLI → WorkBuddy / CodeBuddy → Magpie 本地网关 → CC Switch 本地代理 → Ollama → LM Studio → 已配云模型`** 顺位自动复用你电脑里已登录的本地工具与路由网关，零配置上手；所有本机 CLI 均在严格只读/禁 MCP 沙箱中运行，支持流式代码块渲染、一键复制/出错重试与实时中止。
   - **侧栏按需收起**：AI 助手面板支持**拖拽边框磁吸折叠**、`Ctrl+J` / 标题栏一键收起展开，以及边缘停靠呼出把手，需要更大空间看清理清单时互不遮挡。
   - **原生适配本地路由网关**：自动探测并直连 **Magpie 本地网关**（默认 `127.0.0.1:3425/v1`，自动读取配置文件端口，可复用 Magpie 汇聚的 Antigravity/Claude/Codex/GLM/Kimi 订阅）与 **CC Switch 本地代理**（默认 `127.0.0.1:15721/v1`，自动跟随当前路由线路）。
   - 设置页内置**统一云端模型快捷预设**：**豆包（火山方舟 Ark，支持自定义推理接入点 `ep-...`）**、**硅基流动（SiliconFlow）**、**DeepSeek**、**智谱 GLM / ZCode**、**通义千问（DashScope）**、**Kimi（月之暗面）**、**MiniMax**、**OpenRouter / 自定义 OpenAI 兼容网关**，点一下填 Key 即可用。
   - 关闭 AI 助手或断网状态下，全部全盘深度清理、C 盘体检、软件卸载与内存加速功能 **100% 离线可用**。
5. **铁律级 AI 隔离边界（绝不越权）**
   - **AI 零写权限**：后端根本不向模型暴露删除、移动或任意命令行工具。
   - **双端路径强守卫**：所有 AI 注入的清理条目在提案与生成冻结清理计划时均经过 `agent_path_allowed`、`exec::forbidden_reason`、`is_installed_app_root` 与用户白名单复检——彻底拦截 `C:\Windows`、Windows 系统内置组件、`ProgramData\Microsoft`、`.ssh` / DPAPI 凭证、AI 登录配置文件、Telegram `tdata` 与聊天全局路由配置、个人库根目录本身、OneDrive 云同步目录与符号链接/目录联接；对聊天文字数据库、AI 会话记忆、模型权重与虚拟磁盘等高影响个人数据，则会标红叹号交由用户二次知情确认。
   - **路径隐私脱敏**：默认开启用户名与个人路径脱敏（如 `<用户目录>`），仅在本地核验时还原。

---

## 其他核心模块

- **一键垃圾清理（手动优先、原地动画清理）**
  - 打开保持安静待机，绝不偷偷后台扫盘；先点「扫描」再点「清理」。
  - 覆盖系统与应用专用临时目录（自动校验非个人/工作目录）、缩略图与显卡着色器缓存、Windows 更新缓存、主流浏览器纯网页缓存、微信/QQ/钉钉/飞书/WPS/网易云/剪映/Steam/Epic 等纯运行缓存；系统回收站（Win32 `SHQueryRecycleBinW` / `SHEmptyRecycleBinW`）与 COM 核验无效快捷方式默认不勾选，勾选时需单独核对确认。
  - **绝不触碰红线**：彻底排除聊天记录/原图/视频/数据库、浏览器 Cookie/密码/书签/登录态、剪映草稿工程、`Windows\Panther`/`Installer` 与 `pnpm\store` / `uv\cache` 硬链接仓。
  - 永久删除采用独占句柄打开 + 同句柄 `GetFileInformationByHandle` 核验后 `SetFileInformationByHandle(FileDispositionInfo)` 解除链接，消除 TOCTOU 窗口；正在占用的文件安全跳过，绝不强关软件。
- **C 盘体检（查清空间被谁慢慢蚕食）**
  - 8 线程只读互斥拆解 C 盘空间去向：虚拟内存与休眠（直读内核锁定的 `pagefile.sys` / `hiberfil.sys` / `swapfile.sys`）、社交与浏览器离线数据、隐藏点目录与应用数据、系统更新/驱动库/卷影还原点（`vssadmin` 兼容中英文 OEM 编码）、已安装软件目录、个人文件库。
  - 自动跳过云占位文件并单列 WinSxS 硬链接虚胖提示；追踪近 7 天 / 30 天修改文件占用并留存本地轻量快照对比「谁在悄悄涨」，给出按需评估的官方恢复指引。
- **常驻托盘内存与端口加速**
  - 启动即驻留系统托盘（支持单实例防双开）；左键点击托盘秒弹磨砂悬浮小窗，与主界面「内存加速」页面实时同步。
  - **1:1 互斥父子进程归组与私有工作集（Private Working Set）真实统计**：自动将 `WeChatAppEx`、`WebView2`、`steamwebhelper` 等内嵌小程序/网页子进程归入主软件统一统计与瘦身（按任务管理器一致的当前物理内存工作集计费，整理与单软件「仅瘦身」后以 120fps 弹簧滚落 `-MB` 真实差值反馈，同时保持外部独立打开的浏览器与多产品大厂软件互不误合并）；主界面清晰区分**「一键整理内存（不关软件）」**与**「关闭所选闲置应用」**两个直白动作，端口管理独立归入「端口」分页。
  - 严格保护系统关键进程、Windows 目录与内置能力、声卡/音频/蓝牙/显卡/触控板驱动、输入法、安全软件、自身进程树、跨会话服务与用户白名单；一键整理仅豁免当前前台活跃应用、WASAPI 实时放音会话与音视频进程（可安全瘦身最小化或托盘闲置的常规软件）且不降级内存优先级，「深度回收」仅安全清理低优先级备用缓存页（Standby List），绝不打断音频播放；所有结束与释放前均校验 `PID + created_100ns` 防 PID 复用误杀；对可见窗口及位于其他 Windows 虚拟桌面的应用窗口均先发 `WM_CLOSE` 并等待进程真实退出，保留弹出保存框的程序。
- **软件卸载（纯官方安全通道）**
  - 统一列出 Windows 已安装软件、Steam 游戏与 Epic 游戏，支持右键菜单、文件夹大小实测、软件详情弹窗与官方安全卸载（自动修正 MSI `/I` 为 `/X`，拦截脚本解释器，失败可一键跳转系统应用页）。
- **开机启动项管理 & 七套高质感材质皮肤与物理动效**
  - 与 Windows 任务管理器同步的 `StartupApproved` 无损开机启动开关，不删原始记录，随时一键恢复；内置「开机自动静默驻留托盘」（零 UAC 弹窗）开关。
  - 内置 7 套克制高级材质主题：**晨雾瓷白**（默认）、**漆木鎏金**（乌木黑漆 × 典藏香槟烫金全息微光）、**精密铝灰**（阳极氧化铝 × 国际橙精密刻度）、**曜石烟熏**、**暖沙纸雾**、**冰川暗雾**、**冰川浅雾**；并搭载速度拉伸液态页签、侧栏弹簧浮标、弹窗 `0.94` 起步景深抽屉、克制 3D 全息烫金倾斜卡与指针边缘追光。

---

## 权限与安全架构说明

- **默认普通用户启动 & 零 UAC 开机自启**：Release 构建通过 `src-tauri/build.rs` 嵌入 `asInvoker`、`PerMonitorV2` DPI 与长路径支持清单，双击打开零管理员弹窗；在设置中开启「开机自动启动（后台静默驻留托盘）」后，通过当前用户 `HKCU\...\Run` 以 `--tray` 模式无弹窗静默驻留托盘。
- **可选按需提权（严守相同删除红线）**：在「开机启动」修改系统级启动项、「C 盘体检」管理虚拟内存/休眠或「内存加速」启用 Standby List 深度回收时，可手动点击「按需提权」以管理员身份重启；即使处于管理员态，文件删除引擎依然硬拦截 `C:\Windows`、Windows 系统内置组件、`ProgramData\Microsoft`、`.ssh` / DPAPI 凭证与 Telegram `tdata`，绝不放宽系统安全红线。
- **单实例常驻**：开启「关闭主窗口时隐藏到系统托盘」后，重复启动会通过 Win32 命名互斥锁与事件直接唤醒已有主窗口，防止多实例并发写入配置。
- **严格 WebView2 CSP**：正式包默认启用受限 Content Security Policy，阻断远端脚本注入，仅允许本地资源与经魔数校验的 Data URL 图标/截图。

---

## 本地开发与构建

### 环境要求

- Windows 10 / 11（64 位）
- Node.js 20+
- Rust 1.77+（`stable-x86_64-pc-windows-msvc`）
- WebView2 Runtime（Windows 11 默认内置）

### 常用命令

```powershell
# 安装前端依赖
npm install

# 前端类型检查与构建
npm run build

# 运行前端单元测试
npm test

# 运行 Rust 后端单元测试（单线程以隔离文件/环境变量用例）
Set-Location src-tauri
cargo test -- --test-threads=1

# 启动桌面开发模式（若遇 WebView2 沙箱白屏，可先设置环境变量 WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--no-sandbox）
Set-Location ..
npm run tauri dev

# 构建 Release 便携版（产物位于 src-tauri\target\release\cleara.exe）
npm run tauri build -- --no-bundle

# 一键安装到本地并创建桌面 + 开始菜单快捷方式
powershell -ExecutionPolicy Bypass -File scripts\install-local.ps1
```

## License

[MIT](./LICENSE)
