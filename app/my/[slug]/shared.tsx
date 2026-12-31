'use client'

import { useState } from 'react'

export const primary = 'inline-flex h-12 w-full items-center justify-center gap-2 rounded-lg bg-[#3c3591] px-4 text-[15px] font-semibold text-white hover:bg-[#2f2978] disabled:opacity-60'
export const secondary = 'inline-flex h-11 items-center justify-center gap-2 rounded-lg bg-white px-4 text-sm font-semibold text-[#16152b] ring-1 ring-[#e4e4ea] hover:bg-[#fafafc] disabled:opacity-60'
export const field = 'h-12 w-full rounded-lg border border-[#e4e4ea] bg-white px-3 text-base text-[#16152b] outline-none focus:border-[#3c3591] focus:ring-2 focus:ring-[#3c3591]/20 rtl:text-right'

export const MY_ERRORS: Record<string, string> = {
  CODE_WRONG: 'That code isn’t right or has expired. Check the latest email, or ask for a new code.',
  LINK_USED: 'This link has already been used or has expired. Please ask the salon for a new one.',
  TOO_MANY: 'Too many tries. Please wait a few minutes.',
  INVALID_EMAIL: 'Please enter a valid email address.',
  INVALID_BIRTHDAY: 'Please enter a valid date.',
  ALREADY_RATED: 'You’ve already rated this visit.',
  UNAVAILABLE: 'Signing in isn’t possible right now. Please try again later.',
}
export const myError = (code: unknown) => MY_ERRORS[String(code)] ?? 'Something went wrong. Please try again.'

/** Asks the server. Returns null when it worked, otherwise what to tell the client (in English, for t()). */
export async function ask(slug: string, body: Record<string, unknown>): Promise<string | null> {
  try {
    const r = await fetch(`/api/my/${slug}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    if (r.ok) return null
    const code = ((await r.json().catch(() => ({}))) as { error?: string }).error
    if (code === 'SIGNED_OUT') { window.location.href = `/my/${slug}`; return null }
    return myError(code)
  } catch { return 'Network error — please check your connection and try again.' }
}

export function SalonMark({ name, logo, size = 44 }: { name: string; logo: string | null; size?: number }) {
  const [broken, setBroken] = useState(false)
  // eslint-disable-next-line @next/next/no-img-element
  if (logo && !broken) return <img src={logo} alt="" onError={() => setBroken(true)} style={{ height: size }} className="max-w-[150px] shrink-0 rounded-lg bg-white object-contain p-1 ring-1 ring-[#e4e4ea]" />
  return <span aria-hidden style={{ height: size, width: size }} className="flex shrink-0 items-center justify-center rounded-lg bg-[#3c3591] text-sm font-semibold text-white">{name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => Array.from(w)[0]).join('').toUpperCase()}</span>
}
