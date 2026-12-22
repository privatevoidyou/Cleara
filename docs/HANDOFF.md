# Cleara 项目接手与运维指南（Handoff）

> 更新日期：2026-12-22  
> 当前仓库版本：`v0.7.0`（工作区含一批已完成并安装到本机、待最终微调后再发 `v0.7.1` 的改动）

这份文档用于任意新会话或新协作者**零上下文快速接手 Cleara 的开发、官网部署、CNB 国内下载加速与版本发布**。

---

## 1. 项目概览与核心目录

- **定位**：免费开源的 Windows 10/11 清理、内存加速、软件卸载工具，核心特色是 **内置只读 AI 顾问（自动接入本机已有 AI，诊断磁盘占用并一键将清理建议注入左侧「AI 推荐」清单，默认未勾选、绝不越权删文件）**。
- **技术栈**：Tauri 2 + Rust (`src-tauri/`) + React 19 + TypeScript + Vite (`src/`)，默认零管理员权限运行，单文件绿色便携版约 **11.7 MB**。
- **工作目录**：`f:\computer_cleaner`
- **本机安装位置**：`C:\Users\86186\AppData\Local\Cleara\Cleara.exe`（本地改完编译后用 `scripts/install-local.ps1` 覆盖安装并重启）

### 关键代码与文件索引

| 路径 | 职责 |
| :--- | :--- |
| `src/components/EffortControl.tsx` | AI 推理档位控件（已采用用户钦定的 **03 · 磨砂透光玻璃环** 120fps 阻尼拖拽版） |
| `src/components/BoosterView.tsx` | 内存加速主视图 + 托盘小窗（约 1.4s 分段整理动效 + 单一自适应底部主按钮） |
| `src/components/DeepCleanView.tsx` | 全盘深度清理（遵循设置中 `deleteMode`、三大清理分区全部支持折叠与已选统计） |
| `src/components/AppsView.tsx` | 软件卸载视图（独立截断安装路径行、友好缺失目录提示） |
| `src/components/LiquidKit.tsx` | 全站液态分段胶囊 `LiquidSegmented`（真实测量 `offsetLeft`/`offsetWidth` + `ResizeObserver`） |
| `src/components/ToastHost.tsx` | 底部居中全局提示（按语义区分 ok/warn/bad 色点与边框） |
| `src/state/store.ts` | 前端全局状态、`deepDeleteMode` 与 `settings.deleteMode` 同步 |
| `src-tauri/src/updater.rs` | 软件内双源自动更新（GitHub 优先 → Cloudflare 镜像兜底，强制 SHA-256 与 HTTPS 跳转白名单校验） |
| `website/` | 官方静态站（纯原生 HTML/CSS/JS，零构建、零外链字体/脚本） |
| `scripts/publish-cnb.ps1` | 一键推送源码/标签至腾讯 CNB 并上传永久 Release 附件 + 匿名校验直链 |
| `scripts/install-local.ps1` | 将 `src-tauri/target/release/cleara.exe` 安装到本机 `AppData\Local\Cleara\Cleara.exe` |
| `docs/DEPLOY_CLOUDFLARE_GITHUB.md` | 发版命令速查手册 |

---

## 2. 线上基础设施与零成本分发架构

为了实现 **¥0 成本、免 ICP 备案、官网秒开 + 国内安装包满速下载**，采用 **网页与大文件分离** 的三源架构：

| 角色 | 平台 / 地址 | 说明与注意红线 |
| :--- | :--- | :--- |
| **官网静态页** | **Cloudflare Pages**<br>`https://cleara-app.pages.dev/`<br>项目名：`cleara-app`（分支 `main`） | 网页本身 gzip 后 <20 KB（已压缩 `logo.png` 至 17 KB、`favicon.ico` 至 8.8 KB，并配置 `defer` 与 `_headers` 缓存），国内直连打开较快。Cloudflare Account ID：`9e3a06857bfe06fd9992d9913c809967`。 |
| **国内高速下载主源** | **腾讯 CNB（公开仓库 Release）**<br>`https://cnb.cool/mitumao/Cleara`<br>Git 远程名：`cnb` | **免费额度**：每组织 100 GiB 仓库存储 + 100 GiB 对象存储/月。<br>**⚠️ 防坑红线**：① **绝不要绑定腾讯云付费预算**（不绑预算则超额只停用绝不扣费）；② 必须同步真实开源代码，禁止建空仓当纯网盘；③ 勿使用 GPU 环境（无免费额度）。 |
| **海外主仓与备用源** | **GitHub**<br>`https://github.com/privatevoidyou/Cleara`<br>Git 远程名：`origin` | 开源主仓库、Issue 反馈与 GitHub Releases 备用下载源。 |

