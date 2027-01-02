IMPORTANT: After every development session, automatically update this CLAUDE.md file to reflect any new features built, new tables created, new files added, or any architectural changes made. Keep this file always up to date.

@AGENTS.md

# Supabase Migrations — Required Grants

Every migration file that creates a new table MUST include these three GRANT statements immediately after the table's RLS policies:

```sql
grant select, insert, update, delete on public.TABLE_NAME to authenticated;
grant select, insert, update, delete on public.TABLE_NAME to service_role;
grant select on public.TABLE_NAME to anon;
```

This is required for Supabase Data API compliance (policy effective October 30, 2026).
All existing tables are covered by `supabase/grant_all_tables.sql` (run once).
Every new table created after that must include its own grants in the same migration file.

---

# Snipforce — Comprehensive Project Documentation

## 1. PROJECT OVERVIEW

- **App name**: Snipforce
- **Purpose**: White-label salon and spa management SaaS platform
- **Target market**: Salons and spas globally, starting Pakistan
- **Model**: Each salon owner gets an isolated workspace; sub-users (staff, receptionists, managers) operate under the owner's data

## 2. TECH STACK

| Layer | Technology |
|-------|-----------|
| Frontend | Next.js 16.2.4, React 19, TypeScript, Tailwind CSS |
| UI Components | shadcn/ui (Base UI primitives) |
| Backend | Next.js API routes + server actions |
| Database | Supabase (PostgreSQL) with RLS |
| Auth | Supabase Auth |
| Hosting | Vercel |
| Charts | Recharts |
| CSV parsing | Papaparse |
| PDF generation | jsPDF |
| Toasts | Sonner |
| Theming | next-themes (dark mode) |
| Date utilities | date-fns |

## 3. PROJECT DETAILS

- **GitHub**: https://github.com/usmannasir451-debug/salon-saas
- **Live URL**: https://salon-saas-woad.vercel.app
- **Domain**: snip-force.com
- **Supabase project URL**: https://jhhvfapizghegvvkcyhg.supabase.co
- **Admin email**: usmannasir451@gmail.com

## 4. ENVIRONMENT VARIABLES

All required in `.env.local`:

```
NEXT_PUBLIC_SUPABASE_URL          # Supabase project URL
NEXT_PUBLIC_SUPABASE_ANON_KEY     # Supabase anon/public key
SUPABASE_SERVICE_ROLE_KEY         # Admin key — used only in server-side code (team invites, user creation)
NEXT_PUBLIC_SITE_URL              # Full app base URL (used in email invite links)
NEXT_PUBLIC_ADMIN_EMAIL           # Email address that can access /admin page
```

## 5. ALL FEATURES BUILT

### Appointments & Scheduling
- Calendar-based appointment booking (by date, staff, service)
- Appointment statuses: **pending, confirmed, no_show, cancelled, completed** (completed set automatically when linked walk-in is processed)
- Required fields: client name, client phone, staff, branch (auto-assigned if single branch)
- Notes per appointment
- Invoice/receipt generation (PDF via jsPDF) for completed appointments
- **Phone auto-lookup in booking dialog**: debounced 500ms — on phone entry, queries appointments + loyalty + client_memberships; shows client name (with "Use Name" button), visit count, loyalty points, and active membership below the input
- **Check In / Bill**: Confirmed appointments have "Check In / Bill" button — pre-fills walk-in POS with client name, phone, staff, branch, and services via localStorage
- After walk-in completed from check-in: appointment auto-updated to "completed"
- Branch Select and Staff Select show human-readable names (not UUIDs) after selection
- Billing (Mark as Paid, payment method, discount) removed from appointment form — payment handled via walk-in POS

### Walk-In POS (Redesigned)
- Full-screen split-panel POS interface (60% service picker + 40% order panel)
- Left panel: client phone lookup, staff assignment, search bar, service/deal grid
- Right panel: order summary, discount, loyalty redemption, payment buttons
- Mobile responsive: sticky "View Order" button + slide-up order sheet
- Instant walk-in checkout (no prior booking needed)
- Multi-service selection per transaction
- Multiple payment methods
- Discount support (collapsed by default, expand on click with Tag icon)
- Loyalty points redemption at checkout
- Deal redemption at checkout
- Floating quick-access button across the dashboard
- **Staff mandatory**: Walk-in cannot be completed without selecting a staff member
- **Orders tab date navigation**: `< Previous Day | [Date] | Next Day >` — cannot navigate to future dates
- **Check-in prefill**: When opened from appointment Check In / Bill button, client name, phone, staff, branch, and services are pre-filled from localStorage; after completion, linked appointment is auto-updated to "completed"
- **Membership integration**: On phone lookup, fetches active memberships and packages
  - Shows amber banner for active membership (plan name, services/balance remaining)
  - Shows blue banner for active package (sessions remaining)
  - Per-cart-item "Apply Membership" / "Redeem Package" toggle — zeroes out service price when on
  - Balance-based memberships: "Use Balance" payment option above total
  - On order completion: decrements services_remaining, expires memberships/packages at 0, creates membership_transaction records

### Calendar (`/calendar`)
- Day, Week, and Staff view modes
- **Staff View**: one column per staff member side by side for the current day, time slots on Y axis (8AM–10PM). Each column header shows staff name and appointment count badge. Appointments shown as cards in respective staff column. Unassigned appointments shown in a separate "Unassigned" column.
- **Day/Week views**: show all appointments with client name, service name, and staff name on cards
- Staff filter dropdown in Day/Week views (hidden in Staff View since columns already split by staff)
- Click any appointment to edit it in a modal (client, date/time, status, service, staff, notes)
- Grid: 8AM–10PM (GRID_START=8, GRID_END=22), PX_PER_MIN=1.5

### Services
- Service catalog (name, duration, price)
- Bulk CSV import and export
- Used in appointments, walk-ins, and deals

### Deals
- Service bundles/packages (name, description, price, validity in days)
- Mapping of multiple services to a deal
- Bulk CSV import and export
- Deal redemption in appointments and walk-ins

### Memberships & Packages (`/memberships`)
- **Membership Plans**: Service-based (redeem services per billing period) or Balance-based (recurring credit)
- **Packages**: One-time service bundles with validity period
- Plan management: name, type, price, billing period (monthly/quarterly/yearly), included services with quantity, discount on other services
- Package management: name, services with quantities, price, validity in days
- Client Memberships: assign plans to clients, track services_remaining (JSONB), next billing date, balance
- Client Packages: sell packages to clients, track expiry and services_remaining
- Active Members tab: view all client memberships and packages with status management
- Dashboard stats: active members count, monthly recurring revenue (MRR), packages sold this month, expiring soon alert
- Client profile page shows active memberships and packages for that client
- Module key: `memberships` — disabled by default for existing accounts, admin enables per salon
- **Phone auto-lookup in Assign Membership/Sell Package dialogs**: As user types phone, queries appointments + loyalty + client_memberships; auto-fills client name, shows visit count, loyalty points, and existing active memberships below the phone input

### Staff Management
- Staff directory (name, phone, gender, designation, joining date)
- Emergency contact fields
- Salary configuration (fixed or commission-based)
- Leave allowance tracking
- Active/inactive status
- Link staff record to a login account (salon_members)
- Bulk CSV import and export
- Staff performance page (revenue generated, commissions)

### Branches
- Multi-location support
- Branch-level filtering across appointments, walk-ins, attendance, expenses

### Clients
- Auto-built from appointments and walk-ins (by phone number)
- Individual client detail page with full visit history
- Loyalty points balance per client
- **Client list**: loyalty points balance column (amber star), active membership badge column (purple Crown) loaded in single parallel query
- **Client profile**: loyalty points section showing earned / redeemed / balance; memberships and packages with services remaining; all loaded via phone number lookup

### Loyalty System
- Points earned on each appointment/walk-in (configurable earn %)
- Points redeemable at checkout
- Points expiry (configurable in days)
- Transaction log (earned / redeemed)

### Attendance Tracking
- Daily attendance per staff member
- Statuses: present, half_day, absent, leave, holiday
- Branch-level attendance
- Monthly attendance summary

### Payroll
- Fixed salary + commission calculation
- Pro-rata support (partial month)
- Attendance-based deductions
- Mark as paid (method + date)
- Monthly payroll entries per staff

### Expenses
- Expense logging (category, description, amount, date)
- Configurable expense categories and budgets (stored in profiles)
- All expenses auto-approved (approval_status always set to 'approved' on save)
- Recurring expense flag
- Receipt photo upload (expense-receipts Supabase storage bucket); eye icon opens receipt in new tab
- Branch mandatory when salon has multiple branches; auto-assigned for single-branch salons
- Removed "Paid By" and "Approval Status" from form (these fields are no longer user-editable)

### Inventory
- Product/stock items (name, category, quantity, unit, cost price, supplier)
- Reorder level alerts
- Stock adjustment log (reason, adjusted by)
- Custom inventory categories (per owner)

