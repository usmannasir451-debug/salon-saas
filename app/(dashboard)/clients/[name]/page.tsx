'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { useParams, useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { createClient } from '@/lib/supabase/client'
import { useUserContext } from '@/components/RoleContext'
import { WalletCard } from '@/components/wallet/WalletCard'
import { MarketingConsent } from '@/components/campaigns/MarketingConsent'
import { ClientFormsCard } from '@/components/forms/ClientFormsCard'
import { ClientAppCard } from '@/components/clients/ClientAppCard'
import { useCurrency } from '@/hooks/useCurrency'
import { regionFor } from '@/lib/region'
import { nowInZone } from '@/lib/calendar'
import { formatTime } from '@/lib/booking'
import { phoneKey } from '@/lib/phone'
import { methodWords } from '@/lib/checkout/split'
import { daysBetween, readableDate, segmentsFor, whatsappUrl, type ClientRow } from '@/lib/clients'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Label } from '@/components/ui/label'
import {
  ArrowLeft, CalendarClock, CalendarPlus, Cake, Crown, Gem, Loader2, Mail, MessageCircle, Phone, Receipt, Repeat,
  Save, Scissors, Star, Timer, TrendingUp, UserRoundX, Wallet, Sparkles, CalendarCheck, Clock3,
} from 'lucide-react'

type HistoryItem = {
  kind: 'sale' | 'appointment'
  id: string
  d: string
  amount: number | null
  method: string | null
  status: string | null
  staff: string | null
  branch: string | null
  services: string[]
  notes: string | null
}
type Upcoming = { id: string; appointment_date: string; appointment_time: string; status: string; staff: string | null; services: string[] }
type Membership = { id: string; name: string; type: string; status: string; start_date: string | null; next_billing_date: string | null; balance: number | null; services_remaining: Record<string, number> }
type Pkg = { id: string; name: string; status: string; purchase_date: string | null; expiry_date: string | null; services_remaining: Record<string, number> }
type Profile = {
  summary: ClientRow
  history: HistoryItem[]
  upcoming: Upcoming[]
  services: { id: string; name: string; n: number; last: string }[]
  staff: { name: string; n: number }[]
  memberships: Membership[]
  packages: Pkg[]
  reviews: { rating: number; comment: string | null; created_at: string; staff: string | null }[]
}

const TABS = ['History', 'Upcoming', 'Services', 'Reviews'] as const

