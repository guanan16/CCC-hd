<#
.SYNOPSIS
Run the real-browser baseline tests and save results under artifacts/baseline.
.PARAMETER Browser
chrome or msedge, using the copy already installed on this computer.
.PARAMETER Large
Also load a generated 1.7 GB ISO. Needs about 4 GB of free RAM and 4 GB of disk.
.PARAMETER SoakMinutes
Also run one program for this many minutes and sample memory and FPS.
#>
param(
    [ValidateSet('chrome', 'msedge')][string]$Browser = 'chrome',
    [switch]$Headless, [switch]$Large, [int]$SoakMinutes = 0, [string]$Only, [string]$Python
)
. "$PSScriptRoot/hd/common.ps1"
if (-not (Test-Path (Join-Path $Root 'tests/baseline/node_modules'))) { throw 'Run scripts/setup.ps1 first (needs Node.js).' }
$previous = @{}
$values = @{
    PYTHON = Find-Python $Python; WASM_ROOT = Get-WasmRoot
    BROWSER_CHANNEL = $Browser; HEADED = $(if ($Headless) { '0' } else { '1' })
}
$arguments = @((Join-Path $Root 'tests/baseline/run.mjs'))
if ($Large) { $arguments += '--large' }
if ($SoakMinutes -gt 0) { $arguments += '--soak', $SoakMinutes }
if ($Only) { $arguments += '--only', $Only }
try {
    foreach ($name in $values.Keys) {
        $previous[$name] = [Environment]::GetEnvironmentVariable($name)
        [Environment]::SetEnvironmentVariable($name, $values[$name])
    }
    node @arguments
    $code = $LASTEXITCODE
} finally {
    foreach ($name in $previous.Keys) { [Environment]::SetEnvironmentVariable($name, $previous[$name]) }
}
exit $code
