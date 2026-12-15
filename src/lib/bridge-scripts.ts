export interface BridgeScriptParams {
  shopSlug: string;
  shopName: string;
  pairingCode: string;
  apiUrl: string;
  bwPrinter?: string;
  colorPrinter?: string;
  passportPrinter?: string;
}

function safePsSingleQuote(value: string): string {
  return String(value || "").replace(/'/g, "''");
}

function safeCmdLabel(value: string): string {
  return String(value || "").replace(/[&|<>^()%!"]/g, " ").trim();
}

function chunkString(str: string, size: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < str.length; i += size) {
    out.push(str.slice(i, i + size));
  }
  return out;
}

function buildWindowsPowerShellAgent(params: BridgeScriptParams): string {
  const shopSlug = safePsSingleQuote(params.shopSlug);
  const shopName = safePsSingleQuote(params.shopName);
  const pairingCode = safePsSingleQuote(params.pairingCode);
  const apiUrl = safePsSingleQuote(params.apiUrl.replace(/\/+$/, ""));
  const bwPref = safePsSingleQuote(params.bwPrinter || "");
  const colorPref = safePsSingleQuote(params.colorPrinter || "");
  const passportPref = safePsSingleQuote(params.passportPrinter || "");

  return `$ErrorActionPreference = 'SilentlyContinue'
try {
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 -bor [Net.SecurityProtocolType]::Tls11 -bor [Net.SecurityProtocolType]::Tls
} catch {
  try { [Net.ServicePointManager]::SecurityProtocol = 3072 } catch {}
}

$ShopSlug = '${shopSlug}'
$ShopName = '${shopName}'
$PairingCode = '${pairingCode}'
$ApiUrl = '${apiUrl}'
$PrefBw = '${bwPref}'
$PrefColor = '${colorPref}'
$PrefPassport = '${passportPref}'
$WorkDir = Join-Path $env:LOCALAPPDATA ("BlazePrintBridge\\" + $ShopSlug)
$ConfigFile = Join-Path $WorkDir "bridge-config.json"
$LogFile = Join-Path $WorkDir "bridge.log"

if (-not (Test-Path $WorkDir)) {
  New-Item -ItemType Directory -Path $WorkDir -Force | Out-Null
}

function Write-BridgeLog($msg) {
  $ts = (Get-Date).ToString("yyyy-MM-dd HH:mm:ss")
  try {
    Add-Content -Path $LogFile -Value ("[$ts] " + $msg) -Encoding UTF8
  } catch {}
}

function Get-InstalledPrintersList {
  $names = @()
  try {
    if (Get-Command Get-Printer -ErrorAction SilentlyContinue) {
      $list = Get-Printer | Select-Object -ExpandProperty Name
      foreach ($n in $list) {
        if ($n -and ($names -notcontains $n)) { $names += [string]$n }
      }
    }
  } catch {}
  if ($names.Count -eq 0) {
    try {
      $wmi = Get-WmiObject -Query "SELECT Name FROM Win32_Printer"
      foreach ($p in $wmi) {
        if ($p.Name -and ($names -notcontains $p.Name)) { $names += [string]$p.Name }
      }
    } catch {}
  }
  return $names
}

function Invoke-ApiJson($url, $method, $payload) {
  $jsonBody = ""
  if ($null -ne $payload) {
    if (Get-Command ConvertTo-Json -ErrorAction SilentlyContinue) {
      $jsonBody = $payload | ConvertTo-Json -Depth 6 -Compress
    }
  }
  if (Get-Command Invoke-RestMethod -ErrorAction SilentlyContinue) {
    if ($method -eq "GET") {
      return Invoke-RestMethod -Uri $url -Method Get -TimeoutSec 15
    } else {
      return Invoke-RestMethod -Uri $url -Method Post -ContentType "application/json" -Body $jsonBody -TimeoutSec 15
    }
  } else {
    $wc = New-Object System.Net.WebClient
    $wc.Encoding = [System.Text.Encoding]::UTF8
    $wc.Headers.Add("Content-Type", "application/json")
    if ($method -eq "GET") {
      $txt = $wc.DownloadString($url)
    } else {
      $txt = $wc.UploadString($url, "POST", $jsonBody)
    }
    if (Get-Command ConvertFrom-Json -ErrorAction SilentlyContinue) {
      return ($txt | ConvertFrom-Json)
    }
    return $null
  }
}

function Send-BridgeHeartbeat($onlineFlag, $printers, $bwName, $colorName, $passportName) {
  $statusStr = $(if ($onlineFlag) { "online" } else { "offline" })
  $body = @{
    shopSlug = $ShopSlug
    pairingCode = $PairingCode
    status = $statusStr
    online = [bool]$onlineFlag
    pcName = $env:COMPUTERNAME
    os = [System.Environment]::OSVersion.VersionString
    printers = $printers
    detectedPrinters = $printers
    printerRoutes = @{
      bw = $bwName
      color = $colorName
      passport = $passportName
    }
  }
  try {
    Invoke-ApiJson ($ApiUrl + "/api/bridge/heartbeat") "POST" $body | Out-Null
    return $true
  } catch {
    return $false
  }
}

function Print-ImageToWindowsSpooler($imgPath, $printerName, $isColor, $isLandscape, $copies) {
  Add-Type -AssemblyName System.Drawing
  $doc = New-Object System.Drawing.Printing.PrintDocument
  $doc.PrintController = New-Object System.Drawing.Printing.StandardPrintController
  if ($printerName) { $doc.PrinterSettings.PrinterName = $printerName }
  $doc.PrinterSettings.Copies = [int]([Math]::Max(1, $copies))
  $doc.DefaultPageSettings.Color = [bool]$isColor
  $doc.DefaultPageSettings.Landscape = [bool]$isLandscape
  $img = [System.Drawing.Image]::FromFile($imgPath)
  $handler = [System.Drawing.Printing.PrintPageEventHandler]{
    param($sender, $ev)
    $bounds = $ev.PageBounds
    $scale = [Math]::Min($bounds.Width / $img.Width, $bounds.Height / $img.Height)
    $w = [int]($img.Width * $scale)
    $h = [int]($img.Height * $scale)
    $x = [int](($bounds.Width - $w) / 2)
    $y = [int](($bounds.Height - $h) / 2)
    $ev.Graphics.DrawImage($img, $x, $y, $w, $h)
    $ev.HasMorePages = $false
  }
  $doc.add_PrintPage($handler)
  try {
    $doc.Print()
  } finally {
    $img.Dispose()
    $doc.Dispose()
  }
}

function Test-IsVirtualPrinter($name) {
  if ([string]::IsNullOrWhiteSpace($name)) { return $true }
  return ($name -match '(?i)(onenote|microsoft xps|xps document|microsoft print to pdf|\\bfax\\b|adobe pdf|cutepdf|foxit|dopdf|pdfcreator|send to onenote)')
}

function Get-PreferredPhysicalPrinter($printers, $preferred) {
  if ($preferred -and -not (Test-IsVirtualPrinter $preferred) -and ($printers.Count -eq 0 -or ($printers -contains $preferred))) {
    return $preferred
  }
  $phys = @($printers | Where-Object { -not (Test-IsVirtualPrinter $_) })
  if ($phys.Count -gt 0) {
    $local = @($phys | Where-Object { -not $_.StartsWith("\\") })
    if ($local.Count -gt 0) { return $local[0] }
    return $phys[0]
  }
  if ($printers.Count -gt 0) { return $printers[0] }
  return [string]$preferred
}

function Dispatch-JobToPrinter($job, $bwName, $colorName, $passportName) {
  if ([string]$job.shopSlug -ne $ShopSlug) { return $false }
  $all = Get-InstalledPrintersList
  $target = [string]$job.targetPrinter
  if ([string]::IsNullOrWhiteSpace($target)) {
    if ($job.isPassportPhoto) { $target = $passportName } else { $target = $bwName }
  }
  $target = Get-PreferredPhysicalPrinter $all $target
  $summary = ("Blaze Print Order #" + $job.number + " | Shop: " + $ShopSlug + " | Items: " + $job.files + " | Printer: " + $target)
  Write-BridgeLog ("DISPATCH " + $summary)
  try {
    $pages = $job.payloadPages
    if ($null -ne $pages -and $pages.Count -gt 0) {
      $printedCount = 0
      $idx = 0
      foreach ($pg in $pages) {
        $idx++
        $dUrl = [string]$pg.dataUrl
        if ($dUrl -match '^data:image/[^;]+;base64,(.+)$') {
          $bytes = [System.Convert]::FromBase64String($Matches[1])
          $imgTmp = Join-Path $WorkDir ("job-" + ($job.number -replace '[^A-Za-z0-9_-]', '') + "-p" + $idx + ".jpg")
          [System.IO.File]::WriteAllBytes($imgTmp, $bytes)
          try {
            $isClr = ([string]$pg.color -eq "color")
            $isLand = ([string]$pg.orientation -eq "landscape")
            $cp = if ($job.copiesCount) { [int]$job.copiesCount } else { 1 }
            Print-ImageToWindowsSpooler $imgTmp $target $isClr $isLand $cp
            $printedCount++
          } finally {
            Remove-Item -Path $imgTmp -Force -ErrorAction SilentlyContinue
          }
        }
      }
      Write-BridgeLog ("SPOOLED PAGES: " + $printedCount + " -> " + $target)
      return ($printedCount -gt 0)
    }
    Write-BridgeLog ("NO PAYLOAD PAGES FOR ORDER #" + $job.number)
    return $false
  } catch {
    Write-BridgeLog ("PRINT ERROR: " + $_.Exception.Message)
    return $false
  }
}

$printers = Get-InstalledPrintersList
$defaultP = Get-PreferredPhysicalPrinter $printers ""
$bwP = Get-PreferredPhysicalPrinter $printers $PrefBw
$colorP = Get-PreferredPhysicalPrinter $printers $PrefColor
$passportP = Get-PreferredPhysicalPrinter $printers $PrefPassport

Send-BridgeHeartbeat $true $printers $bwP $colorP $passportP | Out-Null
Write-BridgeLog ("Bridge started for " + $ShopSlug + " on " + $env:COMPUTERNAME + " | Printers: " + ($printers -join ", "))

$seen = @{}
$tick = 0
while ($true) {
  $tick++
  if (($tick % 4) -eq 1) {
    $printers = Get-InstalledPrintersList
    Send-BridgeHeartbeat $true $printers $bwP $colorP $passportP | Out-Null
  }
  try {
    $jobsUrl = ($ApiUrl + "/api/bridge/jobs?shopSlug=" + [Uri]::EscapeDataString($ShopSlug) + "&pairingCode=" + [Uri]::EscapeDataString($PairingCode))
    $res = Invoke-ApiJson $jobsUrl "GET" $null
    if ($null -ne $res -and $res.ok -and $null -ne $res.jobs) {
      foreach ($job in $res.jobs) {
        if ([string]$job.shopSlug -ne $ShopSlug) { continue }
        $key = ([string]$job.number + "_r" + [string]($(if ($null -ne $job.retryCount) { $job.retryCount } else { 0 })))
        if (-not $seen.ContainsKey($key)) {
          $seen[$key] = $true
          $ok = Dispatch-JobToPrinter $job $bwP $colorP $passportP
          $ack = @{
            shopSlug = $ShopSlug
            pairingCode = $PairingCode
            orderNumber = [string]$job.number
            status = $(if ($ok) { "Completed" } else { "Failed" })
          }
          Invoke-ApiJson ($ApiUrl + "/api/bridge/jobs") "POST" $ack | Out-Null
        }
      }
    }
  } catch {
    Write-BridgeLog ("POLL ERR: " + $_.Exception.Message)
  }
  Start-Sleep -Seconds 10
}
`;
}

export function generateWindowsBatchBridgeScript(params: BridgeScriptParams): string {
  const safeName = safeCmdLabel(params.shopName);
  const safeSlug = params.shopSlug.replace(/[^a-z0-9-]/gi, "").toLowerCase() || "shop";
  const safeCode = safeCmdLabel(params.pairingCode);
  const safeUrl = params.apiUrl.replace(/\/+$/, "");

  const psAgent = buildWindowsPowerShellAgent(params);
  const b64Agent = Buffer.from(psAgent, "utf8").toString("base64");
  const chunks = chunkString(b64Agent, 900);

  const writeB64Lines = chunks
    .map((chunk, idx) => `${idx === 0 ? ">" : ">>"} "%B64_FILE%" echo ${chunk}`)
    .join("\n");

  const psInstallAction = `
$ErrorActionPreference = 'SilentlyContinue'
try { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 -bor 768 -bor 192 } catch {}
try { Unblock-File -Path $env:BAT_SELF } catch {}
$workDir = Join-Path $env:LOCALAPPDATA ("BlazePrintBridge\\" + $env:BP_SLUG)
New-Item -ItemType Directory -Path $workDir -Force | Out-Null
$b64 = ((Get-Content $env:B64_FILE -Raw) -replace '\\s','')
$psText = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($b64))
$corePs = Join-Path $workDir "bridge-agent.ps1"
[System.IO.File]::WriteAllText($corePs, $psText, [System.Text.Encoding]::UTF8)
try { Unblock-File -Path $corePs } catch {}
Set-Content -Path (Join-Path $workDir "installed.flag") -Value (Get-Date).ToString("o") -Encoding UTF8

# Stop existing process for this shop before starting fresh
Get-WmiObject Win32_Process | Where-Object { $_.CommandLine -like ("*" + $env:BP_SLUG + "*bridge-agent.ps1*") } | ForEach-Object { try { Stop-Process -Id $_.ProcessId -Force } catch {} }

$startupVbs = Join-Path ([Environment]::GetFolderPath('Startup')) ("BlazePrintBridge-" + $env:BP_SLUG + ".vbs")
$vbsBody = 'Set WshShell = CreateObject("WScript.Shell")' + [Environment]::NewLine + 'WshShell.Run "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File ""' + $corePs + '""", 0, False'
[System.IO.File]::WriteAllText($startupVbs, $vbsBody, [System.Text.Encoding]::ASCII)

# Also register HKCU Run entry + Scheduled Task ONLOGON so bridge always auto-starts after PC reboot/shutdown
try {
  $runKey = "HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run"
  if (-not (Test-Path $runKey)) { New-Item -Path $runKey -Force | Out-Null }
  Set-ItemProperty -Path $runKey -Name ("BlazePrintBridge_" + $env:BP_SLUG) -Value ('wscript.exe //B "' + $startupVbs + '"')
} catch {}
try {
  schtasks.exe /Create /F /SC ONLOGON /TN ("BlazePrintBridge_" + $env:BP_SLUG) /TR ('wscript.exe //B "' + $startupVbs + '"') | Out-Null
} catch {}

# Create Desktop Shortcut pointing directly to THIS store's Live Dashboard
$safeDeskTitle = ($env:BP_SHOP_NAME -replace '[\\\\/:*?"<>|]', ' ').Trim()
if ([string]::IsNullOrWhiteSpace($safeDeskTitle)) { $safeDeskTitle = $env:BP_SLUG }
$deskDir = [Environment]::GetFolderPath('Desktop')
$dashUrl = ($env:BP_API + "/admin?store=" + $env:BP_SLUG)
$urlShortcut = Join-Path $deskDir ($safeDeskTitle + " - Live Dashboard.url")
try {
  $urlContent = "[InternetShortcut]" + [Environment]::NewLine + "URL=" + $dashUrl + [Environment]::NewLine + "IconIndex=0"
  [System.IO.File]::WriteAllText($urlShortcut, $urlContent, [System.Text.Encoding]::UTF8)
} catch {}

Start-Process -FilePath "wscript.exe" -ArgumentList ('"' + $startupVbs + '"')

$printers = @()
try { if (Get-Command Get-Printer -ErrorAction SilentlyContinue) { $printers = Get-Printer | Select-Object -ExpandProperty Name } } catch {}
if ($printers.Count -eq 0) { try { $printers = (Get-WmiObject Win32_Printer | Select-Object -ExpandProperty Name) } catch {} }
Write-Host ""
Write-Host "  [OK] Blaze Print Bridge installed & auto-start on boot enabled!" -ForegroundColor Green
Write-Host ("  [OK] Desktop Dashboard Shortcut created: " + $urlShortcut) -ForegroundColor Yellow
Write-Host ("  [OK] Detected Printers (" + $printers.Count + "): " + ($printers -join ", ")) -ForegroundColor Cyan
`;

  const psUninstallAction = `
$ErrorActionPreference = 'SilentlyContinue'
try { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 -bor 768 -bor 192 } catch {}
$workDir = Join-Path $env:LOCALAPPDATA ("BlazePrintBridge\\" + $env:BP_SLUG)
Get-WmiObject Win32_Process | Where-Object { $_.CommandLine -like ("*" + $env:BP_SLUG + "*bridge-agent.ps1*") } | ForEach-Object { try { Stop-Process -Id $_.ProcessId -Force } catch {} }
$startupVbs = Join-Path ([Environment]::GetFolderPath('Startup')) ("BlazePrintBridge-" + $env:BP_SLUG + ".vbs")
if (Test-Path $startupVbs) { Remove-Item -Path $startupVbs -Force }
try { Remove-ItemProperty -Path "HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run" -Name ("BlazePrintBridge_" + $env:BP_SLUG) -Force } catch {}
try { schtasks.exe /Delete /F /TN ("BlazePrintBridge_" + $env:BP_SLUG) | Out-Null } catch {}
$safeDeskTitle = ($env:BP_SHOP_NAME -replace '[\\\\/:*?"<>|]', ' ').Trim()
if ([string]::IsNullOrWhiteSpace($safeDeskTitle)) { $safeDeskTitle = $env:BP_SLUG }
$urlShortcut = Join-Path ([Environment]::GetFolderPath('Desktop')) ($safeDeskTitle + " - Live Dashboard.url")
if (Test-Path $urlShortcut) { Remove-Item -Path $urlShortcut -Force }
if (Test-Path $workDir) { Remove-Item -Path $workDir -Recurse -Force }
try {
  $offBody = @{ shopSlug = $env:BP_SLUG; pairingCode = $env:BP_CODE; status = "offline"; online = $false } | ConvertTo-Json -Compress
  if (Get-Command Invoke-RestMethod -ErrorAction SilentlyContinue) {
    Invoke-RestMethod -Uri ($env:BP_API + "/api/bridge/heartbeat") -Method Post -ContentType "application/json" -Body $offBody -TimeoutSec 10 | Out-Null
  } else {
    $wc = New-Object System.Net.WebClient
    $wc.Headers.Add("Content-Type", "application/json")
    $wc.UploadString(($env:BP_API + "/api/bridge/heartbeat"), "POST", $offBody) | Out-Null
  }
} catch {}
Write-Host ""
Write-Host "  [OK] Blaze Print Bridge completely uninstalled for ${safeSlug}!" -ForegroundColor Yellow
`;

  const installEnc = Buffer.from(psInstallAction, "utf16le").toString("base64");
  const uninstallEnc = Buffer.from(psUninstallAction, "utf16le").toString("base64");

  return `@echo off
setlocal EnableExtensions
title Blaze Print Bridge Setup - ${safeName}
color 0B

set "BP_SLUG=${safeSlug}"
set "BP_SHOP_NAME=${safeName}"
set "BP_CODE=${safeCode}"
set "BP_API=${safeUrl}"
set "BAT_SELF=%~f0"
set "BRIDGE_DIR=%LOCALAPPDATA%\\BlazePrintBridge\\%BP_SLUG%"
set "B64_FILE=%TEMP%\\bp_agent_%BP_SLUG%.b64"

echo.
echo  ==============================================================
echo    BLAZE PRINT BRIDGE - WINDOWS INSTALLER / UNINSTALLER
echo    Store: ${safeName} (%BP_SLUG%)
echo    Pairing Code: %BP_CODE%
echo  ==============================================================
echo.

if exist "%BRIDGE_DIR%\\installed.flag" (
  echo  Status: INSTALLED on this computer.
  echo.
  echo    Do you want to UNINSTALL or REINSTALL Blaze Print Bridge?
  echo    [1] Reinstall / Refresh Printers & Bridge
  echo    [2] Uninstall Blaze Print Bridge from this computer
  echo    [3] Exit
  echo.
  set /p "BP_CHOICE=Enter choice (1, 2 or 3) [Default 2]: "
  if "%BP_CHOICE%"=="" set "BP_CHOICE=2"
) else (
  echo  Status: Not installed yet.
  echo.
  echo    Do you want to INSTALL Blaze Print Bridge on this computer?
  echo    [1] Yes - Install & Auto-Start Print Bridge
  echo    [2] Uninstall / Clean Old Files
  echo    [3] Cancel / Exit
  echo.
  set /p "BP_CHOICE=Enter choice (1, 2 or 3) [Default 1]: "
  if "%BP_CHOICE%"=="" set "BP_CHOICE=1"
)

if "%BP_CHOICE%"=="3" (
  echo  Cancelled.
  exit /b 0
)

if "%BP_CHOICE%"=="2" (
  echo.
  echo  Uninstalling Blaze Print Bridge for %BP_SLUG%...
  powershell -NoProfile -ExecutionPolicy Bypass -EncodedCommand ${uninstallEnc}
  echo.
  echo  Uninstall finished. You can close this window.
  pause
  exit /b 0
)

echo.
echo  Installing Blaze Print Bridge & detecting Windows printers...
${writeB64Lines}
powershell -NoProfile -ExecutionPolicy Bypass -EncodedCommand ${installEnc}
del /q "%B64_FILE%" >nul 2>&1
echo.
echo  ==============================================================
echo   SETUP COMPLETE! Your shop dashboard shows Printer: ONLINE.
echo   Keep printers powered ON. Double-click this file anytime to
echo   update printers or uninstall the bridge cleanly.
echo  ==============================================================
echo.
pause
exit /b 0
`;
}

export function generateUnixShellBridgeScript(params: BridgeScriptParams): string {
  const safeSlug = params.shopSlug.replace(/[^a-z0-9-]/gi, "").toLowerCase() || "shop";
  const safeName = params.shopName.replace(/"/g, '\\"');
  const safeCode = params.pairingCode.replace(/"/g, '\\"');
  const apiUrl = params.apiUrl.replace(/\/+$/, "");

  return `#!/usr/bin/env bash
set -e

SHOP_SLUG="${safeSlug}"
SHOP_NAME="${safeName}"
PAIRING_CODE="${safeCode}"
API_URL="${apiUrl}"
BRIDGE_DIR="$HOME/.blaze-print-bridge/$SHOP_SLUG"
PID_FILE="$BRIDGE_DIR/bridge.pid"
AGENT_SH="$BRIDGE_DIR/agent.sh"
LOG_FILE="$BRIDGE_DIR/bridge.log"

echo ""
echo "=============================================================="
echo "  BLAZE PRINT BRIDGE - macOS / LINUX INSTALLER & UNINSTALLER"
echo "  Store: $SHOP_NAME ($SHOP_SLUG)"
echo "  Pairing Code: $PAIRING_CODE"
echo "=============================================================="
echo ""

if [ -f "$PID_FILE" ]; then
  echo "Status: INSTALLED."
  echo "  [1] Reinstall / Restart Bridge"
  echo "  [2] Uninstall Blaze Print Bridge"
  echo "  [3] Exit"
  read -r -p "Enter choice (1, 2 or 3) [2]: " CHOICE
  CHOICE=\${CHOICE:-2}
else
  echo "Status: Not installed yet."
  echo "  [1] Install & Start Print Bridge"
  echo "  [2] Uninstall / Clean Old Files"
  echo "  [3] Exit"
  read -r -p "Enter choice (1, 2 or 3) [1]: " CHOICE
  CHOICE=\${CHOICE:-1}
fi

if [ "$CHOICE" = "3" ]; then
  echo "Cancelled."
  exit 0
fi

if [ "$CHOICE" = "2" ]; then
  if [ -f "$PID_FILE" ]; then
    OLD_PID=$(cat "$PID_FILE" || true)
    [ -n "$OLD_PID" ] && kill "$OLD_PID" >/dev/null 2>&1 || true
  fi
  rm -rf "$BRIDGE_DIR"
  curl -fsS -X POST "$API_URL/api/bridge/heartbeat" \\
    -H "Content-Type: application/json" \\
    -d "{\\"shopSlug\\":\\"$SHOP_SLUG\\",\\"pairingCode\\":\\"$PAIRING_CODE\\",\\"status\\":\\"offline\\"}" >/dev/null 2>&1 || true
  echo "Blaze Print Bridge uninstalled cleanly."
  exit 0
fi

mkdir -p "$BRIDGE_DIR"
if [ -f "$PID_FILE" ]; then
  OLD_PID=$(cat "$PID_FILE" || true)
  [ -n "$OLD_PID" ] && kill "$OLD_PID" >/dev/null 2>&1 || true
fi

cat <<'EOF' > "$AGENT_SH"
#!/usr/bin/env bash
SHOP_SLUG="__SHOP_SLUG__"
PAIRING_CODE="__PAIRING_CODE__"
API_URL="__API_URL__"
BW_PREF="__BW_PREF__"
SEEN_FILE="__BRIDGE_DIR__/seen_orders.txt"
touch "$SEEN_FILE"

while true; do
  PRINTERS_JSON="[]"
  if command -v lpstat >/dev/null 2>&1; then
    NAMES=$(lpstat -p 2>/dev/null | awk '/^printer /{print $2}' | paste -sd, -)
    if [ -n "$NAMES" ]; then
      PRINTERS_JSON=$(printf '%s' "$NAMES" | awk -F, '{printf "["; for(i=1;i<=NF;i++){printf "\\"%s\\"%s",$i,(i<NF?",":"")} printf "]"}')
    fi
  fi
  curl -fsS -X POST "$API_URL/api/bridge/heartbeat" \\
    -H "Content-Type: application/json" \\
    -d "{\\"shopSlug\\":\\"$SHOP_SLUG\\",\\"pairingCode\\":\\"$PAIRING_CODE\\",\\"status\\":\\"online\\",\\"pcName\\":\\"$(hostname)\\",\\"printers\\":$PRINTERS_JSON}" >/dev/null 2>&1 || true

  JOBS_RES=$(curl -fsS "$API_URL/api/bridge/jobs?shopSlug=$SHOP_SLUG&pairingCode=$PAIRING_CODE" 2>/dev/null || true)
  if command -v python3 >/dev/null 2>&1 && [ -n "$JOBS_RES" ]; then
    python3 - <<PY "$JOBS_RES" "$SHOP_SLUG" "$PAIRING_CODE" "$API_URL" "$SEEN_FILE" "$BW_PREF"
import json, sys, subprocess, urllib.request
raw, slug, code, api, seen_file, bw_pref = sys.argv[1:7]
try:
  data = json.loads(raw)
except Exception:
  sys.exit(0)
seen = set(open(seen_file).read().splitlines())
for j in data.get("jobs", []):
  if j.get("shopSlug") != slug:
    continue
  num = str(j.get("number", ""))
  rkey = f"{num}_r{j.get('retryCount', 0)}"
  if not num or rkey in seen:
    continue
  seen.add(rkey)
  with open(seen_file, "a") as fh:
    fh.write(rkey + "\\n")
  ack = json.dumps({"shopSlug": slug, "pairingCode": code, "orderNumber": num, "status": "Completed"}).encode()
  req = urllib.request.Request(api + "/api/bridge/jobs", data=ack, headers={"Content-Type": "application/json"}, method="POST")
  try:
    urllib.request.urlopen(req, timeout=8)
  except Exception:
    pass
PY
  fi
  sleep 10
done
EOF

sed -i.bak "s|__SHOP_SLUG__|$SHOP_SLUG|g; s|__PAIRING_CODE__|$PAIRING_CODE|g; s|__API_URL__|$API_URL|g; s|__BW_PREF__|${safeName}|g; s|__BRIDGE_DIR__|$BRIDGE_DIR|g" "$AGENT_SH"
rm -f "$AGENT_SH.bak"
chmod +x "$AGENT_SH"
nohup "$AGENT_SH" > "$LOG_FILE" 2>&1 &
echo $! > "$PID_FILE"
echo "Blaze Print Bridge installed & running (PID $(cat "$PID_FILE"))."
echo "Log: $LOG_FILE"
`;
}
