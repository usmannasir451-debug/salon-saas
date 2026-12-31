'use client'

import { WaitlistJoin } from './WaitlistJoin'
import { useEffect, useMemo, useRef, useState } from 'react'
import { createClient } from '@supabase/supabase-js'
import { ArrowLeft, Check, CalendarPlus, Clock, Loader2, MapPin, Phone, User, Users } from 'lucide-react'
import {
  addDays, addTime, bookingErrorMessage, buildIcs, formatDateLong, formatDuration, formatPrice, formatTime, hoursFor, staffDoesOnline, weekdayOf,
  type BookingPageData, type BookingResult, type BookingStaff, type PlanPart,
} from '@/lib/booking'
import { choiceExtra, priceRange, questionsFor, quoteOptions, unitPrice, type BookingAnswers, type PricingSetup } from '@/lib/pricing'
import { StaffAvatar } from '@/components/StaffAvatar'
import { resolveSite, siteCssVars } from '@/lib/booking-site'

type Step = 'services' | 'staff' | 'time' | 'details' | 'done'
type Slot = { slot: string; staff_id: string; plan?: PlanPart[] }

const isoAddDaysLocal = (iso: string, n: number) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }
const sb = () => createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { persistSession: false } })

function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean)
  return (words.length > 1 ? words[0][0] + words[1][0] : name.slice(0, 2)).toUpperCase()
}

/** Events the booking website sends to pre-fill the flow (a service or team member picked elsewhere on the page). */
export const BOOK_SERVICE_EVENT = 'sf-book-service'
export const BOOK_STAFF_EVENT = 'sf-book-staff'

/**
 * The booking steps. Colours, fonts and shapes come from the salon's booking website design through
 * CSS variables (--bs-*): set by the page around it (`embedded`), or worked out here (check-in page).
 * `preview` = inside the website builder: everything works except actually booking.
 */
