'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { Loader2, Search, Undo2 } from 'lucide-react'
import { toast } from 'sonner'
import { PageLoader } from '@/components/brand/BrandLoader'
import { useUserContext } from '@/components/RoleContext'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Pagination } from '@/components/ui/pagination'
import type { PageSize } from '@/lib/pagination'
import { formatPrice } from '@/lib/booking'
import { createClient } from '@/lib/supabase/client'
import { cn } from '@/lib/utils'

type Row = { id: string; client: string | null; phone: string | null; services: string | null; amount: number; currency: string; total: number; fee: number | null; status: 'paid' | 'refunded' | 'disputed' | 'lost'; used: number; refunded: number; left: number
  paid_at: string; date: string | null; time: string | null; visit_status: string | null; decide: boolean; review: boolean; card: string | null; available_on: string | null; test: boolean; refund_status: string | null }
type Data = { rows: Row[]; total: number; can_refund: boolean; active: boolean; hold_days: number | null
  balances: { currency: string; balance: number; available: number; under_review: number }[] | null
  payouts: { id: string; amount: number; currency: string; method: 'bank' | 'stripe'; status: 'sending' | 'sent' | 'failed'; reference: string | null; created_at: string }[] | null }

const FILTERS = [['', 'All'], ['decide', 'To decide'], ['paid', 'Paid'], ['refunded', 'Refunded'], ['disputed', 'Disputed']] as const
const day = (iso: string) => new Date(iso.length === 10 ? iso + 'T12:00:00' : iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })

function state(r: Row): { text: string; tone: string } {
  if (r.status === 'lost') return { text: 'Lost to the client’s bank', tone: 'bg-red-50 text-red-800' }
  if (r.status === 'disputed') return { text: 'Disputed', tone: 'bg-red-50 text-red-800' }
  if (r.refund_status === 'queued' || r.refund_status === 'sending') return { text: 'Refund on its way', tone: 'bg-gray-100 text-gray-700' }
  if (r.status === 'refunded') return { text: 'Refunded', tone: 'bg-gray-100 text-gray-700' }
  if (r.decide) return { text: 'Cancelled: refund or keep', tone: 'bg-amber-50 text-amber-900' }
  if (r.used > 0) return { text: 'Used at checkout', tone: 'bg-emerald-50 text-emerald-800' }
  if (r.visit_status === 'no_show') return { text: 'Kept: didn’t come', tone: 'bg-emerald-50 text-emerald-800' }
  return { text: 'Paid', tone: 'bg-emerald-50 text-emerald-800' }
}

