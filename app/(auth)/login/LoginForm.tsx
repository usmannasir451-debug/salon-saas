'use client'

import { useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Loader2 } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { AuthCard, Field, inputCls, primaryBtnCls } from '@/components/brand/AuthCard'

const ERRORS: Record<string, string> = {
  expired: 'That link has expired or was already used. Please sign in or request a new link.',
  link: 'That link is invalid. Please sign in or request a new link.',
}

export default function LoginForm({ initialEmail, next, error }: { initialEmail: string; next?: string; error?: string }) {
  const router = useRouter()
  const [email, setEmail] = useState(initialEmail)
  const [password, setPassword] = useState('')
  const [loading, setLoading] = useState(false)
  const [message, setMessage] = useState<string | null>(error ? ERRORS[error] ?? null : null)

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault()
    setLoading(true)
    setMessage(null)
    const supabase = createClient()
    const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password })
    if (error) {
      setMessage(
        error.message.toLowerCase().includes('email not confirmed')
          ? 'Please confirm your email first — check your inbox for the link we sent.'
          : 'Incorrect email or password.',
      )
      setLoading(false)
      return
    }
    const safeNext = next && next.startsWith('/') && !next.startsWith('//') ? next : '/dashboard'
    router.push(safeNext)
    router.refresh()
  }

  return (
    <AuthCard title="Sign in to SnipForce" subtitle={<>New here? <Link href="/signup" className="font-medium text-sf-blue hover:underline">Start a free trial</Link></>}>
      <form onSubmit={handleLogin} className="space-y-4" noValidate>
        {message && <div role="alert" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-sm text-amber-900">{message}</div>}
        <Field label="Email" htmlFor="email">
          <input id="email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} className={inputCls} placeholder="you@business.com" />
        </Field>
        <Field label="Password" htmlFor="password" aside={<Link href="/reset-password" className="text-xs font-medium text-sf-blue hover:underline">Forgot password?</Link>}>
          <input id="password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} className={inputCls} />
        </Field>
        <button type="submit" className={primaryBtnCls} disabled={loading || !email || !password}>
          {loading && <Loader2 className="h-4 w-4 animate-spin" />} {loading ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
    </AuthCard>
  )
}
