<#
.SYNOPSIS
Check prerequisites and install project-local dependencies.
.PARAMETER ForBuild
Also fetch the PPSSPP source (about 2 GB) needed by build.ps1.
#>
param([switch]$ForBuild, [string]$Python)
. "$PSScriptRoot/hd/common.ps1"

$python = Find-Python $Python
Write-Host "Python: $python"

if (Test-Program 'node' @('--version')) {
    Write-Host "Node.js: $(node --version)"
    npm --prefix (Join-Path $Root 'tests/baseline') ci
    Assert-Success 'npm ci (tests/baseline)'
} else {
    Write-Warning 'Node.js was not found. start.ps1 works without it; test.ps1 and build.ps1 need it.'
}

if ($ForBuild) {
    $core = Join-Path $Root 'deps/ppsspp-wasm'
    $commit = '4d0564bc687b86d2f88e132d79ea118e290b004b'
    if (-not (Test-Path (Join-Path $core 'CMakeLists.txt'))) {
        if ((Test-Path $core) -and (Get-ChildItem -Force $core)) { throw "$core exists but is not the PPSSPP source. Move it away first." }
        # autocrlf must stay off: the build runs shell scripts from this tree.
        git init --quiet $core; Assert-Success 'git init'
        git -C $core config core.autocrlf false
        git -C $core config core.longpaths true
        git -C $core remote add origin https://github.com/root-hunter/ppsspp-wasm.git
        git -C $core fetch --depth 1 origin $commit; Assert-Success 'git fetch'
        git -C $core checkout --quiet FETCH_HEAD; Assert-Success 'git checkout'
    }
    git -C $core -c core.autocrlf=false -c core.longpaths=true submodule update --init --recursive --depth 1
    Assert-Success 'git submodule update'
}
Write-Host 'Setup finished.'
