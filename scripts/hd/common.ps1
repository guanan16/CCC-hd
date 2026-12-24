# Shared helpers. Nothing here changes PATH, the registry or global settings.
$ErrorActionPreference = 'Stop'
$script:Root = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path

function Test-Program([string]$Path, [string[]]$Arguments) {
    # The Microsoft Store "python" alias exists but fails, so run it to be sure.
    # Windows PowerShell 5.1 turns stderr output into a terminating error under 'Stop'.
    $ErrorActionPreference = 'Continue'
    try { $null = & $Path @Arguments 2>&1; return $LASTEXITCODE -eq 0 } catch { return $false }
}

function Find-Python([string]$Requested) {
    $candidates = @($Requested, $env:PYTHON, 'python', 'python3')
    if ($HOME) {
        $candidates += 'miniforge3', 'anaconda3', 'miniconda3' | ForEach-Object { Join-Path (Join-Path $HOME $_) 'python.exe' }
    }
    foreach ($candidate in $candidates) {
        if ($candidate -and (Test-Program $candidate @('-c', 'import sys; sys.exit(sys.version_info < (3, 9))'))) { return $candidate }
    }
    throw 'Python 3.9 or later was not found. Install it, or pass -Python C:\path\to\python.exe'
}

function Get-WasmRoot {
    $built = Join-Path $Root 'deps/ppsspp-wasm'
    $bundled = Join-Path $Root 'runtime'
    foreach ($path in $built, $bundled) {
        if (Test-Path (Join-Path $path 'build-wasm-release/PPSSPPSDL.wasm')) { return $path }
    }
    throw 'No WASM build found. Use the packaged download (it has a runtime folder), or run scripts/build.ps1'
}

function Assert-Success([string]$What) {
    if ($LASTEXITCODE -ne 0) { throw "$What failed with exit code $LASTEXITCODE" }
}
