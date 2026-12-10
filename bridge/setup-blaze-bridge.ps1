# Blaze Print Bridge — Automated Windows PC Setup Script
# Run in an elevated PowerShell prompt on the shop's Windows 10/11 PC.
param(
  [string]$ApiUrl = "https://your-domain.vercel.app",
  [string]$PairingCode = "",
  [string]$BwPrinter = "",
  [string]$ColorPrinter = "",
  [string]$PassportPrinter = ""
)

Write-Host "=== Blaze Print Bridge — Automated Printer Setup ===" -ForegroundColor Cyan

# 1. Install .NET 8 Desktop Runtime if missing
if (-not (Get-Command dotnet -ErrorAction SilentlyContinue)) {
  Write-Host "Installing Microsoft .NET 8 Desktop Runtime via winget..."
  winget install Microsoft.DotNet.DesktopRuntime.8 --accept-source-agreements --accept-package-agreements
}

# 2. Install SumatraPDF for fast silent PDF spooling
Write-Host "Installing SumatraPDF for silent spooler printing..."
winget install SumatraPDF.SumatraPDF --accept-source-agreements --accept-package-agreements

# 3. Optional: Install LibreOffice for DOCX/XLSX/PPTX conversion
Write-Host "Installing LibreOffice (for Office document conversion)..."
winget install TheDocumentFoundation.LibreOffice --accept-source-agreements --accept-package-agreements

# 4. Enumerate installed Windows printers
Write-Host "`nDetected Windows Printers:" -ForegroundColor Green
Get-Printer | Select-Object Name, DriverName, PortName, PrinterStatus | Format-Table -AutoSize

# 5. Save shop pairing configuration
$configDir = Join-Path $env:ProgramData "BlazePrintBridge"
New-Item -ItemType Directory -Path $configDir -Force | Out-Null
if ([string]::IsNullOrWhiteSpace($PairingCode)) {
  $PairingCode = Read-Host "Enter the 6-character pairing code from Shop Dashboard -> Blaze Print Bridge"
}
@{
  apiUrl = $ApiUrl
  pairingCode = $PairingCode
  printerRoutes = @{
    bw = $BwPrinter
    color = $ColorPrinter
    passport = $PassportPrinter
  }
  configuredAt = (Get-Date).ToString("o")
} | ConvertTo-Json -Depth 3 | Set-Content -Path (Join-Path $configDir "config.json") -Encoding UTF8

Write-Host "`nSetup complete! Config saved to $configDir\config.json" -ForegroundColor Green
