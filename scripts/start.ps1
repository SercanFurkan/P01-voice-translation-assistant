<#
.SYNOPSIS
  Minuvo: update, build and start the backend (serves the built web app).
.PARAMETER Port       Backend port (default 8787).
.PARAMETER Update     Opt-in: git pull --ff-only (clean tree + upstream only). Default: use local code as-is.
.PARAMETER NoBrowser  Do not open the browser.
.PARAMETER Foreground Run the server in this window instead of a new one.
.PARAMETER CheckOnly  Only run the port and .env checks, then exit (used by tests).
.PARAMETER PlanOnly   Run checks and the code-source step (3), then exit before npm ci/build (used by tests).
#>
param(
  [int]$Port = 8787,
  [switch]$Update,
  [switch]$NoBrowser,
  [switch]$Foreground,
  [switch]$CheckOnly,
  [switch]$PlanOnly
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

function Say([string]$msg) { Write-Host $msg }
function Fail([string]$msg) { Write-Host "HATA: $msg" -ForegroundColor Red; exit 1 }

# Runs git without letting stderr output turn into a terminating error (PowerShell 5.1).
function GitCmd {
  $old = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try { $out = & git @args 2>&1 | ForEach-Object { "$_" } } finally { $ErrorActionPreference = $old }
  $script:gitExit = $LASTEXITCODE
  return $out
}

function Invoke-Npm([string[]]$npmArgs) {
  $old = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try { & npm.cmd @npmArgs 2>&1 | ForEach-Object { Write-Host "    $_" } } finally { $ErrorActionPreference = $old }
  return $LASTEXITCODE
}

function Get-DirHash([string]$dir) {
  if (-not (Test-Path $dir)) { return '' }
  $parts = Get-ChildItem $dir -Recurse -File | Sort-Object FullName | ForEach-Object {
    $rel = $_.FullName.Substring($dir.Length)
    $rel + ':' + (Get-FileHash $_.FullName -Algorithm SHA256).Hash
  }
  return ($parts -join '|')
}

# 1. Port check
Say "[1/6] Port $Port kontrol ediliyor..."
$listeners = @(Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue)
if ($listeners.Count -gt 0) {
  Say "      Port $Port dolu, calisan Minuvo durduruluyor (yeniden baslatma)..."
  $old = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try { & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'stop.ps1') -Port $Port 2>&1 | ForEach-Object { Write-Host "      $_" } } finally { $ErrorActionPreference = $old }
  Start-Sleep -Seconds 1
  $listeners = @(Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue)
}
if ($listeners.Count -gt 0) {
  foreach ($l in $listeners) {
    $p = Get-Process -Id $l.OwningProcess -ErrorAction SilentlyContinue
    $name = if ($p) { $p.ProcessName } else { '?' }
    Say "      Port $Port dolu: PID $($l.OwningProcess) ($name)"
  }
  Fail "Port $Port baska bir surec tarafindan kullaniliyor ve Minuvo'ya ait degil; durdurulmadi. Kapat ya da -Port ile baska port sec."
}
Say "      Port $Port bos."

# 2. .env check (existence only, never read)
Say '[2/6] .env kontrol ediliyor...'
if (-not $PlanOnly -and -not (Test-Path (Join-Path $root '.env'))) {
  Fail ".env bulunamadi. docs\env.example dosyasini kok klasore .env adiyla kopyala, anahtarlari doldur ve tekrar dene."
}
if (-not $PlanOnly) { Say '      .env var.' }

if ($CheckOnly) { Say 'Kontroller tamam (CheckOnly).'; exit 0 }

