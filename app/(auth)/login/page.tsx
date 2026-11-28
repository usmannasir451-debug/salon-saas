import type { Metadata } from 'next'
import LoginForm from './LoginForm'

export const metadata: Metadata = {
  title: 'Sign in',
  robots: { index: false, follow: false },
}

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ email?: string; next?: string; error?: string }>
}) {
  const { email, next, error } = await searchParams
  return <LoginForm initialEmail={email ?? ''} next={next} error={error} />
}
