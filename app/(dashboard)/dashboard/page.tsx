'use client'

import { useEffect, useState, useMemo, useCallback } from 'react'
import {
  format, subDays, startOfWeek, endOfWeek, startOfMonth, endOfMonth,
  subMonths, parseISO, addDays,
} from 'date-fns'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'
import { pageAll } from '@/lib/supabase/pageAll'
import { resolveLayout, SIZE_CLASS } from '@/lib/dashboard-layout'
import { CustomizeDashboard, type LayoutData } from '@/components/dashboard/CustomizeDashboard'
import { loadSplits, methodWords, shareByMethod, type SplitLine } from '@/lib/checkout/split'
import { useUserContext } from '@/components/RoleContext'
import { usePhonePrefix } from '@/hooks/usePhonePrefix'
import { whatsappUrl as whatsappLinkFor } from '@/lib/clients'
import { useCurrency } from '@/hooks/useCurrency'
import { loadInsights } from '@/lib/insights-load'
import { SetupChecklist } from '@/components/dashboard/SetupChecklist'
import type { Insight } from '@/lib/insights'
import { phoneKey } from '@/lib/phone'
import { formatMoney } from '@/lib/region'
import { nowInZone, zoneDayRange, zoneParts } from '@/lib/calendar'
import type { Branch } from '@/lib/types'
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer,
  LineChart, Line, PieChart, Pie, Cell,
} from 'recharts'
import { CalendarDays, TrendingUp, Scissors, Users, Clock, Sparkles, Building2, CheckCircle2, ReceiptText, AlertTriangle, Package, TrendingDown, UserCheck, Star, Gift, CreditCard, Zap, Activity, X, ArrowUpRight, ArrowDownRight, MessageCircle, Crown, Minus, LayoutGrid, ChevronRight } from 'lucide-react'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { useDismissed, listKey } from '@/components/dashboard/useDismissed'
import { Badge } from '@/components/ui/badge'
import { Button, buttonVariants } from '@/components/ui/button'
import { BrandLoader } from '@/components/brand/BrandLoader'

// ─── Types ────────────────────────────────────────────────────────────────────

type FilterType = 'today' | 'week' | 'month' | 'prev_month' | 'custom'

type AppRow = {
  id: string
  business_date?: string | null
  client_name: string
  client_phone?: string | null
  service_id: string
  staff_id?: string | null
  branch_id?: string | null
  appointment_date: string
  appointment_time: string
  status: string
  payment_method?: string | null
  total_amount?: number | null
  discount_amount?: number | null
  services?: { id: string; name: string; price: number } | null
  staff?: { id: string; name: string } | null
  /** true when this visit was charged through checkout, so its value is already in a sale */
  billed?: boolean
}

type WalkInRow = {
  id: string
  business_date?: string | null
  client_name?: string | null
  client_phone?: string | null
  staff_id?: string | null
  branch_id?: string | null
  total: number
  created_at: string
  payment_method?: string | null
  payment_split?: SplitLine[] | null
  discount_amount?: number | null
  tax_amount?: number | null
  loyalty_redeemed?: number | null
  appointment_id?: string | null
  payment_status?: string | null
  service_total?: number | null
  product_total?: number | null
  gift_card_amount?: number | null
  staff?: { id: string; name: string } | null
}

type WalkInServiceRow = {
  walk_in_id: string
  service_id: string | null
  price?: number | null
  /** name saved on the sale line when its service is later deleted */
  service_name?: string | null
  services?: { id: string; name: string; price: number } | null
}

type MembershipTxRow = { amount: number; created_at: string; business_date?: string | null }
type ExpenseRow = { amount: number; branch_id: string | null; category?: string | null; approval_status?: string | null }

const phoneDigits = (p?: string | null) => phoneKey(p) ?? ''
/** Value of an appointment that was NOT charged through checkout (checked-out visits are counted via their sale). */
const apptValue = (a: AppRow) => a.billed ? 0 : Number(a.total_amount ?? a.services?.price ?? 0)
/** A sale's value after discounts, excluding tax — matches the Sales and P&L reports. */
/**
 * Membership and package money that counts as sales (same rule as the Sales report: prepaid credit counts when spent).
 * Databases without the 13 Dec update fall back to every payment.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function membershipSales(sb: any, ownerId: string, from: string, to: string | null): Promise<{ data: { amount: number; created_at: string; business_date?: string | null }[] | null }> {
  // from / to are business dates (YYYY-MM-DD)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const q = (f: (b: any) => any) => { let b = sb.from('membership_transactions').select('amount, created_at, business_date').eq('owner_id', ownerId).gte('business_date', from); if (to) b = b.lte('business_date', to); return f(b) }
  const res = await q((b) => b.eq('revenue', true))
  if (!res.error) return res
  return q((b) => b.eq('type', 'payment'))
}
const saleValue = (w: { total?: number | null; tax_amount?: number | null }) => Number(w.total ?? 0) - Number(w.tax_amount ?? 0)
/** Mark appointments already charged at checkout and keep only paid (not refunded) sales. */
function reconcile<A extends { id?: string; client_phone?: string | null; appointment_date: string; business_date?: string | null }, W extends { appointment_id?: string | null; payment_status?: string | null; client_phone?: string | null; created_at: string; business_date?: string | null }>(appts: A[], sales: W[], tz: string) {
  const paid = sales.filter(w => (w.payment_status ?? 'paid') === 'paid')
  const linked = new Set(sales.map(w => w.appointment_id).filter(Boolean) as string[])
  const sameDay = new Set(sales.filter(w => !w.appointment_id && phoneDigits(w.client_phone)).map(w => `${phoneDigits(w.client_phone)}|${w.business_date ?? zoneParts(w.created_at, tz).date}`))
  const marked = appts.map(a => ({ ...a, billed: (!!a.id && linked.has(a.id)) || (!!phoneDigits(a.client_phone) && sameDay.has(`${phoneDigits(a.client_phone)}|${a.business_date ?? a.appointment_date}`)) }))
  return { appts: marked, sales: paid }
}
type LowStockItem = { id: string; name: string; quantity: number; unit: string }
type ExpiringItem = {
  client_name: string
  client_phone: string | null
  expires_at: string
  plan_name: string
  type: 'membership' | 'package'
}

type PeriodData = {
  appts: AppRow[]
  walkIns: WalkInRow[]
  walkInServices: WalkInServiceRow[]
  expenses: ExpenseRow[]
  membershipTx: MembershipTxRow[]
  loyaltyRedeemed: number
  /** gift cards sold in the period (money owed to clients, never revenue) */
  giftCards: { initial_amount: number; branch_id: string | null }[]
}

// ─── Date helpers ─────────────────────────────────────────────────────────────

/** The salon's business day (YYYY-MM-DD) as a Date at local midnight, for the date-fns helpers below.
 *  A salon open until 3 AM is still on the evening's business day at 1 AM. */
const salonToday = (bizToday: string) => parseISO(bizToday)

function getDateRange(
  filter: FilterType,
  customFrom: string,
  customTo: string,
  tz: string,
): { from: string; to: string } | null {
  const today = salonToday(tz)
  switch (filter) {
    case 'today':
      return { from: format(today, 'yyyy-MM-dd'), to: format(today, 'yyyy-MM-dd') }
    case 'week':
      return {
        from: format(startOfWeek(today, { weekStartsOn: 1 }), 'yyyy-MM-dd'),
        to: format(endOfWeek(today, { weekStartsOn: 1 }), 'yyyy-MM-dd'),
      }
    case 'month':
      return {
        from: format(startOfMonth(today), 'yyyy-MM-dd'),
        to: format(endOfMonth(today), 'yyyy-MM-dd'),
      }
    case 'prev_month': {
      const prev = subMonths(today, 1)
      return {
        from: format(startOfMonth(prev), 'yyyy-MM-dd'),
        to: format(endOfMonth(prev), 'yyyy-MM-dd'),
      }
    }
    case 'custom':
      return customFrom && customTo ? { from: customFrom, to: customTo } : null
    default:
      return null
  }
}

function getPrevDateRange(
  filter: FilterType,
  current: { from: string; to: string },
  tz: string,
): { from: string; to: string } {
  const today = salonToday(tz)
  switch (filter) {
    case 'today': {
      const yd = format(subDays(today, 1), 'yyyy-MM-dd')
      return { from: yd, to: yd }
    }
    case 'week': {
      const prevStart = startOfWeek(subDays(today, 7), { weekStartsOn: 1 })
      const prevEnd   = endOfWeek(subDays(today, 7), { weekStartsOn: 1 })
      return { from: format(prevStart, 'yyyy-MM-dd'), to: format(prevEnd, 'yyyy-MM-dd') }
    }
    case 'month': {
      const prev = subMonths(today, 1)
      return {
        from: format(startOfMonth(prev), 'yyyy-MM-dd'),
        to: format(endOfMonth(prev), 'yyyy-MM-dd'),
      }
    }
    case 'prev_month': {
      const twoBack = subMonths(today, 2)
      return {
        from: format(startOfMonth(twoBack), 'yyyy-MM-dd'),
        to: format(endOfMonth(twoBack), 'yyyy-MM-dd'),
      }
    }
    case 'custom': {
      const fromD = parseISO(current.from)
      const toD   = parseISO(current.to)
      const days  = Math.round((toD.getTime() - fromD.getTime()) / 86400000) + 1
      const prevTo   = subDays(fromD, 1)
      const prevFrom = subDays(prevTo, days - 1)
      return { from: format(prevFrom, 'yyyy-MM-dd'), to: format(prevTo, 'yyyy-MM-dd') }
    }
  }
}

function changePct(current: number, prev: number): number | null {
  if (prev === 0) return null
  return Math.round(((current - prev) / prev) * 100)
}

function formatPercent(value: number) {
  if (!Number.isFinite(value)) return '0%'
  return `${Math.round(value)}%`
}

// ─── Constants ────────────────────────────────────────────────────────────────

const WEEK_DAYS  = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const HOURS      = [8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22]
const DOW_TO_IDX = [6, 0, 1, 2, 3, 4, 5] // JS getDay (0=Sun) → WEEK_DAYS index
function greeting() {
  const h = new Date().getHours()
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'
}

const DONUT_COLORS = ['#5b50c4', '#cc4486', '#9a83e0', '#5f9bdc', '#f0a35e', '#3fb187', '#6f6e87']
const STAFF_COLORS = ['bg-primary', 'bg-rose-400', 'bg-pink-400', 'bg-fuchsia-400', 'bg-purple-400', 'bg-violet-400']

const statusConfig: Record<string, { label: string; className: string }> = {
  pending:   { label: 'Pending',   className: 'bg-yellow-50 text-yellow-700 border-yellow-200' },
  confirmed: { label: 'Confirmed', className: 'bg-blue-50 text-blue-700 border-blue-200' },
  arrived:   { label: 'Arrived',   className: 'bg-violet-50 text-violet-700 border-violet-200' },
  in_service:{ label: 'In service', className: 'bg-pink-50 text-pink-700 border-pink-200' },
  completed: { label: 'Completed', className: 'bg-green-50 text-green-700 border-green-200' },
  cancelled: { label: 'Cancelled', className: 'bg-red-50 text-red-700 border-red-200' },
  no_show:   { label: 'No Show',   className: 'bg-gray-50 text-gray-600 border-gray-200' },
}

// ─── Sub-components ───────────────────────────────────────────────────────────

