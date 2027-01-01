# 413 Solution Tools Platform

One private site for every internal tool, behind one sign-in.
Static HTML/CSS/vanilla JS pages, Vercel serverless functions in `/api`, Supabase for auth and data.

This folder is the Vercel project root (`413-platform`, Root Directory = `platform`).
The rest of the `JCFrith/router` repo is the legacy route planner on GitHub Pages and is not part of this deployment.

## Layout

```
index.html            hub (served at /)
login.html            sign in, forgot password
reset.html            set a new password from a recovery or invite email
microsoft.html        return page of the small Microsoft sign-in window (also served at /mailbox)
account.html          own profile and password
admin.html            user management (Admin, Owner)
tools/                one page per tool
  route-planner.html  migrated from jcfrith.github.io/router
  field-dashboard.html migrated from jcfrith.github.io/router/dashboard.html
  field-log.html      migrated from the 413-field-log Vercel app
  field-review.html   migrated from the 413-field-review Vercel app (admin only)
  invoice-pdf.js      invoice generator used by field-review
  crm.html            outreach CRM: company profiles, drafts, send calendar, answers, funnel (admin only)
  next-tool.html      coming-soon placeholder
assets/
  auth.js             shared gate, top bar, Platform.api() helper
  mail.js             layout of an outreach email (logo, footer, unsubscribe link), used by crm.html and lib/outbox.js
  tools.json          the tool list the hub renders from
  topbar.css          brand variables + top bar (re-theme here)
  styles.css          platform page styles
  logo-email.png      logo in outreach emails: see-through, with SOLUTION in the gray of the grid lines so it reads on light and dark. Sent emails load it, so never move it. Raise ?v= in mail.js when it changes, because mail apps keep old copies
  vendor/             supabase-js 2.39.7, Leaflet 1.9.4, SheetJS 0.18.5 (pinned copies, no CDN)
api/
  config.js           GET  public: Supabase URL, anon key, REQUIRE_SIGNIN, Microsoft IDs for the CRM's Send button
  me.js               GET/PUT own profile, POST {action:"password_changed"}
  send.js             POST send one saved outreach email from the 413 mailbox (Owner only)
  mailbox.js          POST/DELETE turn automatic sending on or off (Owner only)
  auto-send.js        no public address: Vercel runs it on the schedule in vercel.json, sends approved emails that are due
  unsubscribe.js      GET/POST public page behind the link in every outreach email (/unsubscribe/<code>)
  admin/users.js      GET list, POST create
  admin/reset.js      POST temp password or recovery email
  admin/status.js     POST disable / enable
  admin/remove.js     POST hard delete (typed email confirmation)
  admin/role.js       POST change role (Owner only)
lib/                  server helpers shared by /api (not routes), and send.test.js: node --test platform/lib/send.test.js
supabase/migrations/  SQL applied to the Supabase project
supabase/tests/       SQL checks to run against a scratch database, each rolls back
vercel.json           security headers, blocks /lib and /supabase from being served
```

## Environment variables (Vercel, Production and Preview)

- `SUPABASE_URL`
- `SUPABASE_ANON_KEY` (the publishable key)
- `SUPABASE_SERVICE_KEY` (server only; set it in the Vercel dashboard, never commit it)
- `REQUIRE_SIGNIN` (default `true`; ignored in production, where the gate is always on)
- `MS_TENANT_ID`, `MS_CLIENT_ID` (Production only; IDs, not secrets). Turn on the CRM's Send button. See below.

## Roles

Stored only in the Supabase auth user's `app_metadata.role`: `owner`, `admin`, `user`.
Users cannot edit `app_metadata`. Every `/api` route validates the bearer token with Supabase and reads the role from it.
Role changes take effect on the user's next sign-in.

| Role | Can do |
|---|---|
| Owner | Everything an Admin can, plus create Admins and change roles. Cannot be removed from the Admin page. The last Owner cannot be demoted or disabled. |
| Admin | Admin page. Add, disable, enable, remove and reset Users. Cannot touch Owners or other Admins. |
| User | Sign in, use permitted tools, edit own account. |

## Seeding the first Owner

1. Supabase dashboard > Authentication > Users > Add user > Create new user. Enter the email, a strong password, tick Auto Confirm User.
2. Supabase dashboard > SQL Editor, run:
   ```sql
   update auth.users
   set raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb) || '{"role":"owner"}'::jsonb
   where email = 'owner@example.com';
   ```
3. Sign in at `/login.html`. If you were already signed in, sign out and back in so the new role is in your token.

The first Owner for this build is `chase@413solution.com` (set by `supabase/migrations/20261106_002_seed_roles.sql`).

## Supabase settings this depends on

