-- Checks the CRM rules and access. Everything is rolled back.
-- Run: psql -v ON_ERROR_STOP=1 -f crm.sql
begin;
create function pg_temp.stage(n text) returns text language sql as $$ select stage from crm_businesses where name = n $$;
create function pg_temp.st(m text) returns text language sql as $$ select status from crm_contacts where email = m $$;

do $$
declare n int; t text;
begin
  insert into crm_do_not_email (company, reason) values ('Zz Warm Co', 'warm account');
  insert into crm_do_not_email (company, person, email, reason) values ('Zz Shop', 'Old Contact', 'old@zz.test', 'emailed before');

  -- Tracker rows load, and loading twice changes nothing.
  for i in 1..2 loop
    perform * from crm_sync('[
      {"company":"Zz Shop","segment":"Retail","location_count":"1,250","first_name":"Ann","last_name":"Lee","title":"VP Risk","email":"Ann@zz.test","approval":"approved","status":"proposed"},
      {"company":"Zz Shop","first_name":"Bo","last_name":"Ray","email":"bo@zz.test","approval":"","status":"proposed"},
      {"company":"Zz Shop","first_name":"Old","last_name":"Contact","email":"old@zz.test","approval":"approved","status":"proposed"},
      {"company":"Zz Bank","first_name":"Cy","last_name":"Fox","email":"","approval":"","status":"needs email"},
      {"company":"Zz Warm Co","first_name":"Di","last_name":"Poe","email":"di@warm.test","approval":"approved","status":"proposed"}]');
  end loop;
  select count(*) into n from crm_contacts where business_id in (select id from crm_businesses where name like 'Zz %');
  assert n = 5, 'five contacts, no duplicates';
  assert (select locations from crm_businesses where name = 'Zz Shop') = 1250, 'location count';
  assert pg_temp.st('ann@zz.test') = 'ok' and pg_temp.st('bo@zz.test') = 'review', 'approval copied';
  assert pg_temp.st('old@zz.test') = 'stopped' and pg_temp.st('di@warm.test') = 'stopped', 'do-not-email list wins over approval';

  -- An address found later fills in the same person.
  perform * from crm_sync('[{"company":"Zz Bank","first_name":"Cy","last_name":"Fox","email":"cy@bank.test","approval":"approved","status":"proposed"}]');
  assert (select count(*) from crm_contacts where name = 'Cy Fox') = 1 and pg_temp.st('cy@bank.test') = 'ok', 'address filled in';

  -- An OK given in the CRM survives a Tracker row with no approval yet.
  update crm_contacts set status = 'ok' where email = 'bo@zz.test';
  perform * from crm_sync('[{"company":"Zz Shop","first_name":"Bo","last_name":"Ray","email":"bo@zz.test","approval":"","status":"proposed"}]');
  assert pg_temp.st('bo@zz.test') = 'ok', 'CRM approval kept';

  -- Sending moves the funnel. Undoing it moves it back.
  perform * from crm_sync('[{"email":"ann@zz.test","email_1_sent":"2027-01-05"}]');
  assert pg_temp.stage('Zz Shop') = 'emailed', 'sent means cold email';
  update crm_emails set sent_on = null where contact_id = (select id from crm_contacts where email = 'ann@zz.test');
  assert pg_temp.stage('Zz Shop') = 'new', 'undo';
  perform * from crm_sync('[{"email":"ann@zz.test","email_1_sent":"2027-01-06"},{"email":"cy@bank.test","email_1_sent":"2027-01-06"}]');

  -- A no pauses coworkers. A yes makes a soft lead.
  perform * from crm_sync('[{"email":"ann@zz.test","reply_date":"2027-01-07","reply_kind":"no"}]');
  assert pg_temp.st('ann@zz.test') = 'stopped' and pg_temp.st('bo@zz.test') = 'hold', 'no pauses the company';
  assert pg_temp.stage('Zz Shop') = 'emailed', 'still open while someone is left to ask';
  perform * from crm_sync('[{"email":"cy@bank.test","reply_date":"2027-01-08","reply_kind":"interested"}]');
  assert pg_temp.stage('Zz Bank') = 'soft', 'answer means soft lead';

  -- A later sync never overwrites an answer or pulls a business backward.
  update crm_businesses set stage = 'firm' where name = 'Zz Bank';
  perform * from crm_sync('[{"email":"cy@bank.test","email_1_sent":"2027-01-06","reply_date":"2027-01-09","reply_kind":"no"}]');
  assert pg_temp.stage('Zz Bank') = 'firm' and pg_temp.st('cy@bank.test') = 'ok', 'answer kept';

  -- An opt-out is permanent, even if someone sets the contact back to OK.
  insert into crm_emails (contact_id, step, sent_on) select id, 1, '2027-01-06' from crm_contacts where email = 'bo@zz.test';
  update crm_emails set reply_on = '2027-01-07', reply_kind = 'opt_out' where contact_id = (select id from crm_contacts where email = 'bo@zz.test');
  update crm_contacts set status = 'ok' where email = 'bo@zz.test';
  assert pg_temp.st('bo@zz.test') = 'stopped', 'opt-out sticks';
  assert pg_temp.stage('Zz Shop') = 'closed', 'nobody left to ask';
  assert (select closed_from from crm_businesses where name = 'Zz Shop') = 'emailed', 'funnel remembers where it closed';

  -- The unsubscribe link stops the person for good, logs the answer and pauses coworkers.
  perform * from crm_sync('[{"company":"Zz Cafe","first_name":"Una","last_name":"Sub","email":"una@cafe.test","approval":"approved","email_1_sent":"2026-12-01","email_2_sent":"2026-12-04"},
    {"company":"Zz Cafe","first_name":"Col","last_name":"League","email":"col@cafe.test","approval":"approved"}]');
  assert not crm_unsubscribe(gen_random_uuid()), 'unknown code changes nothing';
  assert pg_temp.st('una@cafe.test') = 'ok', 'still ok before the click';
  for i in 1..2 loop
    assert (select crm_unsubscribe(unsub_token) from crm_contacts where email = 'una@cafe.test'), 'code works, twice';
  end loop;
  assert pg_temp.st('una@cafe.test') = 'stopped' and pg_temp.st('col@cafe.test') = 'hold', 'stopped, coworker waits';
  assert (select string_agg(e.step || coalesce(e.reply_kind, '-'), ',' order by step) from crm_emails e join crm_contacts c on c.id = e.contact_id
           where c.email = 'una@cafe.test') = '1-,2opt_out', 'logged on the last email sent';
  update crm_contacts set status = 'ok' where email = 'una@cafe.test';
  assert pg_temp.st('una@cafe.test') = 'stopped', 'cannot be set back';
  update crm_contacts set email = 'una.new@cafe.test', status = 'ok' where email = 'una@cafe.test';
  assert pg_temp.st('una.new@cafe.test') = 'stopped', 'a new address does not unblock the person';
  insert into crm_contacts (business_id, name, email, status) select id, 'Una again', 'UNA@cafe.test', 'ok' from crm_businesses where name = 'Zz Cafe';
  assert pg_temp.st('UNA@cafe.test') = 'stopped', 'adding the address again does not unblock it';
  -- Never logged as sent: still blocked.
  perform crm_unsubscribe(unsub_token) from crm_contacts where email = 'col@cafe.test';
  assert pg_temp.st('col@cafe.test') = 'stopped', 'works without a logged email';
  update crm_businesses set name = 'Cafe done' where name = 'Zz Cafe';

  -- Bad rows are reported and do not stop the rest.
  select string_agg(result, ' / ') into t from crm_sync('[{"email":"cy@bank.test","email_2_sent":"soon"},{"email":"nobody@zz.test"},{"email":"cy@bank.test","email_2_sent":"2027-01-13"}]');
  assert t like 'error:% / skipped:% / ok', 'per-row results: ' || t;
