'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { createClient } from '@supabase/supabase-js'
import { ArrowLeft, CalendarPlus, Check, Clock, Loader2, MapPin, Users } from 'lucide-react'
import { formatDuration, formatPrice } from '@/lib/booking'
import {
  AVAIL_LABEL, doesAll, formatWait, queueErrorMessage, trackUrl,
  type Availability, type CheckinPageData, type JoinResult,
} from '@/lib/queue'
import { TicketShare } from '@/components/queue/TicketShare'
import BookingFlow from '../BookingFlow'
import { contrast, resolveSite } from '@/lib/booking-site'
import { StaffAvatar } from '@/components/StaffAvatar'

const BRAND = '#3c3591'
const sb = () => createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { persistSession: false } })
type Mode = 'home' | 'queue' | 'book'
type Step = 'services' | 'staff' | 'details' | 'ticket'
const savedKey = (slug: string, branch: string) => `sf.queue.${slug}.${branch}`

function initials(name: string): string {
  const w = name.trim().split(/\s+/).filter(Boolean)
  return (w.length > 1 ? w[0][0] + w[1][0] : name.slice(0, 2)).toUpperCase()
}

const dot: Record<string, string> = { now: '#16a34a', soon: '#d97706', busy: '#d97706', later: '#9ca3af', off: '#d1d5db' }

