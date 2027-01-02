'use client'

import Link from 'next/link'
import { ONLINE_PAYMENTS } from '@/components/Sidebar'
import { formatMoney, supportedCurrencies, supportedTimeZones } from '@/lib/region'
import { taxOn } from '@/lib/checkout/tax'
import { useEffect, useState, useRef } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { createClient } from '@/lib/supabase/client'
import { useUserContext } from '@/components/RoleContext'
import { BellRing,
  Settings,
  Loader2,
  Upload,
  Save,
  Building2,
  Phone,
  Mail,
  Globe,
  Coins,
  Image as ImageIcon,
  Percent,
  Gift,
  CreditCard,
  Plus,
  Trash2,
  ToggleLeft,
  ToggleRight,
  Printer,
  Clock,
  CalendarRange,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Separator } from '@/components/ui/separator'
import { countServiceStaff } from '@/lib/staff-count'
import { BrandLoader } from '@/components/brand/BrandLoader'
import { Switch } from '@/components/ui/switch'
import { DAY_END_CHOICES } from '@/lib/business-day'

type MethodType = 'cash' | 'card' | 'bank_transfer' | 'other'
type PaymentMethodConfig = { value: string; label: string; enabled: boolean; type?: MethodType }
const METHOD_TYPES: { value: MethodType; label: string }[] = [
  { value: 'cash', label: 'Cash' }, { value: 'card', label: 'Card / POS machine' },
  { value: 'bank_transfer', label: 'Bank transfer / mobile wallet' }, { value: 'other', label: 'Other' },
]
/** What kind of money a method is — used to count the cash drawer and group card banks in reports */
function guessType(value: string, label: string): MethodType {
  const t = `${value} ${label}`.toLowerCase()
  if (/\bcash\b/.test(t)) return 'cash'
  if (/(bank|transfer|jazz|easypaisa|raast|ibft|sadapay|nayapay|upaisa)/.test(t)) return 'bank_transfer'
  if (/(card|visa|master|pos|machine|terminal|meezan|hbl|ubl|alfalah|mcb|faysal|askari|stripe)/.test(t)) return 'card'
  return 'other'
}
const methodSlug = (label: string) => label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40)

const DEFAULT_PAYMENT_METHODS: PaymentMethodConfig[] = [
  { value: 'cash', label: 'Cash', enabled: true },
  { value: 'card', label: 'Card', enabled: true },
]

// Every IANA time zone and ISO currency the browser knows — no market needs a code change
const TIMEZONES = supportedTimeZones()
const currencyName = (code: string) => {
  try { return new Intl.DisplayNames(['en'], { type: 'currency' }).of(code) ?? code } catch { return code }
}
const CURRENCIES = supportedCurrencies().map((code) => ({ code, label: `${code} — ${currencyName(code)}` }))

type FormState = {
  salon_name: string
  salon_address: string
  salon_phone: string
  salon_email: string
  salon_timezone: string
  salon_currency: string
  salon_logo_url: string
  tax_percentage: string
  loyalty_enabled: boolean
  loyalty_earn_pct: string
  loyalty_expiry_days: string
}

const defaultForm: FormState = {
  salon_name: '',
  salon_address: '',
  salon_phone: '',
  salon_email: '',
  salon_timezone: 'UTC',
  salon_currency: 'USD',
  salon_logo_url: '',
  tax_percentage: '0',
  loyalty_enabled: false,
  loyalty_earn_pct: '10',
  loyalty_expiry_days: '',
}

