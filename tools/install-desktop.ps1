# Stop installed PoE2 Foundry (never touches other PoE2 apps), replace the
# production executable, ensure offline UI/font media assets exist, and restart.

param(
    [string]$InstallDir = "D:\Program Files\PoE2 Foundry",
    [string]$PackDir = "dist/packs/1.0.1"
)

$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoRoot = Split-Path -Parent $ScriptDir

$SrcExe = Join-Path $RepoRoot "apps\desktop\src-tauri\target\release\poe2-foundry.exe"
if (-not (Test-Path $SrcExe)) {
    throw "Production executable not found at '$SrcExe'. Run 'make build-desktop-bin' first."
}

$ResolvedPackDir = if ([System.IO.Path]::IsPathRooted($PackDir)) {
    $PackDir
} else {
    Join-Path $RepoRoot $PackDir
}
$PackVersion = Split-Path -Leaf $ResolvedPackDir
$SrcMedia = Join-Path $ResolvedPackDir "media"

$DstExe = Join-Path $InstallDir "poe2-foundry.exe"
$DstMedia = Join-Path $InstallDir ("data\packs\" + $PackVersion + "\media")

if (-not (Test-Path $InstallDir)) {
    throw "Install directory not found at '$InstallDir'."
}

Write-Host "Stopping poe2-foundry.exe (leaving other apps untouched)..."
Stop-Process -Name "poe2-foundry" -Force -ErrorAction SilentlyContinue
$waited = 0
while ((Get-Process -Name "poe2-foundry" -ErrorAction SilentlyContinue) -and $waited -lt 50) {
    Start-Sleep -Milliseconds 100
    $waited++
}
if (Get-Process -Name "poe2-foundry" -ErrorAction SilentlyContinue) {
    throw "poe2-foundry.exe failed to exit after 5s."
}

Write-Host "Replacing $DstExe ..."
Copy-Item -Path $SrcExe -Destination $DstExe -Force
$info = Get-Item $DstExe
Write-Host ("Replaced: {0} ({1:N0} bytes, {2})" -f $info.FullName, $info.Length, $info.LastWriteTime)

if (Test-Path $SrcMedia) {
    $requiredRel = @(
        "ui\header-double-unique-left.webp",
        "ui\header-double-unique-middle.webp",
        "ui\header-double-unique-right.webp",
        "ui\seperator-unique.webp",
        "ui\p2f-icon-embossed.jpg",
        "font\fontin-smallcaps-webfont.woff"
    )
    $copied = 0
    foreach ($rel in $requiredRel) {
        $d = Join-Path $DstMedia $rel
        $s = Join-Path $SrcMedia $rel
        if ((Test-Path $s) -and (-not (Test-Path $d))) {
            $parent = Split-Path -Parent $d
            if (-not (Test-Path $parent)) {
                New-Item -ItemType Directory -Force -Path $parent | Out-Null
            }
            Copy-Item -Path $s -Destination $d -Force
            Write-Host "Copied missing media: $rel"
            $copied++
        }
    }
    Write-Host "Missing UI/font media copied: $copied"
} else {
    Write-Warning "Source media directory not found at '$SrcMedia'; skipping media check."
}

Write-Host "Starting $DstExe ..."
$res = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{
    CommandLine      = "`"$DstExe`""
    CurrentDirectory = $InstallDir
}
if ($res.ReturnValue -ne 0) {
    throw "Failed to launch '$DstExe' (Win32_Process.Create ReturnValue=$($res.ReturnValue))."
}
Start-Sleep -Seconds 2
$running = Get-CimInstance Win32_Process -Filter "ProcessId = $($res.ProcessId)"
if ($running) {
    Write-Host ("Running PID={0} PATH={1}" -f $running.ProcessId, $running.ExecutablePath)
} else {
    $fallback = Get-CimInstance Win32_Process -Filter "Name = 'poe2-foundry.exe'"
    if (-not $fallback) {
        throw "poe2-foundry.exe did not stay running after restart."
    }
    $fallback | Select-Object ProcessId, Name, ExecutablePath | Format-Table -AutoSize
}
