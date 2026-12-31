'use client'

import { useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Languages } from 'lucide-react'
import { LANG_COOKIE, type ClientLang } from '@/lib/client-i18n'

/** Switches a client page between English and Arabic. What's been entered so far stays. */
export function LanguageSwitch({ lang, className = '' }: { lang: ClientLang; className?: string }) {
  const router = useRouter()
  const [busy, start] = useTransition()
  const other = lang === 'ar' ? 'en' : 'ar'
  return (
    <button type="button" lang={other} disabled={busy}
      onClick={() => {
        document.cookie = `${LANG_COOKIE}=${other}; path=/; max-age=31536000; samesite=lax`
        start(() => router.refresh())
      }}
      className={`inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full bg-white/80 px-3 text-sm font-medium text-[#3c3591] ring-1 ring-[#e2dcf5] hover:bg-white disabled:opacity-60 ${className}`}>
      <Languages className="size-4" aria-hidden />{other === 'ar' ? 'العربية' : 'English'}
    </button>
  )
}
