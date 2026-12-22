<#
.SYNOPSIS
  一键将 Cleara 源码、标签及单文件便携版 Release 同步发布至腾讯 CNB (https://cnb.cool/mitumao/Cleara)。

.DESCRIPTION
  1. 通过临时 Authorization 请求头（绝不写入 .git/config）将 main 分支与指定 Tag 推送到 cnb 远程；
  2. 调用 CNB OpenAPI (https://api.cnb.cool) 获取或创建对应 Tag 的 Release；
  3. 按 CNB 3 步预签名协议上传 Cleara-<Tag>-windows-x64-portable.exe、SHA256SUMS.txt、latest.json（ttl=0 永久保留）；
  4. 匿名探测下载直链，验证无需登录即可下载并输出实际 302 跳转目标域名；
  5. 可选开启 -UpdateWebsiteConfig，自动将 website/download-config.js 与 latest.json 切换为 CNB 国内高速主下载源。

.PARAMETER Tag
  目标发布标签，例如 v0.7.0 或 v0.7.1。

.PARAMETER Repo
  CNB 仓库路径，默认 mitumao/Cleara。

.PARAMETER Token
  CNB 访问令牌（默认读取 $env:CNB_TOKEN），需勾选权限：repo-code:rw、repo-release:rw。

.PARAMETER AssetsDir
  本地产物目录，默认 release-assets。

.PARAMETER SkipGitPush
  跳过 git push（例如仅补传 Release 附件时使用）。

.PARAMETER UpdateWebsiteConfig
  上传并匿名验证通过后，自动写入 latest.json 的 portable.cnbUrl 并启用 website/download-config.js 的 preferCnbDownload。

.EXAMPLE
  $env:CNB_TOKEN = "你的CNB访问令牌"
  powershell -ExecutionPolicy Bypass -File scripts/publish-cnb.ps1 -Tag v0.7.0 -UpdateWebsiteConfig
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)]
  [ValidatePattern('^v\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$')]
  [string]$Tag,

  [string]$Repo = 'mitumao/Cleara',

  [string]$Token = $env:CNB_TOKEN,

  [string]$AssetsDir = 'release-assets',

  [switch]$SkipGitPush,

  [switch]$UpdateWebsiteConfig
)

$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

if ([string]::IsNullOrWhiteSpace($Token)) {
  throw '缺少 CNB 访问令牌：请先设置环境变量 $env:CNB_TOKEN 或通过 -Token 传入（需权限 repo-code:rw 与 repo-release:rw）。'
}

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$assetsPath = if ([System.IO.Path]::IsPathRooted($AssetsDir)) { $AssetsDir } else { Join-Path $repoRoot $AssetsDir }
$portableName = "Cleara-$Tag-windows-x64-portable.exe"
$portableFile = Join-Path $assetsPath $portableName
$shaFile = Join-Path $assetsPath 'SHA256SUMS.txt'
$latestFile = Join-Path $assetsPath 'latest.json'

foreach ($f in @($portableFile, $shaFile, $latestFile)) {
  if (-not (Test-Path -LiteralPath $f -PathType Leaf)) {
    throw "缺少发布产物文件：$f`n请先按 docs/DEPLOY_CLOUDFLARE_GITHUB.md 生成 release-assets/ 产物后再运行本脚本。"
  }
}

$apiBase = 'https://api.cnb.cool'
$cnbHeaders = @{
  Authorization = "Bearer $Token"
  Accept        = 'application/vnd.cnb.api+json'
}

function Invoke-CnbJson {
  param(
    [string]$Method,
    [string]$Uri,
    [object]$Body = $null
  )
  $params = @{
    Method          = $Method
    Uri             = $Uri
    Headers         = $cnbHeaders
    UseBasicParsing = $true
    TimeoutSec      = 30
  }
  if ($null -ne $Body) {
    $json = $Body | ConvertTo-Json -Depth 6 -Compress
    $params.ContentType = 'application/json; charset=utf-8'
    $params.Body = [System.Text.Encoding]::UTF8.GetBytes($json)
  }
  $resp = Invoke-WebRequest @params
  if ([string]::IsNullOrWhiteSpace($resp.Content)) { return $null }
  return ($resp.Content | ConvertFrom-Json)
}

