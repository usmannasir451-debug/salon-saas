import type { Metadata } from 'next'
import SignupForm from './SignupForm'

export const metadata: Metadata = {
  title: 'Start your free trial',
  description: 'Create your SnipForce account. 14-day free trial, no card required.',
}

export default async function SignupPage({ searchParams }: { searchParams: Promise<{ plan?: string; months?: string; email?: string }> }) {
  const { plan, months, email } = await searchParams
  return <SignupForm planId={plan ?? ''} months={Number(months) || 1} initialEmail={email ?? ''} />
}
