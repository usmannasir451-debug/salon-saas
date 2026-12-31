'use client'

import { useEffect, useMemo, useState } from 'react'
import { createClient } from '@supabase/supabase-js'
import { CalendarClock, Check, Loader2, MapPin, Phone, XCircle } from 'lucide-react'
import { formatPrice } from '@/lib/booking'
import { LanguageSwitch } from '@/components/LanguageSwitch'
import { clientText, type ClientLang } from '@/lib/client-i18n'
import { formPath } from '@/lib/forms'
import type { BookingPayment } from '@/lib/deposits'

export type ManageData = {
  business: { name: string; logo: string | null; color: string | null; phone: string | null; address: string | null; currency: string; locale: string
    time_format: '12h' | '24h'; week_starts_on: number; today: string; max_days: number; slug: string | null; change_hours: number | null }
  appointment: { date: string; time: string; status: string; client_name: string; confirmed_by_client: boolean; staff: string | null; branch: string | null
    services: string; duration: number; total: number | null }
  can_change: boolean
  can_reschedule: boolean
}

const sb = () => createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { persistSession: false } })
const addDays = (iso: string, n: number) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }
const ERR: Record<string, string> = {
  TOO_LATE: 'It’s too close to your appointment to change it online. Please call the salon.',
  SLOT_TAKEN: 'That time was just taken. Please pick another.',
  NOT_ALLOWED: 'This appointment can’t be changed online.',
}

export type BookingForm = { name: string; status: 'pending' | 'signed'; token: string | null }

