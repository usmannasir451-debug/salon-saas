'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { Check, Loader2, MailCheck, Eye, EyeOff } from 'lucide-react'
import { AuthCard, Field, inputCls, primaryBtnCls } from '@/components/brand/AuthCard'
import { COUNTRIES } from '@/lib/region'

const BUSINESS_TYPES = [
  ['salon', 'Hair salon'], ['barbershop', 'Barbershop'], ['spa', 'Spa'], ['nails', 'Nail salon'],
  ['beauty', 'Beauty studio'], ['medspa', 'Med spa / clinic'], ['massage', 'Massage studio'], ['other', 'Other service business'],
] as const

function guessCountry(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
    const hit = COUNTRIES.find((c) => c.timezone === tz)
    if (hit) return hit.code
    const region = (navigator.language.split('-')[1] || '').toUpperCase()
    if (COUNTRIES.some((c) => c.code === region)) return region
  } catch {}
  return 'US'
}

export default function SignupForm({ planId, months, initialEmail, locations, staff }: { planId: string; months: number; initialEmail: string; locations: number; staff: number }) {
  const [form, setForm] = useState({
    fullName: '', email: initialEmail, password: '', businessName: '', businessType: 'salon', country: 'US', company_website: '',
  })
  const [showPw, setShowPw] = useState(false)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [sentTo, setSentTo] = useState<string | null>(null)

  useEffect(() => { setForm((f) => ({ ...f, country: guessCountry() })) }, [])

  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setForm((f) => ({ ...f, [k]: e.target.value }))

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setLoading(true)
    setErrors({})
    setFormError(null)
    try {
      const res = await fetch('/api/signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...form, planId, months, locations, staff }),
      })
      const json = await res.json()
      if (!res.ok) {
        if (json.errors) setErrors(json.errors)
        else setFormError(json.error || 'Something went wrong. Please try again.')
        return
      }
      // Email confirmation off: straight to choosing a plan and adding a card
      if (!json.needsConfirmation) { window.location.assign('/billing'); return }
      setSentTo(form.email)
    } catch {
      setFormError('Network error. Please check your connection and try again.')
    } finally {
      setLoading(false)
    }
  }

  if (sentTo) {
    return (
      <AuthCard title="Check your inbox" subtitle={<>We sent a confirmation link to <strong className="text-sf-ink">{sentTo}</strong>.</>}>
        <div className="flex items-start gap-3 rounded-lg bg-sf-blue-tint p-4 text-sm text-sf-ink-2">
          <MailCheck className="mt-0.5 h-5 w-5 shrink-0 text-sf-blue" />
          <p>Click the link to confirm your email. Next you’ll pick your plan and add a card (no charge during the 7-day trial), then a five-minute setup.</p>
        </div>
        <p className="mt-5 text-sm text-sf-muted">
          Didn’t get it? Check spam, or <button type="button" className="font-medium text-sf-blue hover:underline" onClick={() => setSentTo(null)}>try a different email</button>.
        </p>
      </AuthCard>
    )
  }

  const pwStrong = form.password.length >= 8
  return (
    <AuthCard wide title="Start your free trial" subtitle="7 days free. Add a card to start — you won’t be charged until your trial ends, and you can cancel any time before.">
      <form onSubmit={submit} className="space-y-4" noValidate>
        {formError && <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-800">{formError}</div>}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Your name" htmlFor="fullName" error={errors.fullName}>
            <input id="fullName" autoComplete="name" className={inputCls} value={form.fullName} onChange={set('fullName')} />
          </Field>
          <Field label="Business name" htmlFor="businessName" error={errors.businessName}>
            <input id="businessName" autoComplete="organization" className={inputCls} value={form.businessName} onChange={set('businessName')} />
          </Field>
        </div>
        <Field label="Work email" htmlFor="email" error={errors.email}>
          <input id="email" type="email" autoComplete="email" className={inputCls} value={form.email} onChange={set('email')} placeholder="you@business.com" />
        </Field>
        <Field label="Password" htmlFor="password" error={errors.password} hint={pwStrong ? undefined : 'At least 8 characters'}>
          <div className="relative">
            <input id="password" type={showPw ? 'text' : 'password'} autoComplete="new-password" className={`${inputCls} pr-11`} value={form.password} onChange={set('password')} />
            <button type="button" onClick={() => setShowPw((v) => !v)} className="absolute inset-y-0 right-0 flex w-11 items-center justify-center text-sf-muted hover:text-sf-ink" aria-label={showPw ? 'Hide password' : 'Show password'}>
              {showPw ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          </div>
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Business type" htmlFor="businessType">
            <select id="businessType" className={inputCls} value={form.businessType} onChange={set('businessType')}>
              {BUSINESS_TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </Field>
          <Field label="Country" htmlFor="country" hint="Sets your currency, time zone and date format">
            <select id="country" className={inputCls} value={form.country} onChange={set('country')}>
              {COUNTRIES.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
              <option value="XX">Other</option>
            </select>
          </Field>
        </div>
        {/* honeypot */}
        <input tabIndex={-1} autoComplete="off" aria-hidden="true" className="hidden" name="company_website" value={form.company_website} onChange={set('company_website')} />

        <button type="submit" className={primaryBtnCls} disabled={loading}>
          {loading && <Loader2 className="h-4 w-4 animate-spin" />} {loading ? 'Creating your account…' : 'Create account'}
        </button>
        <ul className="grid gap-1.5 pt-1 text-xs text-sf-muted sm:grid-cols-3">
          {['No charge for 7 days', 'Cancel any time', 'Your data stays yours'].map((t) => (
            <li key={t} className="flex items-center gap-1.5"><Check className="h-3.5 w-3.5 text-sf-green" />{t}</li>
          ))}
        </ul>
        <p className="text-xs text-sf-muted">
          By creating an account you agree to the <Link href="/legal/terms" className="underline">Terms</Link> and <Link href="/legal/privacy" className="underline">Privacy Policy</Link>.
          Already have an account? <Link href="/login" className="font-medium text-sf-blue hover:underline">Sign in</Link>
        </p>
      </form>
    </AuthCard>
  )
}
