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
foreach ($p in @($Port, $VitePort)) {
  $listeners = @(Get-NetTCPConnection -State Listen -LocalPort $p -ErrorAction SilentlyContinue)
  foreach ($l in $listeners) {
    $id = [int]$l.OwningProcess
    if ($id -le 0) { continue }
    $proc = Get-Process -Id $id -ErrorAction SilentlyContinue
    if (-not $proc) { continue }
    $cim = Get-CimInstance Win32_Process -Filter "ProcessId = $id" -ErrorAction SilentlyContinue
    $cmd = if ($cim -and $cim.CommandLine) { [string]$cim.CommandLine } else { '' }
    $isNode = $proc.ProcessName -match '^(node|npm|npx|tsx)$'
    $inRepo = ($cmd.IndexOf($root, [StringComparison]::OrdinalIgnoreCase) -ge 0) -or ($cmd.IndexOf($rootFwd, [StringComparison]::OrdinalIgnoreCase) -ge 0)
    if ($isNode -and $inRepo) { Stop-Tree $id "port $p dinleyicisi ($($proc.ProcessName))" }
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
