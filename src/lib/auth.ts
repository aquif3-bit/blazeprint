import crypto from "node:crypto";

export interface SessionPayload {
  role: "master" | "shop";
  shopSlug?: string;
  email: string;
  exp: number;
}

export interface ShopCoupon {
  code: string;
  type: "free" | "amount" | "percent";
  value: number;
}

export interface StoreRecord {
  id: string;
  slug: string;
  name: string;
  address: string;
  city?: string;
  lat?: number | null;
  lng?: number | null;
  phone: string;
  loginPhone?: string;
  timings?: string;
  description?: string;
  photoUrl?: string | null;
  previewDrops?: number;
  welcome: string;
  status: string;
  printerOnline: boolean;
  printMode: string;
  passportPrintMode: string;
  passportPaperType: string;
  passportCustomPaper: string;
  detectedPrinters: string[];
  printerRoutes: { bw: string; color: string; passport: string };
  bridgeOs?: string;
  bridgeLastSeen?: string | null;
  pairingCode?: string;
  inventory: { a4Sheets: number; glossySheets: number; blackTonerPct: number; colorInkPct: number };
  upiId: string;
  customQrUrl: string | null;
  customLogoUrl: string | null;
  daysLeft: number;
  planRate: number;
  revenueInr: number;
  adminEmail: string;
  adminPass: string;
  access: { storefront: boolean; otherServices: boolean; canEditPricing: boolean };
  rates: Record<string, number>;
  coupons: ShopCoupon[];
}

export interface PlatformState {
  shops: StoreRecord[];
  platform: {
    masterEmail: string;
    masterPass: string;
    upiId: string;
    payeeName: string;
    baseMonthlyPrice: number;
    subscriptionRevenueInr: number;
    supabaseUrl?: string;
    supabaseAnonKey?: string;
    aboutCompany: string;
    aboutTitle: string;
    aboutHow: string;
    aboutWhy: string;
    contactPhone: string;
    contactEmail: string;
    autoApproveShops: boolean;
    shopFaqs: Array<{ q: string; a: string }>;
  };
  pendingShops: Array<Record<string, unknown>>;
  orders: Array<Record<string, unknown>>;
  transactions: Array<Record<string, unknown>>;
  auditLogs?: Array<Record<string, unknown>>;
}

export const SESSION_COOKIE_NAME = "bp_session";

export const RESERVED_SLUGS = new Set([
  "admin",
  "api",
  "s",
  "shop",
  "control-center",
  "signup",
  "login",
  "bridge",
  "cron",
  "track",
  "_next",
  "favicon.ico",
  "manifest.webmanifest",
  "sw.js",
  "icon.svg",
]);

function getSigningSecret(): string {
  return (
    process.env.AUTH_SECRET ||
    process.env.BRIDGE_PAIRING_SECRET ||
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.CRON_SECRET ||
    "blazeprint-local-signing-secret-v1"
  );
}

export function normalizePhoneDigits(raw: string | undefined | null): string {
  const digits = String(raw || "").replace(/\D/g, "");
  if (digits.length >= 10) return digits.slice(-10);
  return digits;
}

export function looksLikePhone(raw: string | undefined | null): boolean {
  const trimmed = String(raw || "").trim();
  if (!trimmed || trimmed.includes("@")) return false;
  const digits = trimmed.replace(/\D/g, "");
  return digits.length >= 7 && digits.length <= 15 && /^[+\d\s()-]+$/.test(trimmed);
}