export default function ManageBooking({ token, initial, forms = [], payment = null, justPaid = false, lang, appSlug = null }: { token: string; initial: ManageData; forms?: BookingForm[]; payment?: BookingPayment | null; justPaid?: boolean; lang: ClientLang; appSlug?: string | null }) {
  const L = clientText(lang)
  const { t } = L
  const [d, setD] = useState(initial)
  const [pay, setPay] = useState(payment)
  const [mode, setMode] = useState<'view' | 'move' | 'cancel'>('view')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [date, setDate] = useState<string | null>(null)
  const [slots, setSlots] = useState<string[] | null>(null)
  const [time, setTime] = useState<string | null>(null)
  const b = d.business, a = d.appointment
  const brand = b.color || '#3c3591'
  const cancelled = a.status === 'cancelled' || a.status === 'no_show'
  const done = a.status === 'completed'
  const unpaid = pay?.status === 'waiting'
  const cash = (n: number) => formatPrice(Number(n), pay?.currency ?? b.currency, L.locale(b.locale))

  const days = useMemo(() => Array.from({ length: Math.min(b.max_days || 60, 60) + 1 }, (_, i) => addDays(b.today, i)), [b.today, b.max_days])

  useEffect(() => {
    if (!date) return
    let live = true
    setSlots(null); setTime(null)
    sb().rpc('manage_booking_slots', { p_token: token, p_date: date }).then(({ data, error }) => {
      if (!live) return
      setSlots(error ? [] : Array.from(new Set(((data ?? []) as { slot: string }[]).map((s) => s.slot.slice(0, 5)))))
    })
    return () => { live = false }
  }, [date, token])

  async function act(action: 'confirm' | 'cancel' | 'reschedule') {
    setBusy(true); setMsg(null)
    const r = await fetch(`/api/my-booking/${token}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, date, time }) })
    const j = await r.json().catch(() => ({}))
    setBusy(false)
    if (!r.ok) { setMsg({ ok: false, text: t(ERR[j.code] ?? j.error ?? 'Something went wrong. Please try again.') }); return }
    const fresh = await sb().rpc('manage_booking', { p_token: token })
    if (fresh.data) setD(fresh.data as ManageData)
    if (pay) { const p = await sb().rpc('booking_payment', { p_token: token }); if (p.data) setPay(p.data as BookingPayment) }
    setMode('view'); setDate(null)
    setMsg({ ok: true, text: action === 'confirm' ? t('Thanks — the salon knows you’re coming.') : action === 'cancel' ? t('Your appointment is cancelled.') : t('Your appointment has been moved.') })
  }

  const when = t('{date} at {time}', { date: L.date(a.date, b.locale), time: L.time(a.time, b.time_format) })

  return (
    <main dir={L.dir} lang={lang} className="min-h-screen bg-[#f7f7fa] px-4 py-8">
      <div className="mx-auto max-w-lg">
        <div className="mb-5 flex items-center gap-3">
          {b.logo ? <img src={b.logo} alt={b.name} className="h-11 max-w-[140px] rounded-xl bg-white object-contain p-1 ring-1 ring-black/5" />
            : <div className="flex h-11 w-11 items-center justify-center rounded-xl text-sm font-bold text-white" style={{ background: brand }}>{b.name.slice(0, 2).toUpperCase()}</div>}
          <div><p className="font-semibold text-gray-900">{b.name}</p><p className="text-sm text-gray-500">{t('Your appointment')}</p></div>
          <LanguageSwitch lang={lang} className="ms-auto" />
        </div>

        <section className="rounded-2xl bg-white p-5 shadow-sm ring-1 ring-gray-200">
          <p className="text-sm text-gray-500">{t('Hi {name},', { name: a.client_name.split(' ')[0] })}</p>
          <p className={`mt-1 text-xl font-bold ${cancelled ? 'text-gray-400 line-through' : 'text-gray-900'}`}>{when}</p>
          <dl className="mt-4 space-y-1.5 text-sm">
            <div className="flex justify-between gap-4"><dt className="text-gray-500">{t('Services')}</dt><dd className="text-end font-medium text-gray-900">{a.services || '—'}</dd></div>
            <div className="flex justify-between gap-4"><dt className="text-gray-500">{t('Length')}</dt><dd className="font-medium text-gray-900">{L.duration(a.duration)}</dd></div>
            {a.staff && <div className="flex justify-between gap-4"><dt className="text-gray-500">{t('With')}</dt><dd className="font-medium text-gray-900">{a.staff}</dd></div>}
            {a.total != null && Number(a.total) > 0 && <div className="flex justify-between gap-4"><dt className="text-gray-500">{t('Price')}</dt><dd className="font-medium text-gray-900">{formatPrice(Number(a.total), b.currency, L.locale(b.locale))}</dd></div>}
            {pay && (pay.status === 'paid' || pay.status === 'refunded') && <div className="flex justify-between gap-4"><dt className="text-gray-500">{t('Paid online')}</dt><dd className="font-medium text-gray-900">{cash(pay.amount)}</dd></div>}
            {pay?.status === 'paid' && Number(pay.left) > 0 && !cancelled && !done && <div className="flex justify-between gap-4"><dt className="text-gray-500">{t('Pay at the salon')}</dt><dd className="font-medium text-gray-900">{cash(pay.left)}</dd></div>}
            {pay && Number(pay.refunded) > 0 && <div className="flex justify-between gap-4"><dt className="text-gray-500">{t('Returned to your card')}</dt><dd className="font-medium text-gray-900">{cash(pay.refunded)}</dd></div>}
            <div className="flex justify-between gap-4"><dt className="text-gray-500">{t('Status')}</dt><dd className="font-medium text-gray-900">
              {cancelled ? t('Cancelled') : unpaid ? t('Waiting for your payment') : done ? t('Completed') : a.status === 'pending' ? t('Waiting for the salon to confirm') : a.confirmed_by_client ? t('Confirmed — see you then') : t('Booked')}
            </dd></div>
          </dl>
          {appSlug && <a href={`/my/${appSlug}`} className="mt-4 block text-sm font-semibold" style={{ color: brand }}>{t('See all your visits and bookings in one place')}</a>}
          {(b.address || a.branch) && <p className="mt-4 flex items-start gap-2 text-sm text-gray-600"><MapPin className="mt-0.5 h-4 w-4 shrink-0 text-gray-400" />{[a.branch, b.address].filter(Boolean).join(' · ')}</p>}
        </section>

        {msg && <p className={`mt-4 rounded-xl p-3 text-sm ${msg.ok ? 'bg-emerald-50 text-emerald-900' : 'bg-red-50 text-red-700'}`}>{msg.text}</p>}

        {justPaid && pay?.status === 'paid' && !cancelled && !msg && (
          <p role="status" className="mt-4 rounded-xl bg-emerald-50 p-3 text-sm text-emerald-900">{a.status === 'pending' ? t('Payment received. The salon will confirm your appointment. If they can’t, you get all your money back.') : t('Payment received. You’re booked!')}</p>
        )}
        {unpaid && !cancelled && (
          <section className="mt-4 rounded-2xl bg-white p-5 shadow-sm ring-1 ring-gray-200">
            {pay?.pay_url ? (
              <>
                <p className="font-semibold text-gray-900">{t('Pay {amount} to complete your booking', { amount: cash(pay.amount) })}</p>
                <p className="mt-1 text-sm text-gray-500">{t('We’re holding this time for you for 30 minutes. You pay by card on Stripe’s secure page.')}</p>
                <a href={pay.pay_url} className="mt-4 flex h-11 items-center justify-center rounded-xl text-sm font-semibold text-white" style={{ background: brand }}>{t('Pay now')}</a>
              </>
            ) : (
              <>
                <p className="font-semibold text-gray-900">{t('We’re checking your payment')}</p>
                <p className="mt-1 text-sm text-gray-500">{t('This can take a minute. If you’ve paid, you don’t need to do anything.')}</p>
                <button onClick={() => window.location.reload()} className="mt-4 h-10 w-full rounded-lg border border-gray-300 text-sm font-medium">{t('Check again')}</button>
              </>
            )}
          </section>
        )}
        {pay?.status === 'expired' && cancelled && (
          <section className="mt-4 rounded-2xl bg-white p-5 shadow-sm ring-1 ring-gray-200">
            <p className="font-semibold text-gray-900">{t('This booking wasn’t paid, so the time was given back')}</p>
            <p className="mt-1 text-sm text-gray-500">{t('You haven’t been charged.')}</p>
            {b.slug && <a href={`/book/${b.slug}`} className="mt-4 flex h-11 items-center justify-center rounded-xl text-sm font-semibold text-white" style={{ background: brand }}>{t('Book another time')}</a>}
          </section>
        )}
        {pay && Number(pay.refunded) > 0 && <p className="mt-4 rounded-xl bg-white p-3 text-sm text-gray-600 ring-1 ring-gray-200">{t('Your bank usually shows the returned money within 5 to 10 days.')}</p>}

        {!cancelled && !done && !unpaid && forms.length > 0 && (
          <section className="mt-4 rounded-2xl bg-white p-5 shadow-sm ring-1 ring-gray-200">
            <p className="font-semibold text-gray-900">{forms.some((f) => f.status === 'pending') ? t('Please fill in before your visit') : t('Your forms are done')}</p>
            <ul className="mt-3 divide-y divide-gray-100">
              {forms.map((f, i) => (
                <li key={i} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                  <span className="font-medium text-gray-900">{f.name}</span>
                  {f.status === 'pending' && f.token
                    ? <a href={formPath(f.token)} className="inline-flex h-9 shrink-0 items-center rounded-lg px-4 font-semibold text-white" style={{ background: brand }}>{t('Fill in')}</a>
                    : <span className="flex shrink-0 items-center gap-1.5 text-emerald-700"><Check className="h-4 w-4" /> {t('Signed')}</span>}
                </li>
              ))}
            </ul>
          </section>
        )}

        {!cancelled && !done && mode === 'view' && (
          <div className="mt-4 grid gap-2">
            {!a.confirmed_by_client && !unpaid && (
              <button onClick={() => act('confirm')} disabled={busy} className="flex h-11 items-center justify-center gap-2 rounded-xl text-sm font-semibold text-white disabled:opacity-60" style={{ background: brand }}>
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />} {t('I’ll be there')}
              </button>
            )}
            {d.can_reschedule && !unpaid && (
              <button onClick={() => { setMode('move'); setMsg(null) }} className="flex h-11 items-center justify-center gap-2 rounded-xl border border-gray-300 bg-white text-sm font-semibold text-gray-800">
                <CalendarClock className="h-4 w-4" /> {t('Change date or time')}
              </button>
            )}
            {d.can_change && (
              <button onClick={() => { setMode('cancel'); setMsg(null) }} className="flex h-11 items-center justify-center gap-2 rounded-xl border border-gray-300 bg-white text-sm font-semibold text-red-600">
                <XCircle className="h-4 w-4" /> {t('Cancel appointment')}
              </button>
            )}
            {!d.can_change && (
              <p className="text-center text-sm text-gray-500">
                {b.change_hours == null ? t('To change or cancel, please contact the salon.') : t('Changes online are possible up to {hours} before. Please contact the salon.', { hours: L.hours(b.change_hours) })}
              </p>
            )}
          </div>
        )}

        {mode === 'cancel' && (
          <div className="mt-4 rounded-2xl bg-white p-5 ring-1 ring-gray-200">
            <p className="font-semibold text-gray-900">{t('Cancel this appointment?')}</p>
            <p className="mt-1 text-sm text-gray-500">{when}. {t('This can’t be undone online.')}</p>
            {pay?.status === 'paid' && <p className={`mt-2 text-sm ${pay.refundable ? 'text-emerald-800' : 'text-red-700'}`}>{pay.refundable ? t('{amount} goes back to your card.', { amount: cash(pay.amount - pay.refunded) }) : t('It’s too late for a refund: the salon keeps the {amount} you paid online.', { amount: cash(pay.amount - pay.refunded) })}</p>}
            <div className="mt-4 grid grid-cols-2 gap-2">
              <button onClick={() => setMode('view')} className="h-10 rounded-lg border border-gray-300 text-sm font-medium">{t('Keep it')}</button>
              <button onClick={() => act('cancel')} disabled={busy} className="flex h-10 items-center justify-center gap-2 rounded-lg bg-red-600 text-sm font-semibold text-white disabled:opacity-60">
                {busy && <Loader2 className="h-4 w-4 animate-spin" />} {t('Yes, cancel')}
              </button>
            </div>
          </div>
        )}

        {mode === 'move' && (
          <div className="mt-4 rounded-2xl bg-white p-5 ring-1 ring-gray-200">
            <p className="font-semibold text-gray-900">{t('Pick a new day')}</p>
            <div className="mt-3 flex gap-2 overflow-x-auto pb-2">
              {days.map((x) => {
                const dt = new Date(x + 'T12:00:00Z'), on = x === date
                return (
                  <button key={x} onClick={() => setDate(x)} className="flex w-14 shrink-0 flex-col items-center rounded-xl border py-2 text-sm"
                    style={{ borderColor: on ? brand : '#e5e7eb', background: on ? brand : 'white', color: on ? 'white' : '#111827' }}>
                    <span className="text-[11px] opacity-70">{dt.toLocaleDateString(L.locale(b.locale), { weekday: 'short', timeZone: 'UTC' })}</span>
                    <span className="font-semibold">{dt.getUTCDate()}</span>
                  </button>
                )
              })}
            </div>
            {date && (slots === null ? <div className="flex justify-center py-4"><Loader2 className="h-5 w-5 animate-spin text-gray-400" /></div>
              : slots.length === 0 ? <p className="py-3 text-center text-sm text-gray-500">{t('No times on this day. Try another.')}</p>
              : <div className="mt-2 grid grid-cols-4 gap-2">{slots.map((s) => (
                  <button key={s} onClick={() => setTime(s)} className="h-9 rounded-lg border text-sm font-medium"
                    style={{ borderColor: time === s ? brand : '#e5e7eb', background: time === s ? brand : 'white', color: time === s ? 'white' : '#111827' }}>
                    {L.time(s, b.time_format)}
                  </button>))}</div>)}
            <div className="mt-4 grid grid-cols-2 gap-2">
              <button onClick={() => { setMode('view'); setDate(null) }} className="h-10 rounded-lg border border-gray-300 text-sm font-medium">{t('Back')}</button>
              <button onClick={() => act('reschedule')} disabled={busy || !date || !time} className="flex h-10 items-center justify-center gap-2 rounded-lg text-sm font-semibold text-white disabled:opacity-50" style={{ background: brand }}>
                {busy && <Loader2 className="h-4 w-4 animate-spin" />} {t('Move appointment')}
              </button>
            </div>
          </div>
        )}

        {b.phone && <a href={`tel:${b.phone.replace(/[^\d+]/g, '')}`} className="mt-6 flex items-center justify-center gap-2 text-sm text-gray-600"><Phone className="h-4 w-4" /> <span dir="ltr">{b.phone}</span></a>}
        <p className="mt-8 text-center text-xs text-gray-400">{t('Powered by SnipForce')}</p>
      </div>
    </main>
  )
}
