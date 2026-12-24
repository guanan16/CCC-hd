<#
.SYNOPSIS
Build the WASM core and the web UI.
.DESCRIPTION
FFmpeg's configure script needs a Unix shell, so on Windows the core is built in
the same container image as upstream CI (Docker) or in WSL. Emscripten is never
installed globally.
.PARAMETER Mode
auto picks Docker, then WSL. On Linux and macOS the script runs directly.
#>
param([ValidateSet('auto', 'docker', 'wsl')][string]$Mode = 'auto', [switch]$CoreOnly)
. "$PSScriptRoot/hd/common.ps1"
Set-Location $Root
$version = (Get-Content '.emscripten-version' -Raw).Trim()

if ($PSVersionTable.PSVersion.Major -ge 6 -and -not $IsWindows) {
    if ($CoreOnly) { bash scripts/hd/build.sh --core-only } else { bash scripts/hd/build.sh }
    Assert-Success 'build.sh'
    return
}
if ($Mode -eq 'auto') {
    if (Test-Program 'docker' @('info')) { $Mode = 'docker' }
    elseif (Test-Program 'wsl' @('-e', 'true')) { $Mode = 'wsl' }
    else { throw 'Building needs Docker Desktop (running) or WSL. Neither answered. The packaged download runs without building.' }
}
if ($Mode -eq 'docker') {
    $command = 'apt-get update && apt-get install -y --no-install-recommends ninja-build ca-certificates && bash scripts/hd/build.sh --core-only'
    docker run --rm -v "${Root}:/src" -w /src "emscripten/emsdk:$version" bash -c $command
} else {
    wsl --cd $Root -e bash scripts/hd/build.sh --core-only
}
Assert-Success 'WASM build'
if (-not $CoreOnly) {
    npm --prefix wasm-page ci; Assert-Success 'npm ci'
    npm --prefix wasm-page run build; Assert-Success 'UI build'
}
Write-Host 'Build finished. Next: scripts/start.ps1'
