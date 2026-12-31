import { NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Stops a salon's marketing emails to one address. POST only (mail apps' one-click unsubscribe and the
 * button on /unsubscribe/offers/[token]), so link scanners can't trigger it. Booking emails are not affected.
 */
export async function POST(request: Request) {
  const url = new URL(request.url)
  const token = url.searchParams.get('t') ?? ''
  if (!UUID.test(token)) return NextResponse.json({ error: 'Invalid link' }, { status: 400 })
  const { error } = await createAdminClient().rpc('campaign_unsubscribe', { p_token: token })
  if (error) return NextResponse.json({ error: 'Something went wrong' }, { status: 500 })
  if (url.searchParams.get('page') === '1') return NextResponse.redirect(new URL(`/unsubscribe/offers/${token}?done=1`, url.origin), 303)
  return NextResponse.json({ ok: true })
}
