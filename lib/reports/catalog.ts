// The list of reports in the Reports section. Every figure comes from the database
// (public.run_report); this file only says how the reports are grouped and named.
import {
  TrendingUp, Percent, CreditCard, Zap, CalendarDays, Users, HandCoins, UserRound, Package, Receipt, BarChart2, Gift,
} from 'lucide-react'
import type { FeatureMap } from '@/lib/features-core'

/** an extra choice a report accepts (passed to the database as an option) */
export type ReportOption = { key: 'days' | 'basis'; label: string; choices: { value: string; label: string }[]; default?: string }

// the salon's saved choice is used until someone picks another (owners' picks are saved for the salon)
export const BASIS: ReportOption = { key: 'basis', label: 'Count stock as a cost', choices: [
  { value: 'usage', label: 'When used or sold' }, { value: 'purchase', label: 'When bought' }] }

export type ReportDef = {
  key: string
  title: string
  description: string
  /** true for reports that show the stock or balances as they are today (no date range) */
  snapshot?: boolean
  options?: ReportOption[]
  /** shown only when the salon has more than one branch */
  multiBranch?: boolean
  feature?: keyof FeatureMap
}

export type ReportCategory = {
  id: string
  label: string
  icon: React.ElementType
  /** salon module that must be on (null = always available) */
  module: string | null
  feature?: keyof FeatureMap
  reports: ReportDef[]
}

