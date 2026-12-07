param(
  [switch]$Uninstall,
  [string]$TaskName = "LeagueCardAutoSync",
  [string]$NodePath = (Get-Command node -ErrorAction Stop).Source
)

$ErrorActionPreference = "Stop"
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$WatcherScript = Join-Path $RepoRoot "src\watcher.mjs"

if ($Uninstall) {
  Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
  Write-Host "已卸载开机静默同步任务：$TaskName"
  exit 0
}

$Action = New-ScheduledTaskAction -Execute $NodePath -Argument "`"$WatcherScript`"" -WorkingDirectory $RepoRoot
$Trigger = New-ScheduledTaskTrigger -AtLogOn
$Principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Highest
$Settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 2)

Register-ScheduledTask -TaskName $TaskName -Action $Action -Trigger $Trigger -Principal $Principal -Settings $Settings -Force | Out-Null
Write-Host "已注册开机静默同步任务：$TaskName（登录自动后台运行，无窗口、无 UAC 弹窗）"
Write-Host "立即启动请运行：Start-ScheduledTask -TaskName $TaskName"
Write-Host "卸载请运行：powershell -File scripts/install-sync-task.ps1 -Uninstall"
