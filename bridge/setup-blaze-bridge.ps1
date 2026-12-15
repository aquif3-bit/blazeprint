# Blaze Print Bridge — Universal Windows 7 / 8 / 10 / 11 Install & Uninstall Script
param(
  [string]$ApiUrl = "https://blazeprint.vercel.app",
  [string]$ShopSlug = "monty-store",
  [string]$PairingCode = "",
  [string]$BwPrinter = "",
  [string]$ColorPrinter = "",
  [string]$PassportPrinter = "",
  [switch]$Uninstall
)

$ErrorActionPreference = 'SilentlyContinue'
try { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 -bor 3072 } catch {
  try { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 } catch {}
}

$installDir = Join-Path $env:LOCALAPPDATA "BlazePrintBridge"
$legacyDir = Join-Path $env:ProgramData "BlazePrintBridge"
$cfgFile = Join-Path $installDir "config.json"

if (-not $Uninstall -and (Test-Path $cfgFile)) {
  $ans = Read-Host "Blaze Print Bridge is already installed. Enter [U] to Uninstall or [I] to Reinstall"
  if ($ans -match '^[Uu]') { $Uninstall = $true }
}

if ($Uninstall) {
  Write-Host "Uninstalling Blaze Print Bridge..." -ForegroundColor Yellow
  Get-WmiObject Win32_Process -Filter "Name='powershell.exe'" | Where-Object { $_.CommandLine -like '*BlazePrintBridge*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
  if ($PairingCode) {
    try {
      $body = @{ shopSlug = $ShopSlug; pairingCode = $PairingCode; status = "uninstalled" } | ConvertTo-Json
      Invoke-RestMethod -Uri "$ApiUrl/api/bridge/heartbeat" -Method Post -ContentType "application/json" -Body $body -TimeoutSec 12 | Out-Null
    } catch {}
  }
  Remove-Item -Path $installDir -Recurse -Force
  Remove-Item -Path $legacyDir -Recurse -Force
  Remove-Item -Path "$env:APPDATA\Microsoft\Windows\Start Menu\Programs\Startup\BlazePrintBridge.lnk" -Force
  Write-Host "Blaze Print Bridge uninstalled cleanly." -ForegroundColor Green
  exit 0
}

Write-Host "=== Blaze Print Bridge — Multi-Windows Setup (Win 7/8/10/11) ===" -ForegroundColor Cyan

if (Get-Command winget -ErrorAction SilentlyContinue) {
  if (-not (Get-Command dotnet -ErrorAction SilentlyContinue)) {
    winget install Microsoft.DotNet.DesktopRuntime.8 --accept-source-agreements --accept-package-agreements --silent
  }
  winget install SumatraPDF.SumatraPDF --accept-source-agreements --accept-package-agreements --silent
} else {
  Write-Host "Legacy Windows mode (no winget): Using native .NET/WMI print spooler compatibility." -ForegroundColor Gray
}

$printers = @()
if (Get-Command Get-Printer -ErrorAction SilentlyContinue) {
  $printers = @(Get-Printer | Select-Object -ExpandProperty Name)
} else {
  $printers = @(Get-WmiObject -Class Win32_Printer | Select-Object -ExpandProperty Name)
}
Write-Host "`nDetected Printers ($($printers.Count)):" -ForegroundColor Green
$printers | ForEach-Object { Write-Host "  - $_" }

New-Item -ItemType Directory -Path $installDir -Force | Out-Null
if ([string]::IsNullOrWhiteSpace($PairingCode)) {
  $PairingCode = Read-Host "Enter Pairing Code from Shop Dashboard -> Printers & Bridge (e.g. BLZ-8492)"
}

@{
  apiUrl = $ApiUrl
  shopSlug = $ShopSlug
  pairingCode = $PairingCode
  printerRoutes = @{
    bw = if ($BwPrinter) { $BwPrinter } elseif ($printers.Count -gt 0) { $printers[0] } else { "" }
    color = if ($ColorPrinter) { $ColorPrinter } elseif ($printers.Count -gt 0) { $printers[0] } else { "" }
    passport = if ($PassportPrinter) { $PassportPrinter } elseif ($printers.Count -gt 0) { $printers[0] } else { "" }
  }
  os = [System.Environment]::OSVersion.VersionString
  configuredAt = (Get-Date).ToString("o")
} | ConvertTo-Json -Depth 3 | Set-Content -Path $cfgFile -Encoding UTF8

try {
  $payload = @{ shopSlug = $ShopSlug; pairingCode = $PairingCode; status = "online"; printers = $printers; os = [System.Environment]::OSVersion.VersionString } | ConvertTo-Json
  Invoke-RestMethod -Uri "$ApiUrl/api/bridge/heartbeat" -Method Post -ContentType "application/json" -Body $payload -TimeoutSec 15 | Out-Null
  Write-Host "Store status synced ONLINE!" -ForegroundColor Green
} catch {
  Write-Host "Config saved locally; server sync warning: $($_.Exception.Message)" -ForegroundColor Yellow
}
