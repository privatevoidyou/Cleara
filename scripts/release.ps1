<#
.SYNOPSIS
  Cleara 一键版本同步、质量校验、构建打包与多源（GitHub / Cloudflare Pages / 腾讯 CNB）发布脚本。

.DESCRIPTION
  统一消除手动改 7 处版本号与多源版本漂移：
  1. -AuditOnly：检查本地 8 处版本号是否一致，并并发探测 Cloudflare Pages / GitHub Releases / CNB 线上当前最新版本；
  2. -BumpVersion：同步写入 package.json、package-lock.json、src-tauri/Cargo.toml、src-tauri/tauri.conf.json、
     website/index.html、website/download-config.js、website/app.js 与 src/state/storeShared.ts（UTF-8 无 BOM）；
  3. 质量闸门：运行 website/app.js 语法检查、npm run build、npm test 与 cargo test -- --test-threads=1；
  4. 构建打包：运行 npm run tauri build -- --no-bundle，产出 release-assets/ 与 website/releases/latest/ 下的
     便携单文件、SHA256SUMS.txt 与 UTF-8 无 BOM 的 latest.json（自动清理旧版便携 exe 避免冗余上传）；
  5. 多源发布与线上校验：
     - Git 安全红线校验（严禁暂存 promo/ 或 .github/workflows/）；
     - -PublishGitHub：通过 GitHub REST API（$env:GITHUB_TOKEN 或 -GitHubToken）创建/更新 Release 并上传三件套；
     - -PublishCnb：调用 scripts/publish-cnb.ps1（$env:CNB_TOKEN 或 -CnbToken）同步 CNB 代码、Release 与 cnbUrl；
     - -DeployPages：通过 wrangler 部署 website/ 到 Cloudflare Pages (cleara-app)，并轮询验证线上 latest.json 与便携包 HTTP 200。

.EXAMPLE
  # 仅审计本地 8 处版本与三源线上版本对齐状态
  powershell -ExecutionPolicy Bypass -File scripts/release.ps1 -AuditOnly

.EXAMPLE
  # 同步版本号到 0.7.7 + 全量测试 + 构建打包
  powershell -ExecutionPolicy Bypass -File scripts/release.ps1 -Version 0.7.7 -BumpVersion -NotesFile release-notes.txt

.EXAMPLE
  # 构建完成后一键同步 GitHub Releases + CNB + Cloudflare Pages 并校验线上生效
  $env:GITHUB_TOKEN = "ghp_xxx"
  $env:CNB_TOKEN    = "cnb_xxx"
  powershell -ExecutionPolicy Bypass -File scripts/release.ps1 -Version 0.7.7 -SkipChecks -SkipBuild -PublishGitHub -PublishCnb -DeployPages
#>
[CmdletBinding()]
param(
  [ValidatePattern('^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$')]
  [string]$Version,

  [string]$Notes = '',
  [string]$NotesFile = '',

  [switch]$AuditOnly,
  [switch]$BumpVersion,
  [switch]$SkipChecks,
  [switch]$SkipBuild,
  [switch]$PublishGitHub,
  [switch]$PublishCnb,
  [switch]$DeployPages,

  [string]$GitHubRepo = 'privatevoidyou/Cleara',
  [string]$CnbRepo = 'mitumao/Cleara',
  [string]$PagesProject = 'cleara-app',
  [string]$PagesOrigin = 'https://cleara-app.pages.dev',

  [string]$GitHubToken = $env:GITHUB_TOKEN,
  [string]$CnbToken = $env:CNB_TOKEN
)

$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$utf8NoBom = [System.Text.UTF8Encoding]::new($false)
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path

function Read-Utf8([string]$relPath) {
  $full = Join-Path $repoRoot $relPath
  return [System.IO.File]::ReadAllText($full, $utf8NoBom)
}

function Write-Utf8([string]$relPath, [string]$content) {
  $full = Join-Path $repoRoot $relPath
  $parent = Split-Path -Parent $full
  if (-not (Test-Path -LiteralPath $parent)) {
    New-Item -ItemType Directory -Force -Path $parent | Out-Null
  }
  [System.IO.File]::WriteAllText($full, $content, $utf8NoBom)
}