end $$;

-- A field user sees nothing and can add nothing.
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-000000000001","role":"authenticated","app_metadata":{"role":"user"}}', true);
do $$ begin
  assert (select count(*) from crm_businesses) + (select count(*) from crm_contacts) + (select count(*) from crm_emails)
       + (select count(*) from crm_notes) + (select count(*) from crm_do_not_email) + (select count(*) from crm_settings) = 0, 'user reads nothing';
  begin insert into crm_businesses (name) values ('Zz Nope'); raise 'user could add a business';
  exception when insufficient_privilege then null; end;
  begin perform crm_sync('[]'); raise 'user could call crm_sync';
  exception when insufficient_privilege then null; end;
  begin perform crm_unsubscribe(gen_random_uuid()); raise 'user could call crm_unsubscribe';
  exception when insufficient_privilege then null; end;
end $$;

-- An admin sees everything, but cannot delete sent history.
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-000000000002","role":"authenticated","app_metadata":{"role":"admin"}}', true);
do $$ declare n int; begin
  assert (select count(*) from crm_businesses where name like 'Zz %') = 3, 'admin reads';
  delete from crm_businesses where name in ('Zz Shop', 'Zz Warm Co');
  get diagnostics n = row_count;
  assert n = 1, 'only the never-emailed business can be removed';
  update crm_settings set mailing_address = 'PO Box 1';
  get diagnostics n = row_count;
  assert n = 1, 'admin sets the mailing address';
end $$;

set local role anon;
do $$ begin
  begin perform 1 from crm_businesses; raise 'anon could read';
  exception when insufficient_privilege then null; end;
  begin perform crm_unsubscribe(gen_random_uuid()); raise 'anon could call crm_unsubscribe';
  exception when insufficient_privilege then null; end;
end $$;
rollback;
\echo CRM checks passed