- Authentication > Sign In / Providers > Allow new users to sign up: **off** (only admin-created accounts).
- Authentication > URL Configuration > Redirect URLs: add `https://tools.413solution.com/reset.html` (production domain; 413-platform.vercel.app redirects there).
- Email delivery: Supabase's built-in mailer is rate-limited and meant for testing. For reliable invite and recovery emails, configure custom SMTP.

## Approving outreach email

Nothing goes out, by hand or by itself, without `crm_emails.approved_at`. Only the owner can set it, one email at a time, through `crm_approve`, which checks that the words and the address are still the ones on the screen. Changing the subject, the body or the address clears it (triggers in migration 009); moving the date does not. No scheduled job or script may set it.

## Sending outreach email

`lib/outbox.js` holds the rules for every send. The CRM's Send button sends through Microsoft Graph as `chase@413solution.com`, on the owner's own Microsoft sign-in. It stores no password, key or pass, and needs no administrator consent.
The browser signs in (authorization code with PKCE, scope `Mail.Send`) through `microsoft.html`, keeps the pass in page memory for about an hour, and hands it to `api/send.js` with each email. Signing in never sends anything.
Until both variables above are set, the CRM keeps its copy and paste flow.

1. Microsoft Entra admin center > App registrations > New registration, single tenant.
2. Authentication > Add Redirect URI > **Single-page application** (not Web): `https://tools.413solution.com/microsoft.html`. No other address works, so previews and local copies cannot send.
3. Set the two variables for Production and redeploy.
4. The first press of Sign in to send asks the owner to let the app send mail as them. If the tenant only lets administrators approve apps, Microsoft says so there.

Do not add the Application permission `Mail.Send`. It would let the app send from every mailbox in the tenant.

## Automatic sending

Off until the owner turns it on in the CRM's Send tab. `api/auto-send.js` runs on weekdays at 9:10 AM and 1:10 PM Central (the Hobby plan adds up to 15 minutes) and sends the approved emails whose planned date has come, under the same rules as the button, plus two: nothing goes out unless the inbox was checked for replies that day, and nobody gets two emails within two days. What the owner needs to know lands in `crm_settings.auto_note`, which the CRM shows as a banner.

Turning it on is one Microsoft sign-in. Unlike the button, this one is kept: a refresh token in `crm_mail_login`, which only the service key can read, with permission to send mail as that one person. It renews with each run and ends after 90 days without one. It is useless without a signed pass from this Vercel project (OIDC), so there is no app secret to store. Turning automatic sending off deletes it.

In the same app registration in Entra, no administrator consent needed:

1. Authentication > Add Redirect URI > **Web**: `https://tools.413solution.com/mailbox`.
2. Certificates & secrets > Federated credentials > Add credential > Other issuer. Issuer, subject and audience must equal the `iss`, `sub` and `aud` that `api/auto-send.js` writes to the log on every run.

## Spotting replies

A scheduled check outside this repository reads the 413 inbox on weekdays. It logs answers and bounces on `crm_emails` (the database rules then stop the person's remaining emails) and sets `crm_settings.replies_checked_at` once it has been through the whole inbox. The CRM's Send tab shows that time, and turns red after 72 hours without a check.

## Sending limits

`Mail.today` in `assets/mail.js` holds them, for the page and for `lib/outbox.js`, which refuses a send that breaks one. Counting from the first real email: 5 a day in week 1, 8 a day in weeks 2 and 3, then 10. Sending also pauses when 2 or more of the last 20 emails bounced, until someone presses Resume sending, which stores the number of bounces so far in `crm_settings.bounces_seen`; the next bounce after that pauses it again while 2 of the last 20 are bounces. Businesses with "(test)" in the name are left out of both. Their page has a button that lifts Do not email and starts the test over (`crm_restart_test`). It cannot unblock anyone at another company.

## Adding a tool

1. Add an entry to `assets/tools.json`: `id`, `name`, `description`, `icon`, `path`, `roles` (or `"adminOnly": true`), `status` (`live` or `coming-soon`).
2. Copy `tools/next-tool.html` to `tools/<id>.html`, set `<body data-tool="<id>">`, build the tool.
3. Load data only through `/api` routes or RLS-protected tables. Page files are public to anyone with the URL.
4. Push to `main`.

## Security notes

- Page gating is client-side (`assets/auth.js`). There is no edge middleware in this build, so the HTML of any page can be fetched by URL. No page contains secrets or data; all data comes from RLS-protected tables or `/api` routes that verify the caller.
- RLS: `profiles` select/update own row only. `admin_audit_log` has no client policies; only the service role writes it.
- Temporary passwords: 16 characters from Node's `crypto.randomInt`, shown once, and the user is forced to the Account page to change it on first sign-in.
