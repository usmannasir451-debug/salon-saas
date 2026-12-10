'use client'

import { useMemo, useState } from 'react'
import { Plus, X } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

export type PayMethod = { value: string; label: string; type?: string }
export type PaymentLine = { method: string; amount: number }

const r2 = (n: number) => Math.round(n * 100) / 100
/** cash methods: marked as cash in Settings, or the built-in 'cash' method */
export const isCashMethod = (m?: PayMethod) => !!m && (m.type === 'cash' || (!m.type && m.value === 'cash'))

/**
 * Take one bill in several payment methods (e.g. part cash, part card), and work out change
 * from the cash handed over. The database checks the same rules again when the sale is saved.
 */
export function SplitPaymentDialog({ open, onOpenChange, amountDue, methods, money, submitting, onConfirm, walletAvailable = 0, canKeepChange = false }: {
  open: boolean
  onOpenChange: (o: boolean) => void
  amountDue: number
  methods: PayMethod[]
  money: (n: number) => string
  submitting: boolean
  onConfirm: (lines: PaymentLine[], tendered: number | null, keepChange: boolean) => void
  /** the client's wallet balance, when 'wallet' is one of the methods */
  walletAvailable?: number
  /** a client is attached and the wallet is on: change can be kept in their wallet */
  canKeepChange?: boolean
}) {
  const [rows, setRows] = useState<{ method: string; amount: string }[]>([])
  const [received, setReceived] = useState('')
  const [keep, setKeep] = useState(false)

  // start fresh each time it is opened (not when the page around it re-renders)
  const [wasOpen, setWasOpen] = useState(false)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) { setRows([{ method: methods[0]?.value ?? 'cash', amount: amountDue.toFixed(2) }]); setReceived(''); setKeep(false) }
  }

  const byValue = useMemo(() => Object.fromEntries(methods.map((m) => [m.value, m])), [methods])
  const paid = r2(rows.reduce((s, x) => s + (parseFloat(x.amount) || 0), 0))
  const left = r2(amountDue - paid)
  const cashPart = r2(rows.filter((x) => isCashMethod(byValue[x.method])).reduce((s, x) => s + (parseFloat(x.amount) || 0), 0))
  const got = received.trim() === '' ? null : r2(parseFloat(received) || 0)
  const change = got != null ? r2(got - cashPart) : 0
  const unused = methods.filter((m) => !rows.some((x) => x.method === m.value))
  const badRow = rows.some((x) => !(parseFloat(x.amount) > 0))
  const walletUsed = r2(rows.filter((x) => x.method === 'wallet').reduce((s, x) => s + (parseFloat(x.amount) || 0), 0))

  let problem: string | null = null
  if (badRow) problem = 'Enter an amount for each payment, or remove it'
  else if (left > 0) problem = `${money(left)} still to pay`
  else if (left < 0) problem = `That’s ${money(-left)} more than the bill. For change, enter the cash received below instead.`
  else if (walletUsed > walletAvailable) problem = `The wallet has only ${money(walletAvailable)}`
  else if (got != null && got < cashPart) problem = `Cash received is less than the ${money(cashPart)} paid in cash`

  function setRow(i: number, patch: Partial<{ method: string; amount: string }>) {
    setRows((rs) => rs.map((x, j) => (j === i ? { ...x, ...patch } : x)))
  }
  function addRow() {
    const next = unused[0]
    if (!next) return
    setRows((rs) => [...rs, { method: next.value, amount: left > 0 ? left.toFixed(2) : '' }])
  }

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!submitting) onOpenChange(o) }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Take payment</DialogTitle>
          <DialogDescription>Bill to pay: <span className="font-semibold text-gray-900">{money(amountDue)}</span>. Split it across methods if the client pays in parts.</DialogDescription>
        </DialogHeader>

        <div className="space-y-2">
          {rows.map((x, i) => (
            <div key={i} className="flex items-center gap-2">
              <select aria-label={`Payment ${i + 1} method`} value={x.method} onChange={(e) => setRow(i, { method: e.target.value })}
                className="h-9 flex-1 rounded-md border border-input bg-white px-2 text-sm">
                {methods.filter((m) => m.value === x.method || !rows.some((y) => y.method === m.value)).map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
              </select>
              <Input aria-label={`Payment ${i + 1} amount`} type="number" inputMode="decimal" min="0" step="0.01" value={x.amount}
                onChange={(e) => setRow(i, { amount: e.target.value })} className="h-9 w-32 text-right" />
              {rows.length > 1 ? (
                <button type="button" aria-label={`Remove payment ${i + 1}`} onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))}
                  className="flex size-9 items-center justify-center rounded-md text-gray-500 hover:bg-gray-100"><X className="size-4" /></button>
              ) : <span className="w-9" />}
            </div>
          ))}
          {unused.length > 0 && (
            <button type="button" onClick={addRow} className="flex items-center gap-1.5 text-sm font-medium text-primary hover:underline">
              <Plus className="size-4" /> Add another method
            </button>
          )}
        </div>

        {cashPart > 0 && (
          <div className="space-y-1.5 rounded-lg bg-gray-50 p-3">
            <Label htmlFor="split-received" className="text-sm">Cash received <span className="font-normal text-gray-500">(optional, to work out change)</span></Label>
            <Input id="split-received" type="number" inputMode="decimal" min="0" step="0.01" value={received} onChange={(e) => setReceived(e.target.value)}
              placeholder={cashPart.toFixed(2)} className="h-9 bg-white" />
            {got != null && got >= cashPart && (
              <p className="text-sm text-gray-700">{keep && change > 0 ? 'Added to wallet' : 'Change to give'}: <span className="font-semibold text-gray-900">{money(change)}</span></p>
            )}
            {canKeepChange && got != null && change > 0 && (
              <label className="flex items-start gap-2 text-sm text-gray-700">
                <input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} className="mt-0.5 size-4 accent-[#3c3591]" />
                <span>Keep the change in the client’s wallet <span className="text-gray-500">(ask the client first)</span></span>
              </label>
            )}
          </div>
        )}

        <div className="flex items-center justify-between border-t border-gray-100 pt-3 text-sm">
          <span className="text-gray-500">Paid {money(paid)} of {money(amountDue)}</span>
          {!problem && <span className="font-medium text-emerald-700">Ready</span>}
        </div>
        {problem && <p role="status" className="-mt-1 text-sm text-amber-800">{problem}</p>}

        <Button className="w-full" disabled={!!problem || submitting}
          onClick={() => onConfirm(rows.map((x) => ({ method: x.method, amount: r2(parseFloat(x.amount)) })), got, keep && change > 0)}>
          {submitting ? 'Saving…' : `Complete sale · ${money(amountDue)}`}
        </Button>
      </DialogContent>
    </Dialog>
  )
}
