'use client'

import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { ArrowLeft, Copy, ExternalLink, Globe, Loader2, Check } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { useUserContext } from '@/components/RoleContext'
import { isValidSlug, slugify, RESERVED_SLUGS } from '@/lib/booking'
import { cn } from '@/lib/utils'
import { GoogleBooking } from '@/components/settings/GoogleBooking'
import { ClientLanguage } from '@/components/settings/ClientLanguage'
import { ClientAppSettings } from '@/components/settings/ClientAppSettings'
import { TextReminders } from '@/components/settings/TextReminders'
import { Switch } from '@/components/ui/switch'
import { OperatingHoursEditor } from '@/components/settings/OperatingHoursEditor'
import { dayProblem, fromRow, toRow, type DayHours } from '@/lib/hours'

type Row = { id: string; name: string; online_bookable: boolean; category_id?: string | null }
type PageOpts = { booking_show_prices: boolean; booking_show_durations: boolean; booking_staff_choice: 'optional' | 'required' | 'hidden'; booking_policy: string; booking_notes_enabled: boolean }

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const emptyWeek = (): DayHours[] => DAYS.map((_, i) => ({ weekday: i, open: i >= 1 && i <= 6, opens: '10:00', closes: '19:00', split: false, opens2: '15:00', closes2: '19:00' }))

const inp = 'h-10 rounded-lg border border-gray-200 bg-white px-3 text-sm outline-none focus:border-primary focus:ring-3 focus:ring-primary/15'

