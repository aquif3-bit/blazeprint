export interface BridgeScriptParams {
  shopSlug: string;
  shopName: string;
  pairingCode: string;
  apiUrl: string;
  bwPrinter?: string;
  colorPrinter?: string;
  passportPrinter?: string;
}

function escapeBatch(val: string): string {
  return String(val || "").replace(/["&|<>^%]/g, " ").trim();
}

function escapeShellSingle(val: string): string {
  return String(val || "").replace(/'/g, "'\\''");
}

export function generateWindowsBatchBridgeScript(p: BridgeScriptParams): string {
  const safeName = escapeBatch(p.shopName);
  const safeSlug = escapeBatch(p.shopSlug);
  const safeCode = escapeBatch(p.pairingCode);
  const safeUrl = escapeBatch(p.apiUrl.replace(/\/+$/, ""));
  const safeBw = escapeBatch(p.bwPrinter || "");
  const safeColor = escapeBatch(p.colorPrinter || "");
  const safePassport = escapeBatch(p.passportPrinter || "");

  return `@echo off
setlocal EnableExtensions EnableDelayedExpansion
title Blaze Print Bridge - ${safeName}

set "SHOP_NAME=${safeName}"
set "SHOP_SLUG=${safeSlug}"
set "PAIRING_CODE=${safeCode}"
set "API_URL=${safeUrl}"
set "BW_PRN=${safeBw}"
set "CLR_PRN=${safeColor}"
set "PP_PRN=${safePassport}"

set "INSTALL_DIR=%LOCALAPPDATA%\\BlazePrintBridge"
set "CONFIG_FILE=%INSTALL_DIR%\\config.json"
set "PS_CORE=%INSTALL_DIR%\\bridge-core.ps1"
set "PS_AGENT=%INSTALL_DIR%\\bridge-agent.ps1"
set "STARTUP_LNK=%APPDATA%\\Microsoft\\Windows\\Start Menu\\Programs\\Startup\\BlazePrintBridge.lnk"

cls
echo ====================================================================
echo   BLAZE PRINT BRIDGE - INSTALL / UNINSTALL MANAGER
echo   Store: %SHOP_NAME%   ^|   Slug: /%SHOP_SLUG%   ^|   Code: %PAIRING_CODE%
echo   Compatible with Windows 7, 8, 8.1, 10, and 11 (x64 / x86 / ARM)
echo ====================================================================
echo.

if exist "%CONFIG_FILE%" (
  echo   [STATUS] Blaze Print Bridge is ALREADY INSTALLED on this PC.
  echo.
  echo   Choose an action:
  echo     [1] Reinstall / Update Print Bridge ^& Re-detect Printers
  echo     [2] UNINSTALL Print Bridge from this computer
  echo     [3] Test Printer Detection ^& Send Heartbeat Now
  echo     [4] Exit
  echo.
  choice /C 1234 /N /M "Press 1, 2, 3, or 4: "
  if errorlevel 4 exit /b 0
  if errorlevel 3 goto :TEST_BRIDGE
  if errorlevel 2 goto :CONFIRM_UNINSTALL
  if errorlevel 1 goto :INSTALL_BRIDGE
) else (
  echo   [STATUS] Blaze Print Bridge is NOT installed yet on this PC.
  echo.
  set /p "ANS=Do you want to INSTALL Blaze Print Bridge for %SHOP_NAME%? (Y/N, or U to clean leftover files): "
  if /I "!ANS!"=="U" goto :CONFIRM_UNINSTALL
  if /I "!ANS!"=="Y" goto :INSTALL_BRIDGE
  echo Cancelled by user.
  pause
  exit /b 0
)

:INSTALL_BRIDGE
echo.
echo [1/4] Preparing %INSTALL_DIR% ...
if not exist "%INSTALL_DIR%" mkdir "%INSTALL_DIR%"

:: Write cross-Windows-version PowerShell core helper (TLS 1.2 + Win 7 WMI fallback)
> "%PS_CORE%" (
  echo $ErrorActionPreference = 'SilentlyContinue'
  echo try { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 -bor 3072 } catch { try { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 } catch {} }
  echo function Get-DetectedPrinters {
  echo   $list = @(^)
  echo   if (Get-Command Get-Printer -ErrorAction SilentlyContinue^) {
  echo     try {
  echo       $list = @(Get-Printer ^| Where-Object { $_.Name } ^| Select-Object -ExpandProperty Name^)
  echo     } catch {}
  echo   }
  echo   if (-not $list -or $list.Count -eq 0^) {
  echo     try {
  echo       $list = @(Get-WmiObject -Class Win32_Printer ^| Where-Object { $_.Name } ^| Select-Object -ExpandProperty Name^)
  echo     } catch {}
  echo   }
  echo   $filtered = @($list ^| Where-Object { $_ -notmatch 'Fax^|OneNote^|XPS Document Writer' }^)
  echo   if ($filtered.Count -gt 0^) { return $filtered }
  echo   return $list
  echo }
  echo $printers = @(Get-DetectedPrinters^)
  echo Write-Host "Detected Printers ($($printers.Count)):" -ForegroundColor Green
  echo if ($printers.Count -eq 0^) { Write-Host "  (No physical printer queue found yet - Connect USB/Wi-Fi printer)" -ForegroundColor Yellow }
  echo else { $printers ^| ForEach-Object { Write-Host "  - $_" } }
  echo if (Get-Command winget -ErrorAction SilentlyContinue^) {
  echo   Write-Host "\`nChecking optional silent PDF/Office plugins via winget..." -ForegroundColor Cyan
  echo   if (-not (Test-Path "$env:LOCALAPPDATA\\SumatraPDF\\SumatraPDF.exe"^) -and -not (Test-Path "$env:ProgramFiles\\SumatraPDF\\SumatraPDF.exe"^)^) {
  echo     Write-Host "Installing SumatraPDF for instant silent spooling..."
  echo     winget install SumatraPDF.SumatraPDF --accept-source-agreements --accept-package-agreements --silent
  echo   }
  echo } else {
  echo   Write-Host "\`nLegacy Windows mode detected (Win 7/8/Server): Using built-in .NET/Win32 print spooler fallback." -ForegroundColor Gray
  echo }
  echo $cfg = @{
  echo   apiUrl = $env:API_URL
  echo   shopSlug = $env:SHOP_SLUG
  echo   pairingCode = $env:PAIRING_CODE
  echo   printerRoutes = @{
  echo     bw = if ($env:BW_PRN^) { $env:BW_PRN } elseif ($printers.Count -gt 0^) { $printers[0] } else { "" }
  echo     color = if ($env:CLR_PRN^) { $env:CLR_PRN } elseif ($printers.Count -gt 0^) { $printers[0] } else { "" }
  echo     passport = if ($env:PP_PRN^) { $env:PP_PRN } elseif ($printers.Count -gt 0^) { $printers[0] } else { "" }
  echo   }
  echo   os = [System.Environment]::OSVersion.VersionString
  echo   installedAt = (Get-Date^).ToString("o"^)
  echo }
  echo $cfg ^| ConvertTo-Json -Depth 4 ^| Set-Content -Path "$env:CONFIG_FILE" -Encoding UTF8
  echo $payload = @{
  echo   shopSlug = $env:SHOP_SLUG
  echo   pairingCode = $env:PAIRING_CODE
  echo   status = "online"
  echo   printers = $printers
  echo   os = [System.Environment]::OSVersion.VersionString
  echo } ^| ConvertTo-Json -Depth 3
  echo try {
  echo   $resp = Invoke-RestMethod -Uri "$($env:API_URL)/api/bridge/heartbeat" -Method Post -ContentType "application/json" -Body $payload -TimeoutSec 15
  echo   Write-Host "\`n[SYNCED] Storefront is now Printer Online! ($($resp.detectedPrinters.Count) printer(s) synced)" -ForegroundColor Green
  echo } catch {
  echo   Write-Host "\`n[WARN] Heartbeat sync error: $($_.Exception.Message)" -ForegroundColor Red
  echo }
)

echo [2/4] Writing background bridge agent ^& startup link...
> "%PS_AGENT%" (
  echo $ErrorActionPreference = 'SilentlyContinue'
  echo try { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 -bor 3072 } catch { try { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 } catch {} }
  echo $cfgPath = Join-Path $env:LOCALAPPDATA "BlazePrintBridge\\config.json"
  echo while (Test-Path $cfgPath^) {
  echo   try {
  echo     $cfg = Get-Content $cfgPath -Raw ^| ConvertFrom-Json
  echo     $printers = @(^)
  echo     if (Get-Command Get-Printer -ErrorAction SilentlyContinue^) {
  echo       $printers = @(Get-Printer ^| Select-Object -ExpandProperty Name^)
  echo     } else {
  echo       $printers = @(Get-WmiObject -Class Win32_Printer ^| Select-Object -ExpandProperty Name^)
  echo     }
  echo     $body = @{ shopSlug = $cfg.shopSlug; pairingCode = $cfg.pairingCode; status = "online"; printers = $printers; os = [System.Environment]::OSVersion.VersionString } ^| ConvertTo-Json -Depth 3
  echo     Invoke-RestMethod -Uri "$($cfg.apiUrl)/api/bridge/heartbeat" -Method Post -ContentType "application/json" -Body $body -TimeoutSec 15 ^| Out-Null
  echo   } catch {}
  echo   Start-Sleep -Seconds 20
  echo }
)

echo [3/4] Running printer detection, plugin check, and Supabase cloud sync...
powershell -NoProfile -ExecutionPolicy Bypass -File "%PS_CORE%"

echo [4/4] Registering auto-start on Windows boot ^& starting background agent...
powershell -NoProfile -ExecutionPolicy Bypass -Command "$ws = New-Object -ComObject WScript.Shell; $s = $ws.CreateShortcut('%STARTUP_LNK%'); $s.TargetPath = 'powershell.exe'; $s.Arguments = '-WindowStyle Hidden -NoProfile -ExecutionPolicy Bypass -File \"%PS_AGENT%\"'; $s.WorkingDirectory = '%INSTALL_DIR%'; $s.Save()" >nul 2>&1
start "" /min powershell -WindowStyle Hidden -NoProfile -ExecutionPolicy Bypass -File "%PS_AGENT%"

echo.
echo ====================================================================
echo   INSTALLATION COMPLETE FOR %SHOP_NAME%!
echo   Double-click this SAME script anytime if you want to UNINSTALL.
echo ====================================================================
pause
exit /b 0

:TEST_BRIDGE
echo.
powershell -NoProfile -ExecutionPolicy Bypass -File "%PS_CORE%"
pause
exit /b 0

:CONFIRM_UNINSTALL
echo.
set /p "UANS=Are you sure you want to UNINSTALL Blaze Print Bridge for %SHOP_NAME%? (Y/N): "
if /I not "!UANS!"=="Y" (
  echo Uninstall cancelled.
  pause
  exit /b 0
)

echo.
echo [1/3] Stopping running Print Bridge background process...
powershell -NoProfile -ExecutionPolicy Bypass -Command "Get-WmiObject Win32_Process -Filter \"Name='powershell.exe'\" | Where-Object { $_.CommandLine -like '*BlazePrintBridge*bridge-agent*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }" >nul 2>&1

echo [2/3] Marking store printer status OFFLINE on server...
powershell -NoProfile -ExecutionPolicy Bypass -Command "try { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 -bor 3072 } catch {}; $body = @{ shopSlug='%SHOP_SLUG%'; pairingCode='%PAIRING_CODE%'; status='uninstalled' } | ConvertTo-Json; Invoke-RestMethod -Uri '%API_URL%/api/bridge/heartbeat' -Method Post -ContentType 'application/json' -Body $body -TimeoutSec 12 | Out-Null" >nul 2>&1

echo [3/3] Removing installed bridge files and startup shortcut...
if exist "%STARTUP_LNK%" del /F /Q "%STARTUP_LNK%"
if exist "%INSTALL_DIR%" rmdir /S /Q "%INSTALL_DIR%"
if exist "%ProgramData%\\BlazePrintBridge" rmdir /S /Q "%ProgramData%\\BlazePrintBridge"

echo.
echo ====================================================================
echo   BLAZE PRINT BRIDGE UNINSTALLED CLEANLY!
echo ====================================================================
pause
exit /b 0
`;
}

export function generateUnixShellBridgeScript(p: BridgeScriptParams): string {
  const sName = escapeShellSingle(p.shopName);
  const sSlug = escapeShellSingle(p.shopSlug);
  const sCode = escapeShellSingle(p.pairingCode);
  const sUrl = escapeShellSingle(p.apiUrl.replace(/\/+$/, ""));

  return `#!/usr/bin/env bash
# Blaze Print Bridge - Unified Install / Uninstall Manager (macOS & Linux CUPS)
# Store: ${p.shopName} (/${p.shopSlug}) | Pairing Code: ${p.pairingCode}
set -euo pipefail

SHOP_NAME='${sName}'
SHOP_SLUG='${sSlug}'
PAIRING_CODE='${sCode}'
API_URL='${sUrl}'

INSTALL_DIR="$HOME/.blaze-print-bridge"
CONFIG_FILE="$INSTALL_DIR/config.json"
AGENT_FILE="$INSTALL_DIR/bridge-agent.sh"
PID_FILE="$INSTALL_DIR/agent.pid"
PLIST_FILE="$HOME/Library/LaunchAgents/com.blazeprint.bridge.plist"
AUTOSTART_FILE="$HOME/.config/autostart/blazeprint-bridge.desktop"

detect_printers_json() {
  local raw=""
  if command -v lpstat >/dev/null 2>&1; then
    raw="$(lpstat -p 2>/dev/null | awk '{print $2}' || true)"
  fi
  python3 -c '
import json, sys
lines = [x.strip() for x in sys.stdin.read().splitlines() if x.strip()]
print(json.dumps(lines))
' <<< "$raw"
}

send_heartbeat() {
  local status="$1"
  local printers_json="$2"
  local os_name
  os_name="$(uname -srm)"
  local payload
  payload=$(python3 -c '
import json, sys
print(json.dumps({
  "shopSlug": sys.argv[1],
  "pairingCode": sys.argv[2],
  "status": sys.argv[3],
  "printers": json.loads(sys.argv[4]),
  "os": sys.argv[5]
}))
' "$SHOP_SLUG" "$PAIRING_CODE" "$status" "$printers_json" "$os_name")
  curl -sS -X POST "$API_URL/api/bridge/heartbeat" \
    -H "Content-Type: application/json" \
    -d "$payload" || true
}

install_bridge() {
  echo "Installing Blaze Print Bridge for $SHOP_NAME..."
  mkdir -p "$INSTALL_DIR"
  local printers_json
  printers_json="$(detect_printers_json)"
  echo "Detected CUPS Printers: $printers_json"

  cat > "$CONFIG_FILE" <<EOF
{
  "apiUrl": "$API_URL",
  "shopSlug": "$SHOP_SLUG",
  "pairingCode": "$PAIRING_CODE"
}
EOF

  cat > "$AGENT_FILE" <<'AGENT_EOF'
#!/usr/bin/env bash
CONFIG_FILE="$HOME/.blaze-print-bridge/config.json"
while [ -f "$CONFIG_FILE" ]; do
  API_URL=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["apiUrl"])' "$CONFIG_FILE")
  SHOP_SLUG=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["shopSlug"])' "$CONFIG_FILE")
  PAIRING_CODE=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["pairingCode"])' "$CONFIG_FILE")
  PRINTERS="[]"
  if command -v lpstat >/dev/null 2>&1; then
    PRINTERS=$(lpstat -p 2>/dev/null | awk '{print $2}' | python3 -c 'import json,sys; print(json.dumps([x.strip() for x in sys.stdin.read().splitlines() if x.strip()]))')
  fi
  PAYLOAD=$(python3 -c 'import json,sys,platform; print(json.dumps({"shopSlug":sys.argv[1],"pairingCode":sys.argv[2],"status":"online","printers":json.loads(sys.argv[3]),"os":platform.platform()}))' "$SHOP_SLUG" "$PAIRING_CODE" "$PRINTERS")
  curl -sS -X POST "$API_URL/api/bridge/heartbeat" -H "Content-Type: application/json" -d "$PAYLOAD" >/dev/null 2>&1 || true
  sleep 20
done
AGENT_EOF
  chmod +x "$AGENT_FILE"

  # Register OS startup (macOS LaunchAgent or Linux autostart)
  if [ "$(uname -s)" = "Darwin" ]; then
    mkdir -p "$HOME/Library/LaunchAgents"
    cat > "$PLIST_FILE" <<PLIST_EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.blazeprint.bridge</string>
  <key>ProgramArguments</key><array><string>/usr/bin/env</string><string>bash</string><string>$AGENT_FILE</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
</dict></plist>
PLIST_EOF
    launchctl unload "$PLIST_FILE" >/dev/null 2>&1 || true
    launchctl load "$PLIST_FILE" >/dev/null 2>&1 || true
  else
    mkdir -p "$HOME/.config/autostart"
    cat > "$AUTOSTART_FILE" <<DESKTOP_EOF
[Desktop Entry]
Type=Application
Name=Blaze Print Bridge
Exec=bash -c "$AGENT_FILE"
Hidden=false
NoDisplay=true
X-GNOME-Autostart-enabled=true
DESKTOP_EOF
    nohup "$AGENT_FILE" >/dev/null 2>&1 &
    echo $! > "$PID_FILE"
  fi

  echo ""
  send_heartbeat "online" "$printers_json"
  echo ""
  echo "Installation complete! Re-run this same script anytime to Uninstall."
}

uninstall_bridge() {
  read -r -p "Are you sure you want to UNINSTALL Blaze Print Bridge? (y/N): " confirm
  if [[ ! "$confirm" =~ ^[Yy]$ ]]; then
    echo "Uninstall cancelled."
    exit 0
  fi
  if [ "$(uname -s)" = "Darwin" ] && [ -f "$PLIST_FILE" ]; then
    launchctl unload "$PLIST_FILE" >/dev/null 2>&1 || true
    rm -f "$PLIST_FILE"
  fi
  if [ -f "$PID_FILE" ]; then
    kill "$(cat "$PID_FILE")" >/dev/null 2>&1 || true
  fi
  pkill -f "blaze-print-bridge/bridge-agent.sh" >/dev/null 2>&1 || true
  rm -f "$AUTOSTART_FILE"
  send_heartbeat "uninstalled" "[]"
  rm -rf "$INSTALL_DIR"
  echo "Blaze Print Bridge uninstalled cleanly."
}

clear || true
echo "===================================================================="
echo "  BLAZE PRINT BRIDGE - INSTALL / UNINSTALL MANAGER (macOS & Linux)"
echo "  Store: $SHOP_NAME  |  Slug: /$SHOP_SLUG  |  Code: $PAIRING_CODE"
echo "===================================================================="
echo ""

if [ -f "$CONFIG_FILE" ]; then
  echo "[STATUS] Blaze Print Bridge is ALREADY INSTALLED on this computer."
  echo "  1) Reinstall / Update Print Bridge"
  echo "  2) Uninstall Print Bridge"
  echo "  3) Exit"
  read -r -p "Select option [1-3]: " opt
  case "$opt" in
    1) install_bridge ;;
    2) uninstall_bridge ;;
    *) exit 0 ;;
  esac
else
  read -r -p "Do you want to install Blaze Print Bridge for $SHOP_NAME? (y/N): " ans
  if [[ "$ans" =~ ^[Yy]$ ]]; then
    install_bridge
  else
    echo "Cancelled."
  fi
fi
`;
}