export default function PaymentsPage() {
  const { isOwner } = useUserContext()
  const [d, setD] = useState<Data | null>(null)
  const [error, setError] = useState('')
  const [filter, setFilter] = useState('')
  const [q, setQ] = useState('')
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [size, setSize] = useState<PageSize>(20)
  const [open, setOpen] = useState<Row | null>(null)

  useEffect(() => { const t = setTimeout(() => { setSearch(q); setPage(1) }, 350); return () => clearTimeout(t) }, [q])
  const load = useCallback(async () => {
    const { data, error: e } = await createClient().rpc('online_payments_list', { p: { status: filter, search, limit: size, offset: (page - 1) * size } })
    if (e) { setError(/could not find|does not exist/i.test(e.message) ? 'Online payments need the 31 Dec database update (20261231k_online_payments.sql).' : 'This page couldn’t be loaded. Please try again.'); return }
    setD(data as Data)
  }, [filter, search, page, size])
  useEffect(() => { void load() }, [load])

  if (error) return <div className="mx-auto max-w-7xl p-4 sm:p-6 lg:p-8"><p className="rounded-lg bg-white p-5 text-sm text-gray-600 ring-1 ring-gray-200">{error}</p></div>
  if (!d) return <PageLoader />
  const none = d.total === 0 && !filter && !search

  return (
    <div className="mx-auto max-w-7xl space-y-5 p-4 sm:p-6 lg:p-8">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Online payments</h1>
          <p className="mt-0.5 text-sm text-gray-500">Deposits and payments clients made when booking online</p>
        </div>
        {isOwner && <Link href="/settings/payments" className="inline-flex h-9 items-center rounded-lg border border-gray-200 bg-white px-4 text-sm font-medium text-gray-800 hover:bg-gray-50">Settings</Link>}
      </div>

      {d.balances?.map((b) => (
        <section key={b.currency} className="grid gap-4 rounded-lg bg-white p-5 ring-1 ring-gray-200 sm:grid-cols-3">
          <div><p className="text-sm text-gray-500">{b.balance < 0 ? 'To come off your next payouts' : 'We owe you'}</p><p className="mt-1 text-2xl font-semibold text-gray-900 tabular-nums">{formatPrice(Math.abs(Number(b.balance)), b.currency)}</p></div>
          <div><p className="text-sm text-gray-500">Ready to be paid out</p><p className="mt-1 text-2xl font-semibold text-gray-900 tabular-nums">{formatPrice(Math.max(0, Number(b.available)), b.currency)}</p></div>
          <p className="self-center text-sm text-gray-500">Money becomes ready {d.hold_days ?? 7} days after the visit.{Number(b.under_review) > 0 ? ` ${formatPrice(Number(b.under_review), b.currency)} is being checked first.` : ''}</p>
        </section>
      ))}

      {none ? (
        <section className="rounded-lg bg-white p-10 text-center ring-1 ring-gray-200">
          <p className="font-semibold text-gray-900">{d.active ? 'No online payments yet' : 'Take a deposit when clients book online'}</p>
          <p className="mx-auto mt-1 max-w-md text-sm text-gray-500">{d.active ? 'They show up here as soon as a client books and pays.' : 'Fewer no-shows, and the deposit comes off the bill at checkout by itself.'}</p>
          {!d.active && isOwner && <Link href="/settings/payments" className="mt-4 inline-flex h-9 items-center rounded-lg bg-primary px-4 text-sm font-medium text-white">Set up deposits</Link>}
        </section>
      ) : (
        <section className="overflow-hidden rounded-lg bg-white ring-1 ring-gray-200">
          <div className="flex flex-wrap items-center gap-2 border-b border-gray-100 p-3">
            {FILTERS.map(([k, label]) => <button key={k} type="button" aria-pressed={filter === k} onClick={() => { setFilter(k); setPage(1) }} className={cn('h-8 rounded-lg px-3 text-sm font-medium', filter === k ? 'bg-primary text-white' : 'text-gray-600 hover:bg-gray-100')}>{label}</button>)}
            <div className="relative ms-auto w-full sm:w-64"><Search className="absolute top-2.5 left-2.5 size-4 text-gray-400" /><Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Client name or phone" aria-label="Search payments" className="pl-8" /></div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-sm">
              <thead><tr className="border-b border-gray-100 text-left text-gray-500"><th className="px-4 py-2.5 font-medium">Client</th><th className="px-4 py-2.5 font-medium">Visit</th><th className="px-4 py-2.5 font-medium">Paid on</th><th className="px-4 py-2.5 text-right font-medium">Amount</th><th className="px-4 py-2.5 font-medium">Status</th><th className="px-4 py-2.5" /></tr></thead>
              <tbody className="divide-y divide-gray-100">
                {d.rows.map((r) => {
                  const st = state(r)
                  return (
                    <tr key={r.id}>
                      <td className="px-4 py-3"><p className="font-medium text-gray-900">{r.client ?? 'Client'}</p><p className="text-gray-500">{r.phone}</p></td>
                      <td className="px-4 py-3"><p className="text-gray-900">{r.date ? `${day(r.date)}, ${r.time}` : 'Deleted'}</p><p className="max-w-[220px] truncate text-gray-500">{r.services}</p></td>
                      <td className="px-4 py-3"><p className="text-gray-900">{day(r.paid_at)}</p><p className="text-gray-500">{r.card}</p></td>
                      <td className="px-4 py-3 text-right tabular-nums"><p className="font-medium text-gray-900">{formatPrice(Number(r.amount), r.currency)}</p>{Number(r.refunded) > 0 && r.status !== 'refunded' && <p className="text-gray-500">−{formatPrice(Number(r.refunded), r.currency)}</p>}</td>
                      <td className="px-4 py-3"><span className={cn('inline-block rounded-md px-2 py-0.5 text-xs font-medium', st.tone)}>{st.text}</span>{r.review && <p className="mt-1 text-xs text-gray-500">Being checked by SnipForce</p>}{r.test && <p className="mt-1 text-xs text-amber-800">Test payment</p>}</td>
                      <td className="px-4 py-3 text-right">{d.can_refund && r.left > 0 && <Button size="sm" variant="outline" onClick={() => setOpen(r)}><Undo2 className="size-3.5" /> Refund</Button>}</td>
                    </tr>
                  )
                })}
                {d.rows.length === 0 && <tr><td colSpan={6} className="px-4 py-10 text-center text-gray-500">Nothing here{search ? ` for “${search}”` : ''}.</td></tr>}
              </tbody>
            </table>
          </div>
          <Pagination className="px-4" page={page} size={size} total={d.total} onPage={setPage} onSize={(n) => { setSize(n); setPage(1) }} label="payments" />
        </section>
      )}

      {!!d.payouts?.length && (
        <section className="rounded-lg bg-white p-5 ring-1 ring-gray-200">
          <h2 className="font-semibold text-gray-900">Payouts to you</h2>
          <ul className="mt-2 divide-y divide-gray-100 text-sm">
            {d.payouts.map((p) => <li key={p.id} className="flex flex-wrap items-center justify-between gap-3 py-2.5"><span className="text-gray-600">{day(p.created_at)} · {p.method === 'stripe' ? 'Stripe' : 'Bank transfer'}{p.reference ? ` · ${p.reference}` : ''}</span><span className="font-medium text-gray-900 tabular-nums">{formatPrice(Number(p.amount), p.currency)}{p.status !== 'sent' && <span className={cn('ms-2 text-xs font-normal', p.status === 'failed' ? 'text-red-700' : 'text-gray-500')}>{p.status === 'failed' ? 'Didn’t go through' : 'On its way'}</span>}</span></li>)}
          </ul>
        </section>
      )}
      <RefundDialog key={open?.id ?? 'none'} row={open} onClose={() => setOpen(null)} onDone={() => { setOpen(null); void load() }} />
    </div>
  )
}

