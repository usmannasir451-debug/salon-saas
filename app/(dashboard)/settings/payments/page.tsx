'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { ArrowLeft, CheckCircle2, CreditCard, Landmark, Loader2, ShieldCheck } from 'lucide-react'
import { toast } from 'sonner'
import { PageLoader } from '@/components/brand/BrandLoader'
import { useUserContext } from '@/components/RoleContext'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { formatPrice } from '@/lib/booking'
import { depositFor } from '@/lib/deposits'
import { createClient } from '@/lib/supabase/client'

type Settings = {
  approved: boolean; requested_at: string | null; paused_reason: string | null; currency_changed: boolean; max_payment: number; monthly_limit: number; fee_percent: number; fee_fixed: number; hold_days: number
  deposits_on: boolean; deposit_kind: 'percent' | 'fixed'; deposit_value: number; refund_hours: number
  payout_details: { name: string; account: string; bank: string; swift: string } | null; payout_changed_at: string | null; stripe_started: boolean; stripe_ready: boolean
  currency: string; minimum: number; booking_on: boolean; change_hours: number | null
}
const card = 'rounded-lg bg-white p-5 ring-1 ring-gray-200'

async function call(body: Record<string, unknown>) {
  const r = await fetch('/api/payments', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  return { ok: r.ok, ...(await r.json().catch(() => ({}))) } as { ok: boolean; error?: string; url?: string; ready?: boolean; submitted?: boolean }
}

export default function PaymentSettingsPage() {
  const { role } = useUserContext()
  const router = useRouter()
  const [s, setS] = useState<Settings | null>(null)
  const [missing, setMissing] = useState(false)
  const [busy, setBusy] = useState('')
  const [value, setValue] = useState('')
  const [bank, setBank] = useState({ name: '', account: '', bank: '', swift: '' })
  const [editBank, setEditBank] = useState(false)

  const load = useCallback(async () => {
    const { data, error } = await createClient().rpc('payment_settings_get')
    if (error) { setMissing(true); return null }
    const v = data as Settings
    setS(v); setValue(String(v.deposit_value))
    if (v.payout_details) setBank(v.payout_details)
    return v
  }, [])
  useEffect(() => {
    if (role !== 'owner') { router.replace('/dashboard'); return }
    void (async () => {
      const v = await load()
      const back = new URLSearchParams(window.location.search).get('stripe')
      if (back) window.history.replaceState(null, '', '/settings/payments')
      if (!v?.stripe_started || (v.stripe_ready && !back)) return
      const r = await call({ action: 'stripe_check' })
      if (r.ready) { if (back) toast.success('Stripe has everything it needs'); void load() }
      else if (back) toast.info(r.submitted ? 'Stripe is checking your details. This can take a day or two.' : 'The form isn’t finished yet. You can continue it any time.')
    })()
  }, [role, router, load])

  if (missing) return <div className="mx-auto max-w-3xl p-4 sm:p-6 lg:p-8"><Back /><p className={`${card} mt-4 text-sm text-gray-600`}>Online payments need the 31 Dec database update (20261231k_online_payments.sql).</p></div>
  if (!s) return <PageLoader />
  const money = (n: number) => formatPrice(n, s.currency)
  const num = Number(value)
  const valid = num > 0 && (s.deposit_kind === 'fixed' || num <= 100)
  const example = s.minimum > 60 ? s.minimum * 20 : 60
  const pays = depositFor({ kind: s.deposit_kind, value: num, refund_hours: s.refund_hours, max: s.approved ? s.max_payment : 1e9, minimum: s.minimum, decimals: 2 }, example)
  const waiting = !s.approved && !!s.requested_at

  async function save(next: Partial<Settings> = {}) {
    const v = { ...s!, ...next }
    if (!valid) { toast.error('Check the amount of the deposit'); return }
    setBusy('save')
    const { error } = await createClient().rpc('payment_settings_save', { p: { deposits_on: v.deposits_on, deposit_kind: v.deposit_kind, deposit_value: num, refund_hours: v.refund_hours } })
    setBusy('')
    if (error) { toast.error('Not saved. Please try again.'); return }
    toast.success(next.deposits_on === true ? 'Clients now pay a deposit when they book online' : next.deposits_on === false ? 'Deposits are off' : 'Saved')
    void load()
  }
  async function act(action: string, extra: Record<string, unknown> = {}, done?: string) {
    setBusy(action)
    const r = await call({ action, ...extra })
    setBusy('')
    if (!r.ok) { toast.error(r.error ?? 'Something went wrong. Please try again.'); return false }
    if (r.url) { window.location.href = r.url; return true }
    if (done) toast.success(done)
    void load()
    return true
  }

  return (
    <div className="mx-auto max-w-3xl space-y-5 p-4 sm:p-6 lg:p-8">
      <Back />
      <div>
        <h1 className="text-2xl font-bold text-gray-900">Online payments</h1>
        <p className="mt-0.5 text-sm text-gray-500">Ask clients for a deposit, or the full price, when they book online. We collect the money and pay it out to you.</p>
      </div>

      {s.paused_reason && <p className="rounded-lg bg-red-50 p-4 text-sm text-red-900">Online payments are stopped: {s.paused_reason}. Clients can still book, without a deposit. Please <Link href="/support" className="font-semibold underline">contact support</Link>.</p>}
      {s.currency_changed && <p className="rounded-lg bg-amber-50 p-4 text-sm text-amber-950">You changed your salon’s currency, so online payments need a new approval. Please <Link href="/support" className="font-semibold underline">contact support</Link>.</p>}

      {!s.approved && (
        <section className={card}>
          <h2 className="font-semibold text-gray-900">{waiting ? 'We’re checking your salon' : 'Start with online payments'}</h2>
          <p className="mt-1 text-sm text-gray-600">{waiting ? 'You’ll be able to switch deposits on here once your salon is approved. You can already choose the settings below.' : 'We look at every salon before it can take money online. That keeps your clients, and you, safe from fraud.'}</p>
          {!waiting && <Button className="mt-4" disabled={!!busy} onClick={() => void act('request', {}, 'Sent. We’ll be in touch.')}>{busy === 'request' && <Loader2 className="size-4 animate-spin" />} Ask to start</Button>}
        </section>
      )}

      <section className={card}>
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="font-semibold text-gray-900">Ask for a deposit</h2>
            <p className="mt-1 text-sm text-gray-500">A time is only booked once it’s paid. Bookings your team makes don’t need a deposit.</p>
          </div>
          <Switch checked={s.deposits_on} disabled={!s.approved || !!busy} aria-label="Ask for a deposit" onCheckedChange={(v) => void save({ deposits_on: v })} />
        </div>
        {!s.booking_on && s.approved && <p className="mt-3 text-sm text-amber-800">Online booking is off, so nobody can pay yet. <Link href="/settings/booking" className="font-semibold underline">Turn it on</Link></p>}
        <div className="mt-5 grid gap-4 sm:grid-cols-2">
          <div>
            <Label htmlFor="value">Deposit</Label>
            <div className="mt-1.5 flex gap-2">
              <Input id="value" inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value.replace(',', '.'))} className="w-28" />
              <select aria-label="Percent or fixed amount" value={s.deposit_kind} onChange={(e) => setS({ ...s, deposit_kind: e.target.value as 'percent' | 'fixed' })} className="h-9 flex-1 rounded-lg border border-gray-200 bg-white px-3 text-sm">
                <option value="percent">% of the price</option>
                <option value="fixed">{s.currency} per booking</option>
              </select>
            </div>
            <p className="mt-1.5 text-xs text-gray-500">{valid ? pays > 0 ? `For a booking of ${money(example)} the client pays ${money(pays)} now.` : 'Too little to charge online.' : 'Enter an amount above zero, up to 100%.'} Use 100% to take the full price.</p>
          </div>
          <div>
            <Label htmlFor="hours">Money back if they cancel</Label>
            <select id="hours" value={s.refund_hours} onChange={(e) => setS({ ...s, refund_hours: Number(e.target.value) })} className="mt-1.5 h-9 w-full rounded-lg border border-gray-200 bg-white px-3 text-sm">
              {[...new Set([0, 2, 4, 12, 24, 48, 72, 168, s.refund_hours])].sort((a, b) => a - b).map((h) => <option key={h} value={h}>{h === 0 ? 'Any time before the visit' : h < 48 ? `At least ${h} hours before` : `At least ${h / 24} days before`}</option>)}
            </select>
            <p className="mt-1.5 text-xs text-gray-500">Clients see this before they pay. {s.change_hours == null ? 'Clients can’t cancel online with your current booking settings, so you refund them yourself.' : 'The refund is sent by itself.'}</p>
          </div>
        </div>
        <Button className="mt-5" disabled={!!busy || !valid} onClick={() => void save()}>{busy === 'save' && <Loader2 className="size-4 animate-spin" />} Save</Button>
      </section>

      <section className={card}>
        <h2 className="font-semibold text-gray-900">Where we pay you</h2>
        <p className="mt-1 text-sm text-gray-500">Money can be paid out {s.hold_days} days after the visit, less our fee{s.fee_percent || s.fee_fixed ? ` of ${[s.fee_percent ? `${s.fee_percent}%` : '', s.fee_fixed ? money(s.fee_fixed) : ''].filter(Boolean).join(' + ')} per payment` : ''}. See what you’re owed under <Link href="/payments" className="font-semibold text-primary">Online payments</Link>.</p>
        <div className="mt-4 rounded-lg border border-gray-200 p-4">
          <div className="flex items-start gap-3">
            <CreditCard className="mt-0.5 size-5 shrink-0 text-gray-500" />
            <div className="min-w-0 flex-1 text-sm">
              <p className="font-semibold text-gray-900">Paid by Stripe</p>
              <p className="mt-0.5 text-gray-600">{s.stripe_ready ? 'Ready. Payouts go straight to the bank account you gave Stripe.' : 'Fill in Stripe’s short form once: who you are and your bank account. You don’t need a Stripe account.'}</p>
            </div>
            {s.stripe_ready ? <CheckCircle2 className="size-5 shrink-0 text-emerald-600" aria-label="Ready" /> : <Button size="sm" variant="outline" disabled={!s.approved || !!busy} onClick={() => void act('stripe_form')}>{busy === 'stripe_form' && <Loader2 className="size-4 animate-spin" />} {s.stripe_started ? 'Continue' : 'Open the form'}</Button>}
          </div>
        </div>
        <div className="mt-3 rounded-lg border border-gray-200 p-4">
          <div className="flex items-start gap-3">
            <Landmark className="mt-0.5 size-5 shrink-0 text-gray-500" />
            <div className="min-w-0 flex-1 text-sm">
              <p className="font-semibold text-gray-900">By bank transfer</p>
              <p className="mt-0.5 text-gray-600">{s.payout_details ? `${s.payout_details.name}, account ending in ${s.payout_details.account.slice(-4)}` : 'Give us the account to pay into.'}</p>
            </div>
            {!editBank && <Button size="sm" variant="outline" onClick={() => setEditBank(true)}>{s.payout_details ? 'Change' : 'Add'}</Button>}
          </div>
          {editBank && (
            <form className="mt-4 grid gap-3 sm:grid-cols-2" onSubmit={async (e) => { e.preventDefault(); if (await act('bank', bank, 'Bank details saved')) setEditBank(false) }}>
              {([['name', 'Name on the account', 'name'], ['account', 'IBAN or account number', 'off'], ['bank', 'Bank', 'off'], ['swift', 'BIC / SWIFT (optional)', 'off']] as const).map(([k, label, auto]) => (
                <div key={k}><Label htmlFor={k}>{label}</Label><Input id={k} className="mt-1.5" autoComplete={auto} value={bank[k]} onChange={(e) => setBank({ ...bank, [k]: e.target.value })} required={k === 'name' || k === 'account'} /></div>
              ))}
              <p className="text-xs text-gray-500 sm:col-span-2">For your safety, nothing is paid to a new account in the first 3 days, and you get an email about the change.</p>
              <div className="flex gap-2 sm:col-span-2"><Button type="submit" disabled={!!busy}>{busy === 'bank' && <Loader2 className="size-4 animate-spin" />} Save bank details</Button><Button type="button" variant="ghost" onClick={() => setEditBank(false)}>Cancel</Button></div>
            </form>
          )}
        </div>
      </section>

      <section className={card}>
        <h2 className="flex items-center gap-2 font-semibold text-gray-900"><ShieldCheck className="size-5 text-emerald-700" /> How you’re protected</h2>
        <ul className="mt-3 space-y-2 text-sm text-gray-600">
          <li>Card numbers go to Stripe only. They never reach SnipForce or your salon.</li>
          <li>We ask the client’s bank to confirm who is paying, where the card supports it.</li>
          <li>Repeated declined cards and many attempts are blocked. Payments that look risky are checked before they’re paid out.</li>
          <li>If a client’s bank takes a payment back, that amount comes off your next payout.</li>
          {s.approved && <li>Your limits: {money(s.max_payment)} per payment and {money(s.monthly_limit)} in 30 days. Need more? <Link href="/support" className="font-semibold text-primary">Ask us</Link></li>}
        </ul>
      </section>
    </div>
  )
}

function Back() {
  return <Link href="/settings" className="inline-flex items-center gap-1.5 text-sm text-gray-500 hover:text-gray-900"><ArrowLeft className="size-4" /> Settings</Link>
}
