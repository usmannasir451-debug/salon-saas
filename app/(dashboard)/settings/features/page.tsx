'use client'

import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { ArrowLeft, Loader2 } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { useUserContext } from '@/components/RoleContext'
import { FEATURES, resolveFeatures, type FeatureKey, type FeatureMap } from '@/lib/features-core'
import { Button } from '@/components/ui/button'

/** Settings → Features: switch optional capabilities on or off for the whole salon. */
export default function FeaturesPage() {
  const { role, ownerId } = useUserContext()
  const router = useRouter()
  const sb = useMemo(() => createClient(), [])
  const [state, setState] = useState<'loading' | 'ready' | 'missing'>('loading')
  const [saved, setSaved] = useState<FeatureMap | null>(null)
  const [draft, setDraft] = useState<FeatureMap | null>(null)
  const [loyalty, setLoyalty] = useState<{ on: boolean; saved: boolean } | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (role !== 'owner') { router.replace('/dashboard'); return }
    if (!ownerId) return
    void (async () => {
      const [f, l] = await Promise.all([
        sb.from('profiles').select('features').eq('id', ownerId).single(),
        sb.from('profiles').select('loyalty_enabled').eq('id', ownerId).single(),
      ])
      if (f.error) { setState('missing'); return }
      const m = resolveFeatures((f.data as { features?: unknown }).features)
      setSaved(m); setDraft(m)
      if (!l.error) setLoyalty({ on: !!l.data?.loyalty_enabled, saved: !!l.data?.loyalty_enabled })
      setState('ready')
    })()
  }, [role, ownerId, router, sb])

  const dirty = !!draft && !!saved && (Object.keys(FEATURES) as FeatureKey[]).some((k) => draft[k] !== saved[k]) || (!!loyalty && loyalty.on !== loyalty.saved)

  async function save() {
    if (!draft) return
    setBusy(true)
    const { error } = await sb.from('profiles').update({ features: draft, ...(loyalty ? { loyalty_enabled: loyalty.on } : {}) }).eq('id', ownerId)
    setBusy(false)
    if (error) { toast.error(error.message); return }
    setSaved(draft)
    if (loyalty) setLoyalty({ ...loyalty, saved: loyalty.on })
    toast.success('Features saved')
    router.refresh()   // the menu and checkout pick the change up straight away
  }

  const groups = Array.from(new Set(Object.values(FEATURES).map((f) => f.group)))

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <Link href="/settings" className="inline-flex items-center gap-1 text-sm text-gray-500 hover:text-gray-800"><ArrowLeft className="size-4" /> Settings</Link>
        <h1 className="mt-2 text-2xl font-semibold text-gray-900">Features</h1>
        <p className="mt-1 text-sm text-gray-500">Turn on only what your salon uses. Switching a feature off hides it from checkout and menus; nothing already recorded is deleted.</p>
      </div>

      {state === 'loading' && <div className="flex justify-center py-16"><Loader2 className="size-5 animate-spin text-gray-400" /></div>}
      {state === 'missing' && (
        <p className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          Feature switches need the 10 Dec database update (<code>20261210_pos_foundations.sql</code>). Until then every feature stays on.
        </p>
      )}

      {state === 'ready' && draft && groups.map((g) => (
        <section key={g} className="rounded-xl border border-gray-200 bg-white">
          <h2 className="border-b border-gray-100 px-5 py-3 text-sm font-semibold text-gray-900">{g}</h2>
          <ul className="divide-y divide-gray-100">
            {(Object.keys(FEATURES) as FeatureKey[]).filter((k) => FEATURES[k].group === g).map((k) => (
              <Row key={k} id={`f-${k}`} label={FEATURES[k].label} hint={FEATURES[k].hint} on={draft[k]} onChange={(v) => setDraft({ ...draft, [k]: v })} />
            ))}
            {g === 'Checkout' && loyalty && (
              <Row id="f-loyalty" label="Loyalty points" hint="Clients earn points on each sale and spend them at checkout. Rates are set in Settings → Loyalty." on={loyalty.on} onChange={(v) => setLoyalty({ ...loyalty, on: v })} />
            )}
          </ul>
        </section>
      ))}

      {state === 'ready' && (
        <div className="sticky bottom-4 flex justify-end">
          <Button onClick={save} disabled={!dirty || busy}>{busy && <Loader2 className="mr-1.5 size-4 animate-spin" />}Save changes</Button>
        </div>
      )}
    </div>
  )
}

function Row({ id, label, hint, on, onChange }: { id: string; label: string; hint: string; on: boolean; onChange: (v: boolean) => void }) {
  return (
    <li className="flex items-start justify-between gap-6 px-5 py-4">
      <label htmlFor={id} className="cursor-pointer">
        <span className="block text-sm font-medium text-gray-900">{label}</span>
        <span className="mt-0.5 block text-[13px] leading-snug text-gray-500">{hint}</span>
      </label>
      <button id={id} type="button" role="switch" aria-checked={on} onClick={() => onChange(!on)}
        className={`relative mt-0.5 h-6 w-11 shrink-0 rounded-full transition-colors ${on ? 'bg-primary' : 'bg-gray-300'}`}>
        <span className={`absolute top-0.5 size-5 rounded-full bg-white shadow transition-transform ${on ? 'translate-x-[22px]' : 'translate-x-0.5'}`} />
      </button>
    </li>
  )
}
