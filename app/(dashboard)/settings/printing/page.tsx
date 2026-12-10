'use client'

import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { ArrowLeft, Loader2, Printer } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { useUserContext } from '@/components/RoleContext'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { PageLoader } from '@/components/brand/BrandLoader'
import { resolveReceiptSettings, type ReceiptSettings } from '@/lib/receipt'

/** Settings → Printing: receipt paper, automatic printing, copies, footer; test print; how to connect a printer. */
export default function PrintingSettingsPage() {
  const { role, ownerId } = useUserContext()
  const router = useRouter()
  const sb = useMemo(() => createClient(), [])
  const [state, setState] = useState<'loading' | 'ready' | 'missing'>('loading')
  const [s, setS] = useState<ReceiptSettings | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (role !== 'owner') { router.replace('/dashboard'); return }
    if (!ownerId) return
    sb.from('profiles').select('receipt_settings').eq('id', ownerId).single().then(({ data, error }) => {
      if (error) { setState('missing'); return }
      setS(resolveReceiptSettings((data as { receipt_settings?: unknown }).receipt_settings)); setState('ready')
    })
  }, [role, ownerId, router, sb])

  async function save() {
    if (!s) return
    setBusy(true)
    const { error } = await sb.from('profiles').update({ receipt_settings: s }).eq('id', ownerId)
    setBusy(false)
    if (error) toast.error(error.message); else toast.success('Printing settings saved')
  }

  function testPrint() {
    if (!s) return
    const q = new URLSearchParams({ paper: s.paper, footer: s.footer, logo: s.show_logo ? '1' : '0' })
    window.open(`/print/test?${q.toString()}`, '_blank', 'noopener')
  }

  return (
    <div className="mx-auto max-w-3xl space-y-6 p-4 sm:p-6 lg:p-8">
      <div>
        <Link href="/settings" className="inline-flex items-center gap-1 text-sm text-gray-500 hover:text-gray-800"><ArrowLeft className="size-4" /> Settings</Link>
        <h1 className="mt-2 text-2xl font-semibold text-gray-900">Printing</h1>
        <p className="mt-1 text-sm text-gray-500">Receipts print on the till’s receipt printer through the computer’s normal printing. Set the paper size and what happens after each payment.</p>
      </div>
      {state === 'loading' && <PageLoader className="min-h-[30vh]" />}
      {state === 'missing' && <p className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">Printing settings need the 11 Dec database update (<code>20261211_orders_receipts.sql</code>).</p>}
      {state === 'ready' && s && (
        <>
          <section className="space-y-5 rounded-lg border border-gray-200 bg-white p-5">
            <div className="space-y-2">
              <Label>Receipt paper</Label>
              <div className="flex flex-wrap gap-2">
                {([['80', '80 mm (most receipt printers)'], ['58', '58 mm (small and portable printers)']] as const).map(([v, l]) => (
                  <label key={v} className={`flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-sm ${s.paper === v ? 'border-primary bg-primary/5 text-gray-900' : 'border-gray-200 text-gray-700'}`}>
                    <input type="radio" name="paper" checked={s.paper === v} onChange={() => setS({ ...s, paper: v })} className="accent-primary" /> {l}
                  </label>
                ))}
              </div>
              <p className="text-xs text-gray-500">Full A4 invoices are always available from the receipt’s “A4 invoice” button.</p>
            </div>
            <label className="flex cursor-pointer items-start gap-3">
              <input type="checkbox" checked={s.auto_print} onChange={(e) => setS({ ...s, auto_print: e.target.checked })} className="mt-1 accent-primary" />
              <span><span className="block text-sm font-medium text-gray-900">Print the receipt automatically after each payment</span>
                <span className="block text-xs text-gray-500">Opens the print window as soon as a payment is complete. To skip the print window too, see “Printing without the print window” below.</span></span>
            </label>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="copies">Copies</Label>
                <select id="copies" value={s.copies} onChange={(e) => setS({ ...s, copies: Number(e.target.value) })} className="h-9 w-full rounded-md border border-input bg-white px-2 text-sm">
                  <option value={1}>1 copy</option><option value={2}>2 copies (client and salon)</option><option value={3}>3 copies</option>
                </select>
              </div>
              <label className="flex cursor-pointer items-center gap-2 self-end pb-2 text-sm text-gray-800">
                <input type="checkbox" checked={s.show_logo} onChange={(e) => setS({ ...s, show_logo: e.target.checked })} className="accent-primary" /> Print the salon logo
              </label>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="footer">Message at the bottom</Label>
              <Input id="footer" maxLength={200} value={s.footer} onChange={(e) => setS({ ...s, footer: e.target.value })} placeholder="Thank you for visiting!" />
            </div>
            <div className="flex flex-wrap justify-between gap-2 border-t border-gray-100 pt-4">
              <Button variant="outline" className="gap-1.5" onClick={testPrint}><Printer className="size-4" /> Test print</Button>
              <Button onClick={save} disabled={busy}>{busy && <Loader2 className="mr-1.5 size-4 animate-spin" />}Save settings</Button>
            </div>
          </section>

          <section className="space-y-3 rounded-lg border border-gray-200 bg-white p-5 text-sm text-gray-700">
            <h2 className="text-base font-semibold text-gray-900">Connecting a receipt printer</h2>
            <p>SnipForce prints through the computer’s own printing, so any printer that works with the computer works here: USB, network (LAN), Wi-Fi, or Bluetooth printers paired with the computer.</p>
            <ol className="list-decimal space-y-1.5 pl-5">
              <li>Install the printer’s driver from the maker’s website (Epson, Xprinter, Star, Bixolon and others) and print a Windows or Mac test page.</li>
              <li>In the printer’s settings on the computer, pick the paper size that matches the roll (80 mm or 58 mm). If there is a “roll paper” or “receipt” size, use that.</li>
              <li>Press <strong>Test print</strong> above, choose the receipt printer, turn off headers and footers, set margins to “None”, then print. The browser remembers the printer next time.</li>
            </ol>
            <h3 className="pt-2 font-semibold text-gray-900">Printing without the print window</h3>
            <p>On a computer used only as the till, start Google Chrome with the <code className="rounded bg-gray-100 px-1">--kiosk-printing</code> option (add it to the end of the Chrome shortcut’s Target). Receipts then print straight to the computer’s default printer. Set the receipt printer as the default printer.</p>
            <p className="text-xs text-gray-500">Phones and tablets: printing works through the device’s print service (AirPrint, or the printer maker’s Android print app). Opening a cash drawer from SnipForce isn’t supported yet; most drawers can open from the printer driver’s “open drawer after printing” setting.</p>
          </section>
        </>
      )}
    </div>
  )
}