# 1. 推送代码与 Tag 至 CNB（不落盘凭据）
if (-not $SkipGitPush) {
  Write-Host "[1/4] 推送 main 分支与标签 $Tag 至 https://cnb.cool/$Repo.git ..." -ForegroundColor Cyan
  Push-Location $repoRoot
  try {
    $remotes = git remote
    if (-not ($remotes -contains 'cnb')) {
      git remote add cnb "https://cnb.cool/$Repo.git"
    }
    $basic = [Convert]::ToBase64String([System.Text.Encoding]::ASCII.GetBytes("cnb:$Token"))
    $prevCount = $env:GIT_CONFIG_COUNT
    $prevKey0 = $env:GIT_CONFIG_KEY_0
    $prevVal0 = $env:GIT_CONFIG_VALUE_0
    try {
      $env:GIT_CONFIG_COUNT = '1'
      $env:GIT_CONFIG_KEY_0 = 'http.https://cnb.cool/.extraHeader'
      $env:GIT_CONFIG_VALUE_0 = "Authorization: Basic $basic"
      git push cnb main
      if ($LASTEXITCODE -ne 0) { throw 'git push cnb main 失败，请检查令牌是否包含 repo-code:rw 权限。' }
      git push cnb "refs/tags/$Tag"
      if ($LASTEXITCODE -ne 0) { throw "git push cnb $Tag 失败，请确认本地存在标签 $Tag。" }
    } finally {
      $env:GIT_CONFIG_COUNT = $prevCount
      $env:GIT_CONFIG_KEY_0 = $prevKey0
      $env:GIT_CONFIG_VALUE_0 = $prevVal0
    }
  } finally {
    Pop-Location
  }
} else {
  Write-Host '[1/4] 已跳过 git push (-SkipGitPush)' -ForegroundColor Yellow
}

# 2. 获取或创建 Release
Write-Host "[2/4] 检查或创建 CNB Release ($Tag) ..." -ForegroundColor Cyan
$release = $null
try {
  $release = Invoke-CnbJson -Method Get -Uri "$apiBase/$Repo/-/releases/tags/$Tag"
  Write-Host "      已存在 Release ID: $($release.id)" -ForegroundColor DarkGray
} catch {
  $status = $null
  if ($_.Exception.Response) { $status = [int]$_.Exception.Response.StatusCode }
  if ($status -ne 404) {
    throw "查询 CNB Release 失败 (HTTP $status)：$($_.Exception.Message)"
  }
}

if ($null -eq $release -or [string]::IsNullOrWhiteSpace([string]$release.id)) {
  $bodyText = "Cleara $Tag 单文件绿色便携版（Windows x64，免安装，默认零管理员权限）。`n校验指纹见附件 SHA256SUMS.txt。"
  $release = Invoke-CnbJson -Method Post -Uri "$apiBase/$Repo/-/releases" -Body @{
    tag_name         = $Tag
    target_commitish = 'main'
    name             = "Cleara $Tag"
    body             = $bodyText
    draft            = $false
    prerelease       = $false
    make_latest      = 'true'
  }
  Write-Host "      已创建 Release ID: $($release.id)" -ForegroundColor Green
}

$releaseId = [string]$release.id
if ([string]::IsNullOrWhiteSpace($releaseId)) {
  throw '未能从 CNB API 获取有效的 release_id。'
}

# 3. 3 步预签名上传附件（永久保留 ttl=0）
function Upload-CnbAsset {
  param(
    [string]$ReleaseId,
    [string]$FilePath
  )
  $info = Get-Item -LiteralPath $FilePath
  $name = $info.Name
  $size = [int64]$info.Length
  Write-Host ("      上传 {0} ({1:N2} MB) ..." -f $name, ($size / 1MB))

  $up = Invoke-CnbJson -Method Post -Uri "$apiBase/$Repo/-/releases/$ReleaseId/asset-upload-url" -Body @{
    asset_name = $name
    size       = $size
    overwrite  = $true
    ttl        = 0
  }
  if (-not $up.upload_url -or -not $up.verify_url) {
    throw "CNB 未返回有效的 upload_url / verify_url：$($up | ConvertTo-Json -Compress)"
  }

  # 预签名 COS/对象存储地址不得携带 CNB Authorization 头
  Invoke-WebRequest -Method Put -Uri $up.upload_url -InFile $FilePath -ContentType 'application/octet-stream' -UseBasicParsing -TimeoutSec 300 | Out-Null

  $verifyUri = [string]$up.verify_url
  if ($verifyUri.StartsWith('/')) { $verifyUri = "$apiBase$verifyUri" }
  if ($verifyUri -notmatch '(\?|&)ttl=') {
    $sep = if ($verifyUri.Contains('?')) { '&' } else { '?' }
    $verifyUri = "$verifyUri${sep}ttl=0"
  }
  Invoke-WebRequest -Method Post -Uri $verifyUri -Headers $cnbHeaders -UseBasicParsing -TimeoutSec 30 | Out-Null
  Write-Host "      OK: $name" -ForegroundColor Green
}

Write-Host '[3/4] 上传 Release 便携包与校验文件到腾讯 CNB ...' -ForegroundColor Cyan
$cnbDownloadUrl = "https://cnb.cool/$Repo/-/releases/download/$Tag/$portableName"

Upload-CnbAsset -ReleaseId $releaseId -FilePath $portableFile
Upload-CnbAsset -ReleaseId $releaseId -FilePath $shaFile

