'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { ArrowLeft } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { useUserContext } from '@/components/RoleContext'
import { PageLoader } from '@/components/brand/BrandLoader'
import { formatPrice } from '@/lib/booking'
import { formatMinutes, minutesToTime, pct, queueErrorMessage, type QueueReport } from '@/lib/queue'

const sb = createClient()
type Range = 'today' | '7' | '30' | 'month'
const RANGES: { key: Range; label: string }[] = [
  { key: 'today', label: 'Today' }, { key: '7', label: 'Last 7 days' }, { key: '30', label: 'Last 30 days' }, { key: 'month', label: 'This month' },
]
const LIGHT = '#c9c5f2' // joined
const DARK = '#3c3591'  // served

function ymd(d: Date) { return d.toISOString().slice(0, 10) }
function addDays(s: string, n: number) { const d = new Date(`${s}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return ymd(d) }

function Tile({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="rounded-lg border border-gray-200 bg-white px-4 py-3">
      <p className="text-xs text-gray-500">{label}</p>
      <p className="mt-0.5 text-2xl font-semibold tabular-nums text-gray-900">{value}</p>
      {note && <p className="text-xs text-gray-500">{note}</p>}
    </div>
  )
}

/** Simple bars with a hover tooltip; two series side by side when `b` is given. */
function Bars({ labels, a, b, aName, bName, height = 160, tip }: {
  labels: string[]; a: number[]; b?: number[]; aName: string; bName?: string; height?: number; tip: (i: number) => string
}) {
  const [hover, setHover] = useState<number | null>(null)
  const max = Math.max(1, ...a, ...(b ?? []))
  const n = labels.length
  const every = n > 16 ? Math.ceil(n / 8) : 1
  return (
    <div className="relative">
      <div className="mb-2 flex gap-4 text-xs text-gray-600">
        <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: b ? LIGHT : DARK }} />{aName}</span>
        {b && bName && <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: DARK }} />{bName}</span>}
      </div>
      <div className="flex items-end gap-[2px] border-b border-gray-200" style={{ height }} onMouseLeave={() => setHover(null)}>
        {labels.map((l, i) => (
          <div key={l + i} className="flex h-full flex-1 items-end justify-center gap-[2px]" onMouseEnter={() => setHover(i)} role="img" aria-label={tip(i)}>
            <div className="w-full max-w-[18px] rounded-t-[4px]" style={{ height: `${(a[i] / max) * 100}%`, background: b ? LIGHT : DARK, minHeight: a[i] ? 2 : 0 }} />
            {b && <div className="w-full max-w-[18px] rounded-t-[4px]" style={{ height: `${(b[i] / max) * 100}%`, background: DARK, minHeight: b[i] ? 2 : 0 }} />}
          </div>
        ))}
      </div>
      <div className="mt-1 flex gap-[2px] text-[10px] text-gray-500">
        {labels.map((l, i) => <span key={l + i} className="flex-1 truncate text-center">{i % every === 0 ? l : ''}</span>)}
      </div>
      {hover != null && (
        <div className="pointer-events-none absolute top-6 rounded-md bg-gray-900 px-2 py-1 text-xs text-white shadow"
          style={{ left: `min(calc(${((hover + 0.5) / n) * 100}% - 40px), calc(100% - 160px))` }}>{tip(hover)}</div>
      )}
    </div>
  )
}

export default function QueueReportsPage() {
  const { ownerId, branchIds } = useUserContext()
  const [branches, setBranches] = useState<{ id: string; name: string }[] | null>(null)
  const [branch, setBranch] = useState<string>('')
  const [range, setRange] = useState<Range>('7')
  const [today, setToday] = useState<string | null>(null)
  const [money, setMoney] = useState({ currency: 'USD', locale: 'en-US', tf: '12h' as '12h' | '24h' })
  const [rep, setRep] = useState<QueueReport | null>(null)
  const [error, setError] = useState<string | null>(null)
  const seq = useRef(0)

  useEffect(() => {
    if (!ownerId) return
    void (async () => {
      const [br, pr] = await Promise.all([
        sb.from('branches').select('id, name').eq('user_id', ownerId).order('name'),
        sb.from('profiles').select('salon_timezone').eq('id', ownerId).maybeSingle(),
      ])
      let list = (br.data ?? []) as { id: string; name: string }[]
      if (branchIds && branchIds.length) list = list.filter((b) => branchIds.includes(b.id))
      setBranches(list)
      if (branchIds && branchIds.length && list[0]) setBranch(list[0].id) // limited to some locations: no "all"
      const tz = (pr.data as { salon_timezone?: string } | null)?.salon_timezone
      let t: string
      try { t = new Intl.DateTimeFormat('en-CA', { timeZone: tz || undefined }).format(new Date()) } catch { t = ymd(new Date()) }
      setToday(t)
    })()
  }, [ownerId, branchIds])

  const span = useMemo(() => {
    if (!today) return null
    if (range === 'today') return { from: today, to: today }
    if (range === 'month') return { from: `${today.slice(0, 8)}01`, to: today }
    return { from: addDays(today, -(Number(range) - 1)), to: today }
  }, [today, range])

  const load = useCallback(async () => {
    if (!span || branches === null) return
    const my = ++seq.current
    setRep(null)
    const { data, error: e } = await sb.rpc('queue_report', { p_branch: branch || null, p_from: span.from, p_to: span.to })
    if (my !== seq.current) return
    if (e) {
      setError(e.message.includes('NOT_ALLOWED') ? 'Queue reports are for supervisors and people who can see sales reports. Ask the owner if you need access.'
        : e.message.includes('does not exist') ? 'Queue reports need the 26 Dec database update (20261226_queue_d.sql).' : queueErrorMessage(e.message))
      return
    }
    const r = data as QueueReport
    setError(null); setRep(r)
    setMoney({ currency: r.format.currency, locale: r.format.locale, tf: r.format.time_format === '24h' ? '24h' : '12h' })
    // the salon's own date (the browser may be in another time zone)
    if (r.today && r.today !== today) setToday(r.today)
  }, [span, branch, branches, today])
  useEffect(() => { void load() }, [load])

  const t = rep?.totals
  const fmt = (n: number) => formatPrice(n, money.currency, money.locale)
  const shortDay = (s: string) => new Intl.DateTimeFormat(money.locale, { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${s}T00:00:00Z`))
  const hours = rep ? rep.hours.filter((h, i, all) => all.slice(0, i + 1).some((x) => x.joined) && all.slice(i).some((x) => x.joined)) : []

  return (
    <div className="mx-auto max-w-6xl space-y-5 p-4 sm:p-6 lg:p-8">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <Link href="/queue" className="mb-1 inline-flex items-center gap-1 text-sm text-gray-500 hover:text-gray-900"><ArrowLeft className="h-4 w-4" /> Queue</Link>
          <h1 className="text-2xl font-semibold text-gray-900">Queue reports</h1>
          <p className="mt-1 text-sm text-gray-500">Walk-ins, waiting times and who served them. Sales come only from checkout.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {branches && branches.length > 0 && (
            <select aria-label="Location" value={branch} onChange={(e) => setBranch(e.target.value)} className="h-9 rounded-md border border-input bg-white px-2 text-sm">
              {!(branchIds && branchIds.length) && <option value="">All locations</option>}
              {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          )}
          <div className="flex rounded-md border border-gray-200 bg-white p-0.5" role="group" aria-label="Period">
            {RANGES.map((r) => (
              <button key={r.key} onClick={() => setRange(r.key)} aria-pressed={range === r.key}
                className={`rounded px-2.5 py-1.5 text-sm ${range === r.key ? 'bg-[#3c3591] text-white' : 'text-gray-700 hover:bg-gray-50'}`}>{r.label}</button>
            ))}
          </div>
        </div>
      </div>

      {error && <p role="alert" className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">{error}</p>}
      {!error && !rep && <PageLoader className="min-h-[30vh]" />}

      {rep && t && (
        <>
          {t.joined === 0 ? (
            <p className="rounded-lg border border-dashed border-gray-300 bg-white p-8 text-center text-sm text-gray-500">No walk-ins in this period yet.</p>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                <Tile label="Walk-ins" value={String(t.joined)} note={`${t.served} served · ${pct(t.served, t.joined)}`} />
                <Tile label="Average wait" value={formatMinutes(t.avg_wait)} note={t.with_wait ? `${pct(t.within_15, t.with_wait)} called within 15 min` : undefined} />
                <Tile label="Average service" value={formatMinutes(t.avg_service)} note={`${t.asked_for_someone} asked for someone`} />
                {rep.money
                  ? <Tile label="Paid at checkout" value={fmt(Number(t.sales ?? 0))} note={`${t.paid} of ${t.served} served customers`} />
                  : <Tile label="Paid at checkout" value={String(t.paid)} note={`of ${t.served} served`} />}
              </div>

              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <Tile label="Didn’t come when called" value={String(t.no_show)} note={pct(t.no_show, t.joined)} />
                <Tile label="Left the queue" value={String(t.left)} note={`${t.removed} removed by the team`} />
                <Tile label="Not served by closing" value={String(t.day_ended)} note="Closed the next day" />
                <Tile label="How they joined" value={`${rep.sources.kiosk ?? 0} / ${rep.sources.online ?? 0} / ${rep.sources.staff ?? 0}`} note="Tablet / link / front desk" />
              </div>

              {rep.days.length > 1 && (
                <section className="rounded-lg border border-gray-200 bg-white p-4">
                  <h2 className="mb-3 text-sm font-semibold text-gray-900">Each day</h2>
                  <Bars labels={rep.days.map((d) => shortDay(d.day))} a={rep.days.map((d) => d.joined)} b={rep.days.map((d) => d.served)} aName="Joined" bName="Served"
                    tip={(i) => `${shortDay(rep.days[i].day)}: ${rep.days[i].joined} joined, ${rep.days[i].served} served${rep.days[i].avg_wait != null ? `, avg wait ${formatMinutes(rep.days[i].avg_wait)}` : ''}`} />
                </section>
              )}

              <section className="rounded-lg border border-gray-200 bg-white p-4">
                <h2 className="mb-3 text-sm font-semibold text-gray-900">Busiest times</h2>
                <Bars labels={hours.map((h) => minutesToTime(h.hour * 60, money.tf).replace(':00', ''))} a={hours.map((h) => h.joined)} aName="Walk-ins joining"
                  tip={(i) => `${minutesToTime(hours[i].hour * 60, money.tf)}: ${hours[i].joined} joined${hours[i].avg_wait != null ? `, avg wait ${formatMinutes(hours[i].avg_wait)}` : ''}`} />
              </section>

              <div className="grid gap-5 lg:grid-cols-[1fr_320px]">
                <section className="overflow-x-auto rounded-lg border border-gray-200 bg-white">
                  <h2 className="px-4 pt-4 text-sm font-semibold text-gray-900">Team</h2>
                  <table className="mt-2 w-full text-sm">
                    <thead><tr className="border-b text-left text-xs text-gray-500">
                      <th className="px-4 py-2 font-medium">Name</th><th className="px-3 py-2 text-right font-medium">Served</th>
                      <th className="px-3 py-2 text-right font-medium">Asked for</th><th className="px-3 py-2 text-right font-medium">Avg service</th>
                      <th className="px-3 py-2 text-right font-medium">Avg wait</th>{rep.money && <th className="px-4 py-2 text-right font-medium">Paid</th>}
                    </tr></thead>
                    <tbody>
                      {rep.staff.map((s) => (
                        <tr key={s.id} className="border-b border-gray-100 last:border-0">
                          <td className="px-4 py-2 font-medium text-gray-900">{s.name}</td><td className="px-3 py-2 text-right tabular-nums">{s.served}</td>
                          <td className="px-3 py-2 text-right tabular-nums">{s.asked_for}</td><td className="px-3 py-2 text-right">{formatMinutes(s.avg_service)}</td>
                          <td className="px-3 py-2 text-right">{formatMinutes(s.avg_wait)}</td>{rep.money && <td className="px-4 py-2 text-right tabular-nums">{fmt(Number(s.sales ?? 0))}</td>}
                        </tr>
                      ))}
                      {rep.staff.length === 0 && <tr><td colSpan={6} className="px-4 py-4 text-center text-gray-500">Nobody served yet.</td></tr>}
                    </tbody>
                  </table>
                </section>
                <section className="rounded-lg border border-gray-200 bg-white p-4">
                  <h2 className="text-sm font-semibold text-gray-900">Most asked-for services</h2>
                  <ul className="mt-2 space-y-1.5 text-sm">
                    {rep.services.map((s) => (
                      <li key={s.id} className="flex justify-between gap-3"><span className="truncate">{s.name}</span><span className="tabular-nums text-gray-600">{s.count}</span></li>
                    ))}
                    {rep.services.length === 0 && <li className="text-gray-500">Nothing served yet.</li>}
                  </ul>
                </section>
              </div>
            </>
          )}
        </>
      )}
    </div>
  )
}
