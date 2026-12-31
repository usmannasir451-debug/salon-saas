'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Loader2 } from 'lucide-react'
import { LanguageSwitch } from '@/components/LanguageSwitch'
import { clientText, type ClientLang } from '@/lib/client-i18n'
import type { AppBrand } from '@/lib/client-app/core'
import { ask, field, primary, SalonMark } from './shared'

export default function SignIn({ brand, lang }: { brand: AppBrand; lang: ClientLang }) {
  const { t, dir } = clientText(lang)
  const router = useRouter()
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [sent, setSent] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function send(e?: React.FormEvent) {
    e?.preventDefault()
    setBusy(true); setError(null); setCode('')
    const err = await ask(brand.slug, { action: 'code', email, lang })
    setBusy(false)
    if (err) setError(err); else setSent(true)
  }
  async function verify(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true); setError(null)
    const err = await ask(brand.slug, { action: 'verify', email, code })
    if (err) { setBusy(false); setError(err); return }
    router.refresh()   // stays busy until the app opens
  }

  return (
    <main dir={dir} lang={lang} className="flex min-h-dvh flex-col bg-[#f4f4f6] px-4 pt-[max(1rem,env(safe-area-inset-top))] pb-8">
      <div className="mx-auto flex w-full max-w-md justify-end"><LanguageSwitch lang={lang} /></div>
      <div className="mx-auto mt-[8vh] w-full max-w-md">
        <SalonMark name={brand.name} logo={brand.logo} size={56} />
        <h1 className="mt-5 text-2xl font-semibold tracking-tight text-[#16152b]"><bdi>{brand.name}</bdi></h1>
        <p className="mt-1.5 text-[15px] text-[#5c5b73]">{t('Your visits, bookings and balances in one place.')}</p>
        <section className="mt-6 rounded-xl bg-white p-5 ring-1 ring-[#e4e4ea]">
          {!sent ? (
            <form onSubmit={send} className="space-y-4" noValidate>
              <div>
                <label htmlFor="my-email" className="mb-1.5 block text-sm font-medium text-[#16152b]">{t('Your email')}</label>
                <input id="my-email" type="email" dir="ltr" inputMode="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} className={field} />
                <p className="mt-1.5 text-[13px] text-[#5c5b73]">{t('Use the email the salon has for you.')}</p>
              </div>
              {error && <p role="alert" className="text-sm text-red-700">{t(error)}</p>}
              <button disabled={busy || !email.trim()} className={primary}>{busy && <Loader2 className="size-4 animate-spin" />}{t('Email me a code')}</button>
            </form>
          ) : (
            <form onSubmit={verify} className="space-y-4" noValidate>
              <p className="text-sm text-[#45445a]">{t('If {salon} has this email for you, a 6-digit code is on its way to:', { salon: brand.name })} <bdi dir="ltr" className="font-medium text-[#16152b]">{email.trim()}</bdi></p>
              <div>
                <label htmlFor="my-code" className="mb-1.5 block text-sm font-medium text-[#16152b]">{t('Code from the email')}</label>
                <input id="my-code" dir="ltr" inputMode="numeric" autoComplete="one-time-code" autoFocus maxLength={7} value={code} onChange={(e) => setCode(e.target.value.replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))).replace(/\D/g, '').slice(0, 6))}
                  className="h-14 w-full rounded-lg border border-[#e4e4ea] text-center text-2xl font-semibold tracking-[0.35em] text-[#16152b] tabular-nums outline-none focus:border-[#3c3591] focus:ring-2 focus:ring-[#3c3591]/20" />
              </div>
              {error && <p role="alert" className="text-sm text-red-700">{t(error)}</p>}
              <button disabled={busy || code.length !== 6} className={primary}>{busy && <Loader2 className="size-4 animate-spin" />}{t('Sign in')}</button>
              <div className="flex justify-between text-sm font-medium text-[#3c3591]">
                <button type="button" onClick={() => { setSent(false); setError(null) }} className="h-10">{t('Change email')}</button>
                <button type="button" disabled={busy} onClick={() => void send()} className="h-10 disabled:opacity-60">{t('Send a new code')}</button>
              </div>
            </form>
          )}
        </section>
        <p className="mt-4 text-[13px] text-[#5c5b73]">{t('No code, or no email with the salon? Ask the team to open the app for you: they can do it on the spot.')}{brand.phone && <> <a dir="ltr" href={`tel:${brand.phone}`} className="font-medium text-[#16152b] underline">{brand.phone}</a></>}</p>
        {brand.booking && <a href={`/book/${brand.slug}`} className="mt-6 inline-block text-sm font-semibold text-[#3c3591]">{t('Book without signing in')}</a>}
      </div>
    </main>
  )
}
