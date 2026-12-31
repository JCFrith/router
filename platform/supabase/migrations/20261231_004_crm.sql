-- ============================================================
-- 413 Platform: outreach CRM.
-- Business -> contacts (a person or a department) -> emails (one row per email).
-- Owner and Admin only, enforced here by row-level security.
-- This repo is public: company names, contacts and email text are loaded
-- straight into the database and never committed.
-- ============================================================

create table public.crm_businesses (
  id           bigint generated always as identity primary key,
  name         text not null check (btrim(name) <> ''),
  segment      text,
  locations    integer check (locations >= 0),
  stage        text not null default 'new' check (stage in ('new','emailed','soft','firm','won','closed')),
  closed_from  text,             -- the stage it was in when closed, so the funnel still counts it
  next_step    text,
  next_step_on date,
  deal_value   numeric(12,2) check (deal_value >= 0),
  about        text,             -- why this business is worth an email
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create unique index crm_businesses_name_key on public.crm_businesses (lower(name));

create table public.crm_contacts (
  id          bigint generated always as identity primary key,
  business_id bigint not null references public.crm_businesses (id) on delete cascade,
  kind        text not null default 'person' check (kind in ('person','department')),
  name        text not null check (btrim(name) <> ''),
  title       text,
  email       text check (email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  run         text,              -- which outreach run found this contact
  status      text not null default 'review' check (status in ('review','ok','hold','stopped')),
  status_note text,
  source_url  text check (source_url ~ '^https?://'),
  notes       text,
  created_at  timestamptz not null default now()
);
create unique index crm_contacts_email_key on public.crm_contacts (lower(email));
create index crm_contacts_business_idx on public.crm_contacts (business_id);

create table public.crm_emails (
  id         bigint generated always as identity primary key,
  contact_id bigint not null references public.crm_contacts (id) on delete cascade,
  step       smallint not null default 1 check (step between 1 and 9),
  subject    text,
  body       text,
  planned_on date,
  sent_on    date,               -- empty means written, not sent
  reply_on   date,
  reply_kind text check (reply_kind in ('interested','later','referred','no','opt_out','bounced')),
  reply_note text,
  created_at timestamptz not null default now(),
  unique (contact_id, step),
  check ((reply_on is null) = (reply_kind is null)),
  check (reply_on is null or reply_on >= sent_on),
  check (reply_on is null or sent_on is not null)
);

create table public.crm_notes (
  id          bigint generated always as identity primary key,
  business_id bigint not null references public.crm_businesses (id) on delete cascade,
  body        text not null check (btrim(body) <> ''),
  author      uuid default auth.uid(),
  created_at  timestamptz not null default now()
);
create index crm_notes_business_idx on public.crm_notes (business_id);

-- People and companies that must never get a cold email. No person and no
-- email on a row means the whole company.
create table public.crm_do_not_email (
  id       bigint generated always as identity primary key,
  company  text,
  person   text,
  email    text,
  reason   text,
  added_on date not null default current_date
);
create unique index crm_do_not_email_key
  on public.crm_do_not_email (lower(coalesce(company,'')), lower(coalesce(email,'')));

-- ---------- Rules ----------

-- A contact on the do-not-email list is stopped the moment it is added or its address changes.
create function public.crm_contact_guard() returns trigger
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
  if found then
    new.status := 'stopped';
    new.status_note := 'Do not email: ' || why;
  end if;
  return new;
end $$;
create trigger crm_contact_guard before insert or update of email, business_id, status on public.crm_contacts
  for each row execute function public.crm_contact_guard();

create function public.crm_business_stage() returns trigger
language plpgsql set search_path = public as $$
declare label text := case new.stage
  when 'new' then 'Not emailed yet' when 'emailed' then 'Cold email' when 'soft' then 'Soft lead'
  when 'firm' then 'Firm lead' when 'won' then 'Deal won' else 'Closed, no deal' end;
begin
  new.updated_at := now();
  if new.stage is distinct from old.stage then
    new.closed_from := case when new.stage = 'closed' then old.stage end;
    insert into crm_notes (business_id, body) values (new.id, 'Moved to ' || label);
  end if;
  return new;
end $$;
create trigger crm_business_stage before update on public.crm_businesses
  for each row execute function public.crm_business_stage();

-- Logging an email or an answer moves the funnel. It only ever moves a business
-- forward from the first two stages; later stages are always a person's call.
create function public.crm_email_rules() returns trigger
language plpgsql set search_path = public as $$
declare c record; answered boolean;
begin
  select ct.id, ct.name, ct.email, ct.business_id, b.stage, b.name as business into c
    from crm_contacts ct join crm_businesses b on b.id = ct.business_id where ct.id = new.contact_id;

  if new.sent_on is not null and c.stage = 'new' then
    update crm_businesses set stage = 'emailed' where id = c.business_id;
    c.stage := 'emailed';
  end if;

  -- Marked as sent by mistake, then undone.
  if tg_op = 'UPDATE' and new.sent_on is null and old.sent_on is not null and c.stage = 'emailed' and not exists
     (select 1 from crm_emails e join crm_contacts x on x.id = e.contact_id
       where x.business_id = c.business_id and e.sent_on is not null) then
    update crm_businesses set stage = 'new' where id = c.business_id;
  end if;

  answered := new.reply_kind is not null and (tg_op = 'INSERT' or new.reply_kind is distinct from old.reply_kind);
  if not answered then return null; end if;

  if new.reply_kind in ('interested','later','referred') then
    if c.stage = 'emailed' then
      update crm_businesses set stage = 'soft' where id = c.business_id;
    end if;
    return null;
  end if;

  update crm_contacts set status = 'stopped', status_note = case new.reply_kind
      when 'no' then 'Said no' when 'opt_out' then 'Asked not to be emailed' else 'Email bounced' end
   where id = c.id;
  if new.reply_kind = 'opt_out' and c.email is not null then
    insert into crm_do_not_email (company, person, email, reason)
    values (c.business, c.name, c.email, 'asked not to be emailed') on conflict do nothing;
  end if;
  -- Playbook: an answer from one person stops the sequence for the whole company. A bounce does not.
  if new.reply_kind <> 'bounced' then
    update crm_contacts set status = 'hold', status_note = c.name || ' answered no. Decide before emailing anyone else here.'
     where business_id = c.business_id and status in ('review','ok');
  end if;
  if c.stage = 'emailed' and not exists
     (select 1 from crm_contacts where business_id = c.business_id and status <> 'stopped') then
    update crm_businesses set stage = 'closed' where id = c.business_id;
  end if;
  return null;
end $$;
create trigger crm_email_rules after insert or update on public.crm_emails
  for each row execute function public.crm_email_rules();

-- ---------- Sync from the outreach Tracker sheet and Outlook ----------
-- Called with SELECT by the scheduled reply check. Each row uses the Tracker's
-- column names, plus optional reply_kind and reply_note. Safe to run again.
create function public.crm_sync(p_rows jsonb) returns table (contact text, result text)
language plpgsql set search_path = public as $$
declare
  r jsonb; b_id bigint; c crm_contacts; mail text; who text; v_kind text; s int; d text; last_step int; st text; v_note text;
begin
  for r in select * from jsonb_array_elements(p_rows) loop
    mail := lower(nullif(btrim(r->>'email'), ''));
    who  := nullif(btrim(concat_ws(' ', r->>'first_name', r->>'last_name')), '');
    contact := coalesce(mail, who, '(no name)');
    begin
      c := null;
      select * into c from crm_contacts x where lower(x.email) = mail;
      if c.id is null and nullif(btrim(r->>'company'), '') is not null then
        select id into b_id from crm_businesses where lower(name) = lower(btrim(r->>'company'));
        if b_id is null then
          insert into crm_businesses (name, segment, locations)
          values (btrim(r->>'company'), r->>'segment', nullif(regexp_replace(coalesce(r->>'location_count',''), '\D', '', 'g'), '')::int)
          returning id into b_id;
        end if;
        -- The same person, now with an address the first pass did not have.
        select * into c from crm_contacts x where x.business_id = b_id and x.email is null and lower(x.name) = lower(who);
        if c.id is null then
          insert into crm_contacts (business_id, name, title, email, run, source_url, notes)
          values (b_id, coalesce(who, mail), r->>'title', mail, coalesce(r->>'run', 'Outreach agent'),
                  substring(r->>'contact_source' from 'https?://[^\s|]+'), nullif(r->>'notes', ''))
          returning * into c;
        elsif mail is not null then
          update crm_contacts set email = mail, status_note = null where id = c.id returning * into c;
        end if;
      end if;
      if c.id is null then result := 'skipped: not in the CRM and no company given'; return next; continue; end if;

      -- Tracker decisions are copied in. A blank approval changes nothing, so an OK given in the CRM stands.
      if r ? 'approval' and (c.status in ('review','ok') or c.status_note like 'Tracker:%') then
        st := lower(coalesce(r->>'status', '')); v_kind := c.status; v_note := c.status_note;
        if lower(r->>'approval') = 'rejected' or st = 'closed' then
          v_kind := 'stopped'; v_note := 'Tracker: ' || coalesce(nullif(r->>'rejection_reason', ''), 'closed');
        elsif st = 'paused' then v_kind := 'hold'; v_note := 'Tracker: paused';
        elsif c.email is null then v_kind := 'review'; v_note := 'Needs an email address';
        elsif lower(r->>'approval') = 'approved' then v_kind := 'ok'; v_note := null; end if;
        update crm_contacts set status = v_kind, status_note = v_note
         where id = c.id and (status, coalesce(status_note, '')) is distinct from (v_kind, coalesce(v_note, ''));
      end if;

      for s in 1..3 loop
        d := nullif(btrim(r->>format('email_%s_sent', s)), '');
        if d is not null then
          insert into crm_emails (contact_id, step, subject, sent_on) values (c.id, s, r->>'subject', d::date)
          on conflict (contact_id, step) do update set sent_on = excluded.sent_on
            where crm_emails.sent_on is distinct from excluded.sent_on;
        end if;
      end loop;

      v_kind := coalesce(nullif(r->>'reply_kind', ''), case lower(r->>'status') when 'opted out' then 'opt_out' when 'bounced' then 'bounced' end);
      d := nullif(btrim(r->>'reply_date'), '');
      if d is not null and v_kind is null then
        result := 'dates saved, but the reply needs a reply_kind'; return next; continue;
      end if;
      if d is not null then
        select max(step) into last_step from crm_emails where contact_id = c.id and sent_on is not null;
        update crm_emails set reply_on = d::date, reply_kind = v_kind, reply_note = coalesce(nullif(r->>'reply_note', ''), nullif(r->>'outcome', ''), reply_note)
         where contact_id = c.id and step = last_step
           and reply_kind is null;   -- an answer already logged in the CRM is never overwritten
      end if;
      result := 'ok';
    exception when others then
      result := 'error: ' || sqlerrm;   -- one bad row must not lose the rest
    end;
    return next;
  end loop;
end $$;

-- ---------- Access ----------
revoke all on public.crm_businesses, public.crm_contacts, public.crm_emails, public.crm_notes, public.crm_do_not_email from anon, authenticated;
grant select, insert, update, delete on public.crm_businesses, public.crm_contacts, public.crm_emails, public.crm_notes, public.crm_do_not_email to authenticated;
grant all on public.crm_businesses, public.crm_contacts, public.crm_emails, public.crm_notes, public.crm_do_not_email to service_role;
revoke execute on function public.crm_contact_guard(), public.crm_business_stage(), public.crm_email_rules(), public.crm_sync(jsonb) from public, anon, authenticated;

alter table public.crm_businesses   enable row level security;
alter table public.crm_contacts     enable row level security;
alter table public.crm_emails       enable row level security;
alter table public.crm_notes        enable row level security;
alter table public.crm_do_not_email enable row level security;

create policy "crm admin read"   on public.crm_businesses for select to authenticated using ((select public.is_admin()));
create policy "crm admin add"    on public.crm_businesses for insert to authenticated with check ((select public.is_admin()));
create policy "crm admin change" on public.crm_businesses for update to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));
create policy "crm admin read"   on public.crm_contacts for select to authenticated using ((select public.is_admin()));
create policy "crm admin add"    on public.crm_contacts for insert to authenticated with check ((select public.is_admin()));
create policy "crm admin change" on public.crm_contacts for update to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));
create policy "crm admin read"   on public.crm_emails for select to authenticated using ((select public.is_admin()));
create policy "crm admin add"    on public.crm_emails for insert to authenticated with check ((select public.is_admin()));
create policy "crm admin change" on public.crm_emails for update to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));
create policy "crm admin read"   on public.crm_notes for select to authenticated using ((select public.is_admin()));
create policy "crm admin add"    on public.crm_notes for insert to authenticated with check ((select public.is_admin()));
create policy "crm admin read"   on public.crm_do_not_email for select to authenticated using ((select public.is_admin()));
create policy "crm admin add"    on public.crm_do_not_email for insert to authenticated with check ((select public.is_admin()));

-- Sent history cannot be deleted: only records nobody has emailed yet can go.
create policy "crm admin remove unsent" on public.crm_businesses for delete to authenticated
  using ((select public.is_admin()) and not exists (
    select 1 from public.crm_contacts c join public.crm_emails e on e.contact_id = c.id
     where c.business_id = crm_businesses.id and e.sent_on is not null));
create policy "crm admin remove unsent" on public.crm_contacts for delete to authenticated
  using ((select public.is_admin()) and not exists (
    select 1 from public.crm_emails e where e.contact_id = crm_contacts.id and e.sent_on is not null));
create policy "crm admin remove unsent" on public.crm_emails for delete to authenticated
  using ((select public.is_admin()) and sent_on is null);