function ChangeBadge({ pct }: { pct: number | null }) {
  if (pct === null) return <span className="text-[10px] text-gray-400">N/A</span>
  if (pct === 0)
    return (
      <span className="inline-flex items-center gap-0.5 text-[10px] text-gray-400">
        <Minus className="w-2.5 h-2.5" />0%
      </span>
    )
  const up = pct > 0
  return (
    <span className={`inline-flex items-center gap-0.5 text-[10px] font-semibold ${up ? 'text-green-600' : 'text-red-500'}`}>
      {up ? <ArrowUpRight className="w-2.5 h-2.5" /> : <ArrowDownRight className="w-2.5 h-2.5" />}
      {up ? '+' : ''}{pct}%
    </span>
  )
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function ChartTooltip({ active, payload, label, formatAmount }: any) {
  if (!active || !payload?.length) return null
  return (
    <div className="bg-white border border-gray-200 rounded-lg px-3 py-2 shadow-lg text-sm dark:bg-gray-900 dark:border-gray-700">
      <p className="font-medium text-gray-700 dark:text-gray-300 mb-0.5">{label}</p>
      <p className="font-bold text-primary">{formatAmount(payload[0].value)}</p>
    </div>
  )
}

function SkeletonCard() {
  return (
    <Card className="border-gray-100">
      <CardContent className="pt-5 pb-4">
        <div className="w-10 h-10 rounded-xl bg-gray-100 animate-pulse mb-3" />
        <div className="h-5 bg-gray-100 rounded animate-pulse mb-1.5 w-3/4" />
        <div className="h-3 bg-gray-100 rounded animate-pulse w-1/2" />
      </CardContent>
    </Card>
  )
}

function EmptyState({ icon: Icon, message }: { icon: React.ElementType; message: string }) {
  return (
    <div className="flex flex-col items-center justify-center h-40 text-gray-400">
      <Icon className="w-8 h-8 mb-2 opacity-30" />
      <p className="text-sm text-center">{message}</p>
    </div>
  )
}

// ─── Main Component ───────────────────────────────────────────────────────────

// H-1: shape of the sales_report RPC (tax-excluded, membership-aware; the single source of truth)
/** One period of public.dashboard_finance (definitions in the 20261229a database update) */
type DashMoney = {
  gross: number; discounts: number; net: number; tax: number; tax_sales: number; tax_gift_cards: number; tax_packages: number
  tips: number; transactions: number; avg_ticket: number; services: number; products: number; memberships: number
  refunds_processed: number; refunds_processed_amount: number; appointments: number; appointments_completed: number
  appointments_cancelled: number; appointments_no_show: number; cash_collected: number; card_collected: number; money_collected: number
  gift_cards_sold: number; packages_sold: number
  clients: number; clients_new: number; clients_returning: number; rebook_visits: number; rebooked: number
  service_checkouts: number; retail_attached: number; appointments_due: number; no_shows: number; appointments_all: number; cancelled: number
}
type DashProfit = {
  basis: string; cogs: number; gross_profit: number; expenses: number; payroll: number; net_profit: number; previous_net_profit: number
  payroll_missing_months: number; branch_filtered: boolean; money_in: number; money_out: number
}
type Attention = { key: string; level: 'high' | 'medium' | 'low'; count: number; amount?: number; title: string; detail: string; href: string }
type DashFinance = {
  current: DashMoney; previous: DashMoney; previous_range: { from: string; to: string }
  last30: { from: string; to: string; avg_daily_net: number; avg_daily_transactions: number; avg_ticket: number; avg_daily_tax: number }
  cash_drawer: { open_tills: number; expected: number | null } | null
  profit?: DashProfit | null
  business_today?: string
  all_branches: boolean
}

type SalesRpt = {
  total: number; gross: number; services: number; products: number
  discounts: number; memberships: number; tax: number
}

export default function DashboardPage() {
  const phonePrefix = usePhonePrefix()
  const { role, ownerId, enabledModules, branchIds } = useUserContext()
  const { isDismissed, dismiss } = useDismissed(ownerId)
  const { formatAmount, currency } = useCurrency()
  const router = useRouter()
  const modOn = useCallback(
    (mod: string) => !enabledModules || enabledModules.includes(mod),
    [enabledModules],
  )

  // ── Static state (loaded once) ────────────────────────────────────────────
  const [salonName, setSalonName]           = useState('')
  const [branches, setBranches]             = useState<Branch[]>([])
  const [lowStockItems, setLowStockItems]   = useState<LowStockItem[]>([])
  const [stockSummary, setStockSummary]     = useState<{ value: number; items: number; used30: number } | null>(null)
  const [birthdayClients, setBirthdayClients] = useState<{ name: string; phone: string | null }[]>([])
  const [avgRating, setAvgRating]           = useState(0)
  const [totalReviews, setTotalReviews]     = useState(0)
  const [trendAppts, setTrendAppts]         = useState<{ id?: string; client_phone?: string | null; appointment_date: string; business_date?: string | null; total_amount?: number | null; branch_id?: string | null; billed?: boolean }[]>([])
  const [trendWalkIns, setTrendWalkIns]     = useState<{ total: number; tax_amount?: number | null; created_at: string; business_date?: string | null; branch_id?: string | null; appointment_id?: string | null; payment_status?: string | null; client_phone?: string | null }[]>([])
  const [trendMemTx, setTrendMemTx]         = useState<MembershipTxRow[]>([])
  const [todayAppts, setTodayAppts]         = useState<AppRow[]>([])
  const [expiringItems, setExpiringItems]   = useState<ExpiringItem[]>([])
  const [staticLoading, setStaticLoading]   = useState(true)

  // ── Period state (reloaded on filter change) ──────────────────────────────
  const [currentPeriod, setCurrentPeriod]   = useState<PeriodData | null>(null)
  // the salon's time zone (for hours of the day) and today's business day (for every date filter)
  const [salonTz, setSalonTz]               = useState('UTC')
  const [bizToday, setBizToday]             = useState(() => format(new Date(), 'yyyy-MM-dd'))
  const [prevPeriod, setPrevPeriod]         = useState<PeriodData | null>(null)
  const [periodLoading, setPeriodLoading]   = useState(false)

  // ── UI state ──────────────────────────────────────────────────────────────
  const [activeFilter, setActiveFilter]     = useState<FilterType>('month')
  const [customFrom, setCustomFrom]         = useState('')
  const [customTo, setCustomTo]             = useState('')
  const [showCustomPicker, setShowCustomPicker] = useState(false)
  const [activeBranch, setActiveBranch]     = useState('all')
  // Business insights tile (last 30 days, from the insights engine); null = not available → simple checks below
  const [smartInsights, setSmartInsights] = useState<Insight[] | null>(null)
  const [pnlNet, setPnlNet]                 = useState<number | null>(null)
  // H-1: authoritative revenue from the Sales report RPC (single source of truth across screens)
  const [salesRpt, setSalesRpt]             = useState<SalesRpt | null>(null)
  const [prevSalesRpt, setPrevSalesRpt]     = useState<SalesRpt | null>(null)
  // Money summary: the same figures as Reports (public.dashboard_finance); null = not available (older database or no access)
  const [fin, setFin]                       = useState<DashFinance | null>(null)
  const [attention, setAttention]           = useState<Attention[]>([])
  const [trendYear, setTrendYear]           = useState(() => new Date().getFullYear())
  // ── Layout: the person's own, else the salon default, else the standard order ──
  const [layoutData, setLayoutData] = useState<LayoutData | null>(null)
  const [customizing, setCustomizing] = useState(false)
  useEffect(() => {
    if (!ownerId) return
    createClient().rpc('dashboard_layout_get').then(({ data, error }) => { if (!error && data) setLayoutData(data as LayoutData) })
  }, [ownerId])
  const layoutItems = useMemo(
    () => resolveLayout(layoutData?.mine ?? layoutData?.salon ?? null, (w) => !w.module || modOn(w.module)),
    [layoutData, modOn],
  )
  const [liveTime, setLiveTime]             = useState(() => format(new Date(), 'h:mm a'))

  // ── Live clock ────────────────────────────────────────────────────────────
  useEffect(() => {
    const t = setInterval(() => setLiveTime(format(new Date(), 'h:mm a')), 60000)
    return () => clearInterval(t)
  }, [])

  // ── Role guard ────────────────────────────────────────────────────────────
  useEffect(() => {
    if (!['owner', 'regional_manager', 'manager'].includes(role)) {
      router.replace('/appointments')
    }
  }, [role, router])

  // ── Fetch one period's data ───────────────────────────────────────────────
  const fetchPeriod = useCallback(
    async (r: { from: string; to: string }): Promise<PeriodData> => {
      const supabase = createClient()
      // every sale carries the business day it belongs to (a 1 AM checkout in a late-night salon counts on the evening before)
      const [apptRes, walkInRes, expenseRes, memTxRes] = await Promise.all([
        pageAll(() => supabase
          .from('appointments')
          .select('id, client_name, client_phone, service_id, staff_id, branch_id, appointment_date, business_date, appointment_time, status, payment_method, total_amount, discount_amount, services(id, name, price), staff(id, name)')
          .eq('user_id', ownerId)
          .gte('business_date', r.from)
          .lte('business_date', r.to)),
        pageAll(() => supabase
          .from('walk_ins')
          .select('id, client_name, client_phone, staff_id, branch_id, total, created_at, business_date, payment_method, discount_amount, tax_amount, loyalty_redeemed, appointment_id, payment_status, service_total, product_total, gift_card_amount, staff(id, name)')
          .eq('user_id', ownerId)
          .gte('business_date', r.from)
          .lte('business_date', r.to)),
        modOn('expenses')
          ? supabase
              .from('expenses')
              .select('amount, branch_id, category, approval_status')
              .eq('user_id', ownerId)
              .gte('expense_date', r.from)
              .lte('expense_date', r.to)
          : Promise.resolve({ data: [] }),
        modOn('memberships')
          ? membershipSales(supabase, ownerId, r.from, r.to)
          : Promise.resolve({ data: [] }),
      ])

      // split payments: shared across their methods in the payment breakdown
      const splits = await loadSplits(supabase, ownerId, r.from, r.to)
      const walkInRows = ((walkInRes.data as unknown as WalkInRow[]) ?? []).map((w) => (splits.has(w.id) ? { ...w, payment_split: splits.get(w.id) } : w))
      const appts = (apptRes.data as unknown as AppRow[]) ?? []
      // an appointment checked out on a different day (served before midnight, paid after) is still paid:
      // find its checkout wherever it falls, so it is never counted again at its booking price
      const inRange = new Set(walkInRows.map((w) => w.appointment_id).filter(Boolean) as string[])
      const outside = appts.filter((a) => a.status === 'completed' && a.id && !inRange.has(a.id)).map((a) => a.id as string)
      const paidElsewhere = new Set<string>()
      for (let i = 0; i < outside.length; i += 200) {
        const { data: linked } = await supabase.from('walk_ins').select('appointment_id')
          .eq('user_id', ownerId).in('appointment_id', outside.slice(i, i + 200))
        for (const l of (linked ?? []) as { appointment_id: string | null }[]) if (l.appointment_id) paidElsewhere.add(l.appointment_id)
      }
      const rec0 = reconcile(appts, walkInRows, salonTz)
      const rec = { ...rec0, appts: rec0.appts.map((a) => (a.id && paidElsewhere.has(a.id) ? { ...a, billed: true } : a)) }
      const walkIns = rec.sales
      const walkInIds = walkIns.map(w => w.id)

      let walkInServices: WalkInServiceRow[] = []
      if (walkInIds.length > 0) {
        // L-3: walk_in_services has no quantity column (one row per service); fetch in chunks so a
        // busy month's id list can't exceed URL limits.
        for (let i = 0; i < walkInIds.length; i += 200) {
          const { data: wisData } = await supabase
            .from('walk_in_services')
            .select('walk_in_id, service_id, price, service_name, services(id, name, price)')
            .in('walk_in_id', walkInIds.slice(i, i + 200))
          walkInServices = walkInServices.concat((wisData as unknown as WalkInServiceRow[]) ?? [])
        }
      }

      // gift cards sold in the period; refunded ones drop out (older databases: no gift cards → nothing shown)
      const gcRes = await supabase.from('gift_cards').select('initial_amount, branch_id, refunded_at')
        .eq('owner_id', ownerId).gte('business_date', r.from).lte('business_date', r.to)
      const giftCards = gcRes.error ? [] : ((gcRes.data ?? []) as { initial_amount: number; branch_id: string | null; refunded_at: string | null }[])
        .filter((g) => !g.refunded_at).map((g) => ({ initial_amount: Number(g.initial_amount), branch_id: g.branch_id }))

      // points redeemed at checkout are already deducted from each sale; count them from the sales themselves
      const loyaltyRedeemed = walkIns.reduce((s, w) => s + Number(w.loyalty_redeemed ?? 0), 0)

      return {
        appts: rec.appts,
        walkIns,
        walkInServices,
        // stock purchases are an asset until used/sold (see P&L); pending team expenses aren't counted yet
        expenses: ((expenseRes.data as ExpenseRow[]) ?? []).filter(e => e.category !== 'inventory' && (e.approval_status ?? 'approved') === 'approved'),
        membershipTx: (memTxRes.data as MembershipTxRow[]) ?? [],
        loyaltyRedeemed,
        giftCards,
      }
    },
    [ownerId, modOn, salonTz],
  )

  // ── Load static data once ─────────────────────────────────────────────────
  useEffect(() => {
    if (!ownerId) return
    void (async () => {
      const supabase = createClient()
      const [{ data: tzRow }, { data: bd }] = await Promise.all([
        supabase.from('profiles').select('salon_timezone').eq('id', ownerId).maybeSingle(),
        supabase.rpc('business_today', { p_branch: null }),
      ])
      const tz       = (tzRow as { salon_timezone?: string | null } | null)?.salon_timezone || 'UTC'
      setSalonTz(tz)
      // business day from the database; before the 20261230a update, the salon's calendar date
      const biz      = typeof bd === 'string' ? bd : nowInZone(tz).date
      setBizToday(biz)
      const today    = salonToday(biz)
      const todayStr = format(today, 'yyyy-MM-dd')
      const yearStart  = `${today.getFullYear()}-01-01`
      const sevenDays  = format(addDays(today, 7), 'yyyy-MM-dd')
      const thisMonth  = today.getMonth()

      const [
        profileRes, branchRes, inventoryRes, reviewRes, clientBdayRes,
        trendApptRes, trendWalkInRes, trendMemTxRes,
        todayApptRes, expiringMemRes, expiringPkgRes, staffBdayRes,
      ] = await Promise.all([
        supabase.from('profiles').select('salon_name').eq('id', ownerId).single(),
        supabase.from('branches').select('*').eq('user_id', ownerId).order('name'),
        supabase.from('inventory_items').select('id, name, quantity, reorder_level, unit, cost_price').eq('user_id', ownerId),
        supabase.from('reviews').select('rating').eq('user_id', ownerId),
        supabase.from('clients').select('name, phone, birthday').eq('user_id', ownerId).not('birthday', 'is', null),
        supabase.from('appointments')
          .select('id, client_phone, appointment_date, business_date, branch_id, total_amount')
          .eq('user_id', ownerId)
          .eq('status', 'completed')
          .gte('business_date', yearStart),
        supabase.from('walk_ins')
          .select('total, tax_amount, created_at, business_date, branch_id, appointment_id, payment_status, client_phone')
          .eq('user_id', ownerId)
          .gte('business_date', yearStart),
        membershipSales(supabase, ownerId, yearStart, null),
        supabase.from('appointments')
          .select('id, client_name, client_phone, service_id, staff_id, branch_id, appointment_date, appointment_time, status, payment_method, total_amount, discount_amount, services(id, name, price), staff(id, name)')
          .eq('user_id', ownerId)
          .eq('business_date', todayStr)
          .order('appointment_time', { ascending: true }),
        supabase.from('client_memberships')
          .select('client_name, client_phone, next_billing_date, membership_plans(name)')
          .eq('owner_id', ownerId)
          .eq('status', 'active')
          .gte('next_billing_date', todayStr)
          .lte('next_billing_date', sevenDays),
        supabase.from('client_packages')
          .select('client_name, client_phone, expiry_date, packages(name)')
          .eq('owner_id', ownerId)
          .eq('status', 'active')
          .gte('expiry_date', todayStr)
          .lte('expiry_date', sevenDays),
        supabase.from('staff').select('id, name, birthday').eq('user_id', ownerId).not('birthday', 'is', null),
      ])

      setSalonName(profileRes.data?.salon_name ?? '')
      {
        const all = (branchRes.data as Branch[]) ?? []
        const mine = branchIds && branchIds.length ? all.filter((b) => branchIds.includes(b.id)) : all
        setBranches(mine)
        if (branchIds && branchIds.length === 1 && mine.length === 1) setActiveBranch(mine[0].id)
      }

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const low = (inventoryRes.data ?? []).filter((i: any) => Number(i.quantity) <= Number(i.reorder_level))
      setLowStockItems(low as LowStockItem[])
      {
        const items = (inventoryRes.data ?? []) as { id: string; quantity: number; cost_price: number | null }[]
        const cost = new Map(items.map((i) => [i.id, Number(i.cost_price ?? 0)]))
        const since = new Date(); since.setDate(since.getDate() - 30)
        const { data: moves } = await supabase.from('stock_adjustments').select('item_id, adjustment, unit_cost, kind')
          .eq('user_id', ownerId).in('kind', ['service', 'sold', 'used']).gte('created_at', since.toISOString()).limit(5000)
        const used30 = ((moves ?? []) as { item_id: string; adjustment: number; unit_cost: number | null }[])
          .reduce((a, m) => a + -Number(m.adjustment) * Number(m.unit_cost ?? cost.get(m.item_id) ?? 0), 0)
        setStockSummary({ items: items.length, used30, value: items.reduce((a, i) => a + Math.max(Number(i.quantity) || 0, 0) * Number(i.cost_price ?? 0), 0) })
      }

      const reviews = (reviewRes.data ?? []) as { rating: number }[]
      setTotalReviews(reviews.length)
      setAvgRating(reviews.length > 0 ? reviews.reduce((s, r) => s + r.rating, 0) / reviews.length : 0)

      const bClients = ((clientBdayRes.data ?? []) as { name: string; phone: string | null; birthday: string }[])
        .filter(c => c.birthday && new Date(c.birthday + 'T00:00:00').getMonth() === thisMonth)
      setBirthdayClients(bClients)

      {
        const t = reconcile((trendApptRes.data as unknown as typeof trendAppts) ?? [], (trendWalkInRes.data as unknown as typeof trendWalkIns) ?? [], tz)
        setTrendAppts(t.appts); setTrendWalkIns(t.sales)
      }
      setTrendMemTx((trendMemTxRes.data as MembershipTxRow[]) ?? [])
      setTodayAppts((todayApptRes.data as unknown as AppRow[]) ?? [])

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const expMem = ((expiringMemRes.data ?? []) as any[]).map(m => ({
        client_name: m.client_name as string,
        client_phone: m.client_phone as string | null,
        expires_at: m.next_billing_date as string,
        plan_name: (m.membership_plans?.name ?? 'Membership') as string,
        type: 'membership' as const,
      }))
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const expPkg = ((expiringPkgRes.data ?? []) as any[]).map(p => ({
        client_name: p.client_name as string,
        client_phone: p.client_phone as string | null,
        expires_at: p.expiry_date as string,
        plan_name: (p.packages?.name ?? 'Package') as string,
        type: 'package' as const,
      }))
      setExpiringItems([...expMem, ...expPkg].sort((a, b) => a.expires_at.localeCompare(b.expires_at)))

      // Staff birthday notification
      const todayMMDD = format(today, 'MM-dd')
      const bdayStaff = ((staffBdayRes.data ?? []) as { id: string; name: string; birthday: string }[])
        .filter(s => s.birthday && format(new Date(s.birthday + 'T00:00:00'), 'MM-dd') === todayMMDD)
      if (bdayStaff.length > 0) {
        const { count } = await supabase
          .from('notifications').select('id', { count: 'exact', head: true })
          .eq('user_id', ownerId).eq('type', 'staff_birthday').gte('created_at', zoneDayRange(todayStr, todayStr, tz).from)
        if (!count) {
          void Promise.all(bdayStaff.map(s =>
            supabase.from('notifications').insert({
              user_id: ownerId, type: 'staff_birthday',
              title: 'Staff Birthday Today! 🎂',
              message: `${s.name}'s birthday is today. Wish them well!`,
              link: '/staff',
            })
          ))
        }
      }

      // Low stock notification
      if (low.length > 0) {
        const { count } = await supabase
          .from('notifications').select('id', { count: 'exact', head: true })
          .eq('user_id', ownerId).eq('type', 'low_inventory').gte('created_at', zoneDayRange(todayStr, todayStr, tz).from)
        if (!count) {
          supabase.from('notifications').insert({
            user_id: ownerId, type: 'low_inventory',
            title: 'Low Inventory Alert',
            message: `${low.length} item(s) running low: ${(low as LowStockItem[]).slice(0, 2).map(i => i.name).join(', ')}`,
            link: '/inventory',
          }).then(() => {})
        }
      }

      setStaticLoading(false)
    })()
  }, [ownerId]) // eslint-disable-line react-hooks/exhaustive-deps

  // ── A branch can end its business day at a different time: follow the selected branch ──
  useEffect(() => {
    if (staticLoading || !ownerId) return
    void createClient().rpc('business_today', { p_branch: activeBranch === 'all' ? null : activeBranch })
      .then(({ data, error }) => { if (!error && typeof data === 'string') setBizToday((d) => (d === data ? d : data)) })
  }, [activeBranch, staticLoading, ownerId])

  // ── Reload period data whenever filter or dates change ────────────────────
  useEffect(() => {
    if (staticLoading || !ownerId) return
    const range = getDateRange(activeFilter, customFrom, customTo, bizToday)
    if (!range) return
    const prevRange = getPrevDateRange(activeFilter, range, bizToday)
    setPeriodLoading(true)
    Promise.all([fetchPeriod(range), fetchPeriod(prevRange)])
      .then(([curr, prev]) => {
        setCurrentPeriod(curr)
        setPrevPeriod(prev)
      })
      .finally(() => setPeriodLoading(false))
  }, [activeFilter, customFrom, customTo, staticLoading, ownerId, fetchPeriod, bizToday])

  // ── Net profit from the P&L (includes the cost of products used and sold) ──
  useEffect(() => {
    if (staticLoading || !ownerId || !modOn('expenses')) return
    const range = getDateRange(activeFilter, customFrom, customTo, bizToday)
    if (!range) return
    createClient().rpc('pnl_report', { p_from: range.from, p_to: range.to, p_branch: activeBranch === 'all' ? null : activeBranch })
      .then(({ data, error }) => setPnlNet(error || !data ? null : Number((data as { net_profit: number }).net_profit)))
  }, [activeFilter, customFrom, customTo, activeBranch, staticLoading, ownerId, salonTz, bizToday]) // eslint-disable-line react-hooks/exhaustive-deps

  // ── H-1: authoritative revenue from the Sales report RPC, for the period + active branch ──
  // Every screen (Dashboard, Sales report, legacy Reports) reads the same figures so they agree.
  useEffect(() => {
    if (staticLoading || !ownerId) return
    const range = getDateRange(activeFilter, customFrom, customTo, bizToday)
    if (!range) return
    const prevRange = getPrevDateRange(activeFilter, range, bizToday)
    const sb = createClient()
    const br = activeBranch === 'all' ? null : activeBranch
    const asRpt = (data: unknown): SalesRpt | null => {
      if (!data || typeof data !== 'object') return null
      const d = data as Record<string, unknown>
      return {
        total: Number(d.total ?? 0), gross: Number(d.gross ?? 0),
        services: Number(d.services ?? 0), products: Number(d.products ?? 0),
        discounts: Number(d.discounts ?? 0), memberships: Number(d.memberships ?? 0),
        tax: Number(d.tax ?? 0),
      }
    }
    // the shared money figures (same as Reports); fall back to the Sales report function on an older database
    void sb.rpc('dashboard_finance', {
      p_from: range.from, p_to: range.to, p_branches: br ? [br] : null,
      p_prev_from: prevRange?.from ?? null, p_prev_to: prevRange?.to ?? null,
    }).then(async (f) => {
      if (!f.error && f.data) {
        const d = f.data as DashFinance
        setFin(d)
        void sb.rpc('dashboard_attention', { p_branches: br ? [br] : null })
          .then(({ data: a, error: ae }) => setAttention(ae || !a ? [] : ((a as { items?: Attention[] }).items ?? [])))
        const fromFin = (m: DashMoney): SalesRpt => ({ total: m.net, gross: m.gross, services: m.services, products: m.products, discounts: m.discounts, memberships: m.memberships, tax: m.tax })
        setSalesRpt(fromFin(d.current)); setPrevSalesRpt(prevRange ? fromFin(d.previous) : null)
        return
      }
      setFin(null)
      const [c, p] = await Promise.all([
        sb.rpc('sales_report', { p_from: range.from, p_to: range.to, p_branch: br }),
        prevRange ? sb.rpc('sales_report', { p_from: prevRange.from, p_to: prevRange.to, p_branch: br }) : Promise.resolve({ data: null, error: null }),
      ])
      setSalesRpt(c.error ? null : asRpt(c.data))
      setPrevSalesRpt(p.error ? null : asRpt(p.data))
    })
  }, [activeFilter, customFrom, customTo, activeBranch, staticLoading, ownerId, bizToday])

  // ── Reload trend when year changes ────────────────────────────────────────
  useEffect(() => {
    if (staticLoading || !ownerId || trendYear === parseISO(bizToday).getFullYear()) return
    const supabase = createClient()
    const yStart = `${trendYear}-01-01`
    const yEnd   = `${trendYear}-12-31`
    void Promise.all([
      supabase.from('appointments').select('id, client_phone, appointment_date, business_date, branch_id, total_amount')
        .eq('user_id', ownerId).eq('status', 'completed')
        .gte('business_date', yStart).lte('business_date', yEnd),
      supabase.from('walk_ins').select('total, tax_amount, created_at, business_date, branch_id, appointment_id, payment_status, client_phone')
        .eq('user_id', ownerId)
        .gte('business_date', yStart).lte('business_date', yEnd),
      membershipSales(supabase, ownerId, yStart, yEnd),
    ]).then(([a, w, m]) => {
      const t = reconcile((a.data as unknown as typeof trendAppts) ?? [], (w.data as unknown as typeof trendWalkIns) ?? [], salonTz)
      setTrendAppts(t.appts); setTrendWalkIns(t.sales)
      setTrendMemTx((m.data as MembershipTxRow[]) ?? [])
    })
  }, [trendYear, staticLoading, ownerId, salonTz, bizToday])

  // ── Branch filter helper ──────────────────────────────────────────────────
  function bFilter<T extends { branch_id?: string | null }>(arr: T[]): T[] {
    return activeBranch === 'all' ? arr : arr.filter(i => i.branch_id === activeBranch)
  }

  // ── Period metrics ────────────────────────────────────────────────────────
  const metrics = useMemo(() => {
    if (!currentPeriod) return null
    const appts    = bFilter(currentPeriod.appts)
    const walkIns  = bFilter(currentPeriod.walkIns)
    const expenses = bFilter(currentPeriod.expenses)
    const memTx    = currentPeriod.membershipTx

    const completed     = appts.filter(a => a.status === 'completed')
    const apptRevenue   = completed.reduce((s, a) => s + apptValue(a), 0)
    // sales are stored after discounts; add them back so "revenue" is before discounts and net revenue matches the Sales report
    const walkInRevenue = walkIns.reduce((s, w) => s + saleValue(w) + Number(w.discount_amount ?? 0) + Number(w.loyalty_redeemed ?? 0), 0)
    // H-1: when the Sales report RPC has loaded, use its authoritative, tax-excluded,
    // membership-aware figures so every screen agrees; otherwise fall back to the local calc.
    const rpt           = salesRpt
    const memRevenue    = rpt ? rpt.memberships : memTx.reduce((s, t) => s + Number(t.amount ?? 0), 0)
    const totalRevenue  = rpt ? rpt.total + rpt.discounts : apptRevenue + walkInRevenue + memRevenue
    const discounts     = rpt ? rpt.discounts
                        : completed.filter(a => !a.billed).reduce((s, a) => s + Number(a.discount_amount ?? 0), 0)
                          + walkIns.reduce((s, w) => s + Number(w.discount_amount ?? 0), 0)
    const loyalty       = rpt ? 0 : currentPeriod.loyaltyRedeemed  // sales_report folds loyalty into discounts
    const netRevenue    = rpt ? rpt.total : Math.max(0, totalRevenue - discounts - loyalty)
    const totalExpenses = expenses.reduce((s, e) => s + Number(e.amount ?? 0), 0)
    const netProfit     = netRevenue - totalExpenses
    const productSales  = rpt ? rpt.products : walkIns.reduce((s, w) => {
      const gross = Number(w.service_total ?? 0) + Number(w.product_total ?? 0)
      return s + (gross > 0 ? saleValue(w) * Number(w.product_total ?? 0) / gross : 0)
    }, 0)
    const serviceSales  = rpt ? rpt.services : Math.max(0, netRevenue - memTx.reduce((s, t) => s + Number(t.amount ?? 0), 0) - productSales)

    // Paying clients in the period: paid checkouts + completed appointments paid without a checkout (no cancelled or no-show bookings).
    // Phones are compared by national number (lib/phone.ts) so 0300…, +92300… and spaced numbers are one client.
    const phones = new Set<string>()
    // (an appointment paid at checkout is counted through its sale, on the day it was paid, like its revenue)
    const unbilled = completed.filter(a => !a.billed)
    unbilled.forEach(a => { const d = phoneDigits(a.client_phone); if (d) phones.add(d) })
    walkIns.forEach(w => { const d = phoneDigits(w.client_phone); if (d) phones.add(d) })
    // Fallback: unique names if phone not available
    const names = new Set<string>()
    unbilled.forEach(a => { if (!phoneDigits(a.client_phone) && a.client_name) names.add(a.client_name.trim().toLowerCase()) })
    walkIns.forEach(w => { if (!phoneDigits(w.client_phone) && w.client_name) names.add(w.client_name.trim().toLowerCase()) })
    const uniqueClients = phones.size + names.size
    // with the shared figures: transactions = checkouts + paid appointments billed without one; average = net ÷ transactions
    const totalOrders = fin ? fin.current.transactions : completed.length + walkIns.length
    const avgTicket = fin ? fin.current.avg_ticket : totalOrders > 0 ? totalRevenue / totalOrders : 0
    // Completion: of the appointments that are due, how many were completed. Bookings still ahead
    // (today or later, not yet completed, cancelled or no-show) are left out so they don't drag it down.
    const today = bizToday
    const due = appts.filter(a => a.appointment_date < today || ['completed', 'cancelled', 'no_show'].includes(a.status))
    const completionRate = due.length > 0 ? (completed.length / due.length) * 100 : 0
    const discountRate = totalRevenue > 0 ? ((discounts + loyalty) / totalRevenue) * 100 : 0
    const revenuePerClient = uniqueClients > 0 ? totalRevenue / uniqueClients : 0
    // how revenue was paid: part of it came from gift cards bought earlier (not new money today)
    const giftPaid = walkIns.reduce((s, w) => s + Number(w.gift_card_amount ?? 0), 0)
    const giftSold = bFilter(currentPeriod.giftCards ?? []).reduce((s, g) => s + g.initial_amount, 0)

    return {
      giftPaid,
      giftSold,
      apptCount: appts.length,
      walkInCount: walkIns.length,
      completedCount: completed.length,
      totalRevenue,
      apptRevenue,
      walkInRevenue,
      memRevenue,
      memSold: memTx.length,
      discounts,
      loyalty,
      netRevenue,
      totalExpenses,
      netProfit,
      serviceSales,
      productSales,
      uniqueClients,
      totalOrders,
      avgTicket,
      completionRate,
      discountRate,
      revenuePerClient,
    }
  }, [currentPeriod, activeBranch, salesRpt, fin, salonTz, bizToday]) // eslint-disable-line react-hooks/exhaustive-deps

  const prevMetrics = useMemo(() => {
    if (!prevPeriod) return null
    const appts   = bFilter(prevPeriod.appts)
    const walkIns = bFilter(prevPeriod.walkIns)
    const memTx   = prevPeriod.membershipTx

    const completed   = appts.filter(a => a.status === 'completed')
    const apptRev     = completed.reduce((s, a) => s + apptValue(a), 0)
    const walkinRev   = walkIns.reduce((s, w) => s + saleValue(w) + Number(w.discount_amount ?? 0) + Number(w.loyalty_redeemed ?? 0), 0)
    const memRev      = memTx.reduce((s, t) => s + Number(t.amount ?? 0), 0)
    // H-1: authoritative prior-period revenue from the Sales report RPC (for the comparison delta)
    const totalRevenue = prevSalesRpt ? prevSalesRpt.total + prevSalesRpt.discounts : apptRev + walkinRev + memRev
    const totalOrders = fin ? fin.previous.transactions : completed.length + walkIns.length
    const phones = new Set<string>()
    completed.filter(a => !a.billed).forEach(a => { const d = phoneDigits(a.client_phone); if (d) phones.add(d) })
    walkIns.forEach(w => { const d = phoneDigits(w.client_phone); if (d) phones.add(d) })
    const avgTicket = fin ? fin.previous.avg_ticket : totalOrders > 0 ? totalRevenue / totalOrders : 0

    return {
      apptCount:    appts.length,
      walkInCount:  walkIns.length,
      totalRevenue,
      avgTicket,
      uniqueClients: phones.size,
    }
  }, [prevPeriod, activeBranch, prevSalesRpt, fin]) // eslint-disable-line react-hooks/exhaustive-deps

  // ── Service popularity ────────────────────────────────────────────────────
  const servicePopularity = useMemo(() => {
    if (!currentPeriod) return []
    const appts     = bFilter(currentPeriod.appts).filter(a => a.status === 'completed')
    const wiIds     = new Set(bFilter(currentPeriod.walkIns).map(w => w.id))
    const map       = new Map<string, { name: string; count: number; revenue: number }>()

    appts.forEach(a => {
      if (!a.services) return
      const name = a.services.name
      const rev  = apptValue(a)
      const prev = map.get(name)
      if (prev) { prev.count++; prev.revenue += rev }
      else map.set(name, { name, count: 1, revenue: rev })
    })

    currentPeriod.walkInServices
      .filter(wis => wiIds.has(wis.walk_in_id) && (wis.services || wis.service_name))
      .forEach(wis => {
        const name = wis.services?.name ?? wis.service_name ?? 'Deleted service'
        const rev  = Number(wis.price ?? wis.services?.price ?? 0)
        const prev = map.get(name)
        if (prev) { prev.count += 1; prev.revenue += rev }
        else map.set(name, { name, count: 1, revenue: rev })
      })

    return Array.from(map.values()).sort((a, b) => b.count - a.count).slice(0, 5)
  }, [currentPeriod, activeBranch]) // eslint-disable-line react-hooks/exhaustive-deps

  // ── Payment breakdown ─────────────────────────────────────────────────────
  const paymentBreakdown = useMemo(() => {
    if (!currentPeriod) return []
    const appts   = bFilter(currentPeriod.appts).filter(a => a.status === 'completed')
    const walkIns = bFilter(currentPeriod.walkIns)
    const map     = new Map<string, number>()
    appts.forEach(a => {
      const m = a.payment_method ?? 'cash'
      map.set(m, (map.get(m) ?? 0) + apptValue(a))
    })
    walkIns.forEach(w => {
      for (const part of shareByMethod(w.payment_method ?? 'cash', w.payment_split, saleValue(w))) map.set(part.method, (map.get(part.method) ?? 0) + part.amount)
    })
    return Array.from(map.entries())
      .map(([method, amount]) => ({
        method: methodWords(method).replace(/^./, (c) => c.toUpperCase()),
        amount,
      }))
      .filter(e => e.amount > 0)
      .sort((a, b) => b.amount - a.amount)
  }, [currentPeriod, activeBranch]) // eslint-disable-line react-hooks/exhaustive-deps

  // ── Staff performance ─────────────────────────────────────────────────────
  const staffPerformance = useMemo(() => {
    if (!currentPeriod) return []
    const appts   = bFilter(currentPeriod.appts)
    const walkIns = bFilter(currentPeriod.walkIns)
    const map     = new Map<string, { name: string; appts: number; walkIns: number; revenue: number }>()

    appts.filter(a => a.staff).forEach(a => {
      const name = a.staff!.name
      const rev  = a.status === 'completed' ? apptValue(a) : 0
      const prev = map.get(name)
      if (prev) { prev.appts++; prev.revenue += rev }
      else map.set(name, { name, appts: 1, walkIns: 0, revenue: rev })
    })

    walkIns.filter(w => w.staff).forEach(w => {
      const name = w.staff!.name
      const rev  = saleValue(w)
      const prev = map.get(name)
      if (prev) { prev.walkIns++; prev.revenue += rev }
      else map.set(name, { name, appts: 0, walkIns: 1, revenue: rev })
    })

    return Array.from(map.values()).sort((a, b) => b.revenue - a.revenue)
  }, [currentPeriod, activeBranch]) // eslint-disable-line react-hooks/exhaustive-deps

  // ── Sales by source ───────────────────────────────────────────────────────
  const salesBySource = useMemo(() => {
    if (!metrics) return []
    const entries = [
      { name: 'Appointments', value: metrics.apptRevenue,  color: '#5b50c4' },
      { name: 'Walk-Ins',     value: metrics.walkInRevenue, color: '#cc4486' },
    ]
    if (modOn('memberships') && metrics.memRevenue > 0)
      entries.push({ name: 'Memberships', value: metrics.memRevenue, color: '#9a83e0' })
    return entries.filter(e => e.value > 0)
  }, [metrics, modOn])

  // ── 12-month trend ────────────────────────────────────────────────────────
  const revenueTrendData = useMemo(
    () =>
      Array.from({ length: 12 }, (_, i) => {
        const d   = new Date(trendYear, i, 1)
        const mon = format(d, 'yyyy-MM')
        const apptRev   = trendAppts
          .filter(a => a.appointment_date.startsWith(mon) && (activeBranch === 'all' || a.branch_id === activeBranch))
          .reduce((s, a) => s + (a.billed ? 0 : Number(a.total_amount ?? 0)), 0)
        const wiRev = trendWalkIns
          .filter(w => (w.business_date ?? zoneParts(w.created_at, salonTz).date).startsWith(mon) && (activeBranch === 'all' || w.branch_id === activeBranch))
          .reduce((s, w) => s + saleValue(w), 0)
        const memRev = trendMemTx
          .filter(t => (t.business_date ?? zoneParts(t.created_at, salonTz).date).startsWith(mon))
          .reduce((s, t) => s + Number(t.amount ?? 0), 0)
        return { month: format(d, 'MMM'), revenue: apptRev + wiRev + memRev }
      }),
    [trendAppts, trendWalkIns, trendMemTx, activeBranch, trendYear, salonTz],
  )

  const dailySalesData = useMemo(() => {
    if (!currentPeriod) return []
    const range = getDateRange(activeFilter, customFrom, customTo, bizToday)
    if (!range) return []
    const from = parseISO(range.from)
    const to = parseISO(range.to)
    const days = Math.max(1, Math.round((to.getTime() - from.getTime()) / 86400000) + 1)
    const buckets = new Map<string, { date: string; label: string; revenue: number; orders: number }>()

    Array.from({ length: days }, (_, i) => addDays(from, i)).forEach(day => {
      const key = format(day, 'yyyy-MM-dd')
      buckets.set(key, { date: key, label: days <= 10 ? format(day, 'MMM d') : format(day, 'd'), revenue: 0, orders: 0 })
    })

    bFilter(currentPeriod.appts)
      .filter(a => a.status === 'completed')
      .forEach(a => {
        const bucket = buckets.get(a.appointment_date)
        if (!bucket) return
        bucket.revenue += apptValue(a)
        bucket.orders += 1
      })

    bFilter(currentPeriod.walkIns).forEach(w => {
      const key = w.business_date ?? zoneParts(w.created_at, salonTz).date
      const bucket = buckets.get(key)
      if (!bucket) return
      bucket.revenue += saleValue(w)
      bucket.orders += 1
    })

    currentPeriod.membershipTx.forEach(t => {
      const key = t.business_date ?? zoneParts(t.created_at, salonTz).date
      const bucket = buckets.get(key)
      if (!bucket) return
      bucket.revenue += Number(t.amount ?? 0)
    })

    return Array.from(buckets.values())
  }, [currentPeriod, activeFilter, customFrom, customTo, activeBranch, salonTz, bizToday]) // eslint-disable-line react-hooks/exhaustive-deps

  const businessInsights = useMemo(() => {
    if (!metrics) return []
    const revenueChange = prevMetrics ? changePct(metrics.totalRevenue, prevMetrics.totalRevenue) : null
    const insights: { title: string; body: string; tone: 'good' | 'warn' | 'info'; href?: string }[] = []

    if (metrics.totalRevenue === 0) {
      insights.push({ title: 'No sales captured', body: 'Create appointments or walk-ins to start building live owner analytics.', tone: 'info', href: '/walkin' })
    } else if (revenueChange !== null && revenueChange >= 15) {
      insights.push({ title: 'Revenue momentum is strong', body: `Sales are up ${revenueChange}% versus the comparable period. Protect this pace with staff coverage.`, tone: 'good', href: '/calendar' })
    } else if (revenueChange !== null && revenueChange <= -15) {
      insights.push({ title: 'Revenue needs attention', body: `Sales are down ${Math.abs(revenueChange)}%. Check bookings, walk-ins, and top services before the period closes.`, tone: 'warn', href: '/reports?r=pnl' })
    }

    if (metrics.discountRate >= 12) {
      insights.push({ title: 'Discount leakage is high', body: `${formatPercent(metrics.discountRate)} of gross sales is going to discounts or loyalty redemptions. Review discount reasons.`, tone: 'warn', href: '/reports' })
    }

    if (metrics.completionRate > 0 && metrics.completionRate < 65) {
      insights.push({ title: 'Appointment completion is low', body: `Only ${formatPercent(metrics.completionRate)} of appointments are completed. Confirm no-shows and cancellations.`, tone: 'warn', href: '/appointments' })
    }

    if (lowStockItems.length > 0) {
      insights.push({ title: 'Inventory risk', body: `${lowStockItems.length} item(s) are low. Restock before high-demand services are affected.`, tone: 'warn', href: '/inventory' })
    }

    if (expiringItems.length > 0) {
      insights.push({ title: 'Retention opportunity', body: `${expiringItems.length} membership/package item(s) expire soon. Follow up before they lapse.`, tone: 'info', href: '/memberships' })
    }

    if (insights.length === 0) {
      insights.push({ title: 'Operations look steady', body: 'No urgent business exceptions found for this filter. Keep monitoring sales mix and staff performance.', tone: 'good', href: '/reports' })
    }

    return insights.slice(0, 4)
  }, [metrics, prevMetrics, lowStockItems.length, expiringItems.length])

  useEffect(() => {
    if (!ownerId) return
    let alive = true
    const to = salonToday(bizToday), from = subDays(to, 29)
    const iso = (d: Date) => format(d, 'yyyy-MM-dd')
    loadInsights(createClient(), { from: iso(from), to: iso(to), branch: activeBranch === 'all' ? null : activeBranch },
      (n) => formatMoney(n, currency, typeof navigator !== 'undefined' ? navigator.language : 'en-US'))
      .then((r) => {
        if (!alive) return
        if ('error' in r || !r.report.enoughData) { setSmartInsights(null); return }
        const top = r.report.priorities.length ? r.report.priorities : r.report.insights.slice(0, 3)
        setSmartInsights(top.slice(0, 3))
      })
      .catch(() => { if (alive) setSmartInsights(null) })
    return () => { alive = false }
  }, [ownerId, activeBranch, currency, bizToday])

  // ── Busy hours heatmap ────────────────────────────────────────────────────
  const peakHeatmap = useMemo(() => {
    if (!currentPeriod) return { map: {} as Record<string, number>, max: 1 }
    const hmap: Record<string, number> = {}
    bFilter(currentPeriod.appts).forEach(a => {
      if (!a.appointment_time) return
      const dow  = new Date(a.appointment_date + 'T00:00:00').getDay()
      const idx  = DOW_TO_IDX[dow]
      const hour = parseInt(a.appointment_time.split(':')[0])
      if (hour >= 8 && hour <= 22) hmap[`${idx}-${hour}`] = (hmap[`${idx}-${hour}`] ?? 0) + 1
    })
    bFilter(currentPeriod.walkIns).forEach(w => {
      const d    = zoneParts(w.created_at, salonTz)
      const idx  = DOW_TO_IDX[d.weekday]
      const hour = d.hour
      if (hour >= 8 && hour <= 22) hmap[`${idx}-${hour}`] = (hmap[`${idx}-${hour}`] ?? 0) + 1
    })
    const max = Math.max(...Object.values(hmap), 1)
    return { map: hmap, max }
  }, [currentPeriod, activeBranch, salonTz, bizToday]) // eslint-disable-line react-hooks/exhaustive-deps

  // ─── Skeleton loading ─────────────────────────────────────────────────────

  if (!['owner', 'regional_manager', 'manager'].includes(role)) return null

  if (staticLoading) {
    return (
      <div className="p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto space-y-6">
        <div className="h-10 bg-gray-100 rounded-xl animate-pulse w-64" />
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          {Array.from({ length: 4 }).map((_, i) => <SkeletonCard key={i} />)}
        </div>
        <div className="grid grid-cols-2 lg:grid-cols-3 gap-4">
          {Array.from({ length: 3 }).map((_, i) => <SkeletonCard key={i} />)}
        </div>
        <div className="flex items-center justify-center h-32">
          <BrandLoader />
        </div>
      </div>
    )
  }

  // ─── Render ───────────────────────────────────────────────────────────────

  const prevMonthName = format(subMonths(new Date(), 1), 'MMMM yyyy')
  const filterLabels: Record<FilterType, string> = {
    today: 'Today', week: 'This Week', month: 'This Month', prev_month: prevMonthName, custom: 'Custom',
  }
  const customLabel =
    activeFilter === 'custom' && customFrom && customTo
      ? `${format(parseISO(customFrom), 'MMM d')} – ${format(parseISO(customTo), 'MMM d, yyyy')}`
      : null

  const revPct    = prevMetrics ? changePct(metrics?.totalRevenue ?? 0, prevMetrics.totalRevenue) : null
  const apptPct   = prevMetrics ? changePct(metrics?.apptCount ?? 0, prevMetrics.apptCount) : null
  const wiPct     = prevMetrics ? changePct(metrics?.walkInCount ?? 0, prevMetrics.walkInCount) : null

  const PeriodLoader = () =>
    periodLoading ? <div className="h-full bg-gray-50 animate-pulse rounded min-h-[56px]" /> : null

  // ── The dashboard's cards (order and visibility come from the saved layout: Customize) ──
  // ── Money summary: shared definitions (see Reports). Tax and tips are shown apart from revenue. ──
  const fc = fin?.current, fp = fin?.previous
  const finTile = (label: string, value: string, opts: { sub?: React.ReactNode; pct?: number | null; hint: string; strong?: boolean; invert?: boolean } ) => (
    <div className={`rounded-xl border px-3 py-3 ${opts.strong ? 'border-primary/20 bg-primary/5' : 'border-gray-100 bg-gray-50'}`} title={opts.hint}>
      <div className="flex items-start justify-between gap-1">
        <p className="text-[11px] text-gray-500">{label}</p>
        {opts.pct !== undefined && (opts.invert && opts.pct
          // for discounts, less is better: the arrow shows the real change, the colour whether it is good
          ? <span className={`inline-flex items-center gap-0.5 text-[10px] font-semibold ${opts.pct < 0 ? 'text-green-600' : 'text-red-500'}`}>
              {opts.pct > 0 ? <ArrowUpRight className="w-2.5 h-2.5" /> : <ArrowDownRight className="w-2.5 h-2.5" />}{opts.pct > 0 ? '+' : ''}{opts.pct}%</span>
          : <ChangeBadge pct={opts.pct} />)}
      </div>
      <p className={`mt-0.5 font-bold tabular-nums text-gray-900 ${opts.strong ? 'text-xl' : 'text-lg'}`}>{value}</p>
      {opts.sub && <p className="mt-0.5 text-[10.5px] leading-tight text-gray-400">{opts.sub}</p>}
    </div>
  )
  const drawer = fin?.cash_drawer
  const pr = fin?.profit ?? null
  const margin = pr && fc && fc.net > 0 ? Math.round((pr.net_profit / fc.net) * 100) : null
  const profitNote = !pr ? null
    : pr.branch_filtered ? 'before payroll and costs not tied to a branch'
    : pr.payroll_missing_months > 0 ? 'staff pay not in yet: generate payroll'
    : 'after product costs, expenses and staff pay'
  const financeCard = fc && fp ? (
    <Card className="border-gray-100 overflow-hidden">
      <CardHeader className="pb-2 border-b border-gray-50">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <CardTitle className="text-base flex items-center gap-2"><ReceiptText className="w-4 h-4 text-primary" /> Money summary</CardTitle>
          <div className="flex items-center gap-3 text-xs text-gray-400">
            <span>{customLabel ?? filterLabels[activeFilter]}{fin && !fin.all_branches && activeBranch === 'all' ? ' · your branches' : ''}</span>
            <Link href="/reports?r=sales_summary" className="font-semibold text-primary hover:underline">Reports</Link>
          </div>
        </div>
      </CardHeader>
      <CardContent className="pt-4 space-y-3">
        {/* what the salon earned and kept, how busy it was, and who came */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          {finTile('Net revenue', formatAmount(fc.net), { strong: true, pct: changePct(fc.net, fp.net), hint: 'What the salon earned: services, products and memberships after discounts. Excludes tax collected and tips.',
            sub: fc.products > 0 ? `Services ${formatAmount(fc.services)} · Products ${formatAmount(fc.products)}` : 'excluding tax and tips' })}
          {pr
            ? finTile('Net profit', formatAmount(pr.net_profit), { strong: true, pct: changePct(pr.net_profit, pr.previous_net_profit),
                hint: 'Net revenue minus the cost of products used and sold, expenses and payroll. Monthly costs (rent, bills, payroll) are shared across the days of their month, so a single day carries its fair share. Same figures as the Profit & loss report.',
                sub: `${margin !== null ? `${margin}% margin · ` : ''}${profitNote}` })
            : finTile('Gross sales', formatAmount(fc.gross), { pct: changePct(fc.gross, fp.gross), hint: 'Price of services and products sold, before discounts. Excludes tax and tips.', sub: 'before discounts' })}
          {finTile('Transactions', fc.transactions.toLocaleString(), { pct: changePct(fc.transactions, fp.transactions), hint: 'Completed checkouts plus paid appointments billed without a checkout. Refunded sales are not counted.',
            sub: `Avg ${formatAmount(fc.avg_ticket)} per transaction` })}
          {finTile('Clients served', fc.clients.toLocaleString(), { pct: changePct(fc.clients, fp.clients), hint: 'Different clients (by phone number) who paid at checkout in this period.',
            sub: fc.clients > 0 ? `${fc.clients_new} new · ${fc.clients_returning} returning` : 'no paying clients yet' })}
        </div>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          {pr
            ? finTile('Gross sales', formatAmount(fc.gross), { pct: changePct(fc.gross, fp.gross), hint: 'Price of services and products sold, before discounts. Excludes tax and tips.', sub: 'before discounts' })
            : finTile('Avg daily net revenue', formatAmount(fin!.last30.avg_daily_net), { hint: 'Net revenue over the last 30 days (including today) ÷ 30. Does not change with the period above.', sub: 'last 30 days' })}
          {finTile('Discounts given', formatAmount(fc.discounts), { pct: changePct(fc.discounts, fp.discounts), invert: true, hint: 'Manual and deal discounts, loyalty points redeemed and appointment discounts.',
            sub: fc.gross > 0 ? `${formatPercent((fc.discounts / fc.gross) * 100)} of gross sales` : 'none' })}
          {finTile('Tax collected', formatAmount(fc.tax), { hint: 'Collected for the tax authority (sales, gift cards and packages). Not revenue.', sub: 'held for the tax authority' })}
          {drawer && drawer.expected !== null
            ? finTile('Expected cash in drawer', formatAmount(drawer.expected), { hint: 'Open tills right now: opening float + cash taken − refunds + cash in − cash out − tips paid out. Count the drawer to compare.',
                sub: `${drawer.open_tills} open till${drawer.open_tills === 1 ? '' : 's'} · right now` })
            : finTile('Cash taken', formatAmount(fc.cash_collected), { hint: 'Cash payments received in this period, minus cash refunds. Turn on Tills in Settings → Features to track the expected cash in each drawer.',
                sub: `Card ${formatAmount(fc.card_collected)}` })}
        </div>
        <div className="flex flex-wrap gap-x-5 gap-y-1 text-[11px] text-gray-500">
          {pr && <span title="Money actually received from clients and paid out (expenses dated in the period and payroll marked paid). This is cash flow, not profit.">
            Money in <b className="text-gray-700">{formatAmount(pr.money_in)}</b> · out <b className="text-gray-700">{formatAmount(pr.money_out)}</b></span>}
          {!pr && <span>Money received: <b className="text-gray-700">{formatAmount(fc.money_collected)}</b></span>}
          <span>Tips (passed to staff): <b className="text-gray-700">{formatAmount(fc.tips)}</b></span>
          {fc.refunds_processed > 0 && <span>Refunds: <b className="text-gray-700">{fc.refunds_processed}</b> ({formatAmount(fc.refunds_processed_amount)} returned)</span>}
          {pr && <span>Last 30 days: <b className="text-gray-700">{formatAmount(fin!.last30.avg_daily_net)}</b> a day</span>}
          {fc.gift_cards_sold > 0 && <span>Gift cards sold: <b className="text-gray-700">{formatAmount(fc.gift_cards_sold)}</b> (held for clients, not revenue)</span>}
          {fc.packages_sold > 0 && <span>Packages sold: <b className="text-gray-700">{formatAmount(fc.packages_sold)}</b></span>}
          {(metrics?.giftPaid ?? 0) > 0 && <span>Sales paid with gift cards: <b className="text-gray-700">{formatAmount(metrics!.giftPaid)}</b></span>}
        </div>
      </CardContent>
    </Card>
  ) : null

  // ── Needs attention: things to act on now (worked out by the database, only what this user may act on) ──
  // same net profit as the Profit & loss report (monthly costs shared by day); older databases: P&L function, then the local estimate
  const shownProfit = fin?.profit?.net_profit ?? pnlNet ?? metrics?.netProfit ?? 0
  const attentionCard = attention.length > 0 ? (
    <Card className="border-amber-100 overflow-hidden">
      <CardHeader className="pb-2 border-b border-amber-50 bg-amber-50/40">
        <CardTitle className="text-base flex items-center gap-2"><AlertTriangle className="w-4 h-4 text-amber-600" /> Needs attention</CardTitle>
      </CardHeader>
      <CardContent className="p-0">
        <ul className="divide-y divide-gray-50">
          {attention.map((a) => (
            <li key={a.key}>
              <Link href={a.href} className="flex items-center gap-3 px-4 py-3 hover:bg-gray-50">
                <span className={`size-2 shrink-0 rounded-full ${a.level === 'high' ? 'bg-red-500' : a.level === 'medium' ? 'bg-amber-500' : 'bg-gray-300'}`} aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium text-gray-900">{a.title}</span>
                  <span className="block text-xs text-gray-500">{a.detail}</span>
                </span>
                {a.amount ? <span className="text-sm font-semibold tabular-nums text-gray-700">{formatAmount(a.amount)}</span> : null}
                <ChevronRight className="size-4 shrink-0 text-gray-300" />
              </Link>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  ) : null

  // ── Client & booking health: rates that show whether clients come back and bookings hold ──
  const rate = (a: number, b: number) => (b > 0 ? `${Math.round((a / b) * 100)}%` : '—')
  const rateChange = (a: number, b: number, pa: number, pb: number) => (b > 0 && pb > 0 ? Math.round(((a / b) - (pa / pb)) * 100) : null)
  const healthTile = (label: string, value: string, sub: string, hint: string, pts: number | null, lowerIsBetter = false) => (
    <div className="rounded-xl border border-gray-100 bg-gray-50 px-3 py-3" title={hint}>
      <div className="flex items-start justify-between gap-1">
        <p className="text-[11px] text-gray-500 mb-1">{label}</p>
        {pts !== null && pts !== 0 && (
          <span className={`text-[10px] font-semibold ${(pts > 0) !== lowerIsBetter ? 'text-green-600' : 'text-red-500'}`}>{pts > 0 ? '+' : ''}{pts} pts</span>
        )}
      </div>
      <p className="text-lg font-bold text-gray-900">{value}</p>
      <p className="text-[10px] text-gray-400 mt-0.5">{sub}</p>
    </div>
  )

  const cards: Record<string, React.ReactNode> = {
    attention: attentionCard,
    finance: financeCard,
    pulse: (
        <Card className="border-gray-100 overflow-hidden">
          <CardHeader className="pb-2 border-b border-gray-50">
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <CardTitle className="text-base flex items-center gap-2">
                <Activity className="w-4 h-4 text-primary" /> Client &amp; booking health
              </CardTitle>
              <span className="text-xs text-gray-400">{customLabel ?? filterLabels[activeFilter]}</span>
            </div>
          </CardHeader>
          <CardContent className="pt-4 space-y-4">
            {fc && fp ? (
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                {healthTile('Rebooking rate', rate(fc.rebooked, fc.rebook_visits),
                  fc.rebook_visits > 0 ? `${fc.rebooked} of ${fc.rebook_visits} visits booked again` : 'no service visits yet',
                  'Clients who booked their next appointment within a day of checking out. The best sign of loyalty: aim for 50% or more.',
                  rateChange(fc.rebooked, fc.rebook_visits, fp.rebooked, fp.rebook_visits))}
                {healthTile('Returning clients', rate(fc.clients_returning, fc.clients),
                  `${fc.clients_new} new client${fc.clients_new === 1 ? '' : 's'}`,
                  'Paying clients in this period who had visited before. New clients are first-time visitors.',
                  rateChange(fc.clients_returning, fc.clients, fp.clients_returning, fp.clients))}
                {healthTile('No-show rate', rate(fc.no_shows, fc.appointments_due),
                  fc.appointments_all > 0 ? `${fc.no_shows} no-show${fc.no_shows === 1 ? '' : 's'} · ${fc.cancelled} cancelled` : 'no appointments',
                  'Appointments due in this period where the client did not come. Reminders and deposits bring it down.',
                  rateChange(fc.no_shows, fc.appointments_due, fp.no_shows, fp.appointments_due), true)}
                {healthTile('Retail add-on', rate(fc.retail_attached, fc.service_checkouts),
                  'of service visits included a product',
                  'Share of checkouts with services that also sold a product. Recommending aftercare products lifts it.',
                  rateChange(fc.retail_attached, fc.service_checkouts, fp.retail_attached, fp.service_checkouts))}
              </div>
            ) : (
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <div className="rounded-xl border border-gray-100 bg-gray-50 px-3 py-3">
                  <p className="text-[11px] text-gray-500 mb-1">Avg Ticket</p>
                  <p className="text-lg font-bold text-gray-900">{formatAmount(metrics?.avgTicket ?? 0)}</p>
                  <p className="text-[10px] text-gray-400 mt-0.5">{metrics?.totalOrders ?? 0} paid orders</p>
                </div>
                <div className="rounded-xl border border-gray-100 bg-gray-50 px-3 py-3">
                  <p className="text-[11px] text-gray-500 mb-1">Completion</p>
                  <p className="text-lg font-bold text-gray-900">{formatPercent(metrics?.completionRate ?? 0)}</p>
                  <p className="text-[10px] text-gray-400 mt-0.5">of appointments due</p>
                </div>
              </div>
            )}

            <div>
              <div className="flex items-center justify-between mb-2">
                <p className="text-xs font-semibold text-gray-700">Daily Sales Pace</p>
                <p className="text-[10px] text-gray-400">revenue by business day</p>
              </div>
              {periodLoading ? (
                <div className="h-44 bg-gray-50 animate-pulse rounded-xl" />
              ) : dailySalesData.every(d => d.revenue === 0) ? (
                <EmptyState icon={TrendingUp} message="No daily sales for this range yet" />
              ) : (
                <ResponsiveContainer width="100%" height={180}>
                  <BarChart data={dailySalesData} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#efeef5" vertical={false} />
                    <XAxis dataKey="label" tick={{ fontSize: 10, fill: '#9d9cb2' }} axisLine={false} tickLine={false} />
                    <YAxis tick={{ fontSize: 10, fill: '#9d9cb2' }} axisLine={false} tickLine={false}
                      tickFormatter={v => Number(v) >= 1000 ? `${Math.round(Number(v) / 1000)}k` : String(v)} width={34} />
                    <Tooltip formatter={(v: unknown) => formatAmount(Number(v ?? 0))} />
                    <Bar dataKey="revenue" fill="#5b50c4" radius={[4, 4, 0, 0]} maxBarSize={34} />
                  </BarChart>
                </ResponsiveContainer>
              )}
            </div>
          </CardContent>
        </Card>
    ),
    insights: (
        <Card className="border-gray-100">
          <CardHeader className="pb-2 border-b border-gray-50">
            <CardTitle className="text-base flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-primary" /> Business insights
              <Link href="/reports/insights" className="ml-auto text-[11px] font-semibold text-primary hover:underline">See all</Link>
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-4">
            <div className="space-y-3">
              {smartInsights && smartInsights.length > 0 && <p className="text-[11px] text-gray-500 -mt-1">Your top priorities from the last 30 days</p>}
              {(smartInsights && smartInsights.length > 0
                ? smartInsights.map((i) => ({ title: i.title, body: i.detail, tone: (i.kind === 'good' ? 'good' : i.kind === 'growth' ? 'info' : 'warn') as 'good' | 'warn' | 'info', href: i.action?.href }))
                : businessInsights).map((insight) => (
                <div key={insight.title} className={`rounded-xl border px-3 py-3 ${
                  insight.tone === 'good'
                    ? 'border-green-100 bg-green-50'
                    : insight.tone === 'warn'
                      ? 'border-amber-100 bg-amber-50'
                      : 'border-blue-100 bg-blue-50'
                }`}>
                  <div className="flex items-start gap-2">
                    <div className={`w-2 h-2 rounded-full mt-1.5 flex-shrink-0 ${
                      insight.tone === 'good' ? 'bg-green-500' : insight.tone === 'warn' ? 'bg-amber-500' : 'bg-blue-500'
                    }`} />
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-bold text-gray-900">{insight.title}</p>
                      <p className="text-[11px] leading-relaxed text-gray-600 mt-0.5">{insight.body}</p>
                      {insight.href && (
                        <Link href={insight.href} className="inline-flex items-center gap-1 text-[11px] font-semibold text-primary mt-2 hover:underline">
                          Review <ArrowUpRight className="w-3 h-3" />
                        </Link>
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
    ),
    revenue: (
        <Card className="border-gray-100 hover:shadow-md transition-shadow">
          <CardContent className="pt-5 pb-4">
            {periodLoading ? <PeriodLoader /> : (
              <>
                <div className="w-10 h-10 rounded-xl bg-blue-50 flex items-center justify-center mb-3">
                  <TrendingUp className="w-5 h-5 text-blue-600" />
                </div>
                <div className="flex items-start justify-between gap-1 mb-0.5">
                  <p className="text-xl font-bold text-gray-900 dark:text-white leading-tight">
                    {formatAmount(metrics?.totalRevenue ?? 0)}
                  </p>
                  <ChangeBadge pct={revPct} />
                </div>
                <p className="text-xs text-gray-500">Gross Sales</p>
                {((metrics?.giftPaid ?? 0) > 0 || (metrics?.giftSold ?? 0) > 0) && (
                  <div className="mt-1.5 space-y-0.5 text-[10.5px] leading-tight text-gray-400">
                    {(metrics?.giftPaid ?? 0) > 0 && <p>incl. {formatAmount(metrics!.giftPaid)} paid with gift cards</p>}
                    {(metrics?.giftSold ?? 0) > 0 && <p>Gift cards sold: {formatAmount(metrics!.giftSold)} (not revenue)</p>}
                  </div>
                )}
              </>
            )}
          </CardContent>
        </Card>
    ),
    appointments: (
        <Card className="border-gray-100 hover:shadow-md transition-shadow">
          <CardContent className="pt-5 pb-4">
            {periodLoading ? <PeriodLoader /> : (
              <>
                <div className="w-10 h-10 rounded-xl bg-primary/10 flex items-center justify-center mb-3">
                  <CalendarDays className="w-5 h-5 text-primary" />
                </div>
                <div className="flex items-start justify-between gap-1 mb-0.5">
                  <p className="text-xl font-bold text-gray-900 dark:text-white leading-tight">{metrics?.apptCount ?? 0}</p>
                  <ChangeBadge pct={apptPct} />
                </div>
                <p className="text-xs text-gray-500">Appointments</p>
              </>
            )}
          </CardContent>
        </Card>
    ),
    walkins: (
        <Card className="border-gray-100 hover:shadow-md transition-shadow">
          <CardContent className="pt-5 pb-4">
            {periodLoading ? <PeriodLoader /> : (
              <>
                <div className="w-10 h-10 rounded-xl bg-orange-50 flex items-center justify-center mb-3">
                  <Zap className="w-5 h-5 text-orange-500" />
                </div>
                <div className="flex items-start justify-between gap-1 mb-0.5">
                  <p className="text-xl font-bold text-gray-900 dark:text-white leading-tight">{metrics?.walkInCount ?? 0}</p>
                  <ChangeBadge pct={wiPct} />
                </div>
                <p className="text-xs text-gray-500">Walk-Ins</p>
              </>
            )}
          </CardContent>
        </Card>
    ),
    discounts: (
        <Card className="border-gray-100 hover:shadow-md transition-shadow">
          <CardContent className="pt-5 pb-4">
            {periodLoading ? <PeriodLoader /> : (
              <>
                <div className="w-10 h-10 rounded-xl bg-yellow-50 flex items-center justify-center mb-3">
                  <ReceiptText className="w-5 h-5 text-yellow-600" />
                </div>
                <p className="text-xl font-bold text-gray-900 dark:text-white mb-0.5 leading-tight">
                  {formatAmount(metrics?.discounts ?? 0)}
                </p>
                <p className="text-xs text-gray-500">Discounts Given</p>
              </>
            )}
          </CardContent>
        </Card>
    ),
    net_revenue: (
        <Card className="border-gray-100 hover:shadow-md transition-shadow">
          <CardContent className="pt-5 pb-4">
            {periodLoading ? <PeriodLoader /> : (
              <>
                <div className="w-10 h-10 rounded-xl bg-green-50 flex items-center justify-center mb-3">
                  <CheckCircle2 className="w-5 h-5 text-green-600" />
                </div>
                <p className="text-xl font-bold text-gray-900 dark:text-white mb-0.5 leading-tight">
                  {formatAmount(metrics?.netRevenue ?? 0)}
                </p>
                <p className="text-xs text-gray-500">Net Revenue</p>
                {(metrics?.productSales ?? 0) > 0 && (
                  <p className="text-[10px] text-gray-400 mt-0.5">
                    Services {formatAmount(metrics!.serviceSales)} · Products {formatAmount(metrics!.productSales)}
                  </p>
                )}
                {(metrics?.loyalty ?? 0) > 0 && (
                  <p className="text-[10px] text-gray-400 mt-0.5">
                    incl. {formatAmount(metrics!.loyalty)} loyalty redeemed
                  </p>
                )}
              </>
            )}
          </CardContent>
        </Card>
    ),
    rating: (
        <Card className="border-gray-100 hover:shadow-md transition-shadow">
          <CardContent className="pt-5 pb-4">
            <div className="w-10 h-10 rounded-xl bg-yellow-50 flex items-center justify-center mb-3">
              <Star className="w-5 h-5 text-yellow-500" />
            </div>
            <div className="flex items-baseline gap-1">
              <p className="text-xl font-bold text-gray-900 dark:text-white leading-tight">
                {avgRating > 0 ? avgRating.toFixed(1) : '—'}
              </p>
              {avgRating > 0 && <span className="text-yellow-400 text-sm">★</span>}
            </div>
            <p className="text-xs text-gray-500">Avg Rating</p>
            {totalReviews > 0 && <p className="text-[10px] text-gray-400 mt-0.5">{totalReviews} review{totalReviews !== 1 ? 's' : ''}</p>}
          </CardContent>
        </Card>
    ),
    profit: modOn('expenses') ? (
          <Card className={`border-2 ${shownProfit >= 0 ? 'border-green-200 bg-green-50 dark:bg-green-900/10 dark:border-green-800' : 'border-red-200 bg-red-50 dark:bg-red-900/10 dark:border-red-800'}`}>
            <CardContent className="pt-5 pb-4">
              {periodLoading ? <PeriodLoader /> : (
                <>
                  <div className={`w-10 h-10 rounded-xl flex items-center justify-center mb-3 ${shownProfit >= 0 ? 'bg-green-100' : 'bg-red-100'}`}>
                    {shownProfit >= 0
                      ? <TrendingUp className="w-5 h-5 text-green-700" />
                      : <TrendingDown className="w-5 h-5 text-red-600" />}
                  </div>
                  <p className={`text-xl font-bold leading-tight mb-0.5 ${shownProfit >= 0 ? 'text-green-700' : 'text-red-600'}`}>
                    {formatAmount(Math.abs(shownProfit))}
                  </p>
                  <p className="text-xs text-gray-500">Net {shownProfit >= 0 ? 'Profit' : 'Loss'}</p>
                  {(metrics?.totalExpenses ?? 0) > 0 && (
                    <p className="text-[10px] text-gray-400 mt-0.5">Expenses: {formatAmount(fin?.profit ? fin.profit.expenses + fin.profit.payroll : metrics!.totalExpenses)}{fin?.profit || pnlNet !== null ? ' · after product costs' : ''}</p>
                  )}
                </>
              )}
            </CardContent>
          </Card>
    ) : null,
    clients: (
        <Card className="border-gray-100 hover:shadow-md transition-shadow">
          <CardContent className="pt-5 pb-4">
            {periodLoading ? <PeriodLoader /> : (
              <>
                <div className="w-10 h-10 rounded-xl bg-primary/10 flex items-center justify-center mb-3">
                  <UserCheck className="w-5 h-5 text-primary" />
                </div>
                <p className="text-xl font-bold text-gray-900 dark:text-white mb-0.5 leading-tight">
                  {metrics?.uniqueClients ?? 0}
                </p>
                <p className="text-xs text-gray-500">Unique Clients</p>
              </>
            )}
          </CardContent>
        </Card>
    ),
    completed: (
        <Card className="border-gray-100 hover:shadow-md transition-shadow">
          <CardContent className="pt-5 pb-4">
            {periodLoading ? <PeriodLoader /> : (
              <>
                <div className="w-10 h-10 rounded-xl bg-green-50 flex items-center justify-center mb-3">
                  <CheckCircle2 className="w-5 h-5 text-green-600" />
                </div>
                <p className="text-xl font-bold text-gray-900 dark:text-white mb-0.5 leading-tight">
                  {metrics?.completedCount ?? 0}
                </p>
                <p className="text-xs text-gray-500">Completed</p>
              </>
            )}
          </CardContent>
        </Card>
    ),
    memberships: modOn('memberships') ? (
          <Card className="border-gray-100 hover:shadow-md transition-shadow">
            <CardContent className="pt-5 pb-4">
              {periodLoading ? <PeriodLoader /> : (
                <>
                  <div className="w-10 h-10 rounded-xl bg-purple-50 flex items-center justify-center mb-3">
                    <Crown className="w-5 h-5 text-purple-600" />
                  </div>
                  <p className="text-xl font-bold text-gray-900 dark:text-white mb-0.5 leading-tight">
                    {metrics?.memSold ?? 0}
                  </p>
                  <p className="text-xs text-gray-500">Memberships Sold</p>
                  {(metrics?.memRevenue ?? 0) > 0 && (
                    <p className="text-[10px] text-purple-600 mt-0.5">{formatAmount(metrics!.memRevenue)}</p>
                  )}
                </>
              )}
            </CardContent>
          </Card>
    ) : null,
    trend: modOn('reports') ? (
          <Card className="border-gray-100">
            <CardHeader className="pb-2 border-b border-gray-50">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <CardTitle className="text-base flex items-center gap-2">
                  <Activity className="w-4 h-4 text-primary" /> Monthly Sales Trend
                </CardTitle>
                <select value={trendYear} onChange={e => setTrendYear(Number(e.target.value))}
                  className="h-7 px-2 text-xs border border-gray-200 rounded-lg bg-white focus:outline-none focus:ring-1 focus:ring-primary/50 dark:bg-gray-900 dark:border-gray-700">
                  {[new Date().getFullYear(), new Date().getFullYear() - 1, new Date().getFullYear() - 2].map(y => (
                    <option key={y} value={y}>{y}</option>
                  ))}
                </select>
              </div>
            </CardHeader>
            <CardContent className="pt-4">
              {revenueTrendData.every(d => d.revenue === 0) ? (
                <EmptyState icon={TrendingUp} message={`No revenue data for ${trendYear}`} />
              ) : (
                <ResponsiveContainer width="100%" height={200}>
                  <LineChart data={revenueTrendData} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#efeef5" />
                    <XAxis dataKey="month" tick={{ fontSize: 11, fill: '#9d9cb2' }} axisLine={false} tickLine={false} />
                    <YAxis tick={{ fontSize: 11, fill: '#9d9cb2' }} axisLine={false} tickLine={false}
                      tickFormatter={v => v >= 1000 ? `${(Number(v) / 1000).toFixed(0)}k` : String(v)} width={36} />
                    <Tooltip content={<ChartTooltip formatAmount={formatAmount} />} />
                    <Line type="monotone" dataKey="revenue" stroke="#5b50c4" strokeWidth={2.5}
                      dot={{ fill: '#5b50c4', r: 4 }} activeDot={{ r: 6 }} />
                  </LineChart>
                </ResponsiveContainer>
              )}
            </CardContent>
          </Card>
    ) : null,
    sources: modOn('reports') ? (
          <Card className="border-gray-100">
            <CardHeader className="pb-2 border-b border-gray-50">
              <CardTitle className="text-base flex items-center gap-2">
                <CreditCard className="w-4 h-4 text-primary" /> Sales by Source
              </CardTitle>
            </CardHeader>
            <CardContent className="pt-4">
              {periodLoading ? (
                <div className="h-40 bg-gray-50 animate-pulse rounded" />
              ) : salesBySource.length === 0 ? (
                <EmptyState icon={TrendingUp} message="No sales data for this period" />
              ) : (
                <div className="flex items-center gap-4">
                  <ResponsiveContainer width={140} height={140}>
                    <PieChart>
                      <Pie data={salesBySource} dataKey="value" nameKey="name"
                        cx="50%" cy="50%" innerRadius={38} outerRadius={60} paddingAngle={3}>
                        {salesBySource.map((entry, i) => <Cell key={i} fill={entry.color} />)}
                      </Pie>
                      <Tooltip formatter={(v: unknown) => formatAmount(Number(v ?? 0))} />
                    </PieChart>
                  </ResponsiveContainer>
                  <div className="flex-1 space-y-2">
                    {salesBySource.map(entry => {
                      const total = salesBySource.reduce((s, e) => s + e.value, 0)
                      return (
                        <div key={entry.name} className="flex items-center gap-2">
                          <div className="w-2.5 h-2.5 rounded-full flex-shrink-0" style={{ backgroundColor: entry.color }} />
                          <span className="text-xs text-gray-600 dark:text-gray-400 flex-1">{entry.name}</span>
                          <span className="text-xs font-semibold text-gray-800 dark:text-gray-200">
                            {Math.round((entry.value / total) * 100)}%
                          </span>
                        </div>
                      )
                    })}
                    <p className="text-[10px] text-gray-400 mt-1">Total: {formatAmount(metrics?.totalRevenue ?? 0)}</p>
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
    ) : null,
    services: (
        <Card className="border-gray-100">
          <CardHeader className="pb-2 border-b border-gray-50">
            <CardTitle className="text-base flex items-center gap-2">
              <Scissors className="w-4 h-4 text-primary" /> Top Services
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-4">
            {periodLoading ? (
              <div className="h-40 bg-gray-50 animate-pulse rounded" />
            ) : servicePopularity.length === 0 ? (
              <EmptyState icon={Scissors} message="No services data for this period" />
            ) : (
              <ResponsiveContainer width="100%" height={Math.max(120, servicePopularity.length * 42)}>
                <BarChart data={servicePopularity} layout="vertical" margin={{ top: 0, right: 32, left: 8, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#efeef5" horizontal={false} />
                  <XAxis type="number" tick={{ fontSize: 11, fill: '#9d9cb2' }} axisLine={false} tickLine={false} allowDecimals={false} />
                  <YAxis type="category" dataKey="name" tick={{ fontSize: 11, fill: '#6f6e87' }} axisLine={false} tickLine={false} width={110} />
                  <Tooltip formatter={(v: unknown) => [Number(v ?? 0), 'Bookings']} />
                  <Bar dataKey="count" fill="#5b50c4" radius={[0, 4, 4, 0]} maxBarSize={28} />
                </BarChart>
              </ResponsiveContainer>
            )}
          </CardContent>
        </Card>
    ),
    payments: (
        <Card className="border-gray-100">
          <CardHeader className="pb-2 border-b border-gray-50">
            <CardTitle className="text-base flex items-center gap-2">
              <CreditCard className="w-4 h-4 text-primary" /> Payment Methods
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-4">
            {periodLoading ? (
              <div className="h-40 bg-gray-50 animate-pulse rounded" />
            ) : paymentBreakdown.length === 0 ? (
              <EmptyState icon={CreditCard} message="No payment data for this period" />
            ) : (
              <div className="flex items-center gap-4">
                <ResponsiveContainer width={140} height={140}>
                  <PieChart>
                    <Pie data={paymentBreakdown} dataKey="amount" nameKey="method"
                      cx="50%" cy="50%" innerRadius={38} outerRadius={60} paddingAngle={3}>
                      {paymentBreakdown.map((_, i) => <Cell key={i} fill={DONUT_COLORS[i % DONUT_COLORS.length]} />)}
                    </Pie>
                    <Tooltip formatter={(v: unknown) => formatAmount(Number(v ?? 0))} />
                  </PieChart>
                </ResponsiveContainer>
                <div className="flex-1 space-y-2">
                  {paymentBreakdown.map(({ method, amount }, i) => {
                    const total = paymentBreakdown.reduce((s, p) => s + p.amount, 0)
                    return (
                      <div key={method} className="flex items-center gap-2">
                        <div className="w-2.5 h-2.5 rounded-full flex-shrink-0"
                          style={{ backgroundColor: DONUT_COLORS[i % DONUT_COLORS.length] }} />
                        <span className="text-xs text-gray-600 dark:text-gray-400 flex-1 truncate">{method}</span>
                        <span className="text-xs font-semibold text-gray-800 dark:text-gray-200">
                          {Math.round((amount / total) * 100)}%
                        </span>
                      </div>
                    )
                  })}
                </div>
              </div>
            )}
          </CardContent>
        </Card>
    ),
    staff: (
        <Card className="border-gray-100">
          <CardHeader className="pb-2 border-b border-gray-50">
            <CardTitle className="text-base flex items-center gap-2">
              <Users className="w-4 h-4 text-primary" /> Staff Performance
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-4">
            {periodLoading ? (
              <div className="h-40 bg-gray-50 animate-pulse rounded" />
            ) : staffPerformance.length === 0 ? (
              <EmptyState icon={Users} message="No staff data for this period" />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-gray-400 border-b border-gray-100">
                      <th className="text-left pb-2 font-medium">Staff</th>
                      <th className="text-right pb-2 font-medium">Appts</th>
                      <th className="text-right pb-2 font-medium">Walk-ins</th>
                      <th className="text-right pb-2 font-medium">Revenue</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-50">
                    {staffPerformance.slice(0, 8).map((s, i) => (
                      <tr key={s.name} className="hover:bg-gray-50 dark:hover:bg-gray-800/50">
                        <td className="py-2">
                          <div className="flex items-center gap-2">
                            <div className={`w-6 h-6 rounded-lg ${STAFF_COLORS[i] ?? STAFF_COLORS[0]} flex items-center justify-center flex-shrink-0`}>
                              <span className="text-white text-[10px] font-bold">{s.name[0]?.toUpperCase()}</span>
                            </div>
                            <span className="font-medium text-gray-800 dark:text-gray-200 truncate max-w-[90px]">{s.name}</span>
                          </div>
                        </td>
                        <td className="py-2 text-right text-gray-600 dark:text-gray-400">{s.appts}</td>
                        <td className="py-2 text-right text-gray-600 dark:text-gray-400">{s.walkIns}</td>
                        <td className="py-2 text-right font-semibold text-gray-800 dark:text-gray-200">{formatAmount(s.revenue)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>
    ),
    busy: (
        <Card className="border-gray-100">
          <CardHeader className="pb-2 border-b border-gray-50">
            <CardTitle className="text-base flex items-center gap-2">
              <Clock className="w-4 h-4 text-primary" /> Busy Hours
              <span className="text-xs font-normal text-gray-400">8AM–10PM</span>
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-4">
            {periodLoading ? (
              <div className="h-40 bg-gray-50 animate-pulse rounded" />
            ) : Object.keys(peakHeatmap.map).length === 0 ? (
              <EmptyState icon={Clock} message="No activity data for this period" />
            ) : (
              <div className="overflow-x-auto">
                <div className="min-w-[340px]">
                  <div className="flex mb-1">
                    <div className="w-7 flex-shrink-0" />
                    {HOURS.map(h => (
                      <div key={h} className="flex-1 text-center text-[8px] text-gray-400 font-medium">
                        {h < 12 ? `${h}a` : h === 12 ? '12p' : `${h - 12}p`}
                      </div>
                    ))}
                  </div>
                  {WEEK_DAYS.map((day, wdIdx) => (
                    <div key={day} className="flex items-center mb-0.5">
                      <div className="w-7 text-[9px] text-gray-500 font-medium flex-shrink-0">{day}</div>
                      {HOURS.map(hour => {
                        const count     = peakHeatmap.map[`${wdIdx}-${hour}`] ?? 0
                        const intensity = count / peakHeatmap.max
                        return (
                          <div key={hour}
                            className="flex-1 mx-px h-5 rounded-sm flex items-center justify-center"
                            style={{ backgroundColor: count === 0 ? '#efeef5' : `rgba(91,80,196,${0.15 + intensity * 0.85})` }}
                            title={`${day} ${hour}:00 — ${count}`}>
                            {count > 0 && (
                              <span className="text-[7px] font-bold" style={{ color: intensity > 0.5 ? '#fff' : '#5b50c4' }}>
                                {count}
                              </span>
                            )}
                          </div>
                        )
                      })}
                    </div>
                  ))}
                  <div className="flex items-center gap-1.5 mt-2 justify-end">
                    <span className="text-[8px] text-gray-400">Low</span>
                    {[0.15, 0.4, 0.65, 0.9].map(o => (
                      <div key={o} className="w-3.5 h-2.5 rounded-sm" style={{ backgroundColor: `rgba(91,80,196,${o})` }} />
                    ))}
                    <span className="text-[8px] text-gray-400">High</span>
                  </div>
                </div>
              </div>
            )}
          </CardContent>
        </Card>
    ),
    schedule: (
        <Card className="border-gray-100">
          <CardHeader className="pb-2 border-b border-gray-50">
            <div className="flex items-center justify-between">
              <CardTitle className="text-base flex items-center gap-2">
                <Clock className="w-4 h-4 text-primary" /> Today&apos;s Schedule
              </CardTitle>
              <Badge className="bg-primary/10 text-primary border-primary/20 text-xs">{todayAppts.length}</Badge>
            </div>
          </CardHeader>
          <CardContent className="pt-3">
            {todayAppts.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-6 text-gray-400">
                <CalendarDays className="w-7 h-7 mb-2 opacity-30" />
                <p className="text-xs">No appointments today</p>
                <p className="text-[10px] text-gray-300 mt-0.5">Start booking to see schedule</p>
              </div>
            ) : (
              <div className="space-y-2 max-h-52 overflow-y-auto pr-1">
                {todayAppts.map(a => {
                  const sc = statusConfig[a.status] ?? statusConfig.pending
                  return (
                    <div key={a.id} className="flex items-start gap-2 text-xs">
                      <span className="font-bold text-primary w-10 flex-shrink-0 mt-0.5">{a.appointment_time.slice(0, 5)}</span>
                      <div className="flex-1 min-w-0">
                        <p className="font-medium text-gray-800 dark:text-gray-200 truncate">{a.client_name}</p>
                        {a.services && <p className="text-gray-400 text-[10px] truncate">{a.services.name}</p>}
                      </div>
                      <Badge className={`text-[9px] border ${sc.className} flex-shrink-0`}>{sc.label}</Badge>
                    </div>
                  )
                })}
              </div>
            )}
            <Link href="/appointments">
              <Button variant="ghost" size="sm" className="w-full mt-2 text-xs text-primary hover:bg-primary/5">
                View All Appointments
              </Button>
            </Link>
          </CardContent>
        </Card>
    ),
    stock: modOn('inventory') ? (
          <Card className="border-gray-100">
            <CardHeader className="pb-2 border-b border-gray-50">
              <div className="flex items-center justify-between">
                <CardTitle className="text-base flex items-center gap-2">
                  <Package className="w-4 h-4 text-amber-500" /> Stock
                </CardTitle>
                {lowStockItems.length > 0 && (
                  <Badge className="bg-amber-50 text-amber-700 border-amber-200 text-xs">{lowStockItems.length}</Badge>
                )}
              </div>
            </CardHeader>
            <CardContent className="pt-3">
              {stockSummary && stockSummary.items > 0 && (
                <div className="grid grid-cols-3 gap-2 mb-3 text-center">
                  <div className="rounded-lg bg-gray-50 dark:bg-white/5 py-2"><p className="text-sm font-bold text-gray-900">{formatAmount(stockSummary.value)}</p><p className="text-[10px] text-gray-500">on the shelf</p></div>
                  <div className="rounded-lg bg-gray-50 dark:bg-white/5 py-2"><p className="text-sm font-bold text-gray-900">{formatAmount(stockSummary.used30)}</p><p className="text-[10px] text-gray-500">used · 30 days</p></div>
                  <div className={`rounded-lg py-2 ${lowStockItems.length ? 'bg-amber-50 dark:bg-amber-500/10' : 'bg-gray-50 dark:bg-white/5'}`}><p className={`text-sm font-bold ${lowStockItems.length ? 'text-amber-700' : 'text-gray-900'}`}>{lowStockItems.length}</p><p className="text-[10px] text-gray-500">low</p></div>
                </div>
              )}
              {lowStockItems.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-6 text-gray-400">
                  <Package className="w-7 h-7 mb-2 opacity-30" />
                  <p className="text-xs">All stock levels OK</p>
                </div>
              ) : (
                <div className="space-y-2 max-h-52 overflow-y-auto pr-1">
                  {lowStockItems.map(item => (
                    <div key={item.id} className="flex items-center justify-between text-xs">
                      <span className="font-medium text-gray-800 dark:text-gray-200 truncate flex-1 mr-2">{item.name}</span>
                      <span className="text-amber-600 font-semibold flex-shrink-0">
                        {item.quantity} {item.unit}
                      </span>
                    </div>
                  ))}
                </div>
              )}
              <Link href="/inventory">
                <Button variant="ghost" size="sm" className="w-full mt-2 text-xs text-amber-600 hover:bg-amber-50">
                  Manage Inventory
                </Button>
              </Link>
            </CardContent>
          </Card>
    ) : null,
    expiring: modOn('memberships') ? (
          <Card className="border-gray-100">
            <CardHeader className="pb-2 border-b border-gray-50">
              <div className="flex items-center justify-between">
                <CardTitle className="text-base flex items-center gap-2">
                  <Crown className="w-4 h-4 text-purple-500" /> Expiring Soon
                </CardTitle>
                {expiringItems.length > 0 && (
                  <Badge className="bg-purple-50 text-purple-700 border-purple-200 text-xs">{expiringItems.length}</Badge>
                )}
              </div>
            </CardHeader>
            <CardContent className="pt-3">
              {expiringItems.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-6 text-gray-400">
                  <Crown className="w-7 h-7 mb-2 opacity-30" />
                  <p className="text-xs">No memberships expiring this week</p>
                </div>
              ) : (
                <div className="space-y-2 max-h-52 overflow-y-auto pr-1">
                  {expiringItems.map((item, i) => (
                    <div key={i} className="flex items-start gap-2 text-xs">
                      <div className={`w-1.5 h-1.5 rounded-full mt-1.5 flex-shrink-0 ${item.type === 'membership' ? 'bg-purple-400' : 'bg-blue-400'}`} />
                      <div className="flex-1 min-w-0">
                        <p className="font-medium text-gray-800 dark:text-gray-200 truncate">{item.client_name}</p>
                        <p className="text-gray-400 text-[10px] truncate">{item.plan_name}</p>
                      </div>
                      <span className="text-gray-400 flex-shrink-0">{format(parseISO(item.expires_at), 'MMM d')}</span>
                    </div>
                  ))}
                </div>
              )}
              <Link href="/memberships">
                <Button variant="ghost" size="sm" className="w-full mt-2 text-xs text-purple-600 hover:bg-purple-50">
                  Manage Memberships
                </Button>
              </Link>
            </CardContent>
          </Card>
    ) : null,
  }

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto space-y-6">

      {/* ── Header ── */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#e4e4ea] pb-5 dark:border-white/10">
        <div>
          <h1 className="!text-[26px] !leading-tight !font-semibold text-foreground">{greeting()}{salonName ? `, ${salonName}` : ''}</h1>
          <p className="mt-1 text-sm text-muted-foreground">{format(new Date(), 'EEEE, d MMMM')}, {liveTime}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {modOn('calendar') && (
            <Link href="/calendar" className={buttonVariants({ variant: 'outline', className: 'h-9 gap-2' })}><CalendarDays className="size-4" /> Open calendar</Link>
          )}
          {modOn('walkin') && (
            <Link href="/walkin" className={buttonVariants({ className: 'h-9 gap-2' })}><Zap className="size-4" /> New checkout</Link>
          )}
          <Button variant="outline" className="h-9 gap-2" onClick={() => setCustomizing(true)}><LayoutGrid className="size-4" /> Customize</Button>
        </div>
      </div>

      {role === 'owner' && ownerId && <SetupChecklist ownerId={ownerId} onDataChanged={() => window.location.reload()} />}

      {/* ── Alerts ── */}
      {modOn('inventory') && lowStockItems.length > 0 && !isDismissed(`low_stock:${listKey(lowStockItems.map(i => i.id))}`) && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 flex items-center gap-3 dark:bg-amber-900/20 dark:border-amber-700">
          <AlertTriangle className="w-4 h-4 text-amber-500 flex-shrink-0" />
          <p className="text-sm text-amber-800 dark:text-amber-200 flex-1">
            <strong>{lowStockItems.length} item(s)</strong> running low:{' '}
            {lowStockItems.slice(0, 3).map(i => `${i.name} (${i.quantity} ${i.unit})`).join(', ')}
            {lowStockItems.length > 3 ? ` and ${lowStockItems.length - 3} more` : ''}
          </p>
          <Link href="/inventory">
            <Button size="sm" variant="outline" className="border-amber-300 text-amber-700 hover:bg-amber-100 gap-1 text-xs h-7">
              <Package className="w-3 h-3" /> View
            </Button>
          </Link>
          <button type="button" aria-label="Dismiss low stock notice" title="Hide until other products run low"
            onClick={() => void dismiss(`low_stock:${listKey(lowStockItems.map(i => i.id))}`)}
            className="rounded-md p-1 text-amber-600 hover:bg-amber-100 hover:text-amber-800 dark:text-amber-300 dark:hover:bg-amber-500/20">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {birthdayClients.length > 0 && !isDismissed(`birthdays:${format(new Date(), 'yyyy-MM')}`) && (
        <div className="bg-pink-50 border border-pink-200 rounded-xl p-3 flex items-start gap-3 dark:bg-pink-900/20 dark:border-pink-700">
          <Gift className="w-4 h-4 text-pink-500 flex-shrink-0 mt-0.5" />
          <div className="flex-1 min-w-0">
            <p className="text-sm font-semibold text-pink-700 dark:text-pink-300 mb-1">
              {birthdayClients.length} client{birthdayClients.length !== 1 ? 's' : ''} with birthday this month
            </p>
            <div className="flex flex-wrap gap-2">
              {birthdayClients.slice(0, 5).map(c => (
                <div key={c.name} className="flex items-center gap-1.5 bg-white border border-pink-200 rounded-lg px-2 py-1">
                  <span className="text-xs font-medium text-gray-800">{c.name}</span>
                  {c.phone && (
                    <a
                      href={whatsappLinkFor(c.phone, phonePrefix, `Happy Birthday ${c.name}! 🎂🌸`) ?? '#'}
                      target="_blank" rel="noopener noreferrer" className="text-green-600 hover:text-green-700">
                      <MessageCircle className="w-3 h-3" />
                    </a>
                  )}
                </div>
              ))}
              {birthdayClients.length > 5 && (
                <span className="text-xs text-pink-600 self-center">+{birthdayClients.length - 5} more</span>
              )}
            </div>
          </div>
          <Link href="/clients">
            <Button size="sm" variant="outline" className="border-pink-300 text-pink-700 hover:bg-pink-100 gap-1 text-xs h-7">
              <Users className="w-3 h-3" /> View All
            </Button>
          </Link>
          <button type="button" aria-label="Dismiss birthdays notice" title="Hide until next month"
            onClick={() => void dismiss(`birthdays:${format(new Date(), 'yyyy-MM')}`)}
            className="rounded-md p-1 text-pink-500 hover:bg-pink-100 hover:text-pink-700 dark:text-pink-300 dark:hover:bg-pink-500/20">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* ── Filters ── */}
      <div className="space-y-2">
        <div className="flex items-center gap-2 flex-wrap">
          {(['today', 'week', 'month', 'prev_month'] as const).map(f => (
            <button key={f}
              onClick={() => { setActiveFilter(f); setShowCustomPicker(false) }}
              className={`px-4 py-1.5 rounded-full text-sm font-medium transition-all ${
                activeFilter === f
                  ? 'bg-[#1f1d4f] text-white shadow-[0_4px_12px_-4px_rgb(31_29_79/0.5)] dark:bg-white dark:text-[#1f1d4f]'
                  : 'bg-white text-gray-600 ring-1 ring-gray-200 hover:ring-gray-300 hover:text-gray-900 dark:bg-gray-800 dark:text-gray-300 dark:ring-white/10'
              }`}>
              {filterLabels[f]}
            </button>
          ))}
          <button
            onClick={() => { setShowCustomPicker(v => !v); setActiveFilter('custom') }}
            className={`px-4 py-1.5 rounded-full text-sm font-medium transition-all flex items-center gap-1.5 ${
              activeFilter === 'custom'
                ? 'bg-[#1f1d4f] text-white shadow-[0_4px_12px_-4px_rgb(31_29_79/0.5)] dark:bg-white dark:text-[#1f1d4f]'
                : 'bg-white text-gray-600 ring-1 ring-gray-200 hover:ring-gray-300 hover:text-gray-900 dark:bg-gray-800 dark:text-gray-300 dark:ring-white/10'
            }`}>
            <CalendarDays className="w-3.5 h-3.5" />
            {customLabel ?? 'Custom Range'}
            {activeFilter === 'custom' && customLabel && (
              <span className="ml-1" onClick={e => {
                e.stopPropagation()
                setActiveFilter('month')
                setCustomFrom('')
                setCustomTo('')
                setShowCustomPicker(false)
              }}>
                <X className="w-3 h-3" />
              </span>
            )}
          </button>

          {branches.length > 0 && (
            <div className="ml-auto flex items-center gap-2">
              <Building2 className="w-4 h-4 text-gray-400 flex-shrink-0" />
              <select value={activeBranch} onChange={(e) => setActiveBranch(e.target.value)} aria-label="Location"
                className="h-8 rounded-lg border border-gray-200 bg-white px-2.5 pr-7 text-xs font-medium text-gray-700 shadow-sm focus:outline-none focus:ring-2 focus:ring-primary/30 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-200">
                {!(branchIds && branchIds.length === 1) && <option value="all">{branchIds && branchIds.length ? 'All my locations' : 'All locations'}</option>}
                {branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
            </div>
          )}
        </div>

        {showCustomPicker && (
          <div className="flex flex-wrap items-center gap-3 p-3 bg-gray-50 border border-gray-100 rounded-xl dark:bg-gray-800 dark:border-gray-700">
            <div className="flex items-center gap-2">
              <label className="text-xs text-gray-500 whitespace-nowrap">From</label>
              <input type="date" value={customFrom} onChange={e => setCustomFrom(e.target.value)}
                className="h-8 px-2 text-sm border border-gray-200 rounded-lg bg-white focus:outline-none focus:ring-1 focus:ring-primary/50 dark:bg-gray-900 dark:border-gray-600" />
            </div>
            <div className="flex items-center gap-2">
              <label className="text-xs text-gray-500 whitespace-nowrap">To</label>
              <input type="date" value={customTo} onChange={e => setCustomTo(e.target.value)}
                className="h-8 px-2 text-sm border border-gray-200 rounded-lg bg-white focus:outline-none focus:ring-1 focus:ring-primary/50 dark:bg-gray-900 dark:border-gray-600" />
            </div>
            {customFrom && customTo && (
              <span className="text-xs text-gray-500">
                {format(parseISO(customFrom), 'MMM d')} – {format(parseISO(customTo), 'MMM d, yyyy')}
              </span>
            )}
          </div>
        )}
      </div>

      <CustomizeDashboard open={customizing} onOpenChange={setCustomizing} items={layoutItems} data={layoutData} onSaved={setLayoutData} />

      {/* ── Cards, in the order chosen under Customize ── */}
      <div className="grid grid-cols-2 lg:grid-cols-12 gap-4">
        {layoutItems.filter((w) => !w.hidden).map((w) => {
          const el = cards[w.id]
          return el ? <div key={w.id} data-widget={w.id} className={`${SIZE_CLASS[w.size]} min-w-0 [&>*]:h-full`}>{el}</div> : null
        })}
        {layoutItems.every((w) => w.hidden) && (
          <div className="col-span-2 lg:col-span-12 rounded-lg border border-dashed border-gray-300 py-12 text-center text-sm text-gray-500">
            All cards are hidden. Use Customize to choose what Home shows.
          </div>
        )}
      </div>

    </div>
  )
}
