import { NextResponse } from 'next/server'
import crypto from 'node:crypto'
import { createAdminClient } from '@/lib/supabase/admin'
import type { AppointmentEmailData } from '@/lib/client-emails'
import { bookingLangs, sendReminderEmail, waitingForms } from '@/lib/reminders'
import { emailConfigured } from '@/lib/email'
import { runTexts, textsConfigured } from '@/lib/texts/run'
import { runPush } from '@/lib/client-app/notify'
import { pushConfig } from '@/lib/client-app/webpush'
import { runPayments } from '@/lib/stripe/payments'
import { paymentsConfigured } from '@/lib/stripe/api'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * Gives unpaid online bookings back and sends waiting refunds, then sends appointment reminders: phone notifications, then emails, then texts. Called every 15 minutes by Supabase pg_cron
 * (see SETUP.md §7) with `Authorization: Bearer <CRON_SECRET>`.
 * claim_due_reminders() marks appointments as sent atomically; if an email
 * fails we clear the mark so the next run retries it.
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
  const texts = textsConfigured()
  if (!emailConfigured() && !texts.sms && !texts.whatsapp && !pushConfig() && !paymentsConfigured()) return NextResponse.json({ error: 'Email is not configured' }, { status: 503 })

  const admin = createAdminClient()
  // unpaid times go back first, so nobody is reminded of a booking that was never paid; also sends waiting refunds
  const payments = await runPayments(admin)
  // phone notifications first: they're quick, and a slow email run can't hold them back
  const push = await runPush(admin)
  if (push.error) console.error('[cron/reminders] notifications', push.error)
  const email = emailConfigured() ? await runEmails(admin) : null
  // texts still go out when the emails couldn't, and the other way round
  const text = await runTexts(admin)
  if (text.error) console.error('[cron/reminders] texts', text.error)
  if (email && 'error' in email) return NextResponse.json({ ...email, texts: text, push, payments }, { status: 500 })
  return NextResponse.json({ ...email, texts: text, push, payments })
}

async function runEmails(admin: ReturnType<typeof createAdminClient>) {
  const { data, error } = await admin.rpc('claim_due_reminders', { p_limit: 200 })
  if (error) {
    console.error('[cron/reminders] claim failed', error.message)
    return { error: 'Claim failed' }
  }

  const rows = (data ?? []) as (AppointmentEmailData & { appointment_id: string; owner_id: string })[]
  // salon logos for the email header
  const owners = Array.from(new Set(rows.map((r) => r.owner_id).filter(Boolean)))
  if (owners.length) {
    const { data: logos } = await admin.from('profiles').select('id, salon_logo_url').in('id', owners)
    const map = new Map(((logos ?? []) as { id: string; salon_logo_url: string | null }[]).map((p) => [p.id, p.salon_logo_url]))
    for (const r of rows) r.salon_logo_url = map.get(r.owner_id) ?? null
  }
  // each appointment's private "manage my booking" link
  if (rows.length) {
    const { data: tokens } = await admin.from('appointments').select('id, manage_token').in('id', rows.map((r) => r.appointment_id))
    const tmap = new Map(((tokens ?? []) as { id: string; manage_token: string | null }[]).map((t) => [t.id, t.manage_token]))
    for (const r of rows) r.manage_token = tmap.get(r.appointment_id) ?? null
  }
  // each client's own language
  const langs = await bookingLangs(admin, rows.map((r) => r.appointment_id))
  for (const r of rows) r.client_lang = langs.get(r.appointment_id) ?? null

  let sent = 0
  const failed: string[] = []

  // send in small parallel batches to stay well inside Resend's rate limits
  for (let i = 0; i < rows.length; i += 5) {
    const batch = rows.slice(i, i + 5)
    const results = await Promise.all(batch.map(async (r) => sendReminderEmail({ ...r, forms: await waitingForms(admin, r.manage_token) })))
    results.forEach((res, j) => (res.error ? failed.push(batch[j].appointment_id) : sent++))
  }

  if (failed.length) {
    await admin.from('appointments').update({ reminder_sent_at: null }).in('id', failed)
    console.error(`[cron/reminders] ${failed.length} reminder(s) failed; will retry next run`)
  }

  return { claimed: rows.length, sent, failed: failed.length }
}

export const POST = run
export const GET = run