# 3. Code source
$branch = (GitCmd rev-parse --abbrev-ref HEAD) -join ''
$short = (GitCmd rev-parse --short HEAD) -join ''
$dirty = (GitCmd status --porcelain --untracked-files=no) -join ''
if (-not $Update) {
  Say "[3/6] Yerel kod kullaniliyor (git'ten cekilmedi): $branch $short"
  if ($dirty) { Say '      Commitlenmemis degisiklikler oldugu gibi dahil.' }
} else {
  Say "[3/6] Guncelleme (-Update): dal $branch, commit $short"
  $null = GitCmd rev-parse --abbrev-ref '@{u}'
  $hasUpstream = ($script:gitExit -eq 0)
  if ($dirty) {
    Say '      Calisma agaci kirli, git pull atlandi (hicbir sey degistirilmedi).'
  } elseif (-not $hasUpstream) {
    Say '      Dalin upstream baglantisi yok, git pull atlandi.'
  } else {
    $null = GitCmd fetch
    if ($script:gitExit -ne 0) { Say '      git fetch basarisiz (cevrimdisi olabilir), pull atlandi.' }
    else {
      $oldFull = (GitCmd rev-parse HEAD) -join ''
      $null = GitCmd pull --ff-only
      if ($script:gitExit -ne 0) { Say '      git pull --ff-only yapilamadi (dal ayrismis olabilir); yerel kodla devam.' }
      else {
        $newFull = (GitCmd rev-parse HEAD) -join ''
        if ($oldFull -eq $newFull) { Say '      Guncel, yeni commit yok.' }
        else {
          Say '      Yeni commitler:'
          foreach ($line in (GitCmd log --oneline "$oldFull..$newFull")) { Say "        $line" }
        }
      }
    }
  }
}
if ($PlanOnly) { Say 'Plan tamam (PlanOnly).'; exit 0 }
# npm ci only when node_modules is missing or package-lock.json changed since the last install
$dataDir = Join-Path $root 'data'
if (-not (Test-Path $dataDir)) { New-Item -ItemType Directory -Path $dataDir | Out-Null }
$lockHashFile = Join-Path $dataDir '.minuvo-lock.hash'
$lockHash = (Get-FileHash (Join-Path $root 'package-lock.json') -Algorithm SHA256).Hash
$lastHash = if (Test-Path $lockHashFile) { (Get-Content $lockHashFile -ErrorAction SilentlyContinue | Select-Object -First 1) } else { '' }
if (-not (Test-Path (Join-Path $root 'node_modules')) -or $lastHash -ne $lockHash) {
  Say '      Bagimliliklar kuruluyor (npm ci)...'
  if ((Invoke-Npm @('ci')) -ne 0) { Fail 'npm ci basarisiz.' }
  Set-Content -Path $lockHashFile -Value $lockHash -Encoding ASCII
}

# 4. Build
Say '[4/6] Derleniyor (web uygulamasi gercek hesaplarla + eklenti)...'
$extDist = Join-Path $root 'extension\dist'
$before = Get-DirHash $extDist
if ((Invoke-Npm @('run', 'build:prod')) -ne 0) { Fail 'npm run build:prod basarisiz.' }
if ((Invoke-Npm @('run', 'build:extension')) -ne 0) { Fail 'npm run build:extension basarisiz.' }
$after = Get-DirHash $extDist
if ($before -ne $after) {
  Say "      Eklenti guncellendi: chrome://extensions sayfasinda Minuvo'nun (yenile) dugmesine bas."
} else {
  Say '      Eklenti degismedi.'
}

# 5. Start
Say '[5/6] Sunucu baslatiliyor...'
$pidFile = Join-Path $dataDir '.minuvo-server.pid'
$env:PORT = "$Port"
if ($Foreground) {
  Say "      On planda calisiyor; durdurmak icin Ctrl+C. (Port $Port)"
  Set-Content -Path $pidFile -Value $PID -Encoding ASCII
  try { & npm.cmd run start -w backend } finally { Remove-Item $pidFile -ErrorAction SilentlyContinue }
  exit 0
}
$inner = "`$host.UI.RawUI.WindowTitle = 'Minuvo sunucu'; Set-Location -LiteralPath '$root'; `$env:PORT = '$Port'; npm run start -w backend"
$proc = Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoExit', '-NoProfile', '-Command', $inner) -PassThru
Set-Content -Path $pidFile -Value $proc.Id -Encoding ASCII
Say "      Pencere 'Minuvo sunucu' acildi (PID $($proc.Id))."

# 6. Wait for /api/config
Say '[6/6] Sunucunun hazir olmasi bekleniyor (en fazla 30 sn)...'
$cfg = $null
$deadline = (Get-Date).AddSeconds(30)
while ((Get-Date) -lt $deadline -and $null -eq $cfg) {
  try { $cfg = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/config" -TimeoutSec 2 } catch { Start-Sleep -Milliseconds 700 }
}
if ($null -eq $cfg) {
  Fail "Sunucu 30 sn icinde yanit vermedi. 'Minuvo sunucu' penceresindeki hata mesajina bak."
}
$s = $cfg.services
$diar = if ($cfg.features.diarization) { 'acik' } else { 'kapali' }
Say ''
Say "  Protokol surumu : $($cfg.protocolVersion)"
Say "  STT             : $($s.stt.provider) ($($s.stt.mode))"
Say "  Ceviri          : $($s.translator.model) ($($s.translator.mode))"
Say "  Notlar          : $($s.notes.model) ($($s.notes.mode))"
Say "  Konusmaci ayrimi: $diar"
$mock = @()
if ($s.stt.mode -eq 'mock') { $mock += 'STT' }
if ($s.translator.mode -eq 'mock') { $mock += 'ceviri' }
if ($s.notes.mode -eq 'mock') { $mock += 'notlar' }
if ($mock.Count -gt 0) {
  Write-Host "  UYARI: sahte (mock) modda: $($mock -join ', '). .env'deki anahtarlari kontrol et." -ForegroundColor Yellow
}
Say ''
Say "  Adres: http://127.0.0.1:$Port"
if (-not $NoBrowser) {
  Start-Process "http://127.0.0.1:$Port/app"
  Say '  Tarayici aciliyor...'
}
Say '  Durdurmak icin: scripts\stop.cmd'
exit 0
