# SnipForce — go-live setup (Nov 2026 release)

Do these in order. Nothing here needs code changes.

---

## 1. Run the database migration (Supabase)

1. Supabase dashboard → **SQL Editor** → New query.
2. Paste the whole of `supabase/migrations/20261128_saas_foundation.sql` and **Run**.
   - Safe to run more than once.
   - Existing customers are marked `billing_mode = 'manual'`, keep working exactly as before, and are **not** sent through onboarding.
   - All stored plaintext passwords are wiped (`last_set_password`). Use **Reset password** in /admin or "Forgot password?" if someone needs a new one.

**Supabase Auth settings** (Authentication → Providers / URL Configuration):
- **Email** provider: turn **Confirm email** ON (self-signup sends a confirmation link).
- **Site URL**: `https://snip-force.com`
- **Redirect URLs**: add `https://snip-force.com/auth/callback` (and `http://localhost:3000/auth/callback` for local dev).
- Recommended: Authentication → Emails → **SMTP settings** → use Resend SMTP so confirmation/reset emails come from your domain (Supabase’s built-in mailer is rate-limited to a few emails per hour).

---

## 1b. Online booking migration (29 Nov 2026)

In the Supabase SQL Editor, open `supabase/migrations/20261129_online_booking.sql`, copy **all of its contents**, paste and **Run**. Safe to run more than once. Then each salon turns booking on in **Settings → Online booking**.

---

## 2. Environment variables (Vercel → Project → Settings → Environment Variables)

| Variable | Required | What it is |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | yes (existing) | Supabase project URL |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | yes (existing) | Supabase anon key |
| `SUPABASE_SERVICE_ROLE_KEY` | yes (existing) | Server-only admin key |
| `NEXT_PUBLIC_SITE_URL` | yes | `https://snip-force.com` (no trailing slash) |
| `ADMIN_EMAILS` | yes | Your admin login email(s), comma-separated. Replaces `NEXT_PUBLIC_ADMIN_EMAIL` (still honoured as a fallback) |
| `STRIPE_SECRET_KEY` | for payments | Stripe → Developers → API keys → Secret key (`sk_live_…` or `sk_test_…`) |
| `STRIPE_WEBHOOK_SECRET` | for payments | From the webhook endpoint you create in step 3 (`whsec_…`) |
| `RESEND_API_KEY` | for email | Resend → API Keys |
| `EMAIL_FROM` | optional | Default `SnipForce <hello@snip-force.com>` — the domain must be verified in Resend |
| `SUPPORT_EMAIL` | optional | Default `hello@snip-force.com` — reply-to address on support emails |
| `SALES_NOTIFY_EMAIL` | optional | Where demo requests / signups are sent (default: `SUPPORT_EMAIL`) |
| `SUPPORT_NOTIFY_EMAIL` | optional | Where new-ticket alerts are sent (default: `SUPPORT_EMAIL`) |
| `RESEND_WEBHOOK_SECRET` | for inbound tickets | From the Resend webhook in step 4 (`whsec_…`) |
| `NEXT_PUBLIC_SUPPORT_WHATSAPP` | optional | WhatsApp number on the “account paused” page (digits only). Defaults to the number previously hard-coded |

Redeploy after adding variables.

---

## 3. Stripe

1. **Prices** — nothing to create by hand. Plans and prices live in the `plans` / `plan_prices` tables (edit them in **/admin → Plans & pricing**). The matching Stripe Product/Price is created automatically on the first checkout and its id saved back.
2. **Webhook** — Stripe → Developers → Webhooks → **Add endpoint**
   - URL: `https://snip-force.com/api/stripe/webhook`
   - Events: `checkout.session.completed`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `customer.subscription.trial_will_end`, `invoice.paid`, `invoice.payment_failed`
   - Copy the signing secret into `STRIPE_WEBHOOK_SECRET`.
3. **Customer portal** — Stripe → Settings → Billing → **Customer portal**: enable *update payment method*, *view invoices*, *cancel subscription* (at period end), and *switch plans* (add the SnipForce products once they exist after the first checkout). Proration: on.
4. **Failed payments** — Settings → Billing → Subscriptions and emails → Smart Retries on; after all retries fail, **mark subscription unpaid** (SnipForce then pauses access and shows the billing page).
5. Test end-to-end in **test mode** first (card `4242 4242 4242 4242`), then switch keys to live.

How access works:
- New signup → 14-day trial, no card. Trial end → billing page until they subscribe.
- Subscribing during the trial carries the remaining trial over (no early charge).
- `past_due` keeps access with a red banner while Stripe retries. `unpaid`/`canceled` → billing page.
- Plan limits (locations, staff, modules) are applied automatically from the plan, and enforced in the database.

---

## 4. Resend (email + support tickets)

**Sending** — Resend → Domains → add `mettletechnologies.com` (you may already have this for the Mettle site) and add the DNS records it shows. Put the API key in `RESEND_API_KEY`.

