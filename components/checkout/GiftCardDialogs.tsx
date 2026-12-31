'use client'

import { useState } from 'react'
import { toast } from 'sonner'
import { createClient } from '@/lib/supabase/client'
import { completeSale, type SaleResult } from '@/lib/checkout/sale'
import { taxOn } from '@/lib/checkout/tax'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Copy, Gift, Loader2, Search } from 'lucide-react'

export type AppliedGiftCard = { code: string; amount: number; balance: number; taxedAtSale?: boolean; taxIncluded?: boolean }
/** A gift card waiting in the checkout cart; it is created when the order is paid */
export type CartGiftCard = { key: string; amount: number; tax: number; code: string; recipientName: string; buyerName: string; buyerPhone: string; expires: string }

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
  open: boolean; onOpenChange: (o: boolean) => void
  /** most of the bill a card may pay; a function when it depends on whether the card was taxed when sold */
  due: number | ((c: { taxedAtSale?: boolean; taxIncluded?: boolean } | null) => number)
  money: (n: number) => string; onApply: (g: AppliedGiftCard) => void
}) {
  const [code, setCode] = useState('')
  const [card, setCard] = useState<{ code: string; balance: number; expired: boolean; status: string; recipient_name: string | null; taxed_at_sale?: boolean; tax_included?: boolean } | null>(null)
  const dueFor = (c: { taxed_at_sale?: boolean; tax_included?: boolean } | null) =>
    Math.round((typeof due === 'function' ? due(c && { taxedAtSale: c.taxed_at_sale, taxIncluded: c.tax_included }) : due) * 100) / 100
  const [amount, setAmount] = useState('')
  const [busy, setBusy] = useState(false)

  async function lookup() {
    if (!code.trim()) return
    setBusy(true)
    const { data, error } = await createClient().rpc('gift_card_lookup', { p_code: code })
    setBusy(false)
    if (error) { toast.error(giftCardError(error.message)); return }
    if (!data) { toast.error(GC_ERRORS.CARD_NOT_FOUND); setCard(null); return }
    const c = data as { code: string; balance: number; expired: boolean; status: string; recipient_name: string | null; taxed_at_sale?: boolean; tax_included?: boolean }
    setCard({ ...c, balance: Number(c.balance) })
    setAmount(String(Math.min(Number(c.balance), dueFor(c))))
  }

  function apply() {
    if (!card) return
    const a = Math.round(Number(amount) * 100) / 100
    if (!(a > 0)) { toast.error('Enter an amount'); return }
    if (a > card.balance) { toast.error(GC_ERRORS.INSUFFICIENT_BALANCE); return }
    const max = dueFor(card)
    if (a > max) { toast.error(`The bill is only ${money(max)}${card.taxed_at_sale && max < dueFor(null) ? ' before tax (tax was paid when this card was sold)' : ''}`); return }
    onApply({ code: card.code, amount: a, balance: card.balance, taxedAtSale: !!card.taxed_at_sale, taxIncluded: !!card.tax_included })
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
                <Label htmlFor="gc-amt" className="text-xs">Use on this bill (up to {money(Math.min(card.balance, dueFor(card)))})</Label>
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
export function SellGiftCardDialog({ open, onOpenChange, methods, branchId, money, defaults, onSold, saleTaxPct = 0, taxInclusive = false, onAddToCart, takenCodes = [] }: {
  open: boolean; onOpenChange: (o: boolean) => void; methods: { value: string; label: string }[]; branchId: string | null
  money: (n: number) => string; defaults?: { name?: string; phone?: string }; onSold?: () => void
  /** salon tax rate when tax is charged at the time a card is sold; 0 = taxed when spent */
  saleTaxPct?: number
  /** the tax is inside the card's value instead of added to it (Settings → Tax) */
  taxInclusive?: boolean
  /** checkout: add the card to the order instead of selling it on its own */
  onAddToCart?: (card: CartGiftCard) => void
  takenCodes?: string[]
}) {
  const cart = !!onAddToCart
  const [f, setF] = useState({ amount: '', method: '', recipient: '', buyer: '', phone: '', code: '', expires: '', note: '' })
  const [busy, setBusy] = useState(false)
  const [sold, setSold] = useState<{ code: string; amount: number } | null>(null)
  const method = f.method || methods[0]?.value || 'cash'

  const amountNum = Math.round(Number(f.amount) * 100) / 100
  const tax = amountNum > 0 ? taxOn(amountNum, saleTaxPct, taxInclusive) : 0
  const toPay = Math.round((amountNum + (taxInclusive ? 0 : tax)) * 100) / 100

  async function sell() {
    const amount = amountNum
    if (!(amount > 0)) { toast.error('Enter the gift card amount'); return }
    if (amount > 100000) { toast.error('That amount is too large'); return }
    const code = f.code.trim().toUpperCase()
    if (cart) {
      if (code && !/^[A-Z0-9-]{4,24}$/.test(code)) { toast.error(GC_ERRORS.INVALID_CODE); return }
      if (code && takenCodes.includes(code)) { toast.error(GC_ERRORS.CODE_TAKEN); return }
      if (code) {
        setBusy(true)
        const { data: hit } = await createClient().rpc('gift_card_lookup', { p_code: code })
        setBusy(false)
        if (hit) { toast.error(GC_ERRORS.CODE_TAKEN); return }
      }
      onAddToCart!({ key: crypto.randomUUID(), amount, tax, code, recipientName: f.recipient.trim(), buyerName: f.buyer.trim(), buyerPhone: f.phone.trim(), expires: f.expires })
      close(false)
      return
    }
    setBusy(true)
    // one till transaction with its own invoice number (falls back to the older call before the 10 Dec database update)
    let result: SaleResult
    try {
      result = await completeSale(createClient(), '', {
        client_name: f.buyer || defaults?.name || null, client_phone: f.phone || defaults?.phone || null,
        staff_id: null, branch_id: branchId || null, appointment_id: null, deal_id: null, notes: null,
        subtotal: 0, service_total: 0, product_total: 0, discount_type: null, discount_value: 0, discount_amount: 0, discount_reason: null,
        loyalty_redeemed: 0, loyalty_earned: 0, tax_amount: 0, total: 0, tip_amount: 0,
        services: [], products: [], membership_redemptions: [], package_redemptions: [], balance_use: null, gift_card: null,
        new_cards: [{ amount, tax, code: f.code.trim(), buyer_name: f.buyer, buyer_phone: f.phone, recipient_name: f.recipient, expires: f.expires, note: f.note }],
        tax_inclusive: taxInclusive,
        payments: [{ method, amount: toPay }],
      })
    } catch (e) {
      setBusy(false)
      toast.error(giftCardError((e as Error).message))
      return
    }
    setBusy(false)
    const card = result.cards[0]
    if (!card) { toast.error('The gift card wasn’t created'); return }
    setSold({ code: card.code, amount: Number(card.amount) })
    onSold?.()
  }

  function close(o: boolean) {
    onOpenChange(o)
    if (!o) { setSold(null); setF({ amount: '', method: '', recipient: '', buyer: '', phone: '', code: '', expires: '', note: '' }) }
  }

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle className="flex items-center gap-2"><Gift className="size-4 text-primary" /> {cart ? 'Add a gift card to this order' : 'Sell a gift card'}</DialogTitle></DialogHeader>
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
              {cart ? <div /> : (
              <div className="space-y-1"><Label htmlFor="gc-m">Paid by</Label>
                <select id="gc-m" value={method} onChange={(e) => setF({ ...f, method: e.target.value })} className="h-9 w-full rounded-md border border-input bg-transparent px-2 text-sm">
                  {methods.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
                </select></div>
              )}
              <div className="space-y-1"><Label htmlFor="gc-r">For (recipient)</Label><Input id="gc-r" value={f.recipient} maxLength={120} onChange={(e) => setF({ ...f, recipient: e.target.value })} className="h-9" placeholder="Optional" /></div>
              <div className="space-y-1"><Label htmlFor="gc-b">Bought by</Label><Input id="gc-b" value={f.buyer} maxLength={120} onChange={(e) => setF({ ...f, buyer: e.target.value })} className="h-9" placeholder={defaults?.name || 'Optional'} /></div>
              <div className="space-y-1"><Label htmlFor="gc-p">Buyer’s phone</Label><Input id="gc-p" value={f.phone} maxLength={40} onChange={(e) => setF({ ...f, phone: e.target.value })} className="h-9" placeholder={defaults?.phone || 'Optional'} /></div>
              <div className="space-y-1"><Label htmlFor="gc-e">Expires</Label><Input id="gc-e" type="date" value={f.expires} onChange={(e) => setF({ ...f, expires: e.target.value })} className="h-9" /></div>
              <div className="col-span-2 space-y-1"><Label htmlFor="gc-c">Card code</Label><Input id="gc-c" value={f.code} maxLength={24} onChange={(e) => setF({ ...f, code: e.target.value.toUpperCase() })} className="h-9 font-mono uppercase" placeholder="Leave blank to create one (e.g. for a printed card, type its number)" /></div>
            </div>
            {tax > 0 && (
              <div className="rounded-lg bg-gray-50 px-3 py-2 text-sm text-gray-700">
                <div className="flex justify-between"><span>Card value</span><span>{money(amountNum)}</span></div>
                <div className="flex justify-between"><span>{taxInclusive ? 'Includes tax' : 'Tax'} ({saleTaxPct}%)</span><span>{money(tax)}</span></div>
                <div className="flex justify-between font-semibold"><span>Client pays</span><span>{money(toPay)}</span></div>
              </div>
            )}
            <p className="text-xs text-gray-500">Gift card money isn’t counted as sales until it’s spent on services or products.{cart ? ' The card is created when the order is paid.' : ''}</p>
            <DialogFooter>
              <Button variant="outline" onClick={() => close(false)}>Cancel</Button>
              <Button onClick={sell} disabled={busy}>{busy && <Loader2 className="mr-1 size-4 animate-spin" />}{cart ? 'Add to order' : `Sell ${amountNum > 0 ? money(toPay) : 'gift card'}`}</Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
