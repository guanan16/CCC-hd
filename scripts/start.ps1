<#
.SYNOPSIS
Serve the emulator on http://127.0.0.1:<Port>/ and open it.
#>
param([int]$Port = 8081, [string]$Python, [switch]$NoBrowser)
. "$PSScriptRoot/hd/common.ps1"
$python = Find-Python $Python
$wasmRoot = Get-WasmRoot
if (-not (Test-Path (Join-Path $Root 'wasm-page/dist/ppsspp-web/index.html'))) { throw 'The web UI is not built. Run scripts/build.ps1' }
$url = "http://127.0.0.1:$Port/"
if (-not $NoBrowser) {
    # Open the page only once the server answers.
    $null = Start-Job -ArgumentList $url {
        param($url)
        for ($i = 0; $i -lt 50; $i++) {
            try { $null = Invoke-WebRequest $url -UseBasicParsing -TimeoutSec 2; Start-Process $url; return } catch { Start-Sleep -Milliseconds 200 }
        }
    }
}
Write-Host "PPSSPP Web: $url  (Ctrl+C stops the server)"
# 127.0.0.1 counts as a secure context, so SharedArrayBuffer works without a certificate.
& $python -u (Join-Path $Root 'scripts/hd/serve.py') --bind 127.0.0.1 --port $Port --wasm-root $wasmRoot