# 4. 匿名直链探测（先确认免登录可下且 PE 头 MZ 有效，再落盘 website 配置并上传 latest.json）
Write-Host "[4/4] 匿名校验国内下载直链：$cnbDownloadUrl" -ForegroundColor Cyan
$req = [System.Net.HttpWebRequest]::Create($cnbDownloadUrl)
$req.Method = 'GET'
$req.AllowAutoRedirect = $false
$req.Timeout = 15000
try {
  $resp = $req.GetResponse()
  $code = [int]$resp.StatusCode
  $loc = $resp.Headers['Location']
  $resp.Close()
} catch [System.Net.WebException] {
  if ($_.Exception.Response) {
    $resp = $_.Exception.Response
    $code = [int]$resp.StatusCode
    $loc = $resp.Headers['Location']
    $resp.Close()
  } else {
    throw
  }
}

Write-Host "      匿名探测状态码: HTTP $code" -ForegroundColor Green
if ($loc) {
  $locUri = [Uri]::new([Uri]$cnbDownloadUrl, $loc)
  Write-Host "      302 重定向目标域名: $($locUri.Host)" -ForegroundColor Yellow
}

if ($code -notin @(200, 301, 302, 307, 308)) {
  throw "匿名下载校验未通过 (HTTP $code)，请确认 CNB 仓库 $Repo 为公开仓库且附件已生效（未修改 website/ 配置文件）。"
}

$verifyTarget = if ($loc) { ([Uri]::new([Uri]$cnbDownloadUrl, $loc)).AbsoluteUri } else { $cnbDownloadUrl }
$req2 = [System.Net.HttpWebRequest]::Create($verifyTarget)
$req2.Method = 'GET'
$req2.AddRange(0, 1)
$req2.Timeout = 15000
$resp2 = $req2.GetResponse()
$st2 = $resp2.GetResponseStream()
$magic = New-Object byte[] 2
$readN = $st2.Read($magic, 0, 2)
$st2.Close()
$resp2.Close()
if ($readN -lt 2 -or $magic[0] -ne 0x4D -or $magic[1] -ne 0x5A) {
  throw "匿名下载返回内容非有效 Windows 可执行文件（缺少 MZ 头），请检查 CNB 仓库是否公开（未修改 website/ 配置文件）。"
}
Write-Host '      PE 文件头 (MZ) 校验通过，确认免登录可直下！' -ForegroundColor Green

if ($UpdateWebsiteConfig) {
  $utf8NoBom = [System.Text.UTF8Encoding]::new($false)
  $latestObj = Get-Content -LiteralPath $latestFile -Raw -Encoding UTF8 | ConvertFrom-Json
  if ($latestObj.portable) {
    $latestObj.portable | Add-Member -NotePropertyName 'cnbUrl' -NotePropertyValue $cnbDownloadUrl -Force
  }
  $newJson = ($latestObj | ConvertTo-Json -Depth 6) + "`n"
  [System.IO.File]::WriteAllText($latestFile, $newJson, $utf8NoBom)
  $webLatest = Join-Path $repoRoot 'website\releases\latest\latest.json'
  if (Test-Path -LiteralPath (Split-Path $webLatest -Parent)) {
    # 保留 website/releases/latest/latest.json 中原有的不可变 Cloudflare portable.url，绝不覆盖丢失
    $webObj = if (Test-Path -LiteralPath $webLatest -PathType Leaf) {
      Get-Content -LiteralPath $webLatest -Raw -Encoding UTF8 | ConvertFrom-Json
    } else {
      $latestObj
    }
    if ($webObj.portable) {
      $webObj.portable | Add-Member -NotePropertyName 'cnbUrl' -NotePropertyValue $cnbDownloadUrl -Force
    }
    $webNewJson = ($webObj | ConvertTo-Json -Depth 6) + "`n"
    [System.IO.File]::WriteAllText($webLatest, $webNewJson, $utf8NoBom)
  }
}

Upload-CnbAsset -ReleaseId $releaseId -FilePath $latestFile

if ($UpdateWebsiteConfig) {
  $cfgPath = Join-Path $repoRoot 'website\download-config.js'
  $cfgRaw = Get-Content -LiteralPath $cfgPath -Raw -Encoding UTF8
  $cfgUpdated = $cfgRaw -replace 'preferCnbDownload\s*:\s*false', 'preferCnbDownload: true'
  $utf8NoBom = [System.Text.UTF8Encoding]::new($false)
  [System.IO.File]::WriteAllText($cfgPath, $cfgUpdated, $utf8NoBom)
  Write-Host '已更新 latest.json (cnbUrl) 并启用 website/download-config.js 的 preferCnbDownload: true。' -ForegroundColor Green
  Write-Host '下一步请运行以下命令刷新 Cloudflare Pages 官网：' -ForegroundColor Cyan
  Write-Host '  npx.cmd wrangler pages deploy website --project-name cleara-app --branch main --commit-dirty=true'
}

Write-Host "`nCNB 发布完成！下载直链：$cnbDownloadUrl" -ForegroundColor Green
