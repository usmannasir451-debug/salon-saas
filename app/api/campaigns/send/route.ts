import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { emailConfigured } from '@/lib/email'
import { runCampaigns } from '@/lib/campaigns/run'
import { campaignError } from '@/lib/campaigns/core'

export const runtime = 'nodejs'
export const maxDuration = 60

/**
 * POST { id, at? }: send a one-off campaign now, or at a given time. The database checks who may do it.
 * "Now" starts right away; what doesn't fit in this request goes out with the next runs of the job.
 */
export async function POST(request: Request) {
  const sb = await createClient()
  const { data: { user } } = await sb.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Please sign in' }, { status: 401 })
  if (!emailConfigured()) return NextResponse.json({ error: 'Email isn’t set up yet, so campaigns can’t be sent.' }, { status: 503 })
  const { id, at } = (await request.json().catch(() => ({}))) as { id?: string; at?: string | null }
  if (!id || !/^[0-9a-f-]{36}$/i.test(id) || (at && Number.isNaN(Date.parse(at)))) return NextResponse.json({ error: campaignError('INVALID_CAMPAIGN') }, { status: 400 })

  const { error } = await sb.rpc('campaign_schedule', { p_id: id, p_at: at ?? null })
  if (error) return NextResponse.json({ error: campaignError(error.message) }, { status: 400 })
  if (at) return NextResponse.json({ ok: true, scheduled: true })
  try {
    const r = await runCampaigns(createAdminClient(), { campaignId: id, maxEmails: 300 })
    if (r.errors.length) console.error('[api/campaigns/send]', r.errors)
    return NextResponse.json({ ok: true, queued: r.queued, sent: r.sent })
  } catch (e) {
    console.error('[api/campaigns/send]', e)
    return NextResponse.json({ ok: true, queued: null, sent: 0 })   // scheduled: the job picks it up
  }
}