export default function SettingsPage() {
  const { role, ownerId } = useUserContext()
  const router = useRouter()
  const fileInputRef = useRef<HTMLInputElement>(null)

  const [form, setForm] = useState<FormState>(defaultForm)
  const [dayEnds, setDayEnds] = useState<string | null>(null)
  const [spread, setSpread] = useState<string[] | null>(null)
  const [customCats, setCustomCats] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [logoPreview, setLogoPreview] = useState('')
  const [paymentMethods, setPaymentMethods] = useState<PaymentMethodConfig[]>(DEFAULT_PAYMENT_METHODS)
  const [newMethodName, setNewMethodName] = useState('')
  const [planLimits, setPlanLimits] = useState<{
    maxBranches: number; maxStaff: number; branchCount: number; staffCount: number
  } | null>(null)

  useEffect(() => {
    if (role !== 'owner') {
      router.replace('/dashboard')
      return
    }
    loadProfile()
    loadPlanLimits()
  }, [role, router]) // eslint-disable-line react-hooks/exhaustive-deps

  async function loadPlanLimits() {
    const supabase = createClient()
    const [profileRes, branchRes, staffRes] = await Promise.all([
      supabase.from('profiles').select('max_branches, max_staff').eq('id', ownerId).single(),
      supabase.from('branches').select('id', { count: 'exact', head: true }).eq('user_id', ownerId),
      countServiceStaff(supabase, ownerId),
    ])
    setPlanLimits({
      maxBranches: profileRes.data?.max_branches ?? 1,
      maxStaff: profileRes.data?.max_staff ?? 10,
      branchCount: branchRes.count ?? 0,
      staffCount: staffRes.count ?? 0,
    })
  }

  // Gift card tax: null = database not updated yet (setting hidden)
  const [giftTaxAtSale, setGiftTaxAtSale] = useState<boolean | null>(null)
  // Separate service / product tax (21 Dec update); null = not available yet → single rate below
  const [taxes, setTaxes] = useState<{ serviceOn: boolean; serviceRate: string; productOn: boolean; productRate: string } | null>(null)
  // Whether listed prices include tax, and what it's called on receipts (null = database before the 31 Dec update)
  const [taxMode, setTaxMode] = useState<{ inclusive: boolean; label: string; number: string } | null>(null)
  // Manual discount limits per role (%): null = not loaded
  const [discLimits, setDiscLimits] = useState<{ manager: string; cashier: string } | null>(null)

  async function loadProfile() {
    const supabase = createClient()
    supabase.from('profiles').select('gift_card_tax_at_sale').eq('id', ownerId).single()
      .then(({ data, error }) => setGiftTaxAtSale(error ? null : !!(data as { gift_card_tax_at_sale?: boolean } | null)?.gift_card_tax_at_sale))
    supabase.from('profiles').select('service_tax_enabled, service_tax_rate, product_tax_enabled, product_tax_rate').eq('id', ownerId).single()
      .then(({ data, error }) => {
        const d = data as { service_tax_enabled: boolean | null; service_tax_rate: number | null; product_tax_enabled: boolean | null; product_tax_rate: number | null } | null
        setTaxes(error || !d ? null : { serviceOn: !!d.service_tax_enabled, serviceRate: String(Number(d.service_tax_rate ?? 0)), productOn: !!d.product_tax_enabled, productRate: String(Number(d.product_tax_rate ?? 0)) })
      })
    supabase.from('profiles').select('tax_inclusive, tax_label, tax_number').eq('id', ownerId).single()
      .then(({ data, error }) => {
        const d = data as { tax_inclusive: boolean | null; tax_label: string | null; tax_number: string | null } | null
        setTaxMode(error || !d ? null : { inclusive: !!d.tax_inclusive, label: d.tax_label ?? '', number: d.tax_number ?? '' })
      })
    // business day and monthly costs (null = database before the 20261230a update: section hidden)
    supabase.from('profiles').select('day_ends_at, expense_spread, expense_categories').eq('id', ownerId).single()
      .then(({ data, error }) => {
        const d = data as { day_ends_at?: string | null; expense_spread?: string[] | null; expense_categories?: string[] | null } | null
        if (error || !d) { setDayEnds(null); setSpread(null); return }
        setDayEnds((d.day_ends_at ?? '00:00').slice(0, 5)); setSpread(Array.isArray(d.expense_spread) ? d.expense_spread : [])
        setCustomCats(Array.isArray(d.expense_categories) ? d.expense_categories : [])
      })
    supabase.from('profiles').select('max_discount_manager, max_discount_cashier').eq('id', ownerId).single()
      .then(({ data, error }) => {
        const d = data as { max_discount_manager?: number | null; max_discount_cashier?: number | null } | null
        setDiscLimits(error || !d ? null : { manager: String(d.max_discount_manager ?? 30), cashier: String(d.max_discount_cashier ?? 15) })
      })
    const { data } = await supabase
      .from('profiles')
      .select('salon_name, salon_address, salon_phone, salon_email, salon_timezone, salon_currency, salon_logo_url, tax_percentage, loyalty_enabled, loyalty_earn_pct, loyalty_expiry_days, payment_methods')
      .eq('id', ownerId)
      .single()

    if (data) {
      setForm({
        salon_name: data.salon_name ?? '',
        salon_address: data.salon_address ?? '',
        salon_phone: data.salon_phone ?? '',
        salon_email: data.salon_email ?? '',
        salon_timezone: data.salon_timezone ?? 'UTC',
        salon_currency: data.salon_currency ?? 'USD',
        salon_logo_url: data.salon_logo_url ?? '',
        tax_percentage: String(data.tax_percentage ?? 0),
        loyalty_enabled: data.loyalty_enabled ?? false,
        loyalty_earn_pct: String(data.loyalty_earn_pct ?? 10),
        loyalty_expiry_days: data.loyalty_expiry_days != null ? String(data.loyalty_expiry_days) : '',
      })
      setLogoPreview(data.salon_logo_url ?? '')
      if (data.payment_methods && Array.isArray(data.payment_methods) && data.payment_methods.length > 0) {
        setPaymentMethods(data.payment_methods as PaymentMethodConfig[])
      } else {
        setPaymentMethods(DEFAULT_PAYMENT_METHODS)
      }
    }
    setLoading(false)
  }

  async function handleLogoUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return

    if (file.size > 2 * 1024 * 1024) {
      toast.error('Logo must be under 2MB')
      return
    }

    setUploading(true)
    const supabase = createClient()
    const ext = file.name.split('.').pop()
    const path = `${ownerId}/logo.${ext}`

    const { error: uploadErr } = await supabase.storage
      .from('logos')
      .upload(path, file, { upsert: true })

    if (uploadErr) {
      toast.error(uploadErr.message)
      setUploading(false)
      return
    }

    const { data: urlData } = supabase.storage.from('logos').getPublicUrl(path)
    const logoUrl = urlData.publicUrl

    setForm((f) => ({ ...f, salon_logo_url: logoUrl }))
    setLogoPreview(logoUrl)
    toast.success('Logo uploaded')
    setUploading(false)
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault()
    setSaving(true)
    const supabase = createClient()

    const { error } = await supabase
      .from('profiles')
      .update({
        salon_name: form.salon_name.trim() || null,
        salon_address: form.salon_address.trim() || null,
        salon_phone: form.salon_phone.trim() || null,
        salon_email: form.salon_email.trim() || null,
        salon_timezone: form.salon_timezone || null,
        salon_currency: form.salon_currency || null,
        salon_logo_url: form.salon_logo_url || null,
        ...(taxes ? {} : { tax_percentage: parseFloat(form.tax_percentage) || 0 }),
        loyalty_enabled: form.loyalty_enabled,
        loyalty_earn_pct: parseFloat(form.loyalty_earn_pct) || 10,
        loyalty_expiry_days: form.loyalty_expiry_days ? parseInt(form.loyalty_expiry_days) : null,
        payment_methods: paymentMethods.map((m) => ({ ...m, type: m.type ?? guessType(m.value, m.label) })),
      })
      .eq('id', ownerId)

    if (!error && taxes) {
      const rate = (v: string) => Math.min(100, Math.max(0, Math.round((Number(v) || 0) * 1000) / 1000))
      const { error: tErr } = await supabase.from('profiles').update({
        service_tax_enabled: taxes.serviceOn, service_tax_rate: rate(taxes.serviceRate),
        product_tax_enabled: taxes.productOn, product_tax_rate: rate(taxes.productRate),
      }).eq('id', ownerId)
      if (tErr) toast.error(`Tax settings weren’t saved: ${tErr.message}`)
    }
    if (!error && taxMode) {
      const { error: mErr } = await supabase.from('profiles').update({
        tax_inclusive: taxMode.inclusive, tax_label: taxMode.label.trim() || 'Tax', tax_number: taxMode.number.trim() || null,
      }).eq('id', ownerId)
      if (mErr) toast.error(`How prices include tax wasn’t saved: ${mErr.message}`)
    }
    if (!error && discLimits) {
      const clamp = (v: string) => Math.min(100, Math.max(0, Math.round(Number(v) || 0)))
      const { error: dErr } = await supabase.from('profiles').update({ max_discount_manager: clamp(discLimits.manager), max_discount_cashier: clamp(discLimits.cashier) }).eq('id', ownerId)
      if (dErr) toast.error(`Discount limits weren’t saved: ${dErr.message}`)
    }
    if (!error && dayEnds !== null && spread !== null) {
      const { error: bErr } = await supabase.from('profiles').update({ day_ends_at: dayEnds, expense_spread: spread }).eq('id', ownerId)
      if (bErr) toast.error(`Business day settings weren’t saved: ${bErr.message}`)
    }
    if (!error && giftTaxAtSale !== null) {
      const { error: gErr } = await supabase.from('profiles').update({ gift_card_tax_at_sale: giftTaxAtSale }).eq('id', ownerId)
      if (gErr) toast.error(`Gift card tax setting wasn’t saved: ${gErr.message}`)
    }
    if (error) {
      toast.error(error.message)
    } else {
      toast.success('Settings saved!')
      supabase.from('audit_log').insert({
        user_id: ownerId,
        actor_role: role,
        action: 'update_settings',
        entity_type: 'settings',
        details: { salon_name: form.salon_name.trim(), ...(taxes ? { service_tax: taxes.serviceOn ? taxes.serviceRate : 'off', product_tax: taxes.productOn ? taxes.productRate : 'off' } : { tax_percentage: form.tax_percentage }), ...(taxMode ? { prices_include_tax: taxMode.inclusive, tax_number: taxMode.number.trim() || null } : {}), ...(discLimits ? { max_discount_manager: discLimits.manager, max_discount_cashier: discLimits.cashier } : {}) },
      }).then(() => {})
      router.refresh()
    }
    setSaving(false)
  }

  function set(key: keyof FormState, value: string | boolean) {
    setForm((f) => ({ ...f, [key]: value }))
  }

  if (role !== 'owner') return null

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <BrandLoader />
      </div>
    )
  }

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-3xl mx-auto space-y-6">
      {/* Header */}
      <div>
        <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2">
          <Settings className="w-6 h-6 text-primary" />
          Salon Settings
        </h1>
        <p className="text-sm text-gray-500 mt-0.5">Business details, logo, tax, payments and loyalty</p>
      </div>

      {/* ── Features ── */}
      <Link href="/settings/features" className="flex items-center justify-between gap-4 rounded-xl border border-gray-100 bg-white p-4 hover:border-primary/40 hover:bg-primary/5 transition-colors">
        <span className="flex items-center gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary/10"><ToggleRight className="h-5 w-5 text-primary" /></span>
          <span>
            <span className="block font-semibold text-gray-900">Features</span>
            <span className="text-sm text-gray-500">Turn tips, gift cards, loyalty and review requests on or off</span>
          </span>
        </span>
        <span className="text-sm font-semibold text-primary">Manage →</span>
      </Link>

      {/* ── Online payments ── */}
      {ONLINE_PAYMENTS && (
      <Link href="/settings/payments" className="flex items-center justify-between gap-4 rounded-xl border border-gray-100 bg-white p-4 hover:border-primary/40 hover:bg-primary/5 transition-colors">
        <span className="flex items-center gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary/10"><CreditCard className="h-5 w-5 text-primary" /></span>
          <span>
            <span className="block font-semibold text-gray-900">Online payments</span>
            <span className="text-sm text-gray-500">Deposits when clients book online, refunds, and where we pay you</span>
          </span>
        </span>
        <span className="text-sm font-semibold text-primary">Manage →</span>
      </Link>
      )}

      {/* ── Notifications ── */}
      <Link href="/settings/notifications" className="flex items-center justify-between gap-4 rounded-xl border border-gray-100 bg-white p-4 hover:border-primary/40 hover:bg-primary/5 transition-colors">
        <span className="flex items-center gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary/10"><BellRing className="h-5 w-5 text-primary" /></span>
          <span>
            <span className="block font-semibold text-gray-900">Notifications</span>
            <span className="text-sm text-gray-500">Daily, weekly and monthly reports, inventory alerts and who gets them</span>
          </span>
        </span>
        <span className="text-sm font-semibold text-primary">Manage →</span>
      </Link>

      {/* ── Printing ── */}
      <Link href="/settings/printing" className="flex items-center justify-between gap-4 rounded-xl border border-gray-100 bg-white p-4 hover:border-primary/40 hover:bg-primary/5 transition-colors">
        <span className="flex items-center gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary/10"><Printer className="h-5 w-5 text-primary" /></span>
          <span>
            <span className="block font-semibold text-gray-900">Printing</span>
            <span className="text-sm text-gray-500">Receipt paper size, automatic printing and a test print</span>
          </span>
        </span>
        <span className="text-sm font-semibold text-primary">Manage →</span>
      </Link>

      {/* ── Online booking ── */}
      <Link href="/settings/booking" className="flex items-center justify-between gap-4 rounded-xl border border-gray-100 bg-white p-4 hover:border-primary/40 hover:bg-primary/5 transition-colors">
        <span className="flex items-center gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary/10"><Globe className="h-5 w-5 text-primary" /></span>
          <span>
            <span className="block font-semibold text-gray-900">Online booking & reminders</span>
            <span className="text-sm text-gray-500">Your booking link, opening hours, booking rules and client reminders</span>
          </span>
        </span>
        <span className="text-sm font-semibold text-primary">Manage →</span>
      </Link>

      {/* ── Booking website ── */}
      <Link href="/settings/booking-site" className="flex items-center justify-between gap-4 rounded-xl border border-gray-100 bg-white p-4 hover:border-primary/40 hover:bg-primary/5 transition-colors">
        <span className="flex items-center gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary/10"><Globe className="h-5 w-5 text-primary" /></span>
          <span>
            <span className="block font-semibold text-gray-900">Booking website</span>
            <span className="text-sm text-gray-500">Design your booking page: logo, photos, colours, fonts, QR code and sharing</span>
          </span>
        </span>
        <span className="text-sm font-semibold text-primary">Customise →</span>
      </Link>

      {/* ── Plan Limits ── */}
      {planLimits && (
        <Card className="border-gray-100">
          <CardHeader className="pb-3 border-b border-gray-50">
            <CardTitle className="text-base flex items-center gap-2">
              <CreditCard className="w-4 h-4 text-primary" />
              Plan Limits
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {[
                { label: 'Branches', count: planLimits.branchCount, max: planLimits.maxBranches },
                { label: 'Staff', count: planLimits.staffCount, max: planLimits.maxStaff },
              ].map(({ label, count, max }) => {
                const pct = Math.round((count / max) * 100)
                const isAtLimit = count >= max
                const isNear = count >= max * 0.8
                return (
                  <div key={label} className="space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-sm font-medium text-gray-700">{label}</span>
                      <span className={`text-sm font-semibold ${isAtLimit ? 'text-red-600' : isNear ? 'text-yellow-600' : 'text-gray-900'}`}>
                        {count}/{max}
                      </span>
                    </div>
                    <div className="h-2 bg-gray-100 rounded-full overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-all ${isAtLimit ? 'bg-red-500' : isNear ? 'bg-yellow-500' : 'bg-primary'}`}
                        style={{ width: `${Math.min(pct, 100)}%` }}
                      />
                    </div>
                    {isNear && !isAtLimit && (
                      <p className="text-xs text-yellow-600">You are approaching your {label.toLowerCase()} limit ({count}/{max})</p>
                    )}
                    {isAtLimit && (
                      <p className="text-xs text-red-600">Limit reached. Contact support to upgrade.</p>
                    )}
                  </div>
                )
              })}
            </div>
            <p className="text-xs text-gray-400 mt-4">Contact support to change your plan limits.</p>
          </CardContent>
        </Card>
      )}

      <form onSubmit={handleSave} className="space-y-6">

        {/* ── Logo ── */}
        <Card className="border-gray-100">
          <CardHeader className="pb-3 border-b border-gray-50">
            <CardTitle className="text-base flex items-center gap-2">
              <ImageIcon className="w-4 h-4 text-primary" />
              Salon Logo
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-5">
            <div className="flex items-center gap-5 flex-wrap">
              <div className="w-20 h-20 rounded-2xl border-2 border-dashed border-gray-200 bg-gray-50 flex items-center justify-center overflow-hidden flex-shrink-0">
                {logoPreview ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={logoPreview} alt="Logo" className="w-full h-full object-cover" />
                ) : (
                  <ImageIcon className="w-8 h-8 text-gray-300" />
                )}
              </div>
              <div className="space-y-2">
                <p className="text-sm text-gray-600">Upload your salon logo (PNG, JPG — max 2MB)</p>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="hidden"
                  onChange={handleLogoUpload}
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={uploading}
                  className="gap-2"
                >
                  {uploading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
                  {uploading ? 'Uploading...' : 'Choose File'}
                </Button>
                {form.salon_logo_url && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="text-red-500 hover:text-red-600 hover:bg-red-50"
                    onClick={() => { setForm((f) => ({ ...f, salon_logo_url: '' })); setLogoPreview('') }}
                  >
                    Remove logo
                  </Button>
                )}
              </div>
            </div>
          </CardContent>
        </Card>

        {/* ── Salon Information ── */}
        <Card className="border-gray-100">
          <CardHeader className="pb-3 border-b border-gray-50">
            <CardTitle className="text-base flex items-center gap-2">
              <Building2 className="w-4 h-4 text-primary" />
              Salon Information
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-5 space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="salonName">Salon Name</Label>
              <Input
                id="salonName"
                value={form.salon_name}
                onChange={(e) => set('salon_name', e.target.value)}
                placeholder="e.g. Glamour Beauty Lounge"
                className="h-10"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="salonAddress">
                <span className="flex items-center gap-1.5"><Building2 className="w-3.5 h-3.5" /> Address</span>
              </Label>
              <Input
                id="salonAddress"
                value={form.salon_address}
                onChange={(e) => set('salon_address', e.target.value)}
                placeholder="123 Main Street, City"
                className="h-10"
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label htmlFor="salonPhone">
                  <span className="flex items-center gap-1.5"><Phone className="w-3.5 h-3.5" /> Phone</span>
                </Label>
                <Input
                  id="salonPhone"
                  type="tel"
                  value={form.salon_phone}
                  onChange={(e) => set('salon_phone', e.target.value)}
                  placeholder="+1 555 000 0000"
                  className="h-10"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="salonEmail">
                  <span className="flex items-center gap-1.5"><Mail className="w-3.5 h-3.5" /> Email</span>
                </Label>
                <Input
                  id="salonEmail"
                  type="email"
                  value={form.salon_email}
                  onChange={(e) => set('salon_email', e.target.value)}
                  placeholder="hello@yoursalon.com"
                  className="h-10"
                />
              </div>
            </div>
          </CardContent>
        </Card>

        {/* ── Regional Settings ── */}
        <Card className="border-gray-100">
          <CardHeader className="pb-3 border-b border-gray-50">
            <CardTitle className="text-base flex items-center gap-2">
              <Globe className="w-4 h-4 text-primary" />
              Regional Settings
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-5 space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label htmlFor="timezone">
                  <span className="flex items-center gap-1.5"><Globe className="w-3.5 h-3.5" /> Timezone</span>
                </Label>
                <select
                  id="timezone"
                  value={form.salon_timezone}
                  onChange={(e) => set('salon_timezone', e.target.value)}
                  className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                >
                  {TIMEZONES.map((tz) => (
                    <option key={tz} value={tz}>{tz.replace(/_/g, ' ')}</option>
                  ))}
                </select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="currency">
                  <span className="flex items-center gap-1.5"><Coins className="w-3.5 h-3.5" /> Currency</span>
                </Label>
                <select
                  id="currency"
                  value={form.salon_currency}
                  onChange={(e) => set('salon_currency', e.target.value)}
                  className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                >
                  {CURRENCIES.map((c) => (
                    <option key={c.code} value={c.code}>{c.label}</option>
                  ))}
                </select>
              </div>
            </div>
            {dayEnds !== null && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 border-t border-gray-50 pt-4">
                <div className="space-y-1.5">
                  <Label htmlFor="dayEnds">
                    <span className="flex items-center gap-1.5"><Clock className="w-3.5 h-3.5" /> Business day ends at</span>
                  </Label>
                  <select id="dayEnds" value={dayEnds} onChange={(e) => setDayEnds(e.target.value)}
                    className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2">
                    {!DAY_END_CHOICES.some((c) => c.value === dayEnds) && <option value={dayEnds}>{dayEnds}</option>}
                    {DAY_END_CHOICES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
                  </select>
                </div>
                <p className="self-end text-xs leading-relaxed text-gray-500">
                  Open past midnight? Sales before this time count on the evening before, so a 1 AM checkout belongs to that night’s takings.
                  Each branch can have its own time (Locations). Changing it affects new sales only; past days keep their figures.
                </p>
              </div>
            )}
          </CardContent>
        </Card>

        {spread !== null && (
          <Card className="border-gray-100">
            <CardHeader className="pb-3 border-b border-gray-50">
              <CardTitle className="text-base flex items-center gap-2">
                <CalendarRange className="w-4 h-4 text-primary" />
                Monthly costs in profit
              </CardTitle>
            </CardHeader>
            <CardContent className="pt-4 space-y-3">
              <p className="text-sm text-gray-500">
                Costs you pay once a month are shared across the days of that month, so today’s or this week’s profit carries its fair share instead of the whole bill landing on the day you paid it.
                Payroll and bills set to repeat every month are always shared this way.
              </p>
              <div className="flex flex-wrap gap-2">
                {[
                  { value: 'rent', label: 'Rent' }, { value: 'utilities', label: 'Utilities' }, { value: 'marketing', label: 'Marketing' },
                  { value: 'maintenance', label: 'Repairs & maintenance' }, { value: 'salon_materials', label: 'Salon supplies' },
                  { value: 'staff_refreshments', label: 'Staff refreshments' }, { value: 'miscellaneous', label: 'Miscellaneous' },
                  ...customCats.map((c) => ({ value: c, label: c })),
                ].map((c) => {
                  const on = spread.includes(c.value)
                  return (
                    <button key={c.value} type="button" aria-pressed={on}
                      onClick={() => setSpread(on ? spread.filter((x) => x !== c.value) : [...spread, c.value])}
                      className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${on ? 'border-primary bg-primary/10 text-primary' : 'border-gray-200 bg-white text-gray-600 hover:border-gray-300'}`}>
                      {on ? '✓ ' : ''}{c.label}
                    </button>
                  )
                })}
              </div>
              <p className="text-xs text-gray-400">Stock purchases are never spread: stock counts as a cost when it is used or sold.</p>
            </CardContent>
          </Card>
        )}

        {/* Tax percentage */}
        <Card>
          <CardHeader className="pb-1">
            <CardTitle className="flex items-center gap-2 text-base">
              <Percent className="w-4 h-4 text-primary" />
              Tax Settings
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-5 space-y-4">
            {taxes ? (
              <>
                <p className="text-xs text-gray-500">Services and products can have different tax. Each sale keeps the rates it was charged at, so changing these never alters past sales or receipts.</p>
                <div className="grid gap-3 sm:grid-cols-2">
                  {([['service', 'Service tax', 'Haircuts, treatments, deals'], ['product', 'Product tax', 'Retail products sold at checkout']] as const).map(([k, label, hint]) => {
                    const on = k === 'service' ? taxes.serviceOn : taxes.productOn
                    const rate = k === 'service' ? taxes.serviceRate : taxes.productRate
                    return (
                      <div key={k} className="rounded-xl border border-gray-100 p-3">
                        <div className="flex items-center justify-between gap-3">
                          <span>
                            <span className="block text-sm font-medium text-gray-900">{label}</span>
                            <span className="block text-xs text-gray-500">{hint}</span>
                          </span>
                          <Switch checked={on} aria-label={`Charge ${label.toLowerCase()}`}
                            onCheckedChange={(v) => setTaxes((t) => t && (k === 'service' ? { ...t, serviceOn: v } : { ...t, productOn: v }))} />
                        </div>
                        {on && (
                          <div className="relative mt-3">
                            <Label htmlFor={`${k}_tax_rate`} className="sr-only">{label} rate</Label>
                            <Input id={`${k}_tax_rate`} type="number" min="0" max="100" step="0.5" value={rate} className="h-10 pr-8"
                              onChange={(e) => setTaxes((t) => t && (k === 'service' ? { ...t, serviceRate: e.target.value } : { ...t, productRate: e.target.value }))} />
                            <span className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm">%</span>
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
              </>
            ) : (
            <>
            <p className="text-xs text-gray-500">Set the tax percentage applied to invoices. Set to 0 to disable tax.</p>
            <div className="max-w-xs">
              <Label htmlFor="tax_percentage">Tax Rate (%)</Label>
              <div className="relative mt-1.5">
                <Input
                  id="tax_percentage"
                  type="number"
                  min="0"
                  max="100"
                  step="0.5"
                  value={form.tax_percentage}
                  onChange={(e) => set('tax_percentage', e.target.value)}
                  className="h-10 pr-8"
                  placeholder="0"
                />
                <span className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm">%</span>
              </div>
            </div>
            </>
            )}
            {taxMode && (
              <>
                <fieldset className="space-y-2 rounded-xl border border-gray-100 p-3">
                  <legend className="px-1 text-sm font-medium text-gray-800">Your prices</legend>
                  {([
                    [false, 'Tax is added on top', 'The client pays the listed price plus tax. Usual in the US and Canada.'],
                    [true, 'Prices already include tax', 'The client pays exactly the listed price, and the receipt shows the tax inside it. Usual in the UK, Europe, the Gulf and Australia.'],
                  ] as const).map(([v, label, hint]) => (
                    <label key={String(v)} className="flex cursor-pointer items-start gap-2.5">
                      <input type="radio" name="tax_mode" className="mt-1 accent-primary" checked={taxMode.inclusive === v} onChange={() => setTaxMode({ ...taxMode, inclusive: v })} />
                      <span><span className="block text-sm text-gray-800">{label}</span><span className="block text-xs text-gray-500">{hint}</span></span>
                    </label>
                  ))}
                  {taxes?.serviceOn && Number(taxes.serviceRate) > 0 && (() => {
                    const rate = Number(taxes.serviceRate), tax = taxOn(100, rate, taxMode.inclusive)
                    const m = (x: number) => formatMoney(x, form.salon_currency || 'USD')
                    return <p className="rounded-lg bg-gray-50 px-3 py-2 text-xs text-gray-600">Example: a service listed at {m(100)} → the client pays <b className="font-semibold text-gray-900">{m(taxMode.inclusive ? 100 : 100 + tax)}</b>, of which {m(tax)} is tax and {m(taxMode.inclusive ? 100 - tax : 100)} is your sales.</p>
                  })()}
                  <p className="text-xs text-gray-400">This doesn’t change the prices on your menu, so check them after switching. Past sales and receipts stay as they were. Reports and commission always use the amount without tax.</p>
                </fieldset>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <Label htmlFor="tax_label">Tax name on receipts</Label>
                    <Input id="tax_label" value={taxMode.label} maxLength={20} placeholder="VAT, GST, Sales tax…" className="mt-1.5 h-10" onChange={(e) => setTaxMode({ ...taxMode, label: e.target.value })} />
                  </div>
                  <div>
                    <Label htmlFor="tax_number">Tax registration number</Label>
                    <Input id="tax_number" value={taxMode.number} maxLength={40} placeholder="Optional, printed on receipts" className="mt-1.5 h-10" onChange={(e) => setTaxMode({ ...taxMode, number: e.target.value })} />
                  </div>
                </div>
              </>
            )}
            {giftTaxAtSale !== null && (
              <fieldset className="space-y-2 rounded-xl border border-gray-100 p-3">
                <legend className="px-1 text-sm font-medium text-gray-800">Tax on gift cards</legend>
                {([
                  [false, 'When the card is spent (most common)', 'No tax when a gift card is sold. The services and products it pays for are taxed as usual.'],
                  [true, 'When the card is sold', `${taxMode?.inclusive ? 'The card’s value includes the tax, which is reported when it’s sold.' : 'Tax is added on top of the card value when it’s sold.'} Later, the part of a bill paid with a gift card isn’t taxed again.`],
                ] as const).map(([v, label, hint]) => (
                  <label key={String(v)} className="flex cursor-pointer items-start gap-2.5">
                    <input type="radio" name="gift_tax" className="mt-1 accent-primary" checked={giftTaxAtSale === v} onChange={() => setGiftTaxAtSale(v)} />
                    <span><span className="block text-sm text-gray-800">{label}</span><span className="block text-xs text-gray-500">{hint}</span></span>
                  </label>
                ))}
                <p className="text-xs text-gray-400">Check with your accountant which rule applies where you trade. Changing this only affects gift cards sold from now on; cards already sold keep the rule they were sold under.</p>
              </fieldset>
            )}
          </CardContent>
        </Card>

        {/* Manual discount limits */}
        {discLimits && (
          <Card>
            <CardHeader className="pb-1">
              <CardTitle className="flex items-center gap-2 text-base">
                <Percent className="w-4 h-4 text-primary" />
                Discounts at checkout
              </CardTitle>
            </CardHeader>
            <CardContent className="pt-5 space-y-4">
              <p className="text-xs text-gray-500">The largest manual discount each role can give on one sale, as a % of the bill. A fixed amount counts as the % of the bill it takes off. Set 0 to stop that role giving discounts. You can always give any discount. Every discount is recorded in the audit log.</p>
              <div className="grid max-w-md grid-cols-1 gap-4 sm:grid-cols-2">
                {([['manager', 'Managers', 'Managers and regional managers'], ['cashier', 'Front desk', 'Receptionists and cashiers']] as const).map(([k, label, hint]) => (
                  <div key={k}>
                    <Label htmlFor={`disc_${k}`}>{label}</Label>
                    <div className="relative mt-1.5">
                      <Input id={`disc_${k}`} type="number" min="0" max="100" step="1" value={discLimits[k]}
                        onChange={(e) => setDiscLimits((d) => d && { ...d, [k]: e.target.value })} className="h-10 pr-8" />
                      <span className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm">%</span>
                    </div>
                    <p className="mt-1 text-xs text-gray-400">{hint}</p>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>
        )}

        {/* ── Loyalty System ── */}
        <Card className="border-gray-100">
          <CardHeader className="pb-3 border-b border-gray-50">
            <CardTitle className="text-base flex items-center gap-2">
              <Gift className="w-4 h-4 text-primary" />
              Loyalty System
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-5 space-y-5">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm font-medium text-gray-900">Enable Loyalty Points</p>
                <p className="text-xs text-gray-500 mt-0.5">Clients earn points as a percentage of each bill</p>
              </div>
              <Switch checked={form.loyalty_enabled} aria-label="Enable loyalty points" onCheckedChange={(v) => set('loyalty_enabled', v)} />
            </div>

            {form.loyalty_enabled && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
                <div className="space-y-1.5">
                  <Label htmlFor="loyalty_earn_pct">Earn Rate (%)</Label>
                  <p className="text-xs text-gray-500">% of bill value credited as loyalty points (in currency)</p>
                  <div className="relative">
                    <Input
                      id="loyalty_earn_pct"
                      type="number"
                      min="0"
                      max="100"
                      step="0.5"
                      value={form.loyalty_earn_pct}
                      onChange={(e) => set('loyalty_earn_pct', e.target.value)}
                      className="h-10 pr-8"
                      placeholder="10"
                    />
                    <span className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm">%</span>
                  </div>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="loyalty_expiry_days">Points Expiry (days)</Label>
                  <p className="text-xs text-gray-500">Leave blank for points that never expire</p>
                  <Input
                    id="loyalty_expiry_days"
                    type="number"
                    min="1"
                    value={form.loyalty_expiry_days}
                    onChange={(e) => set('loyalty_expiry_days', e.target.value)}
                    className="h-10"
                    placeholder="e.g. 365 (or leave blank)"
                  />
                </div>
              </div>
            )}
          </CardContent>
        </Card>

        {/* ── Payment Methods ── */}
        <Card className="border-gray-100">
          <CardHeader className="pb-3 border-b border-gray-50">
            <CardTitle className="text-base flex items-center gap-2">
              <CreditCard className="w-4 h-4 text-primary" />
              Payment Methods
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-5 space-y-4">
            <p className="text-xs text-gray-500">Enable or disable payment methods. These appear at checkout. Add each bank or card machine you take payments on separately (for example “Meezan card” and “HBL card”) so reports and shift totals show them separately; the type tells SnipForce which ones count as cash in the drawer.</p>

            <div className="space-y-2">
              {paymentMethods.map((pm, idx) => (
                <div key={pm.value} className="flex items-center justify-between py-2 px-3 rounded-lg bg-gray-50 border border-gray-100">
                  <span className="text-sm font-medium text-gray-800">{pm.label}</span>
                  <div className="flex items-center gap-2">
                    <select aria-label={`${pm.label} type`} value={pm.type ?? guessType(pm.value, pm.label)}
                      onChange={(e) => setPaymentMethods(prev => prev.map((m, i) => i === idx ? { ...m, type: e.target.value as MethodType } : m))}
                      className="h-8 rounded-md border border-gray-200 bg-white px-2 text-xs text-gray-700">
                      {METHOD_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
                    </select>
                    <button
                      type="button"
                      onClick={() => setPaymentMethods(prev => prev.map((m, i) => i === idx ? { ...m, enabled: !m.enabled } : m))}
                      className="transition-colors"
                    >
                      {pm.enabled
                        ? <ToggleRight className="w-6 h-6 text-primary" />
                        : <ToggleLeft className="w-6 h-6 text-gray-400" />}
                    </button>
                    {!['cash', 'card', 'easypaisa', 'jazzcash'].includes(pm.value) && (
                      <button
                        type="button"
                        onClick={() => setPaymentMethods(prev => prev.filter((_, i) => i !== idx))}
                        className="text-red-400 hover:text-red-600 transition-colors"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>

            <div className="flex items-center gap-2 pt-1">
              <Input
                value={newMethodName}
                onChange={(e) => setNewMethodName(e.target.value)}
                placeholder="e.g. HBL Machine, SadaPay..."
                className="h-9 flex-1"
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    const trimmed = newMethodName.trim()
                    if (!trimmed) return
                    const value = methodSlug(trimmed)
                    if (value.length < 2) { toast.error('Use at least two letters or numbers'); return }
                    if (paymentMethods.some(m => m.value === value || m.label.toLowerCase() === trimmed.toLowerCase())) {
                      toast.error('Payment method already exists')
                      return
                    }
                    setPaymentMethods(prev => [...prev, { value, label: trimmed, enabled: true, type: guessType(value, trimmed) }])
                    setNewMethodName('')
                  }
                }}
              />
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="gap-1 border-primary/30 text-primary hover:bg-primary/5"
                onClick={() => {
                  const trimmed = newMethodName.trim()
                  if (!trimmed) return
                  const value = methodSlug(trimmed)
                  if (value.length < 2) { toast.error('Use at least two letters or numbers'); return }
                  if (paymentMethods.some(m => m.value === value || m.label.toLowerCase() === trimmed.toLowerCase())) {
                    toast.error('Payment method already exists')
                    return
                  }
                  setPaymentMethods(prev => [...prev, { value, label: trimmed, enabled: true, type: guessType(value, trimmed) }])
                  setNewMethodName('')
                }}
              >
                <Plus className="w-3.5 h-3.5" /> Add
              </Button>
            </div>
          </CardContent>
        </Card>

        {/* Audit Log link */}
        <Card>
          <CardContent className="p-4 flex items-center justify-between">
            <div>
              <p className="font-medium text-gray-900 text-sm">Audit Log</p>
              <p className="text-xs text-gray-500 mt-0.5">View all actions taken by team members</p>
            </div>
            <a
              href="/settings/audit"
              className="text-sm font-medium text-primary hover:underline"
            >
              View Audit Log →
            </a>
          </CardContent>
        </Card>

        <Separator />

        <div className="flex justify-end">
          <Button
            type="submit"
            disabled={saving}
            className="bg-primary hover:bg-primary/90 gap-2 px-8"
          >
            {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
            {saving ? 'Saving...' : 'Save Settings'}
          </Button>
        </div>
      </form>
    </div>
  )
}
