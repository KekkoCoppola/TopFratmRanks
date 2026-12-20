# Zernio spike (Task 1 of docs/superpowers/plans/2026-12-20-pubblicazione-one-shot.md).
# Checks, with the owner's own Zernio account, that a TikTok video posted through the
# Zernio API comes out PUBLIC, which formats are accepted, and gives an upload URL to
# test browser uploads (CORS). The API key is asked at run time, never shown or saved.
#
# Run from the repo root:
#   powershell -ExecutionPolicy Bypass -File worker\tools\zernio-spike.ps1 -Video C:\path\video.mp4
#   powershell -ExecutionPolicy Bypass -File worker\tools\zernio-spike.ps1 -Video C:\path\video.webm -Draft
#   powershell -ExecutionPolicy Bypass -File worker\tools\zernio-spike.ps1 -CorsProbe
param(
  [string]$Video,
  [switch]$Draft,
  [switch]$CorsProbe
)

$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$base = 'https://zernio.com/api/v1'

function Fail($msg) { Write-Host "ERROR: $msg" -ForegroundColor Red; exit 1 }

# Prints the server's error body instead of PowerShell's generic message.
function Invoke-Zernio($method, $path, $body) {
  $req = @{ Uri = "$base$path"; Method = $method; Headers = $script:headers }
  if ($null -ne $body) {
    $json = $body | ConvertTo-Json -Depth 8
    $req.Body = [Text.Encoding]::UTF8.GetBytes($json)
    $req.ContentType = 'application/json'
  }
  try { return Invoke-RestMethod @req }
  catch {
    $detail = if ($_.ErrorDetails) { $_.ErrorDetails.Message } else { $_.Exception.Message }
    Fail "$method $path -> $detail"
  }
}

if (-not $CorsProbe -and -not $Video) { Fail 'Pass -Video <path> or -CorsProbe.' }

$secure = Read-Host -AsSecureString 'Zernio API key (not shown)'
$bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
$key = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
[Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
if (-not $key) { Fail 'Empty key.' }
$script:headers = @{ Authorization = "Bearer $key" }

try {
  # 1. TikTok account
  $acc = Invoke-Zernio 'GET' '/accounts' $null
  $tiktok = @($acc.accounts | Where-Object { $_.platform -eq 'tiktok' })
  if ($tiktok.Count -eq 0) { Fail 'No TikTok account connected in Zernio.' }
  $tiktok | ForEach-Object { Write-Host ("TikTok account: _id={0} username={1} active={2}" -f $_._id, $_.username, $_.isActive) }
  $accountId = $tiktok[0]._id

  # 2. CORS probe: only a fresh upload URL, for tests/cors-probe.html
  if ($CorsProbe) {
    $p = Invoke-Zernio 'POST' '/media/presign' @{ filename = 'probe.mp4'; contentType = 'video/mp4'; size = 1024 }
    Write-Host ''
    Write-Host 'Upload URL (valid ~1 hour) - paste it in http://localhost:8123/tests/cors-probe.html :'
    Write-Host $p.uploadUrl
    exit 0
  }

  # 3. Upload the video
  if (-not (Test-Path $Video -PathType Leaf)) { Fail "File not found: $Video" }
  $file = Get-Item $Video
  $ext = $file.Extension.ToLower()
  $contentType = switch ($ext) { '.mp4' { 'video/mp4' } '.webm' { 'video/webm' } '.mov' { 'video/quicktime' } default { Fail "Unsupported extension $ext" } }
  Write-Host ("Video: {0} ({1:N1} MB, {2})" -f $file.Name, ($file.Length / 1MB), $contentType)

  $p = Invoke-Zernio 'POST' '/media/presign' @{ filename = $file.Name; contentType = $contentType; size = $file.Length }
  Write-Host 'Uploading to storage...'
  try {
    Invoke-WebRequest -Uri $p.uploadUrl -Method Put -InFile $file.FullName -ContentType $contentType -UseBasicParsing | Out-Null
  } catch { Fail "Storage upload failed: $($_.Exception.Message)" }
  Write-Host "Uploaded. publicUrl=$($p.publicUrl)"

  # 4. Create the post (published now, public, or as a draft with -Draft)
  $post = @{
    content = 'Test TopFratmRanks'
    mediaItems = @(@{ url = $p.publicUrl; type = 'video' })
    platforms = @(@{ platform = 'tiktok'; accountId = $accountId })
    publishNow = $true
    tiktokSettings = @{
      privacy_level = 'PUBLIC_TO_EVERYONE'
      allow_comment = $true
      allow_duet = $true
      allow_stitch = $true
      content_preview_confirmed = $true
      express_consent_given = $true
      commercialContentType = 'none'
      draft = [bool]$Draft
    }
  }
  $mode = if ($Draft) { 'DRAFT (TikTok inbox)' } else { 'PUBLIC' }
  Write-Host "Creating post as $mode..."
  $r = Invoke-Zernio 'POST' '/posts' $post
  $obj = if ($r.post) { $r.post } else { $r }
  $postId = $obj._id
  Write-Host "Post id=$postId status=$($obj.status)"

  # 5. Follow the TikTok entry for up to 3 minutes
  for ($i = 0; $i -le 12; $i++) {
    $entry = @($obj.platforms | Where-Object { $_.platform -eq 'tiktok' })[0]
    Write-Host ("[{0}] post={1} tiktok={2} url={3} error={4}" -f (Get-Date -Format HH:mm:ss), $obj.status, $entry.status, $entry.platformPostUrl, $entry.errorMessage)
    if ($entry.status -eq 'failed' -or ($entry.status -eq 'published' -and $entry.platformPostUrl)) { break }
    if ($i -eq 12) { Write-Host 'Still not final after 3 minutes (TikTok can take longer).'; break }
    Start-Sleep -Seconds 15
    $g = Invoke-Zernio 'GET' "/posts/$postId" $null
    $obj = if ($g.post) { $g.post } else { $g }
  }
} finally {
  $key = $null
  $script:headers = $null
}
