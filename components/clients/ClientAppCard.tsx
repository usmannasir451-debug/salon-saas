'use client'

import { useCallback, useEffect, useState } from 'react'
import { Check, Copy, MessageCircle, Smartphone } from 'lucide-react'
import { toast } from 'sonner'
import { createClient } from '@/lib/supabase/client'
import { useConfirm } from '@/components/ConfirmProvider'
import { useUserContext } from '@/components/RoleContext'
import { useFeatures } from '@/lib/features'
import { can } from '@/lib/permissions'
import { whatsappUrl } from '@/lib/clients'
import { QrCode } from '@/components/QrCode'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'

type State = { slug: string | null; email: string | null; email_ok: boolean; devices: { device: string | null; since: string; last: string }[] }

/** On a client's profile: open the salon's app on their phone, see where it's open, and close it. */
export function ClientAppCard({ phone, name, prefix, locale }: { phone: string; name: string; prefix: string; locale: string }) {
  const ctx = useUserContext()
  const askConfirm = useConfirm()
  const { features } = useFeatures()
  const mayEdit = can(ctx, 'clients_edit')
  const [s, setS] = useState<State | null>(null)
  const [url, setUrl] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)

  const load = useCallback(async () => {
    const { data, error } = await createClient().rpc('client_app_status', { p_key: phone })
    setS(error ? null : (data as State | null))
  }, [phone])
  useEffect(() => { if (features.client_app) void load() }, [load, features.client_app])
  if (!features.client_app || !s?.slug) return null

  async function call(fn: string, done?: string) {
    const { data, error } = await createClient().rpc(fn, { p_key: phone })
    if (error) { toast.error('That didn’t work. Please try again.'); return null }
    if (done) toast.success(done)
    void load()
    return data as string | null
  }
  const day = (iso: string) => new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(new Date(iso))
  const first = name.split(' ')[0]
  const wa = url ? whatsappUrl(phone, prefix) : null

  return (
    <div className="rounded-2xl bg-card p-4 shadow-sf-card ring-1 ring-[#e6e5ef] dark:ring-white/8">
      <p className="text-[15px] font-semibold text-gray-900">Client app</p>
      {s.devices.length === 0 ? <p className="mt-1 text-sm text-gray-500">{first} hasn’t opened your app yet.</p> : (
        <ul className="mt-2 space-y-1.5 text-sm">{s.devices.map((d, i) => <li key={i} className="flex items-center gap-2 text-gray-900"><Smartphone className="size-4 text-gray-400" /> {d.device ?? 'Browser'} <span className="text-[12.5px] text-gray-500">last used {day(d.last)}</span></li>)}</ul>
      )}
      {s.email && !s.email_ok && (
        <div className="mt-3 rounded-lg bg-amber-50 p-3 text-[13px] text-amber-950">
          <p>{s.email} was typed in online. Until you confirm it’s {first}’s, the app shows only bookings made with that email.</p>
          {mayEdit && <Button size="sm" variant="outline" className="mt-2" onClick={async () => { if (await askConfirm({ title: `Is this ${first}’s email?`, body: `Ask ${first} in person. Whoever owns ${s.email} will see the full visit history and balances.`, confirmLabel: 'Yes, it’s theirs' })) void call('client_app_email_ok', 'Email confirmed') }}>Confirm email</Button>}
        </div>
      )}
      {mayEdit && (
        <div className="mt-3 flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={async () => { const t = await call('client_app_invite'); if (t) { setCopied(false); setUrl(`${window.location.origin}/my/${s.slug}/connect/${t}`) } }}>Open on their phone</Button>
          {s.devices.length > 0 && <Button size="sm" variant="ghost" onClick={async () => { if (await askConfirm({ title: 'Sign out everywhere?', body: `${first} will need to sign in again on every phone.`, confirmLabel: 'Sign out' })) void call('client_app_signout_all', 'Signed out everywhere') }}>Sign out everywhere</Button>}
        </div>
      )}
      <Dialog open={!!url} onOpenChange={(o) => { if (!o) setUrl(null) }}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Open the app on {first}’s phone</DialogTitle>
            <DialogDescription>Ask {first} to scan this with their camera, or send them the link. It works once, for 24 hours, and shows their visits and balances, so give it only to {first}.</DialogDescription>
          </DialogHeader>
          {url && <QrCode value={url} size={220} className="mx-auto" label={`QR code that opens the app for ${name}`} />}
          {url && (
            <div className="grid grid-cols-2 gap-2">
              <Button variant="outline" onClick={async () => { try { await navigator.clipboard.writeText(url); setCopied(true) } catch { toast.error('Couldn’t copy the link') } }}>{copied ? <Check className="size-4 text-emerald-600" /> : <Copy className="size-4" />} {copied ? 'Copied' : 'Copy link'}</Button>
              {wa && <a href={`${wa}?text=${encodeURIComponent(`Hi ${first}, open your visits and bookings here (works once, for 24 hours): ${url}`)}`} target="_blank" rel="noopener noreferrer" className="inline-flex h-9 items-center justify-center gap-1.5 rounded-[10px] border border-[#e6e5ef] px-3 text-sm font-medium text-emerald-700 hover:bg-emerald-50 dark:border-white/10"><MessageCircle className="size-4" /> WhatsApp</a>}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
}
