import Link from 'next/link'
import type { AccessState } from '@/lib/billing/access'

/** Slim, non-intrusive banner for trial countdown and failed payments. */
export default function AccountBanner({ state, isOwner }: { state: AccessState; isOwner: boolean }) {
  if (state.kind === 'trial' && isOwner) {
    const urgent = state.daysLeft <= 3
    return (
      <div className={urgent ? 'border-b border-amber-200 bg-amber-50' : 'border-b border-gray-100 bg-white'}>
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 text-sm lg:px-8">
          <span className={urgent ? 'text-amber-900' : 'text-gray-600'}>
            {state.daysLeft === 1 ? 'Your free trial ends tomorrow.' : `${state.daysLeft} days left in your free trial.`}
          </span>
          <Link href="/billing" className="font-semibold text-primary hover:underline">Choose a plan →</Link>
        </div>
      </div>
    )
  }
  if (state.kind === 'past_due') {
    return (
      <div className="border-b border-red-200 bg-red-50">
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 text-sm text-red-900 lg:px-8">
          <span>We couldn’t take your last payment. Your account stays open while we retry.</span>
          {isOwner ? <Link href="/billing" className="font-semibold underline">Update payment method</Link> : <span>Please let the account owner know.</span>}
        </div>
      </div>
    )
  }
  return null
}