function Get-LocalVersions {
  $verRe = '(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)'
  $pkg = Read-Utf8 'package.json'
  $lock = Read-Utf8 'package-lock.json'
  $cargo = Read-Utf8 'src-tauri\Cargo.toml'
  $tauri = Read-Utf8 'src-tauri\tauri.conf.json'
  $html = Read-Utf8 'website\index.html'
  $dlCfg = Read-Utf8 'website\download-config.js'
  $webApp = Read-Utf8 'website\app.js'
  $storeSh = Read-Utf8 'src\state\storeShared.ts'

  $lockMatches = [regex]::Matches($lock, '"version"\s*:\s*"' + $verRe + '"')
  $lockRoot = if ($lockMatches.Count -ge 1) { $lockMatches[0].Groups[1].Value } else { '<missing>' }
  $lockPkg = if ($lockMatches.Count -ge 2) { $lockMatches[1].Groups[1].Value } else { '<missing>' }

  $extract = {
    param([string]$text, [string]$pattern)
    $m = [regex]::Match($text, $pattern)
    if ($m.Success) { $m.Groups[1].Value } else { '<missing>' }
  }

  return [ordered]@{
    'package.json'              = & $extract $pkg     ('"version"\s*:\s*"' + $verRe + '"')
    'package-lock.json (root)'  = $lockRoot
    'package-lock.json (pkg)'   = $lockPkg
    'src-tauri/Cargo.toml'      = & $extract $cargo   ('(?m)^version\s*=\s*"' + $verRe + '"')
    'src-tauri/tauri.conf.json' = & $extract $tauri   ('"version"\s*:\s*"' + $verRe + '"')
    'website/index.html'        = & $extract $html    ('id="portable-ver-pill">v' + $verRe + '<')
    'website/download-config'   = & $extract $dlCfg   ("fallbackVersion:\s*'" + $verRe + "'")
    'website/app.js'            = & $extract $webApp  ("fallbackVersion\s*\|\|\s*'" + $verRe + "'")
    'src/state/storeShared.ts'  = & $extract $storeSh ("APP_FALLBACK_VERSION\s*=\s*typeof\s+__APP_VERSION__\s*===\s*'string'\s*\?\s*__APP_VERSION__\s*:\s*'" + $verRe + "'")
  }
}

function Fetch-Utf8Text([string]$url, [hashtable]$headers = @{}) {
  $wc = New-Object System.Net.WebClient
  $wc.Encoding = [System.Text.Encoding]::UTF8
  $wc.Headers.Add('User-Agent', 'Cleara-Release-Script/1.0')
  foreach ($k in $headers.Keys) { $wc.Headers.Add($k, $headers[$k]) }
  try {
    return $wc.DownloadString($url)
  } finally {
    $wc.Dispose()
  }
}