export const REPORT_CATEGORIES: ReportCategory[] = [
  {
    id: 'sales', label: 'Sales', icon: TrendingUp, module: null, reports: [
      { key: 'sales_summary', title: 'Sales summary', description: 'Gross sales, discounts, net revenue, tax and tips per day, week or month.' },
      { key: 'sales_by_service', title: 'By service', description: 'What each service earned, after discounts.' },
      { key: 'sales_by_product', title: 'By product', description: 'Retail products sold, revenue and margin.' },
      { key: 'sales_by_staff', title: 'By staff', description: 'Sales and revenue credited to each stylist at checkout.' },
      { key: 'sales_by_branch', title: 'By branch', description: 'How each location compares.', multiBranch: true },
      { key: 'sales_by_hour', title: 'By hour', description: 'Your busiest hours of the day.' },
      { key: 'sales_by_weekday', title: 'By day of week', description: 'Your busiest days of the week.' },
      { key: 'discounts', title: 'Discounts', description: 'Discounts and loyalty points given, by reason.' },
      { key: 'refunds', title: 'Refunds', description: 'Every refund made in the period and why.' },
      { key: 'transactions', title: 'Transaction register', description: 'Every checkout, line by line, for auditing.' },
    ],
  },
  {
    id: 'tax', label: 'Tax', icon: Percent, module: null, reports: [
      { key: 'tax_summary', title: 'Tax collected', description: 'Tax on services, products, gift cards and packages per period.' },
      { key: 'tax_by_rate', title: 'Tax by rate', description: 'Taxable amount and tax at each rate, for your tax return.' },
    ],
  },
  {
    id: 'payments', label: 'Payments', icon: CreditCard, module: null, reports: [
      { key: 'payments_by_method', title: 'By method', description: 'Cash, card and other payments received, minus refunds.' },
      { key: 'payments_daily', title: 'Daily reconciliation', description: 'Money in per method each day, to match against bank and card statements.' },
      { key: 'till_sessions', title: 'Till sessions', description: 'Opening float, expected and counted cash for each till.', feature: 'shifts' },
    ],
  },
  {
    id: 'walkins', label: 'Walk-ins & queue', icon: Zap, module: 'walkin', reports: [
      { key: 'walkin_summary', title: 'Walk-in sales', description: 'Sales made without an appointment.' },
      { key: 'walkin_services', title: 'Walk-in services', description: 'Which services walk-in clients choose.' },
      { key: 'queue', title: 'Queue performance', description: 'Clients queued, served and how long they waited.' },
    ],
  },
  {
    id: 'appointments', label: 'Appointments', icon: CalendarDays, module: 'appointments', reports: [
      { key: 'appointments_summary', title: 'Overview', description: 'Booked, completed, cancelled and no-shows over time.' },
      { key: 'appointments_by_service', title: 'By service', description: 'Bookings and outcomes for each service.' },
      { key: 'appointments_by_staff', title: 'By staff', description: 'Bookings and outcomes for each stylist.' },
      { key: 'appointments_by_source', title: 'By booking channel', description: 'Online, phone, walk-in and other booking sources.' },
      { key: 'booking_lead_time', title: 'Lead time', description: 'How far ahead clients book.' },
      { key: 'appointments_list', title: 'Appointment list', description: 'Every appointment in the period.' },
    ],
  },
  {
    id: 'staff', label: 'Staff', icon: Users, module: null, reports: [
      { key: 'staff_performance', title: 'Performance', description: 'Services, revenue, tips and commission for each team member.' },
      { key: 'staff_productivity', title: 'Productivity', description: 'Revenue per day worked and attendance.' },
    ],
  },
  {
    id: 'tips', label: 'Tips', icon: HandCoins, module: null, feature: 'tips', reports: [
      { key: 'tips_by_staff', title: 'By staff', description: 'Tips earned by each team member.' },
      { key: 'tips_by_method', title: 'By payment method', description: 'How tips were paid.' },
      { key: 'tips_by_period', title: 'Over time', description: 'Tips per day, week or month.' },
    ],
  },
  {
    id: 'clients', label: 'Clients', icon: UserRound, module: null, reports: [
      { key: 'clients_new_returning', title: 'New vs returning', description: 'First-time and returning clients and what they spent.' },
      { key: 'client_retention', title: 'Retention', description: 'How many new clients come back, by the month they first visited.' },
      { key: 'visit_frequency', title: 'Visit frequency', description: 'How often clients visit in the period.' },
      { key: 'top_clients', title: 'Top clients', description: 'Your highest-spending clients.' },
      { key: 'lapsed_clients', title: 'Clients to win back', description: 'Regulars who have not visited for a while.', snapshot: true,
        options: [{ key: 'days', label: 'Not seen for', default: '60', choices: ['30', '60', '90', '180'].map((d) => ({ value: d, label: `${d} days` })) }] },
    ],
  },
  {
    id: 'inventory', label: 'Inventory', icon: Package, module: 'inventory', reports: [
      { key: 'stock_levels', title: 'Stock levels', description: 'What is on the shelf today and what it is worth.', snapshot: true },
      { key: 'inventory_valuation', title: 'Valuation', description: 'Stock value at cost and at selling price, by category.', snapshot: true },
      { key: 'stock_movements', title: 'Movements', description: 'Opening stock, received, used, sold, written off and closing stock.' },
      { key: 'product_usage', title: 'Product usage', description: 'Products used in services and their cost.' },
      { key: 'low_stock', title: 'Low & out of stock', description: 'Items at or below their reorder level.', snapshot: true },
    ],
  },
  {
    id: 'expenses', label: 'Expenses', icon: Receipt, module: 'expenses', reports: [
      { key: 'expenses_by_category', title: 'By category', description: 'Spending per category, compared with the previous period.' },
      { key: 'expenses_trend', title: 'Over time', description: 'Spending per day, week or month.' },
      { key: 'expenses_list', title: 'Expense list', description: 'Every approved expense in the period.' },
    ],
  },
  {
    id: 'pnl', label: 'Profit & loss', icon: BarChart2, module: null, reports: [
      { key: 'pnl', title: 'Profit & loss', description: 'Revenue, cost of products, expenses, payroll and net profit.', options: [BASIS] },
      { key: 'pnl_by_branch', title: 'By branch', description: 'Profit for each location.', multiBranch: true, options: [BASIS] },
    ],
  },
  {
    id: 'balances', label: 'Gift cards & memberships', icon: Gift, module: null, reports: [
      { key: 'gift_cards', title: 'Gift cards', description: 'Gift cards sold, used and still outstanding.' },
      { key: 'memberships_packages', title: 'Memberships & packages', description: 'Plans sold, active members and prepaid balances.' },
      { key: 'wallet', title: 'Client wallet', description: 'Money clients hold in their wallet.', snapshot: true },
    ],
  },
]

/** The categories and reports this salon can open. */
export function visibleCategories(opts: { modOn: (m: string) => boolean; features?: Partial<FeatureMap>; branchCount: number }) {
  const featOn = (f?: keyof FeatureMap) => !f || (opts.features?.[f] !== false && (f !== 'shifts' || opts.features?.shifts === true))
  return REPORT_CATEGORIES
    .filter((c) => (!c.module || opts.modOn(c.module)) && featOn(c.feature))
    .map((c) => ({ ...c, reports: c.reports.filter((r) => featOn(r.feature) && (!r.multiBranch || opts.branchCount > 1)) }))
    .filter((c) => c.reports.length > 0)
}

export function findReport(key: string) {
  for (const c of REPORT_CATEGORIES) {
    const r = c.reports.find((x) => x.key === key)
    if (r) return { category: c, report: r }
  }
  return null
}
