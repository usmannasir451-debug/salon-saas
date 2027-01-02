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
| `RESEND_API_KEY` | for email | Resend → API Keys |
| `EMAIL_FROM` | optional | Default `SnipForce <hello@snip-force.com>` — the domain must be verified in Resend |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` | for texts | Twilio Console → Account Info, see section 39 |
| `TWILIO_SMS_FROM` | for SMS | A Twilio number (`+44…`), a sender name, or a Messaging Service (`MG…`) |
| `TWILIO_WHATSAPP_FROM`, `TWILIO_WHATSAPP_TEMPLATE` | for WhatsApp | The approved WhatsApp number, and the template’s ID (`HX…`) |
| `CAMPAIGN_EMAIL_FROM` | optional | Separate sender for salons’ marketing emails, see section 38 |
| `CAMPAIGN_DAILY_MAX` | optional | Most campaign emails per day for all salons together. Default 1000. Set it below your Resend plan’s limit |
| `SUPPORT_EMAIL` | optional | Default `hello@snip-force.com` — reply-to address on support emails |
| `SALES_NOTIFY_EMAIL` | optional | Where demo requests / signups are sent (default: `SUPPORT_EMAIL`) |
| `SUPPORT_NOTIFY_EMAIL` | optional | Where new-ticket alerts are sent (default: `SUPPORT_EMAIL`) |
| `RESEND_WEBHOOK_SECRET` | for inbound tickets | From the Resend webhook in step 4 (`whsec_…`) |
| `NEXT_PUBLIC_SUPPORT_WHATSAPP` | optional | WhatsApp number on the “account paused” page (digits only). Defaults to the number previously hard-coded |

Redeploy after adding variables.

---

## 3. Payments

Stripe, self-serve signup and the free trial were removed (Dec 2026, see §34). New customers book a demo; you create their account in **/admin → Businesses** and invoice them yourself.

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

## 11. Billing v2: 7-day card trial, extra staff, Talk-to-sales, calculator (29 Nov 2026)

1. **Database:** open `supabase/migrations/20261129f_billing_trial_addons.sql`, copy **everything inside the file**, paste into the Supabase SQL Editor and press Run.
2. **Stripe webhook events:** Stripe → Developers → Webhooks → your SnipForce endpoint → *Select events* → make sure all events listed in §3 step 2 are ticked (new ones: `customer.subscription.paused`, `customer.subscription.resumed`, `invoice.finalized`, `invoice.payment_action_required`, `charge.refunded`).
3. **Stripe retries:** do §3 step 4 if you haven't (Smart Retries on, then *mark subscription as unpaid*).
4. **Daily safety check** (SQL Editor, replace `YOUR_CRON_SECRET` — the same secret as the reminders job):

```sql
select cron.schedule(
  'snipforce-billing-sync',
  '17 3 * * *',
  $$ select net.http_post(
       url     := 'https://snip-force.com/api/cron/billing-sync',
       headers := jsonb_build_object('Authorization', 'Bearer YOUR_CRON_SECRET', 'Content-Type', 'application/json'),
       body    := '{}'::jsonb
     ) $$
);
```

5. **Deploy:** push to GitHub as usual.
6. **Check prices** in /admin → Plans & pricing: Studio now shows an *Each extra staff member* row ($9/mo), Growth is marked *Talk to sales*. Everything there is editable.

Existing customers are not affected: current subscribers keep their price, and accounts still on an old no-card trial keep their remaining days.

## 12. Business insights, front-desk staff, pay rules, stylist prices & service options (30 Nov 2026)

1. **Database:** open `supabase/migrations/20261130_insights_staff_pricing.sql`, copy **everything inside the file**, paste into the Supabase SQL Editor and press Run. (Run the 20261129f file first if you haven't.) Nothing changes for existing salons until they turn the new options on.
2. **Deploy:** push to GitHub as usual.
3. **Optional — AI-written summary on the Insights page:** in Vercel → Settings → Environment Variables add `ANTHROPIC_API_KEY` (from console.anthropic.com), then redeploy. Without it, Insights still works fully; only the "Write a summary" button is hidden.
4. **Check:** Business → Insights; Payroll → Pay rules; Services → Stylist levels and "Add options" on a service; Staff → "Takes appointments" for front-desk people.

## 13. Front-desk quick wins: processing time, check-in, categories, tips, gift cards, waitlist, self-service links (4 Dec 2026)

1. **Database:** open `supabase/migrations/20261204_quick_wins.sql`, copy **everything inside the file**, paste into the Supabase SQL Editor and press Run. Run it after the 20261130 file. Existing services, bookings and sales are not changed; every new setting starts switched off or empty (no processing time, no categories, no tips, no gift cards).
2. **Deploy:** push to GitHub as usual.
3. **Check:**
   - Services → **Categories**, and a service's **Processing & buffer time** section.
   - Calendar → open a booking → **Arrived** → **Start service** → **Checkout**. The **Waitlist** button sits next to Block time.
   - Checkout → tip buttons, **Pay with a gift card**, and **Sell gift card** at the top. Front desk → **Gift cards** shows every card and what is still owed on it.
   - Settings → Online booking: **Waitlist** on/off and how close to the appointment clients can still cancel or move online (default 24 hours).
   - Client emails now carry a **Confirm, change or cancel** button.
   - New accounts see a **Get your salon ready** list on Home with **Try with sample data** (removable in one click; never touches real data).

## 14. Gift cards in the checkout cart, gift card tax setting, receipts, favicon (6 Dec 2026)

1. **Database:** open `supabase/migrations/20261206_gift_card_checkout.sql`, copy **everything inside the file**, paste into the Supabase SQL Editor and press Run (after the 20261204 file). Existing gift cards and sales are not changed.
2. **Deploy:** push to GitHub as usual.
3. **Check:**
   - Checkout → add a service, then **Add a gift card to this order** → one payment for both; the receipt shows the bill, the card and the amount paid.
   - Settings → Tax Settings → **Tax on gift cards** (default: when the card is spent).
   - Home → Total Revenue shows how much was paid with gift cards and how many gift cards were sold (never counted as revenue).
4. **Google search icon:** Google refreshes the icon on its own schedule (days to a few weeks). To speed it up: Google Search Console → URL Inspection → enter `https://snip-force.com` → **Request indexing**.

