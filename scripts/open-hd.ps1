# Keep the same Chrome profile and origin across launches so OPFS remains accessible.
param([switch]$NoBrowser, [int]$Port = 8082)
$ErrorActionPreference = 'Stop'
$url = "http://127.0.0.1:$Port/"
$chrome = Join-Path $env:ProgramFiles 'Google\Chrome\Application\chrome.exe'
$profile = Join-Path $env:LOCALAPPDATA 'PPSSPP-Web-HD\Chrome'
if (-not $NoBrowser -and -not (Test-Path -LiteralPath $chrome)) { throw '找不到 Google Chrome。' }

function Test-HdServer {
    try {
        $response = Invoke-WebRequest -Uri "${url}texture-packs.js" -UseBasicParsing -TimeoutSec 2 -MaximumRedirection 0
    } catch { return $false }
    return [Text.Encoding]::UTF8.GetString($response.RawContentStream.ToArray()) -match 'function mountZip\('
}

if (-not (Test-HdServer)) {
    $server = Start-Process -FilePath "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -WindowStyle Hidden -PassThru -WorkingDirectory $PSScriptRoot -ArgumentList "-NoProfile -ExecutionPolicy RemoteSigned -File start.ps1 -Port $Port -NoBrowser"
    for ($i = 0; $i -lt 30; $i++) {
        if ($server.HasExited) { throw "無法啟動高清版，請確認連接埠 $Port 可用。" }
        if (Test-HdServer) { break }
        Start-Sleep -Milliseconds 200
    }
    if (-not (Test-HdServer)) { throw "高清版伺服器未回應，請檢查 $url" }
}
if (-not $NoBrowser) {
    Start-Process -FilePath $chrome -ArgumentList ('--user-data-dir="{0}" --new-window {1}' -f $profile, $url)
}
