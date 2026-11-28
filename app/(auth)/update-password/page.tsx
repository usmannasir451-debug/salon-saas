'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { Loader2 } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { AuthCard, Field, inputCls, primaryBtnCls } from '@/components/brand/AuthCard'

/** Reached from the password-reset email (via /auth/callback, which signs the user in). */
export default function UpdatePasswordPage() {
  const router = useRouter()
  const [ready, setReady] = useState<boolean | null>(null)
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    createClient().auth.getUser().then(({ data }) => setReady(!!data.user))
  }, [])

  async function save(e: React.FormEvent) {
    e.preventDefault()
    setError(null)
    if (password.length < 8) return setError('Use at least 8 characters.')
    if (password !== confirm) return setError('The passwords don’t match.')
    setSaving(true)
    const { error } = await createClient().auth.updateUser({ password })
    setSaving(false)
    if (error) return setError(error.message)
    router.push('/dashboard')
    router.refresh()
  }

  if (ready === false) {
    return (
      <AuthCard title="Link expired" subtitle="This reset link is no longer valid.">
        <Link href="/reset-password" className={primaryBtnCls}>Send a new link</Link>
      </AuthCard>
    )
  }

  return (
    <AuthCard title="Choose a new password">
      <form onSubmit={save} className="space-y-4">
        {error && <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-800">{error}</div>}
        <Field label="New password" htmlFor="pw" hint="At least 8 characters">
          <input id="pw" type="password" autoComplete="new-password" className={inputCls} value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
        <Field label="Confirm password" htmlFor="pw2">
          <input id="pw2" type="password" autoComplete="new-password" className={inputCls} value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        </Field>
        <button className={primaryBtnCls} disabled={saving || ready === null}>
          {saving && <Loader2 className="h-4 w-4 animate-spin" />} Save password
        </button>
      </form>
    </AuthCard>
  )
}