function Run-Audit {
  Write-Host "`n=== 1. 本地版本文件对齐检查 ===" -ForegroundColor Cyan
  $local = Get-LocalVersions
  $unique = @($local.Values | Sort-Object -Unique)
  foreach ($kv in $local.GetEnumerator()) {
    $color = if ($unique.Count -eq 1) { 'Green' } else { 'Yellow' }
    Write-Host ("  {0,-28} : {1}" -f $kv.Key, $kv.Value) -ForegroundColor $color
  }
  if ($unique.Count -eq 1) {
    Write-Host "  [OK] 全部 9 处本地版本完全一致：$($unique[0])" -ForegroundColor Green
  } else {
    Write-Host "  [WARN] 本地版本存在漂移：$($unique -join ', ')" -ForegroundColor Yellow
  }

  $localLatestPath = Join-Path $repoRoot 'release-assets\latest.json'
  if (Test-Path -LiteralPath $localLatestPath) {
    $lj = (Get-Content -LiteralPath $localLatestPath -Raw -Encoding UTF8) | ConvertFrom-Json
    Write-Host ("  {0,-28} : {1} ({2} bytes)" -f 'release-assets/latest.json', $lj.tag, $lj.portable.bytes) -ForegroundColor Gray
  }

  Write-Host "`n=== 2. 线上三源版本状态 ===" -ForegroundColor Cyan
  try {
    $cfJson = (Fetch-Utf8Text "$PagesOrigin/releases/latest/latest.json?t=$([DateTimeOffset]::UtcNow.ToUnixTimeSeconds())") | ConvertFrom-Json
    Write-Host ("  {0,-28} : {1} (sha256={2}...)" -f 'Cloudflare Pages', $cfJson.tag, $cfJson.portable.sha256.Substring(0, 12)) -ForegroundColor Green
  } catch {
    Write-Host ("  {0,-28} : 探测失败 ({1})" -f 'Cloudflare Pages', $_.Exception.Message) -ForegroundColor Yellow
  }

  try {
    $ghHdr = @{ Accept = 'application/vnd.github+json' }
    if ($GitHubToken) { $ghHdr['Authorization'] = "Bearer $GitHubToken" }
    $ghJson = (Fetch-Utf8Text "https://api.github.com/repos/$GitHubRepo/releases/latest" $ghHdr) | ConvertFrom-Json
    Write-Host ("  {0,-28} : {1} ({2} assets)" -f 'GitHub Releases', $ghJson.tag_name, $ghJson.assets.Count) -ForegroundColor Cyan
  } catch {
    Write-Host ("  {0,-28} : 探测失败 ({1})" -f 'GitHub Releases', $_.Exception.Message) -ForegroundColor Yellow
  }

  try {
    $cnbAuditHdr = @{ Accept = 'application/vnd.cnb.api+json' }
    if ($CnbToken) { $cnbAuditHdr['Authorization'] = "Bearer $CnbToken" }
    $cnbJson = (Fetch-Utf8Text "https://api.cnb.cool/$CnbRepo/-/releases/latest" $cnbAuditHdr) | ConvertFrom-Json
    Write-Host ("  {0,-28} : {1}" -f 'Tencent CNB Releases', $cnbJson.tag_name) -ForegroundColor Cyan
  } catch {
    Write-Host ("  {0,-28} : 需 CNB_TOKEN 鉴权或探测失败 ({1})" -f 'Tencent CNB Releases', $_.Exception.Message) -ForegroundColor DarkGray
  }

  Write-Host "`n=== 3. Git 安全红线检查 ===" -ForegroundColor Cyan
  Push-Location $repoRoot
  try {
    $staged = @(git diff --cached --name-only)
    $forbidden = @($staged | Where-Object { $_ -like 'promo/*' -or $_ -like '.github/workflows/*' })
    if ($forbidden.Count -gt 0) {
      Write-Host ("  [BLOCK] 检测到禁止提交路径已暂存：{0}" -f ($forbidden -join ', ')) -ForegroundColor Red
    } else {
      Write-Host "  [OK] 暂存区未包含 promo/ 或 .github/workflows/" -ForegroundColor Green
    }
  } finally {
    Pop-Location
  }
}

if ($AuditOnly) {
  Run-Audit
  exit 0
}

if ([string]::IsNullOrWhiteSpace($Version)) {
  $localMap = Get-LocalVersions
  $Version = $localMap['package.json']
  if ([string]::IsNullOrWhiteSpace($Version) -or $Version -eq '<missing>') {
    throw '请通过 -Version 指定目标版本号（例如 -Version 0.7.7）。'
  }
  Write-Host "未显式指定 -Version，沿用 package.json 当前版本：$Version" -ForegroundColor DarkGray
}

$Tag = "v$Version"
$verRe = '\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?'

# 1. 同步 9 处版本号（含官网资源防缓存查询串 ?v=）
if ($BumpVersion) {
  Write-Host "`n[Step 1] 同步全部 9 处版本号到 $Version ..." -ForegroundColor Cyan
  $replaceFirst = {
    param([string]$rel, [string]$pat, [string]$rep, [int]$count = 1)
    $raw = Read-Utf8 $rel
    $re = [regex]::new($pat)
    $next = $re.Replace($raw, $rep, $count)
    if ($next -eq $raw -and -not $re.IsMatch($raw)) {
      throw "未能匹配版本字段：$rel ($pat)"
    }
    Write-Utf8 $rel $next
  }

  & $replaceFirst 'package.json'              ('"version"\s*:\s*"' + $verRe + '"')         ('"version": "' + $Version + '"') 1
  & $replaceFirst 'package-lock.json'         ('"version"\s*:\s*"' + $verRe + '"')         ('"version": "' + $Version + '"') 2
  & $replaceFirst 'src-tauri\Cargo.toml'      ('(?m)^version\s*=\s*"' + $verRe + '"')      ('version = "' + $Version + '"') 1
  & $replaceFirst 'src-tauri\tauri.conf.json' ('"version"\s*:\s*"' + $verRe + '"')         ('"version": "' + $Version + '"') 1
  & $replaceFirst 'website\index.html'        ('id="portable-ver-pill">v' + $verRe + '<')  ('id="portable-ver-pill">v' + $Version + '<') 1
  & $replaceFirst 'website\index.html'        ('\?v=' + $verRe)                            ('?v=' + $Version) 10
  & $replaceFirst 'website\download-config.js' ("fallbackVersion:\s*'" + $verRe + "'")     ("fallbackVersion: '" + $Version + "'") 1
  & $replaceFirst 'website\app.js'            ("fallbackVersion\s*\|\|\s*'" + $verRe + "'") ("fallbackVersion || '" + $Version + "'") 1
  & $replaceFirst 'src\state\storeShared.ts'  ("APP_FALLBACK_VERSION\s*=\s*typeof\s+__APP_VERSION__\s*===\s*'string'\s*\?\s*__APP_VERSION__\s*:\s*'" + $verRe + "'") ("APP_FALLBACK_VERSION = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '" + $Version + "'") 1
}

