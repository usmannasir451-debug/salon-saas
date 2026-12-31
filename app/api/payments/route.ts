import { NextResponse } from 'next/server'
import { adminEmails } from '@/lib/auth/admin'
import { detailsTable, emailLayout, sendEmail } from '@/lib/email'
import { siteUrl } from '@/lib/site'
import { createAdminClient } from '@/lib/supabase/admin'
import { createClient } from '@/lib/supabase/server'
import { paymentsConfigured } from '@/lib/stripe/api'
import { runRefunds } from '@/lib/stripe/payments'
import { payoutAccountReady, payoutFormUrl } from '@/lib/stripe/payouts'

export const runtime = 'nodejs'
export const maxDuration = 60

const ERR: Record<string, string> = {
  NOT_ALLOWED: 'You don’t have permission to do that',
  REASON_REQUIRED: 'Add a reason (at least 3 characters)',
  REFUND_TOO_HIGH: 'That’s more than is left of this payment',
  NOTHING_TO_REFUND: 'There is nothing left to refund on this payment',
  INVALID_ACCOUNT: 'Check the name and the account number',
}
const fail = (message: string, status = 400) => NextResponse.json({ error: ERR[Object.keys(ERR).find((k) => message.includes(k)) ?? ''] ?? 'Something went wrong. Please try again.' }, { status })

/** The salon's actions around online payments. Who may do what is decided in the database, as the signed-in person. */
export async function POST(request: Request) {
  // our own pages only: another website can't make a signed-in person's browser do this
  const origin = request.headers.get('origin')
  if (origin && new URL(origin).host !== request.headers.get('host')) return NextResponse.json({ error: 'Not allowed' }, { status: 403 })
  const sb = await createClient()
  const { data: { user } } = await sb.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Please sign in again' }, { status: 401 })
  const b = (await request.json().catch(() => ({}))) as Record<string, unknown>
  const admin = createAdminClient()

  if (b.action === 'refund') {
    const amount = b.amount == null ? null : Number(b.amount)
    if (amount !== null && !Number.isFinite(amount)) return fail('REFUND_TOO_HIGH')
    const { data, error } = await sb.rpc('online_refund_request', { p_id: String(b.id ?? ''), p_amount: amount, p_reason: String(b.reason ?? '') })
    if (error) { console.error('[payments] refund', error.message); return fail(error.message) }
    const { data: r } = await admin.from('online_refunds').select('id, owner_id').eq('id', (data as { refund_id: string }).refund_id).single()
    if (r) await runRefunds(admin, r.owner_id)
    const { data: after } = await admin.from('online_refunds').select('status, error').eq('id', (data as { refund_id: string }).refund_id).single()
    if (after?.status === 'failed') return NextResponse.json({ error: `The refund was refused: ${after.error ?? 'no reason given'}` }, { status: 409 })
    return NextResponse.json({ ok: true, sent: after?.status === 'done' })
  }

  if (b.action === 'request') {
    const { data: first, error } = await sb.rpc('payment_request')
    if (error) return fail(error.message)
    const to = adminEmails()
    if (first && to.length) {
      const { data: p } = await admin.from('profiles').select('salon_name, email, country, created_at').eq('id', user.id).single()
      await sendEmail({ to, subject: `Online payments: ${p?.salon_name ?? p?.email} asks to start`,
        html: emailLayout('A salon wants to take online payments', `${detailsTable([['Salon', p?.salon_name], ['Email', p?.email], ['Country', p?.country], ['Customer since', p?.created_at ? String(p.created_at).slice(0, 10) : null]])}
          <p>Check that this is a real business before you approve it.</p><p><a href="${siteUrl()}/admin?tab=payments">Open payments →</a></p>`) })
    }
    return NextResponse.json({ ok: true })
  }

  if (b.action === 'bank') {
    const { error } = await sb.rpc('payout_details_save', { p: { name: b.name, account: b.account, bank: b.bank, swift: b.swift } })
    if (error) return fail(error.message)
    if (user.email) {
      await sendEmail({ to: user.email, subject: 'Your payout bank details were changed',
        html: emailLayout('Your payout bank details were changed', `<p>The bank account we pay your online payments to was just changed. The new account ends in <strong>${String(b.account ?? '').replace(/[^A-Za-z0-9]/g, '').slice(-4)}</strong>.</p>
          <p>For your safety no payout goes to a new account in the first 3 days.</p><p><strong>Wasn’t this you?</strong> Change your password now and reply to this email.</p>`) })
    }
    return NextResponse.json({ ok: true })
  }

  if (b.action === 'stripe_form' || b.action === 'stripe_check') {
    if (!paymentsConfigured()) return NextResponse.json({ error: 'Online payments aren’t set up yet' }, { status: 503 })
    // only the owner's own row can be reached: the id is the signed-in person's
    const { data: st, error } = await sb.rpc('payment_settings_get')
    if (error) return fail(error.message)
    if (!(st as { approved: boolean }).approved) return NextResponse.json({ error: 'Your salon isn’t approved for online payments yet' }, { status: 409 })
    const r = b.action === 'stripe_form' ? await payoutFormUrl(admin, user.id) : await payoutAccountReady(admin, user.id)
    return NextResponse.json(r, { status: 'error' in r ? 502 : 200 })
  }
  return NextResponse.json({ error: 'Unknown action' }, { status: 400 })
}
