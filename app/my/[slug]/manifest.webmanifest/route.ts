import { cleanSlug } from '@/lib/client-app/core'
import { appBrand } from '@/lib/client-app/server'

export const dynamic = 'force-dynamic'

/** Makes the salon's page installable, with the salon's own name and icon. */
export async function GET(_: Request, { params }: { params: Promise<{ slug: string }> }) {
  const brand = await appBrand(cleanSlug((await params).slug))
  if (!brand) return new Response('Not found', { status: 404 })
  const start = `/my/${brand.slug}`
  return Response.json({
    id: start, name: brand.name, short_name: brand.name.slice(0, 30), start_url: start,
    scope: '/',   // booking, forms and receipts open inside the app too
    display: 'standalone', background_color: '#f4f4f6', theme_color: '#f4f4f6',
    icons: [192, 512].flatMap((s) => ['any', 'maskable'].map((purpose) => ({ src: `${start}/icon/${s}`, sizes: `${s}x${s}`, type: 'image/png', purpose }))),
  }, { headers: { 'Content-Type': 'application/manifest+json', 'Cache-Control': 'public, max-age=3600' } })
}
