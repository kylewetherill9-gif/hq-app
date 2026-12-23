# Installs HQ on this Windows PC. Safe to run again any time (it rebuilds and reinstalls).
#   powershell -ExecutionPolicy Bypass -File install.ps1 -Check     what's missing (Node 24, ffmpeg, uv, a browser)
#   powershell -ExecutionPolicy Bypass -File install.ps1 -Tools     install what's missing with winget (Windows may ask you to click Yes)
#   powershell -ExecutionPolicy Bypass -File install.ps1            build and install the app (needs hq.config.json: see SETUP.md step 4)
#   powershell -ExecutionPolicy Bypass -File install.ps1 -Editing   captions, Edit with Claude and finding the beat (about 500 MB)
# On a Mac: bash install.sh. This file is plain ASCII on purpose: Windows PowerShell misreads anything else.
param([switch]$Check, [switch]$Tools, [switch]$Editing)
Set-Location -LiteralPath $PSScriptRoot
[Console]::OutputEncoding = [Text.Encoding]::UTF8

# A program winget just installed is on the PATH of new windows only, so read the PATH again.
function Update-Path {
  $env:Path = (@([Environment]::GetEnvironmentVariable('Path', 'Machine'), [Environment]::GetEnvironmentVariable('Path', 'User'), "$env:LOCALAPPDATA\Microsoft\WinGet\Links", "$env:ProgramFiles\nodejs", $env:Path) | Where-Object { $_ }) -join ';'
}
function Test-Tool([string]$name) {
  if (Get-Command $name -CommandType Application -ErrorAction SilentlyContinue) { return $true }
  return [bool](Get-ChildItem -Path "$env:LOCALAPPDATA\Microsoft\WinGet\Packages" -Filter "$name.exe" -Recurse -Depth 4 -ErrorAction SilentlyContinue | Select-Object -First 1)
}
function Test-Node {
  if (-not (Get-Command node -CommandType Application -ErrorAction SilentlyContinue)) { return $false }
  return [int]((& node -v) -replace '^v(\d+).*', '$1') -ge 24
}
function Test-Browser {
  foreach ($d in @($env:ProgramFiles, ${env:ProgramFiles(x86)}, $env:LOCALAPPDATA)) {
    foreach ($p in @('Google\Chrome\Application\chrome.exe', 'Microsoft\Edge\Application\msedge.exe')) { if ($d -and (Test-Path -LiteralPath (Join-Path $d $p))) { return $true } }
  }
  return $false
}
function Show-Check {
  $script:missing = $false
  function Line($ok, $good, $bad) { if ($ok) { Write-Host "  OK       $good" } else { Write-Host "  MISSING  $bad"; $script:missing = $true } }
  $how = 'install.ps1 -Tools'
  Write-Host 'Checking this PC'
  Line ([Environment]::OSVersion.Version.Build -ge 17763) "Windows (build $([Environment]::OSVersion.Version.Build))" 'Windows 10 version 1809 or newer'
  Line (Test-Node) 'Node 24 or newer' "Node 24 or newer ($how)"
  Line ((Test-Tool 'ffmpeg') -and (Test-Tool 'ffprobe')) 'ffmpeg' "ffmpeg ($how)"
  Line (Test-Tool 'uv') 'uv (brings Python)' "uv, which brings Python ($how)"
  Line (Test-Browser) 'Chrome or Edge' 'Google Chrome or Microsoft Edge (https://www.google.com/chrome)'
  if ($script:missing -and -not (Get-Command winget -ErrorAction SilentlyContinue)) { Line $false '' 'winget, to install the missing parts: get "App Installer" from the Microsoft Store' }
  if (Test-Path hq.config.json) { Write-Host '  OK       hq.config.json (your settings)' } else { Write-Host '  -        hq.config.json not written yet (SETUP.md step 4)' }
  return (-not $script:missing)
}
function Install-Tool([string]$id) {
  Write-Host "-> $id"
  & winget install --exact --id $id --source winget --silent --accept-package-agreements --accept-source-agreements | Out-Host
  Update-Path
}

Update-Path
if ($Check) { if (Show-Check) { exit 0 } else { exit 1 } }
if ($Tools) {
  if (-not (Get-Command winget -ErrorAction SilentlyContinue)) { Write-Host 'winget is missing: get "App Installer" from the Microsoft Store, then run this again.'; exit 3 }
  if (-not (Test-Node)) { Install-Tool 'OpenJS.NodeJS.LTS' }
  if (-not ((Test-Tool 'ffmpeg') -and (Test-Tool 'ffprobe'))) { Install-Tool 'Gyan.FFmpeg' }
  if (-not (Test-Tool 'uv')) { Install-Tool 'astral-sh.uv' }
  if (-not (Test-Tool 'yt-dlp')) { Install-Tool 'yt-dlp.yt-dlp' }   # plays swipe-file reels inside HQ (optional)
  if (Show-Check) { exit 0 } else { exit 1 }
}

if (-not (Show-Check)) { Write-Host ''; Write-Host 'Fix the MISSING lines first (SETUP.md step 2).'; exit 1 }
Write-Host ''
if ($Editing) {
  # The speech reader needs Microsoft's C++ runtime, which most PCs have already.
  if (-not (Test-Path -LiteralPath "$env:SystemRoot\System32\msvcp140.dll")) { Install-Tool 'Microsoft.VCRedist.2015+.x64' }
  & node app\hq\windows\editing-tools.mjs
  exit $LASTEXITCODE
}
& node app\hq\windows\install.mjs
exit $LASTEXITCODE