### Reports & Analytics
- **Dashboard**: Fully redesigned analytics dashboard with per-period data fetching
  - Period filters: Today / This Week / This Month / **Previous Month** (shows month name) / Custom Range
  - **All data re-fetches on filter change** — each filter switch triggers fresh Supabase queries for that exact date range
  - **ROW 1 (Key Metrics)**: Total Revenue, Appointments, Walk-Ins, Discounts Given — all with % change vs previous period (green ↑ / red ↓)
  - **ROW 2 (Financial)**: Net Revenue, Avg Rating, Net Profit/Loss (expenses module) — period-aware
  - **ROW 3 (Clients)**: Unique Clients, Completed Appointments, Memberships Sold (memberships module)
  - **ROW 4 (Charts)**: Monthly Sales Trend (12-month line chart with year selector), Sales by Source (donut: appointments/walk-ins/memberships)
  - **ROW 5 (Charts)**: Top Services (horizontal bar from appointments + walk_in_services), Payment Methods (donut)
  - **ROW 6 (Operations)**: Staff Performance table (appts, walk-ins, revenue per staff), Busy Hours heatmap (8AM–10PM by day)
  - **ROW 7 (Alerts)**: Today's Schedule, Low Stock Alerts (inventory module), Expiring Memberships within 7 days (memberships module)
  - Revenue sources: appointments (status=completed, total_amount) + walk_ins (total) + membership_transactions (type=payment)
  - Net Revenue = Total Revenue − Discounts − Loyalty Redeemed (from loyalty_transactions type=redeem)
  - **Two-phase loading**: static data (profile, branches, low stock, trend, today's appts, expiring memberships) loaded once; period data (appts, walk-ins, expenses, membership_tx, loyalty, walk_in_services) loaded on every filter change using `Promise.all`
  - Service popularity uses `walk_in_services` join table for multi-service walk-ins (not just single-service FK)
  - Staff performance includes both appointment and walk-in revenue (via staff join on both tables)
  - Skeleton loading for static phase, per-tile inline loading spinners for period changes
  - All tiles show friendly empty states with icon + message when no data
  - Previous period comparison: Today→Yesterday, Week→Last Week, Month→Last Month, PrevMonth→2 Months Ago, Custom→Same duration before range
- **P&L Report**: Revenue vs expense breakdown (filterable by month/branch)
  - Income section: Gross Revenue → Less: Discounts Given → **Less: Loyalty Redeemed** → Net Revenue
  - Gross revenue = appointment revenue + walk-in revenue + membership revenue
  - Loyalty redeemed fetched from loyalty_transactions (type='redeem'), shown as points deducted
  - Conditional "Membership Revenue" line item in income table and PDF export
- **Staff Performance**: Per-staff revenue generated and commission earned
- **Export**: CSV/PDF export of appointments, clients, staff data

### Team & Role Management
- Owner invites team members by email
- Roles: owner, regional_manager, manager, receptionist, cashier, staff
- Custom per-member permissions override stored in DB
- Team members log in with their own credentials
- Owner can set/reset team member passwords
- Audit log (settings changes, member activity)
- **Sub-user navigation fix**: PermissionGuard MODULE_PATH_MAP only gates optional modules (memberships, expenses, reports, inventory, payroll, attendance) — core modules (staff, services, clients, etc.) are always accessible when role/permission allows
- **Branch assignment**: Owner can assign a specific branch to each sub-user in the Create/Edit dialog. Assigned branch shown as a blue badge in the member list. Stored in `salon_members.branch_id`. Optional — if not set, sub-user sees all branches.
- `salon_members.branch_id` column added (migration: 20260601_salon_members_branch.sql)

### Settings (owner-only)
- Salon branding: logo upload, primary color with preset swatches + live preview
- Salon details: address, phone, email, timezone, currency
- Tax percentage
- Brand color applies immediately via CSS custom property injection (no page reload)
- Discount limits removed — discounts are freely applicable with no system cap
- Loyalty settings (enabled, earn %, expiry days)
- Subscription status management
- Expense categories and budgets
- Audit log viewer

### Admin Panel (`/admin`)
- Accessible only to the admin email defined in env
- Salon/user management from a super-admin perspective
- Sub-users are filtered out of the main salons list (excluded by checking `salon_members.member_user_id`)
- Per-salon module access control: admin can enable/disable individual modules per salon
- Module checklist shown in Create Account and Edit Modules dialogs

### Auth & Onboarding (self-serve since Nov 2026)
- Email/password login (no social auth); `/login?next=` honoured (relative paths only)
- **Self-signup** at `/signup` → `POST /api/signup` → Supabase confirmation email → `/auth/callback?next=/onboarding`
- New accounts: 14-day trial, Solo limits, regional defaults from chosen country (`lib/region.ts`)
- Admin can still create manual accounts in /admin (billing_mode = 'manual')
- Password reset → `/update-password` (page now exists)
- 4-step onboarding wizard (`/onboarding`): business + region, locations, starter services (`lib/onboarding-templates.ts`), team. Sets `profiles.onboarding_completed_at`; middleware sends owners there until done
- `/suspended` page (admin-paused accounts); `/billing` for trial-expired / cancelled

## 6. DATABASE TABLES

| Table | Purpose |
|-------|---------|
| `profiles` | One row per salon owner. Stores all salon settings, branding, limits, subscription status, and `enabled_modules` JSONB array. |
| `services` | Services offered by the salon (name, duration, price). |
| `staff` | Staff directory with contact info, salary config, and active status. |
| `appointments` | Scheduled bookings — links client, service, staff, branch, deal. |
| `branches` | Physical locations of the salon. |
| `salon_members` | Team members with roles and custom permissions (sub-users of the owner). |
| `walk_ins` | Walk-in POS transactions — similar to appointments but immediate checkout. |
| `deals` | Service bundles with price and validity. |
| `deal_services` | Join table: which services belong to a deal. |
| `walk_in_services` | Join table: which services were in a walk-in transaction. |
| `expenses` | Business expense records with category, amount, approval status. |
| `inventory_items` | Product stock items (name, category, quantity, cost price). |
| `stock_adjustments` | Log of all stock changes with reason and adjuster. |
| `staff_salaries` | Salary configuration per staff member. |
| `payroll_entries` | Monthly payroll records (fixed + commission + attendance deductions). |
| `attendance_records` | Daily attendance per staff member (present/absent/leave/etc.). |
| `loyalty_transactions` | Points earned and redeemed per client phone number. |
| `custom_inventory_categories` | Owner-defined inventory categories. |
| `leads` | Demo/sales lead submissions from the landing page. |
| `membership_plans` | Recurring membership plan definitions (service-based or balance-based). |
| `client_memberships` | Active client memberships linking client phone to a plan, with services_remaining and next_billing_date. |
| `membership_transactions` | Payment and service redemption log per client membership. |
| `packages` | One-time service bundle definitions with price and validity. |
| `client_packages` | Client package purchases with expiry_date and services_remaining. |

### Key DB function
- `get_effective_owner_id()` — used in all RLS policies so both owner and their team members see the same data.

## 7. KEY ARCHITECTURE DECISIONS

- **Self-serve + manual accounts**: owners sign up themselves (Stripe billing) or are created by the admin (`billing_mode = 'manual'`); only owners can add team members.
- **White-label**: Each salon owner has isolated data. Branding (logo, color, name) is stored in `profiles` and applied globally per session.
- **Sub-user model**: Team members (`salon_members`) are linked to an owner via `owner_id`. All their queries resolve through `get_effective_owner_id()` so they see the owner's data.
- **Historical pricing**: `total_amount` is stored at the moment of booking/walk-in — prices never retroactively change completed transactions.
- **Currency**: Handled by the `useCurrency` hook; currency symbol and code are stored in `profiles.salon_currency` and formatted globally.
- **RLS on all tables**: Every table uses Supabase Row Level Security. Policies use `get_effective_owner_id()` to allow both the owner and their team members access.
- **Grants on all tables**: Every table has explicit `GRANT` statements for `authenticated`, `service_role`, and `anon` roles (see the top of this file).
- **Role-based permissions**: Roles define which nav items are visible; custom per-member permissions in `salon_members.permissions` can override defaults.
- **Module-level access control**: `profiles.enabled_modules` (JSONB array) stores which features a salon can access. Enforced in `Sidebar.tsx` (hides nav items) and `PermissionGuard.tsx` (redirects with toast). Applies to owners AND their sub-users. Managed by Snipforce admin via the admin panel.
- **Brand color**: `profiles.salon_primary_color` (hex string). Applied via `BrandColorApplier` client component which sets `--primary` CSS variable on `document.documentElement`. Settings page applies preview in real-time via `useEffect`.
- **No discount caps**: Maximum discount limits have been removed from settings and enforcement. Discounts are freely applicable.
- **Memberships module**: `profiles.enabled_modules` now includes `memberships` key. Disabled by default for existing accounts (admin enables per salon). New accounts have it enabled by default.
- **PermissionGuard silent redirect**: On initial page load (e.g., sub-user lands on /dashboard), the guard redirects silently without showing a toast. Toast only fires on subsequent navigations to restricted pages, preventing spurious "Access denied" errors at login.
- **Busy hours heatmap**: Extended to 8AM–10PM (was 7AM–8PM), now includes walk-in data (via `created_at` timestamp) in addition to appointments. Uses `get_effective_owner_id()` for branch filtering.
- **Server vs client Supabase**: `lib/supabase/client.ts` for browser, `lib/supabase/server.ts` for server components/actions, `lib/supabase/admin.ts` for privileged operations using SERVICE_ROLE_KEY.
- **Revenue aggregation**: Dashboard and P&L aggregate from three sources: `appointments.total_amount` + `walk_ins.total` + `membership_transactions.amount` (where type='payment'). Membership revenue shown separately in reports.
- **Phone as universal identifier**: Phone number is the primary client lookup key across walk-in POS, appointments dialog, memberships assign dialogs, and client profiles. Debounced auto-lookup (500ms) queries client history, loyalty points, and active memberships on phone entry.
- **Membership redemption in walk-in**: Service-based memberships decrement `services_remaining` JSONB and create a `membership_transactions` record (type='service_redemption'). Balance-based memberships deduct from `client_memberships.balance`. Package redemptions only decrement `client_packages.services_remaining` (no transaction record, since `membership_id` is NOT NULL on membership_transactions).
- **Discount section collapsed by default**: In walk-in POS, discount and loyalty sections collapsed by default; expand via Tag icon click to keep the UI clean.
- **Dashboard two-phase loading**: (1) Static load on mount: profile, branches, low stock, 12-month trend, today's appts, expiring memberships, avg rating, birthday clients. (2) Period load on every filter change: appointments, walk-ins, expenses, membership_tx, walk_in_services, loyalty_redeemed for current + previous period. All queries run in `Promise.all`.
- **Dashboard period-accurate data**: Every filter (Today/Week/Month/PrevMonth/Custom) triggers a fresh Supabase fetch for that exact date range. Appointments filtered by `appointment_date >= from AND <= to`. Walk-ins and membership_tx filtered by `created_at >= from+T00:00:00 AND <= to+T23:59:59`. No more stale cached month data.
- **Dashboard % change tiles**: Total Revenue, Appointments, Walk-Ins each show % change vs previous period (green/red arrow). Previous period: Today→Yesterday, Week→LastWeek, Month→LastMonth, PrevMonth→2MonthsAgo, Custom→same duration immediately before.
- **Dashboard service popularity**: Uses `walk_in_services` join table for accurate multi-service walk-in counts, not single-service FK. Combined with appointment service data.
- **Dashboard expiring soon**: Queries `client_memberships` (next_billing_date within 7 days) and `client_packages` (expiry_date within 7 days) with status=active.
- **PermissionGuard MODULE_PATH_MAP**: Only optional modules gated (memberships, expenses, reports, inventory, payroll, attendance). Core modules (appointments, staff, services, clients, calendar, walkin) are NOT in the map — they pass isModuleEnabled regardless of enabled_modules array.
- **Dashboard welcome message**: Header shows "Welcome, [Salon Name]! 👋" with current date and live time.
- **Service quantity in walk-in POS**: Walk-in cart uses `serviceQuantities: Record<string, number>` instead of a flat array of IDs. The `+` button on service cards increments quantity; cart shows quantity controls (+ / - buttons per item). Min quantity is 1 (X button removes entirely). `selectedServiceIds` is a derived useMemo that expands quantities into a flat list for DB insertion.
- **Branch mandatory (walk-in)**: Walk-in POS fetches branches; shows branch selector when salon has >1 branch; blocks order completion without branch selection; auto-selects silently when only 1 branch.
- **Branch mandatory (appointments)**: Appointments form validates branch_id when salon has >1 branch; auto-assigns single branch on openCreate.
- **walk_ins.branch_id**: Walk-in POS now saves branch_id on every transaction (was previously not sent).
- **Calendar Staff View**: Third view mode alongside Day/Week. Shows one column per staff member for the current day. Each column header has staff name + appointment count badge. Unassigned appointments get their own column. Grid runs 8AM–10PM. Staff filter dropdown hidden in this mode (columns already segregate by staff).
- **Team branch assignment**: `salon_members.branch_id` stores optional assigned branch. Set via dropdown in Add/Edit team member dialogs. Displayed as a blue badge in the team list. Optional — if null, sub-user sees all branches.
- **Landing page**: Completely revamped to light-themed design (white/rose) matching Linear/Stripe aesthetic. Sections: Navbar, Hero (with dashboard mockup), Social proof marquee, Features (interactive tabs), How It Works, Feature Checklist, Pricing, Testimonials, CTA banner, Footer, Demo Request Modal. No dark theme on landing page.

## 8. FOLDER STRUCTURE

```
salon-saas/
├── app/                            # Next.js App Router root
│   ├── (auth)/                     # Auth pages (login, signup, reset-password)
│   ├── (dashboard)/                # Protected dashboard — all main features
│   │   ├── appointments/           # Booking management
│   │   ├── attendance/             # Staff attendance
│   │   ├── branches/               # Multi-location management
│   │   ├── calendar/               # Calendar view
│   │   ├── clients/                # Client list + [name] detail page
│   │   ├── dashboard/              # Analytics dashboard
│   │   ├── expenses/               # Expense tracking
│   │   ├── export/                 # Data export
│   │   ├── inventory/              # Stock management
│   │   ├── onboarding/             # First-time setup flow
│   │   ├── payroll/                # Payroll calculation
│   │   ├── reports/pnl/            # P&L financial reports
│   │   ├── reviews/                # Customer feedback
│   │   ├── services/               # Service & deal management
│   │   ├── settings/               # Salon settings + audit log
│   │   ├── staff/                  # Staff directory + performance
│   │   ├── team/                   # Team member management + server actions
│   │   ├── memberships/            # Memberships & Packages management
│   │   └── walkin/                 # Walk-in POS
│   ├── admin/                      # Super-admin panel (email-gated)
│   ├── api/
│   │   ├── invite/                 # POST — send team member email invite
│   │   └── leads/                  # POST — save landing page lead
│   ├── auth/
│   │   ├── callback/               # Supabase OAuth callback
│   │   └── signout/                # Sign out route
│   ├── suspended/                  # Subscription suspended page
│   ├── layout.tsx                  # Root layout (providers, fonts)
│   ├── page.tsx                    # Public landing page
│   └── globals.css                 # Global Tailwind styles
│
├── components/
│   ├── ui/                         # shadcn/ui primitives
│   ├── Sidebar.tsx                 # Navigation sidebar (role-aware, module-filtered)
│   ├── RoleContext.tsx             # Context: current user role, ownerId, permissions, enabledModules
│   ├── PermissionGuard.tsx         # Client-side route + module permission enforcement
│   ├── BrandColorApplier.tsx       # Injects --primary CSS variable from salon_primary_color
│   ├── FeedbackModal.tsx           # Collect appointment feedback
│   ├── InvoiceModal.tsx            # PDF receipt/invoice generation
│   ├── FloatingWalkIn.tsx          # Floating walk-in shortcut button
│   ├── NotificationBell.tsx        # Notification indicator
│   ├── AccountBanner.tsx           # Trial countdown / payment-failed banner
│   ├── brand/                      # SnipForce Logo, AuthCard
│   └── marketing/                  # Website header, footer, ProductPreview mockups, LeadForm
│
├── hooks/
│   └── useCurrency.ts              # Format amounts with salon currency symbol
│
├── lib/
│   ├── supabase/
│   │   ├── client.ts               # Browser Supabase client
│   │   ├── server.ts               # Server-side Supabase client
│   │   └── admin.ts                # Admin client (SERVICE_ROLE_KEY)
│   ├── types.ts                    # All TypeScript interfaces
│   ├── roles.ts                    # Role definitions, nav permissions, RBAC
│   └── utils.ts                    # cn() Tailwind merge utility
│
├── supabase/
│   ├── migrations/                 # Versioned SQL migration files
│   ├── schema.sql                  # Full consolidated schema
│   ├── grant_all_tables.sql        # One-time grant script for existing tables
│   └── migration_v*.sql            # Legacy migration files
│
├── middleware.ts                   # Auth guard + subscription check + admin gate
├── next.config.ts                  # Next.js config
├── tsconfig.json                   # TypeScript strict config, @/* alias
├── components.json                 # shadcn/ui configuration
└── package.json                    # Dependencies and scripts
```

## 9. HOW TO RUN LOCALLY

```bash
npm install

# Create .env.local in the project root with:
NEXT_PUBLIC_SUPABASE_URL=https://jhhvfapizghegvvkcyhg.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=<anon key from Supabase dashboard>
SUPABASE_SERVICE_ROLE_KEY=<service role key from Supabase dashboard>
NEXT_PUBLIC_SITE_URL=http://localhost:3000
NEXT_PUBLIC_ADMIN_EMAIL=usmannasir451@gmail.com

npm run dev
# App runs at http://localhost:3000
```

## 10. COMMON COMMANDS

```bash
npm run dev       # Start development server
npm run build     # Production build
npm run start     # Start production server
npm run lint      # ESLint check
```

### Git workflow
```bash
git add <files>
git commit -m "description of change"
git push origin main
# Vercel auto-deploys on push to main
```

### Working with Claude Code
- Claude Code CLI is used for development assistance
- CLAUDE.md (this file) and AGENTS.md are loaded automatically as context
- When adding new DB tables, always include the three GRANT statements (see top of this file)

## 11. KNOWN ISSUES & THINGS TO WATCH

- **Supabase free tier**: The Supabase project pauses after ~1 week of inactivity. Wake it up by visiting the Supabase dashboard or making an API call.
- **Grant all tables**: When adding any new database table, you MUST include the three GRANT statements in the same migration file (see top of this file). Existing tables are covered by `supabase/grant_all_tables.sql` — new ones are not.
- **service_role key in server only**: `SUPABASE_SERVICE_ROLE_KEY` must never be exposed to the browser. Only use it in API routes (`app/api/`) or server actions.
- **RLS + team member access**: All queries use `get_effective_owner_id()` — do not hardcode user IDs. Team members must resolve through the owner chain.
- **Historical pricing**: Never update `total_amount` on completed appointments or walk-ins. It is intentionally frozen at transaction time.
- **Currency symbols**: Do not hardcode currency symbols (e.g., `$` or `PKR`). Always use the `useCurrency` hook.
- **Role permission changes**: If adding a new page/feature, update `lib/roles.ts` to include the route in the appropriate role's nav array.
- **next-themes dark mode**: Components must use `dark:` Tailwind classes for dark mode support — do not use inline style toggles.
- **Recharts Tooltip formatter type**: Do not annotate the `formatter` callback param as `(v: number)` — Recharts types it as `ValueType` (string | number). Use `(v) => formatAmount(Number(v))` instead. Same applies to `Pie label` prop: cast to `(props: any)` when accessing custom data fields not in `PieLabelRenderProps`.


---

## 12. NOVEMBER 2026 RELEASE — SaaS LAUNCH (read this first)

Full setup steps: `SETUP.md`. Audit + roadmap: `docs/AUDIT_AND_ROADMAP.md`.

### Migration
`supabase/migrations/20261128_saas_foundation.sql` (idempotent). Adds: plans, plan_prices, subscriptions, billing_invoices, billing_events, support_tickets, support_messages; profile columns (billing_mode, plan_id, trial_ends_at, onboarding_completed_at, business_type, country, locale, date_format, time_format, week_starts_on, tax_inclusive, tax_label, last_active_at, signup_source); walk_ins.tax_amount; leads columns (email, kind, business_type, country, staff_count, preferred_time).
Functions: `is_service_role()`, `get_account_access()`, `touch_last_active()`, `find_auth_user_id_by_email()` (service role only), `admin_business_usage()` (service role only), `appointment_conflicts()`.

### Security model (DO NOT REGRESS)
- **Protected profile columns**: trigger `protect_profile_columns` silently reverts client edits to subscription_status, billing_mode, plan_id, trial_ends_at, max_branches, max_staff, enabled_modules, email. Only the service role (server code, Stripe webhook, admin) may change them.
- **salon_members**: trigger stops clients setting/changing `member_user_id`, `owner_id`, `email`. Linking a login is server-only (`createTeamMember` uses the admin client after checking the email isn't another business's account).
- **Limits** enforced in DB: `enforce_branch_limit`, `enforce_staff_limit` (active staff only).
- **No plaintext passwords** anywhere. `last_set_password` columns are always NULL.
- **Every admin server action** starts with `getAdminUser()` (`lib/auth/admin.ts`, env `ADMIN_EMAILS`). Never add an admin action without it.
- `resetTeamMemberPassword` resolves the login from the owner's own salon_members row — never trust ids from the browser.
- Role/module gating for team members is still client-side (PermissionGuard); RLS isolates businesses but not roles within a business. See roadmap.

### Billing (`lib/billing/*`)
- Plans/prices are DB rows, edited in /admin → Plans & pricing. `ensureStripePrice()` lazily creates Stripe products/prices and stores `stripe_price_id`; changing an amount clears it so a new Stripe price is made (existing subscribers keep theirs).
- `/api/billing/checkout` (owner only; carries remaining trial to Stripe), `/api/billing/portal`, `/api/stripe/webhook` (idempotent via billing_events).
- `syncSubscription()` is the single place Stripe state → subscriptions row + profile entitlements.
- Access rules: `lib/billing/access.ts` `accessState()`; middleware uses `get_account_access()` so team members inherit the owner's state. manual accounts → old active/suspended behaviour.

### Support & leads
- `lib/support.ts`: createTicket, replyToTicket, ingestInboundEmail ([SF-n] subject tags thread replies; own mail/bounces ignored).
- `/api/support/inbound` = Resend `email.received` webhook (Svix-verified, body fetched from Resend API).
- `/api/support/tickets` (+ `/[id]/messages`) for in-app requests; customer UI at `/support`.
- `/api/leads` handles demo + contact forms (server insert, emails sales + requester). Anonymous inserts into `leads` are no longer allowed.
- Email: `lib/email.ts` (Resend REST, `RESEND_API_KEY`).

### Admin (`/admin`)
`AdminShell.tsx`: Overview (MRR/ARR/churn/revenue, businesses, usage, adoption, needs-attention), Businesses (usage table + embedded legacy `AdminDashboard` for create/modules/limits/reset/delete), Revenue (subscriptions, payments), Leads & demos, Support (thread, reply, internal notes, status/priority, response-time stats), Plans & pricing. Actions in `actions.ts` + `control-actions.ts`.

### Website (`app/(marketing)/`)
Home, /product, /features/[slug] (10 pages), /industries + 7 pages, /pricing (DB-driven, `revalidate = 300`), /about, /contact, /demo, /legal/privacy, /legal/terms. Copy lives in `lib/marketing/content.ts` — **only describe features that exist**. Brand tokens `--color-sf-*` in globals.css (marketing/auth/admin); the app keeps `--primary` for salon white-labelling. Fonts self-hosted via @fontsource (Inter + Manrope).

### Product fixes in this release
- Double-booking warning (appointments + calendar) via `appointment_conflicts()` / `lib/appointments.ts`.
- POS adds tax at checkout; `walk_ins.total` = amount collected, `tax_amount` stored; receipts no longer add tax twice and show correct decimals.
- `useCurrency` uses Intl (any ISO currency, cached fetch). Settings lists every IANA time zone / ISO currency.
- Canonical URL bug fixed (every page previously pointed at the homepage).

### Tests
`npm test` → `tests/logic.test.ts` (29 tests). DB policy tests were run against a local Postgres replica (see docs/AUDIT_AND_ROADMAP.md).

---

## 13. ONLINE BOOKING (29 Nov 2026)

Migration: `supabase/migrations/20261129_online_booking.sql` (run after 20261128_saas_foundation.sql).

- **Settings** live on `profiles.booking_*` (enabled, slug, auto_confirm, lead_minutes, max_days, slot_minutes, require_email, note). Owner UI: `/settings/booking` (also linked from Settings + sidebar).
- **Opening hours**: `business_hours` (owner_id, branch_id nullable = default for all locations, weekday 0=Sun, opens, closes). A location with its own rows uses those; a weekday with no row is closed. Existing businesses were seeded Mon–Sat 10:00–19:00.
- `services.online_bookable`, `staff.online_bookable`; `appointments.source` ('staff' | 'online'), `appointments.client_email`.
- **Public RPCs** (SECURITY DEFINER, granted to anon): `booking_page(slug)`, `booking_slots(slug, branch, service_ids[], staff|null, date)`, `booking_create(...)`. They check `booking_enabled` + `account_is_active()` (trial/subscription) and never expose other clients' data. Internal helpers (`booking_owner`, `account_is_active`) are not callable by anon.
- `booking_create` takes `pg_advisory_xact_lock` per business+day and re-checks the slot inside the lock → no double booking under concurrency. Limits: 3 upcoming online bookings per phone per business, 40 online bookings per business per hour. Errors are codes (SLOT_TAKEN, TOO_MANY_BOOKINGS, INVALID_PHONE…) mapped to friendly text in `lib/booking.ts`.
- It also adds the client to `clients` (by phone) and writes a `notifications` row (type `new_appointment`).
- **Public page**: `/book/[slug]` (`app/book/[slug]/BookingFlow.tsx`), salon-branded, mobile-first: location → services → staff/anyone → date strip + slots → details → confirmation + .ics. Auto-skips an empty first day.
- `/api/book` calls `booking_create` then emails the client (if email) and the owner (Resend).
- Appointments list shows a "Booked online" tag and a mobile Confirm button for pending bookings.
- Slot rules: slots are generated in minutes from opening time (no midnight wrap), the whole service must end by closing, minimum notice computed in the salon's time zone, "anyone" assigns the least-busy bookable staff member.
- Tests: `tests/logic.test.ts` (booking helpers) + local Postgres suite (27 cases + concurrency race).


## 14. REMINDERS (29 Nov 2026)

Migration `20261129b_reminders.sql`: `profiles.reminders_enabled` (default true), `profiles.reminder_hours_before` (2/4/12/24/48, default 24), `appointments.reminder_sent_at`.
- `claim_due_reminders(limit)` (service role only) selects pending/confirmed appointments starting between now+30min and now+reminder_hours_before **in the salon time zone**, booked before that window opened, for active accounts with reminders on, with a client email (appointment.client_email or clients.email matched by phone digits) — and marks them sent in the same statement with FOR UPDATE SKIP LOCKED (no double sends across overlapping runs).
- `/api/cron/reminders` (Bearer `CRON_SECRET`, timing-safe compare) sends via `lib/reminders.ts`; failed sends get `reminder_sent_at` reset → retried next run. Scheduled by Supabase pg_cron + pg_net every 15 min (SETUP.md §7). Do NOT add a Vercel cron more frequent than daily (Hobby plan rejects it).
- `/api/appointments/confirmed` emails the client when a pending appointment is confirmed (called from the appointments page Confirm action; RLS-scoped).
- `sendEmail({ fromName })` sends as `"Salon Name" <EMAIL_FROM address>` with reply-to the salon's email.
- Tests: 4 cron-auth unit tests in tests/logic.test.ts; DB suite (due/late/not-yet/too-soon/cancelled/profile-email/no-email/disabled/idempotent/concurrent) and an end-to-end run with simulated Resend incl. retry.

## 15. CALENDAR v2 (29 Nov 2026)

Migration `20261129c_calendar.sql`:
- `appointments.duration_override` (5–720 min) — set by resizing on the calendar; cleared by the appointments page when services change. `appointment_duration_min()` = override → sum of appointment_services → main service → 30. `lib/calendar.ts#apptDuration` mirrors it.
- `staff_hours(owner_id, staff_id, weekday, starts, ends)` unique (staff_id, weekday). A staff member with NO rows follows business_hours; with rows, a weekday without a row is a day off. Team reads; only the owner writes.
- `blocked_times(owner_id, staff_id null=everyone, branch_id null=all locations, block_date, starts, ends, reason)`; all-day = 00:00–23:59. Any team member can manage (RLS checks staff/branch belong to the owner).
- `appointment_conflicts()` now uses the duration function and returns time off as rows named "Time off: <reason>". `booking_slots()` (and therefore `booking_create`) respects staff hours and blocked times.
- DB tests: /home/claude/dbtest/test_calendar.sql style (C1–C20: hours, day off, blocks, all-day, override, RLS cross-tenant).

UI: `app/(dashboard)/calendar/page.tsx` + `components/calendar/` (types, dialogs). Day view = one column per staff (+ Unassigned), week = days with side-by-side lanes (`layoutLanes`), month = chips. Mouse/pen drag moves (day view can change staff; week view changes day) and bottom-edge drag resizes, snapped to 15 min, with conflict confirm, optimistic update, revert on error and an Undo toast. Touch = tap only. Completed/paid bookings can't be dragged. Empty-slot click → `/appointments?new=1&date=&time=&staff=&branch=`; "Edit details" → `/appointments?edit=<id>` (appointments page handles both, then clears the URL). Times/dates use the salon time zone (`nowInZone`) and ISO strings — never the browser's local date. Preferences (view, hide cancelled) in localStorage.

## 16. DESIGN SYSTEM (29 Nov 2026 — premium UI overhaul)

One fixed SnipForce identity in the app, marketing site and emails. (Since 1 Jan 2027 the public booking page is white-label again — see §44.) The old brand-colour setting stays removed: `BrandColorApplier` and the Settings "Brand Color" card were removed (the `profiles.salon_primary_color` column is simply unused; logos still work).
- Palette (globals.css): navy chrome `#1f1d4f`, indigo primary `#3c3591` (`--primary`), berry accent `#b4246e` (Button `variant="accent"`, top-bar "New"), pastels for calendar blocks (`SERVICE_PALETTE` in components/calendar/types.ts, colour chosen per service id), soft pink→lavender→periwinkle gradients (`.sf-gradient`, `--sf-gradient`).
- Tailwind's gray/slate/zinc, blue/indigo/violet/sky, purple, pink/rose/fuchsia and green/emerald scales are REMAPPED in `@theme` so every existing page picks up the palette without per-page edits. Use those utilities normally; don't hardcode old hexes (#f43f5e, #3b82f6…). Chart colours: `#5b50c4` main series, `#cc4486`, `#9a83e0`, `#5f9bdc`, `#f0a35e`, `#3fb187`.
- Shell: `components/Sidebar.tsx` (navy, grouped nav: Front desk / Clients / Catalog / Team / Business / Account; exports `visibleNavItems`, `isActivePath`, `allNavItems`) + `components/Topbar.tsx` (breadcrumb, Ctrl/⌘K command palette that also searches clients by name/phone, dark-mode toggle, help, notifications, "New" menu). Main content has `pt-14` and `lg:pl-[248px]`; full-height screens use `h-[calc(100dvh-3.5rem)]`.
- Global page polish lives in `.sf-app` / `.sf-main` rules: page h1 + leading icon becomes an icon chip, table header style, skeleton (`.sf-skeleton`), entrance animation, dark-mode overrides for tinted -50/-100 surfaces.
- shadcn primitives restyled (button h-9/rounded-[10px]/shadows, card rounded-2xl + `shadow-sf-card`, inputs h-9 with soft focus ring, dialog rounded-2xl with blurred navy overlay, select/dropdown popovers `shadow-sf-pop`).
- Calendar appointment details open as a right-side panel (Mangomint-style) instead of a centred modal.
- Auth pages: split layout with navy marketing panel. Booking page: gradient header, fixed brand colour.
- Visual QA harness (not in repo): local mock Supabase (/home/claude/mockpg/rest.py) + demo data (/home/claude/dbtest/demo_fixture.sql) + Playwright screenshots with a fake session cookie.

## 17. CLIENTS, INVENTORY, MEMBERSHIPS & EXPENSES (29 Nov 2026)

Migration `20261129d_clients_inventory_memberships.sql`:
- **Phone = client identity.** `phone_key(text)` = digits only, last 10 digits ("0300 1234567" = "+92 300 1234567"). Indexed on clients / appointments / walk_ins. The old `clients_user_id_name_key` (unique name per salon) is dropped — two clients can share a name.
- `client_directory()` (one row per phone: visits, spend, avg ticket, avg gap, first/last visit, no-shows, upcoming, favourite service, membership/package, loyalty) and `client_profile(key)` (summary + history + upcoming + top services + preferred staff + memberships/packages + reviews) compute everything in SQL. A visit = a checkout, or a completed/paid appointment not settled by a checkout. `walk_ins.appointment_id` links an appointment checkout to its sale so it is never counted twice.
- `client_save_details()` saves name/email/birthday/notes (creates the client row if only bookings existed). `client_lookup(phone)` is what checkout uses to find the client, loyalty, memberships and packages whatever format the number was typed in.
- Segments are computed in `lib/clients.ts#segmentsFor` (new, regulars, VIP = top 10% of returning clients by spend, at risk = overdue vs their own visit rhythm, lapsed 90+, didn't return, booked, members, birthdays, no-show risk, not visited yet) plus filters for "no visit in 30/60/90 days" and "usually books <service>". CSV export.
- Profile page: `app/(dashboard)/clients/[name]/page.tsx` — the route param is now the phone key (old name links still resolve via search).
- **Inventory:** `adjust_stock(item, kind, delta, set_to, note)` is the only way stock changes (kinds: received, used, sold, damaged, count; owners/managers only); every change writes `stock_adjustments` with `kind` and `quantity_after`. `service_products` links a service to products with an amount per service; trigger `trg_consume_service_products` deducts them when a checkout line is inserted (`walk_in_services`). Receiving stock can record the purchase in Expenses (category `inventory`).
- **Memberships:** `renew_membership(id, amount)` records the payment, refills included services (or tops up prepaid credit) and moves the renewal date one period. Package sales are recorded as revenue in `membership_transactions` (`client_package_id`). Plan types are shown as "Includes services" / "Prepaid credit". Members' `discount_percentage` is applied automatically at checkout (`discount_reason = 'membership'`).
- **Expenses:** fixed category check removed (custom categories save), `payment_method`, `recurring_source_id`. Recurring ("repeats every month") bills not yet recorded for the month show as one-click reminders. Expenses added by team members start as `pending` and the owner approves them.
- walk_ins `payment_method` and `discount_reason` checks relaxed (salon-configured methods; 'membership').
- No more Pakistan-only assumptions: WhatsApp links use the salon's country code (`hooks/usePhonePrefix.ts`, `lib/clients#whatsappUrl`); phone placeholder is generic.
- Tests: 59 unit tests; DB tests /home/claude/dbtest/test_clients.sql (cross-tenant isolation, lookup formats, stock rules); browser E2E /home/claude/shots/e2e.py + e2e2.py (19 checks: segments, search, profile notes, receive stock → expense, monthly bills, renewal, member discount, automatic stock use, appointment checkout counted once).


## 18. USERS & ROLES, LOCATION ACCESS, RETAIL, ACCOUNTING (29 Nov 2026)
Migration: `supabase/migrations/20261129e_roles_branches_retail_accounting.sql` (run after 20261129d; idempotent).
- **Staff vs users.** `staff` = people who do services (booking, commission, performance; no login). `salon_members` = logins. A login may link to a staff profile (`staff_id`), required only for "own appointments" roles.
- **Custom roles.** `team_roles(owner_id, name, permissions text[], appointment_scope 'all'|'own', can_delete)`. `salon_members.role_id` + `branch_ids uuid[]` (null = all locations). Trigger `sync_member_role` copies the role's permissions onto the member and derives the legacy `role` column via `role_level()` (own → `staff`, can_delete → `manager`, else `receptionist`) so every older RLS policy / UI check keeps working. `propagate_role_change` pushes role edits to all its users. `ensure_default_roles()` seeds Manager / Receptionist / Cashier / Stylist; existing members were converted once by the migration. **Root cause of the old cashier bugs:** the Team page saved every login as role `staff`, which meant "own appointments only" and blocked review inserts.
- **Location isolation.** `can_access_branch(branch)` / `my_branch_ids()`; RESTRICTIVE "Branch access" policies on appointments, walk_ins, expenses. Rows with no branch stay visible (older single-location data). UI filters branch pickers by `ctx.branchIds` and auto-selects when a user has one location (POS, appointments, calendar, expenses, dashboard, reports). Clients, staff and inventory are shared business-wide by design.
- **Retail.** `inventory_items.selling_price`, `sell_in_pos`. `walk_in_products` lines; trigger `sell_product_line` prices/costs each line from the item and deducts stock (`stock_adjustments.kind='sold'`, `unit_cost`). `walk_ins.service_total` / `product_total`. Service consumption and retail share one stock pool.
- **Costing.** Weighted-average cost on `adjust_stock(...,'received', ..., p_unit_cost)`; every movement stores `unit_cost`.
- **Refunds.** `walk_ins.payment_status='refunded'`, `refund_sale(id, reason, restock)` (owner/manager): restocks products, reverses loyalty earned. Full refunds only.
- **Reports.** `sales_report(from,to,branch)` (paid only, net of discounts, ex tax; legacy paid appointments without a checkout counted once) and `pnl_report(from,to,branch)`: revenue − COGS (service use + products sold + salon use) − write-offs − approved expenses (category `inventory` excluded: stock purchases are an asset) − payroll (all-locations only). Pages: `/reports/sales`, `/reports/pnl` (shared `components/reports/ReportFilters.tsx`). Dashboard revenue reconciles the same way (`reconcile()` in dashboard page: appointments already checked out count via their sale; refunded sales excluded) and its net-profit card uses `pnl_report`.
- **Commission.** Payroll and Performance use `service_total` (retail earns no commission), skip refunded sales and skip appointments already counted through a linked checkout.
- **Expenses.** Team-entered expenses are forced to `pending` (trigger `expense_approval_default`, only when a signed-in non-owner inserts); inserting needs the Expenses page, editing/deleting needs manager.
- Tests: `/home/claude/dbtest/test_roles.sql` (R1–R12), `test_accounting.sql` (A1–A9), Playwright `e2e3.py` (25 checks incl. cashier login).

## 19. BILLING v2 (29 Nov 2026)
Migration `20261129f_billing_trial_addons.sql` (after e). Tests: `tests/logic.test.ts` (quote/recommend/access/sync), Playwright `e2e4.py` (54 checks, prod build + fake Stripe `/home/claude/mockpg/stripe_mock.py` on :12111 via `STRIPE_API_HOST`; mock REST treats Bearer `svc.test.key` as service role).
- **Navigation bug root cause:** Next <Link> prefetches during onboarding got middleware redirects to /onboarding, which the client router cached and replayed after setup. Middleware now answers *prefetch* requests that would redirect with an uncached 204; onboarding finish uses a full page load; sidebar shows a "finish setup" panel (setupMode) until onboarding is done. Blocked team members go to /suspended (no /billing loop).
- **Trial:** card required. Signup (Stripe configured) → profile `incomplete` → /billing → Checkout with `payment_method_collection: 'always'`, `trial_period_days = plan.trial_days` (7), `trial_settings.end_behavior.missing_payment_method = cancel`. One trial per business (`subscriptions.trial_used`). Legacy no-card trials carry remaining days. After checkout success, billing page redirects to /onboarding when setup isn't done. `trial_will_end` email with amount/date. `accessState` gives card trials 2 days' grace past trial end while Stripe converts.
- **Pricing model:** `plans.extra_staff_allowed`, `contact_sales`, `recommend_min_branches/staff`; `plan_prices.kind` adds `extra_staff`. `quote()` / `recommend()` in lib/billing/plans.ts are the single source for pricing page calculator, billing page, checkout and change API. Staff limit = plan.max_staff + extra_staff (pooled across locations); logins unlimited.
- **Changes:** `/api/billing/change` (preview + apply). Trial → proration none; increase or interval change → `always_invoice` + `pending_if_incomplete` (declined card = no change); decrease → `create_prorations` (credit). Usage must fit. Portal config created via API (`billing_config` table): no plan switching in portal.
- **Sync safety:** webhook re-retrieves subscriptions (out-of-order safe); stale events for an old sub ignored; a second live sub is cancelled + refunded (`cancelDuplicate`); open checkout sessions expired before creating a new one; sync throws on DB errors (webhook 500 → Stripe retries); `/api/cron/billing-sync` daily reconcile. Status `unpaid` added to profiles check constraint (was silently failing before).

## 20. INSIGHTS, STAFF & PAYROLL RULES, PRICING LAYERS, BRANDING (30 Nov 2026)
Migration `20261130_insights_staff_pricing.sql` (after f; idempotent). Tests: `tests/logic.test.ts` (pricing, payroll, insights), `/home/claude/dbtest/test_growth.sql` (G1–G19) + `test_accounting.sql` A10, Playwright `/home/claude/shots/e2e5.py` (31 checks).
- **Business insights:** `insights_facts(from,to,branch)` (owner or reports_pnl) + current/previous `pnl_report` → `lib/insights.ts` deterministic rules (every finding quotes its numbers; silent with < 5 sales/appointments). Page `/reports/insights` (sidebar "Insights", same access as P&L). Dashboard tile "Business insights" shows top 3 for last 30 days, falls back to the old client-side checks if the RPC is missing/denied. Optional AI summary `/api/insights/summary` — off unless `ANTHROPIC_API_KEY` (model `INSIGHTS_AI_MODEL`, default claude-haiku-5-5); server recomputes findings with the user's own session; model only sees those.
- **Currency:** no `$` icons in the app (DollarSign → Receipt/Wallet/Coins/Hourglass). Salary input shows the salon currency code. POS/payroll/appointments use `formatMoney` (keeps cents). Marketing previews keep USD on purpose; invoice PDF keeps "CODE 1,234" for font safety.
- **Non-service staff:** `staff.provides_services` (default true). False = front desk/admin: not in booking_page/booking_slots, calendar, POS, appointment form, performance, booking settings; still in attendance, payroll, reports. Staff limit trigger and billing counts (`lib/staff-count.ts`) count service staff only.
- **Pay rules:** `profiles.payroll_policy` (day_basis, absent, half_day, leave paid|unpaid|allowance, holiday, unmarked) → `lib/payroll.ts calculateFixedPay` (one status per date, only working days in employment, joining-date proration, capped). Default "unmarked = worked" (old code treated unmarked as absent once any attendance existed). Generate skips paid entries; `payroll_entries.deduction_breakdown`.
- **P&L basis:** `profiles.pnl_stock_basis` usage (default) | purchase; `pnl_report(..., p_basis)`. Purchase basis: inventory expenses count, COGS/write-offs zero, stock received without an expense added as `stock_received`. P&L shows "Money in & out" and a hint when stock was paid for but never received. Movement cost falls back to item cost_price. Dashboard stock tile: shelf value, used in 30 days, low count.
- **Stylist levels (optional):** `profiles.level_pricing_enabled`, `staff_levels`, `staff.level_id`, `service_level_prices`. Services → Stylist levels tab. `service_unit_price()` in SQL = `unitPrice()` in `lib/pricing.ts`. Booking shows "from" / per-stylist prices; POS + appointment form price by the chosen stylist.
- **Service options:** `service_questions` / `service_question_choices` (price_delta, duration_delta). Services card → Add options. Booking asks them (required blocks Continue), `booking_create(p_answers)` re-validates (forged ids ignored → OPTIONS_REQUIRED), saves `appointments.customizations`, `appointment_services.price/options`, duration_override. POS asks them too and saves `walk_in_services.price/options`; checkout from a booking keeps the booked price. `sales_report` uses `coalesce(ws.price, sv.price)`. Editing an appointment only rewrites its service lines when services change.
- **Branding:** `emailLayout(title, body, brand?)` — client emails (booking confirmation, reminder, confirmed) show the salon logo (https only) or name, footer "Powered by SnipForce"; sent with the salon as From name. Owner/admin emails keep SnipForce branding. Booking page logo uses object-contain.

## 21. FRONT-DESK QUICK WINS (4 Dec 2026) — migration 20261204_quick_wins.sql

- **Processing & buffer time:** `services.processing_minutes/finishing_minutes/buffer_before/buffer_after`. Busy time is computed in SQL by `timing_segments()` / `appointment_segments()` and in TS by `timingSegments()/busySegments()` in lib/calendar.ts — keep them in step. `booking_slots_core(..., p_exclude)` is internal; `booking_slots()` is the public wrapper. `appointment_conflicts()` takes optional `p_service_ids`.
- **Statuses:** `arrived`, `in_service` (+ `arrived_at`, `started_at`). Use `statusPatch()` from lib/appointment-status.ts to change status.
- **Categories:** `service_categories`; `services.category_id/description/sort`. booking_page returns `categories`.
- **Tips:** `walk_ins.tip_amount` is NOT part of `total` or revenue; per-stylist split in `walk_in_tips`; payroll shows tips separately from pay.
- **Gift cards:** `gift_cards` + `gift_card_transactions`, writes only through SECURITY DEFINER RPCs (issue/lookup/redeem/attach/reverse/void). Balance is a liability; `walk_ins.gift_card_amount` is a payment portion — sales_report subtracts it from the cash/card method and adds a `gift_card` row.
- **Manage link:** `appointments.manage_token` → public page /my-booking/[token] (RPCs `manage_booking*`, anon) + /api/my-booking/[token] (rate-limited, sends emails). Cut-off: `profiles.booking_change_hours` (null = must call).
- **Waitlist:** `waitlist_entries`; online join via `booking_waitlist_join` (max 3 open per phone); staff panel components/calendar/WaitlistPanel.tsx (calendar `?waitlist=1`). Calendar accepts `?date=YYYY-MM-DD`.
- **Demo data:** `demo_data_load()/demo_data_clear()` track rows in `demo_records`; dashboard SetupChecklist (owner only).
- Supabase query builders are lazy: never write `void supabase.from(...)` — the request is never sent. Use `await` or `.then(() => {})`.

## 22. GIFT CARD CHECKOUT & ACCOUNTING (6 Dec 2026) — migration 20261206_gift_card_checkout.sql

- **Revenue is recognised when a card is spent, never when sold.** A sale's `total` is the full value of services/products; `walk_ins.gift_card_amount` is only how part of it was paid. Gift cards sold = liability (Gift cards page "Balance still owed"), reported separately (`gift_cards_sold`) and added to "money taken" by payment method in sales_report, never to sales.
- Gift cards can be in the checkout cart (`CartGiftCard`, components/checkout/GiftCardDialogs.tsx). On payment: the service sale is saved as a walk_in, then each card is issued with `gift_card_issue(..., p_walk_in_id, p_sale_tax)`. A cart with only gift cards creates NO walk_in. A card can't be paid for with a gift card.
- Refunding a sale calls `gift_card_refund_sale(walk_in)`: unused cards bought in it are voided and get `refunded_at` (dropped from "sold"); used ones are kept and listed.
- Tax setting `profiles.gift_card_tax_at_sale` (default false). If true, tax is added when the card is sold (`gift_cards.sale_tax`) and the part of a later bill paid with THAT card isn't taxed again (`gift_card_lookup` → `taxed_at_sale`, per card, so changing the setting never double- or un-taxes old cards).
- Receipts: `paymentLines()` in components/InvoiceModal.tsx is the single source for Bill total → gift cards bought → tip → paid by gift card → Amount paid (method). The POS receipt (`ReceiptData`) and PDF both use it.
- Favicon: app/favicon.ico (Next.js serves this one first) + public/favicon-*.png, icon-192/512, app/manifest.ts, Organization JSON-LD with logo on the home page.

## 23. POS FOUNDATIONS (10 Dec 2026) — migration 20261210_pos_foundations.sql

- **Every money event at the till is a `pos_transactions` row** (kind sale | gift_card_sale | refund) with a per-salon `invoice_no` (`next_invoice_no()`, counter in `invoice_counters`; shown as INV-000123 via `formatInvoiceNo`) and one `pos_payments` line per method (`method` = the salon's payment method value, `method_type` cash/card/bank_transfer/gift_card/wallet/other via `payment_method_type()`; refunds are negative lines). Reports, shifts and receipts must read money from these lines.
- **Checkout saves through `complete_sale(p jsonb)`** (lib/checkout/sale.ts → `completeSale`): sale, lines, tips, loyalty, memberships/packages, prepaid balance, gift card redeem + new cards, payment lines, appointment completion — all or nothing, with locks so balances can't go negative. Payments must equal the amount due. Several payment methods per sale since 20261212 (see §26). `completeSaleLegacy` is the pre-update fallback only; remove it once all salons have run the migration.
- Sales written outside complete_sale (old app version, fixtures) still get a transaction via the `trg_pos_legacy_walk_in` / `trg_pos_legacy_gift_card` triggers; complete_sale sets `snipforce.complete_sale` so they skip.
- **`refund_sale` returns jsonb** and does the whole refund: stock back, loyalty earned removed and redeemed returned, gift card redemptions reversed, unused cards bought in the sale voided, refund transaction with negative lines.
- **Feature switches**: `profiles.features` jsonb; definitions + defaults in lib/features-core.ts (`FEATURES`); server reads them in the dashboard layout into the role context; client code uses `useFeatures()`; SQL uses `salon_feature(owner, key, default)`. Only list a feature there once it is fully built. Settings → Features page: app/(dashboard)/settings/features.
- Payment methods JSON items now carry `type`; new method values are slugged to `[a-z0-9_]`.
- The review request (FeedbackModal) opens after the receipt is closed, never on top of it.

## 24. DESIGN SYSTEM (10 Dec 2026 redesign)

- **Type:** one family, Instrument Sans (OFL; woff2 files in public/fonts, @font-face in globals.css), base 14.5px; tabular figures on numbers. Headings semibold, sentence case. No ALL-CAPS labels (globals.css neutralises `.uppercase` inside the app).
- **Colour:** canvas #f4f4f6, surfaces white, lines #e4e4ea, ink #16152b, primary #3c3591 (hover #2f2978), accent berry #b4246e only for the main "New" action, logo pink #f2a7c9 only for small brand marks (sidebar active bar, salon chip). No gradients, glows or glass: `sf-gradient` helpers are now flat tints.
- **Shape:** radius 8px base (cards `rounded-lg`, dialogs `rounded-xl`); cards = 1px ring #e4e4ea, no drop shadow; buttons flat (no shadows).
- **Page header:** plain h1 + one-line description; the h1's leading icon is hidden by CSS.
- **Sidebar:** solid #1b1a3f; 64px icon rail that opens to 240px over the page on hover/keyboard focus; the pin button keeps it open and moves the page (`--sf-sidebar-w`, `html[data-sidebar="pinned"]`, localStorage `sf.sidebar.pinned`, restored before first paint by the inline script in the dashboard layout). Group headers keep the same height open or closed so items never move under the pointer.
- **Loading:** `BrandLoader` / `PageLoader` (components/brand/BrandLoader.tsx) — the logo halves slide in and out; invisible for the first 300 ms. Use it for page or panel loads; keep `Loader2` only inside buttons. `app/(dashboard)/loading.tsx` covers route loads. Shimmer skeletons (`sf-skeleton`) stay for list placeholders.

## 25. ORDERS, RECEIPTS, TIPS REPORT, CLIENT EMAIL (11 Dec 2026) — migration 20261211_orders_receipts.sql

- **One receipt source:** `receipt_json(tx)` (internal) builds everything a receipt shows from `pos_transactions`/`pos_payments`/walk-in lines. Callers: `receipt_data(tx)` (signed-in, owner + branch check) and `public_receipt(token)` (anon, by `pos_transactions.receipt_token`; strips ids, notes, refund reason). Never build receipt figures in the browser.
- **Rendering:** components/receipt/ReceiptView.tsx (`ReceiptView` thermal 58/80 mm, `A4Invoice`), lib/receipt.ts (types, settings, totals/payments rows, WhatsApp text, `waNumber`). `ReceiptPanel` (preview + Print / A4 invoice / WhatsApp) is used after checkout and in Orders. Print pages: /print/receipt/[id]?paper=58|80|a4&copies&auto=1, /print/test; public: /r/[token]. Printing is through the browser print dialog (`lib/print.ts` hidden iframe); silent printing = Chrome `--kiosk-printing`. No cash-drawer or direct printer protocol (QZ Tray = optional later phase).
- **Receipt settings:** `profiles.receipt_settings` jsonb {paper, auto_print, copies, footer, show_logo}, page Settings → Printing (owner).
- **WhatsApp:** opens `wa.me/<number>?text=` with the receipt and its private link; the cashier presses Send. Never describe it as sent automatically.
- **Orders page** (/orders): `orders_list(...)` (owner, `walkin` permission or manager; branch rules apply), sums, filters, search (INV number, name, phone digits), detail with receipt + refund (owner/manager), CSV/Excel export via lib/xlsx.ts (dependency-free .xlsx writer). Access follows Checkout (`/walkin` ⇒ `/orders`).
- **Tips report** (/reports/tips): `tips_report(from, to, branch)` — owner, `reports_pnl`/`payroll` members, managers. Hidden from the menu when the tips feature is off.
- **Client email:** `profiles.client_email_mode` optional | required | off (Settings → Features → Clients). Checkout asks only when a phone is entered and the client has no email (`client_lookup` now returns `email`); add-client dialog follows the same mode; `client_email_in_use` warns about duplicates (warning only). `complete_sale` saves `client_email` only when the client has none.

## 26. SPLIT PAYMENTS AND HELD ORDERS (12 Dec 2026) — migration 20261212_split_payments_hold.sql

- **Split payments:** `complete_sale` takes several `payments` (each method once, max 6, none may be gift_card/wallet/split); they must add up to the amount due. `tendered` = cash handed over; change is worked out on the cash part only (`TENDERED_TOO_LOW` if below it). A split sale has `walk_ins.payment_method = 'split'` and `walk_ins.payment_split` = [{method, amount}]; the true record is still the `pos_payments` lines.
- Anything that groups money by method must count a split sale per method: SQL reads `pos_payments` (sales_report by_method) or shares by `payment_split` (tips_report); client code uses `lib/checkout/split.ts` (`loadSplits` + `shareByMethod`), as the Home dashboard and Reports → Payments do. Show 'split' as "Split payment".
- UI: one-tap method buttons stay for the usual case; "Split payment or work out change" opens `components/checkout/SplitPaymentDialog.tsx`. Without the 12 Dec database update a split shows `SPLIT_NEEDS_UPDATE` instead of failing oddly.
- Refunds of split sales: `refund_sale` already reverses each payment line.
- **Held orders:** `held_carts` (no direct table access) via `hold_cart(p)`, `held_carts_list()`, `take_held_cart(id)` (returns the cart and deletes it, so two tills can't open the same one), `discard_held_cart(id)`. Allowed for the owner, `walkin` members and managers, limited to the locations they can access; max 50 per salon. Carts from before today (salon time) are deleted when the list is read or a cart is held. Holding charges nothing and reserves no stock. The cart JSON is the checkout's own state (`v: 1`); resuming drops services/products that no longer exist and re-checks everything at payment. UI: `components/checkout/HeldCarts.tsx`; Hold / Held orders (n) under the order in Checkout.

## 27. CUSTOMER WALLET (13 Dec 2026) — migration 20261213_wallet.sql

- **One balance per client:** `clients.wallet_balance` (never negative). It changes only through `wallet_post()` (internal), which locks the client row and writes a `wallet_ledger` row (kind topup | spend | refund | change | adjust | migrated, signed amount, balance_after, transaction, who, note) in the same step. A trigger rejects any other change (`WALLET_DIRECT_EDIT`) and blocks deleting a client who still has money (`WALLET_NOT_EMPTY`).
- **Accounting:** wallet money is owed to the client. A top-up is a till transaction of kind `wallet_topup` (invoice number, payment lines, receipt) but not a sale; the money counts as sales when spent (payment method `wallet`, type `wallet`). Sales report shows `wallet_topped_up` and `wallet_used` for information.
- **Functions:** `wallet_topup(p)` (staff: owner, `walkin` members, managers; Wallet feature on), `wallet_adjust(client, ±amount, reason)` (owner/manager, reason required), `client_wallet(phone)` (balance + last 100 entries), `client_lookup` returns `wallet_balance`.
- **Checkout:** `complete_sale` accepts `{method: 'wallet'}` (needs a client phone; `WALLET_INSUFFICIENT` if short) and `change_to_wallet: true`, which turns the cash change into a separate `wallet_topup` transaction (`related_tx` = the sale) so the drawer stays exact. UI: wallet strip + Top up under the client fields, "Pay from wallet" when the balance covers the bill, Wallet as a method in the split dialog (limited to the balance), "Keep the change in the client's wallet" checkbox.
- **Refunds:** `refund_sale` puts the wallet part back into the wallet (`wallet_restored`).
- **Prepaid credit memberships are retired:** their balances were moved into wallets (ledger kind `migrated`, `source_id` = membership; runs once), those memberships cancelled and plans made inactive; `renew_membership` refuses them (`USE_WALLET`); the Memberships page no longer offers the type.
- **Membership revenue:** `membership_transactions.revenue` (set by trigger) decides what counts as sales: service plans and packages when sold; prepaid credit never when bought, but balance spent at checkout before the wallet (type `balance_credit`) does count. Sales report, P&L and the Home dashboard (`membershipSales` helper) use it.
- **Feature switch** `wallet` (default on). Off hides top-up and paying, but a client's balance always stays visible (profile card, checkout strip) because it is money owed.
- Components: `components/wallet/TopUpDialog.tsx`, `components/wallet/WalletCard.tsx` (client profile side column).

## 28. SHIFTS AND THE CASH DRAWER (14 Dec 2026) — migration 20261214_shifts.sql

- **Model:** `shifts` (one open per location; branch_id null = salon without locations) with opening float, closing count, expected cash and difference; `shift_cash_moves` (cash_in | cash_out | tips_payout, amount > 0, reason or staff). No direct table access: everything goes through the functions below.
- **Linking:** trigger `trg_pos_tx_shift` puts every new `pos_transactions` row (sale, refund, gift card sale, wallet top-up, change kept in wallet) on the open shift of its location. With feature `shifts` on (default OFF, `shifts_on()`), a transaction with no open shift is refused: `NO_OPEN_SHIFT`.
- **Expected cash** (`shift_summary`, the one calculation used everywhere) = float + cash-type payment lines of the shift's transactions (refund lines are negative, change already excluded because lines record the cash part) + cash in − cash out − tips paid.
- **Functions:** `shift_current(branch)`, `shift_open(branch, float, note)`, `shift_cash_move(shift, kind, amount, reason, staff)`, `shift_close(shift, counted, note)`, `shift_report(id)`, `shift_list(from, to, branch)`. Staff = owner, `walkin` members, managers; reports also `reports_pnl`. Branch rules apply.
- **Blind count:** cashiers don't see the expected cash of an open shift (only owner/managers, `shift_supervisor`); everyone sees the result after closing.
- **Tips:** cash tips stay in the drawer; "Pay tips" records a `tips_payout` to a team member (the dialog suggests what they earned this shift). The report lists tips earned and paid per person.
- **UI:** /shifts (Front desk; shown only when the feature is on; starts on the location last used at the till, `localStorage sf.lastBranch`), components/shifts/* (dialogs, `ShiftReportView` for screen / 80 / 58 mm / A4), print page /print/shift/[id]?paper=80|58|a4&auto=1 (A4 → browser "Save as PDF"). Checkout shows "No shift open… Open shift" and disables payment buttons when needed; in multi-location salons it asks for the location first.

## 29. CUSTOMIZABLE HOME DASHBOARD (15 Dec 2026) — migration 20261215_dashboard_layouts.sql

- **Cards:** every Home card is a widget listed in `lib/dashboard-layout.ts` (`WIDGETS`: id, label, size, optional module). The page builds `cards[id]` (null when its module is off) and renders them in one grid (2 columns on phones, 12 on large screens) in the order of the resolved layout. Header, setup checklist, alerts and date filters stay fixed above.
- **Adding a card:** add it to `WIDGETS` (it appears at the end for everyone, shown, even where layouts are saved) and to `cards` in the page.
- **Layouts:** `dashboard_layouts` (owner_id, user_id null = salon default). `{widgets: [{id, hidden?}]}` only orders and hides; it never grants access. Resolution: own layout → salon default → standard order (`resolveLayout`, which drops unknown ids and appends new cards).
- **Functions:** `dashboard_layout_get()` → {mine, salon, can_set_salon}; `dashboard_layout_save(layout, 'me' | 'salon')` ('salon' owner only; also clears the owner's own so they follow it); `dashboard_layout_reset()`. No direct table access.
- **UI:** "Customize" on Home → `components/dashboard/CustomizeDashboard.tsx` (show/hide, move up/down; owner: Save just for me / Save as salon default; others: Save; "Use salon default" resets).

## 30. LOCATION (BRANCH) ACCESS — ONE RULE EVERYWHERE (16 Dec 2026) — migration 20261216_branch_access.sql

**The rule.** `my_branch_ids()` = the signed-in person's locations in the salon they're working in (`salon_members.branch_ids`, or the old single `branch_id`; deleted locations ignored). `null` = all: the owner, members set to "All locations", or members assigned to every location. `can_access_branch(b)` = b is one of them; **for someone limited to locations, "no location" is not allowed**. `branch_param_ok(p)` for report filters (none = all of mine). `resolve_branch(owner, b)` fills a missing location when only one is possible (the salon's only one, or the person's only one).

**Reads (tables).** Restrictive "Branch access" policies, written as `(select public.my_branch_ids()) is null or array[branch_id] <@ (select public.my_branch_ids())` so it is worked out once per query: appointments, walk_ins, expenses, pos_transactions (+ pos_payments via its transaction), gift_cards, waitlist_entries, wallet_ledger, walk_in_products and reviews (via their sale/appointment), branches (list of locations), staff (`staff.branch_ids`, null = every location; set under Staff → "Works at"), clients (`clients.branch_ids` = where they were served, kept up to date by triggers on appointments/walk_ins and filled on insert from the creator's locations), attendance and payroll_entries (via the staff member). Membership/package money (salon-wide, no location) is only for people with every location.

**Writes.** Trigger `trg_0_branch_guard` (`row_branch_guard`, arg = salon column) on appointments, walk_ins, expenses, pos_transactions, gift_cards, waitlist_entries, shifts, held_carts: fills a missing location via `resolve_branch`, rejects a location of another salon, and rejects one the writer may not use (`CHOOSE_LOCATION` / `BRANCH_NOT_ALLOWED`) — also when a security-definer function does the insert.

**Functions.** Anything security-definer that returns location data must filter rows with `can_access_branch(row.branch_id)` and check a location parameter (`branch_param_ok` / `can_access_branch`). Invoker functions (sales_report, pnl_report, client_directory, client_profile) are covered by the table rules; sales_report now also requires owner or Reports (`reports_pnl`). `client_lookup` is security-definer on purpose: checkout recognises a client by exact phone at any location (wallet, loyalty, memberships are salon-wide) but past visits come only from the person's locations.

**Roles.** Expenses need Expenses/Reports/manager; payroll needs Payroll/Reports/manager (restrictive "Module access" policies), besides page access.

**Pages.** Location pickers read `branches` and so only list the person's locations — no per-page filtering needed. `RoleContext.branchIds` comes from `my_branch_ids()`.

**Not location-bound (salon-wide by design):** services, inventory/stock, membership & package plans, settings. Don't re-run older migrations after this one: 20261129e would restore the old `can_access_branch`.

## 31. EVERY FEATURE ON EVERY PLAN (17 Dec 2026) — migration 20261217_all_features_every_plan.sql
- Plans differ only by size (max_branches, max_staff, extra locations/staff) and support. `plans.modules` is the full list on every plan and is no longer edited or applied: the Stripe webhook (`applySubscription`) and `assignManualPlan` don't touch `profiles.enabled_modules`, and `savePlan` drops `modules`.
- `profiles.enabled_modules` NULL = everything (new default). The migration nulled lists that matched a plan's list or an old default; lists an admin customised (Admin → Edit modules) are kept, so that per-salon switch still works as an exception tool.
- Solo now allows extra staff ($9/mo, copied from Studio's prices).
- /pricing: calculator removed (no `recommend` there); cards + "Included on every plan" grid (`EVERY_PLAN` in PricingTable.tsx). `recommend`/`quote` still power Plan & billing and checkout. Signup links carry only plan + months.

## 32. CHECKOUT CATEGORIES + DISCOUNT LIMITS (18 Dec 2026) — migration 20261218_checkout_discounts.sql
- Services tab at checkout shows category chips from `service_categories` (only categories with services; "Other" for the rest). A search ignores the chip.
- Manual discount limit per role: `profiles.max_discount_manager` (managers, regional managers) / `max_discount_cashier` (everyone else); owner unlimited; 0 = no discounts. `my_discount_limit(owner)`; enforced by `trg_walk_in_discount_guard` (DISCOUNT_LIMIT:<pct>, INVALID_DISCOUNT); every manual discount → audit_log action `discount`. Settings → Discounts at checkout. Checkout shows the limit, blocks over-limit/over-bill discounts, and a Discount line in the summary.

## 33. INVENTORY PER LOCATION (19 Dec 2026) — migration 20261219_inventory_locations.sql
- **The ledger rule:** every stock change is a `stock_adjustments` row; BEFORE INSERT trigger `stock_ledger_apply` picks the location (given → the sale's → `default_branch`), updates `stock_levels` (item × location), sets `quantity_after` to that location's level, depletes `stock_batches` oldest-expiry first (and never leaves batches above the shelf), and recomputes `inventory_items.quantity` = sum of locations (kept for older screens). Never update levels or `inventory_items.quantity` directly.
- New: `suppliers`, `purchases` (+`purchase_lines`, kind purchase|return), `stock_batches` (expiry), kinds transfer_out / transfer_in / returned.
- Functions: `adjust_stock(item, kind, delta, set_to, note, unit_cost, branch)` (location-aware; CHOOSE_LOCATION when ambiguous), `transfer_stock(item, from, to, qty, note)` (needs access to both locations; expiry batches travel), `record_purchase(p jsonb)` (purchase or return; weighted average cost; optional expense), `stock_report(from, to, branch)` (invoker; opening/in/out/closing per product, supplier spend, expiring). Location limits apply to levels, batches, purchases and movements ("Branch access" policies).
- UI: `app/(dashboard)/inventory/page.tsx` + `components/inventory/*` (ProductDialog, MoveDialog, PurchaseDialog, PurchasesTab, SuppliersTab, StockReportTab); helpers `lib/inventory.ts` (unit-tested). A location that never stocked a product shows "Not stocked here", not "out". Checkout shows stock at the selected location.

## 34. BUSINESS EMAILS (20 Dec 2026) — migration 20261220_notifications.sql
- Tables: `notification_settings` (owner-only), `notification_recipients` (≤10, topics daily|weekly|monthly|inventory|sales|alerts, unsubscribe_token), `notification_events` (server-only, unique per owner+dedupe_key), `report_runs` (one per salon+kind+period), `email_outbox` (unique dedupe_key; owner can read = "Recent emails").
- Events by trigger: stock crossing reorder/out (per item+location+day), shift closed (sales) + cash difference, refund, big manual discount (≥ discount_alert_pct, not the owner). Expiry events via `queue_expiry_events` (stages soon/week/expired).
- `salon_recipients(owner, topic)`: listed active recipients, or — if the salon has no list — the signup email (salon owners only; team logins have profiles too, see `is_salon_owner`).
- Job: `/api/cron/notifications` (pg_cron every 15 min) → `lib/notify/run.ts`: expiry → events → alert emails; `claim_due_reports` (salon local time ≥ report_hour; daily = yesterday, weekly = last Mon–Sun, monthly = last month, with a grace window) → `report_data(owner, from, to)` (service role; acts as the owner for pnl_report/insights_facts) → `buildReportEmail`; then `claim_outbox` / `finish_outbox` (5 tries, back-off). Emails are built by pure `lib/notify/report.ts` and `alerts.ts` (unit-tested); layout helpers moved to `lib/email-layout.ts`.
- Unsubscribe: `/unsubscribe/[token]` page (POST button) and one-click `List-Unsubscribe` → `/api/notifications/unsubscribe`. Sample report: `/api/notifications/test`.

## 35. BULK IMPORT, SPLIT TAX, REPRINT, NOTICES, SWITCH (21 Dec 2026) — migration 20261221_imports_tax_notices.sql
- **Switch:** `components/ui/switch.tsx` is the only toggle; use it everywhere (knob is absolutely positioned inside an `h-6 w-11` track).
- **Dismissible notices:** `dismissed_notices (user_id, owner_id, key)`, own rows only. `components/dashboard/useDismissed.ts` (localStorage fallback if the table is missing). Keys: `low_stock:<hash of item ids>` (comes back when the list changes), `birthdays:<yyyy-MM>` (comes back next month). Important alerts (billing, setup errors) are never dismissible.
- **Reprint:** `ReceiptPanel reprint` / `?dup=1` on `/print/receipt/[id]` marks "Duplicate copy"; read-only, never writes. From checkout → Orders (row + order details) and /orders.
- **Tax:** profiles `service_tax_enabled/rate`, `product_tax_enabled/rate` (backfilled from `tax_percentage`; trigger `profiles_tax_sync` keeps `tax_percentage` = service rate for old code). Split computed in `lib/checkout/tax.ts splitTax` (membership discount off services only; other deductions proportional). Checkout calls `complete_sale_v2` with `tax_split`; trigger `walk_in_tax_apply` stores service_tax/product_tax + rates, refuses TAX_SETTINGS_CHANGED / INVALID_TAX. Old `complete_sale` still works (rates stored, no split). `receipt_json` returns the split; `tax_report` for Reports → Sales.
- **Bulk import:** `import_services / import_staff / import_clients(p_rows jsonb, p_commit bool)` — invoker, perm-checked. Preview = same run rolled back. All-or-nothing: any error row blocks commit (IMPORT_HAS_ERRORS). Blank cell = keep. Match: services id → name; staff id → phone_key → name (no phone); clients id → phone_key → email (only when no phone). Never touches balances, history, hidden locations. Audit `bulk_import`. UI: `components/import/BulkImportDialog.tsx`, `lib/import/spec.ts` (columns, header mapping, CSV with BOM), `lib/import/xlsx-read.ts` (dependency-free .xlsx reader, stored + deflate).
- Tests: `tests/logic.test.ts` (tax + import), DB `test_tax.sql`, `test_import.sql`, browser `e2e20.py`.

## 36. LIMITS, UNITS, INVENTORY DASHBOARD, PACKAGES AT CHECKOUT, PERMISSIONS (22 Dec 2026) — migration 20261222_limits_units_roles.sql
- **Plan limits:** `enforce_staff_limit` / `enforce_branch_limit` take a per-salon advisory lock (no race). Staff limit counts active staff with `provides_services` only (front desk/admin free). `staff_limit_status()` for the Staff page. Imports take `p_skip_errors` (third arg): saves the OK rows, refuses the rest; result has `skipped`. BulkImportDialog shows "Import N OK, skip M" and a result screen.
- **Units:** `inventory_items.unit` = counting/usage unit (stock, service usage, cost per unit). `purchase_unit` + `per_purchase` = bought as (bottle = 500 g). `record_purchase` lines are per purchase unit (converted); retail sells by purchase unit (`sell_product_line` deducts qty × per); `refund_sale` restocks the same. `set_item_units(item, unit, purchase_unit, per)` converts stock/batches/history/service usage/cost with the factor (kg↔g, L↔ml, bottle→g) — `UNIT_CHANGE_UNCLEAR` otherwise. Client mirror: `lib/inventory.ts` `changeFactor`, `stockText`, `perBuy`, `buyUnit`.
- **Inventory dashboard:** `inventory_insights(from, to, branch)` (invoker; `inventory` or `reports_pnl`). `components/inventory/InsightsTab.tsx` = Inventory → Dashboard (default tab). Every block tagged Recorded / Estimate (estimates: 90-day average use, service recipes).
- **Packages at checkout:** `complete_sale` takes `new_packages: [{kind:'package'|'membership', id, price, tax}]` — price from catalogue, tax = service rate (checked: PACKAGE_PRICE_CHANGED / TAX_SETTINGS_CHANGED), client phone required, prepaid-credit plans refused (PREPAID_PLAN_NOT_AT_CHECKOUT). Creates client_packages / client_memberships + membership_transactions (`transaction_id`, `branch_id`, `sale_tax`, `tax_rate`). Package-only orders: kind `package_sale` (orders_list, public_receipt, sales_report, shift_* include it). Redemption checks: same client, active, not expired. Memberships page "Sell" → `/walkin?sell=package:<id>&phone=…`. `receipt_json.packages_sold`, `tax_report.packages`, `sales_report.packages_sold/package_sale_tax`.
- **Permissions:** catalog in `lib/permissions.ts` (page keys + actions: orders, orders_details, orders_refund, clients_edit, clients_delete, services_manage, services_delete, staff_manage, inventory_manage, memberships_manage, gift_cards, gift_cards_manage, supervise). `can(ctx, key)` for UI. DB: `has_perm`, `has_any_perm`; RESTRICTIVE policies "Permission: <cmd>" on services, categories, deals, staff, branches, plans, packages, client packages/memberships, clients, inventory, suppliers, service_products, walk_ins (update/delete owner only; select needs orders/dashboard/clients/reports/performance/staff). Functions: refund_sale (orders_refund + reason + audit 'refund'), gift_card_refund_sale/void/reverse, receipt_data (orders_details or own receipt ≤12 h), orders_list (orders), complete_sale (walkin), stock_context (inventory_manage), imports. `supervise` ⇔ legacy manager role (team_roles.can_delete kept in step by `team_role_sync`). Roles are no longer auto-created (`ensure_default_roles` is a no-op); templates in the Team page. Roles saved with marker 'v2' so the backfill never adds to them.
- Tests: `test_limits` (lim2), `test_units.sql`, `test_packages.sql`, `test_perms.sql`; unit tests for units/permissions; browser e2e21.

## 37. PURCHASE ORDERS + GRN, SERVICES PER STAFF, BOOKINGS WITH SEVERAL PEOPLE, BOOKING OPTIONS, PAGINATION (23 Dec 2026) — migration 20261223_po_staff_booking.sql
- **Purchase orders:** `purchase_orders` (number per salon, status draft|sent|partial|completed|cancelled, share_token) + `purchase_order_lines` (qty in purchase unit, agreed `unit_cost`, `received`). Writes only via `po_save(p)` (drafts, or sent with nothing received; one line per product), `po_set_status(po, send|cancel|close, reason)` (cancel only with nothing received; close = partial → completed), `po_receive(p)` (locks the PO, `client_key` makes a double submit return the first GRN, OVER_RECEIPT unless `allow_over`). A receipt **is** a `record_purchase` (same stock/average cost/batches/expense) then linked: `purchases.po_id`, `purchase_lines.po_line_id/ordered_cost`. Every delivery gets `purchases.grn_number` (trigger). Status: all lines received ≥ ordered → completed, else partial.
- Documents: `po_document` / `grn_document` (team, location limits), `public_po_document` / `public_grn_document` (token; drafts hidden; no ids). Pages `/po/[token]`, `/grn/[token]` (supplier), `/print/po/[id]`, `/print/grn/[id]`. Email: `/api/inventory/share-email` (needs inventory_manage; marks a draft sent). WhatsApp: `ShareDocDialog` (wa.me + link, like receipts). Helpers `lib/purchase-orders.ts` (unit-tested). UI: Inventory → Orders (`OrdersTab`, `PODialog`, `ReceiveDialog`, `DocViewDialog`); Purchases tab renamed **Deliveries**; restock "Reorder" starts an order.
- **Services per staff member:** `staff.all_services` (default true = does everything) + `staff_services(staff_id, service_id)`. `staff_does` / `staff_does_all`. Triggers refuse STAFF_NOT_ELIGIBLE (detail = "X doesn't do Y") on new `appointment_services` rows and when an appointment's staff changes (time moves, cancelled/completed rows untouched; existing data untouched). Client mirror `lib/staff-services.ts`. Staff page edits it (`ServicePicker`).
- **Several people in one booking:** an appointment still has ONE staff member. A booking needing different people = several appointments, back to back, sharing `appointments.group_id`. `booking_plan(slug, branch, service_ids, staff_ids[], date, extras[])` → (slot, staff_id, plan[{staff_id, service_ids, offset, duration}]): tries one person for all first, else a person per service (respects staff hours, branch_ids, busy segments, buffers). `booking_create(..., p_staff_ids, p_policy_ok)` creates one appointment per plan block. Manage link / reminders treat the group as one (cancel all; online move only for single appointments; one reminder from the earliest). Internal form: "Different team member for some services". Checkout stays one staff per sale → each part is checked out separately. `booking_slots_core` now also filters by eligibility + staff location.
- **Booking page options:** profiles `booking_show_prices`, `booking_show_durations`, `booking_staff_choice` (optional|required|hidden), `booking_policy` (must tick), `booking_notes_enabled`. Settings → Online booking → "Booking page"; services list toggles whole categories.
- **Pagination:** `components/ui/pagination.tsx` (`usePaged(items, key, resetKey)`, `Pagination`), `lib/pagination.ts`. 10/20/50, size remembered per list. Orders page pages in the database (orders_list limit/offset). Services, Deals and Staff are compact tables (no per-row scissors; category colour dot).
- **Checkout discount bug:** the order panel was a component declared inside WalkInPage (remounted on every keystroke → lost focus). It's now `renderOrderPanel()`; never declare components inside a page component.
- Tests: `test_po.sql`, `test_staffsvc.sql`; unit tests; browser `e2e22.py`.

## 38. SELF CHECK-IN + LIVE WALK-IN QUEUE, PHASE B (24 Dec 2026) — migration 20261224_queue.sql
- **Links:** `branches.slug` (trigger fills it from the name, `-2` on a clash; backfilled). Check-in page `/book/<salon slug>/<location slug>` (`main` when the salon has no locations), kiosk `?kiosk=1` (big type, no email, QR on the ticket, resets after 45 s / 90 s idle). Needs the salon's booking link on (`booking_owner`). Tracking page `/q/<token>` (public, own ticket only, polls 10 s, cancel). No messaging: customers copy/share the link themselves (`navigator.share`), kiosk shows a QR (`components/QrCode.tsx`, `qrcode-generator`, no network).
- **Tables:** `queue_settings` (owner + branch, null = salon-wide; checkin_enabled default **false**, remote_join, bookings_enabled, grace_minutes 5, missed_moves_back 3, max_missed 2, overrun_minutes 5, max_waiting 40; `queue_cfg()` = location → salon → defaults; owner writes via `queue_save_settings`). `queue_tickets` (number per location per day, `token`, status waiting|called|in_service|done|cancelled|no_show, `sort_key` = order, `preferred_staff_id` null = anyone, `staff_id` = who called/serves, `appointment_id`). Team reads via RLS (queue/appointments/calendar/walkin + branch access); **all writes through functions**. `appointments.source` now allows `'queue'`.
- **Engine `queue_sim(owner, branch, probe)`:** from now, per eligible staff member (`queue_staff_ok`: active, provides_services, location; online_bookable ignored) inside staff hours ∩ opening hours: fixed busy = today's appointments (in_service shifted to `started_at`; ≤15 min overrun → +5 min), time off, called tickets; then waiting tickets in `sort_key` order to the requested person or the earliest eligible fit (`q_fit`, fixed blocks may be overlapped by `overrun_minutes`). Returns staff states, each ticket's planned staff/start/ahead, and probe starts. `queue_busy(owner, date)` feeds that reserved time into `booking_plan` / `booking_slots_core` for **today**, so online bookings and walk-ins never get the same time. Same advisory lock key as `booking_create` (owner||date) in join/call/act.
- **Public RPCs:** `checkin_page(slug, branch)` (= booking_page + branch, queue state, `queue_staff`), `checkin_availability(slug, branch, service_ids)` (per person: wait, status now|soon|later|busy|off; `any_wait`), `queue_join(...)` (CHECKIN_OFF, CHECKIN_AT_SALON when remote off and not kiosk, QUEUE_FULL, RATE_LIMITED 30/10 min, ALREADY_IN_QUEUE one active ticket per phone per day matched by `phone_key` = last 10 digits, NO_TIME_TODAY; makes the client record), `queue_track(token)` (first name only; phase waiting|almost ≤15|next|called|…), `queue_cancel_by_token`.
- **Team RPCs:** `queue_board(branch)` (runs `queue_expire`: called past grace → back `missed_moves_back` places, `max_missed` → no_show), `queue_add`, `queue_call_next(branch, staff)` (oldest ticket for that person or "anyone" whose services they do), `queue_act(ticket, call|recall|uncall|missed|start|complete|cancel|reassign|up|down)`. `start` creates a normal appointment (status in_service, source queue, prices via `service_unit_price`, appointment_services rows) — **no revenue**; `complete` sets duration_override to the real minutes; payment = existing checkout via the `walkin_prefill` handoff (`complete_sale` completes the appointment). up/down need `queue_manage`. Every action audited (`audit_log` queue_*). `queue_guard` checks permission + branch belongs to the salon + branch access.
- **Permissions:** `queue` ("Run the walk-in queue") and `queue_manage` ("Reorder the queue"); backfill marker `q1` gave `queue` to roles with appointments/calendar/walkin and `queue_manage` to supervisors. Sidebar "Queue" (Front desk), `/queue` in middleware APP_ROUTES, ROLE_NAV and PERM_TO_HREF; `/queue` always counts as an enabled module.
- **UI:** `/queue` page (team cards: Call next / Start / Didn't come / Finish; waiting list in order with expected wait; Ready to pay → Checkout; booked clients here; finished), `components/queue/QueueDialogs.tsx` (AddWalkinDialog, TicketDialog, QueueSettingsDialog with links + QR codes), `TicketShare`. Helpers `lib/queue.ts` (unit-tested). Polls every 5 s (no realtime).
- Tests: `test_queue.sql` (+ concurrency check), unit tests, browser `e2e23.py`.
- Phase C (25 Dec) added chairs, TV screen, staff phone view and photos — see §39. Phase D (26 Dec): posters, reports, leftovers — see §40.

## 39. WALK-IN QUEUE PHASE C: CHAIRS, TV SCREEN, STAFF PHONE VIEW, PHOTOS (25 Dec 2026) — migration 20261225_queue_c.sql
- **Chairs:** `queue_stations` (owner + branch, name, sort, is_active; owner writes via RLS; removing = is_active false). `staff.default_station_id` (usual chair), `queue_staff_station` (today's chair from the phone; `my_set_station` also moves the current called/in-service customer). `staff_station(staff)` = today's → usual (active only). `queue_tickets.station_id` is set on call / call_next / start, cleared on uncall. Editor: `StationsEditor` inside Check-in settings (saves immediately).
- **Photos:** `staff.photo_url`; bucket `staff-photos` (public read; write/update/delete only in `<salon id>/…` with staff_manage), made by the migration when the storage schema exists. `components/staff/StaffPhoto.tsx` on the Staff edit dialog (JPG/PNG/WebP ≤ 2 MB, old file removed). Shown on check-in staff choice, Queue cards, tracking page, My queue.
- **TV screen:** `queue_displays` (token per location, no direct access). `queue_display_link(branch, reset)` (queue permission; reset = owner, old link stops). Public `queue_display(token)` → serving (called/in service: number, `queue_short_name` "Ali K.", staff first name, chair), next 8 with waits, waiting count, join QR only when self check-in + booking link are on. Page `/display/[token]` (`DisplayView`: polls 4 s, chime via Web Audio after one tap, full screen button, new calls pulse 12 s).
- **Staff phone view `/my-queue`:** `my_staff_id(owner)` = salon_members.staff_id (active) or staff.linked_user_id. `queue_can_serve(owner, staff)` = queue permission, or yourself with appointments/calendar. `my_queue(branch, staff)` → me (photo, chair, state), chairs, mine (called/in service, full name), next (asked for me or "anyone" I can do), my bookings today, counts; not linked → picker for people with the queue permission. Location: asked → their waiting customers → where they last served → first. `queue_act` / `queue_call_next` now let a stylist call/recall/uncall/missed/start/complete **only their own** tickets (null-safe check); reorder/cancel/reassign still need the queue permissions. Nav: "My queue" for anyone with appointments/calendar/queue; middleware APP_ROUTES `/my-queue`.
- Tests: `test_queue_c.sql`, unit tests, browser `e2e24.py` (runs in a daytime time zone).

## 40. WALK-IN QUEUE PHASE D: QR POSTERS, QUEUE REPORTS, LEFTOVER TICKETS (26 Dec 2026) — migration 20261226_queue_d.sql
- **Leftovers:** `queue_expire` (run by the board, my_queue, joins, calls) first closes the salon's tickets from earlier days still waiting/called → cancelled, `cancel_reason = 'Day ended'` (the migration closes existing ones). In-service tickets are left alone (their appointment awaits checkout).
- **Report `queue_report(branch | null, from, to)`** (≤ 366 days; null = all locations the person may see): needs `queue_manage` or `reports_pnl`; money (`sales`, staff `sales`) only with `reports_pnl`. Wait = joined → called (or started); service = started → finished. Paid = a non-refunded `walk_ins` row with the ticket's `appointment_id` (revenue only ever from checkout). Returns totals (joined, served, no_show, left = 'Cancelled by the customer', removed, day_ended, missed_once, asked_for_someone, avg/median wait, within_15, avg_service, paid, sales), sources, days, hours (salon time zone), staff, top services, salon `today` and `format` (currency/locale/time format). Page `/queue/reports` (tiles, two bar charts with hover tips, team table, services), linked from the Queue screen for those allowed.
- **Posters:** `queue_poster(branch)` (queue permission) → salon name/logo/colour, booking slug (only if booking link on), branch slug, check-in on/off. Page `/print/queue-poster?branch=&size=a4|a5|a6` (`PosterSheet`, exact paper size, QR to `/book/<salon>/<location>`, warns when check-in or the booking link is off). Linked as "QR poster" on the Queue screen and in Check-in settings.
- No automated messages (customers share their own link). Tests: `test_queue_d.sql`, unit tests, browser `e2e25.py`.

## 41. BRANCH ACCESS AUDIT, STAFF PHOTOS EVERYWHERE, OVERNIGHT & SPLIT HOURS (27 Dec 2026) — migration 20261227_access_photos_hours.sql
- **Branch access (database-level):** a user's locations = `salon_members.branch_ids` (`my_branch_ids()`, null = all). `my_queue` lists staff locations ∩ the user's (`can_access_branch`), falls back to an allowed one when asked for another, raises NO_LOCATION when none overlap; `queue_guard_staff` always checks the branch (stylists included); `my_set_station` only accepts chairs at allowed locations. Inventory tables `purchases`, `purchase_orders`, `stock_adjustments` have `branch_write_guard` (insert/update/delete inside the user's locations; the functions also check via `stock_context`). Restrictive RLS: `blocked_times` (read own + salon-wide; write only own locations, salon-wide time off only for all-location users), `staff` (see/edit people with no locations or overlapping ones; adding requires locations inside the user's). Staff page defaults a limited user's new person to their locations. My Queue page: keeps the last good view with a dismissable notice, forgets a stored location that's no longer allowed, clears errors on change/success (the old page replaced itself with the error and kept the bad stored location).
- **Photos:** one `staff.photo_url` everywhere. `components/StaffAvatar.tsx` (photo or initials avatar; broken links fall back). Upload on create (kept until saved, then `uploadStaffPhoto`) and edit (`StaffPhoto`). Shown on Staff list, Appointments, Calendar headers, booking page, check-in, Queue, My queue, tracking page, TV (now-calling cards). Owner switch `profiles.show_staff_photos` (Booking settings → Booking page) → `customer_photo(owner, url)` in `booking_page`, `checkin_page`, `queue_track`, `queue_display`; team screens always show them.
- **Hours:** `business_hours` gains `opens2/closes2` (second session) and `is_open` (closed days kept with their times); checks now `closes <> opens` (overnight = closes earlier than opens) and `staff_hours.ends <> starts`. Helpers: `tmin`, `op_sessions(owner, branch, date)` (sessions in minutes from that day's midnight, may pass 1440; ≤ 24 h total), `staff_window(staff, date)`, `op_now/op_today(owner, branch)` (after midnight while the previous day's session runs = previous operating day, minute + 1440), `op_at(owner, branch, date, time, offset)` (slot → real timestamp). Engines rewritten on operating-day minutes: `booking_slots_core` (slots in opening order, after-midnight last), `booking_plan`, `booking_create`/`manage_booking_act` (after-midnight slot stored on the next calendar date), `queue_sim` (sessions, breaks blocked, appointments/time off of the next date shifted +1440, in-service from started_at), queue functions use `op_today` for ticket day/numbering/leftovers. `booking_page` hours / insights open weekdays only `is_open`.
- **UI:** `components/settings/OperatingHoursEditor.tsx` (same hours every day with day chips + break toggle, or per-day rows; "next day" tags; problems from `lib/hours.ts`). Booking page groups "After midnight" and marks the chosen time; calendar windows include the previous day's after-midnight part (`calendarWindows`); staff working hours may end after midnight; Payroll ignores switched-off days.
- Tests: `test_access.sql` (all roles limited to one location + two-location user + owner), `test_hours.sql` (overnight, split, closed day, booking at 1 am, staff night hours, operating day now), unit tests, browser `e2e26.py`.


## 42. LIGHT SIDEBAR + MARKETING PRODUCT STORY (22 Dec 2026) — no migration
- `components/Sidebar.tsx`: white sidebar. Four always-visible links (Home, Calendar, Appointments, Checkout), then collapsible sections Walk-ins, Sales, Clients, Catalog, Team, Reports, Business (`group` on each item = section; `NAV_SECTIONS` holds order + icon). Open sections are remembered in localStorage `sf.sidebar.sections`; the section holding the current page opens itself; a section with one visible item becomes a plain link. "Search menu…" filters by label or section. Rail, hover-expand, pin, dark mode, mobile drawer, permissions (`visibleNavItems`) and modules are unchanged. Topbar hides the 'Main' group in breadcrumbs.
- Marketing: `app/page.tsx` = centred hero (calendar + queue previews), facts strip, "A day with SnipForce" story (9 AM booking → 12:30 walk-ins → 6:15 TV → 8:40 checkout → 2:30 AM reports), late-night hours section, all-modules grid, inventory, multi-location, industries, setup, product index, FAQ. New feature pages `walk-in-queue` and `inventory` in `lib/marketing/content.ts`; new previews `queue`, `tv`, `inventory` in `ProductPreview.tsx`. Only describe features that exist.

## 43. MARKETING REWORK + RAIL FIX (22 Dec 2026, evening) — no migration
- Rail sidebar: links and section buttons are fixed 36px squares centred in the 64px rail (section buttons used to sit left-aligned), lighter active shadow, bottom fade on the scrolling menu.
- Homepage leads with the core: split hero (headline + tilted calendar + live queue card), jump bar of 8 core areas, chapters Appointments (animated drag demo, `CalendarDemo.tsx`), Online booking, Walk-in queue (dark band, interactive 4-step `QueueDemo.tsx`), Checkout, Clients, then Insights (count-up numbers), Staff, Inventory, locations, industries, setup, FAQ. Motion helpers in `components/marketing/Motion.tsx` (Reveal, CountUp); keyframes at the end of globals.css; all respect reduced motion.
- Settings-level details (late hours, staff photos) are deliberately NOT marketed as features.

## 44. PHONE IDENTITY IN EVERY COUNTRY (31 Dec 2026) — migration 20261231e_phone_identity.sql
- **Signup, trial, pricing page and Stripe were removed on 27 Dec 2026** (SETUP.md §34): §12 Billing, §19 and the pricing notes above describe code that is no longer in the repo. (Client payments through Stripe came back in a new form, see §52. Subscriptions did not.)
- **One rule:** `public.phone_key()` = national number (no country code, no leading 0; Arabic digits accepted; null when there are no digits). TypeScript mirror: `lib/phone.ts` `phoneKey`. Change both together. Never compare phones with `slice(-10)`, raw digits or `.eq('client_phone', …)`. Postgres regex takes the longest alternative and JavaScript the first, so keep the country-code alternatives mutually exclusive.
- Known limit: the country is not part of the key, so the same national number in two countries counts as one client.
- Changing the rule means rebuilding `idx_*_phonekey` and `clients_owner_phonekey_unique` (the migration does both; the unique index is only created once no duplicates are left).
- `booking_create`, `claim_due_reminders` and `complete_sale` were patched in place to use it.
- **Duplicates:** `client_duplicates()` / `client_merge(keep, remove)` (needs `clients_delete` and all locations; same key only). Wallet moves through `wallet_post` so the ledger balances; audited as `clients_merged`. UI: `components/clients/DuplicateClients.tsx`. Never merge automatically.
- `lib/client-lookup.ts` `lookupPhoneClient` is the phone lookup for the appointment and membership dialogs.

## 45. TAX-INCLUSIVE PRICES (31 Dec 2026) — migration 20261231f_tax_inclusive.sql
- `profiles.tax_inclusive` (default off), `tax_label`, `tax_number`. **An inclusive sale is stored BEFORE tax**, exactly like an exclusive one, so reports, P&L and commission need no special case. What the client saw is kept separately: `walk_ins.listed`, `listed_price` + `tax_divisor` on service lines, `listed_unit_price` on product lines. Never add tax-inclusive branches to reports.
- Triggers convert lines on insert (`trg_a_line_before_tax`, must run before the pricing triggers, hence the `a`), and `walk_in_tax_apply` checks the figures. Browser and database disagreeing → `TAX_SETTINGS_CHANGED`, nothing saved. Mirror: `lib/checkout/tax.ts`; change both together.
- Gift cards: `gift_cards.tax_included`, `walk_ins.tax_prepaid`, so a card taxed when sold isn't taxed again.
- `booking_tax_note(slug)` gives the wording on the public pages. Renewals use `renewal_tax`.
- The unique rule that blocked the same service twice in one bill was dropped.

## 46. CONSULTATION AND CONSENT FORMS (31 Dec 2026) — migration 20261231g_consent_forms.sql
- `form_templates` (questions in `fields`; `applies` manual | services | all; `repeat_rule` once | visit | months; version goes up when the content changes) and `client_forms` (token link; pending | signed | void | skipped). **A signed form is frozen** with its own copy of the questions (`trg_client_form_lock`); editing a template never changes signed ones. No direct table access, only functions.
- Needed forms are created when a booking is first looked at (`booking_forms`), not by a trigger on appointments. A function can't see rows it just created in the same statement: fetch the ids first, then query.
- **Health data:** permission `forms` (see/send) and `forms_manage` (edit, withdraw); erasing is owner only (`form_erase`). "Own appointments" people see only their own clients' forms; location rules apply. Answers must never go into emails, notifications or the audit log.
- Public page `/form/[token]`, print `/print/form/[id]`, `/api/form/[token]`, `/api/forms/send`. UI: `/forms`, `components/forms/*`; pure logic `lib/forms.ts`. Links are included in the booking confirmation, reminders and the manage-booking page. Feature switch `forms`.

## 47. EMAIL CAMPAIGNS (31 Dec 2026) — migration 20261231h_campaigns.sql
- **Consent:** `clients.marketing_consent` (yes | no | null = never asked) changes only through functions; direct edits are ignored by `trg_client_consent_guard`. `marketing_optouts` (salon + email) outlives deleting, re-importing or merging the client. A client who unsubscribed can agree again but can't be set back to "not asked" (`CLIENT_UNSUBSCRIBED`). Audience rule `opted_in` (default) or `not_opted_out`, owner only.
- `campaigns` (broadcast | birthday | win_back, one automatic of each kind per salon) and `campaign_sends` (own queue, not `email_outbox`; unique owner + dedupe_key). Permission `campaigns` also needs every location.
- **Sending:** `lib/campaigns/run.ts` runs last inside `/api/cron/notifications`, after business emails, in batches of 100 through `sendEmailBatch`. An interrupted send is marked failed and **never sent again**. Limits: `campaign_limit()` 5,000 per salon per 30 days, `CAMPAIGN_DAILY_MAX` for the whole platform. `CAMPAIGN_EMAIL_FROM` separates the sender from booking emails (`sendEmail({ marketing: true })`).
- Groups reuse the Clients page segments (`segmentsFor`); pure logic in `lib/campaigns/core.ts`. "Booked or came in within 30 days" is an observation, don't describe it as caused by the email.
- Every campaign email has the salon's address (`ADDRESS_REQUIRED`) and an unsubscribe link: `/unsubscribe/offers/[token]` (opening it changes nothing, the button does) and one-click `/api/campaigns/unsubscribe`.
- UI: `/campaigns`, `components/campaigns/*`; consent on the client profile; an unticked box on the booking page once the salon uses campaigns.

## 48. TEXT REMINDERS (31 Dec 2026) — migration 20261231i_text_reminders.sql
- Twilio for both SMS and WhatsApp, no SDK. One platform account; `text_settings` holds the salon's channel and audience (owner, `text_settings_save`) and `monthly_limit` (**admin only**, `updateTextAllowance`, default 0). Never let a client raise it.
- `claim_due_texts()` (service role) inserts the `text_messages` rows it returns; the unique owner + dedupe_key (appointment + date + time) is what stops doubles, separate from `reminder_sent_at` (emails). No answer from Twilio = failed, never re-sent; 429/401/5xx = row deleted, tried again next run.
- **Never send a text directly from a public endpoint**: fake bookings could run up the bill. SMS goes to the salon's own country only (`smsAllowed`), WhatsApp anywhere. `text_send_at()` keeps texts between 8:00 and 21:00 salon time.
- `text_optouts` holds full international numbers (digits) for the shared sender, so STOP counts for every salon. This is the one phone table that does not use `phone_key`.
- `lib/texts/core.ts` (pure, server: node:crypto), `lib/texts/words.ts` (browser-safe), `lib/texts/run.ts` (job, called by `/api/cron/reminders` after the emails), `/api/webhooks/twilio` (signed: status reports and STOP/START). SMS wording must stay plain ASCII and within 160 characters.

## 49. ARABIC CLIENT PAGES (31 Dec 2026) — now part of §53
- On client pages use logical classes (`ms-`, `ps-`, `text-start`), never `ml-`/`text-left`. Wrap text the salon wrote in `<bdi>` (short) or `dir="auto"` (paragraphs), and phone numbers in `dir="ltr"` (in emails: `phoneText`).
- Dates use `ar-u-ca-gregory-nu-latn`: plain `ar-SA` would show the Hijri calendar.

## 50. GOOGLE LINK, WEBSITE VISITS, DPA DRAFT (31 Dec 2026) — no migration
- `components/settings/GoogleBooking.tsx`: one booking link per location (`/book/<slug>?location=<branch id>`), because Google requires a page for that location. The booking page must stay public: no login, CAPTCHA or bot blocking, or Google removes the link.
- `components/marketing/VisitorCount.tsx` (`@vercel/analytics`, on with `NEXT_PUBLIC_WEB_ANALYTICS=1`) lives in MarketingShell only. `lib/analytics.ts countedUrl` is an allow-list of website pages: tokens in `/my-booking`, `/form`, `/r`, `/q` links must never be sent anywhere. Add new marketing pages to it.
- `docs/DPA_DRAFT.md` is unreviewed. Don't publish it or link to it from the website. Keep its Annex B in step with the privacy page when a provider changes.

## 51. CLIENT APP (31 Dec 2026) — migration 20261231j_client_app.sql
- One installable web app per salon at `/my/<booking slug>` (own manifest and icon, `public/client-sw.js`): visits, book again, change or cancel, forms, wallet, points, packages, receipts, offers choice, notifications. Feature switch `client_app`, **default off** (Settings → Online booking → Client app).
- **Sign-in:** a one-time code by email, or a one-time link/QR the team makes on the client's profile (`components/clients/ClientAppCard.tsx`). A phone number alone never opens anything. Codes, links and sessions are stored as hashes. An email typed on a public page is `clients.email_unconfirmed`: it only opens the bookings made with it until that person has come in or the team confirms it. Don't loosen this.
- Everything goes through `app/api/my/[slug]` with the service role; the functions take the session, never a client id from the browser. `lib/client-app/{core,server,webpush,email,notify}.ts` (core = pure, tested; web push without a library, `VAPID_*` keys).
- English + Arabic through `lib/client-i18n.ts`.

## 52. DEPOSITS AND ONLINE PAYMENTS (31 Dec 2026) — migration 20261231k_online_payments.sql
- **Model:** clients pay into the platform's own Stripe account; the platform owes the salon and pays it out. Salons never connect their own Stripe account. Off without `NEXT_PUBLIC_ONLINE_PAYMENTS=1` + `STRIPE_SECRET_KEY` + `STRIPE_WEBHOOK_SECRET`.
- **Fraud rules, all enforced in the database (don't move them to the browser):** a salon needs admin approval with a limit per payment and per 30 days (tied to its currency); the amount comes from `deposit_for()` (mirror `lib/deposits.ts`, change both together); a payment exists only for a real, held time slot (`booking_hold`, 35 min); 4 declines per visitor per day, limits per phone, email and salon; trigger `deposit_guard` stops bookings that skip a due deposit; 3-D Secure asked on every card; payouts only `hold_days` after the visit and never while `review` is set; 3-day wait after bank details change; 2 disputes in 90 days pause the salon.
- **Money truth:** `salon_ledger` (append only, unique kind + ref; balance = sum). Test-mode payments never enter it. `online_refunds.id` and the payout id are Stripe idempotency keys, so a retry can't pay twice. No direct access to any payment table, only functions.
- **A payment counts only after asking Stripe** (`settle()` in `lib/stripe/payments.ts`), never because of the return address or what a webhook says. Webhook `/api/webhooks/stripe` is signed; the return page settles too, in case the message is late. `/api/cron/reminders` releases unpaid holds and repeats refunds first.
- `lib/stripe/`: core (pure, tested), api (no SDK, pinned version; `payment_method_types` no longer exists there, use `allowed_payment_method_types`), payments, payouts (Stripe-hosted form + transfers, or a recorded bank transfer).
- **Checkout:** the deposit is a payment line with method `prepaid_online` ("Paid online", `methodWords` in `lib/checkout/split.ts`), added by `appointment_prepaid`; a trigger on `pos_payments` checks it against the booking's payment. Refunding the sale sends it back to the card.
- Cancelling: client in time → refund; late → kept; salon declines a request → refund; salon cancels a confirmed visit → the owner decides on `/payments`. Kept deposits are **not in P&L yet**.
- UI: `/payments`, `/settings/payments`, Admin → Online payments (`app/admin/PaymentsTab.tsx`). Booking emails moved to `lib/booking-emails.ts` (sent once paid).
- **Legal, open:** Stripe's approval of this model and EU payment rules (SETUP §43). Don't advertise it as available before that is settled.

## 53. CLIENT LANGUAGES (31 Dec 2026) — migration 20261231l_client_languages.sql
- Seven languages for everything a client sees: en, ar, de (Sie), fr (vous), es (tú), it (tu), nl (je). Covers the booking page + waitlist, manage-booking page, forms, client app, Stripe's payment page and all booking/form/app emails. **Not translated:** self check-in and queue pages, receipts, SMS/WhatsApp texts, campaigns, and everything the team uses.
- **The English text is the key.** Dictionaries: `lib/client-words/{ar,de,es,fr,it,nl}.ts`; keep the same keys in the same order in all of them. Unit tests scan `CLIENT_FILES` (`lib/client-i18n.ts`) and fail on a missing phrase, different blanks, or English left outside `t()`. Add a file to that list when you translate it.
- **Browser code must never import `lib/client-words`** (tested): the page (`clientPage` in `lib/client-lang.ts`) passes only the visitor's language through `<ClientWords>`, and components read it with `useClientText()`. Server code uses `serverText(lang)`.
- Page language: the client's choice (cookie `sf_lang`), else `?lang=`, else the browser's own order. Email language: `appointments.client_lang` (set by /api/book and the manage page), else the language of `profiles.locale`, else English (`emailText`). Emails to the salon and the team stay in English.
- `lib/client-emails.ts` = pure builders (tested); `lib/reminders.ts` = sending. In a translated sentence with bold parts use `boldLine`, which escapes everything.
- Settings → Online booking → "Your clients' language" (`components/settings/ClientLanguage.tsx`) changes the language part of `profiles.locale` (`withLang`), which also decides how dates and amounts are written on team screens.
- To add a language: a dictionary, one entry each in `LANG_NAMES`, `UNITS`, `LOCALES` and `WORDS`. The database accepts any two-letter code.
- 14 more European countries in `lib/region.ts`. National till/fiscal rules (e.g. Italy, Spain, Germany, Austria) are not covered: don't advertise that they are.

## 54. BOOKING WEBSITE BUILDER (1 Jan 2027) — migration 20270101a_booking_website.sql

- **Data:** `booking_sites` (owner_id PK, `draft` jsonb, `published` jsonb|null, published_at, draft_updated_at). Owner can SELECT own row; **all writes via functions** that run `booking_site_check(owner, cfg)`: #rrggbb colours, pictures only from `/storage/v1/object/public/(booking-site|logos)/<owner>/`, https social/map links, phone/email shapes, ≤12 gallery items, no string > 2,000 chars, < 60 KB.
- **Owner RPCs** (owner only — `booking_site_owner()`: `get_effective_owner_id() = auth.uid()`, team logins get NOT_ALLOWED): `booking_site_get`, `booking_site_save(p_draft)`, `booking_site_publish(p_draft?)`, `booking_site_discard`, `booking_site_reset`, `booking_site_preview` (= `booking_page_core(owner)` + draft; works while booking is off), `booking_slug_status(slug)` (available|yours|taken|reserved|invalid), `booking_set_slug(slug)`.
- **Public:** `booking_page(slug)` = `booking_page_core(owner)` (the old body, unchanged) + `site` {config (published), slug, country, memberships (active service_based plans), packages, deals}. `checkin_page` gets it too. Internal: `booking_page_core`, `booking_site_public`, `booking_site_check`, `booking_site_img_ok` (not executable by anon/authenticated).
- **Link names:** trigger `trg_booking_slug_alias` on profiles keeps the last 5 old slugs per salon in `booking_slug_aliases` and blocks other salons from taking them (SLUG_TAKEN). `booking_slug_redirect(slug)` (anon) → `lib/booking-links.ts followMovedLink` sends `/book/…`, `/book/…/<location>` and `/my/…` on to the new name with the query kept. Not a permanent redirect on purpose: browsers remember those, and changing a name back would loop.
- **Storage:** public bucket `booking-site` (5 MB, jpeg/png/webp), path `<owner>/<kind>-<time>-<rand>.<ext>`; insert/update/delete only `foldername[1] = auth.uid()` and the user is an owner. The builder shrinks big photos (≤2400 px, WebP) before upload and deletes replaced pictures that the published design doesn't use.
- **Design model** (`lib/booking-site.ts`): the saved config holds a preset (modern|luxury|minimal|elegant|classic|bold) + overrides; `resolveSite(config, business)` fills defaults and re-validates everything; `siteCssVars()` → `--bs-*` variables; `contrastWarnings()`; `applyPreset()` keeps text/pictures/contact/section order. Fonts: 12 self-hosted variable fonts in `public/fonts/site/`, @font-face in `app/book/site-fonts.css` (only used ones download). Shared styles `app/book/booking-site.css` (`.bs-root .bs-h .bs-card .bs-btn .bs-btn-ghost .bs-input`, `[data-btn=outline]`).
- **Public page** `/book/[slug]`: `BookingSite.tsx` (announcement bar, sticky nav, hero split|centered|banner|minimal, sections booking|about|team|offers|gallery|contact in the saved order, empty ones hidden, lightbox, phone floating CTA) + `BookingFlow` with `embedded` (no header/footer, theme from parent) — the booking engine/RPCs are unchanged. Events `sf-book-service` / `sf-book-staff` pre-fill the flow ("Book with …"). SEO: title/description/canonical/OG/Twitter from `site.seo`, JSON-LD BeautySalon with hours + ReserveAction. Check-in page uses the salon primary colour when it reads on white.
- **Builder** `/settings/booking-site` (`components/booking-site/Builder.tsx`, `ImageField.tsx`): tabs Theme, Brand, Colours, Fonts, Layout, Content, Contact, Share (slug check/change, QR PNG/SVG, WhatsApp/Facebook/X/native share), Google (SEO preview). Autosaves the draft (800 ms), Publish / Discard / Reset, "Unpublished changes" compares with sorted keys (jsonb reorders keys). Live preview = iframe `/booking-preview` (auth, `X-Frame-Options: SAMEORIGIN` in next.config.ts) that receives the config by `postMessage` (same origin only); desktop drawn at 1280 px scaled, mobile 390 px. Booking is disabled inside the preview.
- Tests: unit tests "booking website" in tests/logic.test.ts; local SQL suite (56 checks: tenant isolation A/B, team login, anon, validation, publish/discard/reset, slugs/redirects, storage rules, booking_page shape); browser e2e (32 checks: customise → publish → customer books on phone → old link redirect → other salon unaffected).
- **Languages:** `BookingSite.tsx` is a client page like the others (§53): standard texts go through `t()`, what the salon wrote is shown as written, and the language switch is in its header (not in the builder's preview). The builder itself is English.
- **Text the salon wrote** on this page goes in `<bdi>`; shortened text (`truncate`) gets `dir="auto"` instead, so Arabic pages cut its end, not its start. `LanguageSwitch site` takes the salon's colours.
- **Colours on the booking steps:** use the `--bs-*` variables, `.bs-card`, `.bs-btn`, `.bs-input` in `BookingFlow` and `WaitlistJoin`, never Tailwind greys or white: salons can choose a dark design. A "book again" link (`?services=`) scrolls to the booking section.
