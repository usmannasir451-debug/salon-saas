'use client'

import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import { createClient } from '@/lib/supabase/client'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { ReceiptPanel } from '@/components/receipt/ReceiptPanel'
import { isCashMethod, type PayMethod } from '@/components/checkout/SplitPaymentDialog'
import { saleError, formatInvoiceNo } from '@/lib/checkout/sale'

type Done = { transaction_id: string; invoice_no: number; balance: number; change: number }

/**
 * Top up a client's wallet: the client pays now (cash, card…) and the money is kept for them.
 * It is not a sale: it counts as sales when spent. Shows the receipt afterwards.
 */
export function TopUpDialog({ open, onOpenChange, clientPhone, clientName, branchId, methods, money, onDone }: {
  open: boolean; onOpenChange: (o: boolean) => void
  clientPhone: string; clientName?: string | null; branchId?: string | null
  methods: PayMethod[]; money: (n: number) => string
  onDone?: (balance: number) => void
}) {
  const [amount, setAmount] = useState('')
  const [method, setMethod] = useState('')
  const [received, setReceived] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState<Done | null>(null)

  // start fresh each time it is opened (not when the page around it re-renders)
  const [wasOpen, setWasOpen] = useState(false)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) { setAmount(''); setReceived(''); setNote(''); setDone(null); setMethod(methods[0]?.value ?? 'cash') }
  }

  const value = Math.round((parseFloat(amount) || 0) * 100) / 100
  const cash = useMemo(() => isCashMethod(methods.find((m) => m.value === method)), [methods, method])
  const got = cash && received.trim() !== '' ? Math.round((parseFloat(received) || 0) * 100) / 100 : null
  const problem = value <= 0 ? 'Enter the amount to add' : got != null && got < value ? 'Cash received is less than the amount' : null

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (problem) return
    setBusy(true)
    const { data, error } = await createClient().rpc('wallet_topup', { p: {
      client_phone: clientPhone, client_name: clientName || null, amount: value, branch_id: branchId || null,
      payments: [{ method, amount: value }], tendered: got, note: note.trim() || null,
    } })
    setBusy(false)
    if (error) {
      toast.error(error.message.includes('wallet_topup') ? 'The wallet needs the 13 Dec database update (20261213_wallet.sql).' : saleError(error.message))
      return
    }
    const d = data as Done
    setDone(d)
    onDone?.(Number(d.balance))
    toast.success(`${money(value)} added · balance ${money(Number(d.balance))}`)
    if (Number(d.change) > 0) toast.info(`Give ${money(Number(d.change))} change`, { duration: 10000 })
  }

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!busy) onOpenChange(o) }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{done ? `Wallet topped up · ${formatInvoiceNo(done.invoice_no)}` : 'Top up wallet'}</DialogTitle>
          <DialogDescription>
            {done ? `New balance: ${money(Number(done.balance))}` : `${clientName || clientPhone} pays now; the money stays in their wallet for later visits. It counts as sales when they spend it.`}
          </DialogDescription>
        </DialogHeader>
        {done ? (
          <ReceiptPanel transactionId={done.transaction_id} extraActions={<Button size="sm" className="ml-auto" onClick={() => onOpenChange(false)}>Done</Button>} />
        ) : (
          <form onSubmit={submit} className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="tu-amount">Amount</Label>
                <Input id="tu-amount" type="number" inputMode="decimal" min="0" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} autoFocus />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="tu-method">Paid by</Label>
                <select id="tu-method" value={method} onChange={(e) => setMethod(e.target.value)} className="h-9 w-full rounded-md border border-input bg-white px-2 text-sm">
                  {methods.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
                </select>
              </div>
            </div>
            {cash && (
              <div className="space-y-1.5">
                <Label htmlFor="tu-received">Cash received <span className="font-normal text-gray-500">(optional, to work out change)</span></Label>
                <Input id="tu-received" type="number" inputMode="decimal" min="0" step="0.01" value={received} onChange={(e) => setReceived(e.target.value)} />
                {got != null && got >= value && value > 0 && <p className="text-sm text-gray-700">Change to give: <span className="font-semibold">{money(got - value)}</span></p>}
              </div>
            )}
            <div className="space-y-1.5">
              <Label htmlFor="tu-note">Note <span className="font-normal text-gray-500">(optional)</span></Label>
              <Input id="tu-note" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} />
            </div>
            {problem && value > 0 && <p className="text-sm text-amber-800">{problem}</p>}
            <Button type="submit" className="w-full" disabled={!!problem || busy}>{busy ? 'Saving…' : `Add ${money(value)} to wallet`}</Button>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}
