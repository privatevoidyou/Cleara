<p align="center">
  <img src="src-tauri/icons/128x128@2x.png" width="88" alt="Cleara Logo" />
</p>

<h1 align="center">Cleara</h1>

<p align="center">
  <b>干净、透明、让人敢点下去的 Windows 全盘清理与内存加速工具</b><br/>
  <sub>免费开源 · 零广告零捆绑 · 11 MB 单文件免安装 · 默认无需管理员权限 · 简体中文 / English</sub>
</p>

<p align="center">
  <a href="./README.md"><b>简体中文</b></a> ·
  <a href="./README_EN.md">English</a>
</p>

<p align="center">
  <a href="https://github.com/privatevoidyou/Cleara/releases"><img src="https://img.shields.io/github/v/release/privatevoidyou/Cleara?display_name=tag&style=flat-square&color=111827" alt="Release" /></a>
  <img src="https://img.shields.io/badge/Platform-Windows%2010%20%2F%2011%20x64-0ea5e9?style=flat-square" alt="Platform" />
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-22c55e?style=flat-square" alt="MIT License" /></a>
  <img src="https://img.shields.io/badge/Portable-~11%20MB%20Single%20EXE-6366f1?style=flat-square" alt="Portable" />
</p>

<p align="center">
  <a href="https://cleara-app.pages.dev"><b>🚀 官方网站下载（国内高速）</b></a>
  &nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="https://github.com/privatevoidyou/Cleara/releases"><b>📦 GitHub Releases</b></a>
  &nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="#-支持开源--请作者喝杯咖啡"><b>☕ 赞赏支持</b></a>
</p>

---

## 💡 为什么做 Cleara？

几乎每个 Windows 用户都经历过同一个两难瞬间——**C 盘又红了，但真不知道该装什么来清**：

- 装传统的「电脑管家 / 清理大师」？刚装完就是弹窗、全家桶、后台驻留，扫出一堆看不懂的垃圾，还动不动诱导开会员。
- 自己打开 `AppData` 手动翻？满屏英文文件夹根本分不清哪些是纯缓存、哪些删了会丢几年聊天记录甚至把系统搞崩。

**Cleara 就是为了解决这个痛点而生的。**

我们想做一款**自己每天都放心装在电脑里、也敢直接发给父母和朋友用**的清理工具：

1. **永远克制干净**：完全免费、MIT 开源、零广告、零打扰（仅在你点开主界面时轻提示新版）；一个 ~11 MB 的单文件双击即用，平时只在右下角安静待命。
2. **把安全写死在引擎里，把选择权还给你**：Windows 系统核心、账号密码、SSH/云密钥由底层 Rust 引擎硬锁绝不触碰；其余大缓存、聊天媒体、旧安装包、手机整机备份全部用大白话写清**「它是什么、删了会怎样」**，由你勾选、确认，还支持一键临时改走回收站留后悔药。
3. **不用 AI 也能 100% 离线畅用，接上 AI 更像随身懂电脑的朋友**：遇到不认识的文件夹或大软件，粘贴路径或截图问一句，只读 AI 帮你核实真盘大小、讲清后果并直接推到左侧待你勾选——不绑会员、不卖算力，直接复用你电脑里已有的本地 AI 或云模型。

---