# 强制检查全部 8 处版本已对齐目标版本
$afterLocal = Get-LocalVersions
$drift = @($afterLocal.GetEnumerator() | Where-Object { $_.Value -ne $Version })
if ($drift.Count -gt 0) {
  $detail = ($drift | ForEach-Object { "$($_.Key)=$($_.Value)" }) -join '; '
  throw "版本一致性校验未通过（期望 $Version）：$detail`n请添加 -BumpVersion 自动同步全部版本文件。"
}
Write-Host "[OK] 全部 9 处本地版本字段已对齐：$Version" -ForegroundColor Green

# 2. Git 暂存区安全红线检查
Push-Location $repoRoot
try {
  $staged = @(git diff --cached --name-only)
  $forbidden = @($staged | Where-Object { $_ -like 'promo/*' -or $_ -like '.github/workflows/*' })
  if ($forbidden.Count -gt 0) {
    throw ("安全红线拦截：严禁暂存 promo/ 或 .github/workflows/，当前已暂存：{0}" -f ($forbidden -join ', '))
  }
} finally {
  Pop-Location
}

# 3. 质量校验闸门
if (-not $SkipChecks) {
  Write-Host "`n[Step 2] 执行全量质量校验（website / tsc / vite / npm test / cargo test）..." -ForegroundColor Cyan
  Push-Location $repoRoot
  try {
    node --check website/app.js
    if ($LASTEXITCODE -ne 0) { throw 'node --check website/app.js 失败' }
    npm.cmd run build
    if ($LASTEXITCODE -ne 0) { throw 'npm run build 失败' }
    npm.cmd test
    if ($LASTEXITCODE -ne 0) { throw 'npm test 失败' }
    Push-Location (Join-Path $repoRoot 'src-tauri')
    try {
      cargo test -- --test-threads=1
      if ($LASTEXITCODE -ne 0) { throw 'cargo test 失败' }
    } finally {
      Pop-Location
    }
  } finally {
    Pop-Location
  }
  Write-Host '[OK] 全部前端与 Rust 单元测试通过！' -ForegroundColor Green
} else {
  Write-Host '[Step 2] 已跳过质量校验 (-SkipChecks)' -ForegroundColor Yellow
}

# 4. 构建便携单文件并生成 release-assets/ + website/releases/latest/
$portableName = "Cleara-$Tag-windows-x64-portable.exe"
$assetsDir = Join-Path $repoRoot 'release-assets'
$webLatestDir = Join-Path $repoRoot 'website\releases\latest'
$portableAsset = Join-Path $assetsDir $portableName
$shaFile = Join-Path $assetsDir 'SHA256SUMS.txt'
$latestFile = Join-Path $assetsDir 'latest.json'

