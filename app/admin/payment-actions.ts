'use server'

import { getAdminUser } from '@/lib/auth/admin'
import { createAdminClient } from '@/lib/supabase/admin'
import { paymentsConfigured, stripeLive } from '@/lib/stripe/api'
import { payoutAccountReady, sendPayout } from '@/lib/stripe/payouts'

const DENIED = { error: 'Not authorized' }
const MSG: Record<string, string> = {
  NOT_ENOUGH: 'That’s more than is ready to be paid out',
  STRIPE_NOT_READY: 'The salon hasn’t finished Stripe’s form yet',
  NO_BANK_DETAILS: 'The salon hasn’t given its bank details yet',
  DETAILS_JUST_CHANGED: 'The bank details were changed less than 3 days ago. Wait, and check with the salon by phone.',
  REFERENCE_REQUIRED: 'Enter the reference of your bank transfer',
}
const message = (m: string) => MSG[Object.keys(MSG).find((k) => m.includes(k)) ?? ''] ?? 'Something went wrong. Please try again.'

export type AdminPayments = {
  configured: boolean; live: boolean; missing?: boolean
  salons: { owner_id: string; name: string; email: string; country: string | null; joined: string; currency: string; approved_currency: string | null; approved: boolean; requested_at: string | null; paused_reason: string | null
    deposits_on: boolean; max_payment: number; monthly_limit: number; fee_percent: number; fee_fixed: number; hold_days: number
    payout_details: { name: string; account: string; bank: string; swift: string } | null; payout_changed_at: string | null; stripe_account_id: string | null; stripe_ready: boolean
    taken_30d: number; disputes: number; balances: { currency: string; balance: number; available: number; under_review: number }[] }[]
  review: { id: string; salon: string; client: string; email: string | null; amount: number; currency: string; reason: string | null; risk: string | null; card: string; status: string; paid_at: string; intent: string }[]
  refunds: { id: string; salon: string; amount: number; currency: string; status: string; error: string | null; intent: string; created_at: string }[]
  payouts: { id: string; salon: string; amount: number; currency: string; method: string; status: string; reference: string | null; error: string | null; by: string; created_at: string }[]
}

export async function loadPayments(): Promise<AdminPayments | { error: string }> {
  if (!(await getAdminUser())) return DENIED
  const { data, error } = await createAdminClient().rpc('admin_payments')
  const base = { configured: paymentsConfigured(), live: stripeLive() }
  if (error) { console.error('[admin payments]', error.message); return { ...base, missing: true, salons: [], review: [], refunds: [], payouts: [] } }
  return { ...base, ...(data as Omit<AdminPayments, 'configured' | 'live'>) }
}

export async function saveSalonPayments(ownerId: string, p: { approved: boolean; max_payment: number; monthly_limit: number; fee_percent: number; fee_fixed: number; hold_days: number; paused_reason: string }) {
  if (!(await getAdminUser())) return DENIED
  const nums = [p.max_payment, p.monthly_limit, p.fee_percent, p.fee_fixed, p.hold_days]
  if (nums.some((n) => !Number.isFinite(n) || n < 0) || p.fee_percent > 20 || p.hold_days > 60 || !Number.isInteger(p.hold_days)) return { error: 'Check the numbers: fee up to 20%, wait up to 60 days' }
  if (p.approved && (p.max_payment <= 0 || p.monthly_limit < p.max_payment)) return { error: 'Set a limit per payment, and a 30-day limit that is at least as high' }
  const { error } = await createAdminClient().rpc('admin_payment_settings', { p_owner: ownerId, p: {
    approved: p.approved, max_payment: p.max_payment, monthly_limit: p.monthly_limit, fee_percent: p.fee_percent, fee_fixed: p.fee_fixed, hold_days: p.hold_days, paused_reason: String(p.paused_reason ?? '').slice(0, 200) } })
  if (error) { console.error('[admin payments]', error.message); return { error: message(error.message) } }
  return { success: true }
}

export async function clearReview(paymentId: string) {
  if (!(await getAdminUser())) return DENIED
  const { error } = await createAdminClient().rpc('admin_payment_ok', { p_id: paymentId })
  return error ? { error: message(error.message) } : { success: true }
}

export async function paySalon(ownerId: string, amount: number, currency: string, method: 'bank' | 'stripe', reference: string) {
  const me = await getAdminUser()
  if (!me) return DENIED
  if (!Number.isFinite(amount) || amount <= 0 || (method !== 'bank' && method !== 'stripe')) return { error: 'Enter an amount' }
  const admin = createAdminClient()
  // Stripe may have paused the salon's payout account since the last look
  if (method === 'stripe') { const r = await payoutAccountReady(admin, ownerId); if ('error' in r) return { error: r.error } }
  const { data, error } = await admin.rpc('salon_payout_create', { p_owner: ownerId, p_amount: amount, p_currency: currency, p_method: method, p_reference: String(reference ?? '').slice(0, 120), p_by: me.email ?? 'admin' })
  if (error) return { error: message(error.message) }
  if (method === 'bank') return { success: true }
  const r = await sendPayout(admin, (data as { id: string }).id)
  return r.ok ? { success: true } : { error: r.message ?? 'Stripe refused the payout' }
}

export async function repeatPayout(payoutId: string) {
  if (!(await getAdminUser())) return DENIED
  const r = await sendPayout(createAdminClient(), payoutId)
  return r.ok ? { success: true } : { error: r.message ?? 'Still no answer' }
}
