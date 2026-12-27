// Account access. Accounts are set up by us after a demo (no self-serve signup, trial or online payment):
// an account works unless it has been suspended from the admin panel.

export type AccountAccess = {
  owner_id: string
  is_owner: boolean
  subscription_status: string
  billing_mode: string
  trial_ends_at: string | null
  onboarding_completed_at: string | null
  plan_id: string | null
}

export type AccessState = { kind: 'ok' } | { kind: 'blocked'; reason: 'suspended' }

/** Pure function: is this account allowed in right now? Only a suspension blocks it. */
export function accessState(a: Pick<AccountAccess, 'subscription_status'>): AccessState {
  return a.subscription_status === 'suspended' ? { kind: 'blocked', reason: 'suspended' } : { kind: 'ok' }
}
