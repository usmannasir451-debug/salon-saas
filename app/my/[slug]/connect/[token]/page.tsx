import type { Metadata } from 'next'
import { cleanSlug, isLinkToken } from '@/lib/client-app/core'
import { appBrand } from '@/lib/client-app/server'
import { clientPage } from '@/lib/client-lang'
import { ClientWords } from '@/components/ClientWords'
import Connect from './Connect'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = { title: { absolute: 'Open your app' }, robots: { index: false, follow: false }, referrer: 'no-referrer' }

/** The team's one-time link. Opening it does nothing yet: chat apps open links by themselves to show a preview. */
export default async function ConnectPage({ params, searchParams }: { params: Promise<{ slug: string; token: string }>; searchParams: Promise<{ lang?: string }> }) {
  const { slug, token } = await params
  const [brand, { lang, words }] = await Promise.all([appBrand(cleanSlug(slug)), clientPage((await searchParams).lang)])
  return <ClientWords lang={lang} words={words}><Connect brand={isLinkToken(token) ? brand : null} token={token} /></ClientWords>
}
