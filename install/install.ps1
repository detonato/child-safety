[CmdletBinding()]
param(
  [string]$Root = 'C:\Users\ARKAN\.gemini\antigravity\scratch\child_safety_system',
  [string]$BaseUrl = 'https://raw.githubusercontent.com/detonato/child-safety/main/install',
  [switch]$NoRestart
)

$ErrorActionPreference = 'Stop'
try { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 } catch {}

function Line($text) { Write-Host $text }
function Ok($text)   { Write-Host $text -ForegroundColor Green }
function Warn($text) { Write-Host $text -ForegroundColor Yellow }
function Fail($text) {
  Write-Host ''
  Write-Host $text -ForegroundColor Red
  Write-Host ''
  Write-Host 'مافيش أي حاجة اتغيرت.' -ForegroundColor Red
  exit 1
}

Line '============================================'
Line '   تثبيت تحديث نظام حماية الطفل (تسجيل الدخول)'
Line '============================================'
Line ''

# ---------- 1) المجلد ----------
if (-not (Test-Path -LiteralPath $Root)) {
  Fail "مش لاقي المجلد:`n$Root`n`nاتأكد إن Antigravity ومشروعه موجودين على الجهاز، وبعدين شغّل run.bat تاني."
}

$serverDir = Join-Path $Root 'server'
$publicDir = Join-Path $serverDir 'public'
$serverJs  = Join-Path $serverDir 'index.js'
$childHtml = Join-Path $publicDir 'child.html'
$indexHtml = Join-Path $publicDir 'index.html'
$launcher  = Join-Path $Root 'launch_dashboard.ps1'
$envFile   = Join-Path $serverDir '.env'

$required = @($serverDir, $publicDir, $serverJs, $childHtml, $indexHtml, $launcher)
foreach ($p in $required) {
  if (-not (Test-Path -LiteralPath $p)) {
    Fail "ناقص ملف مهم:`n$p`n`nالملفات القديمة لازم تكون موجودة الأول عشان نعمل نسخة احتياطية منها."
  }
}
Ok "المجلد موجود: $Root"
Line ''

# ---------- 2) نسخة احتياطية ----------
$stamp = Get-Date -Format 'yyyyMMdd_HHmmss'
$backupDir = Join-Path $Root ("backup_" + $stamp)
New-Item -ItemType Directory -Path $backupDir -Force | Out-Null
Copy-Item -LiteralPath $serverJs  -Destination (Join-Path $backupDir 'server_index.js')   -Force
Copy-Item -LiteralPath $childHtml -Destination (Join-Path $backupDir 'public_child.html') -Force
Copy-Item -LiteralPath $indexHtml -Destination (Join-Path $backupDir 'public_index.html') -Force
Copy-Item -LiteralPath $launcher  -Destination (Join-Path $backupDir 'launch_dashboard.ps1') -Force
Ok "نسخة احتياطية: $backupDir"
Line ''

# ---------- 3) تنزيل الملفات الجديدة ----------
$downloads = @(
  @{ Url = ($BaseUrl.TrimEnd('/') + '/index.js');   Dest = $serverJs;  Name = 'index.js' },
  @{ Url = ($BaseUrl.TrimEnd('/') + '/child.html'); Dest = $childHtml; Name = 'child.html' },
  @{ Url = ($BaseUrl.TrimEnd('/') + '/index.html'); Dest = $indexHtml; Name = 'index.html' }
)

foreach ($d in $downloads) {
  Line ("تنزيل: " + $d.Name)
  $tmp = $d.Dest + '.new'
  try {
    Invoke-WebRequest -Uri $d.Url -OutFile $tmp -UseBasicParsing -TimeoutSec 60
  } catch {
    if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue }
    Fail "فشل تنزيل $($d.Name). اتأكد إن النت شغال وجرب تاني.`n$($_.Exception.Message)"
  }
  if (-not (Test-Path -LiteralPath $tmp)) { Fail "الملف $($d.Name) مانزلش." }
  if ((Get-Item -LiteralPath $tmp).Length -lt 1000) { Fail "الملف $($d.Name) نازل فاضي أو ناقص." }
  Move-Item -LiteralPath $tmp -Destination $d.Dest -Force
}

if (-not (Select-String -LiteralPath $serverJs -Pattern 'DASH_PASSWORD' -Quiet)) {
  Fail 'الملف اللي اتنزل مش هو النسخة الصح (مفيهوش بوابة الدخول).'
}
Ok 'الملفات التلاتة اتحطت في مكانها.'
Line ''

# ---------- 4) ملف .env ----------
$existingPassword = $null
if (Test-Path -LiteralPath $envFile) {
  $line = Get-Content -LiteralPath $envFile | Where-Object { $_ -match '^\s*DASH_PASSWORD\s*=' } | Select-Object -First 1
  if ($line) { $existingPassword = ($line -replace '^\s*DASH_PASSWORD\s*=\s*', '').Trim() }
}

