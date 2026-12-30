# Package PoE2 Foundry as a Windows portable archive:
#   dist/release/poe2-foundry-windows-portable.zip
#
# Contents:
#   poe2-foundry.exe
#   data/portable.mode
#   data/packs/<version>/...
#   LICENSE
#   NOTICE

param(
    [ValidateSet("debug", "release")]
    [string]$Profile = "release",
    [string]$PackVersion = "",
    [string]$BinaryPath = "",
    [string]$OutputZip = ""
)

$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$DesktopDir = Split-Path -Parent $ScriptDir
$RepoRoot = Split-Path -Parent (Split-Path -Parent $DesktopDir)

if ([string]::IsNullOrWhiteSpace($BinaryPath)) {
    $BinaryPath = Join-Path $DesktopDir "src-tauri\target\$Profile\poe2-foundry.exe"
}
if (-not (Test-Path $BinaryPath)) {
    throw "Desktop binary not found at '$BinaryPath'. Build it first with cargo build --manifest-path apps/desktop/src-tauri/Cargo.toml"
}

$PacksRoot = Join-Path $RepoRoot "dist\packs"
if (-not (Test-Path $PacksRoot)) {
    throw "Compiled DataPacks directory not found at '$PacksRoot'."
}

if ([string]::IsNullOrWhiteSpace($PackVersion)) {
    $Candidate = Get-ChildItem -Path $PacksRoot -Directory | Sort-Object Name -Descending | Select-Object -First 1
    if ($null -eq $Candidate) {
        throw "No DataPack version directory found inside '$PacksRoot'."
    }
    $PackVersion = $Candidate.Name
}

$PackDir = Join-Path $PacksRoot $PackVersion
if (-not (Test-Path (Join-Path $PackDir "core.sqlite"))) {
    throw "DataPack '$PackDir' is missing core.sqlite."
}

$LicensePath = Join-Path $RepoRoot "LICENSE"
$NoticePath = Join-Path $RepoRoot "NOTICE"
if (-not (Test-Path $LicensePath)) {
    throw "Missing GPL-3.0 LICENSE file at '$LicensePath'."
}
if (-not (Test-Path $NoticePath)) {
    throw "Missing NOTICE file at '$NoticePath'."
}

$ReleaseDir = Join-Path $RepoRoot "dist\release"
New-Item -ItemType Directory -Force -Path $ReleaseDir | Out-Null

if ([string]::IsNullOrWhiteSpace($OutputZip)) {
    $OutputZip = Join-Path $ReleaseDir "poe2-foundry-windows-portable.zip"
}

$StageDir = Join-Path $ReleaseDir ("_stage_portable_" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Force -Path $StageDir | Out-Null

try {
    $DataDir = Join-Path $StageDir "data"
    $StagePacksDir = Join-Path $DataDir "packs"
    $StagePackVersionDir = Join-Path $StagePacksDir $PackVersion

    New-Item -ItemType Directory -Force -Path $StagePackVersionDir | Out-Null

    Copy-Item -Path $BinaryPath -Destination (Join-Path $StageDir "poe2-foundry.exe") -Force
    Copy-Item -Path $LicensePath -Destination (Join-Path $StageDir "LICENSE") -Force
    Copy-Item -Path $NoticePath -Destination (Join-Path $StageDir "NOTICE") -Force

    # Marker enables portable Argon2id + AES-256-GCM vault.enc inside data/
    Set-Content -Path (Join-Path $DataDir "portable.mode") -Value "portable" -NoNewline -Encoding UTF8

    # Bundle compiled DataPack and active.json pointer
    Copy-Item -Path (Join-Path $PackDir "*") -Destination $StagePackVersionDir -Recurse -Force
    $ActivePointer = @{
        pack_id = $PackVersion
        version = $PackVersion
        path    = $PackVersion
        activated_at = [int64]([DateTimeOffset]::UtcNow.ToUnixTimeSeconds())
    } | ConvertTo-Json -Depth 4
    Set-Content -Path (Join-Path $StagePacksDir "active.json") -Value $ActivePointer -Encoding UTF8

    if (Test-Path $OutputZip) {
        Remove-Item -Path $OutputZip -Force
    }
    Compress-Archive -Path (Join-Path $StageDir "*") -DestinationPath $OutputZip -CompressionLevel Optimal

    $ZipInfo = Get-Item $OutputZip
    Write-Output ("Packaged portable ZIP: {0} ({1:N0} bytes, pack={2})" -f $ZipInfo.FullName, $ZipInfo.Length, $PackVersion)
}
finally {
    if (Test-Path $StageDir) {
        Remove-Item -Path $StageDir -Recurse -Force -ErrorAction SilentlyContinue
    }
}
