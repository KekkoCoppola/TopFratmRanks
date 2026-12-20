# Runs a test page (tests/<name>.test.html) in headless Edge and exits 1 unless it
# reports "RESULT: ALL PASS". Needs the dev server (serve.ps1) on port 8123.
#   powershell -NoProfile -ExecutionPolicy Bypass -File tests\run-tests.ps1 worker
param([Parameter(Mandatory = $true)][string]$Page)

$edge = "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe"
$url = "http://localhost:8123/tests/$Page.test.html"
$dom = & $edge --headless=new --disable-gpu --user-data-dir="$env:TEMP\trv-test-edge" --virtual-time-budget=20000 --dump-dom $url 2>$null | Out-String
$lines = $dom -split "`n" | ForEach-Object { ($_ -replace '<pre id="out">', '').TrimEnd() } | Where-Object { $_ -match '^(ok |FAIL|RESULT:)' }
$lines | ForEach-Object { Write-Output $_ }
if (-not ($lines | Where-Object { $_ -match '^RESULT: ALL PASS' })) { exit 1 }
exit 0
