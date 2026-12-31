'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { createClient } from '@/lib/supabase/client'
import { useFeatures } from '@/lib/features'
import { useUserContext } from '@/components/RoleContext'
import { can } from '@/lib/permissions'
import { useCurrency } from '@/hooks/useCurrency'
import { Button } from '@/components/ui/button'
import { Pagination, usePaged } from '@/components/ui/pagination'
import { Input } from '@/components/ui/input'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { SellGiftCardDialog } from '@/components/checkout/GiftCardDialogs'
import { Gift, Loader2, Plus, Search } from 'lucide-react'
import { useConfirm } from '@/components/ConfirmProvider'

type Card = { id: string; code: string; initial_amount: number; balance: number; status: 'active' | 'void'; recipient_name: string | null
  purchaser_name: string | null; purchaser_phone: string | null; expires_on: string | null; payment_method: string | null; created_at: string }
type Tx = { id: string; kind: 'issue' | 'redeem' | 'reverse' | 'void'; amount: number; walk_in_id: string | null; created_at: string }

const KIND: Record<Tx['kind'], string> = { issue: 'Sold', redeem: 'Used at checkout', reverse: 'Put back', void: 'Cancelled' }

export default function GiftCardsPage() {
  const askConfirm = useConfirm()
  const { ownerId, isOwner, role, permissions } = useUserContext()
  const { formatAmount } = useCurrency()
  const [cards, setCards] = useState<Card[] | null>(null)
  const [missing, setMissing] = useState(false)
  const { features } = useFeatures()
  const [q, setQ] = useState('')
  const [filter, setFilter] = useState<'open' | 'all'>('open')
  const [sellOpen, setSellOpen] = useState(false)
  const [saleTaxPct, setSaleTaxPct] = useState(0)
  const [taxInclusive, setTaxInclusive] = useState(false)
  const [methods, setMethods] = useState<{ value: string; label: string }[]>([{ value: 'cash', label: 'Cash' }, { value: 'card', label: 'Card' }])
  const [open, setOpen] = useState<Card | null>(null)
  const [history, setHistory] = useState<Tx[] | null>(null)
  const canVoid = can({ isOwner, role, permissions }, 'gift_cards_manage')

  const load = useCallback(async () => {
    if (!ownerId) return
    const sb = createClient()
    const [c, p] = await Promise.all([
      sb.from('gift_cards').select('id, code, initial_amount, balance, status, recipient_name, purchaser_name, purchaser_phone, expires_on, payment_method, created_at')
        .eq('owner_id', ownerId).order('created_at', { ascending: false }).limit(1000),
      sb.from('profiles').select('payment_methods').eq('id', ownerId).single(),
    ])
    if (c.error) { setMissing(true); setCards([]); return }
    setCards((c.data ?? []).map((x) => ({ ...x, initial_amount: Number(x.initial_amount), balance: Number(x.balance) })) as Card[])
    const pm = (p.data?.payment_methods ?? []) as { value: string; label: string; enabled?: boolean }[]
    if (Array.isArray(pm) && pm.length) setMethods(pm.filter((m) => m.enabled !== false).map((m) => ({ value: m.value, label: m.label })))
    // tax on gift cards when sold (setting from 6 Dec 2026; older databases just skip it)
    const t = await sb.from('profiles').select('tax_percentage, gift_card_tax_at_sale').eq('id', ownerId).single()
    setSaleTaxPct(!t.error && t.data?.gift_card_tax_at_sale ? Number(t.data.tax_percentage ?? 0) : 0)
    const m = await sb.from('profiles').select('tax_inclusive, tax_number').eq('id', ownerId).single()
    setTaxInclusive(!m.error && !!m.data?.tax_inclusive)
  }, [ownerId])
  useEffect(() => { void load() }, [load])

  useEffect(() => {
    if (!open) { setHistory(null); return }
    createClient().from('gift_card_transactions').select('id, kind, amount, walk_in_id, created_at').eq('card_id', open.id).order('created_at')
      .then(({ data }) => setHistory(((data ?? []) as Tx[]).map((t) => ({ ...t, amount: Number(t.amount) }))))
  }, [open])

  const today = new Date().toISOString().slice(0, 10)
  const shown = useMemo(() => (cards ?? []).filter((c) => {
    if (filter === 'open' && (c.status !== 'active' || c.balance <= 0)) return false
    const s = q.trim().toLowerCase()
    return !s || c.code.toLowerCase().includes(s) || (c.recipient_name ?? '').toLowerCase().includes(s) || (c.purchaser_name ?? '').toLowerCase().includes(s)
      || (c.purchaser_phone ?? '').replace(/\D/g, '').includes(s.replace(/\D/g, '') || '§')
  }), [cards, q, filter])
  const paged = usePaged(shown, 'gift-cards', [q, filter])
  const owed = (cards ?? []).filter((c) => c.status === 'active' && !(c.expires_on && c.expires_on < today)).reduce((a, c) => a + c.balance, 0)
  const sold = (cards ?? []).reduce((a, c) => a + c.initial_amount, 0)

  async function voidCard(c: Card) {
    if (!(await askConfirm({ title: `Cancel gift card ${c.code}?`, body: `Its ${formatAmount(c.balance)} balance can no longer be used. Refund the buyer separately if needed.`, confirmLabel: 'Cancel card', cancelLabel: 'Keep card', danger: true }))) return
    const { error } = await createClient().rpc('gift_card_void', { p_card: c.id })
    if (error) { toast.error(error.message.includes('NOT_ALLOWED') ? 'Only owners and managers can cancel gift cards' : error.message); return }
    toast.success('Gift card cancelled'); setOpen(null); void load()
  }

  return (
    <div className="mx-auto max-w-5xl space-y-5 p-4 md:p-6 lg:p-8">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold text-gray-900"><Gift className="h-5 w-5 text-primary" /> Gift cards</h1>
          <p className="mt-1 text-sm text-gray-500">Sell cards at the front desk and take them as payment at checkout. Unspent balances are money you owe clients, not sales yet.</p>
        </div>
        <Button onClick={() => setSellOpen(true)} disabled={missing || !features.gift_cards} className="gap-2"><Plus className="h-4 w-4" /> Sell gift card</Button>
      </div>

      {!features.gift_cards && <div className="rounded-xl border border-gray-200 bg-gray-50 px-4 py-3 text-sm text-gray-700">Gift cards are switched off in Settings → Features. Existing cards and balances are still shown here; new cards can’t be sold or used at checkout until you switch them back on.</div>}
      {missing && <div className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">Run the 4 Dec database update in Supabase to use gift cards.</div>}

      <div className="grid gap-3 sm:grid-cols-3">
        {[['Balance still owed', formatAmount(owed)], ['Sold in total', formatAmount(sold)], ['Cards with balance', String((cards ?? []).filter((c) => c.status === 'active' && c.balance > 0).length)]].map(([l, v]) => (
          <div key={l} className="rounded-2xl bg-card p-4 shadow-sf-card ring-1 ring-[#e6e5ef] dark:ring-white/8">
            <p className="text-[11.5px] font-semibold uppercase tracking-[0.05em] text-gray-500">{l}</p>
            <p className="mt-1 text-xl font-bold text-gray-900">{v}</p>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[220px] flex-1">
          <Search className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search code, name or phone" className="h-9 pl-8" />
        </div>
        <div className="inline-flex rounded-lg bg-gray-100 p-0.5 dark:bg-white/5">
          {([['open', 'With balance'], ['all', 'All']] as const).map(([k, l]) => (
            <button key={k} type="button" onClick={() => setFilter(k)} className={`rounded-md px-3 py-1 text-[13px] font-medium ${filter === k ? 'bg-white text-gray-900 shadow-sm dark:bg-white/15' : 'text-gray-500'}`}>{l}</button>
          ))}
        </div>
      </div>

      {cards === null ? <div className="flex h-40 items-center justify-center"><Loader2 className="h-5 w-5 animate-spin text-primary" /></div>
        : shown.length === 0 ? <p className="rounded-2xl border border-dashed border-gray-200 p-10 text-center text-sm text-gray-500">{cards.length ? 'No gift cards match.' : 'No gift cards yet. Sell one from here or from Checkout.'}</p>
        : (
          <div className="overflow-x-auto rounded-2xl border border-gray-100 bg-card">
            <table className="w-full min-w-[640px] text-sm">
              <thead><tr className="border-b border-gray-100 text-left text-xs text-gray-500">
                <th className="px-4 py-2.5 font-medium">Code</th><th className="px-2 py-2.5 font-medium">For</th><th className="px-2 py-2.5 font-medium">Bought by</th>
                <th className="px-2 py-2.5 font-medium">Sold</th><th className="px-2 py-2.5 text-right font-medium">Value</th><th className="px-4 py-2.5 text-right font-medium">Balance</th>
              </tr></thead>
              <tbody>
                {paged.rows.map((c) => {
                  const expired = !!c.expires_on && c.expires_on < today
                  return (
                    <tr key={c.id} onClick={() => setOpen(c)} className="cursor-pointer border-b border-gray-50 last:border-0 hover:bg-gray-50/60">
                      <td className="px-4 py-2.5 font-mono font-semibold text-gray-900">{c.code}
                        {c.status === 'void' ? <span className="ml-2 rounded-full bg-gray-100 px-2 py-0.5 font-sans text-[11px] font-medium text-gray-500">Cancelled</span>
                          : expired ? <span className="ml-2 rounded-full bg-amber-50 px-2 py-0.5 font-sans text-[11px] font-medium text-amber-700">Expired</span> : null}</td>
                      <td className="px-2 py-2.5 text-gray-700">{c.recipient_name ?? '—'}</td>
                      <td className="px-2 py-2.5 text-gray-700">{c.purchaser_name ?? c.purchaser_phone ?? '—'}</td>
                      <td className="px-2 py-2.5 text-gray-500">{new Date(c.created_at).toLocaleDateString()}</td>
                      <td className="px-2 py-2.5 text-right tabular-nums text-gray-600">{formatAmount(c.initial_amount)}</td>
                      <td className="px-4 py-2.5 text-right font-semibold tabular-nums text-gray-900">{formatAmount(c.balance)}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
            <div className="border-t border-gray-100 px-3">
              <Pagination page={paged.page} size={paged.size} total={paged.total} onPage={paged.setPage} onSize={paged.setSize} label="gift cards" />
            </div>
          </div>
        )}

      <SellGiftCardDialog open={sellOpen} onOpenChange={setSellOpen} methods={methods} branchId={null} money={formatAmount} onSold={load} saleTaxPct={saleTaxPct} taxInclusive={taxInclusive} />

      <Dialog open={!!open} onOpenChange={(o) => { if (!o) setOpen(null) }}>
        <DialogContent className="sm:max-w-md">
          {open && (
            <>
              <DialogHeader><DialogTitle className="font-mono">{open.code}</DialogTitle></DialogHeader>
              <div className="grid grid-cols-2 gap-2 text-sm">
                <p className="text-gray-500">Balance</p><p className="text-right font-semibold">{formatAmount(open.balance)}</p>
                <p className="text-gray-500">Value when sold</p><p className="text-right">{formatAmount(open.initial_amount)}</p>
                {open.expires_on && <><p className="text-gray-500">Expires</p><p className="text-right">{open.expires_on}</p></>}
                {open.payment_method && <><p className="text-gray-500">Paid by</p><p className="text-right capitalize">{open.payment_method.replace(/_/g, ' ')}</p></>}
              </div>
              <div className="mt-2 space-y-1.5">
                <p className="text-xs font-semibold uppercase tracking-[0.05em] text-gray-500">History</p>
                {history === null ? <Loader2 className="h-4 w-4 animate-spin text-gray-400" /> : history.map((t) => (
                  <div key={t.id} className="flex justify-between text-sm">
                    <span className="text-gray-700">{KIND[t.kind]} <span className="text-gray-400">· {new Date(t.created_at).toLocaleString()}</span></span>
                    <span className={`tabular-nums ${t.amount < 0 ? 'text-gray-700' : 'text-emerald-700'}`}>{t.amount < 0 ? '−' : '+'}{formatAmount(Math.abs(t.amount))}</span>
                  </div>
                ))}
              </div>
              {canVoid && open.status === 'active' && (
                <Button variant="outline" onClick={() => voidCard(open)} className="mt-3 text-red-600 hover:bg-red-50">Cancel this gift card</Button>
              )}
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
}
