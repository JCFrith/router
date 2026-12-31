-- ============================================================
-- 413 Platform: outreach CRM, spotting replies.
-- A scheduled check reads the 413 inbox, logs answers and bounces on
-- crm_emails, and records here when it last got through the whole inbox.
-- ============================================================

alter table public.crm_settings add column replies_checked_at timestamptz;
