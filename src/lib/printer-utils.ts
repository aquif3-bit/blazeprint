const VIRTUAL_PRINTER_RE = /(onenote|microsoft xps|xps document|microsoft print to pdf|\bfax\b|adobe pdf|cutepdf|foxit|dopdf|pdfcreator|send to onenote)/i;

export function isVirtualPrinterName(name: string | null | undefined): boolean {
  const clean = String(name || "").trim();
  if (!clean) return true;
  return VIRTUAL_PRINTER_RE.test(clean);
}

/**
 * Picks a real physical printer over Windows virtual software printers
 * (OneNote, XPS Document Writer, Fax, Print to PDF), preferring local hardware drivers over UNC duplicates.
 */
export function pickPreferredHardwarePrinter(
  printers: string[],
  preferred?: string | null
): string {
  const clean = Array.from(new Set((printers || []).map((p) => String(p || "").trim()).filter(Boolean)));
  const pref = String(preferred || "").trim();
  if (pref && !isVirtualPrinterName(pref) && (clean.length === 0 || clean.includes(pref))) {
    return pref;
  }
  const physical = clean.filter((p) => !isVirtualPrinterName(p));
  if (physical.length > 0) {
    const localHardware = physical.find((p) => !p.startsWith("\\\\"));
    return localHardware || physical[0];
  }
  return clean[0] || pref || "";
}
