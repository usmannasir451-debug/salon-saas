'use client'

import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { AlertTriangle, Loader2 } from 'lucide-react'
import { cn } from '@/lib/utils'
import { formatPrice } from '@/lib/booking'
import { clearReview, loadPayments, paySalon, repeatPayout, saveSalonPayments, type AdminPayments } from './payment-actions'

type Salon = AdminPayments['salons'][number]
const day = (d: string | null) => (d ? new Date(d).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '—')
const money = (n: number, c: string) => formatPrice(Number(n), c)
const box = 'rounded-xl border border-sf-line bg-white'
const field = 'mt-1 h-9 w-full rounded-lg border border-sf-line px-3 text-sm text-sf-ink'
const btn = 'inline-flex h-9 items-center justify-center gap-2 rounded-lg px-4 text-sm font-semibold disabled:opacity-50'

export function PaymentsTab() {
  const [d, setD] = useState<AdminPayments | null>(null)
  const [error, setError] = useState('')
  const [open, setOpen] = useState<string | null>(null)
  const [busy, setBusy] = useState('')
  const load = useCallback(async () => {
    const r = await loadPayments().catch(() => ({ error: 'Couldn’t load payments. Please try again.' }))
    if ('error' in r) setError(r.error); else setD(r)
  }, [])
  useEffect(() => { void load() }, [load])

  async function run(key: string, job: () => Promise<{ success?: boolean; error?: string }>, done: string) {
    setBusy(key)
    const r = await job().catch(() => ({ error: 'Something went wrong. Please try again.' }) as { success?: boolean; error?: string })
    setBusy('')
    if (r.error) toast.error(r.error); else toast.success(done)
    void load()
    return !r.error
  }

  if (error) return <p className="text-sm text-red-700">{error}</p>
  if (!d) return <Loader2 className="h-5 w-5 animate-spin text-sf-muted" />
  if (d.missing) return <p className="text-sm text-sf-muted">Run the 31 Dec database update (20261231k_online_payments.sql) first.</p>

  // everything owed, per currency
  const owed = new Map<string, { balance: number; available: number }>()
  for (const s of d.salons) for (const b of s.balances) { const x = owed.get(b.currency) ?? { balance: 0, available: 0 }; x.balance += Number(b.balance); x.available += Math.max(0, Number(b.available)); owed.set(b.currency, x) }
  const waiting = d.salons.filter((s) => s.requested_at && !s.approved).length

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl font-bold text-sf-ink">Online payments</h1>
        <p className="mt-1 text-sm text-sf-muted">Clients pay into your Stripe account. Approve salons here, check risky payments, and pay salons what you owe them.</p>
      </div>
      {!d.configured && <Notice>Stripe isn’t set up on this server. Add STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET (SETUP.md §43) before you approve a salon.</Notice>}
      {d.configured && !d.live && <Notice>You’re using Stripe’s test mode. Test payments don’t count towards what you owe.</Notice>}
      {waiting > 0 && <Notice>{waiting === 1 ? '1 salon is' : `${waiting} salons are`} waiting for your approval.</Notice>}

      {owed.size > 0 && (
        <div className="grid gap-3 sm:grid-cols-3">
          {[...owed].map(([c, x]) => <div key={c} className={cn(box, 'p-4')}><p className="text-xs font-medium text-sf-muted">Owed to salons in {c}</p><p className="mt-1 font-display text-2xl font-bold text-sf-ink tabular-nums">{money(x.balance, c)}</p><p className="mt-0.5 text-xs text-sf-muted">{money(x.available, c)} can be paid out now. Keep this money in your account.</p></div>)}
        </div>
      )}

      {d.review.length > 0 && (
        <section className={box}>
          <h2 className="border-b border-sf-line px-4 py-3 text-sm font-semibold text-sf-ink">To check ({d.review.length})</h2>
          <ul className="divide-y divide-sf-line text-sm">
            {d.review.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                <div className="min-w-0"><p className="font-medium text-sf-ink">{money(r.amount, r.currency)} · {r.client} at {r.salon}</p>
                  <p className="text-sf-muted">{r.status === 'disputed' ? 'Disputed by the client: answer it in Stripe. ' : ''}{r.reason ?? ''}{r.reason ? '. ' : ''}{day(r.paid_at)}, {r.card}{r.email ? `, ${r.email}` : ''}</p>
                  <p className="text-xs text-sf-muted select-all">{r.intent}</p></div>
                {r.reason && <button disabled={!!busy} onClick={() => run(r.id, () => clearReview(r.id), 'Marked as fine')} className={cn(btn, 'border border-sf-line text-sf-ink hover:bg-sf-soft')}>{busy === r.id && <Loader2 className="h-4 w-4 animate-spin" />} It’s fine</button>}
              </li>
            ))}
          </ul>
        </section>
      )}

      {d.refunds.length > 0 && (
        <section className={box}>
          <h2 className="border-b border-sf-line px-4 py-3 text-sm font-semibold text-sf-ink">Refunds that didn’t go through</h2>
          <ul className="divide-y divide-sf-line text-sm">
            {d.refunds.map((r) => <li key={r.id} className="px-4 py-3"><p className="font-medium text-sf-ink">{money(r.amount, r.currency)} · {r.salon}, {day(r.created_at)}</p><p className="text-sf-muted">{r.status === 'stuck' ? 'Stripe never answered. Check in Stripe whether this payment was refunded, and refund it there if not.' : `Refused: ${r.error ?? 'no reason given'}. The money is back in the salon’s balance.`} <span className="select-all">{r.intent}</span></p></li>)}
          </ul>
        </section>
      )}

      <section className={box}>
        <h2 className="border-b border-sf-line px-4 py-3 text-sm font-semibold text-sf-ink">Salons</h2>
        {d.salons.length === 0 && <p className="px-4 py-8 text-center text-sm text-sf-muted">No salon has asked for online payments yet.</p>}
        <ul className="divide-y divide-sf-line">
          {d.salons.map((s) => (
            <li key={s.owner_id}>
              <button onClick={() => setOpen(open === s.owner_id ? null : s.owner_id)} aria-expanded={open === s.owner_id} className="flex w-full flex-wrap items-center justify-between gap-3 px-4 py-3 text-left text-sm hover:bg-sf-soft">
                <span><span className="font-medium text-sf-ink">{s.name}</span><span className="block text-sf-muted">{[s.country, s.email, `since ${day(s.joined)}`].filter(Boolean).join(' · ')}</span></span>
                <span className="flex items-center gap-4">
                  <span className="text-right text-sf-muted">{s.balances.map((b) => <span key={b.currency} className="block tabular-nums">{money(b.balance, b.currency)} owed</span>)}</span>
                  <span className={cn('rounded-md px-2 py-0.5 text-xs font-medium', s.paused_reason ? 'bg-red-50 text-red-800' : s.approved ? 'bg-emerald-50 text-emerald-800' : s.requested_at ? 'bg-amber-50 text-amber-900' : 'bg-gray-100 text-gray-700')}>{s.paused_reason ? 'Stopped' : s.approved ? (s.deposits_on ? 'Active' : 'Approved') : s.requested_at ? 'Asks to start' : 'Not approved'}</span>
                </span>
              </button>
              {open === s.owner_id && <SalonPanel s={s} configured={d.configured} busy={busy} run={run} />}
            </li>
          ))}
        </ul>
      </section>

      {d.payouts.length > 0 && (
        <section className={box}>
          <h2 className="border-b border-sf-line px-4 py-3 text-sm font-semibold text-sf-ink">Payouts</h2>
          <ul className="divide-y divide-sf-line text-sm">
            {d.payouts.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                <span><span className="font-medium text-sf-ink">{p.salon}</span><span className="block text-sf-muted">{day(p.created_at)} · {p.method === 'stripe' ? 'Stripe' : 'Bank transfer'}{p.reference ? ` · ${p.reference}` : ''} · {p.by}{p.error ? ` · ${p.error}` : ''}</span></span>
                <span className="flex items-center gap-3"><span className="font-medium text-sf-ink tabular-nums">{money(p.amount, p.currency)}</span>
                  {p.status === 'sending' && <button disabled={!!busy} onClick={() => run(p.id, () => repeatPayout(p.id), 'Payout sent')} className={cn(btn, 'border border-sf-line text-sf-ink hover:bg-sf-soft')}>Check again</button>}
                  {p.status === 'failed' && <span className="text-xs text-red-700">Didn’t go through</span>}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}

const Notice = ({ children }: { children: React.ReactNode }) => <p className="flex items-start gap-2 rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-950"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> <span>{children}</span></p>

function SalonPanel({ s, configured, busy, run }: { s: Salon; configured: boolean; busy: string; run: (key: string, job: () => Promise<{ success?: boolean; error?: string }>, done: string) => Promise<boolean> }) {
  const [f, setF] = useState({ max_payment: String(s.max_payment || ''), monthly_limit: String(s.monthly_limit || ''), fee_percent: String(s.fee_percent), fee_fixed: String(s.fee_fixed), hold_days: String(s.hold_days), paused_reason: s.paused_reason ?? '' })
  const bal = s.balances.find((b) => Number(b.available) > 0)
  const [amount, setAmount] = useState(bal ? String(Number(bal.available)) : '')
  const [reference, setReference] = useState('')
  const n = (v: string) => Number(v.replace(',', '.'))
  const save = (approved: boolean) => run(`save-${s.owner_id}`, () => saveSalonPayments(s.owner_id, { approved, max_payment: n(f.max_payment), monthly_limit: n(f.monthly_limit), fee_percent: n(f.fee_percent), fee_fixed: n(f.fee_fixed), hold_days: n(f.hold_days), paused_reason: f.paused_reason }), approved ? (s.approved ? 'Saved' : 'Salon approved') : 'Online payments are off for this salon')
  const input = (k: keyof typeof f, label: string, hint?: string) => <label className="text-xs text-sf-muted">{label}<input inputMode="decimal" value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} className={field} />{hint && <span className="mt-1 block">{hint}</span>}</label>
  const p = s.payout_details
  return (
    <div className="space-y-5 border-t border-sf-line bg-sf-soft/40 px-4 py-4 text-sm">
      {!s.approved && <p className="text-sf-ink-2">Before you approve: call the salon on a number you find yourself, look at its website or social pages, and check that the business and the bank account belong together. A fake salon taking payments from stolen cards is the biggest risk you run.</p>}
      {s.approved && s.approved_currency !== s.currency && <Notice>This salon changed its currency from {s.approved_currency} to {s.currency}. Payments are off until you set the limits again and save.</Notice>}
      <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {input('max_payment', `Highest payment (${s.currency})`)}{input('monthly_limit', `Limit in 30 days (${s.currency})`, `${money(s.taken_30d, s.currency)} taken so far`)}
        {input('fee_percent', 'Your fee in %', 'Cover at least Stripe’s fee')}{input('fee_fixed', `Plus per payment (${s.currency})`)}{input('hold_days', 'Pay out days after visit')}
      </div>
      {s.approved && <label className="block text-xs text-sf-muted">Stop payments: reason the salon sees (empty = running)<input value={f.paused_reason} onChange={(e) => setF({ ...f, paused_reason: e.target.value })} className={field} /></label>}
      <div className="flex flex-wrap gap-2">
        <button disabled={!!busy || (!s.approved && !configured)} onClick={() => void save(true)} className={cn(btn, 'bg-sf-blue text-white')}>{busy === `save-${s.owner_id}` && <Loader2 className="h-4 w-4 animate-spin" />} {s.approved ? 'Save' : 'Approve'}</button>
        {s.approved && <button disabled={!!busy} onClick={() => void save(false)} className={cn(btn, 'border border-sf-line bg-white text-red-700')}>Take approval back</button>}
      </div>

      <div className="rounded-lg border border-sf-line bg-white p-4">
        <p className="font-semibold text-sf-ink">Pay this salon</p>
        {bal ? (
          <>
            <p className="mt-1 text-sf-muted">{money(bal.available, bal.currency)} is ready{Number(bal.balance) > Number(bal.available) ? `, ${money(Number(bal.balance) - Number(bal.available), bal.currency)} is still waiting` : ''}.</p>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <label className="text-xs text-sf-muted">Amount ({bal.currency})<input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} className={field} /></label>
              <label className="text-xs text-sf-muted">Reference of your bank transfer<input value={reference} onChange={(e) => setReference(e.target.value)} className={field} /></label>
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              <button disabled={!!busy || !s.stripe_ready} onClick={() => void run(`pay-${s.owner_id}`, () => paySalon(s.owner_id, n(amount), bal.currency, 'stripe', ''), 'Payout sent')} className={cn(btn, 'bg-sf-blue text-white')}>Pay with Stripe</button>
              <button disabled={!!busy || !p || !reference.trim()} onClick={() => void run(`pay-${s.owner_id}`, () => paySalon(s.owner_id, n(amount), bal.currency, 'bank', reference), 'Payout noted')} className={cn(btn, 'border border-sf-line text-sf-ink')}>I’ve paid by bank transfer</button>
            </div>
          </>
        ) : <p className="mt-1 text-sf-muted">Nothing is ready to be paid out.</p>}
        <p className="mt-3 text-sf-muted">{s.stripe_ready ? 'Stripe has checked this salon and can pay it.' : s.stripe_account_id ? 'The salon hasn’t finished Stripe’s form.' : 'The salon hasn’t opened Stripe’s form yet.'}</p>
        {p && <p className="mt-1 text-sf-muted">Bank: <span className="text-sf-ink select-all">{p.name}, {p.account}</span>{p.swift ? `, ${p.swift}` : ''}{p.bank ? ` (${p.bank})` : ''}. Changed {day(s.payout_changed_at)}.</p>}
      </div>
    </div>
  )
}
