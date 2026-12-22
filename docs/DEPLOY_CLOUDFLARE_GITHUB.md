# Cleara 零成本三源发布与自动更新维护指南

- **官方下载站（Cloudflare Pages）**：`https://cleara-app.pages.dev`
- **国内高速下载源（腾讯 CNB 公开仓库 Release）**：`https://cnb.cool/mitumao/Cleara`
- **GitHub 开源主仓库与备用 Releases**：`https://github.com/privatevoidyou/Cleara`

> 完整项目架构、当前开发状态与协作约定见 [docs/HANDOFF.md](./HANDOFF.md)。

本方案采用 **单文件绿色便携版（约 11.7 MB，远低于 Cloudflare Pages 25 MiB 与 CNB 100 MB 单文件上限）**，无需绑卡开通 R2 即可实现 **官网 CF 秒开 + 腾讯 CNB 国内满速直下 + Cloudflare / GitHub 双重兜底 + 永久 ¥0 带宽费**。

---

## 1. 日常发版流程（升级新版本时）

1. 同步修改版本号（如 `0.7.5`）：
   - `package.json` / `package-lock.json`（前端 `store.ts` 已自动从 `package.json` 注入 `__APP_VERSION__`）
   - `src-tauri/Cargo.toml` / `src-tauri/tauri.conf.json`
   - `website/index.html` / `website/download-config.js` / `website/app.js`
2. 本地验证并打包单文件便携版：
   ```powershell
   npm.cmd run build
   npm.cmd test
   Set-Location src-tauri; cargo test -- --test-threads=1; Set-Location ..
   npm.cmd run tauri build -- --no-bundle
   ```
3. 生成 `release-assets/` 并复制到 `website/releases/latest/`：
   ```powershell
   $tag = "v0.7.0"
   $ver = $tag.TrimStart('v')
   New-Item -ItemType Directory -Force -Path "release-assets", "website/releases/latest" | Out-Null

   $portableName = "Cleara-$tag-windows-x64-portable.exe"
   $portablePath = "release-assets/$portableName"
   Copy-Item "src-tauri/target/release/cleara.exe" $portablePath -Force
   $hash = (Get-FileHash $portablePath -Algorithm SHA256).Hash.ToLower()
   $bytes = (Get-Item $portablePath).Length

   $utf8NoBom = [System.Text.UTF8Encoding]::new($false)
   [System.IO.File]::WriteAllText((Join-Path $PWD "release-assets/SHA256SUMS.txt"), "$hash  $portableName`n", $utf8NoBom)
   $jsonText = ([ordered]@{
     tag = $tag
     version = $ver
     publishedAt = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
     portable = [ordered]@{ file = $portableName; sha256 = $hash; bytes = $bytes }
   } | ConvertTo-Json -Depth 4) + "`n"
   [System.IO.File]::WriteAllText((Join-Path $PWD "release-assets/latest.json"), $jsonText, $utf8NoBom)

   Copy-Item $portablePath "website/releases/latest/Cleara-windows-x64-portable.exe" -Force
   Copy-Item "release-assets/SHA256SUMS.txt" "website/releases/latest/SHA256SUMS.txt" -Force
   Copy-Item "release-assets/latest.json" "website/releases/latest/latest.json" -Force
   ```
   > 注：`website/releases/` 与 `release-assets/` 均已加入 `.gitignore`，大体积二进制不会进入 Git 历史。
4. 推送源码、标签与 Release 产物到 **腾讯 CNB（国内高速主下载）**：
   ```powershell
   $env:CNB_TOKEN = "你的CNB访问令牌" # 需权限：repo-code:rw、repo-release:rw
   powershell -ExecutionPolicy Bypass -File scripts/publish-cnb.ps1 -Tag $tag -UpdateWebsiteConfig
   ```
   > 如需紧急回退至 Cloudflare 同域下载，只需将 `website/download-config.js` 的 `preferCnbDownload` 改回 `false` 并移除 `latest.json` 中的 `portable.cnbUrl` 即可。
5. 部署官网与兜底镜像到 **Cloudflare Pages**：
   ```powershell
   npx.cmd wrangler pages deploy website --project-name cleara-app --branch main --commit-dirty=true
   ```
6. 推送代码与版本标签到 **GitHub**（⚠️ 注意：切勿使用 `git add -A`，避免把未跟踪的 `promo/` 目录或 `.github/workflows/` 提交进历史）：
   ```powershell
   git add -u
   # 如有新建源码文件，显式 git add <路径>
   git commit -m "chore(release): Cleara $tag"
   git push origin main
   git tag $tag
   git push origin $tag
   ```

---

## 2. 可选：绑定你自己的自定义域名（国内访问更稳）

1. 在 Cloudflare 购买或接入一个普通域名（如 `cleara.top` / `getcleara.com`）。
2. 进入 Cloudflare Dashboard → **Workers & Pages** → **`cleara-app`** → **Custom domains** → **Set up a custom domain**，输入域名即可自动签发免费 HTTPS 证书。
3. 将新域名同步填入 `src-tauri/src/updater.rs` 的 `DEFAULT_CLOUDFLARE_MIRROR`（用户也可在软件「设置 → 关于与更新 → Cloudflare 镜像源配置」里随时填入新域名）。

---

## 3. 可选：在 GitHub Secrets 中开启全自动推送到 Cloudflare Pages

若希望以后只 `git push origin v0.x.y` 就连同 GitHub Release 与 Cloudflare Pages 一起由 GitHub Actions 全自动构建更新，可在 GitHub 网页端将 [`scripts/github-release-workflow.yml`](../scripts/github-release-workflow.yml) 复制到 `.github/workflows/release.yml`（或在本地 Git 凭据开启 `workflow` 权限后移入），并在仓库 **Settings → Secrets and variables → Actions** 中添加两个 Secret：
- `CLOUDFLARE_ACCOUNT_ID`：`9e3a06857bfe06fd9992d9913c809967`
- `CLOUDFLARE_API_TOKEN`：在 Cloudflare 后台创建一个具备 **Cloudflare Pages: Edit** 权限的 API Token。
