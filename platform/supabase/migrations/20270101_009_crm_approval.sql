-- ============================================================
-- 413 Platform: outreach CRM, approval of each email and automatic sending.
-- The owner approves the exact words of each email. Nothing goes out without
-- that, by hand or by itself. Changing the words or the address takes it away.
-- ============================================================

alter table public.crm_emails add column approved_at timestamptz;

create function public.crm_email_approval() returns trigger
language plpgsql set search_path = public as $$
begin
  if tg_op = 'INSERT' or (new.subject, new.body, new.contact_id) is distinct from (old.subject, old.body, old.contact_id) then
    new.approved_at := null;
  elsif new.approved_at is not null and new.approved_at is distinct from old.approved_at
    and coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') <> 'owner' then
    raise exception 'Only the owner can approve an email.' using errcode = 'insufficient_privilege';
  end if;
  return new;
end $$;
create trigger crm_email_approval before insert or update on public.crm_emails
  for each row execute function public.crm_email_approval();

create function public.crm_address_changed() returns trigger
language plpgsql set search_path = public as $$
begin
  update crm_emails set approved_at = null where contact_id = new.id and sent_on is null and approved_at is not null;
  return null;
end $$;
create trigger crm_address_changed after update on public.crm_contacts
  for each row when (new.email is distinct from old.email) execute function public.crm_address_changed();

-- Called by the page with the email as it stood on the screen. Runs as the caller, so row-level security applies.
create function public.crm_approve(p_id bigint, p_to text, p_subject text, p_body text) returns void
language plpgsql set search_path = public as $$
declare c crm_contacts;
begin
  select ct.* into c from crm_contacts ct join crm_emails e on e.contact_id = ct.id where e.id = p_id for update of ct;
  if c.status in ('hold','stopped') then
    raise exception '% cannot be emailed right now. %', c.name, coalesce(c.status_note, '');
  end if;
  update crm_emails set approved_at = now()
   where id = p_id and sent_on is null and subject = p_subject and body = p_body and c.email = p_to;
  if not found then
    raise exception 'This email changed after the page loaded. Read it again, then approve it.';
  end if;
  update crm_contacts set status = 'ok', status_note = null where id = c.id and status = 'review';
end $$;

-- Automatic sending (api/auto-send.js). auto_on_at empty means off. auto_note says what the last run needs from the owner.
alter table public.crm_settings
  add column auto_on_at  timestamptz,
  add column auto_ran_at timestamptz,
  add column auto_note   text;

-- The owner's Microsoft sign-in, kept so approved emails can go out without them. Server only: no policy, no grant to
-- anyone signed in. Useless on its own, because Microsoft also wants proof that the request comes from our Vercel project.
create table public.crm_mail_login (
  id            smallint primary key default 1 check (id = 1),
  refresh_token text not null,
  saved_at      timestamptz not null default now()
);
alter table public.crm_mail_login enable row level security;
revoke all on public.crm_mail_login from anon, authenticated;
grant all on public.crm_mail_login to service_role;

revoke execute on function public.crm_email_approval(), public.crm_address_changed(), public.crm_approve(bigint, text, text, text) from public, anon, authenticated;
grant  execute on function public.crm_approve(bigint, text, text, text) to authenticated;