export default function CheckinFlow({ slug, branchSlug, data, kiosk }: { slug: string; branchSlug: string; data: CheckinPageData; kiosk: boolean }) {
  const { business, queue } = data
  // the salon's own colour from its booking website (when it reads well on white), else SnipForce purple
  const brand = (() => { const p = resolveSite(data.site?.config ?? null, business).colors.primary; return contrast(p, '#ffffff') >= 3 ? p : BRAND })()
  const money = (n: number) => formatPrice(n, business.currency, business.locale)
  const showPrices = business.show_prices !== false
  const showDurations = business.show_durations !== false
  const canQueue = queue.enabled && queue.open && (queue.remote || kiosk)
  const canBook = queue.bookings
  const k = kiosk // bigger type and touch targets on the salon's screen

  const [mode, setMode] = useState<Mode>('home')
  const [step, setStep] = useState<Step>('services')
  const [serviceIds, setServiceIds] = useState<string[]>([])
  const [staffId, setStaffId] = useState<string | null>(null)
  const [avail, setAvail] = useState<Availability | null>(null)
  const [availError, setAvailError] = useState(false)
  const [form, setForm] = useState({ name: '', phone: '', email: '' })
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [ticket, setTicket] = useState<JoinResult | null>(null)
  const [saved, setSaved] = useState<{ token: string; number: number; day: string } | null>(null)
  const [resetIn, setResetIn] = useState<number | null>(null)

  // services someone here can do as a walk-in
  const services = useMemo(() => data.services.filter((s) => data.queue_staff.some((p) => doesAll(p.services, [s.id]))), [data.services, data.queue_staff])
  const chosen = serviceIds.map((id) => services.find((s) => s.id === id)).filter((s): s is (typeof services)[number] => !!s)
  const total = chosen.reduce((a, s) => a + Number(s.price || 0), 0)
  const duration = chosen.reduce((a, s) => a + s.duration, 0)
  const staffName = (id: string | null) => data.queue_staff.find((p) => p.id === id)?.name ?? null
  const photoOf = (id: string | null) => data.queue_staff.find((p) => p.id === id)?.photo ?? null

  // a ticket from earlier today on this phone (not on the shared kiosk)
  useEffect(() => {
    if (kiosk) return
    try {
      const raw = localStorage.getItem(savedKey(slug, branchSlug))
      if (raw) {
        const v = JSON.parse(raw)
        if (v?.day === business.today && v?.token) setSaved(v)
        else localStorage.removeItem(savedKey(slug, branchSlug))
      }
    } catch { /* storage blocked */ }
  }, [kiosk, slug, branchSlug, business.today])

  const loadAvail = useCallback(async (ids: string[]) => {
    if (ids.length === 0) return
    const { data: a, error: e } = await sb().rpc('checkin_availability', { p_slug: slug, p_branch: branchSlug, p_service_ids: ids })
    if (e || !a) { setAvailError(true); return }
    setAvailError(false)
    setAvail(a as Availability)
  }, [slug, branchSlug])

  // live availability while choosing who
  useEffect(() => {
    if (mode !== 'queue' || step !== 'staff') return
    setAvail(null)
    loadAvail(serviceIds)
    const t = setInterval(() => loadAvail(serviceIds), 20000)
    return () => clearInterval(t)
  }, [mode, step, serviceIds, loadAvail])

  const reset = useCallback(() => {
    setMode('home'); setStep('services'); setServiceIds([]); setStaffId(null); setAvail(null)
    setForm({ name: '', phone: '', email: '' }); setError(null); setTicket(null); setResetIn(null)
  }, [])

  // kiosk: back to the start after the ticket is shown, or when left half-way
  const lastTouch = useRef(0)
  useEffect(() => {
    if (!kiosk) return
    lastTouch.current = Date.now()
    const touch = () => { lastTouch.current = Date.now() }
    window.addEventListener('pointerdown', touch); window.addEventListener('keydown', touch)
    const t = setInterval(() => {
      const idle = (Date.now() - lastTouch.current) / 1000
      if (ticket) {
        const left = Math.max(0, 45 - Math.floor(idle))
        setResetIn(left)
        if (left === 0) reset()
      } else if (mode !== 'home' && idle > 90) reset()
    }, 1000)
    return () => { clearInterval(t); window.removeEventListener('pointerdown', touch); window.removeEventListener('keydown', touch) }
  }, [kiosk, ticket, mode, reset])

  function toggle(id: string) {
    setServiceIds((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]))
    setStaffId(null)
  }

  async function join() {
    setError(null)
    if (form.name.trim().length < 2) { setError('Please enter your name.'); return }
    if (form.phone.replace(/\D/g, '').length < 6) { setError('Please enter a valid phone number.'); return }
    setSubmitting(true)
    const { data: r, error: e } = await sb().rpc('queue_join', {
      p_slug: slug, p_branch: branchSlug, p_name: form.name.trim(), p_phone: form.phone.trim(), p_email: k ? null : form.email.trim() || null,
      p_service_ids: serviceIds, p_staff_id: staffId, p_source: kiosk ? 'kiosk' : 'online',
    })
    setSubmitting(false)
    if (e || !r) { setError(queueErrorMessage(e?.message)); return }
    const res = r as JoinResult
    setTicket(res); setStep('ticket')
    if (!kiosk) {
      try { localStorage.setItem(savedKey(slug, branchSlug), JSON.stringify({ token: res.token, number: res.number, day: business.today })) } catch { /* storage blocked */ }
      setSaved({ token: res.token, number: res.number, day: business.today })
    }
    window.scrollTo({ top: 0 })
  }

  function back() {
    setError(null)
    if (step === 'details') setStep('staff')
    else if (step === 'staff') setStep('services')
    else setMode('home')
  }

  if (mode === 'book') {
    return (
      <div>
        {(canQueue || saved) && (
          <div className="bg-[#17163a] px-4 py-2.5 text-center text-sm text-white">
            Here now? <button className="font-semibold underline" onClick={() => setMode('home')}>Join today’s walk-in queue instead</button>
          </div>
        )}
        <BookingFlow slug={slug} data={data} initialBranchId={data.branch?.id ?? null} />
      </div>
    )
  }

  const h1 = k ? 'text-3xl font-bold text-gray-900' : 'text-xl font-bold text-gray-900'
  const location = data.branch?.name ?? null

  return (
    <div className="min-h-screen bg-[#f7f7fa]">
      <header className="bg-[radial-gradient(700px_260px_at_90%_0%,#e2d4f6_0%,transparent_65%),radial-gradient(600px_240px_at_10%_0%,#f7cfe0_0%,transparent_60%)] bg-white">
        <div className={`mx-auto flex max-w-3xl items-center gap-3.5 px-4 ${k ? 'py-8' : 'py-6'}`}>
          {business.logo
            ? <img src={business.logo} alt={business.name} className={`${k ? 'h-16' : 'h-12'} max-w-[160px] rounded-xl bg-white object-contain p-1 shadow-sm ring-1 ring-black/5`} />
            : <div className={`flex ${k ? 'h-16 w-16 text-lg' : 'h-12 w-12 text-sm'} items-center justify-center rounded-xl bg-gradient-to-br from-[#4a41b0] to-[#1f1d4f] font-bold text-white`}>{initials(business.name)}</div>}
          <div className="min-w-0">
            <p className={`truncate font-semibold tracking-tight text-[#17163a] ${k ? 'text-2xl' : 'text-lg'}`}>{business.name}</p>
            <p className={`truncate text-[#6c6b86] ${k ? 'text-base' : 'text-[13px]'}`}>{[location, data.branch?.address ?? business.address].filter(Boolean).join(', ') || 'Walk-ins welcome'}</p>
          </div>
        </div>
      </header>

      <main className={`mx-auto max-w-3xl px-4 ${k ? 'pb-16 pt-8' : 'pb-28 pt-5'}`}>
        {mode === 'home' && (
          <section>
            {saved && !kiosk && (
              <Link href={`/q/${saved.token}`} className="mb-4 flex items-center justify-between rounded-xl bg-[#17163a] px-4 py-3 text-sm text-white">
                <span>You’re number <b>{saved.number}</b> in today’s queue</span><span className="font-semibold underline">See your place</span>
              </Link>
            )}
            <h1 className={h1}>{k ? 'Welcome! How can we help?' : 'Visit us today or book ahead'}</h1>
            <div className={`mt-5 grid gap-3 ${canBook ? 'sm:grid-cols-2' : ''}`}>
              <button type="button" disabled={!canQueue} onClick={() => { setMode('queue'); setStep('services') }}
                className={`flex flex-col items-start rounded-2xl border bg-white text-left disabled:cursor-not-allowed disabled:opacity-60 ${k ? 'p-7' : 'p-5'}`}
                style={{ borderColor: canQueue ? brand : '#e6e5ef', boxShadow: canQueue ? `0 0 0 1px ${brand}` : undefined }}>
                <span className={`flex items-center justify-center rounded-full text-white ${k ? 'h-14 w-14' : 'h-11 w-11'}`} style={{ background: brand }}><Users className={k ? 'h-7 w-7' : 'h-5 w-5'} /></span>
                <span className={`mt-3 font-bold text-gray-900 ${k ? 'text-2xl' : 'text-lg'}`}>Join the queue now</span>
                <span className={`mt-1 text-gray-600 ${k ? 'text-lg' : 'text-sm'}`}>
                  {!queue.enabled ? 'Walk-in check-in isn’t available at the moment.'
                    : !queue.open ? 'We’re not taking walk-ins right now.'
                    : !queue.remote && !kiosk ? 'Please check in on the screen at the salon.'
                    : queue.waiting === 0 ? 'Nobody waiting right now.' : `${queue.waiting} ${queue.waiting === 1 ? 'person' : 'people'} waiting`}
                </span>
              </button>
              {canBook && (
                <button type="button" onClick={() => setMode('book')}
                  className={`flex flex-col items-start rounded-2xl border border-[#e6e5ef] bg-white text-left ${k ? 'p-7' : 'p-5'}`}>
                  <span className={`flex items-center justify-center rounded-full bg-gray-100 ${k ? 'h-14 w-14' : 'h-11 w-11'}`}><CalendarPlus className={`${k ? 'h-7 w-7' : 'h-5 w-5'} text-gray-600`} /></span>
                  <span className={`mt-3 font-bold text-gray-900 ${k ? 'text-2xl' : 'text-lg'}`}>Book for later</span>
                  <span className={`mt-1 text-gray-600 ${k ? 'text-lg' : 'text-sm'}`}>Choose a day and time that suits you.</span>
                </button>
              )}
            </div>
            {!canQueue && !canBook && <p className="mt-4 text-sm text-gray-500">Please speak to reception{business.phone ? <> or call <a className="underline" href={`tel:${business.phone}`}>{business.phone}</a></> : ''}.</p>}
            {data.branch?.address && !k && <p className="mt-6 flex items-center gap-1.5 text-sm text-gray-500"><MapPin className="h-4 w-4" /> {data.branch.address}</p>}
          </section>
        )}

        {mode === 'queue' && step !== 'ticket' && (
          <button onClick={back} className={`mb-3 inline-flex items-center gap-1 text-gray-500 hover:text-gray-900 ${k ? 'text-lg' : 'text-sm'}`}><ArrowLeft className="h-4 w-4" /> Back</button>
        )}

        {mode === 'queue' && step === 'services' && (
          <section>
            <h1 className={h1}>What would you like today?</h1>
            <ul className="mt-4 divide-y divide-gray-100 overflow-hidden rounded-xl border border-gray-200 bg-white">
              {services.map((s) => {
                const on = serviceIds.includes(s.id)
                return (
                  <li key={s.id}>
                    <button onClick={() => toggle(s.id)} aria-pressed={on} className={`flex w-full items-center gap-3 px-4 text-left hover:bg-gray-50 ${k ? 'py-5' : 'py-3.5'}`}>
                      <span className={`flex shrink-0 items-center justify-center rounded-md border ${k ? 'h-7 w-7' : 'h-5 w-5'}`} style={{ background: on ? brand : 'white', borderColor: on ? brand : '#d1d5db' }}>
                        {on && <Check className="h-3.5 w-3.5 text-white" />}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className={`block font-medium text-gray-900 ${k ? 'text-xl' : ''}`}>{s.name}</span>
                        {showDurations && <span className={`text-gray-500 ${k ? 'text-base' : 'text-sm'}`}>{formatDuration(s.duration)}</span>}
                      </span>
                      {showPrices && <span className={`font-semibold text-gray-900 ${k ? 'text-lg' : 'text-sm'}`}>{Number(s.price) > 0 ? money(Number(s.price)) : 'Free'}</span>}
                    </button>
                  </li>
                )
              })}
              {services.length === 0 && <li className="p-5 text-center text-sm text-gray-500">No services are available for walk-ins here. Please ask at reception.</li>}
            </ul>
            {showPrices && services.length > 0 && business.tax_note && <p className={`mt-2 text-gray-500 ${k ? 'text-base' : 'text-xs'}`}>Prices include {business.tax_note === 'Tax' ? 'tax' : business.tax_note}</p>}
          </section>
        )}

        {mode === 'queue' && step === 'staff' && (
          <section>
            <h1 className={h1}>Who would you like?</h1>
            <p className={`mt-1 text-gray-500 ${k ? 'text-lg' : 'text-sm'}`}>Waiting times update live.</p>
            {availError && <p role="alert" className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">Couldn’t load waiting times. <button className="underline" onClick={() => loadAvail(serviceIds)}>Try again</button></p>}
            {!avail && !availError && <div className="mt-8 flex justify-center"><Loader2 className="h-6 w-6 animate-spin text-gray-400" /></div>}
            {avail && (
              <div className="mt-4 grid gap-2 sm:grid-cols-2">
                <button onClick={() => { setStaffId(null); setStep('details') }} disabled={avail.any_wait == null}
                  className={`flex items-center gap-3 rounded-xl border bg-white text-left disabled:opacity-50 ${k ? 'p-5' : 'p-4'}`} style={{ borderColor: brand, boxShadow: `0 0 0 1px ${brand}` }}>
                  <span className="flex h-10 w-10 items-center justify-center rounded-full bg-gray-100"><Users className="h-5 w-5 text-gray-500" /></span>
                  <span className="min-w-0 flex-1">
                    <span className={`block font-semibold text-gray-900 ${k ? 'text-xl' : ''}`}>Anyone available</span>
                    <span className={`text-gray-500 ${k ? 'text-base' : 'text-sm'}`}>Shortest wait</span>
                  </span>
                  <span className={`font-semibold text-gray-900 ${k ? 'text-lg' : 'text-sm'}`}>{formatWait(avail.any_wait)}</span>
                </button>
                {avail.staff.map((p) => (
                  <button key={p.staff_id} onClick={() => { setStaffId(p.staff_id); setStep('details') }} disabled={p.status === 'off'}
                    className={`flex items-center gap-3 rounded-xl border border-[#e6e5ef] bg-white text-left disabled:cursor-not-allowed disabled:opacity-50 ${k ? 'p-5' : 'p-4'}`}>
                    <StaffAvatar name={p.name} photo={photoOf(p.staff_id)} size={k ? 56 : 40} />
                    <span className="min-w-0 flex-1">
                      <span className={`block font-semibold text-gray-900 ${k ? 'text-xl' : ''}`}>{p.name}</span>
                      <span className={`inline-flex items-center gap-1.5 text-gray-500 ${k ? 'text-base' : 'text-sm'}`}>
                        <span className="h-2 w-2 rounded-full" style={{ background: dot[p.status] }} />{AVAIL_LABEL[p.status]}
                      </span>
                    </span>
                    {p.status !== 'off' && <span className={`font-semibold text-gray-900 ${k ? 'text-lg' : 'text-sm'}`}>{formatWait(p.wait)}</span>}
                  </button>
                ))}
              </div>
            )}
            {avail && avail.any_wait == null && <p className="mt-4 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">There isn’t enough time left today for {chosen.length > 1 ? 'these services' : 'this service'}.{canBook && <> <button className="font-semibold underline" onClick={() => setMode('book')}>Book for another day</button></>}</p>}
          </section>
        )}

        {mode === 'queue' && step === 'details' && (
          <section>
            <h1 className={h1}>Your details</h1>
            <p className={`mt-1 text-gray-500 ${k ? 'text-lg' : 'text-sm'}`}>We’ll call you by your first name. Your number is never shown on screens.</p>
            <form className="mt-4 space-y-3" onSubmit={(e) => { e.preventDefault(); join() }}>
              <label className="block">
                <span className={`font-medium text-gray-700 ${k ? 'text-lg' : 'text-sm'}`}>Name</span>
                <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} autoComplete="name" maxLength={120} required
                  className={`mt-1 w-full rounded-xl border border-gray-300 bg-white px-3 outline-none focus:border-[#3c3591] focus:ring-2 focus:ring-[#3c3591]/20 ${k ? 'py-4 text-xl' : 'py-2.5'}`} />
              </label>
              <label className="block">
                <span className={`font-medium text-gray-700 ${k ? 'text-lg' : 'text-sm'}`}>Mobile number</span>
                <input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} type="tel" inputMode="tel" autoComplete={k ? 'off' : 'tel'} maxLength={30} required
                  className={`mt-1 w-full rounded-xl border border-gray-300 bg-white px-3 outline-none focus:border-[#3c3591] focus:ring-2 focus:ring-[#3c3591]/20 ${k ? 'py-4 text-xl' : 'py-2.5'}`} />
              </label>
              {!k && (
                <label className="block">
                  <span className="text-sm font-medium text-gray-700">Email <span className="font-normal text-gray-400">(optional)</span></span>
                  <input value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} type="email" autoComplete="email" maxLength={200}
                    className="mt-1 w-full rounded-xl border border-gray-300 bg-white px-3 py-2.5 outline-none focus:border-[#3c3591] focus:ring-2 focus:ring-[#3c3591]/20" />
                </label>
              )}
              <div className={`rounded-xl border border-gray-200 bg-white p-4 ${k ? 'text-lg' : 'text-sm'}`}>
                <p className="font-medium text-gray-900">{chosen.map((s) => s.name).join(' + ')}</p>
                <p className="mt-0.5 text-gray-500">
                  {staffName(staffId) ? `With ${staffName(staffId)}` : 'With the first available team member'}
                  {showDurations && duration > 0 && ` · ${formatDuration(duration)}`}{showPrices && total > 0 && ` · ${money(total)}`}
                </p>
                <p className="mt-2 text-gray-500">You’ll pay at reception after your visit.</p>
              </div>
              {error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{error}{saved && error.includes('already') && <> <Link className="font-semibold underline" href={`/q/${saved.token}`}>See your place</Link></>}</p>}
              <button type="submit" disabled={submitting}
                className={`flex w-full items-center justify-center gap-2 rounded-xl font-semibold text-white disabled:opacity-60 ${k ? 'py-5 text-xl' : 'py-3.5'}`} style={{ background: brand }}>
                {submitting && <Loader2 className="h-4 w-4 animate-spin" />} Join the queue
              </button>
            </form>
          </section>
        )}

        {mode === 'queue' && step === 'ticket' && ticket && (
          <section className="text-center">
            <p className={`font-medium text-gray-500 ${k ? 'text-xl' : 'text-sm'}`}>You’re in the queue{form.name ? `, ${form.name.trim().split(/\s+/)[0]}` : ''}</p>
            <p className={`mt-2 font-bold tabular-nums tracking-tight ${k ? 'text-8xl' : 'text-7xl'}`} style={{ color: brand }}>{ticket.number}</p>
            <p className={`text-gray-500 ${k ? 'text-lg' : 'text-sm'}`}>Your number</p>
            <div className={`mx-auto mt-5 grid max-w-md grid-cols-2 gap-2 text-left ${k ? 'text-lg' : 'text-sm'}`}>
              <div className="rounded-xl bg-white p-3 ring-1 ring-gray-200">
                <p className="flex items-center gap-1.5 text-gray-500"><Clock className="h-4 w-4" /> Estimated wait</p>
                <p className="mt-0.5 font-semibold text-gray-900">{formatWait(ticket.wait)}</p>
              </div>
              <div className="rounded-xl bg-white p-3 ring-1 ring-gray-200">
                <p className="flex items-center gap-1.5 text-gray-500"><Users className="h-4 w-4" /> {staffId || !ticket.staff_id ? 'With' : 'Likely with'}</p>
                <p className="mt-0.5 truncate font-semibold text-gray-900">{staffName(staffId) ?? staffName(ticket.staff_id) ?? 'First available'}</p>
              </div>
            </div>
            <div className="mx-auto mt-6 max-w-md">
              <p className={`mb-3 text-gray-600 ${k ? 'text-lg' : 'text-sm'}`}>{k ? 'Scan to follow your place on your phone — you can wait nearby.' : 'Keep this link to follow your place live. Share it to WhatsApp or anywhere you like.'}</p>
              <TicketShare url={trackUrl(window.location.origin, ticket.token)} title={`My place at ${business.name}`}
                text={`I’m number ${ticket.number} in the queue at ${business.name}. Live updates:`} brand={brand} showQr={kiosk} big={k} actions={!kiosk} />
              {!kiosk && <Link href={`/q/${ticket.token}`} className="mt-5 block rounded-xl py-3.5 font-semibold text-white" style={{ background: brand }}>See my place live</Link>}
              {kiosk && <button onClick={reset} className="mt-6 w-full rounded-xl border border-gray-300 bg-white py-4 text-lg font-semibold text-gray-800">Done{resetIn != null ? ` (${resetIn})` : ''}</button>}
            </div>
          </section>
        )}
      </main>

      {mode === 'queue' && (step === 'services' || step === 'staff') && (
        <div className="fixed inset-x-0 bottom-0 border-t border-gray-200 bg-white/95 backdrop-blur">
          <div className={`mx-auto flex max-w-3xl items-center gap-3 px-4 ${k ? 'py-5' : 'py-3'}`}>
            <div className={`min-w-0 flex-1 ${k ? 'text-lg' : 'text-sm'}`}>
              {chosen.length === 0 ? <span className="text-gray-500">Choose one or more services</span>
                : <><span className="font-semibold text-gray-900">{chosen.length} {chosen.length === 1 ? 'service' : 'services'}</span>
                    <span className="text-gray-500">{showDurations ? ` · ${formatDuration(duration)}` : ''}{showPrices && total > 0 ? ` · ${money(total)}` : ''}</span></>}
            </div>
            {step === 'services' && (
              <button disabled={chosen.length === 0} onClick={() => setStep('staff')}
                className={`rounded-xl font-semibold text-white disabled:opacity-40 ${k ? 'px-8 py-4 text-xl' : 'px-5 py-3'}`} style={{ background: brand }}>Continue</button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