export default function ClientProfilePage() {
  const params = useParams<{ name: string }>()
  const router = useRouter()
  const { ownerId, role } = useUserContext()
  const { formatAmount } = useCurrency()
  const raw = decodeURIComponent(params.name ?? '')

  const [data, setData] = useState<Profile | null>(null)
  const [loading, setLoading] = useState(true)
  const [missing, setMissing] = useState(false)
  const [tab, setTab] = useState<(typeof TABS)[number]>('History')
  const [today, setToday] = useState(() => nowInZone('UTC').date)
  const [prefix, setPrefix] = useState('')
  const [locale, setLocale] = useState('en-US')
  const [timeFmt, setTimeFmt] = useState<'12h' | '24h'>('12h')
  const [svcNames, setSvcNames] = useState<Record<string, string>>({})
  const [details, setDetails] = useState({ email: '', birthday: '', notes: '' })
  const [saving, setSaving] = useState(false)

  const load = useCallback(async () => {
    const supabase = createClient()
    let key = raw
    // older links used the client's name — find their phone and switch to the phone link
    if (raw.replace(/\D/g, '').length < 5) {
      const [c, a] = await Promise.all([
        supabase.from('clients').select('phone').eq('user_id', ownerId).eq('name', raw).not('phone', 'is', null).limit(1),
        supabase.from('appointments').select('client_phone').eq('user_id', ownerId).eq('client_name', raw).not('client_phone', 'is', null).limit(1),
      ])
      const phone = c.data?.[0]?.phone ?? a.data?.[0]?.client_phone
      if (!phone) { setMissing(true); setLoading(false); return }
      key = phoneKey(phone) ?? phone
      router.replace(`/clients/${key}`)
    }
    const [p, prof, svc] = await Promise.all([
      supabase.rpc('client_profile', { p_key: key }),
      supabase.from('profiles').select('salon_timezone, country, locale, time_format').eq('id', ownerId).single(),
      supabase.from('services').select('id, name').eq('user_id', ownerId),
    ])
    setToday(nowInZone(prof.data?.salon_timezone || 'UTC').date)
    setPrefix(regionFor(prof.data?.country).phonePrefix)
    setLocale(prof.data?.locale || 'en-US')
    setTimeFmt(prof.data?.time_format === '24h' ? '24h' : '12h')
    setSvcNames(Object.fromEntries(((svc.data ?? []) as { id: string; name: string }[]).map((s) => [s.id, s.name])))
    if (p.error || !p.data) { setMissing(true); setLoading(false); if (p.error) toast.error(p.error.message); return }
    const prof2 = p.data as Profile
    prof2.summary.spend = Number(prof2.summary.spend)
    prof2.summary.avg_ticket = Number(prof2.summary.avg_ticket)
    setData(prof2)
    setDetails({ email: prof2.summary.email ?? '', birthday: prof2.summary.birthday ?? '', notes: prof2.summary.notes ?? '' })
    setLoading(false)
  }, [raw, ownerId, router])

  useEffect(() => {
    if (!['owner', 'manager', 'receptionist'].includes(role)) { router.replace('/appointments'); return }
    void load()
  }, [load, role, router])

  const s = data?.summary
  const tags = useMemo(() => (s ? segmentsFor(s, today, Infinity) : new Set()), [s, today])
  const fmtDate = (iso: string | null | undefined, withYear = true) => iso
    ? (readableDate(iso) ? new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', year: withYear ? 'numeric' : undefined, timeZone: 'UTC' }).format(readableDate(iso)!) : iso)
    : '—'
  const ago = (iso: string | null | undefined) => {
    if (!iso) return 'Never'
    const d = daysBetween(iso, today)
    return d <= 0 ? 'Today' : d === 1 ? 'Yesterday' : d < 30 ? `${d} days ago` : d < 365 ? `${Math.round(d / 30)} months ago` : `${Math.floor(d / 365)}+ years ago`
  }

  async function saveDetails() {
    if (!s) return
    setSaving(true)
    const { error } = await createClient().rpc('client_save_details', {
      p_key: s.phone, p_name: s.name, p_phone: s.phone, p_email: details.email || null, p_birthday: details.birthday || null, p_notes: details.notes || null,
    })
    setSaving(false)
    if (error) { toast.error(error.message); return }
    toast.success('Saved')
    void load()
  }

  function checkout() {
    if (!s) return
    try { localStorage.setItem('walkin_prefill', JSON.stringify({ client_name: s.name, client_phone: s.phone, service_ids: [] })) } catch { /* ignore */ }
    router.push('/walkin')
  }

  if (loading) {
    return (
      <div className="mx-auto max-w-6xl space-y-4 p-4 sm:p-6 lg:p-8">
        <div className="sf-skeleton h-36" />
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">{Array.from({ length: 4 }).map((_, i) => <div key={i} className="sf-skeleton h-24" />)}</div>
        <div className="sf-skeleton h-72" />
      </div>
    )
  }

  if (missing || !s || !data) {
    return (
      <div className="mx-auto max-w-xl p-8 text-center">
        <p className="text-lg font-semibold text-gray-900">Client not found</p>
        <p className="mt-1 text-sm text-gray-500">This client may have no phone number on record yet.</p>
        <Link href="/clients" className="mt-4 inline-flex items-center gap-1.5 text-sm font-medium text-primary hover:underline"><ArrowLeft className="size-4" /> Back to clients</Link>
      </div>
    )
  }

  const wa = whatsappUrl(s.phone, prefix)
  const tel = `tel:${s.phone.replace(/[^\d+]/g, '')}`
  const frequency = s.avg_gap_days ? `Every ${s.avg_gap_days} days` : s.visits === 1 ? 'First visit only' : '—'
  const dueBack = s.avg_gap_days && s.last_visit ? daysBetween(s.last_visit, today) - s.avg_gap_days : null
  const maxSvc = Math.max(1, ...data.services.map((x) => x.n))

  const kpis = [
    { label: 'Visits', value: String(s.visits), icon: Repeat, hint: s.first_visit ? `Since ${fmtDate(s.first_visit)}` : 'No completed visits yet' },
    { label: 'Lifetime spend', value: formatAmount(s.spend), icon: Wallet, hint: 'Total paid to the salon' },
    { label: 'Average per visit', value: s.visits ? formatAmount(s.avg_ticket) : '—', icon: TrendingUp, hint: 'Spend ÷ visits' },
    { label: 'Last visit', value: ago(s.last_visit), icon: Clock3, hint: s.last_visit ? fmtDate(s.last_visit) : '' },
    { label: 'Visit frequency', value: frequency, icon: Timer, hint: dueBack !== null ? (dueBack > 0 ? `${dueBack} days overdue` : `Due back in ${-dueBack} days`) : 'Needs 2+ visits' },
    { label: 'Next appointment', value: s.next_appointment ? fmtDate(s.next_appointment, false) : 'None booked', icon: CalendarCheck, hint: s.upcoming > 1 ? `${s.upcoming} upcoming` : '' },
    { label: 'Loyalty points', value: Number(s.loyalty).toLocaleString(), icon: Star, hint: 'Redeemable at checkout' },
    { label: 'No-shows', value: String(s.no_shows), icon: UserRoundX, hint: s.cancellations ? `${s.cancellations} cancelled` : 'No cancellations' },
  ]

  return (
    <div className="mx-auto max-w-6xl space-y-5 p-4 sm:p-6 lg:p-8">
      <Link href="/clients" className="inline-flex items-center gap-1.5 text-sm text-gray-500 hover:text-gray-900"><ArrowLeft className="size-4" /> Clients</Link>

      {/* Header */}
      <div className="relative overflow-hidden rounded-3xl bg-card p-5 shadow-sf-card ring-1 ring-[#e6e5ef] sm:p-6 dark:ring-white/8">
        <div className="relative flex flex-wrap items-end gap-4">
          <span className="flex size-20 shrink-0 items-center justify-center rounded-2xl bg-[#1f1d4f] text-2xl font-bold text-white shadow-[0_12px_28px_-12px_rgb(31_29_79/0.7)] ring-4 ring-white dark:ring-[#1b1a3a]">
            {s.name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('')}
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="!text-2xl font-bold text-gray-900">{s.name}</h1>
              {tags.has('members') && <span className="inline-flex items-center gap-1 rounded-full bg-[#efe9fb] px-2 py-0.5 text-[11.5px] font-semibold text-[#57409c]"><Gem className="size-3" /> {s.membership ?? s.package}</span>}
              {tags.has('new') && <span className="rounded-full bg-[#e0daf8] px-2 py-0.5 text-[11.5px] font-semibold text-[#3c3591]">New client</span>}
              {tags.has('at_risk') && <span className="rounded-full bg-[#fce1cf] px-2 py-0.5 text-[11.5px] font-semibold text-[#9a4a12]">At risk</span>}
              {tags.has('lapsed') && <span className="rounded-full bg-[#ecebf3] px-2 py-0.5 text-[11.5px] font-semibold text-[#56556c]">Lapsed</span>}
              {s.visits >= 10 && <span className="inline-flex items-center gap-1 rounded-full bg-[#f5ebbd] px-2 py-0.5 text-[11.5px] font-semibold text-[#5c4500]"><Crown className="size-3" /> Loyal client</span>}
            </div>
            <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[13.5px] text-gray-600">
              <a href={tel} className="inline-flex items-center gap-1.5 hover:text-gray-900"><Phone className="size-3.5" /> {s.phone}</a>
              {s.email && <a href={`mailto:${s.email}`} className="inline-flex items-center gap-1.5 hover:text-gray-900"><Mail className="size-3.5" /> {s.email}</a>}
              {s.birthday && <span className="inline-flex items-center gap-1.5"><Cake className="size-3.5" /> {fmtDate(s.birthday, false)}</span>}
              {s.created && <span className="inline-flex items-center gap-1.5"><Sparkles className="size-3.5" /> Client since {fmtDate(s.created)}</span>}
            </div>
            {(data.services.length > 0 || data.staff.length > 0) && (
              <p className="mt-1.5 text-[13px] text-gray-600">
                {data.services.length > 0 && <>Usually books <span className="font-semibold text-gray-900">{data.services.slice(0, 2).map((x) => x.name).join(' & ')}</span></>}
                {data.services.length > 0 && data.staff.length > 0 && ' · '}
                {data.staff.length > 0 && <>prefers <span className="font-semibold text-gray-900">{data.staff[0].name}</span></>}
              </p>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            {wa && <a href={wa} target="_blank" rel="noopener noreferrer" className="inline-flex h-9 items-center gap-1.5 rounded-[10px] border border-[#e6e5ef] bg-card px-3 text-sm font-medium text-emerald-700 hover:bg-emerald-50 dark:border-white/10"><MessageCircle className="size-4" /> WhatsApp</a>}
            <Button variant="outline" onClick={checkout} className="gap-1.5"><Receipt className="size-4" /> Checkout</Button>
            <Link href={`/appointments?new=1&name=${encodeURIComponent(s.name)}&phone=${encodeURIComponent(s.phone)}`}
              className="inline-flex h-9 items-center gap-1.5 rounded-[10px] bg-[#b4246e] px-3.5 text-sm font-semibold text-white shadow-[0_4px_12px_-4px_rgb(180_36_110/0.5)] hover:bg-[#9e1f60]">
              <CalendarPlus className="size-4" /> Book
            </Link>
          </div>
        </div>
      </div>

      {/* KPIs */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {kpis.map((k) => (
          <div key={k.label} className="rounded-2xl bg-card p-4 shadow-sf-card ring-1 ring-[#e6e5ef] dark:ring-white/8">
            <div className="flex items-center justify-between">
              <p className="text-[11.5px] font-medium tracking-wide text-gray-500 uppercase">{k.label}</p>
              <k.icon className="size-4 text-[#8a80d9]" />
            </div>
            <p className="mt-1.5 truncate text-xl font-bold tracking-tight text-gray-900 tabular-nums">{k.value}</p>
            {k.hint && <p className="mt-0.5 truncate text-[12px] text-gray-500">{k.hint}</p>}
          </div>
        ))}
      </div>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px]">
        {/* Activity */}
        <div className="overflow-hidden rounded-2xl bg-card shadow-sf-card ring-1 ring-[#e6e5ef] dark:ring-white/8">
          <div className="flex gap-1 border-b border-[#efeef5] px-3 pt-3 dark:border-white/8">
            {TABS.map((t) => (
              <button key={t} type="button" onClick={() => setTab(t)}
                className={`relative rounded-t-lg px-3.5 pb-2.5 pt-1.5 text-sm font-medium transition ${tab === t ? 'text-[#2c2771] dark:text-white' : 'text-gray-500 hover:text-gray-900'}`}>
                {t}
                {t === 'History' && <span className="ml-1.5 text-gray-400">{data.history.length}</span>}
                {t === 'Upcoming' && data.upcoming.length > 0 && <span className="ml-1.5 rounded-full bg-[#d3eedb] px-1.5 text-[11px] text-[#14532f]">{data.upcoming.length}</span>}
                {tab === t && <span className="absolute inset-x-2 -bottom-px h-0.5 rounded-full bg-[#3c3591] dark:bg-white" />}
              </button>
            ))}
          </div>

          <div className="p-4">
            {tab === 'History' && (
              data.history.length === 0 ? <Empty text="No visits yet." /> : (
                <ol className="relative space-y-1 before:absolute before:top-2 before:bottom-2 before:left-[15px] before:w-px before:bg-[#e6e5ef] dark:before:bg-white/10">
                  {data.history.map((h) => {
                    const missed = h.status === 'no_show' || h.status === 'cancelled'
                    return (
                      <li key={h.kind + h.id} className="relative flex gap-3 rounded-xl py-2 pr-2 pl-0 hover:bg-[#faf9fd] dark:hover:bg-white/3">
                        <span className={`relative z-[1] mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full ring-4 ring-card ${missed ? 'bg-[#fde2e2] text-[#b42318]' : h.kind === 'sale' ? 'bg-[#e0daf8] text-[#3c3591]' : 'bg-[#c6ebe9] text-[#0f4f4c]'}`}>
                          {missed ? <UserRoundX className="size-3.5" /> : h.kind === 'sale' ? <Receipt className="size-3.5" /> : <CalendarClock className="size-3.5" />}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-baseline justify-between gap-2">
                            <p className={`font-semibold text-gray-900 ${missed ? 'line-through decoration-gray-400' : ''}`}>{h.services.length ? h.services.join(', ') : (h.kind === 'sale' ? 'Sale' : 'Appointment')}</p>
                            {h.amount !== null && !missed && <p className="font-semibold tabular-nums text-gray-900">{formatAmount(Number(h.amount))}</p>}
                          </div>
                          <p className="text-[12.5px] text-gray-500">
                            {fmtDate(h.d)}{h.staff ? ` · with ${h.staff}` : ''}{h.branch ? ` · ${h.branch}` : ''}
                            {h.kind === 'sale' && h.method ? ` · ${h.method === 'split' ? 'split payment' : methodWords(h.method)}` : ''}
                            {missed ? ` · ${h.status === 'no_show' ? 'No-show' : 'Cancelled'}` : ''}
                          </p>
                          {h.notes && <p className="mt-1 text-[12.5px] text-gray-600 italic">“{h.notes}”</p>}
                        </div>
                      </li>
                    )
                  })}
                </ol>
              )
            )}

            {tab === 'Upcoming' && (
              data.upcoming.length === 0 ? <Empty text="Nothing booked." action={<Link href={`/appointments?new=1&name=${encodeURIComponent(s.name)}&phone=${encodeURIComponent(s.phone)}`} className="text-sm font-medium text-primary hover:underline">Book their next visit →</Link>} /> : (
                <div className="space-y-2">
                  {data.upcoming.map((u) => (
                    <Link key={u.id} href={`/appointments?edit=${u.id}`} className="flex items-center gap-3 rounded-xl border border-[#efeef5] p-3 hover:border-[#cfcbf2] hover:bg-[#faf9fd] dark:border-white/8">
                      <div className="w-14 shrink-0 rounded-lg bg-[#1f1d4f] py-1.5 text-center text-white">
                        <p className="text-[10px] uppercase tracking-wider text-white/60">{readableDate(u.appointment_date) ? new Intl.DateTimeFormat(locale, { month: 'short', timeZone: 'UTC' }).format(readableDate(u.appointment_date)!) : u.appointment_date}</p>
                        <p className="text-lg font-bold leading-tight">{Number(u.appointment_date.slice(8))}</p>
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-semibold text-gray-900">{u.services.length ? u.services.join(', ') : 'Appointment'}</p>
                        <p className="text-[12.5px] text-gray-500">{formatTime(u.appointment_time.slice(0, 5), timeFmt)}{u.staff ? ` · with ${u.staff}` : ''}</p>
                      </div>
                      <span className={`rounded-full px-2 py-0.5 text-[11.5px] font-medium ${u.status === 'confirmed' ? 'bg-[#d3eedb] text-[#14532f]' : 'bg-amber-50 text-amber-800'}`}>{u.status === 'confirmed' ? 'Confirmed' : 'Unconfirmed'}</span>
                    </Link>
                  ))}
                </div>
              )
            )}

            {tab === 'Services' && (
              data.services.length === 0 ? <Empty text="No services yet." /> : (
                <div className="space-y-3">
                  {data.services.map((x) => (
                    <div key={x.id}>
                      <div className="flex items-baseline justify-between gap-2 text-sm">
                        <span className="flex items-center gap-2 font-medium text-gray-900"><Scissors className="size-3.5 text-[#8a80d9]" /> {x.name}</span>
                        <span className="text-[12.5px] text-gray-500">{x.n}× · last {fmtDate(x.last)}</span>
                      </div>
                      <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-[#efeef5] dark:bg-white/8">
                        <div className="h-full rounded-full bg-primary" style={{ width: `${(x.n / maxSvc) * 100}%` }} />
                      </div>
                    </div>
                  ))}
                  {data.staff.length > 0 && (
                    <p className="pt-2 text-[13px] text-gray-600">Usually sees: {data.staff.map((p) => `${p.name} (${p.n})`).join(', ')}</p>
                  )}
                </div>
              )
            )}

            {tab === 'Reviews' && (
              data.reviews.length === 0 ? <Empty text="No reviews from this client yet." /> : (
                <div className="space-y-3">
                  {data.reviews.map((r, i) => (
                    <div key={i} className="rounded-xl border border-[#efeef5] p-3 dark:border-white/8">
                      <div className="flex items-center justify-between">
                        <span className="text-amber-500">{'★'.repeat(r.rating)}<span className="text-gray-300">{'★'.repeat(5 - r.rating)}</span></span>
                        <span className="text-[12px] text-gray-500">{fmtDate(r.created_at)}{r.staff ? ` · ${r.staff}` : ''}</span>
                      </div>
                      {r.comment && <p className="mt-1.5 text-sm text-gray-700">“{r.comment}”</p>}
                    </div>
                  ))}
                </div>
              )
            )}
          </div>
        </div>

        {/* Side */}
        <div className="space-y-5">
          <ClientFormsCard phone={s.phone} name={s.name} locale={locale} />
          <ClientAppCard phone={s.phone} name={s.name} prefix={prefix} locale={locale} />
          <WalletCard phone={s.phone} name={s.name} money={(n) => formatAmount(n)} locale={locale} />
          <div className="rounded-2xl bg-card p-4 shadow-sf-card ring-1 ring-[#e6e5ef] dark:ring-white/8">
            <p className="text-[15px] font-semibold text-gray-900">Notes & preferences</p>
            <p className="mt-0.5 text-[12.5px] text-gray-500">Visible to your team at every booking.</p>
            <div className="mt-3 space-y-3">
              <Textarea value={details.notes} onChange={(e) => setDetails({ ...details, notes: e.target.value })} rows={4}
                placeholder="E.g. prefers Maya, sensitive scalp, likes quiet appointments, colour formula 6N + 20 vol…" />
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1"><Label htmlFor="cp-b" className="text-xs">Birthday</Label><Input id="cp-b" type="date" value={details.birthday} onChange={(e) => setDetails({ ...details, birthday: e.target.value })} /></div>
                <div className="space-y-1"><Label htmlFor="cp-e" className="text-xs">Email</Label><Input id="cp-e" type="email" value={details.email} onChange={(e) => setDetails({ ...details, email: e.target.value })} /></div>
              </div>
              <MarketingConsent key={data.summary.email ?? ''} phone={s.phone} locale={locale} />
              <Button size="sm" onClick={saveDetails} disabled={saving} className="w-full gap-1.5">{saving ? <Loader2 className="size-4 animate-spin" /> : <Save className="size-4" />} Save</Button>
            </div>
          </div>

          <div className="rounded-2xl bg-card p-4 shadow-sf-card ring-1 ring-[#e6e5ef] dark:ring-white/8">
            <div className="flex items-center justify-between">
              <p className="text-[15px] font-semibold text-gray-900">Memberships & packages</p>
              <Link href="/memberships" className="text-[12.5px] font-medium text-primary hover:underline">Manage</Link>
            </div>
            {data.memberships.length === 0 && data.packages.length === 0 ? (
              <p className="mt-2 text-sm text-gray-500">None yet.</p>
            ) : (
              <div className="mt-3 space-y-2.5">
                {data.memberships.map((m) => (
                  <div key={m.id} className="rounded-xl bg-[#f7f6fb] p-3 ring-1 ring-[#e9e8f2] dark:bg-white/5 dark:ring-white/8">
                    <div className="flex items-center justify-between">
                      <p className="flex items-center gap-1.5 font-semibold text-[#2c2771] dark:text-white"><Gem className="size-3.5" /> {m.name}</p>
                      <StatusPill status={m.status} />
                    </div>
                    <p className="mt-1 text-[12.5px] text-gray-600">
                      {m.type === 'balance_based' ? `Balance ${formatAmount(Number(m.balance ?? 0))}` : remaining(m.services_remaining, svcNames)}
                      {m.next_billing_date ? ` · renews ${fmtDate(m.next_billing_date)}` : ''}
                    </p>
                  </div>
                ))}
                {data.packages.map((p) => (
                  <div key={p.id} className="rounded-xl border border-[#efeef5] p-3 dark:border-white/8">
                    <div className="flex items-center justify-between">
                      <p className="font-semibold text-gray-900">{p.name}</p>
                      <StatusPill status={p.status} />
                    </div>
                    <p className="mt-1 text-[12.5px] text-gray-600">{remaining(p.services_remaining, svcNames)}{p.expiry_date ? ` · valid until ${fmtDate(p.expiry_date)}` : ''}</p>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

function remaining(left: Record<string, number> | null, names: Record<string, string>) {
  const items = Object.entries(left ?? {}).filter(([, n]) => Number(n) > 0)
  if (!items.length) return 'Nothing left to redeem'
  return items.map(([id, n]) => `${n}× ${names[id] ?? 'service'}`).join(', ') + ' left'
}

function StatusPill({ status }: { status: string }) {
  const map: Record<string, string> = {
    active: 'bg-[#d3eedb] text-[#14532f]', paused: 'bg-amber-50 text-amber-800', expired: 'bg-[#ecebf3] text-[#56556c]',
    cancelled: 'bg-[#ecebf3] text-[#56556c]', used: 'bg-[#ecebf3] text-[#56556c]',
  }
  return <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold capitalize ${map[status] ?? map.expired}`}>{status}</span>
}

function Empty({ text, action }: { text: string; action?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center py-10 text-center">
      <p className="text-sm text-gray-500">{text}</p>
      {action && <div className="mt-2">{action}</div>}
    </div>
  )
}