## 15. POS foundations: invoice numbers, payment records, one-step checkout, Features page (10 Dec 2026)

1. **Database:** open `supabase/migrations/20261210_pos_foundations.sql`, copy **everything inside the file**, paste into the Supabase SQL Editor and press Run (after the 20261206 file). It gives every past sale an invoice number (INV-000001 …, oldest first) and a payment record worked out from what it already stores. Existing sales are not changed.
2. **Deploy:** push to GitHub as usual. (If the app is deployed before step 1, checkout keeps working the old way.)
3. **Check:**
   - Checkout → a sale shows its invoice number on the receipt, the PDF invoice and in the Orders tab.
   - Settings → **Features**: switch tips, gift cards, loyalty and the review request on or off.
   - Settings → Payment methods: each method now has a type (Cash, Card / POS machine, Bank transfer, Other). Add each bank card machine separately (e.g. "Meezan card", "HBL card").
   - Refund a test sale from the Orders tab: the toast shows the refund invoice number.

## 16. New design: sidebar, type and loading (10 Dec 2026)

No database change. Push to GitHub as usual. Then check:
- The left menu is a narrow icon bar; move the mouse over it to open it; the pin button at the top keeps it open (remembered on that computer).
- Pages use the new type and flatter cards; the Home greeting is a plain header.
- Slow pages show the SnipForce mark animating instead of a spinner.

## 17. Orders page, printable receipts, WhatsApp receipts, tips report, client email (11 Dec 2026)

1. **Database:** open `supabase/migrations/20261211_orders_receipts.sql`, copy **everything inside the file**, paste into the Supabase SQL Editor and press Run (after the 20261210 file). Existing sales are not changed; every past sale gets a private receipt link.
2. **Deploy:** push to GitHub as usual.
3. **Check:**
   - Menu → Front desk → **Orders**: filter by date, staff, service, payment and status; search by invoice number, name or phone; open an order to reprint it; export to CSV or Excel.
   - After a sale: **Print**, **A4 invoice** and **WhatsApp** under the receipt. WhatsApp opens with the message ready; press Send in WhatsApp.
   - Settings → **Printing**: choose 80 mm or 58 mm paper, automatic printing, copies and the footer; press **Test print**.
   - Menu → Business → **Tips**: tips per staff member, per day and by payment method.
   - Settings → Features → **Client email**: Optional, Required or Don't ask.
