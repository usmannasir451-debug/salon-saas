'use client'

import { useState } from 'react'
import { Loader2 } from 'lucide-react'
import { clientText, type ClientLang } from '@/lib/client-i18n'
import type { AppBrand } from '@/lib/client-app/core'
import { ask, MY_ERRORS, primary, SalonMark } from '../../shared'

export default function Connect({ brand, token, lang }: { brand: AppBrand | null; token: string; lang: ClientLang }) {
  const { t, dir } = clientText(lang)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(brand ? null : MY_ERRORS.LINK_USED)
  async function open() {
    setBusy(true); setError(null)
    const err = await ask(brand!.slug, { action: 'connect', token })
    if (err) { setBusy(false); setError(err) } else window.location.replace(`/my/${brand!.slug}`)
  }
  return (
    <main dir={dir} lang={lang} className="flex min-h-dvh items-center justify-center bg-[#f4f4f6] px-4">
      <div className="w-full max-w-sm rounded-xl bg-white p-6 ring-1 ring-[#e4e4ea]">
        {brand && <SalonMark name={brand.name} logo={brand.logo} size={56} />}
        {brand && <h1 className="mt-4 text-xl font-semibold text-[#16152b]"><bdi>{brand.name}</bdi></h1>}
        {brand && <p className="mt-1.5 text-[15px] text-[#5c5b73]">{t('This opens your own visits, bookings and balances on this phone.')}</p>}
        {error && <p role="alert" className="mt-4 text-sm text-red-700">{t(error)}</p>}
        {brand && error !== MY_ERRORS.LINK_USED && <button type="button" disabled={busy} onClick={() => void open()} className={`mt-5 ${primary}`}>{busy && <Loader2 className="size-4 animate-spin" />}{t('Open my app')}</button>}
        {brand && error === MY_ERRORS.LINK_USED && <a href={`/my/${brand.slug}`} className={`mt-5 ${primary}`}>{t('Sign in with email')}</a>}
      </div>
    </main>
  )
}
