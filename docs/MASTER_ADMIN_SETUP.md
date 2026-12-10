# Master Admin & Shop Admin Account Setup (Production)

## 1. Security Rules
- Never store plaintext passwords in PostgreSQL, `.env` client variables, or GitHub.
- Store authorization roles in Supabase Auth `app_metadata.role` (`"master_admin"` or `"shop_admin"`), never in editable `user_metadata`.
- Keep `SUPABASE_SERVICE_ROLE_KEY` strictly on Vercel server routes.

## 2. Provisioning the First Master Admin
1. Create the Master Admin user in **Supabase Dashboard -> Authentication -> Users** (or invite via Admin API).
2. Set the user's `app_metadata` to `{"role": "master_admin"}`.
3. Insert a matching row in `public.profiles` with `role = 'master_admin'`.
4. Enable MFA for the Master Admin account in Supabase Auth.

## 3. Resetting Master Admin & Shop Admin Credentials
- **Master Admin self-update**: Uses `supabase.auth.updateUser({ email, password })` from an authenticated Master Admin session.
- **Master Admin resetting a Shop Admin password**: Calls a protected Vercel Route Handler (`/api/control-center/shops/[id]/credentials`) that verifies `app_metadata.role === 'master_admin'` server-side and invokes `supabaseAdmin.auth.admin.updateUserById(targetAuthUserId, { email, password })`.
- **Shop Admin self-update**: Uses `supabase.auth.updateUser({ password })` from their own authenticated session.
