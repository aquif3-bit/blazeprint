# Blaze Print — Multi-Tenant QR Printing Platform (Monty Store)

Blaze Print enables print shops to accept walk-in document, Aadhaar, and Passport Photo orders via QR code—zero customer login, automated UPI/coupon checkout, multi-printer routing via **Blaze Print Bridge** for Windows, and zero-storage auto-deletion.

## Repository Structure
- `src/app/api/` — Vercel Next.js server routes (`/api/shops/[slug]`, `/api/orders`, `/api/payments/webhook`, `/api/bridge/jobs`)
- `src/lib/` — Supabase clients, decimal-safe INR pricing engine (`pricing.ts`), and pre-flight margin validator (`preflight.ts`)
- `src/styles/tokens.css` — Centralized Blaze Print royal-blue & amber design tokens
- `supabase/migrations/` — Ordered PostgreSQL + RLS migrations (`202612100001`..`202612100003`)
- `bridge/` — Windows `.NET 8` Print Bridge service & `setup-blaze-bridge.ps1` PowerShell installer
- `preview/` — Standalone interactive UI preview & PowerShell local server (`serve.ps1`)
- `docs/` & `DEPLOYMENT.md` — Master Admin provisioning and GitHub + Vercel + Supabase deployment instructions

## Quick Start (Git Push)
```powershell
cd C:\Users\Effe\.gemini\antigravity\scratch\blaze-print
git init -b main
git add .
git commit -m "feat: initial Blaze Print production repository (Monty Store)"
git remote add origin https://github.com/<your-username>/blaze-print.git
git push -u origin main
```