**Receiving support email as tickets** — keep your existing `hello@` mailbox exactly as it is and add a forward:
1. Resend → Receiving → note your inbound address (`anything@<id>.resend.app`) — or verify a subdomain such as `inbound.snip-force.com` for receiving.
2. In the mailbox that receives `hello@snip-force.com` (Google Workspace / Outlook / registrar email), add an auto-forward of all mail to that Resend inbound address.
3. Resend → Webhooks → Add webhook → URL `https://snip-force.com/api/support/inbound`, event `email.received`. Copy the signing secret into `RESEND_WEBHOOK_SECRET`.

Behaviour: every email becomes a ticket (`[SF-1001]` numbers). Replies containing the tag thread onto the same ticket; our own notification emails, bounces and auto-replies are ignored. Reply from **/admin → Support** — the customer gets an email and can reply by email or in-app.

> Because `hello@` is also Mettle’s general inbox, *all* mail to it will create tickets. If you’d rather keep SnipForce support separate, create `support@snip-force.com`, forward only that, and set `SUPPORT_EMAIL=support@snip-force.com`.

---

## 5. Deploy

From the project folder on your laptop:

```bash
npm install
npm test        # 29 logic tests (billing, access rules, webhooks, email parsing)
npm run build
git checkout -b saas-launch
git add -A
git commit -m "SaaS launch: self-serve signup, Stripe billing, admin control centre, support, new website, security fixes"
git push origin saas-launch
```

Open the Vercel preview deployment for the branch, check it, then merge to `main`.

**Order matters:** run the SQL migration (step 1) *before* the new code goes live.

---

## 6. After go-live checklist

- [ ] Sign up a test business at /signup → confirm email → onboarding → dashboard.
- [ ] Subscribe with a Stripe test card → plan shows on /billing and in /admin → Revenue.
- [ ] Send an email to `hello@` → ticket appears in /admin → Support → reply → reply arrives.
- [ ] Submit /demo → lead appears in /admin → Leads & demos and an email arrives.
- [ ] Log in as an existing customer → everything works as before, no onboarding.


---

## 7. Appointment reminders (29 Nov 2026)

1. **Database:** run `supabase/migrations/20261129b_reminders.sql` in the SQL Editor (copy all, Run).
2. **Secret:** in Vercel add `CRON_SECRET` = a long random string (e.g. the one Claude generated for you), then Redeploy.
3. **Schedule (every 15 minutes):** Supabase → **Database → Extensions** → enable **pg_cron** and **pg_net**. Then in the SQL Editor run (replace `YOUR_CRON_SECRET`):

```sql
select cron.schedule(
  'snipforce-reminders',
  '*/15 * * * *',
  $$ select net.http_post(
       url     := 'https://snip-force.com/api/cron/reminders',
       headers := jsonb_build_object('Authorization', 'Bearer YOUR_CRON_SECRET', 'Content-Type', 'application/json'),
       body    := '{}'::jsonb
     ) $$
);
```

Check it runs: `select * from cron.job_run_details order by start_time desc limit 5;` and see responses in `select * from net._http_response order by created desc limit 5;` (status 200 with `{"claimed":…,"sent":…}`).

Salons control reminders in **Settings → Online booking & reminders** (on by default, 1 day before). Reminders go to any appointment whose client email is known — from the booking or the client’s profile — and never twice.

## 8. Calendar upgrade (29 Nov 2026)

1. **Database:** run `supabase/migrations/20261129c_calendar.sql` in the SQL Editor (copy all, Run). Until you do, the calendar shows a yellow notice.
2. **Deploy:** push to GitHub as usual — nothing to add in Vercel.
3. **Set up:** open **Calendar → Working hours** to give part-time team members their own schedule (everyone else follows your opening hours), and use **Block time** for lunch breaks, days off and holidays. Online booking will not offer those times.

## 9. Clients, inventory, memberships & expenses update (29 Nov 2026)

1. **Database:** run `supabase/migrations/20261129d_clients_inventory_memberships.sql` in the SQL Editor (copy everything, Run). Until you do, the Clients page shows a yellow notice.
2. **Deploy:** push to GitHub as usual — nothing new in Vercel.
3. **Set up (optional, 5 minutes):** in Inventory, open a product you use in services (colour, developer, gel polish) and link it to those services with the amount one service uses. In Expenses, tick "Repeats every month" on rent and bills so SnipForce reminds you each month.


## 10. Users & roles, locations, product sales and accounting (29 Nov 2026)

1. **Database:** open `supabase/migrations/20261129e_roles_branches_retail_accounting.sql`, copy **everything inside the file**, paste into the Supabase SQL Editor and press Run. (Run the 20261129d file first if you haven't.) Existing logins are converted to roles automatically.
2. **Deploy:** push to GitHub as usual — nothing new in Vercel.
3. **Check your logins:** Users & roles → Users. Each login now has a role and its locations. Adjust roles under the Roles tab.
4. **Retail products:** Inventory → edit a product → turn on "Sell to clients at checkout" and enter the selling price. It appears under Products at checkout.
