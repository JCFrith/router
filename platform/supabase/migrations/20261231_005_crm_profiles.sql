-- ============================================================
-- 413 Platform: outreach CRM, company profiles and the mailing address.
-- Adds to 004. This repo is public: profile facts and the address are
-- entered in the app or loaded straight into the database, never here.
-- ============================================================

-- What is known about a company besides its size: states, insurer, broker and where each fact came from.
-- Keys: counted, states ("TX 12, GA 9, FL 4"), states_note, insurer, insurer_note, broker, broker_note, sources.
alter table public.crm_businesses
  add column profile jsonb not null default '{}' check (jsonb_typeof(profile) = 'object');

-- One row. The page adds the address to every email as it opens or copies it, so it is stored once.
create table public.crm_settings (
  id              smallint primary key default 1 check (id = 1),
  mailing_address text check (btrim(mailing_address) <> '')
);
insert into public.crm_settings default values;

revoke all on public.crm_settings from anon, authenticated;
grant select, update on public.crm_settings to authenticated;
grant all on public.crm_settings to service_role;
alter table public.crm_settings enable row level security;
create policy "crm admin read"   on public.crm_settings for select to authenticated using ((select public.is_admin()));
create policy "crm admin change" on public.crm_settings for update to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));
