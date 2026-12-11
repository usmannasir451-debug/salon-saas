import { NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Turns an address off for a salon's business emails. POST only (mail apps' one-click
 * unsubscribe, and the button on /unsubscribe/[token]), so link scanners can't trigger it.
 */
export async function POST(request: Request) {
  const url = new URL(request.url)
  const token = url.searchParams.get('t') ?? ''
  if (!UUID.test(token)) return NextResponse.json({ error: 'Invalid link' }, { status: 400 })
  const { error } = await createAdminClient().rpc('notification_unsubscribe', { p_token: token })
  if (error) return NextResponse.json({ error: 'Something went wrong' }, { status: 500 })
  // from the page's form: show the confirmation; from a mail app: a plain 200
  if ((request.headers.get('content-type') ?? '').includes('application/x-www-form-urlencoded') && !(await request.clone().text()).includes('List-Unsubscribe')) {
    return NextResponse.redirect(new URL(`/unsubscribe/${token}?done=1`, url.origin), 303)
  }
  return NextResponse.json({ ok: true })
}
