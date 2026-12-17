<#
.SYNOPSIS
  Minuvo: stop everything start.ps1 started (server tree + stray dev servers of this repo).
.PARAMETER Port      Backend port (default 8787).
.PARAMETER VitePort  Vite dev port (default 5173).
.PARAMETER DryRun    Only print what would be stopped.
#>
param(
  [int]$Port = 8787,
  [int]$VitePort = 5173,
  [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
$stopped = 0

function Say([string]$msg) { Write-Host $msg }

function Stop-Tree([int]$procId, [string]$label) {
  if ($DryRun) { Say "  [DryRun] durdurulacak: $label (PID $procId)"; $script:stopped++; return }
  $old = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try { $null = & taskkill.exe /PID $procId /T /F 2>&1 } finally { $ErrorActionPreference = $old }
  Say "  Durduruldu: $label (PID $procId)"
  $script:stopped++
}

$pidFile = Join-Path $root 'data\.minuvo-server.pid'
if (Test-Path $pidFile) {
  $raw = (Get-Content $pidFile -ErrorAction SilentlyContinue | Select-Object -First 1)
  $recorded = 0
  if ($raw -and [int]::TryParse($raw.Trim(), [ref]$recorded) -and $recorded -gt 0) {
    if (Get-Process -Id $recorded -ErrorAction SilentlyContinue) { Stop-Tree $recorded 'kayitli sunucu sureci' }
    else { Say "  Kayitli PID $recorded zaten kapali." }
  }
  if (-not $DryRun) { Remove-Item $pidFile -ErrorAction SilentlyContinue }
}

$rootFwd = $root.Replace('\', '/')

function Get-Cmd([int]$id) {
  $cim = Get-CimInstance Win32_Process -Filter "ProcessId = $id" -ErrorAction SilentlyContinue
  if ($cim -and $cim.CommandLine) { return [string]$cim.CommandLine }
  return ''
}
function Has-Repo([string]$cmd) {
  return ($cmd.IndexOf($root, [StringComparison]::OrdinalIgnoreCase) -ge 0) -or ($cmd.IndexOf($rootFwd, [StringComparison]::OrdinalIgnoreCase) -ge 0)
}

# A listener is ours when it is a node/npm/tsx process and it, or one of its ancestors
# (up to the first shell), has this repo's path in its command line.
# Returns the id of the topmost node/cmd ancestor to stop, or 0 when the listener is not ours.
function Get-OurRoot([int]$id) {
  $cur = $id
  $top = 0
  $isOurs = $false
  for ($i = 0; $i -lt 8 -and $cur -gt 0; $i++) {
    $cim = Get-CimInstance Win32_Process -Filter "ProcessId = $cur" -ErrorAction SilentlyContinue
    if (-not $cim) { break }
    $name = ([string]$cim.Name).ToLower()
    if ($name -notmatch '^(node|npm|npx|tsx|cmd)(\.exe|\.cmd)?$') { break }
    if ($i -eq 0 -and $name -notmatch '^(node|npm|npx|tsx)') { return 0 }
    # Climb only through npm/tsx/cmd wrappers, never through an unrelated parent (a test runner, an IDE task...).
    if ($i -gt 0 -and $name -ne 'cmd.exe' -and ([string]$cim.CommandLine) -notmatch 'npm-cli\.js|npx-cli\.js|[\\/]tsx[\\/]|tsx\.cmd') { break }
    if (Has-Repo ([string]$cim.CommandLine)) { $isOurs = $true }
    $top = $cur
    $cur = [int]$cim.ParentProcessId
  }
  if ($isOurs) { return $top }
  return 0
}

foreach ($p in @($Port, $VitePort)) {
  $listeners = @(Get-NetTCPConnection -State Listen -LocalPort $p -ErrorAction SilentlyContinue)
  foreach ($l in $listeners) {
    $id = [int]$l.OwningProcess
    if ($id -le 0) { continue }
    $proc = Get-Process -Id $id -ErrorAction SilentlyContinue
    if (-not $proc) { continue }
    $top = Get-OurRoot $id
    if ($top -gt 0) { Stop-Tree $top "port $p dinleyicisi ($($proc.ProcessName))" }
    else { Say "  Port $p baska bir surec tarafindan kullaniliyor (PID $id, $($proc.ProcessName)); Minuvo'ya ait degil, dokunulmadi." }
  }
}

Say ''
if ($stopped -eq 0) { Say 'Calisan Minuvo bulunamadi.' }
elseif ($DryRun) { Say "DryRun: $stopped surec durdurulacakti, hicbir sey durdurulmadi." }
else {
  Say 'Minuvo durdu.'
  Say 'Not: devam eden bir toplanti aniden biter; kaydedilmis segmentler korunur.'
}
exit 0