export default function BookingFlow({ slug, data, initialBranchId, embedded = false, preview = false }: { slug: string; data: BookingPageData; initialBranchId?: string | null; embedded?: boolean; preview?: boolean }) {
  const { business, branches, services, staff, hours } = data
  // Optional pricing layers: price by stylist level, and questions that add price/time
  const setup: PricingSetup = useMemo(() => ({
    levelPricing: !!business.level_pricing,
    levelPrices: (data.level_prices ?? []).map((p) => ({ ...p, price: Number(p.price) })),
    staffLevels: Object.fromEntries(staff.map((s) => [s.id, s.level_id ?? null])),
    questions: (data.questions ?? []).map((q) => ({ ...q, choices: q.choices.map((c) => ({ ...c, price_delta: Number(c.price_delta), duration_delta: Number(c.duration_delta) })) })),
  }), [business.level_pricing, data.level_prices, data.questions, staff])
  const money = (n: number) => formatPrice(n, business.currency, business.locale)
  const brand = 'var(--bs-primary)'
  const site = useMemo(() => (embedded ? null : resolveSite(data.site?.config ?? null, business)), [embedded, data.site?.config, business])
  const [step, setStep] = useState<Step>('services')
  const [branchId, setBranchId] = useState<string | null>((initialBranchId && branches.some((b) => b.id === initialBranchId) ? initialBranchId : null) ?? branches[0]?.id ?? null)
  const [serviceIds, setServiceIds] = useState<string[]>([])
  const [staffId, setStaffId] = useState<string | null>(null) // null = anyone (one person for everything)
  // a person per service (when nobody does them all, or the client wants to choose each)
  const [perService, setPerService] = useState(false)
  const [staffBySvc, setStaffBySvc] = useState<Record<string, string | null>>({})
  const [policyOk, setPolicyOk] = useState(false)
  const [date, setDate] = useState<string | null>(null)
  const [slots, setSlots] = useState<Slot[] | null>(null)
  const [slotsError, setSlotsError] = useState(false)
  const [time, setTime] = useState<Slot | null>(null)
  const [answers, setAnswers] = useState<BookingAnswers>({})
  const [form, setForm] = useState({ name: '', phone: '', email: '', notes: '', website: '' })
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<BookingResult | null>(null)
  const topRef = useRef<HTMLDivElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  // inside the website the phone bottom bar only shows while the booking section is on screen
  const [inView, setInView] = useState(!embedded)
  useEffect(() => {
    if (!embedded || !rootRef.current || typeof IntersectionObserver === 'undefined') return
    const io = new IntersectionObserver(([e]) => setInView(e.isIntersecting), { rootMargin: '0px 0px -30% 0px' })
    io.observe(rootRef.current)
    return () => io.disconnect()
  }, [embedded])
  const autoAdvanced = useRef(false)

  // in the order the client picked them: that is the order of the visit
  const chosen = serviceIds.map((id) => services.find((s) => s.id === id)).filter((s): s is (typeof services)[number] => !!s)
  const quotes = Object.fromEntries(chosen.map((s) => [s.id, quoteOptions(questionsFor(setup, s.id), answers[s.id])]))
  const extraMinutes = chosen.reduce((a, s) => a + quotes[s.id].durationDelta, 0)
  const optionsPrice = chosen.reduce((a, s) => a + quotes[s.id].priceDelta, 0)
  const missingAnswers = chosen.some((s) => quotes[s.id].missing.length > 0)
  const totalDuration = Math.max(5, chosen.reduce((a, s) => a + s.duration, 0) + extraMinutes)
  // booking page options (older databases: everything shown, choice optional)
  const showPrices = business.show_prices !== false
  const showDurations = business.show_durations !== false
  const staffChoice = business.staff_choice ?? 'optional'
  const askStaff = staffChoice !== 'hidden'
  const mustPick = staffChoice === 'required'

  // who can do what (at the chosen location)
  const here = useMemo(() => staff.filter((p) => !branchId || !p.branch_ids || p.branch_ids.length === 0 || p.branch_ids.includes(branchId)), [staff, branchId])
  const ableFor = (sid: string) => here.filter((p) => staffDoesOnline(p, sid, branchId))
  const allRounders = here.filter((p) => serviceIds.every((sid) => staffDoesOnline(p, sid, branchId)))
  const needEach = serviceIds.length > 1 && allRounders.length === 0
  const eachMode = askStaff && serviceIds.length > 1 && (perService || needEach)
  // the person per service the client asked for (null = anyone)
  const wanted = (sid: string): string | null => (!askStaff ? null : eachMode ? staffBySvc[sid] ?? null : staffId)
  // who does each service at the chosen time (from the plan), else who was asked for
  const doerOf = (sid: string): string | null => time?.plan?.find((part) => part.service_ids.includes(sid))?.staff_id ?? wanted(sid) ?? (eachMode ? null : time?.staff_id ?? null)
  const servicePrice = (s: { id: string; price: number }) => { const who = doerOf(s.id); return who ? unitPrice(setup, s, who) : priceRange(setup, s, ableFor(s.id).map((p) => p.id)).min }
  const serviceMax = (s: { id: string; price: number }) => { const who = doerOf(s.id); return who ? unitPrice(setup, s, who) : priceRange(setup, s, ableFor(s.id).map((p) => p.id)).max }
  const totalPrice = chosen.reduce((a, s) => a + servicePrice(s), 0) + optionsPrice
  const totalMax = chosen.reduce((a, s) => a + serviceMax(s), 0) + optionsPrice
  const totalLabel = totalMax > totalPrice ? `${money(totalPrice)} – ${money(totalMax)}` : money(totalPrice)
  const staffTotal = (id: string) => chosen.reduce((a, s) => a + unitPrice(setup, s, id), 0) + optionsPrice
  const branch = branches.find((b) => b.id === branchId) ?? null
  const nameOf = (id: string | null | undefined) => (id ? staff.find((s) => s.id === id)?.name ?? null : null)
  const staffName = !eachMode ? nameOf(staffId) : null
  const assignedName = time && !eachMode ? nameOf(time.staff_id) : null
  const staffReady = !askStaff || (eachMode ? serviceIds.every((sid) => !mustPick || !!staffBySvc[sid]) : !mustPick || !!staffId)
  const steps = askStaff ? ['services', 'staff', 'time', 'details'] as Step[] : ['services', 'time', 'details'] as Step[]

  // Dates the business is open, from today up to max_days ahead
  const openDays = useMemo(() => {
    const open = new Set(hoursFor(hours, branchId).map((h) => h.weekday))
    const days: string[] = []
    for (let i = 0; i <= business.max_days && days.length < 60; i++) {
      const d = addDays(business.today, i)
      if (open.has(weekdayOf(d))) days.push(d)
    }
    return days
  }, [hours, branchId, business.today, business.max_days])

  const firstStep = useRef(true)
  useEffect(() => {
    // embedded: don't jump down to the booking section when the page first opens
    if (firstStep.current) { firstStep.current = false; if (embedded) return }
    topRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }, [step, embedded])

  // Load free times whenever the day / choices change
  useEffect(() => {
    if (step !== 'time' || !date) return
    let alive = true
    setSlots(null); setSlotsError(false); setTime(null)
    const wantIds = serviceIds.map((sid) => wanted(sid))
    const extras = serviceIds.map((sid) => quotes[sid]?.durationDelta ?? 0)
    const planned = sb().rpc('booking_plan', { p_slug: slug, p_branch_id: branchId, p_service_ids: serviceIds,
      p_staff_ids: wantIds.some(Boolean) ? wantIds : null, p_date: date, p_extras: extras.some((x) => x) ? extras : null })
    // databases without the 23 Dec update: the one-person slot list
    const loadSlots = planned.then((r) => (r.error && /booking_plan/.test(r.error.message)
      ? sb().rpc('booking_slots', { p_slug: slug, p_branch_id: branchId, p_service_ids: serviceIds, p_staff_id: staffId, p_date: date, ...(extraMinutes ? { p_extra_minutes: extraMinutes } : {}) })
      : r))
    loadSlots
      .then(({ data, error }) => {
        if (!alive) return
        if (error) { setSlotsError(true); setSlots([]); return }
        const list = ((data ?? []) as Slot[]).map((s) => ({ ...s, slot: s.slot.slice(0, 5) }))
        // nothing left today? jump to the next open day once, so clients don't land on an empty day
        const idx = openDays.indexOf(date)
        if (list.length === 0 && !autoAdvanced.current && idx >= 0 && idx < 3 && openDays[idx + 1]) {
          setDate(openDays[idx + 1]); return
        }
        autoAdvanced.current = true
        setSlots(list)
      })
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, date, slug, branchId, serviceIds, staffId, staffBySvc, eachMode, openDays, extraMinutes])

  // pick the first open day when entering the time step
  useEffect(() => { if (step === 'time' && !date && openDays.length) setDate(openDays[0]) }, [step, date, openDays])
  useEffect(() => { autoAdvanced.current = false }, [serviceIds, staffId, staffBySvc, branchId])
  // a chosen person who no longer fits (services or location changed) is dropped
  useEffect(() => {
    if (staffId && !serviceIds.every((sid) => here.some((p) => p.id === staffId && staffDoesOnline(p, sid, branchId)))) setStaffId(null)
    setStaffBySvc((m) => Object.fromEntries(Object.entries(m).filter(([sid, who]) => serviceIds.includes(sid) && (!who || here.some((p) => p.id === who && staffDoesOnline(p, sid, branchId))))))
  }, [serviceIds, branchId, here, staffId])

  function toggleService(id: string) {
    setServiceIds((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]))
  }

  // the website's "Book" buttons (a service on an offer card, "Book with …" on a team card)
  useEffect(() => {
    const onService = (e: Event) => {
      const id = (e as CustomEvent<string>).detail
      if (!services.some((x) => x.id === id)) return
      setServiceIds((ids) => (ids.includes(id) ? ids : [...ids, id])); setStep('services'); setResult(null)
    }
    const onStaff = (e: Event) => {
      const id = (e as CustomEvent<string>).detail
      if (!askStaff || !staff.some((x) => x.id === id)) return
      setPerService(false); setStaffId(id); setResult(null)
      setStep((cur) => (cur === 'done' ? 'services' : cur))
    }
    window.addEventListener(BOOK_SERVICE_EVENT, onService)
    window.addEventListener(BOOK_STAFF_EVENT, onStaff)
    return () => { window.removeEventListener(BOOK_SERVICE_EVENT, onService); window.removeEventListener(BOOK_STAFF_EVENT, onStaff) }
  }, [services, staff, askStaff])

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!time || !date) return
    if (preview) { setError('This is a preview — bookings can’t be made here. Publish your website and use your booking link.'); return }
    setSubmitting(true); setError(null)
    try {
      const res = await fetch('/api/book', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ slug, branchId, serviceIds, date, time: time.slot, ...form, policyOk,
          // the people the chosen time was planned with (so the booking matches what was shown)
          ...(time.plan ? { staffIds: serviceIds.map((sid) => time.plan!.find((part) => part.service_ids.includes(sid))?.staff_id ?? null) } : { staffId: staffId ?? time.staff_id }),
          answers: Object.fromEntries(serviceIds.filter((id) => answers[id]).map((id) => [id, answers[id]])) }),
      })
      const json = await res.json()
      if (!res.ok) {
        setError(json.error ?? bookingErrorMessage(null))
        if (json.code === 'SLOT_TAKEN') { setStep('time'); setTime(null) }
        if (json.code === 'OPTIONS_REQUIRED') setStep('services')
        if (json.code === 'STAFF_REQUIRED') setStep(askStaff ? 'staff' : 'time')
        return
      }
      setResult(json.booking as BookingResult)
      setStep('done')
    } catch {
      setError('Network error — please check your connection and try again.')
    } finally {
      setSubmitting(false)
    }
  }

  function downloadIcs() {
    if (!result) return
    const ics = buildIcs({
      title: `${result.services} — ${business.name}`,
      date: result.date, time: result.time, durationMin: totalDuration,
      location: branch?.address ?? business.address,
      description: `Booked online with ${business.name}${result.staff_name ? ` (with ${result.staff_name})` : ''}.`,
    })
    const url = URL.createObjectURL(new Blob([ics], { type: 'text/calendar' }))
    const a = document.createElement('a')
    a.href = url; a.download = 'appointment.ics'; a.click()
    URL.revokeObjectURL(url)
  }

  function answer(serviceId: string, q: { id: string; kind: 'single' | 'multi' }, choiceId: string) {
    setAnswers((a) => {
      const cur = a[serviceId]?.[q.id] ?? []
      const nextIds = q.kind === 'single' ? (cur[0] === choiceId ? [] : [choiceId]) : cur.includes(choiceId) ? cur.filter((x) => x !== choiceId) : [...cur, choiceId]
      return { ...a, [serviceId]: { ...(a[serviceId] ?? {}), [q.id]: nextIds } }
    })
  }

  const canContinue = step === 'services' ? serviceIds.length > 0 && !missingAnswers : step === 'staff' ? staffReady : step === 'time' ? !!time : false
  const next = () => setStep(steps[Math.min(steps.indexOf(step) + 1, steps.length - 1)])
  const back = () => setStep(steps[Math.max(steps.indexOf(step) - 1, 0)])
  const stepIndex = steps.indexOf(step)
  const stepLabels: Record<string, string> = { services: 'Services', staff: 'Team member', time: 'Date & time', details: 'Your details' }

  // services under their categories (uncategorised last; no headings when the salon has no categories)
  const cats = data.categories ?? []
  const serviceGroups = cats.length
    ? [...cats.map((c) => ({ id: c.id, name: c.name, list: services.filter((x) => x.category_id === c.id) })),
       { id: '', name: 'More services', list: services.filter((x) => !x.category_id || !cats.some((c) => c.id === x.category_id)) }].filter((g) => g.list.length)
    : [{ id: '', name: '', list: services }]

  // times come in opening order; once the clock goes back, it's after midnight (still this day's opening — 27 Dec)
  const lateFrom = (() => { const l = slots ?? []; const i = l.findIndex((s, k) => k > 0 && s.slot < l[k - 1].slot); return i < 0 ? l.length : i })()
  const sameDay = (slots ?? []).slice(0, lateFrom)
  const afterMidnight = (slots ?? []).slice(lateFrom)
  const isLate = (slot: string | undefined) => !!slot && afterMidnight.some((s) => s.slot === slot)
  const morning = sameDay.filter((s) => s.slot < '12:00')
  const afternoon = sameDay.filter((s) => s.slot >= '12:00' && s.slot < '17:00')
  const evening = sameDay.filter((s) => s.slot >= '17:00')

  return (
    <div ref={rootRef} className={embedded ? 'bs-flow' : 'bs-root bs-flow min-h-screen'} style={site ? (siteCssVars(site) as React.CSSProperties) : undefined} data-btn={site?.style.button}>
      <div ref={topRef} className="scroll-mt-20" />
      {/* Header (the booking website shows its own hero instead) */}
      {!embedded && site && (
        <header className="border-b border-[var(--bs-border)] bg-[var(--bs-surface)]">
          <div className="mx-auto flex max-w-5xl items-center gap-3.5 px-4 py-5">
            {site.content.logo
              ? <img src={site.content.logo} alt={site.content.name} className="h-12 max-w-[140px] rounded-[var(--bs-radius-sm)] object-contain" />
              : <div className="flex h-12 w-12 items-center justify-center rounded-[var(--bs-radius-sm)] text-sm font-bold" style={{ background: 'var(--bs-primary)', color: 'var(--bs-on-primary)' }}>{initials(site.content.name)}</div>}
            <div className="min-w-0">
              <p className="bs-h truncate text-lg">{site.content.name}</p>
              <p className="truncate text-[13px] text-[var(--bs-muted)]">{branch?.address ?? business.address ?? (site.content.tagline || 'Book an appointment')}</p>
            </div>
          </div>
        </header>
      )}

      {step !== 'done' && (
        <div className={embedded ? 'pt-1' : 'mx-auto max-w-5xl px-4 pt-5'}>
          <ol className={`grid gap-2 ${steps.length === 4 ? 'grid-cols-4' : 'grid-cols-3'}`} aria-label="Booking progress">
            {steps.map((k) => stepLabels[k]).map((l, i) => (
              <li key={l} className="flex flex-col gap-1.5">
                <span className="h-1 rounded-full" style={{ background: i <= stepIndex ? brand : 'var(--bs-border)' }} />
                <span className={`hidden text-xs sm:block ${i === stepIndex ? 'font-semibold text-[var(--bs-text)]' : 'text-[var(--bs-muted)]'}`}>{l}</span>
              </li>
            ))}
          </ol>
        </div>
      )}

      <div className={`grid gap-6 pt-5 lg:grid-cols-[1fr_320px] ${embedded ? 'pb-6' : 'mx-auto max-w-5xl px-4 pb-32 lg:pb-12'}`}>
        <main className="min-w-0">
          {step !== 'services' && step !== 'done' && (
            <button onClick={back} className="mb-3 inline-flex items-center gap-1 text-sm text-[var(--bs-muted)] hover:text-[var(--bs-text)]"><ArrowLeft className="h-4 w-4" /> Back</button>
          )}

          {step === 'services' && (
            <section>
              <h1 className="bs-h text-xl">Choose your services</h1>
              {business.note && <p className="mt-2 rounded-[var(--bs-radius-sm)] bg-[var(--bs-surface)] p-3 text-sm text-[var(--bs-muted)] ring-1 ring-[var(--bs-border)]">{business.note}</p>}
              {branches.length > 1 && (
                <div className="mt-4">
                  <p className="mb-2 text-sm font-medium text-[var(--bs-text)]">Location</p>
                  <div className="grid gap-2 sm:grid-cols-2">
                    {branches.map((b) => (
                      <button key={b.id} onClick={() => { setBranchId(b.id); setDate(null) }} aria-pressed={branchId === b.id}
                        className="flex items-start gap-2 rounded-[var(--bs-radius)] border bg-[var(--bs-surface)] p-3 text-left text-sm"
                        style={{ borderColor: branchId === b.id ? brand : 'var(--bs-border)', boxShadow: branchId === b.id ? `0 0 0 1px ${brand}` : undefined }}>
                        <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-[var(--bs-muted)]" />
                        <span><span className="block font-semibold text-[var(--bs-text)]">{b.name}</span>{b.address && <span className="text-[var(--bs-muted)]">{b.address}</span>}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {serviceGroups.map(({ id: gid, name: gname, list }) => (
              <div key={gid || 'all'} className="mt-4">
                {gname && <h2 className="mb-2 text-xs font-semibold uppercase tracking-[0.06em] text-[var(--bs-muted)]">{gname}</h2>}
              <ul className="divide-y divide-[var(--bs-border)] overflow-hidden bs-card">
                {list.map((s) => {
                  const on = serviceIds.includes(s.id)
                  return (
                    <li key={s.id}>
                      <button onClick={() => toggleService(s.id)} aria-pressed={on} className="flex w-full items-center gap-3 px-4 py-3.5 text-left hover:bg-[var(--bs-subtle)]">
                        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md border" style={{ background: on ? brand : 'var(--bs-surface)', borderColor: on ? brand : 'var(--bs-border-strong)' }}>
                          {on && <Check className="h-3.5 w-3.5" style={{ color: 'var(--bs-on-primary)' }} />}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block font-medium text-[var(--bs-text)]">{s.name}</span>
                          {showDurations && <span className="text-sm text-[var(--bs-muted)]">{formatDuration(s.duration)}</span>}
                          {s.description && <span className="mt-0.5 block text-[13px] leading-snug text-[var(--bs-muted)] line-clamp-2">{s.description}</span>}
                        </span>
                        {showPrices && <span className="text-sm font-semibold text-[var(--bs-text)]">{(() => {
                          const r = priceRange(setup, s, ableFor(s.id).map((p) => p.id))
                          if (r.max <= 0) return 'Free'
                          return r.max > r.min ? `from ${money(r.min)}` : money(r.min)
                        })()}</span>}
                      </button>
                      {on && questionsFor(setup, s.id).length > 0 && (
                        <div className="space-y-3 border-t border-[var(--bs-border)] bg-[var(--bs-subtle)] px-4 py-3">
                          {questionsFor(setup, s.id).map((q) => {
                            const picked = answers[s.id]?.[q.id] ?? []
                            return (
                              <fieldset key={q.id}>
                                <legend className="mb-1.5 text-sm font-medium text-[var(--bs-text)]">{q.label}{q.required ? '' : <span className="font-normal text-[var(--bs-muted)]"> (optional)</span>}{q.kind === 'multi' && <span className="font-normal text-[var(--bs-muted)]"> · pick any</span>}</legend>
                                <div className="flex flex-wrap gap-2">
                                  {q.choices.map((c) => {
                                    const sel = picked.includes(c.id)
                                    const extra = showPrices ? choiceExtra(c, money) : (c.duration_delta && showDurations ? `${c.duration_delta > 0 ? '+' : '−'}${Math.abs(c.duration_delta)} min` : null)
                                    return (
                                      <button key={c.id} type="button" onClick={() => answer(s.id, q, c.id)} aria-pressed={sel}
                                        className="rounded-[var(--bs-radius-sm)] border bg-[var(--bs-surface)] px-3 py-1.5 text-left text-sm"
                                        style={{ borderColor: sel ? brand : 'var(--bs-border)', boxShadow: sel ? `0 0 0 1px ${brand}` : undefined }}>
                                        <span className="font-medium text-[var(--bs-text)]">{c.label}</span>{extra && <span className="ml-1.5 text-xs text-[var(--bs-muted)]">{extra}</span>}
                                      </button>
                                    )
                                  })}
                                </div>
                                {q.required && picked.length === 0 && <p className="mt-1 text-xs text-amber-700">Please choose one to continue</p>}
                              </fieldset>
                            )
                          })}
                        </div>
                      )}
                    </li>
                  )
                })}
              </ul>
              </div>
              ))}
            </section>
          )}

          {step === 'staff' && (
            <section>
              <h1 className="bs-h text-xl">Who would you like?</h1>
              {eachMode ? (
                <>
                  <p className="mt-1 text-sm text-[var(--bs-muted)]">{needEach ? 'These services are done by different team members — choose for each, or leave it to us.' : 'Choose a team member for each service.'}</p>
                  <div className="mt-4 space-y-4">
                    {chosen.map((s) => {
                      const able = ableFor(s.id)
                      const pick = staffBySvc[s.id] ?? null
                      return (
                        <div key={s.id} className="bs-card p-4">
                          <p className="font-semibold text-[var(--bs-text)]">{s.name}{showDurations && <span className="ml-2 text-sm font-normal text-[var(--bs-muted)]">{formatDuration(s.duration)}</span>}</p>
                          <div className="mt-2.5 flex flex-wrap gap-2">
                            {!mustPick && (
                              <button type="button" onClick={() => setStaffBySvc((m) => ({ ...m, [s.id]: null }))} aria-pressed={pick === null}
                                className="rounded-full border bg-[var(--bs-surface)] px-3.5 py-1.5 text-sm font-medium"
                                style={{ borderColor: pick === null ? brand : 'var(--bs-border)', boxShadow: pick === null ? `0 0 0 1px ${brand}` : undefined }}>Anyone available</button>
                            )}
                            {able.map((p) => (
                              <button key={p.id} type="button" onClick={() => setStaffBySvc((m) => ({ ...m, [s.id]: p.id }))} aria-pressed={pick === p.id}
                                className="inline-flex items-center gap-2 rounded-full border bg-[var(--bs-surface)] py-1 pr-3.5 pl-1 text-sm font-medium"
                                style={{ borderColor: pick === p.id ? brand : 'var(--bs-border)', boxShadow: pick === p.id ? `0 0 0 1px ${brand}` : undefined }}>
                                <StaffAvatar name={p.name} photo={p.photo} size={28} />
                                {p.name}{showPrices && setup.levelPricing && <span className="text-xs text-[var(--bs-muted)]">{money(unitPrice(setup, s, p.id))}</span>}
                              </button>
                            ))}
                            {able.length === 0 && <p className="text-sm text-amber-700">Nobody is available for this service online. Please call {business.name}.</p>}
                          </div>
                        </div>
                      )
                    })}
                  </div>
                  {!needEach && <button type="button" onClick={() => { setPerService(false); setStaffBySvc({}) }} className="mt-3 text-sm font-medium" style={{ color: brand }}>Use one person for everything</button>}
                </>
              ) : (
                <>
                  <div className="mt-4 grid gap-2 sm:grid-cols-2">
                    {!mustPick && (
                      <button onClick={() => { setStaffId(null); setStep('time') }} className="flex items-center gap-3 rounded-[var(--bs-radius)] border bg-[var(--bs-surface)] p-4 text-left"
                        style={{ borderColor: staffId === null ? brand : 'var(--bs-border)' }}>
                        <span className="flex h-10 w-10 items-center justify-center rounded-full bg-[var(--bs-subtle)]"><Users className="h-5 w-5 text-[var(--bs-muted)]" /></span>
                        <span className="min-w-0 flex-1"><span className="block font-semibold text-[var(--bs-text)]">Anyone available</span><span className="text-sm text-[var(--bs-muted)]">Most availability</span></span>
                        {showPrices && setup.levelPricing && chosen.length > 0 && (() => {
                          const lo = chosen.reduce((a, s) => a + priceRange(setup, s, allRounders.map((p) => p.id)).min, 0) + optionsPrice
                          const hi = chosen.reduce((a, s) => a + priceRange(setup, s, allRounders.map((p) => p.id)).max, 0) + optionsPrice
                          return <span className="text-sm font-semibold text-[var(--bs-text)]">{hi > lo ? `${money(lo)} – ${money(hi)}` : money(lo)}</span>
                        })()}
                      </button>
                    )}
                    {allRounders.map((p: BookingStaff) => (
                      <button key={p.id} onClick={() => { setStaffId(p.id); setStep('time') }} className="flex items-center gap-3 rounded-[var(--bs-radius)] border bg-[var(--bs-surface)] p-4 text-left"
                        style={{ borderColor: staffId === p.id ? brand : 'var(--bs-border)' }}>
                        <StaffAvatar name={p.name} photo={p.photo} size={40} />
                        <span className="min-w-0 flex-1"><span className="block font-semibold text-[var(--bs-text)]">{p.name}</span>{(p.level || p.title) && <span className="text-sm text-[var(--bs-muted)]">{[p.level, p.title].filter(Boolean).join(' · ')}</span>}</span>
                        {showPrices && setup.levelPricing && chosen.length > 0 && <span className="text-sm font-semibold text-[var(--bs-text)]">{money(staffTotal(p.id))}</span>}
                      </button>
                    ))}
                  </div>
                  {serviceIds.length > 1 && (
                    <button type="button" onClick={() => { setPerService(true); setStaffId(null) }} className="mt-3 text-sm font-medium" style={{ color: brand }}>Choose a different person for each service</button>
                  )}
                </>
              )}
            </section>
          )}

          {step === 'time' && (
            <section>
              <h1 className="bs-h text-xl">Pick a date and time</h1>
              {error && <p role="alert" className="mt-3 rounded-[var(--bs-radius-sm)] bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p>}
              {openDays.length === 0 ? (
                <p className="mt-4 text-sm text-[var(--bs-muted)]">No opening hours are set for this location yet. Please contact the business.</p>
              ) : (
                <div className="-mx-4 mt-4 overflow-x-auto px-4 pb-1">
                  <div className="flex gap-2">
                    {openDays.map((d) => {
                      const [y, m, dd] = d.split('-').map(Number)
                      const dt = new Date(Date.UTC(y, m - 1, dd))
                      const on = d === date
                      return (
                        <button key={d} onClick={() => { autoAdvanced.current = true; setDate(d) }} aria-pressed={on}
                          className="flex w-16 shrink-0 flex-col items-center rounded-[var(--bs-radius)] border bg-[var(--bs-surface)] py-2.5"
                          style={{ borderColor: on ? brand : 'var(--bs-border)', background: on ? brand : 'var(--bs-surface)', color: on ? 'var(--bs-on-primary)' : undefined }}>
                          <span className={`text-xs ${on ? 'opacity-80' : 'text-[var(--bs-muted)]'}`}>{new Intl.DateTimeFormat(business.locale, { weekday: 'short', timeZone: 'UTC' }).format(dt)}</span>
                          <span className="text-lg font-bold">{dd}</span>
                          <span className={`text-xs ${on ? 'opacity-80' : 'text-[var(--bs-muted)]'}`}>{new Intl.DateTimeFormat(business.locale, { month: 'short', timeZone: 'UTC' }).format(dt)}</span>
                        </button>
                      )
                    })}
                  </div>
                </div>
              )}

              {date && (
                <div className="mt-5">
                  <p className="text-sm font-medium text-[var(--bs-text)]">{formatDateLong(date, business.locale)}</p>
                  {slots === null ? (
                    <div className="mt-6 flex justify-center"><Loader2 className="h-5 w-5 animate-spin text-[var(--bs-muted)]" /></div>
                  ) : slots.length === 0 ? (
                    <>
                    <p className="mt-3 rounded-[var(--bs-radius)] border border-dashed border-[var(--bs-border)] bg-[var(--bs-surface)] p-5 text-center text-sm text-[var(--bs-muted)]">
                      {slotsError ? 'Couldn’t load times. Please try again.' : `No times left on this day${staffName ? ` with ${staffName}` : eachMode && Object.values(staffBySvc).some(Boolean) ? ' with the people you chose' : ''}. Try another day${staffName || (eachMode && Object.values(staffBySvc).some(Boolean)) ? ' or “Anyone available”' : ''}.`}
                    </p>
                    {!slotsError && business.waitlist && (
                      <WaitlistJoin slug={slug} branchId={branchId} serviceIds={serviceIds} staffId={eachMode ? null : staffId} date={date}
                        maxDate={isoAddDaysLocal(business.today, business.max_days)} brand={brand} requireEmail={business.require_email} />
                    )}
                    </>
                  ) : (
                    [['Morning', morning], ['Afternoon', afternoon], ['Evening', evening], ['After midnight', afterMidnight]].map(([label, list]) => (list as Slot[]).length > 0 && (
                      <div key={label as string} className="mt-4">
                        <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-[var(--bs-muted)]">{label as string}</p>
                        <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-5">
                          {(list as Slot[]).map((s) => {
                            const on = time?.slot === s.slot
                            return (
                              <button key={s.slot} onClick={() => setTime(s)} aria-pressed={on}
                                className="rounded-[var(--bs-radius-sm)] border bg-[var(--bs-surface)] py-2.5 text-sm font-medium"
                                style={{ borderColor: on ? brand : 'var(--bs-border)', background: on ? brand : 'var(--bs-surface)', color: on ? 'var(--bs-on-primary)' : 'var(--bs-text)' }}>
                                {formatTime(s.slot, business.time_format)}
                              </button>
                            )
                          })}
                        </div>
                      </div>
                    ))
                  )}
                  {time?.plan && time.plan.length > 1 && (
                    <div className="mt-4 bs-card p-4 text-sm">
                      <p className="font-medium text-[var(--bs-text)]">Your visit</p>
                      <ol className="mt-2 space-y-1.5">
                        {time.plan.map((part) => (
                          <li key={part.offset} className="flex flex-wrap gap-x-2 text-[var(--bs-text)]">
                            <span className="font-semibold tabular-nums text-[var(--bs-text)]">{formatTime(addTime(time.slot, part.offset), business.time_format)}</span>
                            <span>{part.service_ids.map((sid) => services.find((x) => x.id === sid)?.name).filter(Boolean).join(' + ')}</span>
                            <span className="text-[var(--bs-muted)]">with {nameOf(part.staff_id) ?? 'our team'}</span>
                          </li>
                        ))}
                      </ol>
                    </div>
                  )}
                </div>
              )}
            </section>
          )}

          {step === 'details' && time && date && (
            <section>
              <h1 className="bs-h text-xl">Your details</h1>
              {/* phones don't show the summary panel: say when, especially for after-midnight times */}
              <p className="mt-1 text-sm text-[var(--bs-muted)] lg:hidden">{formatDateLong(date, business.locale)}, {formatTime(time.slot, business.time_format)}{isLate(time.slot) ? ' (after midnight)' : ''}</p>
              <form onSubmit={submit} className="mt-4 space-y-4 bs-card p-5" noValidate>
                {error && <p role="alert" className="rounded-[var(--bs-radius-sm)] bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p>}
                {[
                  { k: 'name', label: 'Full name', type: 'text', auto: 'name', req: true },
                  { k: 'phone', label: 'Mobile number', type: 'tel', auto: 'tel', req: true },
                  { k: 'email', label: business.require_email ? 'Email' : 'Email (for your confirmation)', type: 'email', auto: 'email', req: business.require_email },
                ].map((f) => (
                  <div key={f.k}>
                    <label htmlFor={f.k} className="mb-1.5 block text-sm font-medium text-[var(--bs-text)]">{f.label}</label>
                    <input id={f.k} type={f.type} autoComplete={f.auto} required={f.req} value={form[f.k as 'name']}
                      onChange={(e) => setForm({ ...form, [f.k]: e.target.value })}
                      className="bs-input h-11 w-full px-3 text-[15px]"
                       />
                  </div>
                ))}
                {business.notes_enabled !== false && (
                  <div>
                    <label htmlFor="notes" className="mb-1.5 block text-sm font-medium text-[var(--bs-text)]">Notes <span className="text-[var(--bs-muted)]">(optional)</span></label>
                    <textarea id="notes" rows={3} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} placeholder="Anything we should know?"
                      className="bs-input w-full px-3 py-2.5 text-[15px]" />
                  </div>
                )}
                {business.policy && (
                  <div className="rounded-[var(--bs-radius-sm)] border border-[var(--bs-border)] bg-[var(--bs-subtle)] p-3">
                    <p className="text-sm font-medium text-[var(--bs-text)]">Booking policy</p>
                    <p className="mt-1 max-h-32 overflow-y-auto text-[13px] leading-snug whitespace-pre-line text-[var(--bs-muted)]">{business.policy}</p>
                    <label className="mt-2.5 flex items-start gap-2 text-sm text-[var(--bs-text)]">
                      <input type="checkbox" className="mt-0.5 h-4 w-4" checked={policyOk} onChange={(e) => setPolicyOk(e.target.checked)} style={{ accentColor: brand }} />
                      I’ve read and agree to the booking policy
                    </label>
                  </div>
                )}
                <div className="flex justify-between rounded-[var(--bs-radius-sm)] bg-[var(--bs-subtle)] px-3 py-2.5 text-sm lg:hidden"><span className="text-[var(--bs-muted)]">{chosen.length} service{chosen.length > 1 ? 's' : ''}{showDurations ? ` · ${formatDuration(totalDuration)}` : ''}</span>{showPrices && <span className="font-semibold text-[var(--bs-text)]">{totalLabel}</span>}</div>
                <input tabIndex={-1} aria-hidden="true" autoComplete="off" className="hidden" value={form.website} onChange={(e) => setForm({ ...form, website: e.target.value })} />
                <button disabled={submitting || (!!business.policy && !policyOk)} className="bs-btn inline-flex h-12 w-full items-center justify-center gap-2 text-base font-semibold disabled:opacity-60">
                  {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
                  {business.auto_confirm ? 'Confirm booking' : 'Request booking'}
                </button>
                <p className="text-xs text-[var(--bs-muted)]">{business.auto_confirm ? 'Your appointment is confirmed straight away.' : `${business.name} will confirm your request.`} Your details are only shared with {business.name}.</p>
              </form>
            </section>
          )}

          {step === 'done' && result && (
            <section className="mx-auto max-w-lg text-center">
              <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full" style={{ background: 'var(--bs-primary-soft)' }}>
                <Check className="h-7 w-7" style={{ color: brand }} />
              </div>
              <h1 className="bs-h mt-4 text-2xl">{result.status === 'confirmed' ? 'You’re booked!' : 'Request sent'}</h1>
              <p className="mt-2 text-[var(--bs-muted)]">{result.status === 'confirmed' ? `See you soon at ${business.name}.` : `${business.name} will confirm your appointment shortly.`}{form.email ? ' We’ve emailed you the details.' : ''}</p>
              <dl className="mt-6 space-y-3 bs-card p-5 text-left text-sm">
                <div className="flex justify-between gap-4"><dt className="text-[var(--bs-muted)]">When</dt><dd className="text-right font-medium text-[var(--bs-text)]">{formatDateLong(result.date, business.locale)} · {formatTime(result.time, business.time_format)}</dd></div>
                <div className="flex justify-between gap-4"><dt className="text-[var(--bs-muted)]">Services</dt><dd className="text-right font-medium text-[var(--bs-text)]">{result.services}</dd></div>
                {result.staff_name && <div className="flex justify-between gap-4"><dt className="text-[var(--bs-muted)]">With</dt><dd className="font-medium text-[var(--bs-text)]">{result.staff_name}</dd></div>}
                {showPrices && result.total != null && Number(result.total) > 0 && <div className="flex justify-between gap-4"><dt className="text-[var(--bs-muted)]">Price</dt><dd className="font-medium text-[var(--bs-text)]">{money(Number(result.total))}</dd></div>}
                {(branch?.address || business.address) && <div className="flex justify-between gap-4"><dt className="text-[var(--bs-muted)]">Where</dt><dd className="text-right font-medium text-[var(--bs-text)]">{branch?.name ? `${branch.name} · ` : ''}{branch?.address ?? business.address}</dd></div>}
              </dl>
              <div className="mt-5 flex flex-col gap-2 sm:flex-row sm:justify-center">
                <button onClick={downloadIcs} className="inline-flex h-11 items-center justify-center gap-2 rounded-[var(--bs-radius-sm)] border border-[var(--bs-border)] bg-[var(--bs-surface)] px-4 text-sm font-semibold text-[var(--bs-text)]"><CalendarPlus className="h-4 w-4" /> Add to calendar</button>
                {result.manage_url && <a href={result.manage_url} className="inline-flex h-11 items-center justify-center rounded-[var(--bs-radius-sm)] border border-[var(--bs-border)] bg-[var(--bs-surface)] px-4 text-sm font-semibold text-[var(--bs-text)]">Change or cancel</a>}
                <button onClick={() => { setStep('services'); setServiceIds([]); setAnswers({}); setTime(null); setDate(null); setResult(null); setStaffBySvc({}); setPerService(false); setPolicyOk(false) }} className="h-11 rounded-[var(--bs-radius-sm)] px-4 text-sm font-semibold" style={{ color: brand }}>Book another appointment</button>
              </div>
              {business.phone && <p className="mt-6 text-sm text-[var(--bs-muted)]">Need to change something? Call <a href={`tel:${business.phone}`} className="font-medium text-[var(--bs-text)] underline">{business.phone}</a></p>}
            </section>
          )}
        </main>

        {/* Summary */}
        {step !== 'done' && (
          <aside className="hidden lg:block">
            <div className={`sticky ${embedded ? 'top-20' : 'top-6'} bs-card p-5`}>
              <p className="font-semibold text-[var(--bs-text)]">Your appointment</p>
              {chosen.length === 0 ? <p className="mt-2 text-sm text-[var(--bs-muted)]">No services selected yet.</p> : (
                <ul className="mt-3 space-y-2 text-sm">
                  {chosen.map((s) => (
                    <li key={s.id}>
                      <div className="flex justify-between gap-2"><span className="text-[var(--bs-text)]">{s.name}</span>{showPrices && <span className="text-[var(--bs-text)]">{serviceMax(s) === servicePrice(s) ? money(servicePrice(s)) : `from ${money(servicePrice(s))}`}</span>}</div>
                      {(eachMode || (time?.plan && time.plan.length > 1)) && doerOf(s.id) && <div className="pl-3 text-xs text-[var(--bs-muted)]">with {nameOf(doerOf(s.id))}</div>}
                      {quotes[s.id].summary.map((o) => (
                        <div key={o.question + o.answer} className="flex justify-between gap-2 pl-3 text-xs text-[var(--bs-muted)]"><span>{o.answer}</span>{showPrices && o.price_delta !== 0 && <span>{o.price_delta > 0 ? '+' : '−'}{money(Math.abs(o.price_delta))}</span>}</div>
                      ))}
                    </li>
                  ))}
                </ul>
              )}
              <dl className="mt-4 space-y-2 border-t border-[var(--bs-border)] pt-4 text-sm text-[var(--bs-muted)]">
                {chosen.length > 0 && showDurations && <div className="flex items-center gap-2"><Clock className="h-4 w-4 text-[var(--bs-muted)]" /> {formatDuration(totalDuration)}</div>}
                {step !== 'services' && askStaff && !eachMode && !(time?.plan && time.plan.length > 1) && <div className="flex items-center gap-2"><User className="h-4 w-4 text-[var(--bs-muted)]" /> {staffName ?? (assignedName ? `${assignedName} (anyone available)` : mustPick ? 'Choose a team member' : 'Anyone available')}</div>}
                {date && time && <div className="flex items-center gap-2"><CalendarPlus className="h-4 w-4 text-[var(--bs-muted)]" /> {formatDateLong(date, business.locale)}, {formatTime(time.slot, business.time_format)}{isLate(time.slot) ? ' (after midnight)' : ''}</div>}
                {branch && branches.length > 1 && <div className="flex items-center gap-2"><MapPin className="h-4 w-4 text-[var(--bs-muted)]" /> {branch.name}</div>}
              </dl>
              {chosen.length > 0 && showPrices && <div className="mt-4 flex justify-between border-t border-[var(--bs-border)] pt-4 font-semibold text-[var(--bs-text)]"><span>Total</span><span>{totalLabel}</span></div>}
              {step !== 'details' && (
                <button disabled={!canContinue} onClick={next} className="bs-btn mt-5 h-11 w-full text-sm font-semibold disabled:opacity-40">Continue</button>
              )}
              {business.phone && <p className="mt-4 flex items-center gap-1.5 text-xs text-[var(--bs-muted)]"><Phone className="h-3.5 w-3.5" /> {business.phone}</p>}
            </div>
          </aside>
        )}
      </div>

      {/* Mobile bottom bar */}
      {step !== 'done' && step !== 'details' && inView && (
        <div className="fixed inset-x-0 bottom-0 z-30 border-t border-[var(--bs-border)] bg-[var(--bs-surface)] px-4 py-3 lg:hidden">
          <div className="mx-auto flex max-w-5xl items-center justify-between gap-3">
            <div className="min-w-0 text-sm">
              {chosen.length ? <>{showPrices && <p className="font-semibold text-[var(--bs-text)]">{totalLabel}</p>}<p className="truncate text-[var(--bs-muted)]">{chosen.length} service{chosen.length > 1 ? 's' : ''}{showDurations ? ` · ${formatDuration(totalDuration)}` : ''}</p></> : <p className="text-[var(--bs-muted)]">Select a service</p>}
            </div>
            {(step !== 'staff' || eachMode || mustPick) && <button disabled={!canContinue} onClick={next} className="bs-btn h-11 shrink-0 px-6 text-sm font-semibold disabled:opacity-40">Continue</button>}
          </div>
        </div>
      )}

      {!embedded && (
        <footer className="pb-24 pt-4 text-center lg:pb-8">
          <a href="https://snip-force.com" target="_blank" rel="noreferrer" className="text-xs text-[var(--bs-muted)] hover:text-[var(--bs-text)]">Online booking by SnipForce</a>
        </footer>
      )}
    </div>
  )
}