4. **Receipt printer:** install the printer's driver on the till computer and set it as the default printer in Windows. For printing without the print window, start Chrome with `--kiosk-printing` (Settings → Printing explains how).

## 18. Split payments and held orders (12 Dec 2026)

1. **Database:** open `supabase/migrations/20261212_split_payments_hold.sql`, copy **everything inside the file**, paste into the Supabase SQL Editor and press Run (after the 20261211 file). Existing sales are not changed.
2. **Deploy:** push to GitHub as usual.
3. **Check:**
   - Checkout → add a service → **Split payment or work out change**: take part in cash and part by card; enter the cash handed over to see the change.
   - Checkout → **Hold** under the order: the till clears; **Held orders** brings it back on any till at that location. Held orders are cleared at the end of the day.
   - Orders, the receipt, Reports and Home show a split sale under each method it was paid with.

## 19. Customer wallet (13 Dec 2026)

1. **Database:** open `supabase/migrations/20261213_wallet.sql`, copy **everything inside the file**, paste into the Supabase SQL Editor and press Run (after the 20261212 file). Any "Prepaid credit" membership balances are moved into the clients' wallets (the message at the bottom says how many); those plans are retired.
2. **Deploy:** push to GitHub as usual.
3. **Check:**
   - Clients → open a client → **Wallet** on the right: Top up, Adjust (owner and managers) and the full history.
   - Checkout → enter a client's phone: their wallet balance shows with **Top up**; **Pay from wallet** when it covers the bill; or use the wallet for part of the bill in **Split payment or work out change**, where the change can also go into their wallet.
   - Refunding a sale paid from the wallet puts that money back into the wallet.
   - Reports → Sales shows wallet top-ups (not sales yet) and what was paid from wallets. Membership sales no longer include prepaid credit when it was bought; prepaid credit already spent is counted instead, so past totals can change slightly.
   - Settings → Features → **Client wallet** turns it off (balances stay visible).

## 20. Shifts and the cash drawer (14 Dec 2026)

1. **Database:** open `supabase/migrations/20261214_shifts.sql`, copy **everything inside the file**, paste into the Supabase SQL Editor and press Run (after the 20261213 file). Nothing changes until you turn shifts on.
2. **Deploy:** push to GitHub as usual.
3. **Turn on:** Settings → Features → **Shifts and cash drawer**. From then on, payments need an open shift at that location.
4. **Check:**
   - Checkout shows **No shift open** with an **Open shift** button: count the cash in the drawer and enter it.
   - Front desk → **Shifts**: Cash in, Cash out (with a reason), Pay tips (to a team member), and **Close shift**: count the drawer, then see whether it balances, is short or over.
   - Print the shift report on the receipt printer, or as A4 (choose "Save as PDF" in the print window for a PDF). Past shifts are listed with their reports.
   - Cashiers don't see the expected cash before counting; owners and managers do.

## 21. Customizable Home dashboard (15 Dec 2026)

1. **Database:** open `supabase/migrations/20261215_dashboard_layouts.sql`, copy **everything inside the file**, paste into the Supabase SQL Editor and press Run (after the 20261214 file).
2. **Deploy:** push to GitHub as usual.
3. **Check:** Home → **Customize**: untick cards to hide them, use the arrows to change the order.
   - Owner: **Save as salon default** (what the team sees) or **Save just for me**.
   - Team members: **Save** changes only their own Home; **Use salon default** goes back.

## 22. Location access for team members (16 Dec 2026)

1. **Database:** open `supabase/migrations/20261216_branch_access.sql`, copy **everything inside the file**, paste into the Supabase SQL Editor and press Run (after the 20261215 file).
2. **Deploy:** push to GitHub as usual.
3. **Set up:** Team → Users: give each person **Selected locations** (or All locations). Team → Staff: open a stylist with the pencil and tick **Works at** for the locations they work at (none ticked = all locations).
4. **Check** with a test login limited to one location: they see only that location in every list, their sales, bookings, shifts and orders go there, and they can't see other locations' sales, bookings, clients, staff or reports. Records saved without a location are only visible to people with all locations.

## 23. Every feature on every plan (17 Dec 2026)

