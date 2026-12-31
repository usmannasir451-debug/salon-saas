'use client'

import { useEffect, useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { Check, Loader2, Plus, Trash2, Building2, Store, Scissors, Users, PartyPopper } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { useUserContext } from '@/components/RoleContext'
import { COUNTRIES, regionFor, supportedCurrencies, supportedTimeZones } from '@/lib/region'
import { SERVICE_TEMPLATES, templatesFor } from '@/lib/onboarding-templates'
import { cn } from '@/lib/utils'

const STEPS = [
  { key: 'business', title: 'Your business', icon: Building2 },
  { key: 'locations', title: 'Locations', icon: Store },
  { key: 'services', title: 'Services', icon: Scissors },
  { key: 'team', title: 'Team', icon: Users },
] as const

type Loc = { id?: string; name: string; address: string; phone: string }
type Svc = { name: string; duration: number; price: number; include: boolean }
type Member = { id?: string; name: string; phone: string; designation: string }

const inp = 'h-10 w-full rounded-lg border border-gray-200 bg-white px-3 text-sm outline-none focus:border-primary focus:ring-3 focus:ring-primary/15'
const lbl = 'mb-1.5 block text-sm font-medium text-gray-700'

export default function OnboardingPage() {
  const { role, ownerId } = useUserContext()
  const router = useRouter()
  const supabase = useMemo(() => createClient(), [])

  const [step, setStep] = useState(0)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [limits, setLimits] = useState<{ branches: number | null; staff: number | null }>({ branches: 1, staff: 3 })

  const [biz, setBiz] = useState({
    salon_name: '', business_type: 'salon', country: 'US', salon_currency: 'USD', salon_timezone: 'UTC',
    salon_phone: '', salon_address: '', tax_percentage: '0', tax_inclusive: regionFor('US').taxInclusive,
  })
  const [locations, setLocations] = useState<Loc[]>([{ name: 'Main location', address: '', phone: '' }])
  const [services, setServices] = useState<Svc[]>([])
  const [existingServiceCount, setExistingServiceCount] = useState(0)
  const [team, setTeam] = useState<Member[]>([{ name: '', phone: '', designation: '' }])

  useEffect(() => {
    if (role !== 'owner') { router.replace('/dashboard'); return }
    ;(async () => {
      const [p, b, s, st] = await Promise.all([
        supabase.from('profiles').select('salon_name, business_type, country, salon_currency, salon_timezone, salon_phone, salon_address, tax_percentage, max_branches, max_staff').eq('id', ownerId).single(),
        supabase.from('branches').select('id, name, address, phone').eq('user_id', ownerId).order('created_at'),
        supabase.from('services').select('id', { count: 'exact', head: true }).eq('user_id', ownerId),
        supabase.from('staff').select('id, name, phone, designation').eq('user_id', ownerId).order('created_at'),
      ])
      const d = p.data
      if (d) {
        setBiz({
          salon_name: d.salon_name ?? '', business_type: d.business_type ?? 'salon', country: d.country ?? 'US',
          salon_currency: d.salon_currency ?? regionFor(d.country).currency,
          salon_timezone: d.salon_timezone ?? regionFor(d.country).timezone,
          salon_phone: d.salon_phone ?? '', salon_address: d.salon_address ?? '', tax_percentage: String(d.tax_percentage ?? 0),
          tax_inclusive: regionFor(d.country).taxInclusive,
        })
        setLimits({ branches: d.max_branches, staff: d.max_staff })
        setServices(templatesFor(d.business_type ?? 'salon', d.salon_currency ?? 'USD').map((t) => ({ ...t, include: true })))
      }
      if (b.data?.length) setLocations(b.data.map((x) => ({ id: x.id, name: x.name, address: x.address ?? '', phone: x.phone ?? '' })))
      setExistingServiceCount(s.count ?? 0)
      if (st.data?.length) setTeam(st.data.map((x) => ({ id: x.id, name: x.name, phone: x.phone ?? '', designation: x.designation ?? '' })))
      setLoading(false)
    })()
  }, [role, ownerId, router, supabase])

  function changeCountry(code: string) {
    const r = regionFor(code)
    setBiz((b) => ({ ...b, country: code, salon_currency: r.currency, salon_timezone: r.timezone, tax_inclusive: r.taxInclusive }))
    setServices((prev) => (existingServiceCount === 0 && prev.length ? templatesFor(biz.business_type, r.currency).map((x) => ({ ...x, include: true })) : prev))
  }

  function changeType(t: string) {
    setBiz((b) => ({ ...b, business_type: t }))
    setServices(templatesFor(t, biz.salon_currency).map((x) => ({ ...x, include: true })))
  }

  async function saveBusiness() {
    if (!biz.salon_name.trim()) { toast.error('Please enter your business name'); return false }
    const r = regionFor(biz.country)
    const { error } = await supabase.from('profiles').update({
      salon_name: biz.salon_name.trim(), business_type: biz.business_type, country: biz.country === 'XX' ? null : biz.country,
      salon_currency: biz.salon_currency, salon_timezone: biz.salon_timezone, salon_phone: biz.salon_phone || null,
      salon_address: biz.salon_address || null, tax_percentage: Number(biz.tax_percentage) || 0,
      locale: r.locale, date_format: r.dateFormat, time_format: r.timeFormat, week_starts_on: r.weekStartsOn, tax_label: r.taxLabel,
    }).eq('id', ownerId)
    if (error) { toast.error(error.message); return false }
    // needs the 31 Dec database update (tax_number arrives with it); before that tax is always added on top
    const { error: old } = await supabase.from('profiles').select('tax_number').eq('id', ownerId).single()
    if (!old) {
      const { error: tErr } = await supabase.from('profiles').update({ tax_inclusive: Number(biz.tax_percentage) > 0 && biz.tax_inclusive }).eq('id', ownerId)
      if (tErr) { toast.error(tErr.message); return false }
    }
    return true
  }

  async function saveLocations() {
    const valid = locations.filter((l) => l.name.trim())
    if (!valid.length) { toast.error('Add at least one location'); return false }
    for (const l of valid) {
      const row = { name: l.name.trim(), address: l.address || null, phone: l.phone || null }
      const { error } = l.id
        ? await supabase.from('branches').update(row).eq('id', l.id)
        : await supabase.from('branches').insert({ ...row, user_id: ownerId })
      if (error) { toast.error(error.message); return false }
    }
    const { data } = await supabase.from('branches').select('id, name, address, phone').eq('user_id', ownerId).order('created_at')
    if (data) setLocations(data.map((x) => ({ id: x.id, name: x.name, address: x.address ?? '', phone: x.phone ?? '' })))
    return true
  }

  async function saveServices() {
    const rows = services.filter((s) => s.include && s.name.trim()).map((s) => ({
      user_id: ownerId, name: s.name.trim(), duration: Math.max(5, Number(s.duration) || 30), price: Math.max(0, Number(s.price) || 0),
    }))
    if (!rows.length && existingServiceCount === 0) { toast.error('Add at least one service — you can change it later'); return false }
    if (rows.length) {
      const { error } = await supabase.from('services').insert(rows)
      if (error) { toast.error(error.message); return false }
      setExistingServiceCount((c) => c + rows.length)
      setServices([])
    }
    return true
  }

  async function saveTeam() {
    for (const m of team.filter((x) => x.name.trim())) {
      const row = { name: m.name.trim(), phone: m.phone.trim(), designation: m.designation || null }
      const { error } = m.id
        ? await supabase.from('staff').update(row).eq('id', m.id)
        : await supabase.from('staff').insert({ ...row, user_id: ownerId, is_active: true })
      if (error) { toast.error(error.message); return false }
    }
    return true
  }

  async function markComplete() {
    const { error } = await supabase.from('profiles').update({ onboarding_completed_at: new Date().toISOString(), onboarding_completed: true }).eq('id', ownerId)
    if (error) { toast.error('Could not finish setup — please try again'); return false }
    return true
  }

  /** Full page load: drops every page the router cached while setup was unfinished. */
  function leaveTo(path: string) {
    window.location.assign(path)
  }

  async function next() {
    setSaving(true)
    const ok = await [saveBusiness, saveLocations, saveServices, saveTeam][step]()
    if (ok) {
      if (step < STEPS.length - 1) setStep(step + 1)
      else if (await markComplete()) setStep(STEPS.length)
    }
    setSaving(false)
  }

  if (loading) return <div className="flex h-[60vh] items-center justify-center"><Loader2 className="h-6 w-6 animate-spin text-gray-400" /></div>

  if (step === STEPS.length) {
    return (
      <div className="mx-auto max-w-lg px-4 py-16 text-center">
        <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-emerald-50"><PartyPopper className="h-7 w-7 text-emerald-600" /></div>
        <h1 className="mt-5 text-2xl font-bold text-gray-900">{biz.salon_name} is ready</h1>
        <p className="mt-2 text-gray-500">Your locations, services and team are set up. Book your first appointment or ring up a walk-in.</p>
        <div className="mt-8 flex flex-col gap-3 sm:flex-row sm:justify-center">
          <button onClick={() => leaveTo('/calendar')} className="h-11 rounded-lg bg-primary px-5 text-sm font-semibold text-white hover:bg-primary/90">Open the calendar</button>
          <button onClick={() => leaveTo('/dashboard')} className="h-11 rounded-lg border border-gray-200 px-5 text-sm font-semibold text-gray-700 hover:bg-gray-50">Go to dashboard</button>
        </div>
      </div>
    )
  }

  const branchCap = limits.branches
  const staffCap = limits.staff

  return (
    <div className="mx-auto max-w-3xl px-4 py-8 sm:py-12">
      <p className="text-sm font-medium text-primary">Set up SnipForce</p>
      <h1 className="mt-1 text-2xl font-bold text-gray-900">Let’s get your business ready</h1>
      <p className="mt-1 text-sm text-gray-500">Four short steps. Everything can be changed later in Settings.</p>

      <ol className="mt-6 grid grid-cols-4 gap-2" aria-label="Setup progress">
        {STEPS.map((s, i) => (
          <li key={s.key} className="flex flex-col gap-2">
            <div className={cn('h-1.5 rounded-full', i <= step ? 'bg-primary' : 'bg-gray-200')} />
            <span className={cn('flex items-center gap-1.5 text-xs font-medium', i === step ? 'text-gray-900' : 'text-gray-400')}>
              {i < step ? <Check className="h-3.5 w-3.5 text-primary" /> : <s.icon className="h-3.5 w-3.5" />}
              <span className="hidden sm:inline">{s.title}</span>
            </span>
          </li>
        ))}
      </ol>

      <section className="mt-6 rounded-xl border border-gray-200 bg-white p-5 sm:p-7">
        {step === 0 && (
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="sm:col-span-2"><label className={lbl} htmlFor="bn">Business name</label><input id="bn" className={inp} value={biz.salon_name} onChange={(e) => setBiz({ ...biz, salon_name: e.target.value })} /></div>
            <div><label className={lbl} htmlFor="bt">Business type</label>
              <select id="bt" className={inp} value={biz.business_type} onChange={(e) => changeType(e.target.value)}>
                {Object.keys(SERVICE_TEMPLATES).map((k) => <option key={k} value={k}>{({ salon: 'Hair salon', barbershop: 'Barbershop', spa: 'Spa', nails: 'Nail salon', beauty: 'Beauty studio', medspa: 'Med spa / clinic', massage: 'Massage studio', other: 'Other' } as Record<string, string>)[k]}</option>)}
              </select></div>
            <div><label className={lbl} htmlFor="ct">Country</label>
              <select id="ct" className={inp} value={biz.country} onChange={(e) => changeCountry(e.target.value)}>
                {COUNTRIES.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}<option value="XX">Other</option>
              </select></div>
            <div><label className={lbl} htmlFor="cur">Currency</label>
              <select id="cur" className={inp} value={biz.salon_currency} onChange={(e) => setBiz({ ...biz, salon_currency: e.target.value })}>
                {supportedCurrencies().map((c) => <option key={c} value={c}>{c}</option>)}
              </select></div>
            <div><label className={lbl} htmlFor="tz">Time zone</label>
              <select id="tz" className={inp} value={biz.salon_timezone} onChange={(e) => setBiz({ ...biz, salon_timezone: e.target.value })}>
                {supportedTimeZones().map((z) => <option key={z} value={z}>{z.replace(/_/g, ' ')}</option>)}
              </select></div>
            <div><label className={lbl} htmlFor="ph">Business phone <span className="text-gray-400">(optional)</span></label><input id="ph" className={inp} value={biz.salon_phone} onChange={(e) => setBiz({ ...biz, salon_phone: e.target.value })} /></div>
            <div><label className={lbl} htmlFor="tax">Tax rate % <span className="text-gray-400">(0 if none)</span></label><input id="tax" type="number" min="0" step="0.01" className={inp} value={biz.tax_percentage} onChange={(e) => setBiz({ ...biz, tax_percentage: e.target.value })} /></div>
            {Number(biz.tax_percentage) > 0 && (
              <div className="sm:col-span-2"><label className={lbl} htmlFor="taxmode">How do your prices show tax?</label>
                <select id="taxmode" className={inp} value={biz.tax_inclusive ? 'in' : 'on'} onChange={(e) => setBiz({ ...biz, tax_inclusive: e.target.value === 'in' })}>
                  <option value="in">My prices already include tax</option>
                  <option value="on">Tax is added on top at checkout</option>
                </select></div>
            )}
          </div>
        )}

        {step === 1 && (
          <div className="space-y-4">
            <p className="text-sm text-gray-500">Where do clients visit you? {branchCap != null && <>Your plan includes <strong>{branchCap}</strong> location{branchCap === 1 ? '' : 's'}.</>}</p>
            {locations.map((l, i) => (
              <div key={l.id ?? i} className="grid gap-3 rounded-lg border border-gray-100 bg-gray-50/60 p-4 sm:grid-cols-[1fr_1.4fr_1fr_auto]">
                <input aria-label="Location name" className={inp} placeholder="Location name" value={l.name} onChange={(e) => setLocations(locations.map((x, j) => j === i ? { ...x, name: e.target.value } : x))} />
                <input aria-label="Address" className={inp} placeholder="Address" value={l.address} onChange={(e) => setLocations(locations.map((x, j) => j === i ? { ...x, address: e.target.value } : x))} />
                <input aria-label="Phone" className={inp} placeholder="Phone" value={l.phone} onChange={(e) => setLocations(locations.map((x, j) => j === i ? { ...x, phone: e.target.value } : x))} />
                {!l.id && locations.length > 1 ? <button aria-label="Remove location" onClick={() => setLocations(locations.filter((_, j) => j !== i))} className="flex h-10 w-10 items-center justify-center rounded-lg text-gray-400 hover:bg-white hover:text-red-600"><Trash2 className="h-4 w-4" /></button> : <span />}
              </div>
            ))}
            {(branchCap == null || locations.length < branchCap) ? (
              <button onClick={() => setLocations([...locations, { name: '', address: '', phone: '' }])} className="inline-flex items-center gap-1.5 text-sm font-medium text-primary hover:underline"><Plus className="h-4 w-4" /> Add another location</button>
            ) : <p className="text-xs text-gray-500">Need more locations? Contact support and we’ll add them.</p>}
          </div>
        )}

        {step === 2 && (
          <div>
            <p className="text-sm text-gray-500">
              {existingServiceCount > 0 ? <>You already have {existingServiceCount} service{existingServiceCount === 1 ? '' : 's'}. Add more below or continue.</> : 'We’ve suggested a starter menu. Adjust names, durations and prices, or untick what you don’t offer.'}
            </p>
            <div className="mt-4 overflow-hidden rounded-lg border border-gray-200">
              <div className="hidden grid-cols-[auto_1fr_110px_120px_auto] gap-3 bg-gray-50 px-3 py-2 text-xs font-medium text-gray-500 sm:grid">
                <span className="w-5" /> <span>Service</span><span>Minutes</span><span>Price ({biz.salon_currency})</span><span className="w-8" />
              </div>
              {services.map((s, i) => (
                <div key={i} className={cn('grid grid-cols-[auto_1fr] gap-3 border-t border-gray-100 px-3 py-2.5 sm:grid-cols-[auto_1fr_110px_120px_auto] sm:items-center', !s.include && 'opacity-50')}>
                  <input type="checkbox" aria-label={`Include ${s.name}`} checked={s.include} onChange={(e) => setServices(services.map((x, j) => j === i ? { ...x, include: e.target.checked } : x))} className="h-4 w-4 accent-[var(--primary)]" />
                  <input aria-label="Service name" className={inp} value={s.name} onChange={(e) => setServices(services.map((x, j) => j === i ? { ...x, name: e.target.value } : x))} />
                  <input aria-label="Duration in minutes" type="number" min="5" step="5" className={cn(inp, 'col-start-2 sm:col-start-auto')} value={s.duration} onChange={(e) => setServices(services.map((x, j) => j === i ? { ...x, duration: Number(e.target.value) } : x))} />
                  <input aria-label="Price" type="number" min="0" step="0.01" className={cn(inp, 'col-start-2 sm:col-start-auto')} value={s.price} onChange={(e) => setServices(services.map((x, j) => j === i ? { ...x, price: Number(e.target.value) } : x))} />
                  <button aria-label="Remove service" onClick={() => setServices(services.filter((_, j) => j !== i))} className="col-start-2 flex h-8 w-8 items-center justify-center rounded-md text-gray-400 hover:text-red-600 sm:col-start-auto"><Trash2 className="h-4 w-4" /></button>
                </div>
              ))}
            </div>
            <button onClick={() => setServices([...services, { name: '', duration: 30, price: 0, include: true }])} className="mt-3 inline-flex items-center gap-1.5 text-sm font-medium text-primary hover:underline"><Plus className="h-4 w-4" /> Add a service</button>
          </div>
        )}

        {step === 3 && (
          <div className="space-y-4">
            <p className="text-sm text-gray-500">Add the people who take appointments. They appear in the calendar and POS. {staffCap != null && <>Your plan includes up to <strong>{staffCap}</strong> staff.</>} You can give them logins later from Team.</p>
            {team.map((m, i) => (
              <div key={m.id ?? i} className="grid gap-3 sm:grid-cols-[1.2fr_1fr_1fr_auto]">
                <input aria-label="Staff name" className={inp} placeholder="Name" value={m.name} onChange={(e) => setTeam(team.map((x, j) => j === i ? { ...x, name: e.target.value } : x))} />
                <input aria-label="Role" className={inp} placeholder="Role (e.g. Senior stylist)" value={m.designation} onChange={(e) => setTeam(team.map((x, j) => j === i ? { ...x, designation: e.target.value } : x))} />
                <input aria-label="Phone" className={inp} placeholder="Phone" value={m.phone} onChange={(e) => setTeam(team.map((x, j) => j === i ? { ...x, phone: e.target.value } : x))} />
                {!m.id && team.length > 1 ? <button aria-label="Remove" onClick={() => setTeam(team.filter((_, j) => j !== i))} className="flex h-10 w-10 items-center justify-center rounded-lg text-gray-400 hover:text-red-600"><Trash2 className="h-4 w-4" /></button> : <span />}
              </div>
            ))}
            {(staffCap == null || team.length < staffCap) && (
              <button onClick={() => setTeam([...team, { name: '', phone: '', designation: '' }])} className="inline-flex items-center gap-1.5 text-sm font-medium text-primary hover:underline"><Plus className="h-4 w-4" /> Add a team member</button>
            )}
          </div>
        )}
      </section>

      <div className="mt-6 flex items-center justify-between">
        <button disabled={step === 0 || saving} onClick={() => setStep(step - 1)} className="h-10 rounded-lg px-4 text-sm font-medium text-gray-600 hover:bg-gray-100 disabled:invisible">Back</button>
        <div className="flex items-center gap-3">
          {step === 3 && <button disabled={saving} onClick={async () => { setSaving(true); const ok = await markComplete(); setSaving(false); if (ok) setStep(STEPS.length) }} className="h-10 rounded-lg px-4 text-sm font-medium text-gray-500 hover:text-gray-800">Skip for now</button>}
          <button onClick={next} disabled={saving} className="inline-flex h-10 items-center gap-2 rounded-lg bg-primary px-5 text-sm font-semibold text-white hover:bg-primary/90 disabled:opacity-60">
            {saving && <Loader2 className="h-4 w-4 animate-spin" />}{step === 3 ? 'Finish setup' : 'Continue'}
          </button>
        </div>
      </div>
    </div>
  )
}
