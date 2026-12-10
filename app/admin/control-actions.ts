'use server'

import { revalidatePath } from 'next/cache'
import { createAdminClient } from '@/lib/supabase/admin'
import { getAdminUser } from '@/lib/auth/admin'
import { replyToTicket, TICKET_PRIORITIES, TICKET_STATUSES, createTicket } from '@/lib/support'

const DENIED = { error: 'Not authorized' } as const

// ─── Support ────────────────────────────────────────────────────────────────
export async function getTicketThread(ticketId: string) {
  if (!(await getAdminUser())) return DENIED
  const admin = createAdminClient()
  const [t, m] = await Promise.all([
    admin.from('support_tickets').select('*, profiles:owner_id(salon_name, email, plan_id, subscription_status)').eq('id', ticketId).single(),
    admin.from('support_messages').select('*').eq('ticket_id', ticketId).order('created_at'),
  ])
  if (t.error) return { error: t.error.message }
  return { ticket: t.data, messages: m.data ?? [] }
}

export async function replyTicket(ticketId: string, body: string, status?: string) {
  const user = await getAdminUser()
  if (!user) return DENIED
  if (!body.trim()) return { error: 'Reply is empty' }
  try {
    const r = await replyToTicket(ticketId, body.trim(), user.email!, { status })
    revalidatePath('/admin')
    return { success: true, ...r }
  } catch (e) {
    return { error: e instanceof Error ? e.message : 'Reply failed' }
  }
}

export async function addTicketNote(ticketId: string, body: string) {
  const user = await getAdminUser()
  if (!user) return DENIED
  if (!body.trim()) return { error: 'Note is empty' }
  const { error } = await createAdminClient().from('support_messages').insert({ ticket_id: ticketId, kind: 'note', author_email: user.email, author_name: 'Internal note', body_text: body.trim() })
  return error ? { error: error.message } : { success: true }
}

export async function updateTicket(ticketId: string, patch: { status?: string; priority?: string; assigned_to?: string | null }) {
  if (!(await getAdminUser())) return DENIED
  const update: Record<string, unknown> = { updated_at: new Date().toISOString() }
  if (patch.status && TICKET_STATUSES.includes(patch.status as never)) {
    update.status = patch.status
    update.resolved_at = patch.status === 'resolved' || patch.status === 'closed' ? new Date().toISOString() : null
  }
  if (patch.priority && TICKET_PRIORITIES.includes(patch.priority as never)) update.priority = patch.priority
  if (patch.assigned_to !== undefined) update.assigned_to = patch.assigned_to
  const { error } = await createAdminClient().from('support_tickets').update(update).eq('id', ticketId)
  revalidatePath('/admin')
  return error ? { error: error.message } : { success: true }
}

export async function openTicketForCustomer(input: { ownerId: string | null; email: string; subject: string; body: string }) {
  if (!(await getAdminUser())) return DENIED
  try {
    const t = await createTicket({ ...input, channel: 'admin', notify: false })
    revalidatePath('/admin')
    return { success: true, ticket: t }
  } catch (e) {
    return { error: e instanceof Error ? e.message : 'Failed' }
  }
}

// ─── Plans & pricing ───────────────────────────────────────────────────────
export async function savePlan(plan: {
  id: string; name: string; tagline: string | null; description: string | null
  max_branches: number | null; max_staff: number | null; extra_branch_allowed: boolean; extra_staff_allowed?: boolean
  contact_sales?: boolean; recommend_min_branches?: number | null; recommend_min_staff?: number | null
  features: string[]; modules?: string[]; highlight: boolean; is_public: boolean; is_active: boolean; sort_order: number; trial_days: number
}, isNew = false) {
  if (!(await getAdminUser())) return DENIED
  if (!/^[a-z0-9_-]{2,30}$/.test(plan.id)) return { error: 'Plan id must be 2–30 lowercase letters, numbers, - or _' }
  if (!Number.isInteger(plan.trial_days) || plan.trial_days < 0 || plan.trial_days > 30) return { error: 'Trial days must be between 0 and 30' }
  const admin = createAdminClient()
  // every plan includes every feature: the module list isn't edited per plan
  const { modules: _m, ...rest } = plan
  void _m
  const row = { ...rest, updated_at: new Date().toISOString() }
  const { error } = isNew ? await admin.from('plans').insert(row) : await admin.from('plans').update(row).eq('id', plan.id)
  revalidatePath('/admin'); revalidatePath('/pricing')
  return error ? { error: error.message } : { success: true }
}

/**
 * Set a price. Stripe prices are immutable, so changing the amount clears the
 * stored Stripe price id; a new Stripe price is created on the next checkout.
 * Existing subscribers stay on what they signed up for.
 */
export async function savePlanPrice(input: { plan_id: string; kind: 'base' | 'extra_branch' | 'extra_staff'; currency: string; interval_months: 1 | 6 | 12; amount_cents: number; is_active: boolean }) {
  if (!(await getAdminUser())) return DENIED
  if (!Number.isInteger(input.amount_cents) || input.amount_cents < 0) return { error: 'Invalid amount' }
  const admin = createAdminClient()
  const currency = input.currency.toLowerCase()
  const { data: existing } = await admin.from('plan_prices').select('id, amount_cents').eq('plan_id', input.plan_id).eq('kind', input.kind).eq('currency', currency).eq('interval_months', input.interval_months).maybeSingle()
  const { error } = existing
    ? await admin.from('plan_prices').update({
        amount_cents: input.amount_cents,
        is_active: input.is_active,
        ...(existing.amount_cents !== input.amount_cents ? { stripe_price_id: null } : {}),
      }).eq('id', existing.id)
    : await admin.from('plan_prices').insert({ ...input, currency })
  revalidatePath('/admin'); revalidatePath('/pricing')
  return error ? { error: error.message } : { success: true }
}

// ─── Account controls ──────────────────────────────────────────────────────
export async function extendTrial(ownerId: string, days: number) {
  if (!(await getAdminUser())) return DENIED
  const admin = createAdminClient()
  const { data: p } = await admin.from('profiles').select('trial_ends_at').eq('id', ownerId).single()
  const from = p?.trial_ends_at && new Date(p.trial_ends_at) > new Date() ? new Date(p.trial_ends_at) : new Date()
  const { error } = await admin.from('profiles').update({
    subscription_status: 'trialing',
    trial_ends_at: new Date(from.getTime() + days * 86_400_000).toISOString(),
  }).eq('id', ownerId)
  revalidatePath('/admin')
  return error ? { error: error.message } : { success: true }
}

/** Put a business on a plan without Stripe (invoiced manually), applying the plan's limits. Every plan includes every feature, so modules are not touched. */
export async function assignManualPlan(ownerId: string, planId: string) {
  if (!(await getAdminUser())) return DENIED
  const admin = createAdminClient()
  const { data: plan } = await admin.from('plans').select('id, max_branches, max_staff').eq('id', planId).single()
  if (!plan) return { error: 'Plan not found' }
  const { error } = await admin.from('profiles').update({
    billing_mode: 'manual', subscription_status: 'active', plan_id: plan.id, trial_ends_at: null,
    max_branches: plan.max_branches, max_staff: plan.max_staff,
  }).eq('id', ownerId)
  revalidatePath('/admin')
  return error ? { error: error.message } : { success: true }
}
