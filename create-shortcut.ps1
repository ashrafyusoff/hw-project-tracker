param(
  [switch]$Desktop
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$batPath = Join-Path $root 'start-app.bat'
$icoPath = Join-Path $root 'public\hw-tracker.ico'

if (-not (Test-Path $batPath)) {
  throw "start-app.bat not found at $batPath"
}
if (-not (Test-Path $icoPath)) {
  throw "hw-tracker.ico not found at $icoPath"
}

$wsh = New-Object -ComObject WScript.Shell

function New-HwShortcut([string]$lnkPath) {
  $sc = $wsh.CreateShortcut($lnkPath)
  $sc.TargetPath = $batPath
  $sc.WorkingDirectory = $root
  $sc.IconLocation = "$icoPath,0"
  $sc.WindowStyle = 7 # Minimized
  $sc.Description = 'Launch HW Project Tracker (http://localhost:3001)'
  $sc.Save()
  Write-Host "Created shortcut: $lnkPath"
}

$localShortcut = Join-Path $root 'HW Tracker.lnk'
New-HwShortcut $localShortcut

if ($Desktop) {
  $desktopDir = [Environment]::GetFolderPath('Desktop')
  $desktopShortcut = Join-Path $desktopDir 'HW Tracker.lnk'
  New-HwShortcut $desktopShortcut
}
