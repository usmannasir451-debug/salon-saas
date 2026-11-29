export type AccountAccess = {
  owner_id: string
  is_owner: boolean
  subscription_status: string
  billing_mode: 'manual' | 'stripe'
  trial_ends_at: string | null
  onboarding_completed_at: string | null
  plan_id: string | null
  /** a Stripe subscription (card on file) exists and is live */
  has_subscription?: boolean
}

export type AccessState =
  | { kind: 'ok' }
  | { kind: 'trial'; daysLeft: number; card: boolean }
  | { kind: 'past_due' }
  | { kind: 'blocked'; reason: 'suspended' | 'trial_expired' | 'canceled' | 'incomplete' | 'payment_failed' }

/** How long a card-backed trial keeps access after its end date while Stripe takes the first payment. */
const CONVERSION_GRACE_MS = 2 * 86_400_000

/**
 * Pure function: what is this account allowed to do right now?
 * - manual accounts (set up by you in /admin) follow the old active/suspended switch
 * - Stripe accounts: active → ok; trialing → ok until the trial ends (card-backed trials get a
 *   short grace while Stripe converts them); past_due → ok with a banner while Stripe retries;
 *   unpaid / canceled / incomplete → billing page. Paid access never outlives the subscription.
 */
export function accessState(
  a: Pick<AccountAccess, 'subscription_status' | 'billing_mode' | 'trial_ends_at'> & { has_subscription?: boolean },
  now = new Date(),
): AccessState {
  if (a.subscription_status === 'suspended') return { kind: 'blocked', reason: 'suspended' }
  if (a.billing_mode === 'manual') return { kind: 'ok' }

  switch (a.subscription_status) {
    case 'active':
      return { kind: 'ok' }
    case 'past_due':
      return { kind: 'past_due' }
    case 'trialing': {
      const card = !!a.has_subscription
      if (!a.trial_ends_at) return { kind: 'trial', daysLeft: 7, card }
      const ms = new Date(a.trial_ends_at).getTime() - now.getTime()
      if (ms > 0) return { kind: 'trial', daysLeft: Math.ceil(ms / 86_400_000), card }
      if (card && ms > -CONVERSION_GRACE_MS) return { kind: 'ok' }
      return { kind: 'blocked', reason: 'trial_expired' }
    }
    case 'unpaid':
      return { kind: 'blocked', reason: 'payment_failed' }
    case 'canceled':
      return { kind: 'blocked', reason: 'canceled' }
    default:
      return { kind: 'blocked', reason: 'incomplete' }
  }
}