1. **Database:** open `supabase/migrations/20261217_all_features_every_plan.sql`, copy **everything inside the file**, paste into the Supabase SQL Editor and press Run (after the 20261216 file).
2. **Deploy:** push to GitHub as usual.
3. **Check:** /pricing shows the three plans with no calculator and an "Included on every plan" section. A Solo account sees Sales, Tips, Profit & loss, Inventory, Expenses, Payroll and Memberships in the sidebar. Admin → Plans & pricing shows "Each extra staff member" prices for Solo.
4. **Pricing bullets** that you had already changed in Admin are kept; edit them there if they still mention features that only bigger plans used to have.

## 24. Checkout discounts and categories (18 Dec 2026)

1. **Database:** open `supabase/migrations/20261218_checkout_discounts.sql`, copy **everything inside the file**, paste into the Supabase SQL Editor and press Run.
2. **Set up:** Settings → **Discounts at checkout**: the largest discount managers and front-desk staff can give (0 = they can't). You can always give any discount.

## 25. Inventory per location, suppliers, purchases, expiry and stock reports (19 Dec 2026)

1. **Database:** open `supabase/migrations/20261219_inventory_locations.sql`, copy everything, paste into the SQL Editor and Run (after the 20261218 file). Existing stock moves to your first location, and the supplier names you typed before become supplier records.
2. **Check:** Inventory shows a location picker (with more than one location), and the Purchases, Suppliers, Stock history and Reports tabs.

## 26. Business emails: reports and alerts (20 Dec 2026)

1. **Database:** open `supabase/migrations/20261220_notifications.sql`, copy everything, paste into the SQL Editor and Run (after the 20261219 file).
2. **Vercel:** you already have `RESEND_API_KEY`, `CRON_SECRET` and `SUPABASE_SERVICE_ROLE_KEY` (from reminders and billing). Nothing new to add.
3. **Schedule (every 15 minutes):** in the SQL Editor run (replace `YOUR_CRON_SECRET` with the same secret as the reminders job):

```sql
select cron.schedule(
  'snipforce-notifications',
  '*/15 * * * *',
  $$ select net.http_post(
       url     := 'https://snip-force.com/api/cron/notifications',
       headers := jsonb_build_object('Authorization', 'Bearer YOUR_CRON_SECRET', 'Content-Type', 'application/json'),
       body    := '{}'::jsonb,
       timeout_milliseconds := 60000
     ) $$
);
```

4. **Check:** Settings → Notifications → **Send me a sample report**: it should arrive within a minute. The "Recent emails" list on that page shows every email sent and any that failed (failed emails are retried automatically, up to 5 times).

## 27. Bulk import, separate service/product tax, receipt reprint, dismissible notices (21 Dec 2026)

1. **Database:** open `supabase/migrations/20261221_imports_tax_notices.sql`, copy everything, paste into the SQL Editor and Run (after the 20261220 file). Your current tax rate is copied to both the service tax and the product tax, so totals stay exactly the same until you change them. Old sales keep the tax they were charged.
2. **Check:** Settings shows separate **Service tax** and **Product tax** switches; Services, Staff and Clients have an **Import / export** button; Orders has a **Print receipt** button.

## 28. Plan limits, inventory units & dashboard, packages at checkout, roles & permissions (22 Dec 2026)

1. **Database:** open `supabase/migrations/20261222_limits_units_roles.sql`, copy everything, paste into the SQL Editor and Run (after the 20261221 file). Existing roles keep exactly what they can do today; refunds stay with roles that could already refund (managers).
2. **Check:** Team → Users & roles → Roles shows the new permission list (Orders → Refund is separate). Inventory opens on a Dashboard tab. Checkout has "Sell a package or membership".

## 29. Purchase orders, staff services, bookings with several people, booking page options (23 Dec 2026)

1. **Database:** open `supabase/migrations/20261223_po_staff_booking.sql`, copy everything, paste into the SQL Editor and Run (after the 20261222 file). Nothing changes for existing data: every staff member still does every service until you choose otherwise, and past deliveries get goods received note numbers.
2. **Check:** Inventory has an **Orders** tab; editing a staff member shows **Services they do**; Settings → Online booking has a **Booking page** section.
3. Emailing orders to suppliers uses the same email setup as reminders (RESEND_API_KEY). Without it, WhatsApp and Print still work.

## 30. Self check-in and the live walk-in queue (24 Dec 2026)

1. **Database:** open `supabase/migrations/20261224_queue.sql`, copy everything, paste into the SQL Editor and Run (after the 20261223 file). Existing data isn't changed; every location gets a link name, and front-desk roles get the new Queue permission.
2. **Install:** in the project folder run `npm install` once (adds the small QR code library), then commit `package.json` and `package-lock.json` with the rest.
3. **Turn it on:** Queue (left menu) → Check-in settings → "Customers can check themselves in" → Save. Your booking link must be on (Settings → Online booking).
4. **Use:** share the check-in link or print its QR code; open the kiosk link on a tablet at reception.

## 31. Queue: chairs, TV screen, staff phones, photos (25 Dec 2026)

1. **Database:** open `supabase/migrations/20261225_queue_c.sql`, copy everything, paste into the SQL Editor and Run (after the 20261224 file). It also creates the `staff-photos` storage folder.
2. **Chairs and TV:** Queue → Check-in settings → add your chairs and who usually sits at each; copy the TV screen link and open it on the waiting-area TV (tap it once to turn on the call sound).
3. **Staff phones:** each stylist signs in with their own login (Team → Users & roles → edit the user → **Staff profile** = their name) and opens **My queue**.
4. **Photos:** Staff → edit a team member → Add photo.

## 32. Queue: QR posters and reports (26 Dec 2026)

1. **Database:** open `supabase/migrations/20261226_queue_d.sql`, copy everything, paste into the SQL Editor and Run (after the 20261225 file). Tickets left waiting from earlier days are closed as "Day ended".
2. **Posters:** Queue → **QR poster** → choose A4, A5 or counter card → Print (or save as PDF).
3. **Reports:** Queue → **Reports**. Owners and anyone allowed to see sales reports see the money too; supervisors (Reorder the queue) see everything except money.

## 33. Branch access fixes, staff photos, late-night opening hours (27 Dec 2026)

1. **Database:** open `supabase/migrations/20261227_access_photos_hours.sql`, copy everything, paste into the SQL Editor and Run (after the 20261226 file). Existing hours, bookings and users are kept.
2. **Opening hours:** Settings → Online booking → Opening hours. Closing earlier than opening (e.g. 11:00 AM → 3:00 AM) means you close after midnight. "Close for a break" gives two sessions a day.
3. **Photos:** Staff → Add Staff or edit → Add photo. To hide them from customers: Settings → Online booking → Booking page → untick "Show staff photos to customers".
4. **Locations:** Team → Users & roles → each user's locations decide what they can see and do everywhere.

## 34. Demo-only sign-up: Stripe, free trial and pricing page removed (27 Dec 2026)

- The website only offers **Book a demo** (and Contact). `/signup` and `/pricing` redirect to `/demo`, `/billing` to the dashboard.
- Accounts are created in **/admin** and work unless you pause them there. Old trial / payment statuses no longer lock anyone out (database update `20261231d_demo_only_access.sql`).
- Stripe code, the webhook, the billing pages and the daily billing-sync job are gone. Existing data (plans, subscriptions, invoices tables) is kept untouched.
- Section 43 brings Stripe back for client payments, with new keys and a new webhook. Don’t reuse the old ones.
- You can delete `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` and `STRIPE_AUTOMATIC_TAX` from Vercel, and the webhook endpoint in Stripe. **Cancel any live subscriptions in the Stripe dashboard** — removing the code does not stop Stripe charging.

## 35. One phone rule for every country (31 Dec 2026)

1. **Back up first:** Supabase → Database → Backups (or export the `clients` table). This update changes how clients are recognised.
2. **Database:** open `supabase/migrations/20261231e_phone_identity.sql`, copy everything, paste into the SQL Editor and Run (after the 20261231d file; before or after the files of sections 35 to 44 is both fine). Run it when the salon is closed: it rebuilds three indexes.
3. **Deploy straight after:** push to GitHub as usual. The app and the database must use the same rule.
4. **Merge duplicates:** if Clients shows "saved more than once", open **Review and merge**. Only the owner, or someone with every location and permission to delete clients, sees it. Wallet money and points are added together; it can't be undone.
5. **Run the same file once more** after merging. It then adds the rule that stops duplicates coming back.

> **Sections 35 to 39 and 42 to 44 are one release.** Run the eight database files in this order, `20261231e` → `20261231f` → `20261231g` → `20261231h` → `20261231i` → `20261231j` → `20261231k` → `20261231l`, then deploy straight after. Each can be run again safely.

## 36. Prices that include tax (31 Dec 2026)

1. **Database:** open `supabase/migrations/20261231f_tax_inclusive.sql`, copy everything, paste into the SQL Editor and Run (after the 20261231e file).
2. **Nothing changes until you switch it on.** Settings → Tax Settings → **Prices already include tax**. Also there: the tax name shown on receipts (VAT, GST…) and your tax registration number.
3. **Switch when the till is quiet.** A checkout that was already open asks to be reloaded, so no sale is saved with the wrong tax. Past sales never change.
4. **Check:** sell one item priced 115 with 15% tax included. The client pays 115, the receipt shows 15 tax, and the sales report shows 100 in sales.
5. Receipts now use your tax name everywhere, for example “VAT on services (15%)” where they used to say “Service tax (15%)”.

## 37. Consultation and consent forms (31 Dec 2026)

1. **Database:** open `supabase/migrations/20261231g_consent_forms.sql`, copy everything, paste into the SQL Editor and Run (after the 20261231f file).
2. **Make a form:** Clients → Forms → start from an example or a blank one, then choose which services need it and how often. **Have your insurer or lawyer check the wording.** The examples are not legal or medical advice.
3. **Permissions:** existing roles don’t get this automatically, except supervisors. Team → Users & roles → edit the role → **See and send clients’ forms**. It includes health answers, so give it only to people who need them.
4. **How clients get them:** the link is in the booking confirmation, the reminder and their manage-booking page. For anyone else, open the booking or the client’s profile and choose to fill it in on your tablet or send the link.
5. **Turn it off:** Settings → Features → Consultation and consent forms.

## 38. Email campaigns (31 Dec 2026)

1. **Database:** open `supabase/migrations/20261231h_campaigns.sql`, copy everything, paste into the SQL Editor and Run (after the 20261231g file).
2. **No new scheduled job.** Campaigns are sent by the business-emails job set up in section 26 (`/api/cron/notifications`, every 15 minutes). If your daily report emails arrive, it works.
3. **Set the daily ceiling in Vercel before the first campaign:** `CAMPAIGN_DAILY_MAX` = the most campaign emails per day for all salons together (1000 if you don’t set it). Keep it well below your Resend plan’s limit, or campaigns can use up the allowance that booking confirmations and reminders need. The free Resend plan allows 100 emails a day in total, so use about 50 there. `0` stops all campaigns.
4. **Recommended:** `CAMPAIGN_EMAIL_FROM`, an address on a separate subdomain verified in Resend, such as `Offers <hello@news.snip-force.com>`. If a client marks an offer as spam, booking emails aren’t affected.
5. **Each salon needs an address** in Settings before it can send. It’s printed at the bottom of every campaign email.
6. **Who gets them:** only clients who agreed. That is nobody on day one. Clients agree by ticking a box when booking online, or you record it on their profile. The owner can include clients who were never asked (Campaigns → Who may be emailed), if the law where they trade allows it. Clients who said no or unsubscribed are never emailed.
7. **Limits:** 5,000 campaign emails per salon in any 30 days. Birthday and win-back emails go out once a day, between 9:00 and 20:00 salon time.

## 39. Reminders by SMS or WhatsApp (31 Dec 2026)

1. **Database:** open `supabase/migrations/20261231i_text_reminders.sql`, copy everything, paste into the SQL Editor and Run (after the 20261231h file). Nothing is sent until you finish the steps below.
2. **Twilio account:** create one at twilio.com, add credit, and set `TWILIO_ACCOUNT_SID` and `TWILIO_AUTH_TOKEN` in Vercel.
3. **SMS:** buy a number or register a sender name, and set `TWILIO_SMS_FROM`. Many countries make you register the sender first, including the US, the UAE, Saudi Arabia and Pakistan. Start early, because approval can take days or weeks.
4. **WhatsApp:** connect a WhatsApp sender in Twilio, then create a template in the Content Template Builder and submit it for approval as **Utility**:
   - Body: `Hi {{1}}, this is a reminder of your appointment at {{2}} on {{3}}. Replies here aren’t read. Reply STOP to stop reminders.`
   - Button, type “Visit website”: `Confirm, change or cancel` → `https://snip-force.com/my-booking/{{4}}`
   - Once approved, set `TWILIO_WHATSAPP_FROM` (the number) and `TWILIO_WHATSAPP_TEMPLATE` (its `HX…` ID), then redeploy.
5. **Replies:** set the incoming-message webhook of the number and of the WhatsApp sender to `https://snip-force.com/api/webhooks/twilio` (POST). STOP only works for WhatsApp once this is done.
6. **Give a salon texts:** Admin → Businesses → Limits → **Text reminders per month**. Every text costs you money, so it starts at 0. The owner then switches them on under Settings → Online booking → Text reminders.
7. **No new scheduled job.** The reminders job from section 7 sends them.
8. **Safety:** also set a spending alert in Twilio. SMS goes only to the salon’s own country, texts are sent only between 8 AM and 9 PM salon time, and online bookings never trigger one straight away.

## 40. Arabic for clients (31 Dec 2026)

- Nothing to set up. Arabic is now one of the seven languages described in section 44.
- To send people straight to the Arabic version, add `?lang=ar` to the booking link.
- Names of services, notes, policies and forms appear exactly as the salon typed them.
- **Ask a native Arabic speaker to read through the pages before promoting this.** The wording was written by an AI assistant.

## 41. Google bookings, visitor numbers and the DPA draft (31 Dec 2026)

- **Google:** Settings → Online booking → **Get bookings from Google** shows each location’s link and the steps. It needs a verified Google Business Profile. This is the salon’s own link, not the “Reserve with Google” partner programme, which SnipForce would have to apply for.
- **Website visitors:** in Vercel open the project → **Analytics** → **Enable**. Then set `NEXT_PUBLIC_WEB_ANALYTICS` = `1` and redeploy. It counts visits to the public website only, never the app, booking pages or private links.
- **Data processing agreement:** `docs/DPA_DRAFT.md` is a draft for your lawyer. Salons in the UK and EU will ask for one. Fill in the points marked **[confirm]** first. Don’t send it to customers before it’s been reviewed.

## 42. The client app (31 Dec 2026)

Each salon gets its own app for clients at `snip-force.com/my/<booking link>`. It installs from the browser, so there is no app store.

1. **Database:** open `supabase/migrations/20261231j_client_app.sql`, copy everything, paste into the SQL Editor and Run (after the 20261231i file).
2. **Phone notifications (optional):** on your computer run `npx web-push generate-vapid-keys`. Set `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` in Vercel and redeploy. Keep these keys for good, because new ones switch off notifications for everyone who had them on.
3. **Each salon switches it on:** Settings → Online booking → **Client app**. The link and QR code are there. It’s off until then.
4. **How clients sign in:** with a code sent to the email the salon has for them. For a client without an email, open their profile → **Open on their phone** and let them scan the code. A phone number alone is never enough.
5. **Check:** open the link on a phone, sign in as a test client, and look at visits, balances and receipts. On an iPhone, notifications only work after the app has been added to the Home Screen.

## 43. Deposits and online payments (31 Dec 2026)

Clients pay on Stripe’s page into **your** Stripe account. SnipForce keeps track of what you owe each salon, and you pay them. Salons don’t need a Stripe account.

**Before real money**

- **Ask Stripe** to confirm in writing that your account may collect payments for salons and pay them out. Stripe’s rules for marketplaces ask for Stripe Connect.
- **Ask a lawyer**, especially for Europe. Holding money that belongs to other businesses can need a payment licence there, unless Stripe Connect does the paying out. Platforms may also have to report what sellers earn (the EU’s DAC7 rules).

**Set it up in Stripe’s test mode first**

1. **Database:** open `supabase/migrations/20261231k_online_payments.sql`, copy everything, paste into the SQL Editor and Run (after the 20261231j file).
2. **Key:** Stripe → Developers → API keys → **Create restricted key**. Allow only: Checkout Sessions *write*, Refunds *write*, PaymentIntents, Charges and Disputes *read*. For paying salons through Stripe also Connect accounts, account links and Transfers *write*. Set it as `STRIPE_SECRET_KEY` in Vercel. Never send it by chat or email.
3. **Webhook:** Stripe → Developers → Webhooks → add `https://snip-force.com/api/webhooks/stripe` with these events:
   `checkout.session.completed`, `checkout.session.expired`, `checkout.session.async_payment_succeeded`, `payment_intent.payment_failed`, `charge.refunded`, `refund.failed`, `charge.dispute.created`, `charge.dispute.funds_withdrawn`, `charge.dispute.funds_reinstated`, `charge.dispute.closed`, `radar.early_fraud_warning.created`.
   Set its signing secret as `STRIPE_WEBHOOK_SECRET`.
4. **Switch on:** set `NEXT_PUBLIC_ONLINE_PAYMENTS` = `1` and redeploy.
5. **In Stripe’s settings:** turn on two-step sign-in for everyone with access, keep Radar’s rules for the security code (CVC) and postcode on, and set the statement name to SNIPFORCE. The salon’s name is added after it.
6. **Paying salons through Stripe (recommended):** switch on Connect in Stripe. The salon opens **Settings → Online payments → Open the form** and fills in Stripe’s form. Stripe can only send money between certain countries: broadly within the US, Canada, UK, EEA and Switzerland. Elsewhere use **By bank transfer**: you send it from your bank and record it.

**Approve a salon**

- The owner asks under Settings → Online payments. You approve in **Admin → Online payments** and set the highest payment, the limit in 30 days, your fee and how many days after the visit it’s paid out. Set the fee to cover at least Stripe’s fee.
- Start low (for example 100 per payment and 2,000 in 30 days) and raise it when you know the salon. Check that the business is real before approving it: this is your strongest protection against fraud.
- The owner then switches on deposits and chooses how much, and until when clients get their money back.

**Test it** with the card `4242 4242 4242 4242`: book, pay, cancel, and check that the refund shows in Stripe. Then `4000 0000 0000 0002` (declined): after 4 tries that visitor is blocked for a day. Test payments never count towards what you owe. When everything works, repeat steps 2 and 3 with Stripe’s live mode.

**Every week** open Admin → Online payments. Look at payments marked for checking first, then pay the salons.

**Good to know**

- If a client’s bank takes a payment back, Stripe takes it from **you**. It’s taken off the salon’s balance, and two disputes in 90 days stop that salon’s payments until you look at them.
- Deposits kept after a late cancellation or no-show appear on the Online payments page. They aren’t in the profit report yet.
- The reminders job from section 7 also releases unpaid bookings and repeats refunds that failed. No new job is needed.

## 44. German, French, Spanish, Italian and Dutch for clients (31 Dec 2026)

- **Database:** run `supabase/migrations/20261231l_client_languages.sql` after the 20261231k file. Nothing else to set up.
- Clients see the booking page, their booking, forms, the client app and Stripe's payment page in the language of their phone, and can switch at the top. To send people to one language, add for example `?lang=de` to the booking link (`ar`, `de`, `en`, `es`, `fr`, `it`, `nl`).
- **Emails to clients** (booking, reminder, change, cancellation, form, sign-in code) come in the language the client booked in. For clients you book yourself they use the salon's language: **Settings → Online booking → Your clients' language**. It starts as the language of the salon's country, so existing salons in Germany, Austria, France and the Netherlands will send German, French or Dutch emails from now on instead of English.
- **Still in English:** SMS and WhatsApp reminders (WhatsApp has to approve the wording in each language), receipts, self check-in and the queue screens, offers emails (the salon writes those) and everything the team uses.
- 14 more European countries can be chosen when a salon is set up. **Check the tax wording and rate with a local accountant** before selling there. Some of these countries, such as Italy, Spain, Germany and Austria, also have their own rules for tills and receipts, and SnipForce doesn't meet those yet.
- **Ask a native speaker to read each language before you promote it.** The wording was written by an AI assistant.

## 45. Booking website builder (1 Jan 2027)

1. **Database:** open `supabase/migrations/20270101a_booking_website.sql`, copy everything, paste into the SQL Editor and Run (after the 20261231d file; before or after the files of sections 35 to 44 is both fine). It also creates the `booking-site` picture storage folder. Nothing changes for any salon until it publishes a design; booking links, bookings, services, staff and reminders are untouched.
2. **Design:** Settings → **Booking website** (also in the left menu under Business). Pick a style, add your logo, banner and gallery photos, colours, fonts, sections and contact details. Changes save as a draft automatically; clients see them only after **Publish**.
3. **Share:** Booking website → Share: copy the link, download the QR code (PNG or SVG), share on WhatsApp/Facebook. Changing the link name keeps the old link working (it forwards to the new one).
4. **Online booking must be on** (Settings → Online booking) for clients to open the website.