### 下载切换开关（零风险秒回退）
- 配置文件：`website/download-config.js`
  - `cnbRepo: 'mitumao/Cleara'`
  - `preferCnbDownload: true`（**已启用并验证通过**）：官网所有「下载 Cleara」按钮当前已走 CNB 国内高速直链 `https://cnb.cool/mitumao/Cleara/-/releases/download/<tag>/Cleara-<tag>-windows-x64-portable.exe`（经 302 跳转至 `asset.cnb.cool`，匿名免登录可直下，实测字节数 `12305920` 与 `MZ` PE 头完全一致）。
  - 若未来 CNB 政策变动，将 `preferCnbDownload` 改回 `false`（并去掉 `latest.json` 中的 `portable.cnbUrl`）重推 Cloudflare Pages，即可 10 秒无缝回退到 Cloudflare 同域直下。
- 官网「校验码与说明」弹窗及页脚始终同时保留 **Cloudflare 备用下载** 与 **GitHub Releases 备用源**。

---

## 3. 当前工作区状态（接手必看！）

> **重要**：当前工作区存在**尚未 `git commit` / 尚未发 `v0.7.1`** 的改动，因为用户计划继续对软件做一轮细节调整后再统一发版。

### 已完成并已安装到本机 `Cleara.exe`（本地 v0.7.0 开发版）的改动
1. **AI 推理档位控件重做**（`EffortControl.tsx` / `app.css`）：实现用户选定的 **03 · 磨砂透光玻璃环**（36px 凹陷胶囊 + 30px 磨砂透光圆环 + 120fps 阻尼横拖与磁吸 + 最高档克制锥形流光边框与 3 颗微星）。
2. **内存加速动效与底部按钮统一**（`BoosterView.tsx` / `LiquidKit.tsx`）：补齐 ~1.4s 四阶段整理动画；底部收敛为单一自适应按钮（未勾选显示「整理内存（不关软件）」，勾选后切换为「关闭所选 (N) 并加速」）；托盘小窗改为进度条独占一行避免挤换行；修复 `LiquidSegmented` 不等宽标签重叠与滑块错位。
3. **深度清理体验优化**（`DeepCleanView.tsx` / `store.ts`）：移除工具栏多余的回收站/彻底删除切换器，统一遵循「设置」里的 `deleteMode`；三大清理分区全部可折叠，标题栏带已选计数胶囊与一键折叠/展开全部。
4. **软件卸载与全局 Toast 修复**（`AppsView.tsx` / `ToastHost.tsx`）：路径单独截断显示、缺失目录友好提示；Toast 移至底部居中并支持 ok/warn/bad 语义配色。
5. **官网全面重做（已上线）**（`website/`）：围绕「AI 只读顾问 + 自动接入本机模型 + 一键注入清理建议」重做 16:10 三栏交互演示台与 Bento 动效；图标已压缩瘦身并已加入 CNB 下载源支持。

### 当前未提交文件清单（基于 HEAD `93403da`）
- **客户端前端**：`src/components/{AppsView,BoosterView,DeepCleanView,EffortControl,LiquidKit,SettingsPage,ToastHost}.tsx`、`src/state/store.ts`、`src/styles/app.css`（`src-tauri/` Rust 代码本轮未改动，因此上次仅跑了前端 `build` + `test` + `tauri build --no-bundle` 并安装至本机，正式发版前需补跑 `cargo test -- --test-threads=1`）
- **官网与分发**：`website/{index.html,styles.css,app.js,download-config.js,_headers,logo.png,favicon.ico}`（已部署上线至 Cloudflare Pages）
- **脚本与文档**：`scripts/publish-cnb.ps1`、`docs/HANDOFF.md`、`docs/DEPLOY_CLOUDFLARE_GITHUB.md`

