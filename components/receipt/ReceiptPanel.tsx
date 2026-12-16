'use client'

import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { FileText, MessageCircle, Printer } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { BrandLoader } from '@/components/brand/BrandLoader'
import { ReceiptView } from '@/components/receipt/ReceiptView'
import { printReceipt, openReceipt } from '@/lib/print'
import { receiptText, resolveReceiptSettings, waNumber, type Receipt } from '@/lib/receipt'

/** Load a receipt by till transaction id. */
export function useReceipt(transactionId: string | null) {
  const [receipt, setReceipt] = useState<Receipt | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    setReceipt(null); setError(null)
    if (!transactionId) return
    let alive = true
    createClient().rpc('receipt_data', { p_tx: transactionId }).then(({ data, error: e }) => {
      if (!alive) return
      if (e || !data) setError(e?.message.includes('receipt_data') ? 'Run the 11 Dec database update to show receipts.' : 'This receipt couldn’t be loaded.')
      else setReceipt(data as Receipt)
    })
    return () => { alive = false }
  }, [transactionId])
  return { receipt, error }
}

/**
 * A receipt on screen with its actions: print (thermal size from Settings → Printing), A4 invoice, WhatsApp.
 * autoPrint prints once as soon as the receipt is loaded (used right after payment when the salon turns it on).
 * reprint: opened from Orders later — preview and print are marked "Duplicate copy". Read-only: nothing is recorded.
 */
export function ReceiptPanel({ transactionId, autoPrint = false, extraActions, reprint = false }: { transactionId: string | null; autoPrint?: boolean; extraActions?: React.ReactNode; reprint?: boolean }) {
  const { receipt, error } = useReceipt(transactionId)
  const [share, setShare] = useState(false)
  const [printed, setPrinted] = useState<string | null>(null)
  const settings = resolveReceiptSettings(receipt?.settings)

  useEffect(() => {
    if (autoPrint && receipt?.id && settings.auto_print && printed !== receipt.id) {
      setPrinted(receipt.id)
      printReceipt(receipt.id, { paper: settings.paper, copies: settings.copies })
    }
  }, [autoPrint, receipt, settings.auto_print, settings.paper, settings.copies, printed])

  if (error) return <p className="py-10 text-center text-sm text-muted-foreground">{error}</p>
  if (!receipt) return <div className="flex justify-center py-16"><BrandLoader /></div>

  return (
    <div className="space-y-4">
      <div className="max-h-[52vh] overflow-y-auto rounded-md bg-white py-4 ring-1 ring-[#e4e4ea]">
        <ReceiptView r={receipt} paper={settings.paper} showLogo={settings.show_logo} duplicate={reprint} />
      </div>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" size="sm" className="gap-1.5" onClick={() => printReceipt(receipt.id!, { paper: settings.paper, copies: settings.copies, duplicate: reprint })}><Printer className="size-4" /> {reprint ? 'Print receipt' : 'Print'}</Button>
        <Button variant="outline" size="sm" className="gap-1.5" onClick={() => openReceipt(receipt.id!, 'a4', reprint)}><FileText className="size-4" /> A4 invoice</Button>
        {receipt.kind !== 'refund' && <Button variant="outline" size="sm" className="gap-1.5" onClick={() => setShare(true)}><MessageCircle className="size-4" /> WhatsApp</Button>}
        {extraActions}
      </div>
      <ShareReceiptDialog open={share} onOpenChange={setShare} receipt={receipt} />
    </div>
  )
}

/** Opens WhatsApp with the receipt typed out and a private link to it; the cashier presses Send in WhatsApp. */
export function ShareReceiptDialog({ open, onOpenChange, receipt }: { open: boolean; onOpenChange: (o: boolean) => void; receipt: Receipt }) {
  const [phone, setPhone] = useState(receipt.client.phone ?? '')
  useEffect(() => { if (open) setPhone(receipt.client.phone ?? '') }, [open, receipt.client.phone])
  const link = typeof window !== 'undefined' && receipt.receipt_token ? `${window.location.origin}/r/${receipt.receipt_token}` : undefined
  const text = receiptText(receipt, link)
  const num = waNumber(phone, receipt.timezone)

  function send() {
    if (!num) { toast.error('Enter the number with its country code, for example +92 300 1234567'); return }
    window.open(`https://wa.me/${num}?text=${encodeURIComponent(text)}`, '_blank', 'noopener')
    onOpenChange(false)
    toast.success('WhatsApp opened with the receipt. Press Send there to deliver it.')
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>Send receipt on WhatsApp</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="wa-phone">Client’s WhatsApp number</Label>
            <Input id="wa-phone" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+92 300 1234567" inputMode="tel" />
            {phone && !num && <p className="text-xs text-amber-700">Add the country code (for example +92) so WhatsApp can find this number.</p>}
          </div>
          <div className="space-y-1.5">
            <Label>Message</Label>
            <pre className="max-h-48 overflow-y-auto whitespace-pre-wrap rounded-md bg-[#f6f6f9] p-3 font-sans text-[12.5px] leading-snug text-[#16152b]">{text}</pre>
          </div>
          <p className="text-xs text-muted-foreground">This opens WhatsApp on this device with the message ready. It’s only sent when you press Send in WhatsApp.</p>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button onClick={send} className="gap-1.5"><MessageCircle className="size-4" /> Open WhatsApp</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
