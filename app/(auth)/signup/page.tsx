import type { Metadata } from 'next'
import SignupForm from './SignupForm'

export const metadata: Metadata = {
  title: 'Start your free trial',
  description: 'Create your SnipForce account. 7-day free trial. Cancel any time before it ends and you won’t be charged.',
}

export default async function SignupPage({ searchParams }: { searchParams: Promise<{ plan?: string; months?: string; email?: string; locations?: string; staff?: string }> }) {
  const { plan, months, email, locations, staff } = await searchParams
  return <SignupForm planId={plan ?? ''} months={Number(months) || 1} initialEmail={email ?? ''} locations={Number(locations) || 1} staff={Number(staff) || 1} />
}