## ✨ 核心功能速览

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>🧹 渐进合一「空间清理」（快扫 + 全盘深挖）</h3>
      <p>点一次扫描：前 2 秒先出系统临时文件与常用缓存即可清理，随后后台自动补全 <code>C/D/E/F</code> 全部固定盘符的微信 / QQ / 飞书 / 钉钉、主流浏览器、剪映 / Adobe、WPS、Steam / 米哈游、显卡旧驱动、手机备份、重复安装包副本与大文件（自动去重，支持按 <b>90 / 180 / 365 天前</b>筛选）。</p>
    </td>
    <td width="50%" valign="top">
      <h3>🤖 可选只读 AI 清理顾问</h3>
      <p>看不懂陌生目录或软件能不能删？直接发问或 <code>Ctrl+V</code> 贴截图。AI <b>仅有只读权限</b>，核实磁盘后用大白话说明影响，并将清理建议注入左侧「AI 推荐」（默认不勾选），或直接给出官方安全卸载卡片。断网 / 不配 AI 时全部清理功能 100% 可用。</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>⚡ 托盘动态内存% · 双击整理 & 端口快搜</h3>
      <p>托盘图标实时显示当前内存占比与状态条，单击秒弹磨砂悬浮小窗，双击托盘图标可直接一键整理后台内存（设置可改为打开主窗或关闭）。与任务管理器口径一致，<b>绝不关闭正在使用的软件或打断音频播放</b>；直接输入端口号（如 <code>3000</code> / <code>5173</code>）秒杀占用。</p>
    </td>
    <td width="50%" valign="top">
      <h3>📦 软件官方卸载 & 残留清扫</h3>
      <p>统一管理 Windows 已装软件、Steam 与 Epic 游戏，一律走官方卸载通道；卸载完成后<b>自动检测原安装目录与同名缓存残留</b>（严格避开大厂共用父目录，默认移入回收站），同时支持清除失效开机项与孤儿卸载记录。</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>🩺 C 盘体检 & 开机启动项</h3>
      <p>直观拆解 C 盘空间去向（虚拟内存、休眠文件、隐藏目录），按周静默留存轻量快照追踪近 7/30 天悄悄变大的目录，支持一键三态切换虚拟内存方案；开机启动与 Windows 任务管理器无损同步，每条都用大白话写明<b>「关掉之后会怎样」</b>。</p>
    </td>
    <td width="50%" valign="top">
      <h3>🎨 7 套材质皮肤 · 中英双语</h3>
      <p>内置<b>晨雾瓷白、漆木鎏金、精密铝灰、曜石烟熏、暖沙纸雾、冰川暗雾、冰川浅雾</b> 7 套克制高级磨砂主题，原生支持<b>简体中文 / English</b> 实时切换（默认跟随系统语言）与双源 SHA-256 校验原地热更新。</p>
    </td>
  </tr>
</table>

---

## 🛡️ 三条绝不妥协的安全底线

- **默认普通权限运行**：双击直接打开，不弹吓人的管理员警告；仅在修改系统级启动项、虚拟内存或内存深度回收时提供可选「按需提权」，**即使提权，删除引擎也绝不放宽系统红线**。
- **高影响数据永不自动勾选**：聊天文字数据库、iPhone/华为/小米电脑端手机备份、AI 项目记忆、本地大模型权重与游戏本体大包，一律默认不勾选并标起 **红色感叹号（`!`）**，须二次知情确认。
- **随时急停 · 可后悔找回**：清理前冻结实际文件句柄并二次核验，清理中随时可点「停止清理」立刻刹车；确认弹窗支持一键临时改用**「移入回收站（可还原）」**，并在设置里留存完整清理日志。

<details>
<summary><b>🔍 展开查看硬核安全架构与 AI 隔离原理（给关注实现细节的开发者）</b></summary>

<br/>

```mermaid
flowchart LR
  A["用户提问 / 粘贴截图"] --> B["只读 AI 顾问<br/>(复用本机 CLI / 网关 / 云模型)"]
  B --> C["全盘只读探测工具<br/>深度摘要 / 目录实测 / 已装软件 / 启动项"]
  C --> D{"Rust 后端双端路径守卫<br/>硬封死 C:\\Windows · 系统组件 · 凭据 · 软链接"}
  D -->|合法清理建议| E["注入左侧「AI 推荐」<br/>(默认不勾选 · 高影响标红叹号)"]
  D -->|真实已装软件| F["渲染「官方卸载卡片」<br/>(严匹配本机 appId)"]
  E --> G["句柄级 FileIdentity 核验清理<br/>(占用跳过 · 支持随时急停)"]
  F --> H["二次确认后调用官方卸载程序<br/>+ 卸载后自动扫残留目录"]
```

