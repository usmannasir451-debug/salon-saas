'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Check, Phone } from 'lucide-react'
import { FormFill, type Filled } from '@/components/forms/FormFill'
import { LanguageSwitch } from '@/components/LanguageSwitch'
import { clientText, type ClientLang } from '@/lib/client-i18n'
import { formError, type PublicForm } from '@/lib/forms'

export default function FormPageView({ token, data, inSalon, lang }: { token: string; data: PublicForm; inSalon: boolean; lang: ClientLang }) {
  const { t, dir } = clientText(lang)
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState(false)
  const b = data.business

  async function submit(f: Filled) {
    if (!data.form) return
    setBusy(true); setError(null)
    try {
      const r = await fetch(`/api/form/${token}`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ version: data.form.version, answers: f.answers, name: f.name, signature: f.signature }) })
      const j = (await r.json().catch(() => ({}))) as { code?: string; error?: string }
      if (r.ok || j.code === 'ALREADY_SIGNED') { setDone(true); window.scrollTo({ top: 0 }) }
      else {
        setError(t(j.error ?? formError(null)))
        if (j.code === 'FORM_CHANGED') router.refresh()   // load the new wording; what was answered stays on screen
      }
    } catch { setError(t('No connection. Your answers are still here: please try again.')) }
    setBusy(false)
  }

  const signed = done || data.status === 'signed'
  return (
    <main dir={dir} lang={lang} className="min-h-screen bg-[#f7f7fa] px-4 py-8">
      <div className="mx-auto max-w-xl">
        <div className="mb-5 flex items-center gap-3">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {b.logo ? <img src={b.logo} alt={b.name} className="h-11 max-w-[140px] rounded-xl bg-white object-contain p-1 ring-1 ring-black/5" />
            : <div className="flex size-11 items-center justify-center rounded-xl bg-[#3c3591] text-sm font-bold text-white">{b.name.slice(0, 2).toUpperCase()}</div>}
          <p className="font-semibold text-gray-900">{b.name}</p>
          {!signed && <LanguageSwitch lang={lang} className="ms-auto" />}
        </div>
        <section className="rounded-2xl bg-white p-5 ring-1 ring-gray-200 sm:p-7">
          {signed ? (
            <div className="py-8 text-center" role="status">
              <div className="mx-auto flex size-14 items-center justify-center rounded-full bg-emerald-50"><Check className="size-7 text-emerald-700" /></div>
              <h1 className="mt-4 text-2xl font-bold text-gray-900">{done ? t('Thank you') : t('This form is already signed')}</h1>
              <p className="mt-2 text-[15px] text-gray-600">{inSalon ? t('Please hand the device back to the team.') : t('{salon} has your form. If anything changes before your visit, please tell them.', { salon: b.name })}</p>
              {!inSalon && <p className="mt-2 text-sm text-gray-500">{t('You can ask the salon for a copy at any time.')}</p>}
            </div>
          ) : (
            <>
              <p className="text-sm text-gray-500">{t('Hi {name},', { name: data.first_name })}</p>
              <h1 className="mt-1 mb-5 text-2xl font-bold text-gray-900">{data.form!.name}</h1>
              <FormFill form={data.form!} version={data.form!.version} requireSignature={data.form!.require_signature} lang={lang} busy={busy} error={error} onSubmit={submit} />
              <p className="mt-4 text-center text-xs text-gray-500">{t('Your answers go only to {salon}.', { salon: b.name })}</p>
            </>
          )}
        </section>
        {b.phone && !inSalon && <a href={`tel:${b.phone.replace(/[^\d+]/g, '')}`} className="mt-6 flex items-center justify-center gap-2 text-sm text-gray-600"><Phone className="size-4" /> <span dir="ltr">{b.phone}</span></a>}
        <p className="mt-8 text-center text-xs text-gray-400">{t('Powered by SnipForce')}</p>
      </div>
    </main>
  )
}
