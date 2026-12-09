'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import type { AccessState } from '@/lib/billing/access'

/** Slim, non-intrusive banner for trial countdown and failed payments. */
export default function AccountBanner({ state, isOwner }: { state: AccessState; isOwner: boolean }) {
  const pathname = usePathname()
  // keep full-height work surfaces (checkout) uncluttered
  if (state.kind === 'trial' && pathname.startsWith('/walkin')) return null
  if (state.kind === 'trial' && isOwner) {
    const urgent = state.daysLeft <= 3 && !state.card
    return (
      <div className="px-4 pt-4 sm:px-6 lg:px-8">
        <div className={`mx-auto flex max-w-7xl flex-wrap items-center gap-3 rounded-lg px-4 py-2.5 text-sm ring-1 ${urgent ? 'bg-amber-50 ring-amber-200' : 'bg-white ring-[#e4e4ea] dark:bg-white/5 dark:ring-white/10'}`}>
          <span className={`flex size-7 items-center justify-center rounded-full text-xs font-bold ${urgent ? 'bg-amber-200 text-amber-900' : 'bg-[#f1f0f7] text-[#3c3591] dark:bg-white/10 dark:text-white'}`}>{state.daysLeft}</span>
          <span className={`flex-1 ${urgent ? 'text-amber-900' : 'text-[#2c2771] dark:text-white'}`}>
            {state.daysLeft === 1 ? 'Your free trial ends tomorrow.' : `${state.daysLeft} days left in your free trial.`}
            <span className="hidden text-[#56556c] sm:inline dark:text-white/70">{state.card
              ? ' Your plan starts automatically when it ends — change or cancel any time before.'
              : ' Everything stays exactly as you left it when you subscribe.'}</span>
          </span>
          <Link href="/billing" className="inline-flex h-8 items-center rounded-md bg-[#1f1d4f] px-3 text-[13px] font-semibold text-white transition hover:bg-[#2b2867]">{state.card ? 'Manage plan' : 'Choose a plan'}</Link>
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