- **后端硬封死红线（`src-tauri/src/exec.rs`）**：绝对禁止删除 `C:\Windows`、`Program Files` 下 Windows 内置组件、`ProgramData\Microsoft`、`ProgramData\Package Cache`、Windows DPAPI 凭据库、`.ssh` / `.gnupg` / `.aws` / `.kube`、浏览器密码/Cookie/书签核心文件、密码管理器库（`.kdbx` / Bitwarden / 1Password）、AI 登录凭据（`auth.json` / `config.toml`）、Telegram `tdata` 以及个人库根目录本身。
- **防 TOCTOU 句柄核验**：清理前先冻结每个文件的 `FileIdentity`，永久删除时采用独占句柄打开并同句柄 `GetFileInformationByHandle` 二次核验，再调用 `SetFileInformationByHandle(FileDispositionInfo)` 解除链接，绝不跟随符号链接或目录联接。
- **AI 零写权限 + 本地工具复用**：后端不向模型暴露任何删除或终端写工具；`自动选择` 按 `Antigravity (agy) → Codex → Claude Code → OpenCode → WorkBuddy → Magpie → CC Switch → Ollama → LM Studio → 云模型` 自动衔接，默认开启个人用户名路径脱敏。
- **原地双源安全更新**：内置 `updater.rs` 并发探测 GitHub Releases 与官方 Cloudflare Pages 镜像，强制 SHA-256 完整性校验，通过后自动完成单文件便携版原地替换。

</details>

---

## 📦 快速上手

1. 前往 [**官方网站（国内高速直下）**](https://cleara-app.pages.dev) 或 [**GitHub Releases**](https://github.com/privatevoidyou/Cleara/releases) 下载 `Cleara-v*-windows-x64-portable.exe`。
2. 双击直接运行，无需安装、不写乱七八糟的系统服务。
3. > **首次运行提示**：Cleara 为个人独立开发的免费开源软件，目前尚未购买商业代码签名证书（正准备申请开源代码签名）。首次双击若遇到 Windows SmartScreen 蓝色提示，点击 **「更多信息」→「仍要运行」** 即可，也可核对发布页附带的 `SHA256SUMS.txt` 或自行源码编译。

<details>
<summary><b>🛠️ 展开查看本地开发与从源码编译</b></summary>

<br/>

**环境要求**：Windows 10 / 11 (x64) · Node.js 20+ · Rust 1.77+ (`stable-x86_64-pc-windows-msvc`) · WebView2 Runtime

```powershell
# 安装前端依赖
npm install

# 前端构建与测试
npm run build
npm test

# Rust 后端单元测试（单线程隔离文件用例）
Set-Location src-tauri
cargo test -- --test-threads=1

# 启动桌面开发模式
Set-Location ..
npm run tauri dev

# 构建 Release 单文件便携版（产物在 src-tauri\target\release\cleara.exe）
npm run tauri build -- --no-bundle
```

</details>

---

## ☕ 支持开源 · 请作者喝杯咖啡

Cleara 是一款完全免费、零广告、基于 MIT 协议开源的个人作品，**所有功能现在免费、以后也永远不会搞付费会员或弹窗广告**。

如果 Cleara 帮你顺顺当当地清出了几十个 G 的空间，省下了不少折腾电脑的时间，欢迎给仓库点一个免费的 **⭐ Star**；要是手头宽裕，也欢迎扫下方二维码请作者喝杯咖啡，给后续持续维护和申请代码签名回回血 ❤️

<table align="center">
  <tr>
    <td align="center" width="260">
      <img src="./docs/assets/sponsor-wechat.jpg" height="230" alt="微信赞赏码" /><br/>
      <b>微信赞赏</b><br/>
      <sub>感谢每一位支持开源的朋友</sub>
    </td>
    <td align="center" width="260">
      <img src="./docs/assets/sponsor-alipay.jpg" height="230" alt="支付宝收款码" /><br/>
      <b>支付宝</b><br/>
      <sub>万分感谢赛博菩萨请喝咖啡 ☕</sub>
    </td>
  </tr>
</table>

---

## 📄 开源协议与安全政策

本项目基于 [MIT License](./LICENSE) 开源。欢迎通过 [GitHub Issues](https://github.com/privatevoidyou/Cleara/issues) 反馈 Bug、提议补充新软件缓存规则或体验建议；安全漏洞反馈与代码签名政策见 [SECURITY.md](./SECURITY.md)，社区行为准则见 [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md)。
