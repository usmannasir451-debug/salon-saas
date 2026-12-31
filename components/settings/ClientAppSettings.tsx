'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Check, Copy } from 'lucide-react'
import { toast } from 'sonner'
import { createClient } from '@/lib/supabase/client'
import { useUserContext } from '@/components/RoleContext'
import { QrCode } from '@/components/QrCode'
import { Switch } from '@/components/ui/switch'

/** Settings → Online booking: the salon's own app for clients. Saves straight away. */
export function ClientAppSettings({ slug }: { slug: string }) {
  const { ownerId } = useUserContext()
  const router = useRouter()
  const [saved, setSaved] = useState<{ features: Record<string, unknown>; slug: string | null } | null>(null)
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!ownerId) return
    void createClient().from('profiles').select('features, booking_slug').eq('id', ownerId).single().then(({ data }) => {
      if (data) setSaved({ features: (data.features ?? {}) as Record<string, unknown>, slug: data.booking_slug })
    })
  }, [ownerId, slug])
  if (!saved) return null
  const on = saved.features.client_app === true
  const url = saved.slug && typeof window !== 'undefined' ? `${window.location.origin}/my/${saved.slug}` : null

  async function toggle(v: boolean) {
    setBusy(true)
    const sb = createClient()
    // the newest switches, so one changed in another tab isn't put back
    const { data } = await sb.from('profiles').select('features').eq('id', ownerId).single()
    const features = { ...((data?.features ?? saved!.features) as Record<string, unknown>), client_app: v }
    const { error } = await sb.from('profiles').update({ features }).eq('id', ownerId)
    setBusy(false)
    if (error) { toast.error('Not saved. Please try again.'); return }
    setSaved({ ...saved!, features })
    toast.success(v ? 'Client app is on' : 'Client app is off')
    router.refresh()
  }
  return (
    <section className="mt-6 rounded-xl border border-gray-200 bg-white p-5">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="font-semibold text-gray-900">Client app</h2>
          <p className="mt-1 text-sm text-gray-500">Your own app, with your name and logo. Clients see their visits, book again, change bookings, fill in forms, and check their wallet, rewards and packages. They add it to their phone from the link, without an app store.</p>
        </div>
        <Switch checked={on} disabled={busy || !saved.slug} aria-label="Client app" onCheckedChange={(v) => void toggle(v)} />
      </div>
      {!saved.slug && <p className="mt-3 text-sm text-amber-800">Save your booking link first. The app uses the same name.</p>}
      {on && url && (
        <div className="mt-4 flex flex-col gap-5 sm:flex-row">
          <QrCode value={url} size={132} className="shrink-0 rounded-lg border border-gray-200" label="QR code for your client app" />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 rounded-lg border border-gray-200 px-3 py-2">
              <span className="min-w-0 flex-1 truncate text-sm text-gray-900 select-all">{url}</span>
              <button type="button" onClick={async () => { try { await navigator.clipboard.writeText(url); setCopied(true); setTimeout(() => setCopied(false), 2000) } catch { toast.error('Couldn’t copy. Select the link and copy it yourself.') } }} className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-md border border-gray-200 px-3 text-sm font-medium text-gray-700 hover:bg-gray-50">
                {copied ? <><Check className="size-4 text-emerald-600" /> Copied</> : <><Copy className="size-4" /> Copy</>}
              </button>
            </div>
            <ul className="mt-3 list-disc space-y-1 ps-5 text-sm text-gray-700">
              <li>Clients sign in with a code sent to the email you have for them.</li>
              <li>For a client without an email, open their profile and choose <strong>Open on their phone</strong>.</li>
              <li>If you change your booking link, clients need the new one and sign in again.</li>
            </ul>
          </div>
        </div>
      )}
    </section>
  )
}
