'use client'

import { Analytics } from '@vercel/analytics/next'
import { countedUrl } from '@/lib/analytics'

/** Vercel Web Analytics for the website only. Off until NEXT_PUBLIC_WEB_ANALYTICS=1 (SETUP.md §41). */
export function VisitorCount() {
  if (process.env.NEXT_PUBLIC_WEB_ANALYTICS !== '1') return null
  return <Analytics beforeSend={(e) => { const url = countedUrl(e.url); return url ? { ...e, url } : null }} />
}
