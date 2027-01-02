'use client'

import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { createClient } from '@/lib/supabase/client'
import { useUserContext } from '@/components/RoleContext'
import { LANG_NAMES, langOf, withLang, type ClientLang } from '@/lib/client-i18n'

/**
 * The salon's own language: used for clients whose language isn't known (booked by phone or at the desk).
 * It is the language part of profiles.locale, so it also decides how dates and amounts are written.
 * Arabic isn't offered here for that reason: it would put Arabic month names into the English team screens.
 */
const OPTIONS = Object.entries(LANG_NAMES).filter(([v]) => v !== 'ar') as [ClientLang, string][]

export function ClientLanguage() {
  const { ownerId } = useUserContext()
  const [me, setMe] = useState<{ locale: string | null; country: string | null } | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let on = true
    createClient().from('profiles').select('locale, country').eq('id', ownerId).single().then(({ data }) => { if (on && data) setMe(data) })
    return () => { on = false }
  }, [ownerId])
  if (!me) return null

  async function save(lang: ClientLang) {
    const locale = withLang(me!.locale, me!.country, lang)
    setBusy(true)
    const { error } = await createClient().from('profiles').update({ locale }).eq('id', ownerId)
    setBusy(false)
    if (error) { toast.error('Could not save the language. Please try again.'); return }
    setMe({ ...me!, locale }); toast.success(`Saved: ${LANG_NAMES[lang]}`)
  }

  return (
    <section className="mt-6 flex flex-wrap items-center justify-between gap-4 rounded-xl border border-gray-200 bg-white p-5">
      <div className="max-w-xl">
        <h2 id="client-language" className="font-semibold text-gray-900">Your clients’ language</h2>
        <p className="mt-1 text-sm text-gray-500">Clients see booking pages in the language of their phone and can change it. Emails use the language they booked in. For everyone else, such as clients you book yourself, emails use this one.</p>
        <p className="mt-1 text-xs text-gray-500">It also sets how dates and amounts are written. The services, notes and forms you write are shown as you wrote them.</p>
      </div>
      <select aria-labelledby="client-language" value={langOf(me.locale) ?? 'en'} disabled={busy} onChange={(e) => save(e.target.value as ClientLang)}
        className="h-10 rounded-lg border border-gray-200 bg-white px-3 text-sm outline-none focus:border-primary focus:ring-3 focus:ring-primary/15">
        {langOf(me.locale) === 'ar' && <option value="ar">{LANG_NAMES.ar}</option>}
        {OPTIONS.map(([v, name]) => <option key={v} value={v}>{name}</option>)}
      </select>
    </section>
  )
}