export function timingSafeEqualStr(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function signSessionToken(payload: Omit<SessionPayload, "exp">, ttlSeconds = 60 * 60 * 24 * 30): string {
  const fullPayload: SessionPayload = {
    ...payload,
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  };
  const encoded = Buffer.from(JSON.stringify(fullPayload), "utf8").toString("base64url");
  const sig = crypto.createHmac("sha256", getSigningSecret()).update(encoded).digest("base64url");
  return `${encoded}.${sig}`;
}

export function verifySessionToken(token: string | undefined | null): SessionPayload | null {
  if (!token || typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  const expectedSig = crypto.createHmac("sha256", getSigningSecret()).update(encoded).digest("base64url");
  if (!timingSafeEqualStr(sig, expectedSig)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as SessionPayload;
    if (!parsed || (parsed.role !== "master" && parsed.role !== "shop") || !parsed.exp) return null;
    if (parsed.exp < Math.floor(Date.now() / 1000)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function parseCookies(cookieHeader: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

export function getSessionFromRequest(req: Request): SessionPayload | null {
  const cookies = parseCookies(req.headers.get("cookie"));
  return verifySessionToken(cookies[SESSION_COOKIE_NAME]);
}

export function buildSessionCookieHeader(token: string, maxAgeSeconds = 60 * 60 * 24 * 30): string {
  const isProd = process.env.NODE_ENV === "production" || process.env.VERCEL === "1";
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (isProd) parts.push("Secure");
  return parts.join("; ");
}

export function buildClearSessionCookieHeader(): string {
  const isProd = process.env.NODE_ENV === "production" || process.env.VERCEL === "1";
  const parts = [`${SESSION_COOKIE_NAME}=`, "Path=/", "HttpOnly", "SameSite=Lax", "Max-Age=0"];
  if (isProd) parts.push("Secure");
  return parts.join("; ");
}

export function generatePairingCode(seedSlug?: string): string {
  if (seedSlug === "monty-store") return "BLZ-8492";
  const num = crypto.randomInt(1000, 9999);
  return `BLZ-${num}`;
}

export function getSeedPlatformState(): PlatformState {
  return {
    shops: [
      {
        id: "1111",
        slug: "monty-store",
        name: "Monty Store",
        address: "Main Road, Ranchi, Jharkhand",
        city: "Ranchi",
        lat: 23.3441,
        lng: 85.3096,
        phone: "+91 98000 12345",
        loginPhone: "9800012345",
        timings: "9:00 AM - 9:00 PM",
        description: "Fast B&W, Colour laser prints, Aadhaar PVC cards & instant Passport Photo sheets.",
        photoUrl: null,
        previewDrops: 0,
        welcome: "Your Smart Document Printing Service. Upload your files, choose your preferences and get your prints in minutes.",
        status: "active",
        printerOnline: false,
        printMode: "automatic",
        passportPrintMode: "manual",
        passportPaperType: "Premium Glossy",
        passportCustomPaper: "Kodak Royal Glossy 260gsm",
        detectedPrinters: [],
        printerRoutes: { bw: "", color: "", passport: "" },
        bridgeOs: "",
        bridgeLastSeen: null,
        pairingCode: "BLZ-8492",
        inventory: { a4Sheets: 420, glossySheets: 18, blackTonerPct: 68, colorInkPct: 22 },
        upiId: "montystore@okicici",
        customQrUrl: null,
        customLogoUrl: null,
        daysLeft: 30,
        planRate: 499,
        revenueInr: 0,
        adminEmail: "owner@montystore.in",
        adminPass: "MontyShop#2026",
        access: { storefront: true, otherServices: true, canEditPricing: true },
        rates: {
          a4Bw: 1,
          a4Color: 5,
          a3Bw: 3,
          a3Color: 12,
          a5Bw: 0.75,
          a5Color: 3,
          aadhaarA4: 20,
          aadhaarPvc: 50,
          passport3: 30,
          passport6: 50,
          passport9: 70,
        },
        coupons: [
          { code: "TESTPRINT", type: "free", value: 0 },
          { code: "PRINT20", type: "amount", value: 20 },
        ],
      },
    ],
    platform: {
      masterEmail: "master@blazeprint.in",
      masterPass: "master@blazeprint.in",
      upiId: "blazeprint.platform@okicici",
      payeeName: "Blaze Print SaaS",
      baseMonthlyPrice: 499,
      subscriptionRevenueInr: 499,
      aboutCompany: "Blaze Printing Solutions",
      aboutTitle: "Blaze Printing Solutions — Built for Speed, Simplicity & Complete Privacy",
      aboutHow:
        "Scan the QR code at the counter, upload your document straight from your phone, check the live preview, select colour or black-and-white settings, and complete UPI payment or apply a coupon. Your prints are sent instantly to the printer and ready to collect without waiting in line.",
      aboutWhy:
        "Both customers and print shops need a faster, safer workflow. Unlike traditional printing—where sending Aadhaar cards, bank statements, or personal documents over WhatsApp or Email leaves copies stored on someone else's phone or computer—our zero-storage pipeline prints directly and deletes every upload right after printing.",
      contactPhone: "+91 97422 82067",
      contactEmail: "support@blazeprint.in",
      autoApproveShops: false,
      shopFaqs: [
        {
          q: "How do I connect multiple printers on my computer?",
          a: "Download the Print Bridge Install/Uninstall Script from your Shop Dashboard, double-click it, choose Install Print Bridge, and map B&W, Colour, and Passport Photo printers in Multi-Printer Role Routing.",
        },
        {
          q: "What happens if my printer goes offline or runs out of paper?",
          a: "Customer payments are automatically blocked on your store page whenever your Print Bridge is offline or paused, preventing failed orders.",
        },
        {
          q: "How do I prevent Passport Photo orders from printing on plain A4 paper?",
          a: "Keep Passport Photo Control set to Manual Action (Hold & Stop). New passport jobs will pause so you can load Premium Glossy paper before clicking Print Now.",
        },
        {
          q: "How do I display my store QR code for walk-in customers?",
          a: "Click Print A4 QR Poster under Shop QR Poster and place it at your billing counter, wall, or glass entrance.",
        },
      ],
    },
    pendingShops: [],
    orders: [],
    transactions: [],
    auditLogs: [
      { time: "Initial", actor: "System", detail: "Monty Store provisioned on Blaze Print platform." },
    ],
  };
}

function cleanTextMojibake(val: string | undefined | null): string {
  return String(val || "")
    .replace(/â[\u0080€]\u0094|â€”/g, "—")
    .replace(/â[\u0080€]\u0093|â€“/g, "–")
    .replace(/â[\u0080€]\u00a2|â€¢/g, "•")
    .replace(/â‚¹/g, "₹")
    .replace(/Â·/g, "·")
    .replace(/â†’/g, "→");
}

export function normalizePlatformState(raw: unknown): PlatformState {
  const seed = getSeedPlatformState();
  const src = (raw && typeof raw === "object" ? raw : {}) as Partial<PlatformState>;
  const shops = Array.isArray(src.shops) && src.shops.length > 0 ? src.shops : seed.shops;

  const normalizedShops: StoreRecord[] = shops.map((s) => ({
    ...seed.shops[0],
    ...s,
    name: cleanTextMojibake(s.name) || seed.shops[0].name,
    address: cleanTextMojibake(s.address),
    welcome: cleanTextMojibake(s.welcome),
    phone: s.phone !== undefined ? cleanTextMojibake(s.phone) : "",
    loginPhone: s.loginPhone || (looksLikePhone(s.phone) && s.phone !== "+91 90000 00000" ? normalizePhoneDigits(s.phone) : ""),
    timings: cleanTextMojibake(s.timings || ""),
    description: cleanTextMojibake(s.description || ""),
    photoUrl: s.photoUrl ?? null,
    previewDrops: Number.isFinite(Number(s.previewDrops)) ? Number(s.previewDrops) : 0,
    lat: typeof s.lat === "number" && Number.isFinite(s.lat) ? s.lat : null,
    lng: typeof s.lng === "number" && Number.isFinite(s.lng) ? s.lng : null,
    daysLeft: Number.isFinite(Number(s.daysLeft)) ? Number(s.daysLeft) : 30,
    planRate: Number.isFinite(Number(s.planRate)) ? Number(s.planRate) : 499,
    revenueInr: Number.isFinite(Number(s.revenueInr)) ? Number(s.revenueInr) : 0,
    pairingCode: s.pairingCode || generatePairingCode(s.slug),
    detectedPrinters: Array.isArray(s.detectedPrinters) ? s.detectedPrinters : [],
    printerRoutes: {
      bw: s.printerRoutes?.bw ?? "",
      color: s.printerRoutes?.color ?? "",
      passport: s.printerRoutes?.passport ?? "",
    },
    inventory: {
      a4Sheets: s.inventory?.a4Sheets ?? 500,
      glossySheets: s.inventory?.glossySheets ?? 50,
      blackTonerPct: s.inventory?.blackTonerPct ?? 100,
      colorInkPct: s.inventory?.colorInkPct ?? 100,
    },
    access: {
      storefront: s.access?.storefront ?? true,
      otherServices: s.access?.otherServices ?? true,
      canEditPricing: s.access?.canEditPricing ?? true,
    },
    rates: { ...seed.shops[0].rates, ...(s.rates || {}) },
    coupons: Array.isArray(s.coupons) ? s.coupons : [],
  }));

  const rawPlat = src.platform || ({} as Partial<PlatformState["platform"]>);
  return {
    shops: normalizedShops,
    platform: {
      ...seed.platform,
      ...rawPlat,
      subscriptionRevenueInr: Number.isFinite(Number(rawPlat.subscriptionRevenueInr))
        ? Number(rawPlat.subscriptionRevenueInr)
        : seed.platform.subscriptionRevenueInr,
      baseMonthlyPrice: Number.isFinite(Number(rawPlat.baseMonthlyPrice))
        ? Number(rawPlat.baseMonthlyPrice)
        : seed.platform.baseMonthlyPrice,
      aboutCompany: cleanTextMojibake(rawPlat.aboutCompany) || seed.platform.aboutCompany,
      aboutTitle: cleanTextMojibake(rawPlat.aboutTitle) || seed.platform.aboutTitle,
      aboutHow: cleanTextMojibake(rawPlat.aboutHow) || seed.platform.aboutHow,
      aboutWhy: cleanTextMojibake(rawPlat.aboutWhy) || seed.platform.aboutWhy,
      shopFaqs: Array.isArray(rawPlat.shopFaqs) ? rawPlat.shopFaqs : seed.platform.shopFaqs,
    },
    pendingShops: Array.isArray(src.pendingShops) ? src.pendingShops : [],
    orders: Array.isArray(src.orders) ? src.orders : [],
    transactions: Array.isArray(src.transactions) ? src.transactions : [],
    auditLogs: Array.isArray(src.auditLogs) ? src.auditLogs : seed.auditLogs,
  };
}

export function sanitizeShopPublic(shop: StoreRecord) {
  const realPhone = shop.phone && shop.phone !== "+91 90000 00000" ? shop.phone : "";
  return {
    id: shop.id,
    slug: shop.slug,
    name: shop.name,
    address: shop.address,
    city: shop.city || "",
    lat: typeof shop.lat === "number" ? shop.lat : null,
    lng: typeof shop.lng === "number" ? shop.lng : null,
    phone: realPhone,
    timings: shop.timings || "",
    description: shop.description || "",
    photoUrl: shop.photoUrl ?? null,
    welcome: shop.welcome,
    status: shop.status,
    printerOnline: Boolean(shop.printerOnline),
    printMode: shop.printMode,
    passportPrintMode: shop.passportPrintMode,
    passportPaperType: shop.passportPaperType,
    passportCustomPaper: shop.passportCustomPaper,
    detectedPrinters: shop.detectedPrinters || [],
    printerRoutes: shop.printerRoutes || { bw: "", color: "", passport: "" },
    upiId: shop.upiId,
    customQrUrl: shop.customQrUrl ?? null,
    customLogoUrl: shop.customLogoUrl ?? null,
    daysLeft: shop.daysLeft,
    planRate: shop.planRate,
    access: shop.access,
    rates: shop.rates,
  };
}

export function sanitizeStateForSession(state: PlatformState, session: SessionPayload | null) {
  const isMaster = session?.role === "master";
  const isShop = session?.role === "shop";

  const sanitizedShops = state.shops.map((s) => {
    if (isMaster) {
      return {
        ...s,
        adminPass: "",
        hasPassword: Boolean(s.adminPass),
      };
    }
    if (isShop && session?.shopSlug === s.slug) {
      return {
        ...s,
        adminPass: "",
        hasPassword: Boolean(s.adminPass),
      };
    }
    return sanitizeShopPublic(s);
  });

  const publicPlatform = {
    baseMonthlyPrice: state.platform.baseMonthlyPrice,
    aboutCompany: state.platform.aboutCompany,
    aboutTitle: state.platform.aboutTitle,
    aboutHow: state.platform.aboutHow,
    aboutWhy: state.platform.aboutWhy,
    contactPhone: state.platform.contactPhone,
    contactEmail: state.platform.contactEmail,
    autoApproveShops: state.platform.autoApproveShops,
  };

  let sanitizedPlatform: Record<string, unknown> = publicPlatform;
  if (isMaster) {
    sanitizedPlatform = {
      ...state.platform,
      masterPass: "",
      hasPassword: Boolean(state.platform.masterPass),
      supabaseAnonKey: state.platform.supabaseAnonKey ? "***configured***" : "",
    };
  } else if (isShop) {
    sanitizedPlatform = {
      ...publicPlatform,
      upiId: state.platform.upiId,
      payeeName: state.platform.payeeName,
      shopFaqs: state.platform.shopFaqs,
    };
  }

  return {
    shops: sanitizedShops,
    platform: sanitizedPlatform,
    pendingShops: isMaster
      ? state.pendingShops.map((p) => {
          const copy = { ...p };
          delete copy.pass;
          return copy;
        })
      : [],
    orders: isMaster
      ? state.orders
      : isShop
      ? state.orders.filter((o) => o.shopSlug === session?.shopSlug)
      : [],
    transactions: isMaster
      ? state.transactions
      : isShop
      ? state.transactions.filter((t) => t.shopSlug === session?.shopSlug)
      : [],
    auditLogs: isMaster ? state.auditLogs || [] : [],
  };
}

export function toSafeSlug(raw: string): string {
  return String(raw || "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}
