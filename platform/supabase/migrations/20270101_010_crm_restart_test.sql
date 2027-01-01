-- ============================================================
-- 413 Platform: outreach CRM, restart a test company.
-- Takes a company with "(test)" in its name (Mail.isTest) back to the start, so the whole process can be tried again.
-- Everyone else who unsubscribed stays blocked: the policy only covers list entries of a test company.
-- ============================================================

create policy "crm admin remove test entry" on public.crm_do_not_email for delete to authenticated
  using ((select public.is_admin()) and company ilike '%(test)%');

-- Runs as the caller, so row-level security applies.
create function public.crm_restart_test(p_business bigint) returns void
language plpgsql set search_path = public as $$
declare co text;
begin
  select name into co from crm_businesses where id = p_business and name ilike '%(test)%' for update;
  if co is null then raise exception 'Only a test company can be restarted.'; end if;

  delete from crm_do_not_email where lower(company) = lower(co);
  -- Dated from today like a real set of five. A weekend moves to Monday.
  update crm_emails e set sent_on = null, reply_on = null, reply_kind = null, reply_note = null, approved_at = null,
         planned_on = p.d + (array[0,0,0,0,0,2,1])[extract(isodow from p.d)::int]
    from (select x.id, (now() at time zone 'America/Chicago')::date + (array[0,3,7,14,21])[x.step] as d
            from crm_emails x join crm_contacts c on c.id = x.contact_id where c.business_id = p_business) p
   where e.id = p.id;
  update crm_contacts set unsubscribed_at = null, status = 'review', status_note = null where business_id = p_business;
  update crm_businesses set stage = 'new' where id = p_business;
end $$;

revoke execute on function public.crm_restart_test(bigint) from public, anon;
grant  execute on function public.crm_restart_test(bigint) to authenticated;
