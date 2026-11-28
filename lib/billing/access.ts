export type AccountAccess = {
  owner_id: string
  is_owner: boolean
  subscription_status: string
  billing_mode: 'manual' | 'stripe'
  trial_ends_at: string | null
  onboarding_completed_at: string | null
  plan_id: string | null
}

export type AccessState =
  | { kind: 'ok' }
  | { kind: 'trial'; daysLeft: number }
  | { kind: 'past_due' }
  | { kind: 'blocked'; reason: 'suspended' | 'trial_expired' | 'canceled' | 'incomplete' }

/**
 * Pure function: what is this account allowed to do right now?
 * - manual accounts (created by you in /admin) follow the old active/suspended switch
 * - Stripe accounts: active → ok, trialing → ok until trial_ends_at, past_due → ok with
 *   a banner (Stripe retries the card for ~2 weeks), anything else → billing page.
 */
export function accessState(a: Pick<AccountAccess, 'subscription_status' | 'billing_mode' | 'trial_ends_at'>, now = new Date()): AccessState {
  if (a.subscription_status === 'suspended') return { kind: 'blocked', reason: 'suspended' }
  if (a.billing_mode === 'manual') return { kind: 'ok' }

  switch (a.subscription_status) {
    case 'active':
      return { kind: 'ok' }
    case 'past_due':
      return { kind: 'past_due' }
    case 'trialing': {
      if (!a.trial_ends_at) return { kind: 'trial', daysLeft: 14 }
      const ms = new Date(a.trial_ends_at).getTime() - now.getTime()
      if (ms <= 0) return { kind: 'blocked', reason: 'trial_expired' }
      return { kind: 'trial', daysLeft: Math.ceil(ms / 86_400_000) }
    }
    case 'canceled':
      return { kind: 'blocked', reason: 'canceled' }
    default:
      return { kind: 'blocked', reason: 'incomplete' }
  }
}