export default function BookingSettingsPage() {
  const { role, ownerId } = useUserContext()
  const router = useRouter()
  const supabase = useMemo(() => createClient(), [])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [origin, setOrigin] = useState('')

  const [s, setS] = useState({
    booking_enabled: false, booking_slug: '', booking_auto_confirm: true, booking_lead_minutes: 120,
    booking_max_days: 60, booking_slot_minutes: 15, booking_require_email: false, booking_note: '',
    reminders_enabled: true, reminder_hours_before: 24,
  })
  const [salonName, setSalonName] = useState('')
  // 4 Dec update: online changes window + waitlist (null when the database doesn't have them yet)
  const [extra, setExtra] = useState<{ booking_change_hours: number | null; booking_waitlist_enabled: boolean } | null>(null)
  const [branches, setBranches] = useState<{ id: string; name: string }[]>([])
  const [scope, setScope] = useState<string>('default') // 'default' or branch id
  const [weeks, setWeeks] = useState<Record<string, DayHours[]>>({ default: emptyWeek() })
  // 27 Dec update: second session, overnight, closed days kept (false = older database)
  const [hoursV2, setHoursV2] = useState(true)
  const [showPhotos, setShowPhotos] = useState<boolean | null>(null)
  const [ownHours, setOwnHours] = useState<Record<string, boolean>>({})
  const [services, setServices] = useState<Row[]>([])
  const [categories, setCategories] = useState<{ id: string; name: string }[]>([])
  // 23 Dec update: what the booking page shows (null when the database doesn't have it yet)
  const [page, setPage] = useState<PageOpts | null>(null)
  const [staff, setStaff] = useState<Row[]>([])

  useEffect(() => {
    setOrigin(window.location.origin)
    if (role !== 'owner') { router.replace('/dashboard'); return }
    ;(async () => {
      const [p, b, h, sv, st] = await Promise.all([
        supabase.from('profiles').select('salon_name, booking_enabled, booking_slug, booking_auto_confirm, booking_lead_minutes, booking_max_days, booking_slot_minutes, booking_require_email, booking_note, reminders_enabled, reminder_hours_before').eq('id', ownerId).single(),
        supabase.from('branches').select('id, name').eq('user_id', ownerId).order('created_at'),
        supabase.from('business_hours').select('branch_id, weekday, opens, closes, opens2, closes2, is_open').eq('owner_id', ownerId),
        supabase.from('services').select('*').eq('user_id', ownerId).order('name'),
        supabase.from('staff').select('*').eq('user_id', ownerId).eq('is_active', true).order('name'),
      ])
      if (p.data) {
        setSalonName(p.data.salon_name ?? '')
        setS({
          booking_enabled: !!p.data.booking_enabled,
          booking_slug: p.data.booking_slug ?? slugify(p.data.salon_name ?? ''),
          booking_auto_confirm: p.data.booking_auto_confirm ?? true,
          booking_lead_minutes: p.data.booking_lead_minutes ?? 120,
          booking_max_days: p.data.booking_max_days ?? 60,
          booking_slot_minutes: p.data.booking_slot_minutes ?? 15,
          booking_require_email: !!p.data.booking_require_email,
          booking_note: p.data.booking_note ?? '',
          reminders_enabled: p.data.reminders_enabled ?? true,
          reminder_hours_before: p.data.reminder_hours_before ?? 24,
        })
      }
      const ex = await supabase.from('profiles').select('booking_change_hours, booking_waitlist_enabled').eq('id', ownerId).single()
      if (!ex.error && ex.data) setExtra({ booking_change_hours: ex.data.booking_change_hours ?? null, booking_waitlist_enabled: ex.data.booking_waitlist_enabled ?? true })
      const po = await supabase.from('profiles').select('booking_show_prices, booking_show_durations, booking_staff_choice, booking_policy, booking_notes_enabled').eq('id', ownerId).single()
      if (!po.error && po.data) setPage({
        booking_show_prices: po.data.booking_show_prices !== false, booking_show_durations: po.data.booking_show_durations !== false,
        booking_staff_choice: (po.data.booking_staff_choice ?? 'optional') as PageOpts['booking_staff_choice'],
        booking_policy: po.data.booking_policy ?? '', booking_notes_enabled: po.data.booking_notes_enabled !== false,
      })
      const cats = await supabase.from('service_categories').select('id, name').eq('owner_id', ownerId).order('sort').order('name')
      setCategories(cats.error ? [] : (cats.data ?? []) as { id: string; name: string }[])
      setBranches(b.data ?? [])
      // older database (no second session yet): read the basic columns
      let hours = (h.data ?? []) as { branch_id: string | null; weekday: number; opens: string; closes: string; opens2?: string | null; closes2?: string | null; is_open?: boolean | null }[]
      if (h.error) {
        setHoursV2(false)
        const old = await supabase.from('business_hours').select('branch_id, weekday, opens, closes').eq('owner_id', ownerId)
        hours = (old.data ?? []) as typeof hours
      }
      const w: Record<string, DayHours[]> = { default: emptyWeek().map((d) => ({ ...d, open: false })) }
      const own: Record<string, boolean> = {}
      for (const row of hours) {
        const key = row.branch_id ?? 'default'
        if (!w[key]) w[key] = emptyWeek().map((d) => ({ ...d, open: false }))
        if (row.branch_id) own[row.branch_id] = true
        w[key][row.weekday] = fromRow(row.weekday, row)
      }
      if (!hours.some((r) => r.branch_id === null)) w.default = emptyWeek()
      const ph = await supabase.from('profiles').select('show_staff_photos').eq('id', ownerId).single()
      setShowPhotos(ph.error ? null : ph.data?.show_staff_photos !== false)
      setWeeks(w); setOwnHours(own)
      setServices(((sv.data ?? []) as Row[]).map((x) => ({ id: x.id, name: x.name, online_bookable: !!x.online_bookable, category_id: x.category_id ?? null }))); setStaff(((st.data ?? []).filter((x: { provides_services?: boolean | null }) => x.provides_services !== false)) as Row[])
      setLoading(false)
    })()
  }, [role, ownerId, router, supabase])

  const link = `${origin || 'https://snip-force.com'}/book/${s.booking_slug}`
  const slugOk = isValidSlug(s.booking_slug)
  const week = weeks[scope] ?? weeks.default
  const usingDefault = scope !== 'default' && !ownHours[scope]


  async function save() {
    if (!slugOk) { toast.error(RESERVED_SLUGS.has(s.booking_slug) ? 'That link name is reserved — please choose another.' : 'Link must be 3–40 lowercase letters, numbers or dashes.'); return }
    for (const [key, days] of Object.entries(weeks)) {
      if (key !== 'default' && !ownHours[key]) continue
      const bad = days.find((d) => dayProblem(d))
      if (bad) { toast.error(`${DAYS[bad.weekday]}: ${dayProblem(bad)}`); return }
      if (!hoursV2 && days.some((d) => d.open && (d.split || d.closes <= d.opens))) {
        toast.error('Breaks and closing after midnight need the 27 Dec database update (20261227_access_photos_hours.sql).'); return
      }
    }
    if (s.booking_enabled && !services.some((x) => x.online_bookable)) { toast.error('Turn on at least one service for online booking'); return }
    if (s.booking_enabled && !staff.some((x) => x.online_bookable)) { toast.error('Turn on at least one team member for online booking'); return }

    setSaving(true)
    const { error } = await supabase.from('profiles').update({
      ...s, ...(extra ?? {}), booking_note: s.booking_note.trim() || null,
      ...(page ? { ...page, booking_policy: page.booking_policy.trim() || null } : {}),
      ...(showPhotos !== null ? { show_staff_photos: showPhotos } : {}),
    }).eq('id', ownerId)
    if (error) {
      setSaving(false)
      toast.error(error.message.includes('booking_slug_key') || error.message.includes('SLUG_TAKEN') ? 'That link is already taken — try another.' : error.message)
      return
    }

    // Replace hours: default + any location that has its own hours
    const rows: Record<string, unknown>[] = []
    for (const [key, days] of Object.entries(weeks)) {
      if (key !== 'default' && !ownHours[key]) continue
      for (const d of days) {
        const branch_id = key === 'default' ? null : key
        // closed days are kept switched off (their times are remembered); older databases only store open days
        if (hoursV2) rows.push({ owner_id: ownerId, branch_id, ...toRow(d) })
        else if (d.open) rows.push({ owner_id: ownerId, branch_id, weekday: d.weekday, opens: d.opens, closes: d.closes })
      }
    }
    const del = await supabase.from('business_hours').delete().eq('owner_id', ownerId)
    const ins = rows.length ? await supabase.from('business_hours').insert(rows) : { error: null }

    // Bookable flags
    const flagJobs = [
      ...services.map((x) => supabase.from('services').update({ online_bookable: x.online_bookable }).eq('id', x.id)),
      ...staff.map((x) => supabase.from('staff').update({ online_bookable: x.online_bookable }).eq('id', x.id)),
    ]
    const flagResults = await Promise.all(flagJobs)
    setSaving(false)
    const err = del.error ?? ins.error ?? flagResults.find((r) => r.error)?.error
    if (err) { toast.error(err.message); return }
    toast.success(s.booking_enabled ? 'Saved — your booking page is live' : 'Saved')
  }

  if (loading) return <div className="flex h-[60vh] items-center justify-center"><Loader2 className="h-6 w-6 animate-spin text-gray-400" /></div>

  return (
    <div className="mx-auto max-w-4xl px-4 py-8 lg:px-8">
      <Link href="/settings" className="inline-flex items-center gap-1 text-sm text-gray-500 hover:text-gray-900"><ArrowLeft className="h-4 w-4" /> Settings</Link>
      <div className="mt-3 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold text-gray-900"><Globe className="h-6 w-6 text-primary" /> Online booking</h1>
          <p className="mt-1 text-sm text-gray-500">Let clients book themselves from your website, Instagram or Google profile — 24/7.</p>
        </div>
        <button onClick={save} disabled={saving} className="inline-flex h-10 items-center gap-2 rounded-lg bg-primary px-5 text-sm font-semibold text-white hover:bg-primary/90 disabled:opacity-60">
          {saving && <Loader2 className="h-4 w-4 animate-spin" />} Save changes
        </button>
      </div>

      {/* Enable + link */}
      <section className="mt-6 rounded-xl border border-gray-200 bg-white p-5">
        <label className="flex items-center justify-between gap-4">
          <span>
            <span className="block font-semibold text-gray-900">Accept online bookings</span>
            <span className="text-sm text-gray-500">{s.booking_enabled ? 'Your booking page is visible to clients.' : 'Your booking page is switched off.'}</span>
          </span>
          <Switch checked={s.booking_enabled} onCheckedChange={(v) => setS({ ...s, booking_enabled: v })} />
        </label>
        <div className="mt-5">
          <label htmlFor="slug" className="mb-1.5 block text-sm font-medium text-gray-700">Your booking link</label>
          <div className="flex flex-wrap items-center gap-2">
            <div className={cn('flex flex-1 items-center overflow-hidden rounded-lg border bg-gray-50', slugOk ? 'border-gray-200' : 'border-red-300')}>
              <span className="pl-3 text-sm text-gray-400">{(origin || 'https://snip-force.com').replace(/^https?:\/\//, '')}/book/</span>
              <input id="slug" value={s.booking_slug} onChange={(e) => setS({ ...s, booking_slug: slugify(e.target.value) })} className="h-10 min-w-0 flex-1 bg-white px-2 text-sm outline-none" placeholder={slugify(salonName) || 'your-salon'} />
            </div>
            <button type="button" onClick={() => { navigator.clipboard.writeText(link); toast.success('Link copied') }} className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-gray-200 px-3 text-sm font-medium hover:bg-gray-50"><Copy className="h-4 w-4" /> Copy</button>
            {s.booking_enabled && <a href={link} target="_blank" rel="noreferrer" className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-gray-200 px-3 text-sm font-medium hover:bg-gray-50"><ExternalLink className="h-4 w-4" /> Open</a>}
          </div>
          {!slugOk && <p className="mt-1 text-xs text-red-600">Use 3–40 lowercase letters, numbers or dashes{RESERVED_SLUGS.has(s.booking_slug) ? ' (this name is reserved)' : ''}.</p>}
          <p className="mt-2 text-xs text-gray-500">Add it to your Instagram bio, Google Business profile, WhatsApp status and website. Save first if you changed it. Old links keep working after a change.</p>
        </div>
        <Link href="/settings/booking-site" className="mt-4 flex items-center justify-between gap-3 rounded-lg bg-primary/5 px-4 py-3 text-sm hover:bg-primary/10">
          <span><span className="font-semibold text-gray-900">Design your booking website</span><span className="block text-gray-500">Logo, photos, colours, fonts, QR code and sharing</span></span>
          <span className="font-semibold text-primary">Customise →</span>
        </Link>
      </section>

      {s.booking_enabled && slugOk && <GoogleBooking link={link} branches={branches} />}
      <ClientLanguage />
      {slugOk && <ClientAppSettings slug={s.booking_slug ?? ''} />}

      {/* Rules */}
      <section className="mt-6 rounded-xl border border-gray-200 bg-white p-5">
        <h2 className="font-semibold text-gray-900">Booking rules</h2>
        <div className="mt-4 grid gap-4 sm:grid-cols-3">
          <label className="text-sm"><span className="mb-1.5 block font-medium text-gray-700">Minimum notice</span>
            <select className={cn(inp, 'w-full')} value={s.booking_lead_minutes} onChange={(e) => setS({ ...s, booking_lead_minutes: Number(e.target.value) })}>
              {[[0, 'None'], [30, '30 minutes'], [60, '1 hour'], [120, '2 hours'], [240, '4 hours'], [720, '12 hours'], [1440, '1 day'], [2880, '2 days']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select></label>
          <label className="text-sm"><span className="mb-1.5 block font-medium text-gray-700">Book up to</span>
            <select className={cn(inp, 'w-full')} value={s.booking_max_days} onChange={(e) => setS({ ...s, booking_max_days: Number(e.target.value) })}>
              {[7, 14, 30, 60, 90, 180].map((v) => <option key={v} value={v}>{v} days ahead</option>)}
            </select></label>
          <label className="text-sm"><span className="mb-1.5 block font-medium text-gray-700">Time slots every</span>
            <select className={cn(inp, 'w-full')} value={s.booking_slot_minutes} onChange={(e) => setS({ ...s, booking_slot_minutes: Number(e.target.value) })}>
              {[10, 15, 20, 30, 60].map((v) => <option key={v} value={v}>{v} minutes</option>)}
            </select></label>
        </div>
        <div className="mt-4 space-y-3 text-sm">
          <label className="flex items-start gap-2.5"><input type="checkbox" className="mt-0.5 h-4 w-4 accent-[var(--primary)]" checked={s.booking_auto_confirm} onChange={(e) => setS({ ...s, booking_auto_confirm: e.target.checked })} />
            <span><span className="font-medium text-gray-800">Confirm bookings automatically</span><span className="block text-gray-500">Off: bookings arrive as “pending” and you confirm them in Appointments.</span></span></label>
          <label className="flex items-start gap-2.5"><input type="checkbox" className="mt-0.5 h-4 w-4 accent-[var(--primary)]" checked={s.booking_require_email} onChange={(e) => setS({ ...s, booking_require_email: e.target.checked })} />
            <span><span className="font-medium text-gray-800">Require an email address</span><span className="block text-gray-500">Clients always get an email confirmation when they give one.</span></span></label>
          {extra && (
            <label className="flex items-start gap-2.5"><input type="checkbox" className="mt-0.5 h-4 w-4 accent-[var(--primary)]" checked={extra.booking_waitlist_enabled} onChange={(e) => setExtra({ ...extra, booking_waitlist_enabled: e.target.checked })} />
              <span><span className="font-medium text-gray-800">Let clients join a waitlist</span><span className="block text-gray-500">When no time suits them, clients can leave their details. You’ll see them on the calendar’s waitlist.</span></span></label>
          )}
        </div>
        {extra && (
          <label className="mt-4 flex flex-wrap items-center gap-2 text-sm text-gray-700">Clients can cancel or move their booking online
            <select aria-label="Online changes" className={inp} value={extra.booking_change_hours ?? -1}
              onChange={(e) => setExtra({ ...extra, booking_change_hours: Number(e.target.value) < 0 ? null : Number(e.target.value) })}>
              {[[2, 'up to 2 hours before'], [12, 'up to 12 hours before'], [24, 'up to 24 hours before'], [48, 'up to 48 hours before'], [72, 'up to 3 days before'], [-1, 'never — they must call']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
            <span className="basis-full text-xs text-gray-500">Every confirmation and reminder email has a “Confirm, change or cancel” button. You’re notified of any change.</span>
          </label>
        )}
        <label className="mt-4 block text-sm"><span className="mb-1.5 block font-medium text-gray-700">Message on your booking page <span className="font-normal text-gray-400">(optional)</span></span>
          <textarea rows={2} maxLength={500} value={s.booking_note} onChange={(e) => setS({ ...s, booking_note: e.target.value })} placeholder="e.g. Please arrive 5 minutes early. Cancellations need 24 hours’ notice."
            className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm outline-none focus:border-primary focus:ring-3 focus:ring-primary/15" /></label>
      </section>

      {/* What the booking page shows */}
      {page && (
        <section className="mt-6 rounded-xl border border-gray-200 bg-white p-5">
          <h2 className="font-semibold text-gray-900">Booking page</h2>
          <p className="text-sm text-gray-500">What clients see and choose when they book.</p>
          <div className="mt-4 space-y-3 text-sm">
            <label className="flex items-start gap-2.5"><input type="checkbox" className="mt-0.5 h-4 w-4 accent-[var(--primary)]" checked={page.booking_show_prices} onChange={(e) => setPage({ ...page, booking_show_prices: e.target.checked })} />
              <span><span className="font-medium text-gray-800">Show prices</span><span className="block text-gray-500">Off: clients see services without prices (handy for consultation-based or variable pricing).</span></span></label>
            <label className="flex items-start gap-2.5"><input type="checkbox" className="mt-0.5 h-4 w-4 accent-[var(--primary)]" checked={page.booking_show_durations} onChange={(e) => setPage({ ...page, booking_show_durations: e.target.checked })} />
              <span><span className="font-medium text-gray-800">Show how long services take</span><span className="block text-gray-500">Times offered always allow for the full length, whether it’s shown or not.</span></span></label>
            <label className="flex items-start gap-2.5"><input type="checkbox" className="mt-0.5 h-4 w-4 accent-[var(--primary)]" checked={page.booking_notes_enabled} onChange={(e) => setPage({ ...page, booking_notes_enabled: e.target.checked })} />
              <span><span className="font-medium text-gray-800">Let clients add a note</span><span className="block text-gray-500">e.g. allergies, references or parking questions.</span></span></label>
            {showPhotos !== null && (
              <label className="flex items-start gap-2.5"><input type="checkbox" className="mt-0.5 h-4 w-4 accent-[var(--primary)]" checked={showPhotos} onChange={(e) => setShowPhotos(e.target.checked)} />
                <span><span className="font-medium text-gray-800">Show staff photos to customers</span><span className="block text-gray-500">On the booking and check-in pages, the customer’s tracking page and the TV screen. Your team always sees them.</span></span></label>
            )}
          </div>
          <label className="mt-4 block text-sm"><span className="mb-1.5 block font-medium text-gray-700">Choosing a team member</span>
            <select className={cn(inp, 'w-full sm:w-auto')} value={page.booking_staff_choice} onChange={(e) => setPage({ ...page, booking_staff_choice: e.target.value as PageOpts['booking_staff_choice'] })}>
              <option value="optional">Clients can choose someone, or “anyone available”</option>
              <option value="required">Clients must choose someone</option>
              <option value="hidden">Don’t ask — we assign someone</option>
            </select>
            <span className="mt-1 block text-xs text-gray-500">Clients are only offered people who do the services they picked. When services need different people, each service is booked with its own person, one after another.</span>
          </label>
          <label className="mt-4 block text-sm"><span className="mb-1.5 block font-medium text-gray-700">Booking policy <span className="font-normal text-gray-400">(optional)</span></span>
            <textarea rows={3} maxLength={2000} value={page.booking_policy} onChange={(e) => setPage({ ...page, booking_policy: e.target.value })}
              placeholder="e.g. Please give 24 hours’ notice to cancel or move your appointment. Late cancellations may be charged 50%."
              className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm outline-none focus:border-primary focus:ring-3 focus:ring-primary/15" />
            <span className="mt-1 block text-xs text-gray-500">When set, clients must tick “I agree” before they can book.</span>
          </label>
        </section>
      )}

      {/* Reminders */}
      <section className="mt-6 rounded-xl border border-gray-200 bg-white p-5">
        <div className="flex items-center justify-between gap-4">
          <span>
            <span className="block font-semibold text-gray-900">Appointment reminders</span>
            <span className="text-sm text-gray-500">Email clients before their appointment — online and staff-booked — whenever we have their email address. Cuts no-shows.</span>
          </span>
          <Switch checked={s.reminders_enabled} aria-label="Appointment reminders" onCheckedChange={(v) => setS({ ...s, reminders_enabled: v })} />
        </div>
        {s.reminders_enabled && (
          <label className="mt-4 flex flex-wrap items-center gap-2 text-sm text-gray-700">Send the reminder
            <select aria-label="Reminder timing" className={inp} value={s.reminder_hours_before} onChange={(e) => setS({ ...s, reminder_hours_before: Number(e.target.value) })}>
              {[[2, '2 hours'], [4, '4 hours'], [12, '12 hours'], [24, '1 day'], [48, '2 days']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
            before the appointment
          </label>
        )}
        <p className="mt-3 text-xs text-gray-500">Emails come from your salon’s name, and client replies go to your account email. Tip: add clients’ email addresses to their profiles so they get reminders too.</p>
        <TextReminders />
      </section>

      {/* Hours */}
      <section className="mt-6 rounded-xl border border-gray-200 bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div><h2 className="font-semibold text-gray-900">Opening hours</h2><p className="text-sm text-gray-500">Clients can only book inside these hours.</p></div>
          {branches.length > 1 && (
            <select aria-label="Location" className={inp} value={scope} onChange={(e) => setScope(e.target.value)}>
              <option value="default">All locations (default)</option>
              {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          )}
        </div>
        {scope !== 'default' && (
          <label className="mt-4 flex items-center gap-2 text-sm">
            <input type="checkbox" className="h-4 w-4 accent-[var(--primary)]" checked={!!ownHours[scope]} onChange={(e) => {
              setOwnHours({ ...ownHours, [scope]: e.target.checked })
              if (e.target.checked && !weeks[scope]) setWeeks({ ...weeks, [scope]: weeks.default.map((d) => ({ ...d })) })
            }} />
            This location has its own hours
          </label>
        )}
        <div className="mt-4">
          <OperatingHoursEditor key={scope} week={week} disabled={usingDefault}
            onChange={(w) => setWeeks((all) => ({ ...all, [scope]: w }))} />
        </div>
        {usingDefault && <p className="mt-2 text-xs text-gray-500">Using the default hours for all locations.</p>}
      </section>

      {/* Services + staff */}
      <div className="mt-6 grid gap-6 md:grid-cols-2">
        <section className="rounded-xl border border-gray-200 bg-white p-5">
          <div className="flex items-baseline justify-between gap-3">
            <h2 className="font-semibold text-gray-900">Services clients can book</h2>
            {services.length > 0 && <span className="text-xs text-gray-500">{services.filter((x) => x.online_bookable).length} of {services.length} online</span>}
          </div>
          {services.length === 0 ? (
            <p className="mt-2 text-sm text-gray-500">None yet. <Link href="/services" className="text-primary underline">Add some</Link>.</p>
          ) : (
            <div className="mt-3 max-h-96 space-y-3 overflow-y-auto">
              {[...categories.map((c) => ({ id: c.id, name: c.name })), { id: '', name: categories.length ? 'Other services' : '' }]
                .map((g) => ({ g, list: services.filter((x) => (g.id ? x.category_id === g.id : !x.category_id || !categories.some((c) => c.id === x.category_id))) }))
                .filter((x) => x.list.length)
                .map(({ g, list }) => {
                  const on = list.filter((x) => x.online_bookable).length
                  const setAll = (v: boolean) => setServices((rows) => rows.map((r) => (list.some((x) => x.id === r.id) ? { ...r, online_bookable: v } : r)))
                  return (
                    <div key={g.id || 'other'}>
                      {g.name && (
                        <label className="flex items-center justify-between gap-3 rounded-lg bg-gray-50 px-2 py-1.5 text-xs font-semibold tracking-wide text-gray-600 uppercase">
                          <span>{g.name} <span className="font-normal normal-case tracking-normal text-gray-400">· {on}/{list.length}</span></span>
                          <input type="checkbox" className="h-4 w-4 accent-[var(--primary)]" checked={on === list.length} aria-label={`Whole category: ${g.name}`}
                            ref={(el) => { if (el) el.indeterminate = on > 0 && on < list.length }} onChange={(e) => setAll(e.target.checked)} />
                        </label>
                      )}
                      <ul className="mt-1 space-y-0.5">
                        {list.map((x) => (
                          <li key={x.id}>
                            <label className="flex items-center justify-between gap-3 rounded-lg px-2 py-1.5 text-sm hover:bg-gray-50">
                              <span className="text-gray-800">{x.name}</span>
                              <input type="checkbox" className="h-4 w-4 accent-[var(--primary)]" checked={x.online_bookable}
                                onChange={(e) => setServices((rows) => rows.map((r) => (r.id === x.id ? { ...r, online_bookable: e.target.checked } : r)))} />
                            </label>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )
                })}
            </div>
          )}
        </section>
        <section className="rounded-xl border border-gray-200 bg-white p-5">
          <h2 className="font-semibold text-gray-900">Team members clients can choose</h2>
          {staff.length === 0 ? (
            <p className="mt-2 text-sm text-gray-500">None yet. <Link href="/staff" className="text-primary underline">Add some</Link>.</p>
          ) : (
            <ul className="mt-3 max-h-96 space-y-1 overflow-y-auto">
              {staff.map((x) => (
                <li key={x.id}>
                  <label className="flex items-center justify-between gap-3 rounded-lg px-2 py-1.5 text-sm hover:bg-gray-50">
                    <span className="text-gray-800">{x.name}</span>
                    <input type="checkbox" className="h-4 w-4 accent-[var(--primary)]" checked={x.online_bookable}
                      onChange={(e) => setStaff((rows) => rows.map((r) => (r.id === x.id ? { ...r, online_bookable: e.target.checked } : r)))} />
                  </label>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-3 text-xs text-gray-500">Which services each person does is set on the <Link href="/staff" className="text-primary underline">Staff</Link> page.</p>
        </section>
      </div>

      <div className="mt-6 flex justify-end">
        <button onClick={save} disabled={saving} className="inline-flex h-10 items-center gap-2 rounded-lg bg-primary px-5 text-sm font-semibold text-white hover:bg-primary/90 disabled:opacity-60">
          {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />} Save changes
        </button>
      </div>
    </div>
  )
}