if ($existingPassword) {
  Ok 'ملف .env موجود وفيه كلمة سر، هنحتفظ بيها زي ما هي.'
  Warn 'لو نسيتها: امسح الملف server\.env وشغّل run.bat تاني وهيتولد غيرها.'
} else {
  $letters = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
  $digits  = '23456789'
  $syms    = '!@#%^*-_=+?'
  $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  $bytes = New-Object 'byte[]' 32
  $rng.GetBytes($bytes)
  $chars = New-Object System.Collections.ArrayList
  for ($i = 0; $i -lt 18; $i++) { [void]$chars.Add($letters[$bytes[$i] % $letters.Length]) }
  [void]$chars.Add($digits[$bytes[18] % $digits.Length])
  [void]$chars.Add($digits[$bytes[19] % $digits.Length])
  [void]$chars.Add($syms[$bytes[20] % $syms.Length])
  [void]$chars.Add($syms[$bytes[21] % $syms.Length])
  $newPassword = -join $chars

  Set-Content -LiteralPath $envFile -Value ('DASH_PASSWORD=' + $newPassword) -Encoding ASCII -NoNewline
  Ok 'اتعمل ملف server\.env بكلمة سر جديدة.'
  Line ''
  Write-Host '  ======================================================' -ForegroundColor Cyan
  Write-Host '   كلمة السر بتاعة لوحة ولي الأمر (احفظها دلوقتي):' -ForegroundColor Cyan
  Write-Host ''
  Write-Host ("      " + $newPassword) -ForegroundColor White
  Write-Host ''
  Write-Host '   دي مش هتظهر تاني. اكتبها في مكان آمن.' -ForegroundColor Cyan
  Write-Host '  ======================================================' -ForegroundColor Cyan
  Line ''
}
Line ''

# ---------- 5) تعديل launch_dashboard.ps1 ----------
$launcherRaw = Get-Content -LiteralPath $launcher -Raw
if ($launcherRaw -match 'DASH_PASSWORD') {
  Ok 'سطر DASH_PASSWORD موجود بالفعل في launch_dashboard.ps1، مش هنكرره.'
} else {
  $insertLine = @'
$env:DASH_PASSWORD = (Get-Content (Join-Path $PSScriptRoot 'server\.env') | Where-Object { $_ -match '^\s*DASH_PASSWORD\s*=' } | Select-Object -First 1) -replace '^\s*DASH_PASSWORD\s*=\s*',''
'@
  $lines = @(Get-Content -LiteralPath $launcher)
  $nodeIndex = -1
  for ($i = 0; $i -lt $lines.Count; $i++) {
    if ($lines[$i] -match '(?i)(^|[\s"''\\/])node(\.exe)?([\s"'']|$)') { $nodeIndex = $i; break }
  }
  if ($nodeIndex -lt 0) {
    Fail "مش لاقي سطر تشغيل node جوه launch_dashboard.ps1 فمش هعدله لوحدي.`nافتح الملف وحط السطر ده فوق سطر node بنفسك:`n$insertLine"
  }
  $out = New-Object System.Collections.ArrayList
  for ($i = 0; $i -lt $nodeIndex; $i++) { [void]$out.Add($lines[$i]) }
  [void]$out.Add($insertLine)
  for ($i = $nodeIndex; $i -lt $lines.Count; $i++) { [void]$out.Add($lines[$i]) }
  Set-Content -LiteralPath $launcher -Value $out -Encoding UTF8
  Ok 'اتضاف سطر DASH_PASSWORD في launch_dashboard.ps1 فوق سطر تشغيل node.'
}
Line ''

# ---------- 6) إعادة التشغيل ----------
if ($NoRestart) {
  Warn 'اتخطينا إعادة التشغيل (NoRestart).'
  exit 0
}

Line 'إيقاف ngrok والسيرفر القديم...'
try { Get-Process -Name ngrok -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue } catch {}
try {
  $conns = Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue
  if ($conns) {
    $pids = $conns | Select-Object -ExpandProperty OwningProcess -Unique
    foreach ($procId in $pids) { Stop-Process -Id $procId -Force -ErrorAction SilentlyContinue }
  }
} catch {}
Start-Sleep -Seconds 2

Line 'تشغيل launch_dashboard.ps1 من جديد...'
try {
  Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-File',('"' + $launcher + '"')) -WindowStyle Hidden
} catch {
  Warn "مقدرتش أشغل launch_dashboard.ps1 أوتوماتيك. شغّله بنفسك من المجلد: $launcher"
}
Start-Sleep -Seconds 10

# ---------- 7) التحقق ----------
Line ''
$loginOk = $false
for ($try = 1; $try -le 4; $try++) {
  try {
    $resp = Invoke-WebRequest -Uri 'http://localhost:3000/login' -UseBasicParsing -TimeoutSec 10
    if ($resp.StatusCode -eq 200 -and $resp.Content -match 'name="password"') { $loginOk = $true; break }
  } catch {}
  Start-Sleep -Seconds 5
}

$rootRedirect = $false
try {
  $r2 = Invoke-WebRequest -Uri 'http://localhost:3000/' -UseBasicParsing -MaximumRedirection 0 -TimeoutSec 10
} catch {
  try { if ($_.Exception.Response.StatusCode.value__ -eq 302) { $rootRedirect = $true } } catch {}
}

Line ''
if ($loginOk -and $rootRedirect) {
  Ok 'تم بنجاح: السيرفر شغال، وأي حد يفتح الرابط بيوصل لصفحة تسجيل الدخول.'
  Ok 'افتح لوحة التحكم واكتب كلمة السر اللي ظهرت فوق.'
} elseif ($loginOk) {
  Ok 'السيرفر شغال وبيرد بصفحة تسجيل الدخول.'
  Warn 'بس الجذر / ماردش بتحويل. جرب تفتح اللوحة بنفسك واتأكد.'
} else {
  Warn 'السيرفر مش بيرد على http://localhost:3000 لحد دلوقتي.'
  Warn 'جرب تشغل launch_dashboard.ps1 بنفسك من المجلد، ولو ظهرت رسالة خطأ ابعتلي صورة منها.'
}
Line ''
Line 'خلاص. النسخة القديمة محفوظة في:'
Line ("  " + $backupDir)
Line ''
