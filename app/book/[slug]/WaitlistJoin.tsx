'use client'

import { useState } from 'react'
import { createClient } from '@supabase/supabase-js'
import { BellPlus, Check, Loader2 } from 'lucide-react'
import { clientText, type ClientLang } from '@/lib/client-i18n'

const sb = () => createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { persistSession: false } })
const addDays = (iso: string, n: number) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }

const ERRORS: Record<string, string> = {
  INVALID_DATES: 'Please pick dates within the booking window.',
  INVALID_DETAILS: 'Please enter your name and a phone number.',
  TOO_MANY: 'You’re already on the waitlist a few times — the salon will be in touch.',
  BOOKING_UNAVAILABLE: 'The waitlist isn’t available right now.',
}

/** "No times? Join the waitlist" — the salon is alerted and contacts the client when something opens up. */
export function WaitlistJoin(props: { slug: string; branchId: string | null; serviceIds: string[]; staffId: string | null; date: string; maxDate: string; brand: string; requireEmail: boolean; lang?: ClientLang }) {
  const { t } = clientText(props.lang ?? 'en')
  const [open, setOpen] = useState(false)
  const [span, setSpan] = useState(0)
  const [tod, setTod] = useState<'any' | 'morning' | 'afternoon' | 'evening'>('any')
  const [f, setF] = useState({ name: '', phone: '', email: '', notes: '' })
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const to = (() => { const d = addDays(props.date, span); return d > props.maxDate ? props.maxDate : d })()

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true); setError(null)
    const { error: err } = await sb().rpc('booking_waitlist_join', {
      p_slug: props.slug, p_branch_id: props.branchId, p_service_ids: props.serviceIds, p_staff_id: props.staffId,
      p_date_from: props.date, p_date_to: to, p_time_of_day: tod,
      p_name: f.name, p_phone: f.phone, p_email: f.email || null, p_notes: f.notes || null,
    })
    setBusy(false)
    if (err) { const code = Object.keys(ERRORS).find((k) => err.message.includes(k)); setError(t(code ? ERRORS[code] : 'Something went wrong. Please try again.')); return }
    setDone(true)
  }

  if (done) return (
    <div className="mt-3 flex items-start gap-3 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900">
      <Check className="mt-0.5 h-4 w-4 shrink-0" />
      <p>{t('You’re on the waitlist. The salon will contact you if a time opens up — no booking is made until they confirm with you.')}</p>
    </div>
  )

  if (!open) return (
    <button type="button" onClick={() => setOpen(true)} className="mt-3 flex w-full items-center justify-center gap-2 rounded-xl border bg-white p-3 text-sm font-medium"
      style={{ borderColor: props.brand, color: props.brand }}>
      <BellPlus className="h-4 w-4" /> {t('Join the waitlist for this day')}
    </button>
  )

  const input = 'h-10 w-full rounded-lg border border-gray-300 bg-white px-3 text-sm outline-none focus:border-gray-500'
  return (
    <form onSubmit={submit} className="mt-3 space-y-3 rounded-xl border border-gray-200 bg-white p-4">
      <p className="text-sm font-semibold text-gray-900">{t('Join the waitlist')}</p>
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="text-sm text-gray-700">{t('Dates')}
          <select value={span} onChange={(e) => setSpan(Number(e.target.value))} className={`${input} mt-1`}>
            <option value={0}>{t('Only this day')}</option>
            <option value={2}>{t('This day + 2 days')}</option>
            <option value={6}>{t('Within a week')}</option>
            <option value={13}>{t('Within 2 weeks')}</option>
          </select>
        </label>
        <label className="text-sm text-gray-700">{t('Time of day')}
          <select value={tod} onChange={(e) => setTod(e.target.value as typeof tod)} className={`${input} mt-1`}>
            <option value="any">{t('Any time')}</option><option value="morning">{t('Morning')}</option><option value="afternoon">{t('Afternoon')}</option><option value="evening">{t('Evening')}</option>
          </select>
        </label>
        <input required minLength={2} maxLength={120} placeholder={t('Your name')} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} className={input} autoComplete="name" />
        <input required type="tel" maxLength={40} placeholder={t('Phone')} value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} className={input} autoComplete="tel" />
        <input type="email" required={props.requireEmail} maxLength={254} placeholder={props.requireEmail ? t('Email') : t('Email (optional)')} value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} className={`${input} sm:col-span-2`} autoComplete="email" />
        <input maxLength={500} placeholder={t('Anything we should know? (optional)')} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} className={`${input} sm:col-span-2`} />
      </div>
      {error && <p className="text-sm text-red-600">{error}</p>}
      <button disabled={busy} className="flex h-10 w-full items-center justify-center gap-2 rounded-lg text-sm font-semibold text-white disabled:opacity-60" style={{ background: props.brand }}>
        {busy && <Loader2 className="h-4 w-4 animate-spin" />} {t('Add me to the waitlist')}
      </button>
    </form>
  )
}