function RefundDialog({ row, onClose, onDone }: { row: Row | null; onClose: () => void; onDone: () => void }) {
  const [amount, setAmount] = useState(row ? String(row.left) : '')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  if (!row) return null
  const n = Number(amount.replace(',', '.'))
  const ok = n > 0 && n <= row.left && reason.trim().length >= 3
  async function send() {
    setBusy(true)
    const r = await fetch('/api/payments', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'refund', id: row!.id, amount: n, reason }) })
    const j = (await r.json().catch(() => ({}))) as { error?: string; sent?: boolean }
    setBusy(false)
    if (!r.ok) { toast.error(j.error ?? 'Something went wrong. Please try again.'); return }
    toast.success(j.sent ? 'Refund sent. The client’s bank shows it within 5 to 10 days.' : 'Refund saved. It goes out within a few minutes.')
    onDone()
  }
  return (
    <Dialog open onOpenChange={(v) => { if (!v && !busy) onClose() }}>
      <DialogContent>
        <DialogHeader><DialogTitle>Refund {row.client ?? 'the client'}</DialogTitle></DialogHeader>
        <p className="text-sm text-gray-600">The money goes back to the card they paid with. This doesn’t cancel the booking.</p>
        <div><Label htmlFor="amount">Amount in {row.currency} (up to {formatPrice(row.left, row.currency)})</Label><Input id="amount" inputMode="decimal" className="mt-1.5" value={amount} onChange={(e) => setAmount(e.target.value)} /></div>
        <div><Label htmlFor="reason">Reason</Label><Input id="reason" className="mt-1.5" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="For example: we had to cancel" /></div>
        <div className="flex justify-end gap-2"><Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button><Button onClick={() => void send()} disabled={!ok || busy}>{busy && <Loader2 className="size-4 animate-spin" />} Refund {ok ? formatPrice(n, row.currency) : ''}</Button></div>
      </DialogContent>
    </Dialog>
  )
}