### 待完成事项（Backlog）
1. **✅ 已完成 CNB 首次接入与 `v0.7.0` 上线**：`main` 分支、`v0.7.0` 标签及 `Cleara-v0.7.0-windows-x64-portable.exe` / `SHA256SUMS.txt` / `latest.json` 均已上传至 `https://cnb.cool/mitumao/Cleara`（Release ID `2135209065793536000`），且官网 `https://cleara-app.pages.dev/` 已切换至 CNB 国内高速主下载。
2. **后续接入软件内自动更新白名单**：已实测 CNB 匿名下载会 302 跳转至 **`asset.cnb.cool`**；后续调整软件准备发 `v0.7.1` 时，可将 `cnb.cool` 与 `asset.cnb.cool` 加入 `src-tauri/src/updater.rs` 的 `is_allowed_download_url` 严格白名单，让软件内检查更新也能直连 CNB 极速下载。
3. **用户接下来的软件微调需求**：完成后按下方第 4 节正式发版 **`v0.7.1`**。

---

## 4. 常用命令与完整发版流程

### 日常本地开发与安装验证
```powershell
# 前端构建与测试
npm.cmd run build
npm.cmd test

# Rust 单测（改动 src-tauri/ 时必跑）
Set-Location src-tauri; cargo test -- --test-threads=1; Set-Location ..

# 编译单文件便携版（不打 NSIS 安装包，输出 src-tauri\target\release\cleara.exe）
npm.cmd run tauri build -- --no-bundle

# 安装到本机 AppData\Local\Cleara\Cleara.exe 并重启验证
powershell -ExecutionPolicy Bypass -File scripts/install-local.ps1
```

### 正式发版（例如升级至 `v0.7.1`）
1. **同步版本号**（共 7 处）：
   - `package.json`、`package-lock.json`
   - `src-tauri/Cargo.toml`、`src-tauri/tauri.conf.json`
   - `src/components/SettingsPage.tsx`
   - `website/index.html`、`website/download-config.js`
2. **全量测试并编译**：跑完上述 `build` / `test` / `cargo test` / `tauri build -- --no-bundle`。
3. **生成 `release-assets/` 并同步到 `website/releases/latest/`**（见 `docs/DEPLOY_CLOUDFLARE_GITHUB.md` 第 1.3 节脚本，自动计算 SHA-256 与字节数并生成 `latest.json`）。
4. **提交 Git、打 Tag 并推 GitHub**：
   ```powershell
   git add -A
   git commit -m "chore(release): Cleara v0.7.1"
   git push origin main
   git tag v0.7.1
   git push origin v0.7.1
   ```
5. **一键同步源码、Tag 与安装包至腾讯 CNB（并自动切换官网高速主下载）**：
   ```powershell
   $env:CNB_TOKEN = "你的CNB访问令牌"
   powershell -ExecutionPolicy Bypass -File scripts/publish-cnb.ps1 -Tag v0.7.1 -UpdateWebsiteConfig
   ```
6. **部署官网到 Cloudflare Pages**：
   ```powershell
   npx.cmd wrangler pages deploy website --project-name cleara-app --branch main --commit-dirty=true
   ```
   > 注意：`website/releases/` 与 `release-assets/` 均在 `.gitignore` 中，二进制不会污染 Git 历史；`CNB_TOKEN` 仅通过环境变量传入，绝不写入仓库文件或 `.git/config`。

---

## 5. 与用户约定的设计 & 协作规范（必读！）

1. **UI / 动效改动先出 HTML 交互原型**：凡涉及新控件、滑块、复杂动效或页面重构，**必须先在 artifact 目录生成多个可拖拽/可交互的 HTML 原型给用户实测挑选**，经用户拍板后再改动 `src/` 并编译 `Cleara.exe`。
2. **动效工艺标准**：交互控件坚持 120fps `requestAnimationFrame` 阻尼弹簧 + GPU transform，禁止拖拽期间反复重建 DOM。
3. **视觉与文案品味**：
   - 偏爱 **暖沙纸雾 (`Warm Sand`)** 的陶土暖感与克制高级感（磨砂玻璃环、细窄慢转流光、轻柔背光），反感廉价大蓝条、生硬竖线刻度、老式单选圆点与标题 Emoji。
   - 官网保持**少字、克制、重 UI 交互动效**，且永远把 **「AI 只读顾问 + 自动接入本机模型 + 一键注入清理建议」** 放在视觉核心。
4. **发布安全**：未经用户明确确认，不要擅自 `git push`、打 tag 或公开覆盖线上 `.exe`。

---

## 6. 下一个对话开场怎么用（给用户的快捷提示）

开新对话框时，直接发一句：
> 「先读 `docs/HANDOFF.md` 接手上下文，不要擅自提交或发版。接下来我要改软件的这几个问题：……」

新对话的助手读完这一份文档即可完整接手当前进度、线上三源配置与你的交互偏好。
