'use client'

import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Loader2, Mail, MessageCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { waNumber } from '@/lib/receipt'
import { docMoney, docText, type PurchaseDoc } from '@/lib/purchase-orders'

/**
 * Send a purchase order or goods received note to the supplier.
 * Email: sent by SnipForce from the salon's name (replies go to the salon).
 * WhatsApp: opens WhatsApp with the document typed out and a private link; it's sent when you press Send there.
 * `prepare` runs first (e.g. marks a draft order as sent so its link works) and returns the fresh document.
 */
export function ShareDocDialog({ open, onOpenChange, doc, timezone, prepare, initial = 'email', onShared }: {
  open: boolean; onOpenChange: (o: boolean) => void; doc: PurchaseDoc; timezone?: string | null
  prepare?: () => Promise<PurchaseDoc | null>; initial?: 'email' | 'whatsapp'; onShared?: () => void
}) {
  const [tab, setTab] = useState<'email' | 'whatsapp'>(initial)
  const [email, setEmail] = useState(doc.supplier.email ?? '')
  const [phone, setPhone] = useState(doc.supplier.phone ?? '')
  const [busy, setBusy] = useState(false)
  useEffect(() => { if (open) { setTab(initial); setEmail(doc.supplier.email ?? ''); setPhone(doc.supplier.phone ?? '') } }, [open, initial, doc.supplier.email, doc.supplier.phone])

  const money = docMoney(doc)
  const origin = typeof window !== 'undefined' ? window.location.origin : ''
  const linkFor = (d: PurchaseDoc) => (d.share_token ? `${origin}/${d.kind}/${d.share_token}` : undefined)
  const preview = docText(doc, money, linkFor(doc) ?? `${origin}/${doc.kind}/…`)
  const num = waNumber(phone, timezone)
  const what = doc.kind === 'po' ? 'order' : 'delivery note'

  async function sendEmail() {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email.trim())) { toast.error('Enter the supplier’s email address'); return }
    setBusy(true)
    const res = await fetch('/api/inventory/share-email', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: doc.kind, id: doc.id, to: email.trim() }) })
    const json = await res.json().catch(() => ({}))
    setBusy(false)
    if (!res.ok) { toast.error(json.error ?? 'The email couldn’t be sent'); return }
    toast.success(`${doc.number} emailed to ${email.trim()}`)
    onShared?.()
    onOpenChange(false)
  }

  async function sendWhatsApp() {
    if (!num) { toast.error('Enter the number with its country code, for example +92 300 1234567'); return }
    // open the window first (browsers block pop-ups opened after waiting), then fill it in
    const w = window.open('', '_blank')
    setBusy(true)
    const fresh = prepare ? await prepare() : doc
    setBusy(false)
    if (!fresh) { w?.close(); return }
    const url = `https://wa.me/${num}?text=${encodeURIComponent(docText(fresh, docMoney(fresh), linkFor(fresh)))}`
    if (w) { w.opener = null; w.location.href = url } else window.open(url, '_blank', 'noopener')
    toast.success(`WhatsApp opened with the ${what}. Press Send there to deliver it.`)
    onShared?.()
    onOpenChange(false)
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>Send {doc.number} to {doc.supplier.name}</DialogTitle></DialogHeader>
        <div role="tablist" aria-label="How to send" className="flex gap-1 rounded-[10px] bg-[#ecebf3] p-[3px] text-sm dark:bg-muted">
          {([['email', 'Email', Mail], ['whatsapp', 'WhatsApp', MessageCircle]] as const).map(([k, l, I]) => (
            <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)}
              className={`flex flex-1 items-center justify-center gap-1.5 rounded-[8px] px-3 py-1.5 font-medium ${tab === k ? 'bg-card text-gray-900 shadow-sm' : 'text-gray-500 hover:text-gray-900'}`}><I className="size-4" /> {l}</button>
          ))}
        </div>
        {tab === 'email' ? (
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="doc-email">Supplier’s email</Label>
              <Input id="doc-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="orders@supplier.com" autoComplete="off" />
            </div>
            <p className="text-xs text-muted-foreground">The {what} is emailed from your salon’s name with a link to view or print it. Replies come to your salon’s email.{doc.kind === 'po' && doc.status === 'draft' ? ' The order is marked as sent.' : ''}</p>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
              <Button onClick={sendEmail} disabled={busy} className="gap-1.5">{busy ? <Loader2 className="size-4 animate-spin" /> : <Mail className="size-4" />} Send email</Button>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="doc-wa">Supplier’s WhatsApp number</Label>
              <Input id="doc-wa" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+92 300 1234567" inputMode="tel" />
              {phone && !num && <p className="text-xs text-amber-700">Add the country code (for example +92) so WhatsApp can find this number.</p>}
            </div>
            <div className="space-y-1.5">
              <Label>Message</Label>
              <pre className="max-h-52 overflow-y-auto rounded-md bg-[#f6f6f9] p-3 font-sans text-[12.5px] leading-snug whitespace-pre-wrap text-[#16152b] dark:bg-white/5 dark:text-gray-100">{preview}</pre>
            </div>
            <p className="text-xs text-muted-foreground">This opens WhatsApp with the message ready. It’s only sent when you press Send in WhatsApp.{doc.kind === 'po' && doc.status === 'draft' ? ' The order is marked as sent.' : ''}</p>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
              <Button onClick={sendWhatsApp} disabled={busy} className="gap-1.5">{busy ? <Loader2 className="size-4 animate-spin" /> : <MessageCircle className="size-4" />} Open WhatsApp</Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
