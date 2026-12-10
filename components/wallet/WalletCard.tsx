'use client'

import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { createClient } from '@/lib/supabase/client'
import { useUserContext } from '@/components/RoleContext'
import { useFeatures } from '@/lib/features'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { TopUpDialog } from '@/components/wallet/TopUpDialog'
import type { PayMethod } from '@/components/checkout/SplitPaymentDialog'
import { formatInvoiceNo, saleError } from '@/lib/checkout/sale'

type Entry = { id: string; kind: string; amount: number; balance_after: number; note: string | null; by: string | null; at: string; invoice_no: number | null }
type Wallet = { client_id: string | null; balance: number; history: Entry[] }

const KIND: Record<string, string> = {
  topup: 'Top-up', spend: 'Paid at checkout', refund: 'Refund back to wallet', change: 'Change kept', adjust: 'Adjustment', migrated: 'Moved from prepaid membership',
}

/** A client's wallet on their profile: balance, top up, adjust (owner/manager) and the full history. */
export function WalletCard({ phone, name, money, locale }: { phone: string; name: string; money: (n: number) => string; locale: string }) {
  const { ownerId, role, isOwner } = useUserContext()
  const { features } = useFeatures()
  const [w, setW] = useState<Wallet | null>(null)
  const [missing, setMissing] = useState(false)
  const [methods, setMethods] = useState<PayMethod[]>([])
  const [topUp, setTopUp] = useState(false)
  const [adjust, setAdjust] = useState(false)
  const [all, setAll] = useState(false)
  const canAdjust = isOwner || role === 'manager'

  const load = useCallback(async () => {
    const { data, error } = await createClient().rpc('client_wallet', { p_phone: phone })
    if (error) { setMissing(true); return }
    setW(data as Wallet)
  }, [phone])

  useEffect(() => {
    void load()
    if (!ownerId) return
    createClient().from('profiles').select('payment_methods').eq('id', ownerId).single().then(({ data }) => {
      const pm = (Array.isArray(data?.payment_methods) ? data.payment_methods : [{ value: 'cash', label: 'Cash', enabled: true }, { value: 'card', label: 'Card', enabled: true }]) as { value: string; label: string; enabled?: boolean; type?: string }[]
      setMethods(pm.filter((m) => m.enabled !== false).map((m) => ({ value: m.value, label: m.label, type: m.type })))
    })
  }, [load, ownerId])

  if (missing) return null // database not updated yet: nothing to show
  if (!w) return null
  // wallet switched off and nothing in it: stay out of the way (money owed is always shown)
  if (!features.wallet && Number(w.balance) === 0 && w.history.length === 0) return null

  const fmt = (iso: string) => new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }).format(new Date(iso))
  const list = all ? w.history : w.history.slice(0, 5)

  return (
    <div className="rounded-2xl bg-card p-4 shadow-sf-card ring-1 ring-[#e6e5ef] dark:ring-white/8">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-[15px] font-semibold text-gray-900">Wallet</p>
          <p className="mt-0.5 text-[12.5px] text-gray-500">Money this client keeps with you.</p>
        </div>
        <p className="text-xl font-bold tabular-nums text-gray-900" aria-label="Wallet balance">{money(Number(w.balance))}</p>
      </div>
      <div className="mt-3 flex gap-2">
        {features.wallet && <Button size="sm" onClick={() => setTopUp(true)}>Top up</Button>}
        {canAdjust && w.client_id && <Button size="sm" variant="outline" onClick={() => setAdjust(true)}>Adjust</Button>}
      </div>
      {w.history.length > 0 ? (
        <ul className="mt-3 divide-y divide-gray-100 text-[13px]">
          {list.map((e) => (
            <li key={e.id} className="flex items-start justify-between gap-3 py-2">
              <div className="min-w-0">
                <p className="text-gray-900">{KIND[e.kind] ?? e.kind}{e.invoice_no ? ` · ${formatInvoiceNo(e.invoice_no)}` : ''}</p>
                <p className="truncate text-[12px] text-gray-500">{fmt(e.at)}{e.by ? `, ${e.by}` : ''}{e.note ? `. ${e.note}` : ''}</p>
              </div>
              <div className="shrink-0 text-right">
                <p className={`whitespace-nowrap font-medium tabular-nums ${Number(e.amount) < 0 ? 'text-gray-900' : 'text-emerald-700'}`}>{Number(e.amount) > 0 ? '+' : '−'}{money(Math.abs(Number(e.amount)))}</p>
                <p className="text-[11.5px] text-gray-500 tabular-nums">{money(Number(e.balance_after))}</p>
              </div>
            </li>
          ))}
        </ul>
      ) : <p className="mt-3 text-[13px] text-gray-500">No wallet activity yet.</p>}
      {w.history.length > 5 && <button type="button" onClick={() => setAll(!all)} className="mt-1 text-[13px] font-medium text-primary hover:underline">{all ? 'Show less' : `Show all ${w.history.length}`}</button>}

      <TopUpDialog open={topUp} onOpenChange={setTopUp} clientPhone={phone} clientName={name} methods={methods} money={money} onDone={() => void load()} />
      {w.client_id && <AdjustDialog open={adjust} onOpenChange={setAdjust} clientId={w.client_id} balance={Number(w.balance)} money={money} onDone={() => void load()} />}
    </div>
  )
}

