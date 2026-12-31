-- ============================================================
-- 413 Platform: outreach CRM, unsubscribe link.
-- Every email carries a link with the contact's own random code. The public
-- page (api/unsubscribe.js) turns the code into a permanent stop.
-- ============================================================

alter table public.crm_contacts
  add column unsub_token     uuid not null default gen_random_uuid() unique,
  add column unsubscribed_at timestamptz;

-- The CRM shows everyone who unsubscribed after this moment, until someone clicks Got it.
alter table public.crm_settings add column unsubs_seen_at timestamptz not null default now();

-- As in 004, plus: whoever unsubscribed stays stopped, even under a new address.
create or replace function public.crm_contact_guard() returns trigger
language plpgsql set search_path = public as $$
declare why text;
begin
  new.email := nullif(btrim(new.email), '');
  select coalesce(d.reason, 'On the do-not-email list') into why
    from crm_do_not_email d
   where lower(d.email) = lower(new.email)
      or (d.email is null and d.person is null and lower(d.company) =
          (select lower(b.name) from crm_businesses b where b.id = new.business_id))
   limit 1;
  if why is null and new.unsubscribed_at is not null then
    why := 'unsubscribed';
  end if;
  if why is not null then
    new.status := 'stopped';
    new.status_note := 'Do not email: ' || why;
  end if;
  return new;
end $$;

-- True when the code belongs to a contact. Safe to call twice.
create function public.crm_unsubscribe(p_token uuid) returns boolean
language plpgsql set search_path = public as $$
declare c crm_contacts;
begin
  select * into c from crm_contacts where unsub_token = p_token for update;
  if not found then return false; end if;
  if c.unsubscribed_at is not null then return true; end if;

  if c.email is not null then
    insert into crm_do_not_email (company, person, email, reason)
    values ((select name from crm_businesses where id = c.business_id), c.name, c.email, 'unsubscribed')
    on conflict do nothing;
  end if;
  update crm_contacts set unsubscribed_at = now(), status = 'stopped' where id = c.id;
  -- Same rule as any other no: coworkers wait for a decision.
  update crm_contacts set status = 'hold', status_note = c.name || ' unsubscribed. Decide before emailing anyone else here.'
   where business_id = c.business_id and status in ('review','ok');
  -- Logged as the answer to the last email that went out. An answer already logged there is kept.
  update crm_emails set reply_kind = 'opt_out', reply_note = 'Used the unsubscribe link',
         reply_on = greatest(sent_on, (now() at time zone 'America/Chicago')::date)
   where contact_id = c.id and reply_kind is null
     and step = (select max(step) from crm_emails where contact_id = c.id and sent_on is not null);
  return true;
end $$;

-- Only the server page may call it, never a browser.
revoke execute on function public.crm_unsubscribe(uuid) from public, anon, authenticated;
grant  execute on function public.crm_unsubscribe(uuid) to service_role;
