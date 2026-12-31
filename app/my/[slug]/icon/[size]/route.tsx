import { ImageResponse } from 'next/og'
import { cleanSlug } from '@/lib/client-app/core'
import { appBrand } from '@/lib/client-app/server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** The salon's logo as a data URL. Only from our own file storage, and only kinds the drawing library can read. */
async function logoData(url: string | null): Promise<string | null> {
  try {
    if (!url || !process.env.NEXT_PUBLIC_SUPABASE_URL || new URL(url).origin !== new URL(process.env.NEXT_PUBLIC_SUPABASE_URL).origin) return null
    const res = await fetch(url, { signal: AbortSignal.timeout(4000) })
    const type = res.headers.get('content-type')?.split(';')[0] ?? ''
    if (!res.ok || !['image/png', 'image/jpeg'].includes(type) || Number(res.headers.get('content-length') ?? 0) > 3_000_000) return null
    const bytes = Buffer.from(await res.arrayBuffer())
    return bytes.length > 3_000_000 ? null : `data:${type};base64,${bytes.toString('base64')}`
  } catch { return null }
}

/** The app's icon: the salon's logo on white, or its initials. The middle 80% is always kept by phones. */
export async function GET(_: Request, { params }: { params: Promise<{ slug: string; size: string }> }) {
  const { slug, size } = await params
  const n = ['180', '192', '512'].includes(size) ? Number(size) : null
  const brand = n ? await appBrand(cleanSlug(slug)) : null
  if (!n || !brand) return new Response('Not found', { status: 404 })
  const logo = await logoData(brand.logo)
  const letters = brand.name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => Array.from(w)[0].toUpperCase()).join('')
  return new ImageResponse(
    (
      <div style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', background: logo ? '#ffffff' : '#3c3591', color: '#ffffff', fontSize: n * 0.4 }}>
        {/* eslint-disable-next-line @next/next/no-img-element, jsx-a11y/alt-text */}
        {logo ? <img src={logo} style={{ width: '68%', height: '68%', objectFit: 'contain' }} /> : letters}
      </div>
    ),
    { width: n, height: n, headers: { 'Cache-Control': 'public, max-age=86400' } },
  )
}