function AdjustDialog({ open, onOpenChange, clientId, balance, money, onDone }: {
  open: boolean; onOpenChange: (o: boolean) => void; clientId: string; balance: number; money: (n: number) => string; onDone: () => void
}) {
  const [dir, setDir] = useState<'add' | 'remove'>('add')
  const [amount, setAmount] = useState('')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => { if (open) { setDir('add'); setAmount(''); setReason('') } }, [open])
  const value = Math.round((parseFloat(amount) || 0) * 100) / 100
  const problem = value <= 0 ? 'Enter an amount' : dir === 'remove' && value > balance ? `The wallet only has ${money(balance)}` : reason.trim().length < 3 ? 'Add a reason' : null

  async function save(e: React.FormEvent) {
    e.preventDefault()
    if (problem) return
    setBusy(true)
    const { error } = await createClient().rpc('wallet_adjust', { p_client: clientId, p_amount: dir === 'add' ? value : -value, p_reason: reason.trim() })
    setBusy(false)
    if (error) { toast.error(saleError(error.message)); return }
    toast.success(dir === 'add' ? `${money(value)} added` : `${money(value)} removed`)
    onOpenChange(false); onDone()
  }

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!busy) onOpenChange(o) }}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Adjust wallet</DialogTitle>
          <DialogDescription>To correct a mistake. No money is taken or paid out; the reason is kept in the history. Balance now: {money(balance)}.</DialogDescription>
        </DialogHeader>
        <form onSubmit={save} className="space-y-3">
          <div role="radiogroup" aria-label="Add or remove" className="inline-flex rounded-lg border border-gray-200 p-0.5">
            {(['add', 'remove'] as const).map((d) => (
              <button key={d} type="button" role="radio" aria-checked={dir === d} onClick={() => setDir(d)}
                className={`h-8 rounded-md px-3 text-[13px] font-medium ${dir === d ? 'bg-[#1b1a3f] text-white' : 'text-gray-600 hover:bg-gray-100'}`}>{d === 'add' ? 'Add' : 'Remove'}</button>
            ))}
          </div>
          <div className="space-y-1.5"><Label htmlFor="wa-amount">Amount</Label><Input id="wa-amount" type="number" min="0" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} /></div>
          <div className="space-y-1.5"><Label htmlFor="wa-reason">Reason</Label><Input id="wa-reason" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} placeholder="E.g. top-up entered twice" /></div>
          {problem && value > 0 && <p className="text-sm text-amber-800">{problem}</p>}
          <Button type="submit" className="w-full" disabled={!!problem || busy}>{busy ? 'Saving…' : 'Save adjustment'}</Button>
        </form>
      </DialogContent>
    </Dialog>
  )
}