if (-not $SkipBuild) {
  Write-Host "`n[Step 3] 构建单文件便携版（tauri build --no-bundle）并打包发布产物 ..." -ForegroundColor Cyan
  Push-Location $repoRoot
  try {
    npm.cmd run tauri build -- --no-bundle
    if ($LASTEXITCODE -ne 0) { throw 'tauri build 失败' }
  } finally {
    Pop-Location
  }

  $builtExe = Join-Path $repoRoot 'src-tauri\target\release\cleara.exe'
  if (-not (Test-Path -LiteralPath $builtExe -PathType Leaf)) {
    throw "未找到编译产物：$builtExe"
  }

  New-Item -ItemType Directory -Force -Path $assetsDir | Out-Null
  New-Item -ItemType Directory -Force -Path $webLatestDir | Out-Null

  # 清理旧版本便携 exe，避免 website/releases/latest 残留冗余历史大文件
  Get-ChildItem -LiteralPath $assetsDir -Filter 'Cleara-v*-windows-x64-portable.exe' -ErrorAction SilentlyContinue | Remove-Item -Force
  Get-ChildItem -LiteralPath $webLatestDir -Filter 'Cleara-v*-windows-x64-portable.exe' -ErrorAction SilentlyContinue | Remove-Item -Force

  $fixedPortableName = 'Cleara-windows-x64-portable.exe'
  Copy-Item -LiteralPath $builtExe -Destination $portableAsset -Force
  Copy-Item -LiteralPath $builtExe -Destination (Join-Path $webLatestDir $portableName) -Force
  Copy-Item -LiteralPath $builtExe -Destination (Join-Path $webLatestDir $fixedPortableName) -Force

  $bytes = (Get-Item -LiteralPath $portableAsset).Length
  $sha256 = (Get-FileHash -LiteralPath $portableAsset -Algorithm SHA256).Hash.ToLowerInvariant()

  $releaseNotes = $Notes
  if (-not [string]::IsNullOrWhiteSpace($NotesFile)) {
    $nf = if ([System.IO.Path]::IsPathRooted($NotesFile)) { $NotesFile } else { Join-Path $repoRoot $NotesFile }
    $releaseNotes = [System.IO.File]::ReadAllText($nf, $utf8NoBom).Trim()
  }
  if ([string]::IsNullOrWhiteSpace($releaseNotes)) {
    $releaseNotes = "Cleara $Tag Windows 64 位单文件绿色便携版"
  }

  $shaLine = "$sha256  $portableName`n"
  [System.IO.File]::WriteAllText($shaFile, $shaLine, $utf8NoBom)
  [System.IO.File]::WriteAllText((Join-Path $webLatestDir 'SHA256SUMS.txt'), $shaLine, $utf8NoBom)

  $manifestObj = [ordered]@{
    tag         = $Tag
    version     = $Version
    publishedAt = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
    notes       = $releaseNotes
    portable    = [ordered]@{
      file   = $portableName
      sha256 = $sha256
      bytes  = [int64]$bytes
    }
  }
  $manifestJson = ($manifestObj | ConvertTo-Json -Depth 6) + "`n"
  [System.IO.File]::WriteAllText($latestFile, $manifestJson, $utf8NoBom)

  # Cloudflare Pages 同域清单显式写入带版本号的不可变下载 URL，彻底避免热更新命中旧版 5 分钟边缘缓存
  $webManifestObj = [ordered]@{
    tag         = $Tag
    version     = $Version
    publishedAt = $manifestObj.publishedAt
    notes       = $releaseNotes
    portable    = [ordered]@{
      file   = $portableName
      url    = "$PagesOrigin/releases/latest/$portableName"
      sha256 = $sha256
      bytes  = [int64]$bytes
    }
  }
  $webManifestJson = ($webManifestObj | ConvertTo-Json -Depth 6) + "`n"
  [System.IO.File]::WriteAllText((Join-Path $webLatestDir 'latest.json'), $webManifestJson, $utf8NoBom)

  Write-Host ("[OK] 产物打包完成：{0} ({1} bytes, sha256={2})" -f $portableName, $bytes, $sha256) -ForegroundColor Green
} else {
  Write-Host '[Step 3] 已跳过构建打包 (-SkipBuild)' -ForegroundColor Yellow
}

# 5. 可选：发布至腾讯 CNB（先于 Cloudflare Pages 执行，以便 latest.json 写入 cnbUrl）
if ($PublishCnb) {
  Write-Host "`n[Step 4] 同步发布至腾讯 CNB ($CnbRepo / $Tag) ..." -ForegroundColor Cyan
  if ([string]::IsNullOrWhiteSpace($CnbToken)) {
    throw '启用了 -PublishCnb，但未提供 $env:CNB_TOKEN 或 -CnbToken。'
  }
  $cnbScript = Join-Path $PSScriptRoot 'publish-cnb.ps1'
  & $cnbScript -Tag $Tag -Repo $CnbRepo -Token $CnbToken -UpdateWebsiteConfig
  if ($LASTEXITCODE -ne 0) { throw 'publish-cnb.ps1 执行失败' }
}

