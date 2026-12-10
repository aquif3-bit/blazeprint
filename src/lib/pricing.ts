export type PaperSize = "A4" | "A3" | "A5" | "Letter" | "Legal" | "PVC" | "4x6";
export type PrintColor = "bw" | "color";
export type Sidedness = "single" | "double";
export type PassportCount = 3 | 6 | 9;

export interface DocumentPrintSpec {
  id: string;
  fileName: string;
  totalPages: number;
  selectedPagesText: string;
  color: PrintColor;
  paperSize: PaperSize;
  paperType?: string;
  sidedness: Sidedness;
  copies: number;
  isAadhaar?: boolean;
  isPassportPhoto?: boolean;
  passportCount?: PassportCount;
}

export interface ShopRateCard {
  /** Prices stored in integer paise for decimal-safe math (100 paise = ₹1) */
  ratesPaise: Record<string, number>; // e.g. A4:bw, A4:color, aadhaar:A4, aadhaar:PVC, passport:3, passport:6, passport:9
  duplexDiscountPaisePerSheet: number;
  taxRatePercent: number;
  minimumOrderPaise: number;
}

export interface CouponInput {
  code: string;
  type: "free" | "amount";
  valuePaise: number;
}

export function parseValidPageCount(rangeText: string, totalPages: number): { count: number; valid: boolean; error?: string } {
  const clean = rangeText.trim().toLowerCase();
  if (!clean || clean === "all") return { count: Math.max(1, totalPages), valid: true };

  const selected = new Set<number>();
  for (const part of clean.split(",")) {
    const seg = part.trim();
    if (!seg) continue;
    if (/^\d+-\d+$/.test(seg)) {
      const [a, b] = seg.split("-").map((n) => Number.parseInt(n, 10));
      if (a < 1 || b > totalPages || a > b) {
        return { count: 0, valid: false, error: `Page range "${seg}" is outside 1-${totalPages}.` };
      }
      for (let p = a; p <= b; p++) selected.add(p);
    } else if (/^\d+$/.test(seg)) {
      const p = Number.parseInt(seg, 10);
      if (p < 1 || p > totalPages) {
        return { count: 0, valid: false, error: `Page ${p} is outside 1-${totalPages}.` };
      }
      selected.add(p);
    } else {
      return { count: 0, valid: false, error: `Invalid page syntax "${seg}".` };
    }
  }
  return { count: Math.max(1, selected.size), valid: true };
}

export function calculateOrderPricing(
  docs: DocumentPrintSpec[],
  rateCard: ShopRateCard,
  coupon?: CouponInput | null
) {
  let subtotalPaise = 0;

  const items = docs.map((doc) => {
    const parsed = doc.isAadhaar || doc.isPassportPhoto
      ? { count: 1, valid: true }
      : parseValidPageCount(doc.selectedPagesText, doc.totalPages);
    const pages = parsed.valid ? parsed.count : doc.totalPages;
    const copies = Math.max(1, doc.copies);

    let lineTotalPaise = 0;
    if (doc.isPassportPhoto) {
      const count = doc.passportCount ?? 6;
      lineTotalPaise = (rateCard.ratesPaise[`passport:${count}`] ?? count * 1000) * copies;
    } else if (doc.isAadhaar) {
      const key = doc.paperSize === "PVC" ? "aadhaar:PVC" : "aadhaar:A4";
      lineTotalPaise = (rateCard.ratesPaise[key] ?? 2000) * copies;
    } else {
      const unitPaise = rateCard.ratesPaise[`${doc.paperSize}:${doc.color}`] ?? 100;
      const duplexSaving = doc.sidedness === "double" ? Math.floor(pages / 2) * rateCard.duplexDiscountPaisePerSheet : 0;
      lineTotalPaise = Math.max(0, pages * unitPaise - duplexSaving) * copies;
    }

    const resolvedPaperType = doc.paperType ?? (doc.isPassportPhoto ? "Premium Glossy" : undefined);
    subtotalPaise += lineTotalPaise;
    return { id: doc.id, fileName: doc.fileName, pages, copies, lineTotalPaise, resolvedPaperType, pageError: parsed.error };
  });

  const effectiveSubtotal = Math.max(subtotalPaise, docs.length ? rateCard.minimumOrderPaise : 0);
  let discountPaise = 0;
  if (coupon) {
    discountPaise = coupon.type === "free" ? effectiveSubtotal : Math.min(effectiveSubtotal, coupon.valuePaise);
  }
  const taxablePaise = Math.max(0, effectiveSubtotal - discountPaise);
  const taxPaise = Math.round((taxablePaise * rateCard.taxRatePercent) / 100);
  const totalPaise = taxablePaise + taxPaise;

  return {
    items,
    subtotalPaise: effectiveSubtotal,
    discountPaise,
    taxPaise,
    totalPaise,
    totalInr: (totalPaise / 100).toFixed(2).replace(/\.00$/, ""),
  };
}
