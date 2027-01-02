'use client'

import { useEffect, useMemo, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import type { BookingPageData } from '@/lib/booking'
import { resolveSite, siteErrorMessage, type SiteConfig } from '@/lib/booking-site'
import BookingSite from '../book/[slug]/BookingSite'
import '../book/booking-site.css'
import '../book/site-fonts.css'

/** Message the website builder sends into this frame with the design being edited. */
export type PreviewMessage = { type: 'sf-site-config'; config: SiteConfig }

/**
 * Live preview of the salon's booking website, shown inside the builder (an iframe, so phone sizes
 * behave exactly like a real phone). Real services, team, hours and times; booking itself is off.
 */
export default function BookingPreviewPage() {
  const sb = useMemo(() => createClient(), [])
  const [data, setData] = useState<BookingPageData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [config, setConfig] = useState<SiteConfig | null>(null)

  useEffect(() => {
    let alive = true
    sb.rpc('booking_site_preview').then(({ data: d, error: e }) => {
      if (!alive) return
      if (e) { setError(siteErrorMessage(e.message)); return }
      if (!d) { setError('Your salon profile could not be loaded.'); return }
      const page = d as BookingPageData
      setData(page)
      setConfig((cur) => cur ?? ((page.site?.config as SiteConfig | null) ?? {}))
    })
    return () => { alive = false }
  }, [sb])

  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      if (e.origin !== window.location.origin) return
      const m = e.data as PreviewMessage
      if (m && m.type === 'sf-site-config' && m.config && typeof m.config === 'object') setConfig(m.config)
    }
    window.addEventListener('message', onMsg)
    // tell the builder we're ready for the current design
    window.parent?.postMessage({ type: 'sf-preview-ready' }, window.location.origin)
    return () => window.removeEventListener('message', onMsg)
  }, [])

  if (error) return <div className="flex min-h-screen items-center justify-center p-6 text-center text-sm text-gray-600">{error}</div>
  if (!data) return <div className="flex min-h-screen items-center justify-center"><Loader2 className="h-6 w-6 animate-spin text-gray-400" /></div>

  const site = resolveSite(config, data.business)
  return <BookingSite slug={data.site?.slug ?? 'preview'} data={data} site={site} preview />
}