# 6. 可选：发布至 GitHub Releases（纯 PowerShell REST API，免依赖 gh CLI）
if ($PublishGitHub) {
  Write-Host "`n[Step 5] 同步发布至 GitHub Releases ($GitHubRepo / $Tag) ..." -ForegroundColor Cyan
  if ([string]::IsNullOrWhiteSpace($GitHubToken)) {
    throw '启用了 -PublishGitHub，但未提供 $env:GITHUB_TOKEN 或 -GitHubToken（需 repo / contents:write 权限）。'
  }
  foreach ($f in @($portableAsset, $shaFile, $latestFile)) {
    if (-not (Test-Path -LiteralPath $f -PathType Leaf)) { throw "缺少发布文件：$f" }
  }

  $ghHeaders = @{
    Authorization          = "Bearer $GitHubToken"
    Accept                 = 'application/vnd.github+json'
    'X-GitHub-Api-Version' = '2022-11-28'
    'User-Agent'           = 'Cleara-Release-Script/1.0'
  }
  $ghRel = $null
  try {
    $resp = Invoke-WebRequest -Method Get -Uri "https://api.github.com/repos/$GitHubRepo/releases/tags/$Tag" -Headers $ghHeaders -UseBasicParsing -TimeoutSec 30
    $ghRel = $resp.Content | ConvertFrom-Json
    Write-Host "  已存在 GitHub Release ID: $($ghRel.id)" -ForegroundColor DarkGray
  } catch {
    $code = if ($_.Exception.Response) { [int]$_.Exception.Response.StatusCode } else { 0 }
    if ($code -ne 404) { throw "查询 GitHub Release 失败 (HTTP $code)：$($_.Exception.Message)" }
  }

  $manifestRead = (Get-Content -LiteralPath $latestFile -Raw -Encoding UTF8) | ConvertFrom-Json
  $relBody = "Cleara $Tag Windows x64 单文件绿色便携版（免安装，默认零管理员权限）。`n`n### 更新说明`n$($manifestRead.notes)`n`n### 完整性校验 (SHA-256)`n``````text`n$($manifestRead.portable.sha256)  $portableName`n``````"

  if ($null -eq $ghRel) {
    $payload = @{
      tag_name         = $Tag
      target_commitish = 'main'
      name             = "Cleara $Tag"
      body             = $relBody
      draft            = $false
      prerelease       = $false
      make_latest      = 'true'
    } | ConvertTo-Json -Depth 4
    $resp = Invoke-WebRequest -Method Post -Uri "https://api.github.com/repos/$GitHubRepo/releases" -Headers $ghHeaders -ContentType 'application/json; charset=utf-8' -Body ($utf8NoBom.GetBytes($payload)) -UseBasicParsing -TimeoutSec 30
    $ghRel = $resp.Content | ConvertFrom-Json
    Write-Host "  已创建 GitHub Release ID: $($ghRel.id)" -ForegroundColor Green
  }

  $uploadBase = ([string]$ghRel.upload_url) -replace '\{\?.*\}$', ''
  $existingAssets = @($ghRel.assets)
  foreach ($assetPath in @($portableAsset, $shaFile, $latestFile)) {
    $assetName = Split-Path -Leaf $assetPath
    $old = $existingAssets | Where-Object { $_.name -eq $assetName } | Select-Object -First 1
    if ($old) {
      Invoke-WebRequest -Method Delete -Uri "https://api.github.com/repos/$GitHubRepo/releases/assets/$($old.id)" -Headers $ghHeaders -UseBasicParsing -TimeoutSec 30 | Out-Null
    }
    $ct = if ($assetName.EndsWith('.json')) { 'application/json' } elseif ($assetName.EndsWith('.txt')) { 'text/plain' } else { 'application/octet-stream' }
    $uploadUri = "${uploadBase}?name=$([Uri]::EscapeDataString($assetName))"
    Write-Host "  上传 GitHub Release 附件：$assetName ..."
    Invoke-WebRequest -Method Post -Uri $uploadUri -Headers $ghHeaders -InFile $assetPath -ContentType $ct -UseBasicParsing -TimeoutSec 300 | Out-Null
  }
  Write-Host "[OK] GitHub Release 已同步：https://github.com/$GitHubRepo/releases/tag/$Tag" -ForegroundColor Green
}

