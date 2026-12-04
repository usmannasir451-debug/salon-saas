'use client'

import { useState } from 'react'
import { toast } from 'sonner'
import { createClient } from '@/lib/supabase/client'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Copy, Gift, Loader2, Search } from 'lucide-react'

export type AppliedGiftCard = { code: string; amount: number; balance: number }

const GC_ERRORS: Record<string, string> = {
  CARD_NOT_FOUND: 'No gift card with that code',
  CARD_VOID: 'This gift card has been cancelled',
  CARD_EXPIRED: 'This gift card has expired',
  INSUFFICIENT_BALANCE: 'Not enough balance on the card',
  CODE_TAKEN: 'That code is already used — leave it blank for an automatic one',
  INVALID_CODE: 'Codes use letters, numbers and dashes (4–24)',
  INVALID_AMOUNT: 'Enter an amount',
  NOT_ALLOWED: 'You don’t have permission to use gift cards',
}
export function giftCardError(message: string): string {
  const code = Object.keys(GC_ERRORS).find((k) => message.includes(k))
  return code ? GC_ERRORS[code] : /gift_card/.test(message) ? 'Run the 4 Dec database update to use gift cards.' : message
}

/** Look a card up and choose how much of the bill it pays. Money is only taken when the sale completes. */
export function RedeemGiftCardDialog({ open, onOpenChange, due, money, onApply }: {
  open: boolean; onOpenChange: (o: boolean) => void; due: number; money: (n: number) => string; onApply: (g: AppliedGiftCard) => void
}) {
  const [code, setCode] = useState('')
  const [card, setCard] = useState<{ code: string; balance: number; expired: boolean; status: string; recipient_name: string | null } | null>(null)
  const [amount, setAmount] = useState('')
  const [busy, setBusy] = useState(false)

  async function lookup() {
    if (!code.trim()) return
    setBusy(true)
    const { data, error } = await createClient().rpc('gift_card_lookup', { p_code: code })
    setBusy(false)
    if (error) { toast.error(giftCardError(error.message)); return }
    if (!data) { toast.error(GC_ERRORS.CARD_NOT_FOUND); setCard(null); return }
    const c = data as { code: string; balance: number; expired: boolean; status: string; recipient_name: string | null }
    setCard({ ...c, balance: Number(c.balance) })
    setAmount(String(Math.min(Number(c.balance), due)))
  }

  function apply() {
    if (!card) return
    const a = Math.round(Number(amount) * 100) / 100
    if (!(a > 0)) { toast.error('Enter an amount'); return }
    if (a > card.balance) { toast.error(GC_ERRORS.INSUFFICIENT_BALANCE); return }
    if (a > due) { toast.error(`The bill is only ${money(due)}`); return }
    onApply({ code: card.code, amount: a, balance: card.balance })
    onOpenChange(false); setCode(''); setCard(null); setAmount('')
  }

  const usable = card && card.status === 'active' && !card.expired && card.balance > 0
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader><DialogTitle className="flex items-center gap-2"><Gift className="size-4 text-primary" /> Pay with a gift card</DialogTitle></DialogHeader>
        <div className="flex gap-2">
          <Input autoFocus value={code} onChange={(e) => { setCode(e.target.value.toUpperCase()); setCard(null) }} placeholder="Gift card code" className="h-10 font-mono uppercase"
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void lookup() } }} />
          <Button type="button" variant="outline" onClick={lookup} disabled={busy || !code.trim()} className="h-10 gap-1">{busy ? <Loader2 className="size-4 animate-spin" /> : <Search className="size-4" />} Check</Button>
        </div>
        {card && (
          <div className="rounded-lg border border-gray-200 p-3 text-sm">
            <div className="flex justify-between"><span className="text-gray-500">Balance</span><span className="font-semibold">{money(card.balance)}</span></div>
            {card.recipient_name && <div className="flex justify-between"><span className="text-gray-500">For</span><span>{card.recipient_name}</span></div>}
            {!usable && <p className="mt-2 text-red-600">{card.status !== 'active' ? GC_ERRORS.CARD_VOID : card.expired ? GC_ERRORS.CARD_EXPIRED : 'No balance left'}</p>}
            {usable && (
              <div className="mt-3 space-y-1">
                <Label htmlFor="gc-amt" className="text-xs">Use on this bill (up to {money(Math.min(card.balance, due))})</Label>
                <Input id="gc-amt" type="number" min="0" step="any" value={amount} onChange={(e) => setAmount(e.target.value)} className="h-9" />
              </div>
            )}
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={apply} disabled={!usable}>Apply</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** Sell a new gift card. The money taken is not revenue until the card is spent. */
export function SellGiftCardDialog({ open, onOpenChange, methods, branchId, money, defaults, onSold }: {
  open: boolean; onOpenChange: (o: boolean) => void; methods: { value: string; label: string }[]; branchId: string | null
  money: (n: number) => string; defaults?: { name?: string; phone?: string }; onSold?: () => void
}) {
  const [f, setF] = useState({ amount: '', method: '', recipient: '', buyer: '', phone: '', code: '', expires: '', note: '' })
  const [busy, setBusy] = useState(false)
  const [sold, setSold] = useState<{ code: string; amount: number } | null>(null)
  const method = f.method || methods[0]?.value || 'cash'

  async function sell() {
    const amount = Number(f.amount)
    if (!(amount > 0)) { toast.error('Enter the gift card amount'); return }
    setBusy(true)
    const { data, error } = await createClient().rpc('gift_card_issue', {
      p_amount: amount, p_code: f.code.trim() || null, p_payment_method: method,
      p_purchaser_name: f.buyer || defaults?.name || null, p_purchaser_phone: f.phone || defaults?.phone || null,
      p_recipient_name: f.recipient || null, p_recipient_phone: null, p_note: f.note || null,
      p_expires_on: f.expires || null, p_branch_id: branchId || null,
    })
    setBusy(false)
    if (error) { toast.error(giftCardError(error.message)); return }
    const card = data as { code: string; initial_amount: number }
    setSold({ code: card.code, amount: Number(card.initial_amount) })
    onSold?.()
  }

  function close(o: boolean) {
    onOpenChange(o)
    if (!o) { setSold(null); setF({ amount: '', method: '', recipient: '', buyer: '', phone: '', code: '', expires: '', note: '' }) }
  }

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle className="flex items-center gap-2"><Gift className="size-4 text-primary" /> Sell a gift card</DialogTitle></DialogHeader>
        {sold ? (
          <div className="space-y-3 text-center">
            <p className="text-sm text-gray-500">Gift card worth {money(sold.amount)} — give the client this code:</p>
            <p className="rounded-xl border-2 border-dashed border-primary/40 bg-primary/5 py-4 font-mono text-2xl font-bold tracking-widest text-gray-900">{sold.code}</p>
            <Button variant="outline" size="sm" className="gap-1.5" onClick={() => { void navigator.clipboard?.writeText(sold.code); toast.success('Code copied') }}><Copy className="size-3.5" /> Copy code</Button>
            <DialogFooter><Button onClick={() => close(false)}>Done</Button></DialogFooter>
          </div>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1"><Label htmlFor="gc-a">Amount</Label><Input id="gc-a" type="number" min="1" step="any" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} className="h-9" /></div>
              <div className="space-y-1"><Label htmlFor="gc-m">Paid by</Label>
                <select id="gc-m" value={method} onChange={(e) => setF({ ...f, method: e.target.value })} className="h-9 w-full rounded-md border border-input bg-transparent px-2 text-sm">
                  {methods.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
                </select></div>
              <div className="space-y-1"><Label htmlFor="gc-r">For (recipient)</Label><Input id="gc-r" value={f.recipient} maxLength={120} onChange={(e) => setF({ ...f, recipient: e.target.value })} className="h-9" placeholder="Optional" /></div>
              <div className="space-y-1"><Label htmlFor="gc-b">Bought by</Label><Input id="gc-b" value={f.buyer} maxLength={120} onChange={(e) => setF({ ...f, buyer: e.target.value })} className="h-9" placeholder={defaults?.name || 'Optional'} /></div>
              <div className="space-y-1"><Label htmlFor="gc-p">Buyer’s phone</Label><Input id="gc-p" value={f.phone} maxLength={40} onChange={(e) => setF({ ...f, phone: e.target.value })} className="h-9" placeholder={defaults?.phone || 'Optional'} /></div>
              <div className="space-y-1"><Label htmlFor="gc-e">Expires</Label><Input id="gc-e" type="date" value={f.expires} onChange={(e) => setF({ ...f, expires: e.target.value })} className="h-9" /></div>
              <div className="col-span-2 space-y-1"><Label htmlFor="gc-c">Card code</Label><Input id="gc-c" value={f.code} maxLength={24} onChange={(e) => setF({ ...f, code: e.target.value.toUpperCase() })} className="h-9 font-mono uppercase" placeholder="Leave blank to create one (e.g. for a printed card, type its number)" /></div>
            </div>
            <p className="text-xs text-gray-500">Gift card money isn’t counted as sales until it’s spent on services or products.</p>
            <DialogFooter>
              <Button variant="outline" onClick={() => close(false)}>Cancel</Button>
              <Button onClick={sell} disabled={busy}>{busy && <Loader2 className="mr-1 size-4 animate-spin" />}Sell {Number(f.amount) > 0 ? money(Number(f.amount)) : 'gift card'}</Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
