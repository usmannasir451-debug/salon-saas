'use client'

import { useEffect, useState } from 'react'
import { CheckCircle2, Loader2 } from 'lucide-react'
import { cn } from '@/lib/utils'
import { COUNTRIES } from '@/lib/region'

const inp = 'h-11 w-full rounded-lg border border-sf-line bg-white px-3 text-[15px] text-sf-ink outline-none focus:border-sf-blue focus:ring-3 focus:ring-sf-blue/15'

export function LeadForm({ kind }: { kind: 'demo' | 'contact' }) {
  const [form, setForm] = useState<Record<string, string>>({ business_type: 'salon', branches: '1', staff_count: '2-5', country: '' })
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [status, setStatus] = useState<'idle' | 'sending' | 'done' | 'error'>('idle')
  const [message, setMessage] = useState('')

  // Prefill size from the pricing calculator (/demo?locations=3&staff=25)
  useEffect(() => {
    const q = new URLSearchParams(window.location.search)
    const loc = Number(q.get('locations')), st = Number(q.get('staff'))
    const locB = !loc ? null : loc <= 3 ? String(loc) : loc <= 5 ? '4-5' : loc <= 10 ? '6-10' : '10+'
    const stB = !st ? null : st <= 1 ? '1' : st <= 5 ? '2-5' : st <= 12 ? '6-12' : st <= 25 ? '13-25' : st <= 50 ? '26-50' : '50+'
    if (locB || stB) setForm((f) => ({ ...f, ...(locB ? { branches: locB } : {}), ...(stB ? { staff_count: stB } : {}) }))
  }, [])
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setForm((f) => ({ ...f, [k]: e.target.value }))

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setStatus('sending'); setErrors({})
    try {
      const res = await fetch('/api/leads', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...form, kind, source: kind === 'demo' ? 'demo_page' : 'contact_page' }) })
      const json = await res.json()
      if (!res.ok) { setErrors(json.errors ?? {}); setMessage(json.error ?? ''); setStatus('error'); return }
      setStatus('done')
    } catch {
      setMessage('Network error — please try again, or email hello@snip-force.com'); setStatus('error')
    }
  }

  if (status === 'done') {
    return (
      <div className="rounded-xl border border-sf-line bg-white p-8 text-center">
        <CheckCircle2 className="mx-auto h-10 w-10 text-sf-green" />
        <h2 className="mt-4 font-display text-xl font-bold text-sf-ink">{kind === 'demo' ? 'Demo request received' : 'Message sent'}</h2>
        <p className="mt-2 text-sf-muted">We’ve emailed you a confirmation and will reply within one business day.</p>
      </div>
    )
  }

  const F = ({ k, label, children, full }: { k: string; label: string; children: React.ReactNode; full?: boolean }) => (
    <div className={cn(full && 'sm:col-span-2')}>
      <label htmlFor={k} className="mb-1.5 block text-sm font-medium text-sf-ink-2">{label}</label>
      {children}
      {errors[k] && <p className="mt-1 text-xs text-red-600">{errors[k]}</p>}
    </div>
  )

  return (
    <form onSubmit={submit} noValidate className="grid gap-4 rounded-xl border border-sf-line bg-white p-6 sm:grid-cols-2 sm:p-8">
      {F({ k: 'name', label: 'Your name', children: <input id="name" autoComplete="name" className={inp} value={form.name ?? ''} onChange={set('name')} /> })}
      {F({ k: 'business_name', label: kind === 'demo' ? 'Business name' : 'Business name (optional)', children: <input id="business_name" autoComplete="organization" className={inp} value={form.business_name ?? ''} onChange={set('business_name')} /> })}
      {F({ k: 'email', label: 'Email', children: <input id="email" type="email" autoComplete="email" className={inp} value={form.email ?? ''} onChange={set('email')} /> })}
      {F({ k: 'phone', label: 'Phone (optional)', children: <input id="phone" type="tel" autoComplete="tel" className={inp} value={form.phone ?? ''} onChange={set('phone')} /> })}
      {kind === 'demo' && (
        <>
          {F({ k: 'business_type', label: 'Type of business', children: (
            <select id="business_type" className={inp} value={form.business_type} onChange={set('business_type')}>
              {[['salon', 'Hair salon'], ['barbershop', 'Barbershop'], ['spa', 'Spa'], ['nails', 'Nail salon'], ['beauty', 'Beauty studio'], ['medspa', 'Med spa / clinic'], ['massage', 'Massage studio'], ['other', 'Other']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>) })}
          {F({ k: 'country', label: 'Country', children: (
            <select id="country" className={inp} value={form.country} onChange={set('country')}>
              <option value="">Select…</option>{COUNTRIES.map((c) => <option key={c.code} value={c.name}>{c.name}</option>)}<option value="Other">Other</option>
            </select>) })}
          {F({ k: 'branches', label: 'Number of locations', children: (
            <select id="branches" className={inp} value={form.branches} onChange={set('branches')}>{['1', '2', '3', '4-5', '6-10', '10+'].map((v) => <option key={v}>{v}</option>)}</select>) })}
          {F({ k: 'staff_count', label: 'Team size', children: (
            <select id="staff_count" className={inp} value={form.staff_count} onChange={set('staff_count')}>{['1', '2-5', '6-12', '13-25', '26-50', '50+'].map((v) => <option key={v}>{v}</option>)}</select>) })}
          {F({ k: 'preferred_time', label: 'Best time to reach you (optional)', full: true, children: <input id="preferred_time" className={inp} placeholder="e.g. Weekday mornings, GMT+4" value={form.preferred_time ?? ''} onChange={set('preferred_time')} /> })}
        </>
      )}
      {F({ k: 'message', label: kind === 'demo' ? 'Anything we should know? (optional)' : 'How can we help?', full: true, children: <textarea id="message" rows={4} className={cn(inp, 'h-auto py-2.5')} value={form.message ?? ''} onChange={set('message')} placeholder={kind === 'demo' ? 'What system do you use today? What would you like to see?' : ''} /> })}
      <input tabIndex={-1} aria-hidden="true" autoComplete="off" className="hidden" value={form.company_website ?? ''} onChange={set('company_website')} />
      <div className="sm:col-span-2">
        {status === 'error' && message && <p role="alert" className="mb-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{message}</p>}
        <button disabled={status === 'sending'} className="inline-flex h-12 w-full items-center justify-center gap-2 rounded-lg bg-sf-blue text-base font-semibold text-white hover:bg-sf-blue-dark disabled:opacity-60 sm:w-auto sm:px-8">
          {status === 'sending' && <Loader2 className="h-4 w-4 animate-spin" />}{kind === 'demo' ? 'Request a demo' : 'Send message'}
        </button>
        <p className="mt-3 text-xs text-sf-muted">We’ll only use your details to respond to this request.</p>
      </div>
    </form>
  )
}