# 7. 可选：部署 Cloudflare Pages 并轮询验证线上生效
if ($DeployPages) {
  Write-Host "`n[Step 6] 部署 website/ 到 Cloudflare Pages ($PagesProject) ..." -ForegroundColor Cyan
  Push-Location $repoRoot
  try {
    npx.cmd wrangler pages deploy website --project-name $PagesProject --branch main --commit-dirty=true
    if ($LASTEXITCODE -ne 0) { throw 'wrangler pages deploy 失败' }
  } finally {
    Pop-Location
  }

  $expected = (Get-Content -LiteralPath $latestFile -Raw -Encoding UTF8) | ConvertFrom-Json
  Write-Host "  等待 Cloudflare 边缘节点生效并校验 $PagesOrigin/releases/latest/latest.json ..." -ForegroundColor DarkGray
  $verified = $false
  for ($try = 1; $try -le 12; $try++) {
    Start-Sleep -Seconds 4
    try {
      $liveRaw = Fetch-Utf8Text "$PagesOrigin/releases/latest/latest.json?t=$([DateTimeOffset]::UtcNow.ToUnixTimeSeconds())"
      $live = $liveRaw | ConvertFrom-Json
      if ($live.tag -eq $Tag -and $live.portable.sha256 -eq $expected.portable.sha256) {
        $verified = $true
        break
      }
      Write-Host ("  第 {0}/12 次轮询：线上仍为 {1}，继续等待..." -f $try, $live.tag) -ForegroundColor DarkGray
    } catch {
      Write-Host ("  第 {0}/12 次轮询暂未就绪：{1}" -f $try, $_.Exception.Message) -ForegroundColor DarkGray
    }
  }
  if (-not $verified) {
    throw "Cloudflare Pages 线上 latest.json 在 48 秒内未收敛到 $Tag，请手动检查部署状态。"
  }

  # 实测下载并校验真实 SHA-256（同时验证带版本号直链与固定别名直链，含边缘 POP 传播重试，杜绝客户端热更新校验失败）
  $verifyUrls = @(
    "$PagesOrigin/releases/latest/$portableName",
    "$PagesOrigin/releases/latest/Cleara-windows-x64-portable.exe"
  )
  foreach ($u in $verifyUrls) {
    $shaOk = $false
    $lastErr = ''
    for ($attempt = 1; $attempt -le 6; $attempt++) {
      $tmpVerify = Join-Path $env:TEMP ("cleara-verify-" + [Guid]::NewGuid().ToString('N') + '.exe')
      try {
        $bustU = "${u}?t=$([DateTimeOffset]::UtcNow.ToUnixTimeSeconds())&r=$attempt"
        Invoke-WebRequest -Uri $bustU -OutFile $tmpVerify -UseBasicParsing -TimeoutSec 120
        $actualSha = (Get-FileHash -LiteralPath $tmpVerify -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($actualSha -eq $expected.portable.sha256) {
          $shaOk = $true
          Write-Host "  [SHA OK] $u" -ForegroundColor Green
          break
        }
        $lastErr = "线上文件 SHA-256 校验失败 ($u)：期望 $($expected.portable.sha256)，实际 $actualSha"
        Write-Host ("  第 {0}/6 次校验未收敛，5 秒后重试：{1}" -f $attempt, $lastErr) -ForegroundColor DarkGray
      } catch {
        $lastErr = "下载校验失败 ($u)：$($_.Exception.Message)"
        Write-Host ("  第 {0}/6 次下载失败，5 秒后重试：{1}" -f $attempt, $lastErr) -ForegroundColor DarkGray
      } finally {
        if (Test-Path -LiteralPath $tmpVerify) { Remove-Item -LiteralPath $tmpVerify -Force -ErrorAction SilentlyContinue }
      }
      if ($attempt -lt 6) { Start-Sleep -Seconds 5 }
    }
    if (-not $shaOk) {
      throw $lastErr
    }
  }
  Write-Host "[OK] Cloudflare Pages 线上已生效且双直链 SHA-256 全部通过：$Tag ($($expected.portable.sha256))" -ForegroundColor Green
}

Write-Host "`nCleara $Tag 发布流程执行完毕！" -ForegroundColor Green
