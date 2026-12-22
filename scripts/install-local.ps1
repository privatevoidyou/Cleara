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

# 若旧版 Cleara 正在常驻运行，先平稳停止并等待进程退出以释放可执行文件锁
$running = @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -ieq "cleara" })
if ($running.Count -gt 0) {
    foreach ($p in $running) {
        try {
            Stop-Process -Id $p.Id -Force -ErrorAction Stop
        } catch {
            # 若旧实例以管理员权限运行，普通权限会拒绝结束，稍后统一检测并给出明确提示
        }
    }
    $deadline = (Get-Date).AddSeconds(5)
    while ((Get-Date) -lt $deadline) {
        $left = @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -ieq "cleara" })
        if ($left.Count -eq 0) { break }
        Start-Sleep -Milliseconds 150
    }
    $stillRunning = @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -ieq "cleara" })
    if ($stillRunning.Count -gt 0) {
        $pids = ($stillRunning | ForEach-Object { $_.Id }) -join ', '
        Write-Error "旧版 Cleara 仍在运行（PID: $pids），可能正以管理员权限运行导致无法自动结束。请先右键托盘退出 Cleara，或以管理员身份运行本脚本。"
        exit 1
    }
}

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
    # 重置任务管理器「启动应用」的禁用标记，避免曾被禁用导致自启静默失效
    $approvedKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run"
    if (-not (Test-Path $approvedKey)) {
        New-Item -Path $approvedKey -Force | Out-Null
    }
    $enabledBytes = [byte[]](2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0)
    New-ItemProperty -Path $approvedKey -Name "Cleara" -PropertyType Binary -Value $enabledBytes -Force | Out-Null
    Write-Host "[Cleara] 已注册当前用户开机静默驻留托盘（无需管理员权限）"
}
