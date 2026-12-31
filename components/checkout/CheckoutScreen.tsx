'use client'
/* eslint-disable react-hooks/preserve-manual-memoization --
   The order panel is rendered by calling renderOrderPanel() (so its inputs keep focus while typing);
   the React Compiler can't keep this page's useMemo calls around that, but it isn't enabled for this app. */

import { useEffect, useState, useMemo, useCallback, useRef } from 'react'
import { format } from 'date-fns'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { createClient } from '@/lib/supabase/client'
import { formatMoney } from '@/lib/region'
import { EMPTY_PRICING, choiceExtra, linePrice, loadPricingSetup, questionsFor, quoteOptions, type Answers, type PricingSetup } from '@/lib/pricing'
import { useUserContext } from '@/components/RoleContext'
import type { DiscountType, DiscountReason, PaymentMethod, WalkIn, Service, StaffMember, ClientMembership, ClientPackage, Branch } from '@/lib/types'
import FeedbackModal from '@/components/FeedbackModal'
import InvoiceModal, { type InvoiceData } from '@/components/InvoiceModal'
import { RedeemGiftCardDialog, SellGiftCardDialog, type AppliedGiftCard, type CartGiftCard } from '@/components/checkout/GiftCardDialogs'
import { SellPackageDialog, type CartPackage } from '@/components/checkout/SellPackageDialog'
import { paymentLines } from '@/components/InvoiceModal'
import { ReceiptPanel } from '@/components/receipt/ReceiptPanel'
import { effectiveRates, splitTax, taxLabel, taxName, taxOn, type TaxRates } from '@/lib/checkout/tax'
import { SplitPaymentDialog, type PaymentLine } from '@/components/checkout/SplitPaymentDialog'
import { HoldCartDialog, HeldCartsDialog, type HeldCart } from '@/components/checkout/HeldCarts'
import { TopUpDialog } from '@/components/wallet/TopUpDialog'
import { OpenShiftDialog } from '@/components/shifts/ShiftDialogs'
import type { ShiftCurrent } from '@/lib/shifts'
import { methodWords } from '@/lib/checkout/split'
import { completeSale, formatInvoiceNo, PREPAID_METHOD, saleError, type SalePayload, type SaleResult } from '@/lib/checkout/sale'
import Link from 'next/link'
import { useFeatures } from '@/lib/features'
import { can } from '@/lib/permissions'
import {
  Zap, Loader2, X, Banknote, CreditCard, User, Phone, Search,
  Star, ChevronDown, ChevronUp, CheckCircle2, Receipt, Printer,
  MessageSquare, ShoppingCart, Trash2, Package, Clock, History, LayoutGrid, List,
  Crown, Tag, Building2, Plus, Minus, ChevronLeft, ChevronRight,
  ShoppingBag, RotateCcw, Gift, Mail, PauseCircle, Wallet as WalletIcon,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { cn } from '@/lib/utils'
import { BrandLoader } from '@/components/brand/BrandLoader'
import { useConfirm } from '@/components/ConfirmProvider'

// ──────────────── Types ────────────────

type DealItem = {
  id: string
  name: string
  description: string | null
  price: number
  is_active: boolean
  deal_services: { services: { id: string; name: string; price: number; duration: number } | null }[]
}

type PaymentMethodConfig = { value: string; label: string; enabled: boolean; type?: string }
type ServiceItem = Pick<Service, 'id' | 'name' | 'price' | 'duration'> & { category_id?: string | null }
type ServiceCategory = { id: string; name: string }
type StaffItem = Pick<StaffMember, 'id' | 'name'>
type ClientProfile = { name: string; phone: string; loyalty_balance: number }

type TodayOrder = {
  id: string
  client_name: string | null
  client_phone: string | null
  total: number
  payment_method: string
  payment_status?: string
  created_at: string
  gift_card_amount?: number | null
  tip_amount?: number | null
  invoice_no?: number | null
  walk_in_services: { services: { name: string } | null }[]
  walk_in_products?: { name: string; quantity: number }[]
}

type RetailProduct = { id: string; name: string; selling_price: number; quantity: number; unit: string; purchase_unit?: string | null; per_purchase?: number | null }
// retail is sold by the bought unit (a bottle); stock is kept in the usage unit (g) — show and limit in bottles
const asSold = (p: RetailProduct, qty: number): RetailProduct => {
  const per = p.purchase_unit ? Math.max(Number(p.per_purchase) || 1, 1e-9) : 1
  return per === 1 ? { ...p, quantity: qty } : { ...p, quantity: Math.floor((qty / per) * 100) / 100, unit: p.purchase_unit as string }
}

const DEFAULT_PAYMENT_METHODS: PaymentMethodConfig[] = [
  { value: 'cash', label: 'Cash', enabled: true },
  { value: 'card', label: 'Card', enabled: true },
]

const DISCOUNT_REASONS: { value: DiscountReason; label: string }[] = [
  { value: 'loyalty', label: 'Loyalty Reward' },
  { value: 'promo', label: 'Promotion' },
  { value: 'staff_discount', label: 'Staff Discount' },
  { value: 'birthday', label: 'Birthday' },
  { value: 'other', label: 'Other' },
]

const PM_COLORS: Record<string, string> = {
  cash: 'bg-green-500 hover:bg-green-600',
  card: 'bg-blue-500 hover:bg-blue-600',
}

function formatCurrency(n: number, currency = 'USD') {
  return formatMoney(Number(n) || 0, currency, typeof navigator !== 'undefined' ? navigator.language : 'en-US')
}

function localDate(dateStr: string) {
  return new Date(`${dateStr}T00:00:00`)
}

function shiftDate(dateStr: string, days: number) {
  const date = localDate(dateStr)
  date.setDate(date.getDate() + days)
  return format(date, 'yyyy-MM-dd')
}

// ──────────────── Receipt View ────────────────

/** Everything the receipt shows, worked out once at checkout so the screen, print and PDF agree */
type ReceiptData = {
  walkInId: string | null; transactionId: string | null; invoiceNo: number | null; createdAt: string; clientName: string | null; clientPhone: string | null; staffName: string | null
  items: string[]; subtotal: number; discount: number; loyalty: number; taxPct: number; tax: number; total: number
  serviceTax?: number; productTax?: number; rates?: TaxRates; taxInclusive?: boolean; taxLabelText?: string | null
  giftUsed: number; giftCode: string | null; tip: number; cards: { code: string; amount: number; tax: number }[]; method: string
}

// one % on the invoice only when a single rate was charged (services and products at different rates → plain "Tax")
function invoiceTaxPct(r: ReceiptData): number | undefined {
  if (!r.rates) return r.taxPct
  const s = (r.serviceTax ?? 0) > 0, p = (r.productTax ?? 0) > 0
  if (s && p) return r.rates.service === r.rates.product ? r.rates.service : undefined
  return s ? r.rates.service : p ? r.rates.product : r.taxPct
}

function receiptInvoiceData(r: ReceiptData) {
  return {
    invoiceNo: r.invoiceNo, total: r.total, subtotal: r.subtotal, taxAmount: r.tax, taxInclusive: r.taxInclusive, taxPercentage: invoiceTaxPct(r), tipAmount: r.tip || undefined,
    giftCardAmount: r.giftUsed || undefined, giftCardCode: r.giftCode ?? undefined, giftCardsSold: r.cards, paymentMethod: r.method,
    date: r.createdAt.slice(0, 10),
  }
}

function ReceiptView({ receipt: r, currency, salonName }: { receipt: ReceiptData; currency: string; salonName: string }) {
  const hasSale = r.items.length > 0 || r.total > 0
  const lines = paymentLines(receiptInvoiceData(r), r.total)
  const row = (label: string, value: string, cls = '') => (
    <div className={cn('flex justify-between gap-3', cls)}><span className="text-gray-500">{label}</span><span className="text-right">{value}</span></div>
  )
  return (
    <div id="walkin-receipt" className="bg-white rounded-xl border border-gray-200 p-6 font-mono text-sm max-w-xs mx-auto">
      <div className="text-center mb-4">
        <p className="font-bold text-lg">{salonName || 'Snipforce'}</p>
        <p className="text-xs text-gray-500">Receipt{r.invoiceNo ? ` ${formatInvoiceNo(r.invoiceNo)}` : ''}</p>
        <p className="text-xs text-gray-400">{format(new Date(r.createdAt), 'MMM d, yyyy — h:mm a')}</p>
      </div>
      <div className="border-t border-dashed border-gray-300 my-3" />
      <div className="space-y-1">
        {r.clientName && row('Client', r.clientName, 'font-medium')}
        {r.items.length > 0 && row('Items', r.items.join(', '))}
        {r.staffName && row('Staff', r.staffName)}
      </div>
      {hasSale && (
        <>
          <div className="border-t border-dashed border-gray-300 my-3" />
          <div className="space-y-1">
            {row('Subtotal', formatCurrency(r.subtotal, currency))}
            {r.discount > 0 && row('Discount', `-${formatCurrency(r.discount, currency)}`, 'text-green-600')}
            {r.loyalty > 0 && row('Loyalty redeemed', `-${formatCurrency(r.loyalty, currency)}`, 'text-purple-600')}
            {r.rates && (r.serviceTax ?? 0) + (r.productTax ?? 0) > 0 ? <>
              {(r.serviceTax ?? 0) > 0 && row(taxLabel('service', r.rates.service, { name: r.taxLabelText, inclusive: r.taxInclusive }), formatCurrency(r.serviceTax ?? 0, currency))}
              {(r.productTax ?? 0) > 0 && row(taxLabel('product', r.rates.product, { name: r.taxLabelText, inclusive: r.taxInclusive }), formatCurrency(r.productTax ?? 0, currency))}
            </> : r.tax > 0 && row(`Tax (${r.taxPct}%)`, formatCurrency(r.tax, currency))}
            <div className="flex justify-between font-bold text-base border-t border-gray-200 pt-1 mt-1">
              <span>{lines.length ? 'BILL TOTAL' : 'TOTAL'}</span><span>{formatCurrency(r.total, currency)}</span>
            </div>
          </div>
        </>
      )}
      {lines.length > 0 && (
        <div className="space-y-1 mt-2">
          {lines.map((l) => l.strong ? (
            <div key={l.label} className="flex justify-between font-bold text-base border-t border-gray-200 pt-1 mt-1">
              <span className="capitalize">{l.label}</span><span>{formatCurrency(l.value, currency)}</span>
            </div>
          ) : (
            <div key={l.label} className="flex justify-between gap-3">
              <span className="text-gray-500">{l.label}</span><span>{l.sign === '-' ? '-' : '+'}{formatCurrency(l.value, currency)}</span>
            </div>
          ))}
        </div>
      )}
      {lines.length === 0 && hasSale && row('Paid by', methodWords(r.method), 'mt-1 capitalize')}
      {r.cards.length > 0 && (
        <p className="mt-3 text-[11px] leading-snug text-gray-500">Gift card balances can be used on any future visit. Keep the code safe — it works like cash.</p>
      )}
      <div className="border-t border-dashed border-gray-300 my-3" />
      <div className="text-center text-xs text-gray-400">
        <p>Thank you for visiting!</p>
        <p className="mt-1">Powered by Snipforce</p>
      </div>
    </div>
  )
}

/** Invoice numbers for a list of sales (none before the 10 Dec database update) */
async function withInvoiceNos(rows: TodayOrder[]): Promise<TodayOrder[]> {
  if (!rows.length) return rows
  const { data, error } = await createClient().from('pos_transactions').select('walk_in_id, invoice_no').eq('kind', 'sale').in('walk_in_id', rows.map((r) => r.id))
  if (error || !data) return rows
  const byId = new Map((data as { walk_in_id: string; invoice_no: number }[]).map((t) => [t.walk_in_id, t.invoice_no]))
  return rows.map((r) => ({ ...r, invoice_no: byId.get(r.id) ?? null }))
}

// ──────────────── Main Component ────────────────

/** What the Queue (or an appointment) hands to checkout: the same fields the walk-in page reads from storage. */
export type CheckoutPrefill = {
  client_name?: string; client_phone?: string; staff_id?: string
  branch_id?: string; service_ids?: string[]; appointment_id?: string
}

/**
 * The full checkout. Used as the Checkout page and, with `embedded`, inside the Queue's checkout window
 * (same component, same sale logic). `onDone` runs once a sale is finished and its receipt is closed.
 */
export function CheckoutScreen({ embedded = false, prefill = null, onDone }: {
  embedded?: boolean; prefill?: CheckoutPrefill | null; onDone?: () => void
} = {}) {
  const askConfirm = useConfirm()
  const { role, ownerId, permissions, branchIds: myBranchIds, isOwner } = useUserContext()
  const permCtx = { isOwner, role, permissions }
  const canRefund = can(permCtx, 'orders_refund')
  const canOrders = can(permCtx, 'orders')
  const canOrderDetails = can(permCtx, 'orders_details')
  const router = useRouter()

  // Data
  const [services, setServices] = useState<ServiceItem[]>([])
  const [serviceCats, setServiceCats] = useState<ServiceCategory[]>([])
  const [serviceCat, setServiceCat] = useState('')   // '' = all categories, '__none' = no category
  const [discountLimit, setDiscountLimit] = useState<number | null>(null)   // max manual discount % for this user; null = no limit
  const [staffList, setStaffList] = useState<StaffItem[]>([])
  const [branches, setBranches] = useState<Branch[]>([])
  const [deals, setDeals] = useState<DealItem[]>([])
  const [paymentMethodConfig, setPaymentMethodConfig] = useState<PaymentMethodConfig[]>(DEFAULT_PAYMENT_METHODS)
  const [currency, setCurrency] = useState('USD')
  const [salonName, setSalonName] = useState('')
  const [salonAddress, setSalonAddress] = useState('')
  const [taxPercentage, setTaxPercentage] = useState(0)   // service tax in force (gift cards use it)
  const [taxRates, setTaxRates] = useState<TaxRates>({ service: 0, product: 0 })
  const [taxIncl, setTaxIncl] = useState(false)   // listed prices already include tax
  const [taxLabelText, setTaxLabelText] = useState<string | null>(null)   // VAT, GST…
  const [ratesReady, setRatesReady] = useState(false)
  const [loyaltyEnabled, setLoyaltyEnabled] = useState(false)
  const [loyaltyEarnPct, setLoyaltyEarnPct] = useState(10)
  const [loading, setLoading] = useState(true)

  // Order form
  const [clientPhone, setClientPhone] = useState('')
  const [clientName, setClientName] = useState('')
  // client email: asked for when the salon wants it and we don't already have it
  const [clientEmail, setClientEmail] = useState('')
  const [knownEmail, setKnownEmail] = useState<string | null>(null)
  const [emailMode, setEmailMode] = useState<'optional' | 'required' | 'off'>('optional')
  const [emailClash, setEmailClash] = useState<string | null>(null)
  // split payment + held orders
  const [splitOpen, setSplitOpen] = useState(false)
  const [holdOpen, setHoldOpen] = useState(false)
  const [heldOpen, setHeldOpen] = useState(false)
  const [heldCarts, setHeldCarts] = useState<HeldCart[]>([])
  const [heldBusy, setHeldBusy] = useState<string | null>(null)
  // client wallet (null = unknown client / no lookup)
  const [walletBalance, setWalletBalance] = useState<number | null>(null)
  const [topUpOpen, setTopUpOpen] = useState(false)
  // shifts: with the feature on, payments need an open shift at this location
  const [shiftState, setShiftState] = useState<ShiftCurrent | null>(null)
  const [openShiftDlg, setOpenShiftDlg] = useState(false)
  const [salonTz, setSalonTz] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone)
  const [staffId, setStaffId] = useState('')
  const [branchId, setBranchId] = useState('')
  // serviceQuantities: { [serviceId]: quantity }
  const [serviceQuantities, setServiceQuantities] = useState<Record<string, number>>({})
  // stylist-level prices and service options (customizations)
  const [pricing, setPricing] = useState<PricingSetup>(EMPTY_PRICING)
  const [posAnswers, setPosAnswers] = useState<Record<string, Answers>>({})
  // prices/options already agreed on the booking being checked out (kept as quoted)
  const [bookedLines, setBookedLines] = useState<Record<string, { price: number; options: string | null }>>({})
  const [selectedDealId, setSelectedDealId] = useState('')
  const [discountType, setDiscountType] = useState<DiscountType>('percentage')
  const [discountValue, setDiscountValue] = useState('')
  const [discountReason, setDiscountReason] = useState<DiscountReason | ''>('')
  const [loyaltyRedeem, setLoyaltyRedeem] = useState('')
  const [notes, setNotes] = useState('')
  const [showNotes, setShowNotes] = useState(false)
  // Tip (on top of the bill, goes to the stylist) and gift card part-payment
  const [tipAmount, setTipAmount] = useState(0)
  const [tipDialog, setTipDialog] = useState(false)
  const [tipInput, setTipInput] = useState('')
  const [giftCard, setGiftCard] = useState<AppliedGiftCard | null>(null)
  const [giftDialog, setGiftDialog] = useState(false)
  const [sellGiftOpen, setSellGiftOpen] = useState(false)
  const [sellPkgOpen, setSellPkgOpen] = useState(false)
  const [cartPkgs, setCartPkgs] = useState<CartPackage[]>([])
  // gift cards bought in this order (created when it's paid) and where gift card tax is charged
  const [cartCards, setCartCards] = useState<CartGiftCard[]>([])
  const [giftTaxAtSale, setGiftTaxAtSale] = useState(false)
  const [receipt, setReceipt] = useState<ReceiptData | null>(null)

  // UI
  const [searchQuery, setSearchQuery] = useState('')
  const [activeTab, setActiveTab] = useState<'all' | 'services' | 'deals' | 'products'>('all')
  const [rawProducts, setRawProducts] = useState<RetailProduct[]>([])
  // stock of each product at each location (null until loaded, or before the 19 Dec database update)
  const [prodLevels, setProdLevels] = useState<{ item_id: string; branch_id: string | null; quantity: number }[] | null>(null)
  const [productQuantities, setProductQuantities] = useState<Record<string, number>>({})
  const [refunding, setRefunding] = useState<string | null>(null)
  const [showOrderSheet, setShowOrderSheet] = useState(false)
  const [submitting, setSubmitting] = useState(false)

  // Client lookup
  const [clientProfile, setClientProfile] = useState<ClientProfile | null>(null)
  const [lookingUp, setLookingUp] = useState(false)

  // Membership / package
  const [activeMemberships, setActiveMemberships] = useState<ClientMembership[]>([])
  const [activePackages, setActivePackages] = useState<ClientPackage[]>([])
  const [membershipRedemptions, setMembershipRedemptions] = useState<Record<string, string>>({})
  const [packageRedemptions, setPackageRedemptions] = useState<Record<string, string>>({})
  const [balanceUse, setBalanceUse] = useState('')
  const [showDiscountSection, setShowDiscountSection] = useState(false)

  // After completion
  const [feedbackWalkIn, setFeedbackWalkIn] = useState<WalkIn | null>(null)
  const pendingFeedback = useRef<WalkIn | null>(null)
  const { features } = useFeatures(ownerId)
  const reviewPrompt = features.review_prompt
  const [invoiceData, setInvoiceData] = useState<InvoiceData | null>(null)

  // View mode & history
  const [serviceViewMode, setServiceViewMode] = useState<'grid' | 'list'>('grid')
  const [activeMainTab, setActiveMainTab] = useState<'pos' | 'history'>('pos')
  const [todayOrders, setTodayOrders] = useState<TodayOrder[]>([])
  const [selectedOrderDetail, setSelectedOrderDetail] = useState<TodayOrder | null>(null)
  // Reprint: the till transaction of an earlier sale, shown read-only as a duplicate copy
  const [reprintTx, setReprintTx] = useState<string | null>(null)
  const [reprintLoading, setReprintLoading] = useState<string | null>(null)
  const [ordersDate, setOrdersDate] = useState(() => format(new Date(), 'yyyy-MM-dd'))
  const [linkedAppointmentId, setLinkedAppointmentId] = useState('')
  const [prepaidLeft, setPrepaidLeft] = useState(0)
  useEffect(() => {
    setPrepaidLeft(0)
    if (!linkedAppointmentId) return
    let live = true
    createClient().rpc('appointment_prepaid', { p_appointment: linkedAppointmentId }).then(({ data }) => { if (live) setPrepaidLeft(Number((data as { left?: number } | null)?.left ?? 0)) })
    return () => { live = false }
  }, [linkedAppointmentId])
  const [noAccess, setNoAccess] = useState(false)
  // embedded: a sale was completed; once its receipt (and any invoice or feedback window) is closed, hand back
  const [saleDone, setSaleDone] = useState(false)

  useEffect(() => {
    const saved = localStorage.getItem('walkin_view_mode')
    if (saved === 'list' || saved === 'grid') setServiceViewMode(saved)
  }, [])

  // Pre-fill from appointment check-in
  useEffect(() => {
    // embedded checkout gets its ticket directly; the page reads what the appointment screen left in storage
    const prefillRaw = prefill ? null : localStorage.getItem('walkin_prefill')
    if (!prefill && !prefillRaw) return
    try {
      const data: CheckoutPrefill = prefill ?? JSON.parse(prefillRaw!)
      if (data.client_name) setClientName(data.client_name)
      if (data.client_phone) { setClientPhone(data.client_phone) }
      if (data.staff_id) setStaffId(data.staff_id)
      if (data.branch_id) setBranchId(data.branch_id)
      if (data.service_ids && data.service_ids.length > 0) {
        const qtys: Record<string, number> = {}
        data.service_ids.forEach((id: string) => { qtys[id] = (qtys[id] ?? 0) + 1 })
        setServiceQuantities(qtys)
      }
      if (data.appointment_id) {
        setLinkedAppointmentId(data.appointment_id)
        createClient().from('appointment_services').select('service_id, price, options').eq('appointment_id', data.appointment_id)
          .then(({ data: lines, error }) => {
            if (error || !lines) return
            const map: Record<string, { price: number; options: string | null }> = {}
            for (const l of lines as { service_id: string; price: number | null; options: { answer: string }[] | null }[]) {
              if (l.price == null || map[l.service_id]) continue
              map[l.service_id] = { price: Number(l.price), options: Array.isArray(l.options) && l.options.length ? l.options.map((o) => o.answer).join(', ') : null }
            }
            setBookedLines(map)
          })
      }
      if (!prefill) localStorage.removeItem('walkin_prefill')
      setActiveMainTab('pos')
    } catch {}
  }, []) // eslint-disable-line react-hooks/exhaustive-deps -- the ticket is read once, when checkout opens

  useEffect(() => {
    const hasAccess =
      ['owner', 'regional_manager', 'manager', 'receptionist', 'cashier'].includes(role) ||
      (permissions && permissions.includes('walkin'))
    if (!hasAccess) {
      if (embedded) { setNoAccess(true); setLoading(false); return }
      router.replace('/appointments')
      return
    }
    loadData()
  }, [role, permissions, router]) // eslint-disable-line react-hooks/exhaustive-deps

  const fetchOrdersForDate = useCallback(async (dateStr: string) => {
    const supabase = createClient()
    // orders of that business day (a late-night salon's 1 AM checkouts belong to the evening before)
    const { data } = await supabase
      .from('walk_ins')
      .select('id, client_name, client_phone, total, payment_method, payment_status, created_at, gift_card_amount, tip_amount, walk_in_services(services(name)), walk_in_products(name, quantity)')
      .eq('user_id', ownerId)
      .eq('business_date', dateStr)
      .order('created_at', { ascending: false })
    setTodayOrders(await withInvoiceNos((data as unknown as TodayOrder[]) ?? []))
  }, [ownerId])

  useEffect(() => {
    if (!loading) fetchOrdersForDate(ordersDate)
  }, [ordersDate, loading, fetchOrdersForDate])  

  async function loadData() {
    const supabase = createClient()
    const [svcRes, staffRes, profileRes, dealsRes, branchRes] = await Promise.all([
      supabase.from('services').select('id, name, price, duration, category_id').eq('user_id', ownerId).order('name'),
      supabase.from('staff').select('*').eq('user_id', ownerId).eq('is_active', true).order('name'),
      supabase.from('profiles').select('salon_currency, salon_name, salon_address, tax_percentage, loyalty_enabled, loyalty_earn_pct, payment_methods').eq('id', ownerId).single(),
      supabase.from('deals').select('id, name, description, price, is_active, deal_services(services(id, name, price, duration))').eq('user_id', ownerId).eq('is_active', true).order('name'),
      supabase.from('branches').select('*').eq('user_id', ownerId).order('name'),
    ])
    const { data: prodData } = await supabase.from('inventory_items')
      .select('*').eq('user_id', ownerId).eq('sell_in_pos', true).not('selling_price', 'is', null).order('name')
    setRawProducts((prodData ?? []) as RetailProduct[])
    supabase.from('stock_levels').select('item_id, branch_id, quantity').eq('owner_id', ownerId)
      .then(({ data, error }) => setProdLevels(error ? null : ((data ?? []) as { item_id: string; branch_id: string | null; quantity: number }[]).map((l) => ({ ...l, quantity: Number(l.quantity) }))))
    setServices((svcRes.data ?? []) as ServiceItem[])
    supabase.from('service_categories').select('id, name').eq('owner_id', ownerId).order('sort').order('name')
      .then(({ data }) => setServiceCats((data ?? []) as ServiceCategory[]))
    supabase.rpc('my_discount_limit', { p_owner: ownerId })
      .then(({ data, error }) => setDiscountLimit(error || data == null ? null : Number(data)))
    loadPricingSetup(supabase, ownerId).then(setPricing).catch(() => setPricing(EMPTY_PRICING))
    setStaffList(((staffRes.data ?? []).filter((x: { provides_services?: boolean | null }) => x.provides_services !== false)) as StaffItem[])
    // Only the locations this user may use; with exactly one, checkout opens it automatically
    const branchList = ((branchRes.data ?? []) as Branch[]).filter(b => !myBranchIds || myBranchIds.includes(b.id))
    setBranches(branchList)
    if (branchList.length === 1) setBranchId(branchList[0].id)
    setCurrency(profileRes.data?.salon_currency ?? 'PKR')
    setSalonName(profileRes.data?.salon_name ?? '')
    setSalonAddress(profileRes.data?.salon_address ?? '')
    setTaxPercentage(profileRes.data?.tax_percentage ?? 0)
    // tax_number only exists after the 31 Dec update: before it, tax is always added on top
    void Promise.all([
      supabase.from('profiles').select('service_tax_enabled, service_tax_rate, product_tax_enabled, product_tax_rate').eq('id', ownerId).single(),
      supabase.from('profiles').select('tax_inclusive, tax_label, tax_number').eq('id', ownerId).single(),
    ]).then(([rates, mode]) => {
      const m = mode.error ? null : mode.data as { tax_inclusive?: boolean | null; tax_label?: string | null } | null
      setTaxIncl(!!m?.tax_inclusive); setTaxLabelText(m?.tax_label ?? null)
      setTaxRates(effectiveRates(rates.error || !rates.data ? { tax_percentage: profileRes.data?.tax_percentage ?? 0 } : rates.data as Parameters<typeof effectiveRates>[0]))
      setRatesReady(true)
    })
    supabase.from('profiles').select('gift_card_tax_at_sale').eq('id', ownerId).single()
      .then(({ data, error }) => setGiftTaxAtSale(!error && !!(data as { gift_card_tax_at_sale?: boolean } | null)?.gift_card_tax_at_sale))
    supabase.from('profiles').select('client_email_mode').eq('id', ownerId).single()
      .then(({ data, error }) => { const m = (data as { client_email_mode?: string } | null)?.client_email_mode; if (!error && (m === 'required' || m === 'off')) setEmailMode(m) })
    supabase.from('profiles').select('salon_timezone').eq('id', ownerId).single()
      .then(({ data }) => { const z = (data as { salon_timezone?: string } | null)?.salon_timezone; if (z) setSalonTz(z) })
    void loadHeld()
    setLoyaltyEnabled(profileRes.data?.loyalty_enabled ?? false)
    setLoyaltyEarnPct(profileRes.data?.loyalty_earn_pct ?? 10)
    setDeals((dealsRes.data as unknown as DealItem[]) ?? [])
    const pm = profileRes.data?.payment_methods
    if (pm && Array.isArray(pm) && pm.length > 0) setPaymentMethodConfig(pm as PaymentMethodConfig[])
    else setPaymentMethodConfig(DEFAULT_PAYMENT_METHODS)

    const { data: bd } = await supabase.rpc('business_today', { p_branch: null })
    const todayStr = typeof bd === 'string' ? bd : format(new Date(), 'yyyy-MM-dd')
    if (typeof bd === 'string') setOrdersDate(bd)
    const { data: todayData } = await supabase
      .from('walk_ins')
      .select('id, client_name, client_phone, total, payment_method, payment_status, created_at, gift_card_amount, tip_amount, walk_in_services(services(name)), walk_in_products(name, quantity)')
      .eq('user_id', ownerId)
      .eq('business_date', todayStr)
      .order('created_at', { ascending: false })
    setTodayOrders(await withInvoiceNos((todayData as unknown as TodayOrder[]) ?? []))

    setLoading(false)
  }

  // Hand-off from Memberships → "Continue to checkout": /walkin?sell=package:<id>&phone=…&name=…
  const sellHandled = useRef(false)
  useEffect(() => {
    if (sellHandled.current || !ownerId || !ratesReady) return
    const q = new URLSearchParams(window.location.search)
    const sell = q.get('sell')
    if (!sell) return
    sellHandled.current = true
    const [kind, id] = sell.split(':')
    if ((kind !== 'package' && kind !== 'membership') || !id) return
    const sb = createClient()
    const table = kind === 'package' ? 'packages' : 'membership_plans'
    void sb.from(table).select('id, name, price').eq('id', id).eq('owner_id', ownerId).maybeSingle().then(({ data }) => {
      const item = data as { id: string; name: string; price: number } | null
      if (!item) { toast.error('That package isn’t available any more'); return }
      const price = Number(item.price)
      setCartPkgs((prev) => [...prev, { key: `${kind}:${id}:${Date.now()}`, kind, id, name: item.name, price, tax: taxOn(price, taxRates.service, taxIncl), detail: kind === 'membership' ? 'Membership' : 'Package' }])
      setActiveMainTab('pos')
    })
    const phone = q.get('phone'); const name = q.get('name')
    if (name) setClientName(name)
    if (phone) { setClientPhone(phone); void lookupClientRef.current?.(phone) }
    window.history.replaceState(null, '', '/walkin')
  }, [ownerId, ratesReady, taxRates.service, taxIncl])
  const lookupClientRef = useRef<((phone: string) => Promise<void>) | null>(null)

  const lookupClient = useCallback(async (phone: string) => {
    const digits = phone.replace(/\D/g, '')
    if (digits.length < 7) {
      setClientProfile(null)
      setKnownEmail(null)
      setWalletBalance(null)
      setActiveMemberships([])
      setActivePackages([])
      return
    }
    setLookingUp(true)
    const supabase = createClient()
    // one lookup by phone identity (works whatever format the number was saved in)
    const { data: found } = await supabase.rpc('client_lookup', { p_phone: phone })
    const res = found as null | {
      client: { name: string; phone: string; email?: string | null; wallet_balance?: number; loyalty_balance: number } | null
      history: { name: string; phone: string } | null
      membership_ids: string[]; package_ids: string[]
    }
    const [membRes, pkgRes] = await Promise.all([
      res?.membership_ids?.length
        ? supabase.from('client_memberships').select('*, membership_plans(id, name, type, price, billing_period, discount_percentage)').in('id', res.membership_ids)
        : Promise.resolve({ data: [] }),
      res?.package_ids?.length
        ? supabase.from('client_packages').select('*, packages(id, name, price, validity_days)').in('id', res.package_ids)
        : Promise.resolve({ data: [] }),
    ])
    const matchedName = res?.client?.name || res?.history?.name || ''
    const matchedPhone = res?.client?.phone || res?.history?.phone || phone.trim()

    setClientProfile(matchedName ? { name: matchedName, phone: matchedPhone, loyalty_balance: res?.client?.loyalty_balance ?? 0 } : null)
    if (matchedName) setClientName(matchedName)
    setKnownEmail(res?.client?.email || null)
    // no wallet_balance field = database without the wallet update: show nothing
    setWalletBalance(res?.client && res.client.wallet_balance != null ? Number(res.client.wallet_balance) : null)
    setActiveMemberships((membRes.data ?? []) as unknown as ClientMembership[])
    setActivePackages((pkgRes.data ?? []) as unknown as ClientPackage[])
    setLookingUp(false)
  }, [ownerId])
  useEffect(() => { lookupClientRef.current = lookupClient }, [lookupClient])

  function addService(id: string) {
    setServiceQuantities(prev => ({ ...prev, [id]: (prev[id] ?? 0) + 1 }))
  }

  function removeService(id: string) {
    setServiceQuantities(prev => {
      const n = { ...prev }
      if (!n[id] || n[id] <= 1) {
        delete n[id]
        setMembershipRedemptions(m => { const nm = { ...m }; delete nm[id]; return nm })
        setPackageRedemptions(p => { const np = { ...p }; delete np[id]; return np })
      } else {
        n[id] = n[id] - 1
      }
      return n
    })
  }

  function removeServiceCompletely(id: string) {
    setServiceQuantities(prev => { const n = { ...prev }; delete n[id]; return n })
    setMembershipRedemptions(m => { const n = { ...m }; delete n[id]; return n })
    setPackageRedemptions(p => { const n = { ...p }; delete n[id]; return n })
  }

  // Keep toggleService for backward compatibility with deal selection
  function toggleService(id: string) {
    setServiceQuantities(prev => {
      if (prev[id]) {
        const n = { ...prev }; delete n[id]
        setMembershipRedemptions(m => { const nm = { ...m }; delete nm[id]; return nm })
        setPackageRedemptions(p => { const np = { ...p }; delete np[id]; return np })
        return n
      }
      return { ...prev, [id]: 1 }
    })
  }

  function toggleMembershipRedemption(serviceId: string, membershipId: string) {
    setMembershipRedemptions(prev => {
      const n = { ...prev }
      if (n[serviceId] === membershipId) { delete n[serviceId]; return n }
      return { ...n, [serviceId]: membershipId }
    })
    setPackageRedemptions(prev => { const n = { ...prev }; delete n[serviceId]; return n })
  }

  function togglePackageRedemption(serviceId: string, pkgId: string) {
    setPackageRedemptions(prev => {
      const n = { ...prev }
      if (n[serviceId] === pkgId) { delete n[serviceId]; return n }
      return { ...n, [serviceId]: pkgId }
    })
    setMembershipRedemptions(prev => { const n = { ...prev }; delete n[serviceId]; return n })
  }

  // A deal is one line with its included services listed under it.
  // Tapping a service adds it as an extra, charged line with its own − / + controls.
  function selectDeal(id: string) {
    setSelectedDealId(prev => (prev === id ? '' : id))
  }

  function addProduct(p: RetailProduct) {
    setProductQuantities(prev => {
      const next = (prev[p.id] ?? 0) + 1
      if (next > Number(p.quantity)) { toast.error(`Only ${Number(p.quantity)} ${p.unit} of ${p.name} in stock`); return prev }
      return { ...prev, [p.id]: next }
    })
  }
  function removeProduct(id: string, all = false) {
    setProductQuantities(prev => {
      const n = { ...prev }
      if (all || (n[id] ?? 0) <= 1) delete n[id]; else n[id] = n[id] - 1
      return n
    })
  }

  async function refundOrder(order: TodayOrder) {
    const reason = window.prompt(`Refund ${order.client_name || 'this sale'} (${formatCurrency(order.total, currency)})? Products go back into stock, and gift cards bought in this sale are cancelled if unused. Reason (required — it’s kept in the activity log):`, '')
    if (reason === null) return
    if (reason.trim().length < 3) { toast.error('Enter the reason for the refund'); return }
    setRefunding(order.id)
    const { data: res, error } = await createClient().rpc('refund_sale', { p_walk_in: order.id, p_reason: reason || null, p_restock: true })
    setRefunding(null)
    if (error) { toast.error(error.message.includes('NOT_ALLOWED') ? 'Your role can’t refund orders. Ask the owner.' : error.message.includes('REASON_REQUIRED') ? 'Enter the reason for the refund' : error.message.includes('ALREADY_REFUNDED') ? 'This sale was already refunded' : saleError(error.message)); return }
    const out = res as null | { amount: number; refund_invoice_no: number; gift_card_restored: number; wallet_restored?: number; cards_voided: string[]; cards_kept: string[] }
    if (!out) {
      // database not updated yet: the older steps
      const { data: gtx } = await createClient().from('gift_card_transactions').select('id').eq('walk_in_id', order.id).eq('kind', 'redeem').is('reversed_by', null)
      for (const t of (gtx ?? []) as { id: string }[]) await createClient().rpc('gift_card_reverse', { p_tx: t.id })
      await createClient().rpc('gift_card_refund_sale', { p_walk_in: order.id })
      toast.success('Sale refunded')
    } else {
      toast.success([
        `Refunded ${formatCurrency(Number(out.amount), currency)} · ${formatInvoiceNo(out.refund_invoice_no)}`,
        Number(out.gift_card_restored) > 0 ? `${formatCurrency(Number(out.gift_card_restored), currency)} back on the gift card` : '',
        Number(out.wallet_restored) > 0 ? `${formatCurrency(Number(out.wallet_restored), currency)} back in the client’s wallet` : '',
        out.cards_voided.length ? `gift card ${out.cards_voided.join(', ')} cancelled` : '',
      ].filter(Boolean).join(' — '))
      if (out.cards_kept.length) toast.warning(`Gift card ${out.cards_kept.join(', ')} from this sale has already been used, so it was kept. Cancel it from Gift cards if needed.`)
    }
    setTodayOrders(prev => prev.map(o => o.id === order.id ? { ...o, payment_status: 'refunded' } : o))
  }

  /** Close the receipt; then (if the salon uses it) ask the client for a review */
  async function openReprint(walkInId: string) {
    setReprintLoading(walkInId)
    const { data, error } = await createClient().from('pos_transactions').select('id').eq('walk_in_id', walkInId).eq('kind', 'sale').limit(1).maybeSingle()
    setReprintLoading(null)
    if (error || !data) { toast.error('This sale has no stored receipt to print.'); return }
    setSelectedOrderDetail(null)
    setReprintTx((data as { id: string }).id)
  }

  function closeReceipt() {
    setReceipt(null)
    if (pendingFeedback.current) { setFeedbackWalkIn(pendingFeedback.current); pendingFeedback.current = null }
  }

  // ask for an email only when the salon wants it, a phone is entered and the client has none on file
  const askEmail = emailMode !== 'off' && clientPhone.replace(/\D/g, '').length >= 7 && !knownEmail
  async function checkEmailClash() {
    const e = clientEmail.trim()
    setEmailClash(null)
    if (!e || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) return
    const { data } = await createClient().rpc('client_email_in_use', { p_email: e, p_phone: clientPhone.trim() || null })
    const names = (data ?? []) as unknown as string[] | { name: string }[]
    const list = Array.isArray(names) ? names.map((n) => (typeof n === 'string' ? n : n.name)).filter(Boolean) : []
    if (list.length) setEmailClash(list.slice(0, 2).join(', '))
  }

  const loadShift = useCallback(async () => {
    if (!features.shifts) { setShiftState(null); return }
    // several locations: the drawer belongs to one, so wait until it is chosen
    if (branches.length > 1 && !branchId) { setShiftState(null); return }
    const { data, error } = await createClient().rpc('shift_current', { p_branch: branchId || null })
    setShiftState(error ? null : (data as ShiftCurrent))
  }, [features.shifts, branchId, branches.length])
  useEffect(() => { void loadShift() }, [loadShift])
  // remember the location, so the Shifts page opens on the same drawer
  useEffect(() => { if (branchId) { try { localStorage.setItem('sf.lastBranch', branchId) } catch { /* storage off */ } } }, [branchId])
  const needShift = !!shiftState?.enabled && !shiftState.shift

  // ── Held orders: park the cart, pick it up later (whole location) ──
  async function loadHeld() {
    const { data, error } = await createClient().rpc('held_carts_list')
    if (!error) setHeldCarts((data ?? []) as HeldCart[])
  }
  async function holdOrder(label: string) {
    setHeldBusy('hold')
    const cart = {
      v: 1, clientPhone, clientName, clientEmail, staffId, branchId, serviceQuantities, posAnswers, bookedLines, linkedAppointmentId,
      selectedDealId, discountType, discountValue, discountReason, loyaltyRedeem, balanceUse, notes, tipAmount, productQuantities,
      cartCards, cartPkgs, membershipRedemptions, packageRedemptions, giftCard,
    }
    const { error } = await createClient().rpc('hold_cart', { p: {
      label, client_name: clientName.trim() || null, client_phone: clientPhone.trim() || null, branch_id: branchId || null,
      item_count: orderItemCount, total: amountDue, cart,
    } })
    setHeldBusy(null)
    if (error) {
      toast.error(error.message.includes('hold_cart') ? 'Holding orders needs the 12 Dec database update (20261212_split_payments_hold.sql).'
        : error.message.includes('TOO_MANY_HELD') ? 'Too many orders on hold. Finish or discard some first.' : error.message.includes('NOT_ALLOWED') ? 'You can’t hold orders here' : error.message)
      return
    }
    setHoldOpen(false)
    setShowOrderSheet(false)
    clearOrder()
    toast.success(`Order held: ${label}`)
    void loadHeld()
  }
  async function resumeHeld(c: HeldCart) {
    if (orderItemCount > 0) { toast.error('Hold or clear the current order first'); return }
    setHeldBusy(c.id)
    const { data, error } = await createClient().rpc('take_held_cart', { p_id: c.id })
    setHeldBusy(null)
    if (error) { toast.error(error.message.includes('HELD_CART_GONE') ? 'Someone else already opened this order' : error.message); void loadHeld(); return }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const h = (data ?? {}) as Record<string, any>
    const obj = (x: unknown) => (x && typeof x === 'object' && !Array.isArray(x) ? x : {})
    const str = (x: unknown) => (typeof x === 'string' ? x : '')
    // only keep items that still exist
    const svcIds = new Set(services.map((x) => x.id)); const prodIds = new Set(products.map((x) => x.id))
    const sq = Object.fromEntries(Object.entries(obj(h.serviceQuantities) as Record<string, number>).filter(([id, q]) => svcIds.has(id) && Number(q) > 0))
    const pq = Object.fromEntries(Object.entries(obj(h.productQuantities) as Record<string, number>).filter(([id, q]) => prodIds.has(id) && Number(q) > 0))
    const dropped = Object.keys(obj(h.serviceQuantities)).length - Object.keys(sq).length + Object.keys(obj(h.productQuantities)).length - Object.keys(pq).length
    setClientPhone(str(h.clientPhone)); setClientName(str(h.clientName)); setClientEmail(str(h.clientEmail))
    setStaffId(staffList.some((x) => x.id === h.staffId) ? h.staffId : '')
    if (h.branchId && branches.some((b) => b.id === h.branchId)) setBranchId(h.branchId)
    setServiceQuantities(sq); setProductQuantities(pq)
    setPosAnswers(obj(h.posAnswers) as Record<string, Answers>); setBookedLines(obj(h.bookedLines) as Record<string, { price: number; options: string | null }>)
    setLinkedAppointmentId(str(h.linkedAppointmentId))
    setSelectedDealId(deals.some((d) => d.id === h.selectedDealId) ? h.selectedDealId : '')
    if (h.discountType === 'percentage' || h.discountType === 'fixed') setDiscountType(h.discountType)
    setDiscountValue(str(h.discountValue)); setDiscountReason((str(h.discountReason) as DiscountReason) || '')
    if (h.discountValue) setShowDiscountSection(true)
    setLoyaltyRedeem(str(h.loyaltyRedeem)); setBalanceUse(str(h.balanceUse)); setNotes(str(h.notes)); if (h.notes) setShowNotes(true)
    setTipAmount(Number(h.tipAmount) || 0)
    setCartCards(Array.isArray(h.cartCards) ? h.cartCards : [])
    setCartPkgs(Array.isArray(h.cartPkgs) ? h.cartPkgs : [])
    setMembershipRedemptions(obj(h.membershipRedemptions) as Record<string, string>); setPackageRedemptions(obj(h.packageRedemptions) as Record<string, string>)
    setGiftCard(h.giftCard && typeof h.giftCard === 'object' ? h.giftCard : null)
    if (str(h.clientPhone)) void lookupClient(str(h.clientPhone))
    setHeldOpen(false)
    setActiveMainTab('pos')
    toast.success(dropped > 0 ? `Order resumed. ${dropped} item${dropped === 1 ? ' is' : 's are'} no longer on sale and ${dropped === 1 ? 'was' : 'were'} left out.` : `Order resumed: ${c.label || c.client_name || 'held order'}`)
    void loadHeld()
  }
  async function discardHeld(c: HeldCart) {
    if (!(await askConfirm({ title: 'Discard this held order?', body: `“${c.label || c.client_name || 'Order'}” will be removed. This can’t be undone.`, confirmLabel: 'Discard', danger: true }))) return
    setHeldBusy(c.id)
    const { error } = await createClient().rpc('discard_held_cart', { p_id: c.id })
    setHeldBusy(null)
    if (error) toast.error(error.message); else toast.success('Held order discarded')
    void loadHeld()
  }

  // a payment method's name as the salon set it; 'split' = paid with more than one method
  function methodName(v: string | null | undefined) {
    if (!v) return '—'
    if (v === 'split') return 'Split payment'
    if (v === 'gift_card') return 'Gift card'
    return paymentMethodConfig.find((pm) => pm.value === v)?.label ?? methodWords(v).replace(/^./, (c) => c.toUpperCase())
  }

  function clearOrder() {
    setClientPhone('')
    setClientName('')
    setClientEmail('')
    setKnownEmail(null)
    setEmailClash(null)
    setWalletBalance(null)
    setStaffId('')
    if (branches.length !== 1) setBranchId('')
    setServiceQuantities({})
    setPosAnswers({})
    setBookedLines({})
    setProductQuantities({})
    setSelectedDealId('')
    setDiscountType('percentage')
    setDiscountValue('')
    setDiscountReason('')
    setLoyaltyRedeem('')
    setBalanceUse('')
    setNotes('')
    setClientProfile(null)
    setActiveMemberships([])
    setActivePackages([])
    setMembershipRedemptions({})
    setPackageRedemptions({})
    setShowNotes(false)
    setTipAmount(0)
    setGiftCard(null)
    setCartCards([])
    setCartPkgs([])
    setShowDiscountSection(false)
  }

  // Derived service IDs list (flat, with duplicates for quantity)
  const selectedServiceIds = useMemo(
    () => [
      ...((deals.find(d => d.id === selectedDealId)?.deal_services ?? []).map(ds => ds.services?.id).filter(Boolean) as string[]),
      ...Object.entries(serviceQuantities).flatMap(([id, qty]) => Array(qty).fill(id) as string[]),
    ],
    [serviceQuantities, deals, selectedDealId]
  )

  // Unique services in cart
  const selectedServices = useMemo(
    () => services.filter(s => !!serviceQuantities[s.id]),
    [services, serviceQuantities]
  )

  const selectedDeal = useMemo(
    () => deals.find(d => d.id === selectedDealId) ?? null,
    [deals, selectedDealId]
  )

  const dealServiceIds = useMemo(
    () => selectedDeal?.deal_services?.map(ds => ds.services?.id).filter(Boolean) as string[] ?? [],
    [selectedDeal]
  )

  // every service line in serviceQuantities is charged (deal components are listed with the deal)
  const additionalServices = selectedServices

  // price of one of this service: as booked, else level price for the chosen stylist + options
  const unitFor = useCallback((svc: ServiceItem) => {
    const booked = bookedLines[svc.id]
    if (booked && !posAnswers[svc.id]) return booked.price
    return linePrice(pricing, svc, staffId || null, posAnswers[svc.id])
  }, [bookedLines, posAnswers, pricing, staffId])

  const serviceSubtotal = useMemo(() => {
    const extras = selectedServices.reduce((s, svc) => {
      const qty = serviceQuantities[svc.id] ?? 1
      const isRedeemed = !!membershipRedemptions[svc.id] || !!packageRedemptions[svc.id]
      return s + unitFor(svc) * (isRedeemed ? Math.max(qty - 1, 0) : qty)   // a redemption covers one; more of the same are paid
    }, 0)
    return Math.round(((selectedDeal ? Number(selectedDeal.price) : 0) + extras) * 100) / 100
  }, [selectedDeal, selectedServices, membershipRedemptions, packageRedemptions, serviceQuantities, unitFor])

  // Products show the stock at the location being sold from
  const products = useMemo(() => {
    if (!prodLevels || !branchId) return rawProducts.map((p) => asSold(p, Number(p.quantity)))
    return rawProducts.map((p) => asSold(p, prodLevels.filter((l) => l.item_id === p.id && l.branch_id === branchId).reduce((t, l) => t + l.quantity, 0)))
  }, [rawProducts, prodLevels, branchId])
  const selectedProducts = useMemo(() => products.filter(p => (productQuantities[p.id] ?? 0) > 0), [products, productQuantities])
  const productSubtotal = useMemo(
    () => Math.round(selectedProducts.reduce((t, p) => t + Number(p.selling_price) * (productQuantities[p.id] ?? 0), 0) * 100) / 100,
    [selectedProducts, productQuantities],
  )
  const subtotal = serviceSubtotal + productSubtotal

  // Active members get their plan's discount on paid services automatically
  const memberPerk = useMemo(() => {
    let best: { pct: number; name: string } | null = null
    for (const m of activeMemberships) {
      const plan = m.membership_plans as { name?: string; discount_percentage?: number | null } | undefined
      const pct = Number(plan?.discount_percentage ?? 0)
      if (pct > 0 && (!best || pct > best.pct)) best = { pct, name: plan?.name ?? 'Membership' }
    }
    return best
  }, [activeMemberships])
  const memberDiscountAmount = memberPerk ? Math.round(serviceSubtotal * memberPerk.pct) / 100 : 0

  const discountAmount = useMemo(() => {
    const base = Math.max(subtotal - memberDiscountAmount, 0)
    const val = parseFloat(discountValue) || 0
    const manual = discountType === 'percentage' ? Math.min((base * val) / 100, base) : Math.min(val, base)
    return Math.round((manual + memberDiscountAmount) * 100) / 100
  }, [subtotal, discountType, discountValue, memberDiscountAmount])

  // Manual discount checks: never more than the bill, and within this user's limit
  const discountError = useMemo(() => {
    const val = parseFloat(discountValue) || 0
    if (val <= 0) return ''
    const base = Math.max(subtotal - memberDiscountAmount, 0)
    if (discountType === 'percentage' && val > 100) return 'A discount can’t be more than 100%'
    if (discountType === 'fixed' && val > base) return `A discount can’t be more than the bill (${formatCurrency(base, currency)})`
    const pct = discountType === 'percentage' ? val : subtotal > 0 ? (val * 100) / subtotal : 0
    if (discountLimit != null && pct > discountLimit + 0.005) return `You can give up to ${discountLimit}% off. Ask a manager or the owner for more.`
    return ''
  }, [discountValue, discountType, subtotal, memberDiscountAmount, discountLimit, currency])

  const loyaltyRedeemAmount = useMemo(() => {
    if (!loyaltyEnabled || !clientProfile) return 0
    const redeem = parseFloat(loyaltyRedeem) || 0
    return Math.min(redeem, clientProfile.loyalty_balance, subtotal - discountAmount)
  }, [loyaltyEnabled, clientProfile, loyaltyRedeem, subtotal, discountAmount])

  const totalBeforeBalance = Math.max(subtotal - discountAmount - loyaltyRedeemAmount, 0)

  const balanceUseAmount = useMemo(() => {
    const bm = activeMemberships.find(m => (m.membership_plans as { type?: string } | undefined)?.type === 'balance_based')
    if (!bm || !balanceUse) return 0
    const requested = parseFloat(balanceUse) || 0
    return Math.min(requested, bm.balance, totalBeforeBalance)
  }, [activeMemberships, balanceUse, totalBeforeBalance])

  const preTaxTotal = Math.max(totalBeforeBalance - balanceUseAmount, 0)
  // Tax is worked out at checkout so the amount collected, the stored sale and the receipt all match:
  // added on top, or found inside the price when the salon's prices already include it.
  // A gift card that was taxed when it was SOLD pays for services tax-free (that part was already taxed).
  // With tax-inclusive prices the bill doesn't change; the database leaves that share out of the tax reports.
  const paysTaxFree = (c: { taxedAtSale?: boolean; taxIncluded?: boolean } | null) => !!c?.taxedAtSale && !c.taxIncluded && !taxIncl
  const giftPreTax = giftCard && paysTaxFree(giftCard) ? Math.min(giftCard.amount, preTaxTotal) : 0
  // services and products are taxed at their own rates (Settings → Tax)
  const taxInput = { services: serviceSubtotal, products: productSubtotal, memberDiscount: memberDiscountAmount, rates: taxRates, inclusive: taxIncl }
  const lessBeforeTax = Math.max(discountAmount - memberDiscountAmount, 0) + loyaltyRedeemAmount + balanceUseAmount
  const taxSplit = splitTax({ ...taxInput, otherDeductions: lessBeforeTax + giftPreTax })
  const taxAmount = taxSplit.tax
  const total = Math.round((preTaxTotal + (taxIncl ? 0 : taxAmount)) * 100) / 100
  // the most a gift card can pay: the bill (not the tip, not new gift cards); before tax if the card was taxed at sale
  const giftCoverable = (c: { taxedAtSale?: boolean; taxIncluded?: boolean } | null) => taxIncl || paysTaxFree(c) ? Math.round(preTaxTotal * 100) / 100
    : Math.round((preTaxTotal + splitTax({ ...taxInput, otherDeductions: lessBeforeTax }).tax) * 100) / 100
  const giftPart = giftCard ? Math.min(giftCard.amount, giftCoverable(giftCard)) : 0
  // gift cards bought now are paid on top of the bill and are not sales
  const cardsValue = Math.round(cartCards.reduce((t, c) => t + c.amount, 0) * 100) / 100
  const cardsTax = Math.round(cartCards.reduce((t, c) => t + c.tax, 0) * 100) / 100
  const pkgsValue = Math.round(cartPkgs.reduce((t, c) => t + c.price, 0) * 100) / 100
  const pkgsTax = Math.round(cartPkgs.reduce((t, c) => t + c.tax, 0) * 100) / 100
  const fullDue = Math.round((total - giftPart + tipAmount + cardsValue + pkgsValue + (taxIncl ? 0 : cardsTax + pkgsTax)) * 100) / 100
  const saleItemCount = Object.keys(serviceQuantities).length + Object.keys(productQuantities).length + (selectedDealId ? 1 : 0)
  // what the client already paid online for this booking; the database checks it again
  const prepaidPart = saleItemCount > 0 && linkedAppointmentId ? Math.round(Math.max(0, Math.min(prepaidLeft, total - giftPart + tipAmount)) * 100) / 100 : 0
  const amountDue = Math.round((fullDue - prepaidPart) * 100) / 100

  const loyaltyEarned = useMemo(() => {
    if (!loyaltyEnabled) return 0
    return Math.round((preTaxTotal * loyaltyEarnPct) / 100)
  }, [loyaltyEnabled, preTaxTotal, loyaltyEarnPct])

  const orderItemCount = saleItemCount + cartCards.length + cartPkgs.length

  // Category chips: only categories that have services; 'Other' for services without one
  const catChips = useMemo(() => {
    const used = new Set(services.map(s => s.category_id ?? '__none'))
    const chips = serviceCats.filter(c => used.has(c.id)).map(c => ({ id: c.id, name: c.name, n: services.filter(s => s.category_id === c.id).length }))
    const known = new Set(serviceCats.map(c => c.id))
    const other = services.filter(s => !s.category_id || !known.has(s.category_id)).length
    if (chips.length && other) chips.push({ id: '__none', name: 'Other', n: other })
    return chips
  }, [services, serviceCats])

  const filteredServices = useMemo(() => {
    const q = searchQuery.toLowerCase()
    const known = new Set(serviceCats.map(c => c.id))
    // a search looks through every category
    const inCat = (s: ServiceItem) => !serviceCat || activeTab !== 'services' || q ? true
      : serviceCat === '__none' ? !s.category_id || !known.has(s.category_id) : s.category_id === serviceCat
    return services.filter(s => s.name.toLowerCase().includes(q) && inCat(s))
  }, [services, searchQuery, serviceCat, serviceCats, activeTab])

  const filteredDeals = useMemo(() => {
    const q = searchQuery.toLowerCase()
    return deals.filter(d => d.name.toLowerCase().includes(q))
  }, [deals, searchQuery])

  const filteredProducts = useMemo(() => {
    const q = searchQuery.toLowerCase()
    return products.filter(p => p.name.toLowerCase().includes(q))
  }, [products, searchQuery])

  async function handleComplete(method: PaymentMethod | 'split' | 'wallet', split?: { lines: PaymentLine[]; tendered: number | null; keepChange?: boolean }) {
    const hasSale = saleItemCount > 0
    if (!hasSale && cartCards.length === 0 && cartPkgs.length === 0) {
      toast.error('Please select at least one service, product, package or gift card')
      return
    }
    if (cartPkgs.length > 0 && !clientPhone.trim()) {
      toast.error('Add the client’s phone number — the package or membership is started for them')
      return
    }
    if (hasSale && discountError) {
      toast.error(discountError)
      setShowDiscountSection(true)
      return
    }
    if (hasSale && !staffId) {
      toast.error('Please select a staff member')
      return
    }
    if (hasSale && branches.length > 1 && !branchId) {
      toast.error('Please select a branch before completing the order')
      return
    }
    if (askEmail && clientEmail.trim() && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(clientEmail.trim())) {
      toast.error('That email address doesn’t look right')
      return
    }
    if (askEmail && emailMode === 'required' && !clientEmail.trim()) {
      toast.error('Add the client’s email — your salon asks for it (Settings → Features)')
      return
    }
    setSubmitting(true)
    const supabase = createClient()

    // Build the whole order; the database saves it in one go (or not at all)
    const dealIds = new Set(dealServiceIds)
    const dealLeft: Record<string, number> = {}
    dealServiceIds.forEach((id) => { dealLeft[id] = (dealLeft[id] ?? 0) + 1 })
    const redeemLeft = new Set(Object.keys({ ...membershipRedemptions, ...packageRedemptions }))
    const serviceLines = selectedServiceIds.map((sid) => {
      // deal components and membership/package redemptions keep their existing pricing (a redemption covers one of a service)
      if (dealIds.has(sid) && dealLeft[sid] > 0) { dealLeft[sid]--; return { service_id: sid, price: null, options: null } }
      if (redeemLeft.has(sid)) { redeemLeft.delete(sid); return { service_id: sid, price: null, options: null } }
      const svc = services.find((x) => x.id === sid)
      const q = quoteOptions(questionsFor(pricing, sid), posAnswers[sid])
      return { service_id: sid, price: svc ? unitFor(svc) : null, options: q.summary.length ? q.summary : null }
    })
    const balanceMembership = activeMemberships.find((m) => (m.membership_plans as { type?: string } | undefined)?.type === 'balance_based')
    const payload: SalePayload = {
      client_name: clientName.trim() || null,
      client_phone: clientPhone.trim() || null,
      client_email: askEmail && clientEmail.trim() ? clientEmail.trim() : null,
      staff_id: staffId || null,
      branch_id: branchId || null,
      appointment_id: hasSale ? linkedAppointmentId || null : null,
      deal_id: hasSale ? selectedDealId || null : null,
      notes: notes.trim() || null,
      subtotal, service_total: serviceSubtotal, product_total: productSubtotal,
      discount_type: discountValue ? discountType : null,
      discount_value: parseFloat(discountValue) || 0,
      discount_amount: discountAmount,
      discount_reason: discountReason || (memberDiscountAmount > 0 ? 'membership' : null),
      loyalty_redeemed: loyaltyEnabled && clientPhone.trim() ? loyaltyRedeemAmount : 0,
      loyalty_earned: loyaltyEnabled && clientPhone.trim() ? loyaltyEarned : 0,
      tax_amount: hasSale ? taxAmount : 0,
      tax_split: hasSale ? { service_tax: taxSplit.serviceTax, product_tax: taxSplit.productTax, service_rate: taxRates.service, product_rate: taxRates.product, inclusive: taxIncl } : null,
      tax_inclusive: taxIncl,
      total: hasSale ? total : 0,
      tip_amount: hasSale ? tipAmount : 0,
      services: hasSale ? serviceLines : [],
      products: hasSale ? selectedProducts.map((p) => ({ item_id: p.id, name: p.name, quantity: productQuantities[p.id], unit_price: Number(p.selling_price) })) : [],
      membership_redemptions: Object.entries(membershipRedemptions).map(([service_id, membership_id]) => {
        const svc = services.find((x) => x.id === service_id)
        return { membership_id, service_id, amount: Number(svc?.price ?? 0), service_name: svc?.name ?? 'Service' }
      }),
      package_redemptions: Object.entries(packageRedemptions).map(([service_id, client_package_id]) => ({ client_package_id, service_id })),
      balance_use: balanceUseAmount > 0 && balanceMembership ? { membership_id: balanceMembership.id, amount: balanceUseAmount } : null,
      gift_card: hasSale && giftCard && giftPart > 0 ? { code: giftCard.code, amount: giftPart } : null,
      new_packages: cartPkgs.map((c) => ({ kind: c.kind, id: c.id, price: c.price, tax: c.tax })),
      new_cards: cartCards.map((c) => ({ amount: c.amount, tax: c.tax, code: c.code, buyer_name: c.buyerName, buyer_phone: c.buyerPhone, recipient_name: c.recipientName, expires: c.expires })),
      // fully paid by gift card: no money payment
      payments: [
        ...(prepaidPart > 0 ? [{ method: PREPAID_METHOD, amount: prepaidPart }] : []),
        ...(method === 'gift_card' || (prepaidPart > 0 && amountDue <= 0) ? [] : split ? split.lines : [{ method, amount: amountDue }]),
      ],
      tendered: split?.tendered ?? null,
      change_to_wallet: !!split?.keepChange,
    }

    let result: SaleResult
    try {
      result = await completeSale(supabase, ownerId, payload)
    } catch (e) {
      const msg = (e as Error).message
      toast.error(msg)
      if (/gift card/i.test(msg)) setGiftCard(null)
      if (/shift/i.test(msg)) void loadShift()
      setSubmitting(false)
      return
    }

    const svcNames = [
      ...(selectedDeal ? [selectedDeal.name + ' (Deal)'] : []),
      ...additionalServices.map(s => (serviceQuantities[s.id] ?? 1) > 1 ? `${s.name} ×${serviceQuantities[s.id]}` : s.name),
      ...selectedProducts.map(p => (productQuantities[p.id] ?? 1) > 1 ? `${p.name} ×${productQuantities[p.id]}` : p.name),
    ]
    if (hasSale && selectedProducts.length) {
      setRawProducts(prev => prev.map(p => productQuantities[p.id] ? { ...p, quantity: Math.max(0, Number(p.quantity) - productQuantities[p.id]) } : p))
      setProdLevels(prev => prev && prev.map(l => l.branch_id === branchId && productQuantities[l.item_id] ? { ...l, quantity: Math.max(0, l.quantity - productQuantities[l.item_id]) } : l))
    }
    if (hasSale && linkedAppointmentId) setLinkedAppointmentId('')
    if (hasSale && result.walk_in_id) setSaleDone(true)

    setReceipt({
      walkInId: result.walk_in_id, transactionId: result.transaction_id, invoiceNo: result.invoice_no, createdAt: result.created_at,
      clientName: result.client_name ?? payload.client_name, clientPhone: result.client_phone ?? payload.client_phone,
      staffName: hasSale ? staffList.find((x) => x.id === staffId)?.name ?? null : null, items: hasSale ? svcNames : [],
      subtotal: hasSale ? subtotal : 0, discount: hasSale ? discountAmount : 0, loyalty: hasSale ? loyaltyRedeemAmount : 0,
      taxPct: taxPercentage, tax: hasSale ? taxAmount : 0, total: hasSale ? total : 0,
      serviceTax: hasSale ? taxSplit.serviceTax : 0, productTax: hasSale ? taxSplit.productTax : 0, rates: taxRates, taxInclusive: taxIncl, taxLabelText,
      giftUsed: hasSale ? giftPart : 0, giftCode: hasSale ? giftCard?.code ?? null : null, tip: hasSale ? tipAmount : 0,
      cards: taxIncl ? result.cards.map((c) => ({ ...c, tax: 0 })) : result.cards, method: result.payment_method,
    })
    // review request waits until the receipt is closed (and only if the salon uses it)
    if (hasSale && staffId && reviewPrompt && result.walk_in_id) {
      pendingFeedback.current = { id: result.walk_in_id, staff_id: staffId, client_name: result.client_name ?? payload.client_name ?? payload.client_phone } as unknown as WalkIn
    }
    setShowOrderSheet(false)
    setSplitOpen(false)
    clearOrder()
    if (split?.tendered != null && result.change > 0) toast.info(`Give ${formatCurrency(result.change, currency)} change`, { duration: 10000 })
    if (Number(result.change_to_wallet) > 0) toast.info(`${formatCurrency(Number(result.change_to_wallet), currency)} change added to the client’s wallet`, { duration: 10000 })
    const soldPkgs = result.packages?.length ?? 0
    toast.success(hasSale || soldPkgs ? `Payment complete${result.invoice_no ? ` · ${formatInvoiceNo(result.invoice_no)}` : ''}${soldPkgs ? ` — ${soldPkgs === 1 ? 'package started' : `${soldPkgs} packages started`} for the client` : ''}` : (result.cards.length === 1 ? 'Gift card sold' : `${result.cards.length} gift cards sold`))

    // Refresh orders list
    await fetchOrdersForDate(ordersDate)

    setSubmitting(false)
  }

  // embedded (Queue): after the sale, once the receipt and any invoice or review window are closed, go back
  useEffect(() => {
    if (embedded && saleDone && !receipt && !feedbackWalkIn && !invoiceData && !pendingFeedback.current) { setSaleDone(false); onDone?.() }
  }, [embedded, saleDone, receipt, feedbackWalkIn, invoiceData, onDone])

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <BrandLoader />
      </div>
    )
  }

  if (noAccess) {
    return <div className="p-8 text-center text-sm text-gray-500">You don’t have access to checkout. Ask the salon owner to turn on Checkout for you.</div>
  }

  // tax lines: above the total when added to it, below when it's already inside the prices
  const taxRows = (['service', 'product'] as const).map((k) => {
    const amount = k === 'service' ? taxSplit.serviceTax : taxSplit.productTax
    return amount > 0 ? (
      <div key={k} className="flex justify-between text-sm text-gray-500">
        <span>{taxLabel(k, taxRates[k], { name: taxLabelText, inclusive: taxIncl })}</span>
        <span>{formatCurrency(amount, currency)}</span>
      </div>
    ) : null
  })
  const extraTaxLabel = taxIncl ? `Includes ${taxName(taxLabelText) ?? 'tax'}` : taxName(taxLabelText) ?? 'Tax'

  // ──────────────── Order Panel Content ────────────────
  // Rendered by calling it (not as <OrderPanel />): a component declared inside the page would be
  // a new component on every render, remounting the panel and dropping focus from its inputs after each keystroke.
  const renderOrderPanel = ({ compact = false }: { compact?: boolean } = {}) => (
    <div className={cn('flex flex-col h-full', compact ? '' : '')}>
      {/* Order items */}
      <div className="flex-1 overflow-y-auto px-4 py-3 space-y-2 min-h-0">
        {orderItemCount === 0 ? (
          <div className="flex flex-col items-center justify-center h-full py-12 text-center">
            <ShoppingCart className="w-10 h-10 text-gray-200 mb-3" />
            <p className="text-sm text-gray-400">No items yet</p>
            <p className="text-xs text-gray-300 mt-1">Tap a service or deal to add</p>
          </div>
        ) : (
          <>
            {selectedDeal && (
              <div className="flex items-center justify-between p-3 rounded-xl bg-primary/5 border border-primary/20">
                <div className="flex items-center gap-2 min-w-0">
                  <Package className="w-4 h-4 text-primary flex-shrink-0" />
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-gray-900 truncate">{selectedDeal.name}</p>
                    <p className="text-xs text-gray-500 truncate">
                      Includes {selectedDeal.deal_services.map(ds => ds.services?.name).filter(Boolean).join(', ') || 'services'}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2 flex-shrink-0">
                  <span className="text-sm font-bold text-primary">{formatCurrency(Number(selectedDeal.price), currency)}</span>
                  <button onClick={() => selectDeal(selectedDeal.id)} className="text-gray-400 hover:text-red-500 p-0.5">
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}
            {selectedServices.map(svc => {
              const qty = serviceQuantities[svc.id] ?? 1
              const coveringMembership = activeMemberships.find(m =>
                (m.membership_plans as { type?: string } | undefined)?.type === 'service_based' &&
                Number(m.services_remaining[svc.id] ?? 0) > 0
              )
              const coveringPkg = activePackages.find(p => Number(p.services_remaining[svc.id] ?? 0) > 0)
              const redeemedByMembership = membershipRedemptions[svc.id]
              const redeemedByPkg = packageRedemptions[svc.id]
              const isRedeemed = !!redeemedByMembership || !!redeemedByPkg
              const unit = unitFor(svc)
              const lineTotal = unit * qty
              const qs = questionsFor(pricing, svc.id)
              return (
                <div key={svc.id} className="p-3 rounded-xl bg-gray-50 border border-gray-100 space-y-1.5">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2 min-w-0">
                      <Zap className="w-4 h-4 text-primary flex-shrink-0" />
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-gray-900 truncate">{svc.name}</p>
                        <p className="text-xs text-gray-400">{svc.duration} min</p>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 flex-shrink-0">
                      {isRedeemed ? (
                        <span className="text-xs text-gray-400 line-through">{formatCurrency(lineTotal, currency)}</span>
                      ) : (
                        <span className="text-sm font-bold text-primary">{formatCurrency(lineTotal, currency)}</span>
                      )}
                      <button onClick={() => removeServiceCompletely(svc.id)} className="text-gray-400 hover:text-red-500 p-0.5" aria-label={`Remove ${svc.name}`}>
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                  {/* Quantity controls */}
                  <div className="flex items-center gap-2">
                    <button type="button" onClick={() => removeService(svc.id)} aria-label={`Fewer ${svc.name}`}
                      className="w-6 h-6 rounded-full border border-gray-200 bg-white flex items-center justify-center hover:bg-red-50 hover:border-red-300 transition-colors">
                      <Minus className="w-3 h-3 text-gray-500" />
                    </button>
                    <span className="text-sm font-bold text-gray-800 min-w-[20px] text-center">{qty}</span>
                    <button type="button" onClick={() => addService(svc.id)} aria-label={`More ${svc.name}`}
                      className="w-6 h-6 rounded-full border border-gray-200 bg-white flex items-center justify-center hover:bg-primary/10 hover:border-primary/40 transition-colors">
                      <Plus className="w-3 h-3 text-gray-500" />
                    </button>
                    <span className="text-xs text-gray-400 ml-1">× {formatCurrency(unit, currency)} each</span>
                  </div>
                  {bookedLines[svc.id] && !posAnswers[svc.id] && (bookedLines[svc.id].options || bookedLines[svc.id].price !== Number(svc.price)) && (
                    <p className="text-[11px] text-gray-500">As booked{bookedLines[svc.id].options ? `: ${bookedLines[svc.id].options}` : ''}</p>
                  )}
                  {qs.length > 0 && (
                    <div className="space-y-1.5 pt-0.5">
                      {qs.map((q) => {
                        const picked = posAnswers[svc.id]?.[q.id] ?? []
                        return (
                          <div key={q.id}>
                            <p className="text-[11px] font-medium text-gray-600">{q.label}{q.required && picked.length === 0 && <span className="text-amber-600"> · not answered</span>}</p>
                            <div className="flex flex-wrap gap-1 mt-0.5">
                              {q.choices.map((c) => {
                                const sel = picked.includes(c.id)
                                const extra = choiceExtra(c, (n) => formatCurrency(n, currency))
                                return (
                                  <button key={c.id} type="button"
                                    onClick={() => setPosAnswers((a) => {
                                      const cur = a[svc.id]?.[q.id] ?? []
                                      const nextIds = q.kind === 'single' ? (cur[0] === c.id ? [] : [c.id]) : cur.includes(c.id) ? cur.filter((x) => x !== c.id) : [...cur, c.id]
                                      return { ...a, [svc.id]: { ...(a[svc.id] ?? {}), [q.id]: nextIds } }
                                    })}
                                    className={cn('text-[11px] px-2 py-0.5 rounded-full border transition-colors',
                                      sel ? 'bg-primary text-white border-primary' : 'bg-white text-gray-700 border-gray-200 hover:border-primary/40')}>
                                    {c.label}{extra && <span className={sel ? 'text-white/80' : 'text-gray-400'}> {extra}</span>}
                                  </button>
                                )
                              })}
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  )}
                  {(coveringMembership || coveringPkg) && (
                    <div className="flex gap-1 flex-wrap">
                      {coveringMembership && (
                        <button
                          type="button"
                          onClick={() => toggleMembershipRedemption(svc.id, coveringMembership.id)}
                          className={cn(
                            'flex items-center gap-1 text-[10px] px-2 py-0.5 rounded-full border font-medium transition-colors',
                            redeemedByMembership
                              ? 'bg-amber-500 text-white border-amber-500'
                              : 'bg-amber-50 text-amber-700 border-amber-300 hover:bg-amber-100'
                          )}
                        >
                          <Crown className="w-2.5 h-2.5" />
                          {redeemedByMembership ? 'Membership Applied' : 'Apply Membership'}
                        </button>
                      )}
                      {coveringPkg && (
                        <button
                          type="button"
                          onClick={() => togglePackageRedemption(svc.id, coveringPkg.id)}
                          className={cn(
                            'flex items-center gap-1 text-[10px] px-2 py-0.5 rounded-full border font-medium transition-colors',
                            redeemedByPkg
                              ? 'bg-blue-500 text-white border-blue-500'
                              : 'bg-blue-50 text-blue-700 border-blue-300 hover:bg-blue-100'
                          )}
                        >
                          <Package className="w-2.5 h-2.5" />
                          {redeemedByPkg ? 'Package Redeemed' : 'Redeem Package'}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )
            })}
            {selectedProducts.map(p => {
              const qty = productQuantities[p.id] ?? 0
              return (
                <div key={p.id} className="p-3 rounded-xl bg-[#f2f9fb] border border-[#d4ecef] space-y-1.5 dark:bg-white/5 dark:border-white/10">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2 min-w-0">
                      <ShoppingBag className="w-4 h-4 text-[#2f7672] flex-shrink-0" />
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-gray-900 truncate">{p.name}</p>
                        <p className="text-xs text-gray-400">Product · {Number(p.quantity) - qty} left after this</p>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 flex-shrink-0">
                      <span className="text-sm font-bold text-primary">{formatCurrency(Number(p.selling_price) * qty, currency)}</span>
                      <button onClick={() => removeProduct(p.id, true)} className="text-gray-400 hover:text-red-500 p-0.5" aria-label={`Remove ${p.name}`}><X className="w-3.5 h-3.5" /></button>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button type="button" onClick={() => removeProduct(p.id)} aria-label={`Fewer ${p.name}`}
                      className="w-6 h-6 rounded-full border border-gray-200 bg-white flex items-center justify-center hover:bg-red-50 hover:border-red-300 transition-colors"><Minus className="w-3 h-3 text-gray-500" /></button>
                    <span className="text-sm font-bold text-gray-800 min-w-[20px] text-center">{qty}</span>
                    <button type="button" onClick={() => addProduct(p)} aria-label={`More ${p.name}`}
                      className="w-6 h-6 rounded-full border border-gray-200 bg-white flex items-center justify-center hover:bg-primary/10 hover:border-primary/40 transition-colors"><Plus className="w-3 h-3 text-gray-500" /></button>
                    <span className="text-xs text-gray-400 ml-1">× {formatCurrency(Number(p.selling_price), currency)} each</span>
                  </div>
                </div>
              )
            })}
            {cartPkgs.map((c) => (
              <div key={c.key} className="flex items-center justify-between p-3 rounded-xl bg-primary/5 border border-primary/20">
                <div className="flex items-center gap-2 min-w-0">
                  <Package className="w-4 h-4 text-primary flex-shrink-0" />
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-gray-900 truncate">{c.kind === 'membership' ? 'Membership' : 'Package'}: {c.name}</p>
                    <p className="text-xs text-gray-500 truncate">{c.detail}{c.tax > 0 ? ` · + ${formatCurrency(c.tax, currency)} tax` : ''}</p>
                  </div>
                </div>
                <div className="flex items-center gap-2 flex-shrink-0">
                  <span className="text-sm font-bold text-primary">{formatCurrency(c.price, currency)}</span>
                  <button type="button" onClick={() => setCartPkgs((prev) => prev.filter((x) => x.key !== c.key))} className="text-gray-400 hover:text-red-500" aria-label={`Remove ${c.name}`}><X className="w-3.5 h-3.5" /></button>
                </div>
              </div>
            ))}
            {cartCards.map((c) => (
              <div key={c.key} className="flex items-center justify-between p-3 rounded-xl bg-emerald-50/60 border border-emerald-200">
                <div className="flex items-center gap-2 min-w-0">
                  <Gift className="w-4 h-4 text-emerald-600 flex-shrink-0" />
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-gray-900 truncate">Gift card{c.code ? ` ${c.code}` : ''}</p>
                    <p className="text-xs text-gray-500 truncate">{c.recipientName ? `For ${c.recipientName} · ` : ''}{c.code ? 'Code chosen' : 'Code created on payment'}{c.tax > 0 ? ` · + ${formatCurrency(c.tax, currency)} tax` : ''}</p>
                  </div>
                </div>
                <div className="flex items-center gap-2 flex-shrink-0">
                  <span className="text-sm font-bold text-emerald-700">{formatCurrency(c.amount, currency)}</span>
                  <button type="button" onClick={() => setCartCards((prev) => prev.filter((x) => x.key !== c.key))} className="text-gray-400 hover:text-red-500" aria-label="Remove gift card"><X className="w-3.5 h-3.5" /></button>
                </div>
              </div>
            ))}
          </>
        )}
      </div>

      {/* Summary + checkout section */}
      <div className="border-t border-gray-100 px-4 py-3 space-y-3 flex-shrink-0 overflow-y-auto max-h-[60vh]">
        {saleItemCount > 0 && (<>
        {/* Subtotal row */}
        <div className="flex justify-between text-sm text-gray-600">
          <span>Subtotal</span>
          <span className="font-medium">{formatCurrency(subtotal, currency)}</span>
        </div>

        {memberPerk && memberDiscountAmount > 0 && (
          <div className="flex items-center justify-between rounded-lg bg-[#efe9fb] px-2.5 py-1.5 text-xs font-medium text-[#57409c]">
            <span>{memberPerk.name} · {memberPerk.pct}% member discount</span>
            <span>-{formatCurrency(memberDiscountAmount, currency)}</span>
          </div>
        )}
        {/* Discount section — collapsible (hidden when this role can't give discounts) */}
        {discountLimit !== 0 && <div className="space-y-1">
          <button
            type="button"
            onClick={() => setShowDiscountSection(v => !v)}
            className="flex items-center gap-1.5 text-xs text-gray-500 hover:text-gray-700 transition-colors w-full"
          >
            <Tag className="w-3 h-3" />
            <span>Add Discount</span>
            {discountAmount > 0 && (
              <span className="text-green-600 font-semibold ml-1">
                (-{formatCurrency(discountAmount, currency)})
              </span>
            )}
            {showDiscountSection ? <ChevronUp className="w-3 h-3 ml-auto" /> : <ChevronDown className="w-3 h-3 ml-auto" />}
          </button>
          {showDiscountSection && (
            <div className="space-y-2 pt-1">
              <div className="flex gap-2">
                <select
                  value={discountType}
                  onChange={(e) => setDiscountType(e.target.value as DiscountType)}
                  className="h-9 rounded-lg border border-gray-200 bg-white px-2 text-sm text-gray-700 focus:outline-none focus:ring-1 focus:ring-primary/50 w-28 flex-shrink-0"
                >
                  <option value="percentage">% Off</option>
                  <option value="fixed">Fixed</option>
                </select>
                <Input
                  type="number"
                  min="0"
                  max={discountType === 'percentage' ? 100 : undefined}
                  aria-label={discountType === 'percentage' ? 'Discount percent' : 'Discount amount'}
                  aria-invalid={!!discountError}
                  value={discountValue}
                  onChange={(e) => setDiscountValue(e.target.value)}
                  placeholder={discountType === 'percentage' ? 'Discount %' : `Discount ${currency}`}
                  className="h-9 flex-1"
                />
                {discountValue && (
                  <button onClick={() => { setDiscountValue(''); setDiscountReason('') }} className="text-gray-400 hover:text-gray-600 p-1 flex-shrink-0" aria-label="Remove discount">
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>
              {discountError
                ? <p role="alert" className="text-xs font-medium text-red-600">{discountError}</p>
                : discountLimit != null && <p className="text-xs text-gray-400">You can give up to {discountLimit}% off</p>}
              {discountValue && (
                <Select value={discountReason} onValueChange={(v) => setDiscountReason(v as DiscountReason | '')}>
                  <SelectTrigger className="h-9 text-sm">
                    <SelectValue placeholder="Discount reason" />
                  </SelectTrigger>
                  <SelectContent>
                    {DISCOUNT_REASONS.map(r => <SelectItem key={r.value} value={r.value}>{r.label}</SelectItem>)}
                  </SelectContent>
                </Select>
              )}
              {discountAmount > 0 && (
                <div className="space-y-0.5 text-sm text-green-600">
                  {memberPerk && memberDiscountAmount > 0 && (
                    <div className="flex justify-between"><span>{memberPerk.name} member discount ({memberPerk.pct}%)</span><span>-{formatCurrency(memberDiscountAmount, currency)}</span></div>
                  )}
                  <div className="flex justify-between font-medium"><span>Total discount</span><span>-{formatCurrency(discountAmount, currency)}</span></div>
                </div>
              )}
            </div>
          )}
        </div>}

        {/* Loyalty */}
        {loyaltyEnabled && clientProfile && clientProfile.loyalty_balance > 0 && (
          <div className="rounded-xl bg-purple-50 border border-purple-200 p-3 space-y-2">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5">
                <Star className="w-3.5 h-3.5 text-purple-500" />
                <span className="text-xs font-semibold text-purple-800">Loyalty Points</span>
              </div>
              <span className="text-xs font-bold text-purple-700">Balance: {formatCurrency(clientProfile.loyalty_balance, currency)}</span>
            </div>
            <div className="flex items-center gap-2">
              <Input
                type="number" min="0" max={clientProfile.loyalty_balance}
                value={loyaltyRedeem}
                onChange={(e) => setLoyaltyRedeem(e.target.value)}
                placeholder="Redeem amount"
                className="h-8 flex-1 text-sm"
              />
              <Button
                type="button" size="sm" variant="outline"
                onClick={() => setLoyaltyRedeem(String(Math.min(clientProfile.loyalty_balance, subtotal - discountAmount)))}
                className="h-8 border-purple-300 text-purple-700 hover:bg-purple-100 text-xs px-2"
              >
                Max
              </Button>
            </div>
            {loyaltyRedeemAmount > 0 && (
              <div className="flex justify-between text-xs text-purple-600">
                <span>Points redeemed</span>
                <span>-{formatCurrency(loyaltyRedeemAmount, currency)}</span>
              </div>
            )}
          </div>
        )}

        {/* Balance-based membership payment */}
        {(() => {
          const bm = activeMemberships.find(m => (m.membership_plans as { type?: string } | undefined)?.type === 'balance_based')
          if (!bm || bm.balance <= 0) return null
          const planName = (bm.membership_plans as { name?: string } | undefined)?.name ?? 'Membership'
          return (
            <div className="rounded-xl bg-amber-50 border border-amber-200 p-3 space-y-2">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5">
                  <Crown className="w-3.5 h-3.5 text-amber-500" />
                  <span className="text-xs font-semibold text-amber-800">{planName} Balance</span>
                </div>
                <span className="text-xs font-bold text-amber-700">
                  Available: {formatCurrency(bm.balance, currency)}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <Input
                  type="number" min="0" max={bm.balance}
                  value={balanceUse}
                  onChange={e => setBalanceUse(e.target.value)}
                  placeholder="Use balance amount"
                  className="h-8 flex-1 text-sm"
                />
                <Button
                  type="button" size="sm" variant="outline"
                  onClick={() => setBalanceUse(String(Math.min(bm.balance, totalBeforeBalance)))}
                  className="h-8 border-amber-300 text-amber-700 hover:bg-amber-100 text-xs px-2"
                >
                  Max
                </Button>
              </div>
              {balanceUseAmount > 0 && (
                <div className="flex justify-between text-xs text-amber-600">
                  <span>Balance used</span>
                  <span>-{formatCurrency(balanceUseAmount, currency)}</span>
                </div>
              )}
            </div>
          )
        })()}

        {discountAmount - memberDiscountAmount > 0.004 && !showDiscountSection && (
          <div className="flex justify-between text-sm text-green-600">
            <span>Discount{discountValue && discountType === 'percentage' ? ` (${parseFloat(discountValue)}%)` : ''}</span>
            <span>-{formatCurrency(Math.round((discountAmount - memberDiscountAmount) * 100) / 100, currency)}</span>
          </div>
        )}
        {!taxIncl && taxRows}

        {/* Total */}
        <div className="flex justify-between items-center py-2 border-t border-gray-100">
          <span className="text-base font-bold text-gray-900">{cartCards.length || cartPkgs.length || giftCard || tipAmount > 0 ? 'Bill total' : 'Total'}</span>
          <span className="text-2xl font-black text-primary">{formatCurrency(total, currency)}</span>
        </div>
        {taxIncl && taxRows}
        </>)}

        {/* Tip + gift card */}
        <div className="space-y-2">
          {saleItemCount > 0 && features.tips && (<>
            <div className="flex items-center gap-1.5">
              <span className="text-xs font-medium text-gray-500 w-8">Tip</span>
              {[0, 10, 15, 20].map((pct) => {
                const amt = Math.round(preTaxTotal * pct) / 100
                const on = pct === 0 ? tipAmount === 0 : Math.abs(tipAmount - amt) < 0.005 && tipAmount > 0
                return (
                  <button key={pct} type="button" onClick={() => setTipAmount(amt)}
                    className={cn('flex-1 rounded-lg border py-1.5 text-xs font-medium transition-colors', on ? 'border-primary bg-primary text-white' : 'border-gray-200 bg-white text-gray-700 hover:border-primary/40')}>
                    {pct === 0 ? 'None' : `${pct}%`}
                  </button>
                )
              })}
              <button type="button" onClick={() => { setTipInput(tipAmount ? String(tipAmount) : ''); setTipDialog(true) }}
                className="flex-1 rounded-lg border border-gray-200 bg-white py-1.5 text-xs font-medium text-gray-700 hover:border-primary/40">Other</button>
            </div>
            {tipAmount > 0 && (
              <div className="flex justify-between text-sm text-gray-600"><span>Tip{staffId ? ` for ${staffList.find((x) => x.id === staffId)?.name ?? 'stylist'}` : ''}</span><span>+{formatCurrency(tipAmount, currency)}</span></div>
            )}
          </>)}
            {cardsValue > 0 && (
              <div className="flex justify-between text-sm text-gray-600"><span>Gift card{cartCards.length > 1 ? `s (${cartCards.length})` : ''} bought</span><span>+{formatCurrency(cardsValue, currency)}</span></div>
            )}
            {cardsTax > 0 && (
              <div className="flex justify-between text-sm text-gray-600"><span>{extraTaxLabel} on gift cards</span><span>{taxIncl ? '' : '+'}{formatCurrency(cardsTax, currency)}</span></div>
            )}
            {pkgsValue > 0 && (
              <div className="flex justify-between text-sm text-gray-600"><span>{cartPkgs.length > 1 ? `Packages (${cartPkgs.length})` : cartPkgs[0]?.kind === 'membership' ? 'Membership' : 'Package'} bought</span><span>+{formatCurrency(pkgsValue, currency)}</span></div>
            )}
            {pkgsTax > 0 && (
              <div className="flex justify-between text-sm text-gray-600"><span>{extraTaxLabel} on packages ({taxRates.service}%)</span><span>{taxIncl ? '' : '+'}{formatCurrency(pkgsTax, currency)}</span></div>
            )}
            {saleItemCount > 0 && features.gift_cards && (giftCard ? (
              <div className="flex items-center justify-between rounded-lg bg-emerald-50 px-2.5 py-1.5 text-sm text-emerald-800">
                <span className="flex items-center gap-1.5"><Gift className="w-3.5 h-3.5" /> Paid by gift card {giftCard.code}</span>
                <span className="flex items-center gap-2">−{formatCurrency(giftPart, currency)}
                  <button type="button" onClick={() => setGiftCard(null)} className="text-emerald-700 hover:text-red-600" aria-label="Remove gift card"><X className="w-3.5 h-3.5" /></button></span>
              </div>
            ) : (
              <button type="button" onClick={() => setGiftDialog(true)} className="flex items-center gap-1.5 text-xs font-medium text-primary hover:underline">
                <Gift className="w-3.5 h-3.5" /> Pay with a gift card
              </button>
            ))}
            {features.gift_cards && (
            <button type="button" onClick={() => setSellGiftOpen(true)} className="flex items-center gap-1.5 text-xs font-medium text-emerald-700 hover:underline">
              <Plus className="w-3.5 h-3.5" /> Add a gift card to this order
            </button>
            )}
            <button type="button" onClick={() => setSellPkgOpen(true)} className="flex items-center gap-1.5 text-xs font-medium text-primary hover:underline">
              <Package className="w-3.5 h-3.5" /> Sell a package or membership
            </button>
            {prepaidPart > 0 && (
              <div className="flex items-center justify-between rounded-lg bg-emerald-50 px-2.5 py-1.5 text-sm text-emerald-800">
                <span className="flex items-center gap-1.5"><CreditCard className="w-3.5 h-3.5" /> Already paid online</span><span>−{formatCurrency(prepaidPart, currency)}</span>
              </div>
            )}
            {(tipAmount > 0 || prepaidPart > 0 || giftCard || cartCards.length > 0 || cartPkgs.length > 0) && (
              <div className="flex justify-between items-center border-t border-dashed border-gray-200 pt-2">
                <span className="text-sm font-semibold text-gray-900">To pay now</span>
                <span className="text-lg font-bold text-gray-900">{formatCurrency(amountDue, currency)}</span>
              </div>
            )}
        </div>

        {loyaltyEnabled && loyaltyEarned > 0 && (
          <p className="text-xs text-purple-600 text-right -mt-1">+{formatCurrency(loyaltyEarned, currency)} loyalty earned</p>
        )}

        {features.shifts && branches.length > 1 && !branchId && orderItemCount > 0 && (
          <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-sm text-amber-900">Choose the location: payments go into that location’s cash drawer.</p>
        )}
        {needShift && (
          <div className="flex items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-sm text-amber-900">
            <span>No shift open{branches.length > 1 && branchId ? ` at ${branches.find((b) => b.id === branchId)?.name ?? 'this location'}` : ''}. Open one to take payments.</span>
            <Button size="sm" onClick={() => setOpenShiftDlg(true)}>Open shift</Button>
          </div>
        )}

        {/* Payment buttons */}
        {(giftCard || prepaidPart > 0) && amountDue <= 0 ? (
          <button type="button" disabled={submitting || orderItemCount === 0 || needShift} onClick={() => handleComplete('gift_card' as PaymentMethod)}
            className="flex w-full items-center justify-center gap-2 py-3 px-4 rounded-xl text-white font-semibold text-sm bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 shadow-sm">
            {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : prepaidPart > 0 ? <CreditCard className="w-4 h-4" /> : <Gift className="w-4 h-4" />} Complete — {prepaidPart > 0 && giftPart > 0 ? 'already paid' : prepaidPart > 0 ? 'already paid online' : 'paid by gift card'}
          </button>
        ) : (
        <div className="grid grid-cols-2 gap-2">
          {paymentMethodConfig.filter(pm => pm.enabled).map(pm => {
            const color = PM_COLORS[pm.value] ?? 'bg-gray-600 hover:bg-gray-700'
            const disabled = submitting || orderItemCount === 0 || needShift
            return (
              <button
                key={pm.value}
                type="button"
                disabled={disabled}
                onClick={() => handleComplete(pm.value as PaymentMethod)}
                className={cn(
                  'flex items-center justify-center gap-2 py-3 px-4 rounded-xl text-white font-semibold text-sm transition-all',
                  color, 'disabled:opacity-50 disabled:cursor-not-allowed shadow-sm'
                )}
              >
                {submitting ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : pm.value === 'cash' ? (
                  <Banknote className="w-4 h-4" />
                ) : pm.value === 'card' ? (
                  <CreditCard className="w-4 h-4" />
                ) : null}
                {pm.label}
              </button>
            )
          })}
          {features.wallet && walletBalance != null && walletBalance >= amountDue && amountDue > 0 && (
            <button type="button" disabled={submitting || orderItemCount === 0 || needShift} onClick={() => handleComplete('wallet')}
              className="col-span-2 flex items-center justify-center gap-2 py-3 px-4 rounded-xl text-white font-semibold text-sm bg-amber-600 hover:bg-amber-700 disabled:opacity-50 shadow-sm">
              {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <WalletIcon className="w-4 h-4" />} Pay from wallet
            </button>
          )}
        </div>
        )}

        {!((giftCard || prepaidPart > 0) && amountDue <= 0) && paymentMethodConfig.filter(pm => pm.enabled).length > 0 && (
          <button type="button" disabled={submitting || orderItemCount === 0 || needShift} onClick={() => setSplitOpen(true)}
            className="w-full text-center text-xs font-medium text-primary hover:underline disabled:opacity-50 disabled:no-underline">
            Split payment or work out change
          </button>
        )}

        {/* Notes toggle */}
        <button
          type="button"
          onClick={() => setShowNotes(v => !v)}
          className="flex items-center gap-1.5 text-xs text-gray-400 hover:text-gray-600 transition-colors w-full"
        >
          <MessageSquare className="w-3.5 h-3.5" />
          {showNotes ? 'Hide notes' : 'Add notes'}
          {showNotes ? <ChevronUp className="w-3 h-3 ml-auto" /> : <ChevronDown className="w-3 h-3 ml-auto" />}
        </button>
        {showNotes && (
          <Input
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Any special notes..."
            className="h-9 text-sm"
          />
        )}

        {/* Hold / held orders / clear */}
        <div className="flex items-center justify-center gap-4 py-1">
          {orderItemCount > 0 && (
            <button type="button" onClick={() => setHoldOpen(true)} className="flex items-center gap-1.5 text-xs font-medium text-gray-600 hover:text-gray-900">
              <PauseCircle className="w-3.5 h-3.5" /> Hold
            </button>
          )}
          {heldCarts.length > 0 && (
            <button type="button" onClick={() => { void loadHeld(); setHeldOpen(true) }} className="flex items-center gap-1.5 text-xs font-medium text-primary hover:underline">
              Held orders ({heldCarts.length})
            </button>
          )}
          {orderItemCount > 0 && (
            <button type="button" onClick={clearOrder} className="flex items-center gap-1.5 text-xs text-red-400 hover:text-red-600">
              <Trash2 className="w-3 h-3" /> Clear order
            </button>
          )}
        </div>
      </div>
    </div>
  )

  // ──────────────── Full Page Layout ────────────────
  return (
    <div className={cn('flex flex-col overflow-hidden', embedded ? 'h-full' : 'h-[calc(100dvh-3.5rem)]')}>

      {/* ── Page Header ── */}
      <div className={cn('flex-shrink-0 bg-white border-b border-gray-100 px-4 py-3 flex items-center justify-between gap-2', embedded && 'pr-12')}>
        <div className={cn('flex items-center gap-2 min-w-0', embedded && 'hidden')}>
          <div className="w-8 h-8 bg-primary/10 rounded-lg flex items-center justify-center flex-shrink-0">
            <Zap className="w-4 h-4 text-primary" />
          </div>
          <div className="hidden sm:block min-w-0">
            <h1 className="text-base font-bold text-gray-900">Checkout</h1>
            <p className="text-xs text-gray-400">Walk-ins and appointment check-outs</p>
          </div>
        </div>
        {/* Tab switcher (the Queue's checkout window shows only the sale) */}
        {embedded && <p className="text-sm font-semibold text-gray-900 truncate">Checkout{clientName ? ` · ${clientName}` : ''}</p>}
        <div className={cn('flex items-center gap-1 border border-gray-200 rounded-lg p-0.5 bg-gray-50', embedded && 'hidden')}>
          <button
            onClick={() => setActiveMainTab('pos')}
            className={cn(
              'px-3 py-1.5 rounded-md text-xs font-medium transition-colors flex items-center gap-1',
              activeMainTab === 'pos' ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-500 hover:text-gray-700'
            )}
          >
            <Zap className="w-3 h-3" /> POS
          </button>
          {canOrders && <button
            onClick={() => setActiveMainTab('history')}
            className={cn(
              'px-3 py-1.5 rounded-md text-xs font-medium transition-colors flex items-center gap-1.5',
              activeMainTab === 'history' ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-500 hover:text-gray-700'
            )}
          >
            <History className="w-3 h-3" />
            Orders
            {todayOrders.length > 0 && (
              <span className={cn(
                'text-[10px] rounded-full w-4 h-4 flex items-center justify-center font-bold',
                activeMainTab === 'history' ? 'bg-primary text-white' : 'bg-gray-300 text-gray-600'
              )}>
                {todayOrders.length}
              </span>
            )}
          </button>}
        </div>
        {features.gift_cards && <button type="button" onClick={() => { setActiveMainTab('pos'); setSellGiftOpen(true) }}
          className="hidden sm:flex items-center gap-1.5 rounded-lg border border-gray-200 px-2.5 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50">
          <Gift className="w-3.5 h-3.5" /> Sell gift card
        </button>}
        {/* Mobile: order button in header */}
        {activeMainTab === 'pos' && (
          <button
            className="md:hidden flex items-center gap-2 bg-primary text-white rounded-xl px-3 py-2 text-sm font-semibold flex-shrink-0"
            onClick={() => setShowOrderSheet(true)}
          >
            <ShoppingCart className="w-4 h-4" />
            {orderItemCount > 0 && (
              <span className="bg-white text-primary rounded-full w-5 h-5 flex items-center justify-center text-xs font-bold">
                {orderItemCount}
              </span>
            )}
          </button>
        )}
      </div>

      {/* ── Split Layout (POS mode) ── */}
      {activeMainTab === 'history' ? (
        /* ── Orders History ── */
        <div className="flex-1 overflow-y-auto p-4 space-y-3">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <h2 className="text-sm font-bold text-gray-700 flex items-center gap-1.5">
              <History className="w-4 h-4 text-primary" />
              Orders
              <Link href="/orders" className="ml-2 text-xs font-medium text-primary hover:underline">See all orders</Link>
            </h2>
            <div className="flex items-center gap-1 bg-gray-50 border border-gray-200 rounded-lg px-2 py-1">
              <button
                type="button"
                onClick={() => {
                  setOrdersDate(shiftDate(ordersDate, -1))
                }}
                className="p-0.5 rounded hover:bg-gray-200 transition-colors"
              >
                <ChevronLeft className="w-4 h-4 text-gray-500" />
              </button>
              <span className="text-xs font-medium text-gray-700 min-w-[90px] text-center">
                {ordersDate === format(new Date(), 'yyyy-MM-dd') ? 'Today' : format(localDate(ordersDate), 'MMM d, yyyy')}
              </span>
              <button
                type="button"
                disabled={ordersDate >= format(new Date(), 'yyyy-MM-dd')}
                onClick={() => {
                  const next = shiftDate(ordersDate, 1)
                  if (next <= format(new Date(), 'yyyy-MM-dd')) setOrdersDate(next)
                }}
                className="p-0.5 rounded hover:bg-gray-200 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <ChevronRight className="w-4 h-4 text-gray-500" />
              </button>
            </div>
          </div>
          {todayOrders.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-16 text-center">
              <ShoppingCart className="w-12 h-12 text-gray-200 mb-3" />
              <p className="text-sm text-gray-400">No orders yet today</p>
              <p className="text-xs text-gray-300 mt-1">Completed walk-ins will appear here</p>
            </div>
          ) : (
            <div className="space-y-2">
              {todayOrders.map(order => {
                const services = [
                  ...order.walk_in_services.map(ws => ws.services?.name).filter(Boolean),
                  ...(order.walk_in_products ?? []).map(p => Number(p.quantity) > 1 ? `${p.name} ×${Number(p.quantity)}` : p.name),
                ]
                const refunded = order.payment_status === 'refunded'
                return (
                  <div
                    key={order.id}
                    role="group"
                    aria-label={`Sale for ${order.client_name || 'walk-in client'}`}
                    onClick={() => { if (canOrderDetails) setSelectedOrderDetail(order) }}
                    className="w-full cursor-pointer text-left bg-white border border-gray-100 rounded-xl p-4 hover:border-primary/30 hover:bg-primary/5 transition-all"
                  >
                    <div className="flex items-center justify-between mb-1">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-semibold text-gray-900">{order.client_name || 'Walk-in Client'}</span>
                        {order.invoice_no ? <span className="font-mono text-[11px] text-gray-400">{formatInvoiceNo(order.invoice_no)}</span> : null}
                        <Badge className="bg-green-50 text-green-700 border-green-200 text-xs capitalize">{methodName(order.payment_method)}</Badge>
                        {refunded && <Badge className="bg-red-50 text-red-700 border-red-200 text-xs">Refunded</Badge>}
                      </div>
                      <span className={cn('text-base font-bold', refunded ? 'text-gray-400 line-through' : 'text-primary')}>{formatCurrency(order.total, currency)}</span>
                    </div>
                    {(Number(order.gift_card_amount ?? 0) > 0 || Number(order.tip_amount ?? 0) > 0) && (
                      <p className="mb-1 text-right text-[11px] text-gray-500">
                        {Number(order.gift_card_amount ?? 0) > 0 && <>Gift card {formatCurrency(Number(order.gift_card_amount), currency)} · </>}
                        {Number(order.tip_amount ?? 0) > 0 && <>Tip {formatCurrency(Number(order.tip_amount), currency)} · </>}
                        {order.payment_method === 'gift_card' ? 'Paid in full by gift card' : `Paid by ${methodName(order.payment_method).toLowerCase()} ${formatCurrency(Math.max(0, Number(order.total) - Number(order.gift_card_amount ?? 0) + Number(order.tip_amount ?? 0)), currency)}`}
                      </p>
                    )}
                    <div className="flex items-center gap-3 text-xs text-gray-400">
                      <span>{format(new Date(order.created_at), 'h:mm a')}</span>
                      {order.client_phone && <span>{order.client_phone}</span>}
                      {services.length > 0 && <span className="truncate">{services.join(', ')}</span>}
{canOrderDetails && (
                      <button type="button" aria-label={`Print receipt for ${order.client_name || 'walk-in client'}`} onClick={(e) => { e.stopPropagation(); void openReprint(order.id) }}
                        className="ml-auto inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-primary hover:bg-primary/10">
                        {reprintLoading === order.id ? <Loader2 className="w-3 h-3 animate-spin" /> : <Printer className="w-3 h-3" />} Print receipt
                      </button>
                      )}
                      {canRefund && !refunded && (
                        <button type="button" onClick={(e) => { e.stopPropagation(); void refundOrder(order) }}
                          className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-red-600 hover:bg-red-50">
                          {refunding === order.id ? <Loader2 className="w-3 h-3 animate-spin" /> : <RotateCcw className="w-3 h-3" />} Refund
                        </button>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      ) : (
      <div className="flex-1 flex overflow-hidden">

        {/* ─── LEFT PANEL: Service picker ─── */}
        <div className="flex-1 md:flex-[3] flex flex-col overflow-hidden min-w-0 bg-white border-r border-gray-100">

          {/* Client + Staff row */}
          <div className="flex-shrink-0 px-4 py-3 border-b border-gray-100 space-y-2">
            <div className="grid grid-cols-2 gap-3">
              {/* Phone lookup */}
              <div className="space-y-1">
                <Label className="text-xs text-gray-500 flex items-center gap-1">
                  <Phone className="w-3 h-3" /> Client Phone
                </Label>
                <div className="relative">
                  <Input
                    value={clientPhone}
                    onChange={(e) => {
                      setClientPhone(e.target.value)
                      lookupClient(e.target.value)
                    }}
                    placeholder="Phone number"
                    className="h-9 pr-8 text-sm"
                  />
                  {lookingUp && <Loader2 className="absolute right-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 animate-spin text-gray-400" />}
                </div>
              </div>
              {/* Client name */}
              <div className="space-y-1">
                <Label className="text-xs text-gray-500 flex items-center gap-1">
                  <User className="w-3 h-3" /> Client Name
                </Label>
                <Input
                  value={clientName}
                  onChange={(e) => setClientName(e.target.value)}
                  placeholder="Guest"
                  className="h-9 text-sm"
                />
              </div>
            </div>
            {walletBalance != null && (features.wallet || walletBalance > 0) && (
              <div className="flex items-center justify-between rounded-lg bg-amber-50/70 px-3 py-2 text-sm">
                <span className="text-gray-700">Wallet balance <span className="font-semibold text-gray-900">{formatCurrency(walletBalance, currency)}</span></span>
                {features.wallet && <button type="button" onClick={() => setTopUpOpen(true)} className="text-xs font-medium text-primary hover:underline">Top up</button>}
              </div>
            )}
            {askEmail && (
              <div className="space-y-1">
                <Label htmlFor="walkin-email" className="text-xs text-gray-500 flex items-center gap-1">
                  <Mail className="w-3 h-3" /> Client email {emailMode === 'optional' && <span className="text-gray-400">(optional)</span>}
                </Label>
                <Input id="walkin-email" type="email" value={clientEmail} onChange={(e) => { setClientEmail(e.target.value); setEmailClash(null) }} onBlur={checkEmailClash}
                  placeholder="name@example.com" className="h-9 text-sm" aria-invalid={!!emailClash} />
                {emailClash && <p className="text-xs text-amber-700">Already saved for {emailClash}. You can still use it.</p>}
              </div>
            )}
            {/* Client loyalty banner */}
            {clientProfile && loyaltyEnabled && (
              <div className={cn(
                'flex items-center gap-2 rounded-lg px-2.5 py-1.5',
                loyaltyEnabled ? 'bg-purple-50 border border-purple-200' : 'bg-gray-50 border border-gray-200'
              )}>
                <Star className="w-3.5 h-3.5 text-purple-500 flex-shrink-0" />
                <span className={cn('text-xs font-medium', loyaltyEnabled ? 'text-purple-700' : 'text-gray-700')}>
                  {clientProfile.name} · Loyalty: {formatCurrency(clientProfile.loyalty_balance, currency)}
                </span>
              </div>
            )}
            {/* Active membership banners */}
            {activeMemberships.map(m => {
              const plan = m.membership_plans as { name?: string; type?: string } | undefined
              return (
                <div key={m.id} className="rounded-lg bg-amber-50 border border-amber-200 px-2.5 py-1.5 space-y-0.5">
                  <div className="flex items-center gap-1.5">
                    <Crown className="w-3 h-3 text-amber-600 flex-shrink-0" />
                    <span className="text-xs font-semibold text-amber-800 truncate">
                      Active Membership: {plan?.name ?? 'Membership'}
                    </span>
                  </div>
                  {plan?.type === 'service_based' ? (
                    <p className="text-[10px] text-amber-700 truncate">
                      {Object.entries(m.services_remaining).map(([sid, qty]) => {
                        const svcName = services.find(s => s.id === sid)?.name ?? sid
                        return `${svcName}: ${qty} left`
                      }).join(' · ')}
                    </p>
                  ) : (
                    <p className="text-[10px] text-amber-700">Balance: {formatCurrency(m.balance, currency)}</p>
                  )}
                </div>
              )
            })}
            {/* Active package banners */}
            {activePackages.map(p => {
              const pkg = p.packages as { name?: string } | undefined
              return (
                <div key={p.id} className="rounded-lg bg-blue-50 border border-blue-200 px-2.5 py-1.5 space-y-0.5">
                  <div className="flex items-center gap-1.5">
                    <Package className="w-3 h-3 text-blue-600 flex-shrink-0" />
                    <span className="text-xs font-semibold text-blue-800 truncate">
                      Package: {pkg?.name ?? 'Package'}
                    </span>
                  </div>
                  <p className="text-[10px] text-blue-700 truncate">
                    {Object.entries(p.services_remaining).map(([sid, qty]) => {
                      const svcName = services.find(s => s.id === sid)?.name ?? sid
                      return `${svcName}: ${qty} left`
                    }).join(' · ')}
                  </p>
                </div>
              )
            })}
            {/* Staff + Branch row */}
            <div className="grid grid-cols-2 gap-2">
              <Select value={staffId || ''} onValueChange={(v) => setStaffId(v ?? '')}>
                <SelectTrigger className={cn('h-9 text-sm', !staffId ? 'border-amber-300' : '')}>
                  <SelectValue placeholder="Staff * (required)">
                    {staffId ? (staffList.find(s => s.id === staffId)?.name ?? 'Select staff') : undefined}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {staffList.map((s) => (
                    <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {branches.length > 1 && (
                <Select value={branchId || ''} onValueChange={(v) => setBranchId(v ?? '')}>
                  <SelectTrigger className={cn('h-9 text-sm', !branchId ? 'border-amber-300 text-amber-700' : '')}>
                    <SelectValue placeholder="Branch *">
                      {branchId ? (branches.find(b => b.id === branchId)?.name ?? 'Select branch') : undefined}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {branches.map((b) => (
                      <SelectItem key={b.id} value={b.id}>{b.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </div>
          </div>

          {/* Search + Tab filters */}
          <div className="flex-shrink-0 px-4 py-2 border-b border-gray-100 space-y-2">
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
              <Input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search services, deals or products..."
                className="pl-9 h-9 text-sm"
              />
              {searchQuery && (
                <button onClick={() => setSearchQuery('')} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600">
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
            <div className="flex items-center gap-1">
              {(['all', 'services', 'deals', ...(products.length ? ['products'] as const : [])] as const).map(tab => (
                <button
                  key={tab}
                  onClick={() => setActiveTab(tab)}
                  className={cn(
                    'px-3 py-1.5 rounded-lg text-xs font-medium transition-colors capitalize',
                    activeTab === tab
                      ? 'bg-primary text-white'
                      : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
                  )}
                >
                  {tab === 'all' ? 'All' : tab === 'deals' ? `Deals (${filteredDeals.length})` : tab === 'products' ? `Products (${filteredProducts.length})` : `Services (${filteredServices.length})`}
                </button>
              ))}
              <button
                type="button"
                onClick={() => {
                  const next = serviceViewMode === 'grid' ? 'list' : 'grid'
                  setServiceViewMode(next)
                  localStorage.setItem('walkin_view_mode', next)
                }}
                className="ml-auto h-7 w-7 flex items-center justify-center rounded-lg border border-gray-200 bg-white hover:bg-gray-50 flex-shrink-0"
                title={serviceViewMode === 'grid' ? 'Switch to list view' : 'Switch to grid view'}
              >
                {serviceViewMode === 'grid' ? <List className="w-3.5 h-3.5 text-gray-500" /> : <LayoutGrid className="w-3.5 h-3.5 text-gray-500" />}
              </button>
            </div>
            {activeTab === 'services' && catChips.length > 0 && (
              <div role="group" aria-label="Service categories" className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-0.5 sf-no-scrollbar">
                {[{ id: '', name: 'All services', n: services.length }, ...catChips].map(c => (
                  <button key={c.id || 'all'} type="button" onClick={() => setServiceCat(c.id)} aria-pressed={serviceCat === c.id}
                    className={cn('flex-shrink-0 whitespace-nowrap rounded-full border px-3 py-1 text-xs font-medium transition-colors',
                      serviceCat === c.id ? 'border-primary bg-primary/10 text-primary' : 'border-gray-200 bg-white text-gray-600 hover:border-primary/40')}>
                    {c.name} <span className={serviceCat === c.id ? 'text-primary/70' : 'text-gray-400'}>{c.n}</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Services / Deals grid */}
          <div className="flex-1 overflow-y-auto p-4">
            {/* Deals section */}
            {(activeTab === 'all' || activeTab === 'deals') && filteredDeals.length > 0 && (
              <div className="mb-4">
                {activeTab === 'all' && <p className="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-2">Deals</p>}
                <div className="grid grid-cols-2 lg:grid-cols-3 gap-2">
                  {filteredDeals.map(deal => {
                    const isSelected = selectedDealId === deal.id
                    return (
                      <button
                        key={deal.id}
                        type="button"
                        onClick={() => selectDeal(deal.id)}
                        className={cn(
                          'flex flex-col items-start p-3 rounded-xl text-left transition-all border relative',
                          isSelected
                            ? 'bg-primary text-white border-primary shadow-md'
                            : 'bg-gray-50 border-gray-200 hover:border-primary/40 hover:bg-primary/5'
                        )}
                      >
                        {isSelected && (
                          <div className="absolute top-2 right-2">
                            <CheckCircle2 className="w-4 h-4 text-white" />
                          </div>
                        )}
                        <Package className={cn('w-4 h-4 mb-1', isSelected ? 'text-white/80' : 'text-primary')} />
                        <span className={cn('font-semibold text-sm leading-tight', isSelected ? 'text-white' : 'text-gray-900')}>{deal.name}</span>
                        <span className={cn('text-xs mt-0.5 line-clamp-1', isSelected ? 'text-white/70' : 'text-gray-500')}>
                          {deal.deal_services.map(ds => ds.services?.name).filter(Boolean).join(', ')}
                        </span>
                        <span className={cn('text-sm font-bold mt-2', isSelected ? 'text-white' : 'text-primary')}>
                          {formatCurrency(Number(deal.price), currency)}
                        </span>
                      </button>
                    )
                  })}
                </div>
              </div>
            )}

            {/* Services section */}
            {(activeTab === 'all' || activeTab === 'services') && (
              <div>
                {activeTab === 'all' && filteredDeals.length > 0 && <p className="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-2">Services</p>}
                {filteredServices.length === 0 ? (
                  <div className="text-center py-8 text-gray-400 text-sm">No services found</div>
                ) : serviceViewMode === 'list' ? (
                  <div className="space-y-1">
                    {filteredServices.map(svc => {
                      const qty = serviceQuantities[svc.id] ?? 0
                      const isDealService = dealServiceIds.includes(svc.id)
                      return (
                        <div
                          key={svc.id}
                          className={cn(
                            'flex items-center gap-3 px-3 py-2 rounded-lg border transition-all',
                            qty > 0 ? 'bg-primary/5 border-primary/40' : 'bg-gray-50 border-gray-100 hover:border-primary/20',
                            ''
                          )}
                        >
                          <span className="flex-1 text-sm font-medium text-gray-900 truncate">{svc.name}</span>
                          {qty > 0 && <span className="text-xs font-bold text-primary flex-shrink-0">×{qty}</span>}
                          <span className="text-xs text-gray-400 flex-shrink-0">{svc.duration} min</span>
                          <span className="text-sm font-bold text-primary flex-shrink-0 w-24 text-right">{formatCurrency(linePrice(pricing, svc, staffId || null), currency)}</span>
                          <button
                            type="button"
                            onClick={() => addService(svc.id)}
                            className="w-7 h-7 rounded-lg flex items-center justify-center flex-shrink-0 text-sm font-bold transition-colors bg-primary text-white hover:bg-primary/80"
                          >
                            <Plus className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )
                    })}
                  </div>
                ) : (
                  <div className="grid grid-cols-2 lg:grid-cols-3 gap-2">
                    {filteredServices.map(svc => {
                      const qty = serviceQuantities[svc.id] ?? 0
                      const isDealService = dealServiceIds.includes(svc.id)
                      return (
                        <button
                          key={svc.id}
                          type="button"
                          onClick={() => addService(svc.id)}
                          className={cn(
                            'flex flex-col items-start p-3 rounded-xl text-left transition-all border relative',
                            qty > 0
                              ? 'bg-primary text-white border-primary shadow-md'
                              : 'bg-gray-50 border-gray-200 hover:border-primary/40 hover:bg-primary/5',
                            ''
                          )}
                        >
                          {qty > 0 && (
                            <div className="absolute top-2 right-2 bg-white text-primary rounded-full w-5 h-5 flex items-center justify-center text-xs font-bold shadow-sm">
                              {qty}
                            </div>
                          )}
                          <span className={cn('font-semibold text-sm leading-tight truncate w-full pr-5', qty > 0 ? 'text-white' : 'text-gray-900')}>{svc.name}</span>
                          <div className={cn('flex items-center gap-1 mt-1', qty > 0 ? 'text-white/70' : 'text-gray-400')}>
                            <Clock className="w-3 h-3" />
                            <span className="text-xs">{svc.duration} min</span>
                          </div>
                          <span className={cn('text-sm font-bold mt-2', qty > 0 ? 'text-white' : 'text-primary')}>
                            {formatCurrency(linePrice(pricing, svc, staffId || null), currency)}
                          </span>
                        </button>
                      )
                    })}
                  </div>
                )}
              </div>
            )}

            {(activeTab === 'all' || activeTab === 'products') && filteredProducts.length > 0 && (
              <div className="mt-4">
                {activeTab === 'all' && <p className="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-2">Products</p>}
                <div className="grid grid-cols-2 lg:grid-cols-3 gap-2">
                  {filteredProducts.map(p => {
                    const qty = productQuantities[p.id] ?? 0
                    const out = Number(p.quantity) <= 0
                    return (
                      <button key={p.id} type="button" disabled={out} onClick={() => addProduct(p)}
                        className={cn('flex flex-col items-start p-3 rounded-xl text-left transition-all border relative',
                          qty > 0 ? 'bg-[#0f4f4c] text-white border-[#0f4f4c] shadow-md' : 'bg-[#f2f9fb] border-[#d4ecef] hover:border-[#2f7672]/50',
                          out ? 'opacity-50 cursor-not-allowed' : '')}>
                        {qty > 0 && <div className="absolute top-2 right-2 bg-white text-[#0f4f4c] rounded-full w-5 h-5 flex items-center justify-center text-xs font-bold shadow-sm">{qty}</div>}
                        <span className={cn('font-semibold text-sm leading-tight truncate w-full pr-5', qty > 0 ? 'text-white' : 'text-gray-900')}>{p.name}</span>
                        <span className={cn('flex items-center gap-1 mt-1 text-xs', qty > 0 ? 'text-white/70' : 'text-gray-400')}><ShoppingBag className="w-3 h-3" />{out ? 'Out of stock' : `${Number(p.quantity)} ${p.unit} in stock`}</span>
                        <span className={cn('text-sm font-bold mt-2', qty > 0 ? 'text-white' : 'text-[#0f4f4c]')}>{formatCurrency(Number(p.selling_price), currency)}</span>
                      </button>
                    )
                  })}
                </div>
              </div>
            )}
            {activeTab === 'deals' && filteredDeals.length === 0 && (
              <div className="text-center py-8 text-gray-400 text-sm">No deals found</div>
            )}
          </div>
        </div>

        {/* ─── RIGHT PANEL: Order (desktop only) ─── */}
        <div className="hidden md:flex flex-[2] flex-col bg-white overflow-hidden max-w-sm">
          <div className="flex-shrink-0 px-4 py-3 border-b border-gray-100">
            <h2 className="text-sm font-bold text-gray-900 flex items-center gap-2">
              <ShoppingCart className="w-4 h-4 text-primary" />
              Current Order
              {orderItemCount > 0 && (
                <Badge className="bg-primary/10 text-primary border-primary/20 text-xs ml-auto">
                  {orderItemCount} item{orderItemCount !== 1 ? 's' : ''}
                </Badge>
              )}
            </h2>
          </div>
          {renderOrderPanel()}
        </div>
      </div>
      )} {/* end activeMainTab === 'pos' */}

      {/* ── Mobile: sticky View Order button (POS mode only) ── */}
      {activeMainTab === 'pos' && orderItemCount > 0 && (
        <div className="md:hidden flex-shrink-0 px-4 py-3 bg-white border-t border-gray-100 safe-area-bottom">
          <button
            onClick={() => setShowOrderSheet(true)}
            className="w-full flex items-center justify-between bg-primary text-white rounded-xl px-4 py-3 font-semibold text-sm shadow-lg"
          >
            <div className="flex items-center gap-2">
              <ShoppingCart className="w-4 h-4" />
              View Order ({orderItemCount} item{orderItemCount !== 1 ? 's' : ''})
            </div>
            <span className="text-lg font-black">{formatCurrency(total, currency)}</span>
          </button>
        </div>
      )}

      {/* ── Mobile: Order Sheet Dialog ── */}
      <Dialog open={showOrderSheet} onOpenChange={setShowOrderSheet}>
        <DialogContent className="sm:max-w-sm h-[90vh] p-0 flex flex-col overflow-hidden">
          <DialogHeader className="px-4 py-3 border-b border-gray-100 flex-shrink-0">
            <DialogTitle className="text-sm font-bold flex items-center gap-2">
              <ShoppingCart className="w-4 h-4 text-primary" />
              Current Order
            </DialogTitle>
          </DialogHeader>
          <div className="flex-1 overflow-hidden">
            {renderOrderPanel({ compact: true })}
          </div>
        </DialogContent>
      </Dialog>

      {/* ── Completion Modal ── */}
      <Dialog open={!!receipt} onOpenChange={(o) => { if (!o) closeReceipt() }}>
        <DialogContent className={receipt?.transactionId ? 'sm:max-w-md' : 'sm:max-w-sm'}>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-green-700">
              <CheckCircle2 className="w-5 h-5" />
              {receipt?.walkInId ? 'Payment complete' : 'Gift card sold'}
            </DialogTitle>
          </DialogHeader>
          {receipt?.transactionId ? (
            <ReceiptPanel transactionId={receipt.transactionId} autoPrint
              extraActions={<Button size="sm" className="ml-auto" onClick={() => closeReceipt()}>{embedded && saleDone ? 'Back to queue' : 'New sale'}</Button>} />
          ) : (<>
          {receipt && <ReceiptView receipt={receipt} currency={currency} salonName={salonName} />}
          <DialogFooter className="flex gap-2">
            <Button variant="outline" size="sm" onClick={() => window.print()} className="gap-1.5 flex-1">
              <Printer className="w-4 h-4" /> Print
            </Button>
            <Button
              size="sm"
              variant="outline"
              className="gap-1.5 flex-1"
              onClick={() => {
                if (!receipt) return
                const paid = paymentLines(receiptInvoiceData(receipt), receipt.total).find((l) => l.strong)?.value ?? receipt.total
                const codes = receipt.cards.map((c) => `Gift card ${c.code}: ${formatCurrency(c.amount, currency)}`).join('\n')
                const msg = encodeURIComponent(
                  `Thank you for visiting ${salonName}!\nAmount paid: ${formatCurrency(paid, currency)}${codes ? `\n${codes}` : ''}`
                )
                window.open(`https://wa.me/?text=${msg}`, '_blank')
              }}
            >
              WhatsApp
            </Button>
            <Button
              size="sm"
              className="bg-primary hover:bg-primary/90 flex-1"
              onClick={() => {
                if (receipt) {
                  setInvoiceData({
                    ...receiptInvoiceData(receipt),
                    id: receipt.walkInId ?? `gc-${receipt.createdAt}`,
                    invoiceType: 'walkin',
                    salonName, salonAddress,
                    clientName: receipt.clientName ?? undefined,
                    clientPhone: receipt.clientPhone ?? undefined,
                    staffName: receipt.staffName ?? undefined,
                    serviceName: receipt.items.join(', ') || (receipt.cards.length ? 'Gift card' : undefined),
                    discountAmount: receipt.discount + receipt.loyalty,
                    currency,
                  })
                }
                pendingFeedback.current = null
                setReceipt(null)
              }}
            >
              <Receipt className="w-4 h-4 mr-1" /> Invoice
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => closeReceipt()}
            >
              {embedded && saleDone ? 'Back to queue' : 'New sale'}
            </Button>
          </DialogFooter>
          </>)}
        </DialogContent>
      </Dialog>

      <FeedbackModal
        open={!!feedbackWalkIn}
        onClose={() => setFeedbackWalkIn(null)}
        ownerId={ownerId}
        staffId={feedbackWalkIn?.staff_id ?? null}
        staffName={(feedbackWalkIn?.staff as StaffMember | undefined)?.name ?? staffList.find(s => s.id === feedbackWalkIn?.staff_id)?.name ?? 'your stylist'}
        clientName={feedbackWalkIn?.client_name ?? ''}
        walkInId={feedbackWalkIn?.id}
      />

      <InvoiceModal open={!!invoiceData} onClose={() => setInvoiceData(null)} data={invoiceData} />

      <OpenShiftDialog open={openShiftDlg} onOpenChange={setOpenShiftDlg} branchId={branchId || null} currency={currency}
        branchName={branches.length > 1 ? branches.find((b) => b.id === branchId)?.name ?? null : null} onOpened={(c) => setShiftState(c)} />
      <SellPackageDialog open={sellPkgOpen} onOpenChange={setSellPkgOpen} ownerId={ownerId ?? ''} serviceRate={taxRates.service} taxInclusive={taxIncl}
        money={(n) => formatCurrency(n, currency)}
        onAdd={(item) => { setCartPkgs((prev) => [...prev, item]); toast.success(`${item.name} added — paid with this order`) }} />
      <SplitPaymentDialog open={splitOpen} onOpenChange={setSplitOpen} amountDue={amountDue} submitting={submitting}
        methods={[...paymentMethodConfig.filter((pm) => pm.enabled).map((pm) => ({ value: pm.value, label: pm.label, type: pm.type })),
          ...(features.wallet && (walletBalance ?? 0) > 0 ? [{ value: 'wallet', label: `Wallet (${formatCurrency(walletBalance ?? 0, currency)} available)`, type: 'wallet' }] : [])]}
        money={(n) => formatCurrency(n, currency)} onConfirm={(lines, tendered, keepChange) => handleComplete('split', { lines, tendered, keepChange })}
        walletAvailable={walletBalance ?? 0} canKeepChange={features.wallet && clientPhone.replace(/\D/g, '').length >= 7} />
      <TopUpDialog open={topUpOpen} onOpenChange={setTopUpOpen} clientPhone={clientPhone.trim()} clientName={clientName.trim() || null} branchId={branchId || null}
        methods={paymentMethodConfig.filter((pm) => pm.enabled).map((pm) => ({ value: pm.value, label: pm.label, type: pm.type }))}
        money={(n) => formatCurrency(n, currency)} onDone={(b) => setWalletBalance(b)} />
      <HoldCartDialog open={holdOpen} onOpenChange={setHoldOpen} busy={heldBusy === 'hold'} onHold={holdOrder}
        defaultLabel={clientName.trim() || (clientPhone.trim() ? clientPhone.trim() : `Order ${heldCarts.length + 1}`)} />
      <HeldCartsDialog open={heldOpen} onOpenChange={setHeldOpen} carts={heldCarts} money={(n) => formatCurrency(n, currency)} timeZone={salonTz}
        busyId={heldBusy} onResume={resumeHeld} onDiscard={discardHeld} />
      <RedeemGiftCardDialog open={giftDialog} onOpenChange={setGiftDialog} due={giftCoverable} money={(n) => formatCurrency(n, currency)} onApply={setGiftCard} />
      <SellGiftCardDialog open={sellGiftOpen} onOpenChange={setSellGiftOpen} branchId={branchId || null} money={(n) => formatCurrency(n, currency)}
        methods={paymentMethodConfig.filter((pm) => pm.enabled).map((pm) => ({ value: pm.value, label: pm.label }))}
        defaults={{ name: clientName || undefined, phone: clientPhone || undefined }}
        saleTaxPct={giftTaxAtSale ? taxPercentage : 0} taxInclusive={taxIncl} takenCodes={cartCards.map((c) => c.code).filter(Boolean)}
        onAddToCart={(c) => setCartCards((prev) => [...prev, c])} />
      <Dialog open={tipDialog} onOpenChange={setTipDialog}>
        <DialogContent className="sm:max-w-xs">
          <DialogHeader><DialogTitle>Tip amount</DialogTitle></DialogHeader>
          <Input autoFocus type="number" min="0" step="any" value={tipInput} onChange={(e) => setTipInput(e.target.value)} className="h-10"
            onKeyDown={(e) => { if (e.key === 'Enter') { setTipAmount(Math.max(0, Math.round(Number(tipInput || 0) * 100) / 100)); setTipDialog(false) } }} />
          <p className="text-xs text-gray-500">Tips go to the stylist on this sale and are paid out with payroll. They aren’t counted as salon revenue.</p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setTipDialog(false)}>Cancel</Button>
            <Button onClick={() => { setTipAmount(Math.max(0, Math.round(Number(tipInput || 0) * 100) / 100)); setTipDialog(false) }}>Set tip</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Order Detail Dialog ── */}
      <Dialog open={!!selectedOrderDetail} onOpenChange={(o) => { if (!o) setSelectedOrderDetail(null) }}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-gray-800">
              <Receipt className="w-4 h-4 text-primary" />
              Order Details
            </DialogTitle>
          </DialogHeader>
          {selectedOrderDetail && (
            <div className="space-y-3 text-sm">
              <div className="bg-gray-50 rounded-xl p-4 space-y-2">
                <div className="flex justify-between">
                  <span className="text-gray-500">Time</span>
                  <span className="font-medium">{format(new Date(selectedOrderDetail.created_at), 'h:mm a')}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-gray-500">Client</span>
                  <span className="font-medium">{selectedOrderDetail.client_name || 'Walk-in'}</span>
                </div>
                {selectedOrderDetail.client_phone && (
                  <div className="flex justify-between">
                    <span className="text-gray-500">Phone</span>
                    <span className="font-medium">{selectedOrderDetail.client_phone}</span>
                  </div>
                )}
                <div className="flex justify-between">
                  <span className="text-gray-500">Payment</span>
                  <span className="font-medium">{methodName(selectedOrderDetail.payment_method)}</span>
                </div>
              </div>
              {selectedOrderDetail.walk_in_services.length > 0 && (
                <div>
                  <p className="text-xs text-gray-400 mb-1.5 uppercase tracking-wide font-semibold">Services</p>
                  <div className="space-y-1">
                    {selectedOrderDetail.walk_in_services.map((ws, i) => (
                      <div key={i} className="flex items-center gap-2 text-sm">
                        <Zap className="w-3.5 h-3.5 text-primary flex-shrink-0" />
                        <span>{ws.services?.name ?? 'Service'}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
              <div className="flex justify-between items-center border-t border-gray-100 pt-3">
                <span className="font-bold text-gray-900">Total</span>
                <span className="text-xl font-black text-primary">{formatCurrency(selectedOrderDetail.total, currency)}</span>
              </div>
            </div>
          )}
          <DialogFooter>
            {selectedOrderDetail && (
              <Button size="sm" className="gap-1.5" onClick={() => void openReprint(selectedOrderDetail.id)} disabled={reprintLoading === selectedOrderDetail.id}>
                {reprintLoading === selectedOrderDetail.id ? <Loader2 className="size-4 animate-spin" /> : <Printer className="size-4" />} Print receipt
              </Button>
            )}
            <Button variant="outline" size="sm" onClick={() => setSelectedOrderDetail(null)}>Close</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Reprint an earlier sale: preview first, printed as a duplicate copy; nothing is recorded */}
      <Dialog open={!!reprintTx} onOpenChange={(o) => { if (!o) setReprintTx(null) }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader><DialogTitle>Receipt (duplicate copy)</DialogTitle></DialogHeader>
          <ReceiptPanel transactionId={reprintTx} reprint />
        </DialogContent>
      </Dialog>
    </div>
  )
}
