# ==================== BuddyBridge Deep - DSH ACP backend one-click setup ====================
# Usage (run in buddybridge-deep dir, normal PowerShell/terminal):
#   powershell -ExecutionPolicy Bypass -File scripts/setup-acp.ps1
# Optional params:
#   -Provider deepseek-official
#   -Model deepseek-v4-flash
# Idempotent: rewrites the two profile files, never touches anything else.
#
# What it does (matches src/backend/setup.ts):
#   dsh >= 0.2 ships ACP as the official profile bundle @deepseek-ai/dsh-acp-app.
#   The profile only needs:
#     %DSH_HOME%\profiles\acp\package.json        -> bundles: dsh-base + dsh-acp-app
#     %DSH_HOME%\profiles\acp\cordis.patch.yml    -> user layer: only acp provider/model
#   Start command: dsh --profile acp
#   No pnpm, no node_modules, no dsh-acp-demo (it stopped at 0.1.x and its tree
#   lacks dsh-llm-deepseek / dsh-fs-sandbox / dsh-tool-fs -> exit code 1, no file tools).
#
# NOTE: File is PURE ASCII on purpose - Windows PowerShell 5.1 reads .ps1 as ANSI,
#       and UTF-8 Chinese comments break variable parsing. Keep it ASCII.

param(
    [string]$Provider = "deepseek-official",
    [string]$Model = "deepseek-v4-flash"
)

$ErrorActionPreference = "Stop"
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$dshHome = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE ".dsh" }
$profileDir = Join-Path $dshHome "profiles\acp"
$packageJsonPath = Join-Path $profileDir "package.json"
$patchPath = Join-Path $profileDir "cordis.patch.yml"

if ($Provider -notmatch '^[A-Za-z0-9._-]+$') { Write-Host "[FAIL] illegal Provider"; exit 1 }
if ($Model -notmatch '^[A-Za-z0-9._-]+$') { Write-Host "[FAIL] illegal Model"; exit 1 }

Write-Host "== BuddyBridge Deep ACP backend setup (bundle profile) =="

# 1. dsh check
Write-Host "[1/4] checking dsh ..."
$dsh = Get-Command dsh -ErrorAction SilentlyContinue
if (-not $dsh) {
    Write-Host "[FAIL] dsh not found. Install first: npm install -g @deepseek-ai/dsh"
    exit 1
}
Write-Host "      dsh: $($dsh.Source)"

# 2. version gate: bundle-based ACP needs dsh >= 0.2
Write-Host "[2/4] checking dsh version (need >= 0.2.0) ..."
$verRaw = (& dsh --version 2>&1 | Out-String)
$m = [regex]::Match($verRaw, '(\d+)\.(\d+)\.(\d+)')
if (-not $m.Success) {
    Write-Host "[FAIL] cannot parse dsh version from: $($verRaw.Trim())"
    exit 1
}
$major = [int]$m.Groups[1].Value
$minor = [int]$m.Groups[2].Value
$patch = [int]$m.Groups[3].Value
$tooOld = ($major -lt 0) -or ($major -eq 0 -and $minor -lt 2)
if ($tooOld) {
    Write-Host "[FAIL] dsh $major.$minor.$patch is too old; needs >= 0.2.0."
    Write-Host "       Upgrade with: npm install -g @deepseek-ai/dsh@latest"
    exit 1
}
Write-Host "      dsh version: $major.$minor.$patch (ok)"

# 3. write profile files
Write-Host "[3/4] writing profile to $profileDir ..."
New-Item -ItemType Directory -Force -Path $profileDir | Out-Null

$packageJson = @"
{
  "name": "dsh-profile-acp",
  "private": true,
  "dsh": {
    "profile": {
      "bundles": [
        "@deepseek-ai/dsh-base",
        "@deepseek-ai/dsh-acp-app"
      ]
    }
  }
}

"@
[System.IO.File]::WriteAllText($packageJsonPath, $packageJson, $utf8NoBom)
Write-Host "      wrote package.json (bundles: dsh-base + dsh-acp-app)"

$patchYml = @"
# BuddyBridge Deep generated user layer (overwritten by every setup run).
# Base plugins and tools come from the dsh-base + dsh-acp-app bundles.
# Only the ACP model route is overridden here.

- id: acp
  config:
    provider: $Provider
    model: $Model

"@
[System.IO.File]::WriteAllText($patchPath, $patchYml, $utf8NoBom)
Write-Host "      wrote cordis.patch.yml (provider=$Provider model=$Model)"

# 4. verify: the composed tree must carry the ACP bundle and the file tools
Write-Host "[4/4] verifying profile tree (dsh --profile acp --dump-config) ..."
$dumpRaw = (& dsh --profile acp --dump-config 2>&1 | Out-String)
$dumpCode = $LASTEXITCODE
if ($dumpCode -ne 0) {
    Write-Host "[FAIL] profile tree failed to load:"
    Write-Host $dumpRaw
    exit 1
}
$missing = @()
foreach ($marker in @("@deepseek-ai/dsh-acp-app", "dsh-tool-fs")) {
    if ($dumpRaw -notlike "*$marker*") { $missing += $marker }
}
if ($missing.Count -gt 0) {
    Write-Host "[FAIL] composed tree is missing: $($missing -join ', ')"
    exit 1
}
Write-Host "      ok: ACP transport + file tools are mounted"

Write-Host ""
Write-Host "Done. Set the ACP command in the plugin settings to:"
Write-Host ""
Write-Host "    dsh --profile acp"
Write-Host ""
Write-Host "Then click 'Diagnose' (or run a smoke test) in the plugin."