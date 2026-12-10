# Blaze Print — GitHub + Vercel + Supabase Deployment Guide

## 1. GitHub Repository Setup
1. Initialize Git inside `blaze-print/` and verify `.gitignore` excludes `.env*`, `node_modules/`, and `bin/`/`obj/`.
2. Commit and push to your GitHub repository.

## 2. Supabase Project Setup
1. Create a new Supabase project.
2. Run all SQL migrations in order (`supabase/migrations/202612100001_initial_schema.sql`, `202612100002_shop_subscriptions.sql`, `202612100003_onboarding_and_printer_status.sql`) via `supabase db push` or the Supabase SQL Editor.
3. Create a **private** Storage bucket named `print-documents` (keep public access OFF; serve downloads only via short-lived signed URLs).
4. Provision the first `master_admin` user in Supabase Auth with `app_metadata.role = "master_admin"` and a matching `public.profiles` row.

## 3. Vercel Deployment
1. Import the GitHub repository in Vercel (Framework: Next.js).
2. Add the environment variables from `.env.example` in **Vercel Project Settings -> Environment Variables**.
3. Deploy — Vercel automatically builds the app and schedules `/api/cron/cleanup-expired` per `vercel.json`.
