# SnipForce — Product audit & roadmap (28 Nov 2026)

## 1. What SnipForce is today

Next.js 16 / React 19 / Tailwind 4 app on Vercel with Supabase (Postgres + Auth + Storage). Multi-tenant via `get_effective_owner_id()` in RLS: each salon owner's data is isolated; team members resolve to their owner. About 22,000 lines across ~45 screens.

**Working and valuable:** appointments with phone lookup and check-in → POS; walk-in POS with quantities, discounts, loyalty, memberships/packages; calendar (day/week/month, drag-and-drop, working hours, blocked time); client profiles; loyalty; memberships & packages; staff, attendance, payroll with commission; branches; 6-role team access; expenses, inventory; dashboard with period comparisons; P&L; CSV export; white-label branding.

## 2. Critical issues found (all fixed in this release)

| # | Issue | Risk | Fix |
|---|---|---|---|
| 1 | Admin server actions (`deleteSalonAccount`, `resetSalonPassword`, `createSalonAccount`, `updateSalonModules`…) had **no authorisation check** | Anyone could delete or take over any salon | Every action now requires `getAdminUser()` |
| 2 | `resetTeamMemberPassword` trusted the user id sent by the browser | Any owner could reset **any** account's password, including the admin's | Login resolved from the owner's own team row |
| 3 | Owners could update their own `subscription_status`, `max_branches`, `max_staff`, `enabled_modules` from the browser | Paywall bypass | DB trigger reverts client edits to billing columns |
| 4 | Plaintext passwords stored in `profiles` and `salon_members` | Credential exposure | Wiped; never stored again |
| 5 | Owners could attach any existing login to their team (`member_user_id`) | Hijack another salon's owner session view | DB trigger + server-side linking with checks |
| 6 | Branch/staff limits checked only in the browser | Limits bypassable | Enforced by DB triggers |
| 7 | Password reset emailed a link to `/update-password`, which didn't exist | Password recovery broken | Page built |
| 8 | Every page's canonical URL pointed at the homepage | Google ignores all other pages | Per-page canonicals |
| 9 | Website showed "500+ salons", a salon-name wall and named testimonials; claimed drag-and-drop and double-booking prevention | Misleading claims (legal/trust risk) | Removed; copy now describes only real features |
| 10 | POS receipt added tax on top of a total that excluded it | Receipt ≠ amount recorded | Tax applied at checkout and stored |
| 11 | Receipts rounded to whole units with a "PKR" default | Wrong amounts for USD/GBP etc. | Currency-correct decimals |
| 12 | No double-booking check at all | Staff double-booked | Overlap check with warning on create/edit |
| 13 | Personal WhatsApp number hard-coded on suspended page; `CLAUDE.md` documents components (bulk CSV import) that no longer exist | Maintainability | Configurable; docs corrected |

## 3. What's new in this release

- **Self-service SaaS**: signup → email confirmation → 4-step onboarding → dashboard; 14-day trial with no card.
- **Stripe subscriptions**: DB-driven plans (monthly / 6-month / annual), extra-location add-on, checkout, customer portal, idempotent webhook, invoices, past-due handling.
- **Pricing (default, editable in /admin)**: Solo $29, Studio $69, Growth $149 per month; −10% six-monthly, −20% annually; +$39/location on Studio & Growth.
- **Super Admin control centre**: MRR/ARR, revenue, churn, renewals, failed payments, trials ending, businesses with usage and last activity, feature adoption, leads, support tickets, plan editor, trial extension, manual plan assignment.
- **Support desk**: email → tickets via Resend inbound, in-app requests, threaded replies by email, internal notes, priorities, response/resolution stats.
- **Lead capture**: demo + contact forms → leads table + email to sales + confirmation to the requester.
- **Website**: 25+ pages (home, product, 10 feature pages, 7 industry pages, pricing, about, contact, demo, legal), new brand system, responsive.
- **Localisation**: country-based defaults; any ISO currency and IANA time zone in Settings; regional starter price menus.

## 4. Verification performed

- Local Postgres replica built from all 17 existing migration files + the new one (applied twice to prove idempotency).
- 25 database security tests: self-upgrade blocked, cross-tenant reads (appointments, tickets, subscriptions, invoices) return nothing, team hijack neutralised, branch/staff limits, service-role upgrades, member self-escalation blocked, admin functions denied to users, legacy customer remains active/manual/onboarded, team member inherits owner's access state.
- 6 double-booking tests (overlap, back-to-back, before/after, self-exclusion, tenant isolation).
- 29 TypeScript logic tests (`npm test`): access rules, pricing maths, Stripe sync → entitlements & MRR, both webhook signature checks (forged, replayed, valid), email reply parsing, regional defaults.
- `tsc` clean, ESLint 0 errors, production build passes; key pages screenshot-checked at desktop and mobile widths.
- **Not yet tested against live services**: real Stripe test-mode checkout, real Resend email/inbound, and your production Supabase — these need your keys (see SETUP.md §6 checklist).

## 5. Roadmap (recommended order)

### Next — product depth (highest customer value)
1. ~~**Online booking page**~~ — **shipped 29 Nov 2026** (`/book/[slug]`, Settings → Online booking). Next for it: deposits / card-on-file, client self-reschedule and cancel links.
2. ~~**Automated reminders**~~ — **email reminders + confirmation emails shipped 29 Nov 2026**. Next: SMS/WhatsApp (needs a provider such as Twilio or the WhatsApp Business API) and no-show follow-ups.
3. ~~**Calendar v2**~~ — **shipped 29 Nov 2026**: day (staff columns) / week / month views, drag to move and resize, staff working hours, blocked time / time off, conflict outlines, location & staff filters, click-to-book. Next for it: recurring blocks, touch drag on tablets, resource/room columns.
4. **Atomic checkout**: move POS completion into one Postgres function (sale + services + loyalty + membership redemption in a single transaction).
5. **Role-level RLS**: enforce receptionist/cashier/staff permissions in the database, not only in the UI.
6. **Retail products in POS** (inventory items sold at checkout), gift cards, tips.
7. **Data import** (CSV clients/services/staff) for switching customers.

### Then — growth
8. Integrated card payments (Stripe Terminal / Connect) and card-on-file deposits.
9. Marketing: campaigns, offers, automated flows (birthday, win-back).
10. Client forms & consent (med spas).
11. Native-feeling PWA for staff phones.

### Future — AI (architecture already allows it)
- Clean API boundaries now exist (`/api/*`, `lib/support`, `lib/appointments.findConflicts`) that an AI receptionist can call: availability lookup, booking creation, ticket creation.
- Suggested path: availability API → online booking → reminders → AI receptionist that uses the same booking API over phone/WhatsApp.
