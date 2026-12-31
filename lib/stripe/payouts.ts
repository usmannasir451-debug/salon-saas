import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { siteUrl } from '@/lib/site'
import { stripe } from './api'
import { toMinor } from './core'

/**
 * Paying salons through Stripe. The salon fills in Stripe's own short form (who they are, bank account). Stripe checks it and
 * pays them; they don't open or connect a Stripe account of their own.
 */
type Account = { id: string; details_submitted: boolean; payouts_enabled: boolean; capabilities?: { transfers?: string } }

export async function payoutFormUrl(admin: SupabaseClient, ownerId: string): Promise<{ url: string } | { error: string }> {
  const { data: s } = await admin.from('payment_settings').select('stripe_account_id').eq('owner_id', ownerId).single()
  let account = s?.stripe_account_id as string | null | undefined
  if (!account) {
    const { data: p } = await admin.from('profiles').select('email, country, salon_name').eq('id', ownerId).single()
    if (!/^[A-Z]{2}$/.test(p?.country ?? '')) return { error: 'Choose your country in Settings first' }
    const a = await stripe<Account>('POST', 'accounts', {
      type: 'express', country: p!.country, email: p!.email, capabilities: { card_payments: { requested: true }, transfers: { requested: true } },
      business_profile: { name: p!.salon_name || undefined, mcc: '7230', product_description: 'Salon and beauty services' }, metadata: { owner_id: ownerId },
    }, `account-${ownerId}`)
    if (!a.ok) { console.error('[payouts] account', a.code); return { error: a.unsure ? 'Stripe didn’t answer. Please try again.' : a.message } }
    account = a.data.id
    const { error } = await admin.rpc('admin_payment_settings', { p_owner: ownerId, p: { stripe_account_id: account } })
    if (error) return { error: 'Something went wrong. Please try again.' }
  }
  const page = `${siteUrl()}/settings/payments`
  const l = await stripe<{ url: string }>('POST', 'account_links', { account, type: 'account_onboarding', return_url: `${page}?stripe=done`, refresh_url: `${page}?stripe=again` })
  return l.ok ? { url: l.data.url } : { error: l.unsure ? 'Stripe didn’t answer. Please try again.' : l.message }
}

export async function payoutAccountReady(admin: SupabaseClient, ownerId: string): Promise<{ ready: boolean; submitted: boolean } | { error: string }> {
  const { data: s } = await admin.from('payment_settings').select('stripe_account_id, stripe_ready').eq('owner_id', ownerId).single()
  if (!s?.stripe_account_id) return { ready: false, submitted: false }
  const a = await stripe<Account>('GET', `accounts/${encodeURIComponent(s.stripe_account_id)}`)
  if (!a.ok) return { error: 'Stripe didn’t answer. Please try again.' }
  const ready = a.data.capabilities?.transfers === 'active' && a.data.payouts_enabled
  if (ready !== s.stripe_ready) await admin.rpc('admin_payment_settings', { p_owner: ownerId, p: { stripe_ready: ready } })
  return { ready, submitted: a.data.details_submitted }
}

/** Moves money the platform owes to the salon's Stripe payout account. The payout's id stops Stripe paying it twice. */
export async function sendPayout(admin: SupabaseClient, payoutId: string): Promise<{ ok: boolean; message?: string }> {
  const { data: x } = await admin.from('salon_payouts').select('id, owner_id, amount, currency, status, created_at').eq('id', payoutId).single()
  if (!x || x.status !== 'sending') return { ok: false, message: 'This payout is already finished' }
  // Stripe forgets the key after a day; a payout that is still unclear by then needs a person to look in Stripe
  if (Date.now() - new Date(x.created_at).getTime() > 20 * 3600_000) return { ok: false, message: 'Too old to repeat safely. Look for it in Stripe → Transfers.' }
  const { data: s } = await admin.from('payment_settings').select('stripe_account_id').eq('owner_id', x.owner_id).single()
  const t = await stripe<{ id: string }>('POST', 'transfers', { amount: toMinor(Number(x.amount), x.currency), currency: String(x.currency).toLowerCase(), destination: s?.stripe_account_id, metadata: { payout_id: x.id } }, `payout-${x.id}`)
  if (!t.ok && t.unsure) return { ok: false, message: 'No clear answer from Stripe. Press “Check again”: it can’t be paid twice.' }
  await admin.rpc('salon_payout_result', { p_id: x.id, p_ok: t.ok, p_transfer: t.ok ? t.data.id : null, p_error: t.ok ? null : t.message })
  return t.ok ? { ok: true } : { ok: false, message: t.message }
}
