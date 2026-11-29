'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { Loader2 } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { Logo } from '@/components/brand/Logo'

/**
 * Finishes email links that carry the login in the URL fragment (#access_token=…),
 * which is how Supabase sends signup-confirmation and invite links created on the
 * server. The fragment never reaches the server, so we read it here, sign the
 * user in, then return to /auth/callback to finish (invite linking, redirect).
 */
export default function ConfirmPage() {
  const [problem, setProblem] = useState<string | null>(null)

  useEffect(() => {
    const hash = new URLSearchParams(window.location.hash.replace(/^#/, ''))
    const query = new URLSearchParams(window.location.search)
    const rawNext = query.get('next') ?? '/dashboard'
    const next = rawNext.startsWith('/') && !rawNext.startsWith('//') ? rawNext : '/dashboard'

    const err = hash.get('error_description') || query.get('error_description')
    if (err) {
      setProblem(/expired|invalid/i.test(err) ? 'This link has expired or was already used.' : err)
      return
    }
    const access_token = hash.get('access_token')
    const refresh_token = hash.get('refresh_token')
    if (!access_token || !refresh_token) { setProblem('This link is incomplete or was already used.'); return }

    createClient().auth.setSession({ access_token, refresh_token }).then(({ error }) => {
      if (error) { setProblem('This link has expired or was already used.'); return }
      window.location.replace(`/auth/callback?next=${encodeURIComponent(next)}`)
    })
  }, [])

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-sf-soft px-4">
      <div className="mb-8"><Logo /></div>
      <div className="w-full max-w-md rounded-2xl border border-sf-line bg-white p-8 text-center">
        {problem ? (
          <>
            <h1 className="font-display text-xl font-bold text-sf-ink">We couldn’t sign you in with that link</h1>
            <p className="mt-2 text-sm text-sf-muted">{problem} If you already confirmed your email, just sign in with your password.</p>
            <Link href="/login" className="mt-6 inline-flex h-11 w-full items-center justify-center rounded-lg bg-sf-blue font-semibold text-white hover:bg-sf-blue-dark">Sign in</Link>
            <Link href="/reset-password" className="mt-3 inline-block text-sm text-sf-muted hover:text-sf-ink">Forgot your password?</Link>
          </>
        ) : (
          <>
            <Loader2 className="mx-auto h-6 w-6 animate-spin text-sf-blue" />
            <p className="mt-3 text-sm text-sf-muted">Signing you in…</p>
          </>
        )}
      </div>
    </div>
  )
}
