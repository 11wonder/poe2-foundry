# Launch PoE2 Foundry p2f-server + @p2f/web Vite dev server together on Windows.
# Cleans up both child process trees on exit or Ctrl+C.

param(
    [string]$PackDir = "dist/packs/1.0.1",
    [string]$ServerHost = "127.0.0.1",
    [int]$ServerPort = 8765,
    [int]$WebPort = 5173,
    [int]$HealthTimeoutSeconds = 60,
    [switch]$Build,
    [string]$Pnpm = "pnpm"
)

$ErrorActionPreference = "Stop"

# Prepend Cargo bin dir to PATH if present and not already listed.
$CargoBin = Join-Path $env:USERPROFILE ".cargo\bin"
if (Test-Path $CargoBin) {
    $PathParts = ($env:PATH -split ";") | Where-Object { $_ -ne "" }
    $AlreadyPresent = $PathParts | Where-Object { $_.TrimEnd("\") -ieq $CargoBin.TrimEnd("\") }
    if (-not $AlreadyPresent) {
        $env:PATH = "$CargoBin;$env:PATH"
    }
}

$RepoRoot = Split-Path -Parent $PSScriptRoot
if ([System.IO.Path]::IsPathRooted($PackDir)) {
    $ResolvedPackDir = $PackDir
} else {
    $ResolvedPackDir = Join-Path $RepoRoot $PackDir
}

$CoreDb = Join-Path $ResolvedPackDir "core.sqlite"
if (-not (Test-Path $CoreDb)) {
    Write-Error "Missing DataPack database at '$CoreDb'. Run 'make datapack' first."
    exit 1
}

function Stop-ProcessTree {
    param([System.Diagnostics.Process]$Process)
    if ($null -eq $Process) {
        return
    }
    try {
        if (-not $Process.HasExited) {
            & taskkill /PID $Process.Id /T /F 2>&1 | Out-Null
        }
    } catch {
        # Process may have exited between HasExited and taskkill.
    }
}

function Resolve-ServerBinary {
    param([string]$Root, [switch]$ForceBuild)

    $DebugBin = Join-Path $Root "target\debug\p2f-server.exe"
    $ReleaseBin = Join-Path $Root "target\release\p2f-server.exe"

    if ($ForceBuild) {
        Write-Host "[dev-stack] Building p2f-server (debug)..."
        Push-Location $Root
        try {
            & cargo build --locked -p p2f-server
            if ($LASTEXITCODE -ne 0) {
                throw "cargo build --locked -p p2f-server failed with exit code $LASTEXITCODE"
            }
        } finally {
            Pop-Location
        }
        return $DebugBin
    }

    $HasDebug = Test-Path $DebugBin
    $HasRelease = Test-Path $ReleaseBin

    if ($HasDebug -and $HasRelease) {
        $DebugTime = (Get-Item $DebugBin).LastWriteTimeUtc
        $ReleaseTime = (Get-Item $ReleaseBin).LastWriteTimeUtc
        if ($ReleaseTime -gt $DebugTime) {
            return $ReleaseBin
        }
        return $DebugBin
    }
    if ($HasDebug) {
        return $DebugBin
    }
    if ($HasRelease) {
        return $ReleaseBin
    }

    Write-Host "[dev-stack] No p2f-server.exe found; building debug binary..."
    Push-Location $Root
    try {
        & cargo build --locked -p p2f-server
        if ($LASTEXITCODE -ne 0) {
            throw "cargo build --locked -p p2f-server failed with exit code $LASTEXITCODE"
        }
    } finally {
        Pop-Location
    }
    return $DebugBin
}

$ServerBin = Resolve-ServerBinary -Root $RepoRoot -ForceBuild:$Build
if (-not (Test-Path $ServerBin)) {
    throw "Expected p2f-server binary not found at '$ServerBin'."
}

$PnpmCmd = Get-Command $Pnpm -ErrorAction SilentlyContinue
if ($null -eq $PnpmCmd) {
    throw "Could not find '$Pnpm' on PATH."
}
$PnpmPath = $PnpmCmd.Source
$PnpmExt = [System.IO.Path]::GetExtension($PnpmPath).ToLowerInvariant()
if ($PnpmExt -eq ".ps1") {
    $AltCmd = [System.IO.Path]::ChangeExtension($PnpmPath, ".cmd")
    if (Test-Path $AltCmd) {
        $PnpmPath = $AltCmd
        $PnpmExt = ".cmd"
    }
}

$HealthUrl = "http://${ServerHost}:${ServerPort}/api/v1/health"
$ApiTarget = "http://${ServerHost}:${ServerPort}"
$WebUrl = "http://localhost:${WebPort}"

$ServerProc = $null
$WebProc = $null
$ExitCode = 0

try {
    Write-Host "[dev-stack] Starting p2f-server: $ServerBin"
    Write-Host "[dev-stack] PackDir: $ResolvedPackDir | API: $ApiTarget"

    $ServerArgs = @(
        "--host", $ServerHost,
        "--port", "$ServerPort",
        "--pack-dir", "`"$ResolvedPackDir`""
    )
    $ServerProc = Start-Process -FilePath $ServerBin -ArgumentList $ServerArgs -WorkingDirectory $RepoRoot -NoNewWindow -PassThru

    $Deadline = (Get-Date).AddSeconds($HealthTimeoutSeconds)
    $Ready = $false
    while ((Get-Date) -lt $Deadline) {
        if ($ServerProc.HasExited) {
            throw "p2f-server exited unexpectedly with code $($ServerProc.ExitCode)."
        }
        try {
            $Resp = Invoke-WebRequest -Uri $HealthUrl -UseBasicParsing -TimeoutSec 2
            if ($Resp.StatusCode -eq 200) {
                $Ready = $true
                break
            }
        } catch {
            # Server still starting.
        }
        Start-Sleep -Milliseconds 300
    }

    if (-not $Ready) {
        throw "Timed out waiting for p2f-server health check at $HealthUrl after ${HealthTimeoutSeconds}s."
    }

    Write-Host "[dev-stack] p2f-server is healthy. Starting @p2f/web dev server on $WebUrl ..."
    $env:P2F_API_TARGET = $ApiTarget
    $env:P2F_WEB_PORT = "$WebPort"

    if ($PnpmExt -eq ".ps1") {
        $WebFile = "powershell.exe"
        $WebArgs = @("-NoProfile", "-ExecutionPolicy", "Bypass", "-File", $PnpmPath, "--filter", "@p2f/web", "dev")
    } elseif ($PnpmExt -eq ".cmd" -or $PnpmExt -eq ".bat") {
        $WebFile = "cmd.exe"
        $WebArgs = @("/c", "`"$PnpmPath`"", "--filter", "@p2f/web", "dev")
    } else {
        $WebFile = $PnpmPath
        $WebArgs = @("--filter", "@p2f/web", "dev")
    }

    $WebProc = Start-Process -FilePath $WebFile -ArgumentList $WebArgs -WorkingDirectory $RepoRoot -NoNewWindow -PassThru
    Write-Host "[dev-stack] Running. Press Ctrl+C to stop both processes."

    while ($true) {
        if ($WebProc.HasExited) {
            $ExitCode = $WebProc.ExitCode
            Write-Host "[dev-stack] @p2f/web dev server exited (code $ExitCode)."
            break
        }
        if ($ServerProc.HasExited) {
            $ExitCode = if ($ServerProc.ExitCode -ne 0) { $ServerProc.ExitCode } else { 1 }
            Write-Host "[dev-stack] p2f-server exited unexpectedly (code $($ServerProc.ExitCode))."
            break
        }
        Start-Sleep -Milliseconds 300
    }
} finally {
    Write-Host "[dev-stack] Stopping child processes..."
    Stop-ProcessTree -Process $WebProc
    Stop-ProcessTree -Process $ServerProc
    Write-Host "[dev-stack] Stopped."
}

exit $ExitCode
