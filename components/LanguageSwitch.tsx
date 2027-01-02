'use client'

import { useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Languages } from 'lucide-react'
import { LANG_COOKIE, LANG_NAMES } from '@/lib/client-i18n'
import { useClientText } from '@/components/ClientWords'

/** Switches a client page to another language. What's been entered so far stays. `site` = in the colours of the salon's booking website. */
export function LanguageSwitch({ className = '', site = false }: { className?: string; site?: boolean }) {
  const router = useRouter()
  const { t, lang } = useClientText()
  const [busy, start] = useTransition()
  return (
    <label className={`relative inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full ps-3 pe-3 text-sm font-medium ring-1 focus-within:ring-2 ${site
      ? 'bg-[var(--bs-surface)] text-[var(--bs-text)] ring-[var(--bs-border)] focus-within:ring-[var(--bs-primary)]'
      : 'bg-white/80 text-[#3c3591] ring-[#e2dcf5] focus-within:ring-[#3c3591] hover:bg-white'} ${busy ? 'opacity-60' : ''} ${className}`}>
      <Languages className="size-4" aria-hidden /><span aria-hidden className="uppercase sm:hidden">{lang}</span><span aria-hidden className="max-sm:hidden">{LANG_NAMES[lang]}</span>
      {/* the phone's own list, laid invisibly over the button. 16px text stops iPhones zooming in. */}
      <select aria-label={`${t('Language')}${lang === 'en' ? '' : ' / Language'}`} value={lang} disabled={busy}
        onChange={(e) => {
          document.cookie = `${LANG_COOKIE}=${e.target.value}; path=/; max-age=31536000; samesite=lax`
          start(() => router.refresh())
        }}
        className="absolute inset-0 size-full cursor-pointer appearance-none text-base opacity-0">
        {Object.entries(LANG_NAMES).map(([v, name]) => <option key={v} value={v} lang={v}>{name}</option>)}
      </select>
    </label>
  )
}
