# Cleara 免费开源代码签名（SignPath.io）与 GitHub 自动发版操作指南

> 全部方案均为 **$0 零费用**（GitHub Actions 公开仓库免费 + SignPath Foundation 对 MIT 开源项目免费 + `winget` / `Scoop` 官方源免费）。

---

## 第一步：先在 GitHub 网页端启用自动发版流水线（2 分钟）

由于本机 Git OAuth 凭据不含 `workflow` 权限，无法直接推送 `.github/workflows/`，请在 GitHub 网页端一次性完成：

1. 打开仓库：`https://github.com/privatevoidyou/Cleara`
2. 点击 **Add file → Create new file**，路径填：
   `.github/workflows/release.yml`
3. 把本仓库里已经写好的 [`scripts/github-release-workflow.yml`](../scripts/github-release-workflow.yml) **全文原样粘贴**进去，点击 **Commit changes** 提交到 `main`。
4. 立即测试补发 `v0.8.0` 到 GitHub Releases：
   - 打开仓库顶部 **Actions → Release Cleara (Build -> SignPath -> Publish)**
   - 点击右侧 **Run workflow**，`tag` 填 `v0.8.0`，点击运行。
   - 约 8～12 分钟后，GitHub Releases 会自动出现完整的 `v0.8.0`（附带单文件 `.exe`、`SHA256SUMS.txt` 与 `latest.json`），同时 README 顶部版本徽章也会同步变成 `v0.8.0`。

> 以后每次你在本地推送新标签（例如 `git push origin v0.8.1`），GitHub Actions 会自动触发编译并发布 GitHub Release，不再需要手动上传附件。

---

## 第二步：申请 SignPath Foundation 免费开源 Windows 代码签名

### 申请入口
- **官网申请页**：`https://signpath.org/apply`（SignPath Foundation 面向开源项目的免费计划，项目页：`https://about.signpath.io/product/open-source`）

### 申请前自检清单（仓库已全部为你备齐）
- [x] **OSI 开源协议**：MIT License（[`LICENSE`](../LICENSE)），无商业双重授权、无闭源组件
- [x] **行为准则**：[`CODE_OF_CONDUCT.md`](../CODE_OF_CONDUCT.md)
- [x] **代码签名与隐私政策**：[`SECURITY.md`](../SECURITY.md)（已含 SignPath 要求的「Code Signing Policy」、团队角色与零遥测隐私说明）
- [x] **可复现的 GitHub-hosted CI 流水线**：[`scripts/github-release-workflow.yml`](../scripts/github-release-workflow.yml)（已按 SignPath 规范拆为 `Build（只读） → SignPath 签名（@v3 + artifact-id）→ 签名后算哈希 → Publish` 三段）
- [ ] **已至少跑通 1 次 GitHub Actions 发版**（完成上方第一步即可）

### 申请表单核心信息速填参考
- **Repository URL**：`https://github.com/privatevoidyou/Cleara`
- **License**：`MIT`
- **Homepage / Download Page**：`https://cleara-app.pages.dev`
- **Code Signing Policy URL**：`https://github.com/privatevoidyou/Cleara/blob/main/SECURITY.md#code-signing-policy`
- **Build System**：`GitHub Actions (windows-latest GitHub-hosted runner)`
- **Artifacts to sign**：`Cleara-v*-windows-x64-portable.exe`（single-file Windows x64 portable Tauri executable）
- **Project Description**：
  > Cleara is a transparent, ad-free, MIT-licensed Windows disk cleaner, C: drive diagnostics, startup manager, and RAM/port tray utility built with Rust + Tauri 2. Zero telemetry, offline-first, and every deletion goes through an immutable frozen plan with explicit user review.

> **提示**：SignPath Foundation 审核除了核查仓库合规性，通常也会看项目是否有持续更新记录和基本社区使用度（正常更新几版、有一批 Star 与 Release 记录更容易一次性通过）。审核周期一般为数天至两周。

---

## 第三步：审核通过后 3 分钟接入自动签名

收到 SignPath 邮件批准并创建好组织/项目后：

1. 在 SignPath 控制台（`https://app.signpath.io`）安装 **SignPath GitHub App** 并授权只读访问 `privatevoidyou/Cleara`。
2. 在 SignPath 中记录 3 个值（并生成一个 CI User 的 API Token）：
   - `SIGNPATH_ORG_ID`（Organization ID）
   - `SIGNPATH_API_TOKEN`（CI User API Token）
   - `SIGNPATH_PROJECT_SLUG`（Project Slug，例如 `cleara`）
   - 可选：`SIGNPATH_POLICY_SLUG`（默认 `release-signing`，如果 SignPath 里策略名不同再填）
3. 打开 GitHub 仓库 → **Settings → Secrets and variables → Actions → New repository secret**，把上面 3 个 Secret 填入。
4. 之后每次推送 `v*` 标签，流水线会自动检测到 Secret 已就绪：
   - 第 1 段在只读环境编译未签名 `.exe` 并上传为 GitHub Artifact；
   - 第 2 段自动提交 SignPath 签名并校验 `AuthenticodeSignature.Status == Valid`，**签名完成后再计算 `SHA256SUMS.txt` 与 `latest.json`**；
   - 第 3 段发布已签名包到 GitHub Releases（如额外填入 `CLOUDFLARE_API_TOKEN` 与 `CLOUDFLARE_ACCOUNT_ID`，还会同步自动部署 Cloudflare Pages 官网与国内镜像，做到两边包哈希完全一致）。

---

## 第四步（可选）：接入 `winget` / `Scoop` 官方源

等第一步 GitHub Actions 自动发版跑通后，可零成本上架 Windows 两大主流包管理器：

- **Microsoft `winget`**（让用户一行 `winget install privatevoidyou.Cleara` 安装）：
  - 在本地安装微软官方工具 `wingetcreate`（`winget install Microsoft.WingetCreate`），运行：
    ```powershell
    wingetcreate new https://github.com/privatevoidyou/Cleara/releases/download/v0.8.0/Cleara-v0.8.0-windows-x64-portable.exe
    ```
  - 按向导填写应用名、发布者与 MIT 协议，工具会自动向 `microsoft/winget-pkgs` 提 PR；后续发新版只需 `wingetcreate update`。
- **Scoop `extras` bucket**：
  - 等版本稳定且达到 Scoop `extras` 收录门槛（通常要求仓库 ≥ 20 Stars）后，向 `ScoopInstaller/Extras` 提交便携版 JSON manifest（支持 `autoupdate` 自动跟进 GitHub Releases）。
