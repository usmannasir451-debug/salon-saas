import { NextResponse } from 'next/server'
import crypto from 'node:crypto'
import { createAdminClient } from '@/lib/supabase/admin'
import { runNotifications } from '@/lib/notify/run'
import { runCampaigns } from '@/lib/campaigns/run'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

/**
 * Business notifications: inventory alerts, shift summaries, alerts and the daily / weekly / monthly reports;
 * then client campaigns (last, so they never delay the rest).
 * Called every 15 minutes by Supabase pg_cron (SETUP.md §25) with `Authorization: Bearer <CRON_SECRET>`.
 */
function authorized(request: Request): boolean {
  const secret = process.env.CRON_SECRET
  if (!secret) return false
  const got = (request.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '')
  const a = Buffer.from(got)
  const b = Buffer.from(secret)
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

async function run(request: Request) {
  if (!authorized(request)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  try {
    const admin = createAdminClient()
    const result = await runNotifications(admin)
    const campaigns = await runCampaigns(admin).catch((e) => ({ due: 0, queued: 0, sent: 0, failed: 0, errors: [e instanceof Error ? e.message : String(e)] }))
    if (campaigns.errors.length) console.error('[cron/campaigns]', campaigns.errors.slice(0, 10))
    if (result.errors.length) console.error('[cron/notifications]', result.errors.slice(0, 10))
    return NextResponse.json({ ...result, errors: result.errors.length, campaigns: { ...campaigns, errors: campaigns.errors.length } })
  } catch (e) {
    console.error('[cron/notifications] failed', e)
    return NextResponse.json({ error: 'Notification run failed' }, { status: 500 })
  }
}

export const POST = run
export const GET = run
