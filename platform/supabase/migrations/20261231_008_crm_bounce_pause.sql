-- ============================================================
-- 413 Platform: outreach CRM, bounce pause.
-- Sending stops when too many recent emails bounced (assets/mail.js, today).
-- This is how many bounces the owner had looked into when they pressed Resume.
-- ============================================================

alter table public.crm_settings add column bounces_seen integer not null default 0 check (bounces_seen >= 0);
