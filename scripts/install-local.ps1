param(
    [switch]$EnableAutostart,
    [string]$SourceExe = ""
)

$ErrorActionPreference = "Stop"

$repoRoot = Split-Path -Parent $PSScriptRoot
if ([string]::IsNullOrWhiteSpace($SourceExe)) {
    $targetBuild = Join-Path $repoRoot "src-tauri\target\release\cleara.exe"
    if (Test-Path -LiteralPath $targetBuild) {
        $SourceExe = $targetBuild
    } else {
        $latestPortable = Get-ChildItem -Path (Join-Path $repoRoot "release-assets") -Filter "Cleara-*-windows-x64-portable.exe" -ErrorAction SilentlyContinue |
            Sort-Object LastWriteTime -Descending |
            Select-Object -First 1
        if ($latestPortable) {
            $SourceExe = $latestPortable.FullName
        }
    }
}

if ([string]::IsNullOrWhiteSpace($SourceExe) -or -not (Test-Path -LiteralPath $SourceExe)) {
    Write-Error "未找到已编译的 cleara.exe，请先执行 npm run tauri build -- --no-bundle。"
    exit 1
}

$installDir = Join-Path $env:LOCALAPPDATA "Cleara"
$targetExe = Join-Path $installDir "Cleara.exe"

# 若旧版 Cleara 正在常驻运行，先平稳停止以释放可执行文件锁
Get-Process -ErrorAction SilentlyContinue |
    Where-Object { $_.ProcessName -ieq "cleara" } |
    Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep -Milliseconds 300

if (-not (Test-Path -LiteralPath $installDir)) {
    New-Item -ItemType Directory -Path $installDir -Force | Out-Null
}

Remove-Item -LiteralPath "$targetExe.old" -Force -ErrorAction SilentlyContinue
Copy-Item -LiteralPath $SourceExe -Destination $targetExe -Force
Write-Host "[Cleara] 已安装最新便携版到: $targetExe"

$wsh = New-Object -ComObject WScript.Shell

$desktopDir = [Environment]::GetFolderPath("Desktop")
if ($desktopDir -and (Test-Path -LiteralPath $desktopDir)) {
    $desktopLnk = Join-Path $desktopDir "Cleara.lnk"
    $sc = $wsh.CreateShortcut($desktopLnk)
    $sc.TargetPath = $targetExe
    $sc.WorkingDirectory = $installDir
    $sc.IconLocation = "$targetExe,0"
    $sc.Description = "Cleara - 磁盘垃圾清理、软件卸载与内存加速"
    $sc.Save()
    Write-Host "[Cleara] 已更新桌面快捷方式: $desktopLnk"
}

$startMenuDir = Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs"
if (Test-Path -LiteralPath $startMenuDir) {
    $startLnk = Join-Path $startMenuDir "Cleara.lnk"
    $sc2 = $wsh.CreateShortcut($startLnk)
    $sc2.TargetPath = $targetExe
    $sc2.WorkingDirectory = $installDir
    $sc2.IconLocation = "$targetExe,0"
    $sc2.Description = "Cleara - 磁盘垃圾清理、软件卸载与内存加速"
    $sc2.Save()
    Write-Host "[Cleara] 已更新开始菜单快捷方式: $startLnk"
}

if ($EnableAutostart) {
    $runKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run"
    if (-not (Test-Path $runKey)) {
        New-Item -Path $runKey -Force | Out-Null
    }
    Set-ItemProperty -Path $runKey -Name "Cleara" -Value "`"$targetExe`" --tray"
    Write-Host "[Cleara] 已注册当前用户开机静默驻留托盘（无需管理员权限）"
}
