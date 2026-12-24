'use client'
// Timesheets (a grid of days) and totals per person for a week or month, with a CSV download.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { Download } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { Button } from '@/components/ui/button'
import { PageLoader } from '@/components/brand/BrandLoader'
import { csvBlob, download } from '@/lib/xlsx'
import { apError, hm, STATUS_LABEL, type DayStatus } from '@/lib/ap'
import { useAp, Empty, selCls } from './ApShell'

type TDay = { d: string; basis: boolean; status: DayStatus | null; leave_kind: string | null; worked_min: number; late_min: number; early_min: number; ot_min: number; missing_out: boolean; entries: number }
type Totals = { basis_days: number; present: number; half_day: number; absent: number; leave: number; holiday: number; unmarked: number; late_days: number; late_min: number; early_days: number; worked_min: number; ot_min: number; missing_out: number }
type TStaff = { staff_id: string; name: string; designation: string | null; days: TDay[]; totals: Totals }

const iso = (d: Date) => d.toISOString().slice(0, 10)
function range(p: string, today: string): [string, string] {
  const t = new Date(today + 'T00:00:00Z')
  const dow = (t.getUTCDay() + 6) % 7 // Monday = 0
  const mon = new Date(t); mon.setUTCDate(t.getUTCDate() - dow)
  if (p === 'week') { const e = new Date(mon); e.setUTCDate(mon.getUTCDate() + 6); return [iso(mon), iso(e)] }
  if (p === 'last_week') { const s = new Date(mon); s.setUTCDate(mon.getUTCDate() - 7); const e = new Date(mon); e.setUTCDate(mon.getUTCDate() - 1); return [iso(s), iso(e)] }
  if (p === 'last_month') return [iso(new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() - 1, 1))), iso(new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), 0)))]
  return [iso(new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), 1))), iso(new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)))]
}
const CODE: Record<DayStatus, string> = { present: 'P', late: 'P', half_day: '½', absent: 'A', leave: 'L', holiday: 'H', unmarked: '?' }
const CELL: Record<DayStatus, string> = { present: 'text-emerald-700', late: 'text-emerald-700', half_day: 'text-amber-700', absent: 'text-rose-700', leave: 'text-sky-700', holiday: 'text-gray-600', unmarked: 'text-gray-400' }

export function AttendanceHistory({ branches, onOpenDay }: { branches: { id: string; name: string }[]; onOpenDay: (d: string) => void }) {
  const { ctx } = useAp()
  const mine = ctx.branches
  const shown = mine ? branches.filter((b) => mine.includes(b.id)) : branches
  const [preset, setPreset] = useState('week')
  const [[from, to], setRange] = useState<[string, string]>(() => range('week', ctx.today))
  const [branch, setBranch] = useState(mine && shown[0] ? shown[0].id : '')
  const [view, setView] = useState<'grid' | 'totals'>('grid')
  const [data, setData] = useState<TStaff[] | null>(null)

  const load = useCallback(async () => {
    const { data, error } = await createClient().rpc('att_timesheet', { p_from: from, p_to: to, p_staff: null, p_branch: branch || null })
    if (error) { toast.error(apError(error)); setData([]); return }
    setData((data as { staff: TStaff[] }).staff)
  }, [from, to, branch])
  useEffect(() => { setData(null); void load() }, [load])

  const days = useMemo(() => data?.[0]?.days.map((d) => d.d) ?? [], [data])
  function choose(p: string) { setPreset(p); setRange(range(p, ctx.today)) }
  function exportCsv() {
    if (!data) return
    const rows: (string | number)[][] = [['Person', 'Date', 'Working day', 'Status', 'Leave', 'Worked (h)', 'Late (min)', 'Left early (min)', 'Overtime (min)', 'Missing clock-out']]
    for (const s of data) for (const d of s.days) rows.push([s.name, d.d, d.basis ? 'yes' : 'no', d.status ? STATUS_LABEL[d.status] : '', d.leave_kind ?? '', +(d.worked_min / 60).toFixed(2), d.late_min, d.early_min, d.ot_min, d.missing_out ? 'yes' : ''])
    rows.push([])
    rows.push(['Person', 'Working days', 'Present', 'Half days', 'Absent', 'Leave', 'Holiday', 'Not marked', 'Late days', 'Worked (h)', 'Overtime (h)', 'Missing clock-outs'])
    for (const s of data) { const t = s.totals; rows.push([s.name, t.basis_days, t.present, t.half_day, t.absent, t.leave, t.holiday, t.unmarked, t.late_days, +(t.worked_min / 60).toFixed(2), +(t.ot_min / 60).toFixed(2), t.missing_out]) }
    download(csvBlob(rows), `attendance-${from}-to-${to}.csv`)
  }
  const presetBtn = (p: string, l: string) => (
    <button key={p} type="button" onClick={() => choose(p)} aria-pressed={preset === p} className={`h-8 rounded-md px-3 text-[13px] font-medium ${preset === p ? 'bg-[#1b1a3f] text-white' : 'text-gray-600 hover:bg-gray-100'}`}>{l}</button>
  )

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-1 rounded-lg border border-gray-200 bg-white p-2.5">
        {presetBtn('week', 'This week')}{presetBtn('last_week', 'Last week')}{presetBtn('month', 'This month')}{presetBtn('last_month', 'Last month')}
        <span className="mx-2 h-5 w-px bg-gray-200" />
        <input type="date" aria-label="From" className={selCls} value={from} max={to} onChange={(e) => { setPreset('custom'); setRange([e.target.value, to]) }} />
        <span className="text-sm text-gray-400">to</span>
        <input type="date" aria-label="To" className={selCls} value={to} min={from} onChange={(e) => { setPreset('custom'); setRange([from, e.target.value]) }} />
        {shown.length > 0 && <select aria-label="Location" className={`${selCls} ml-2`} value={branch} onChange={(e) => setBranch(e.target.value)}>{!mine && <option value="">All locations</option>}{shown.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select>}
        <div className="ml-auto flex items-center gap-2">
          <div className="flex rounded-md bg-gray-100 p-0.5">
            {(['grid', 'totals'] as const).map((v) => <button key={v} type="button" aria-pressed={view === v} onClick={() => setView(v)} className={`rounded px-2.5 py-1 text-[13px] font-medium ${view === v ? 'bg-white shadow-sm' : 'text-gray-600'}`}>{v === 'grid' ? 'Days' : 'Totals'}</button>)}
          </div>
          <Button variant="outline" size="sm" className="gap-1.5" disabled={!data?.length} onClick={exportCsv}><Download className="size-4" /> CSV</Button>
        </div>
      </div>

      {!data ? <PageLoader className="min-h-[30vh]" /> : data.length === 0 ? <Empty title="Nothing to show" body="No staff with attendance in these dates." /> : view === 'grid' ? (
        <div className="relative overflow-x-auto rounded-lg border border-gray-200 bg-white">
          <table className="text-xs">
            <thead className="border-b border-gray-200 text-gray-500">
              <tr>
                <th className="sticky left-0 z-10 bg-white px-3 py-2 text-left text-sm font-medium text-gray-700">Person</th>
                {days.map((d) => { const x = new Date(d + 'T00:00:00Z'); return <th key={d} className="min-w-[44px] px-1 py-2 text-center font-medium"><span className="block">{x.toLocaleDateString('en-GB', { weekday: 'narrow', timeZone: 'UTC' })}</span><span className="block text-gray-900">{x.getUTCDate()}</span></th> })}
                <th className="px-3 py-2 text-right text-sm font-medium text-gray-700">Worked</th><th className="px-3 py-2 text-right text-sm font-medium text-gray-700">Overtime</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {data.map((s) => (
                <tr key={s.staff_id}>
                  <td className="sticky left-0 z-10 bg-white px-3 py-2 text-sm font-medium whitespace-nowrap text-gray-900">{s.name}</td>
                  {s.days.map((d) => (
                    <td key={d.d} className={`px-1 py-1 text-center ${!d.basis ? 'bg-gray-50' : ''}`}>
                      <button type="button" onClick={() => onOpenDay(d.d)} className="w-full rounded px-0.5 py-1 hover:bg-gray-100" aria-label={`${s.name}, ${d.d}: ${d.status ? STATUS_LABEL[d.status] : 'nothing recorded'}`}
                        title={[d.status ? STATUS_LABEL[d.status] : '', d.worked_min ? hm(d.worked_min) : '', d.late_min ? `late ${d.late_min}m` : '', d.ot_min ? `overtime ${d.ot_min}m` : '', d.missing_out ? 'missing clock-out' : ''].filter(Boolean).join(' · ')}>
                        <span className={`block font-semibold ${d.status ? CELL[d.status] : 'text-gray-300'} ${d.missing_out ? 'underline decoration-rose-500 decoration-2' : ''}`}>{d.status ? CODE[d.status] : '·'}</span>
                        <span className="block text-[10px] text-gray-500">{d.worked_min ? (d.worked_min / 60).toFixed(1) : ''}{d.late_min ? '·L' : ''}</span>
                      </button>
                    </td>
                  ))}
                  <td className="px-3 py-2 text-right text-sm whitespace-nowrap">{hm(s.totals.worked_min)}</td>
                  <td className="px-3 py-2 text-right text-sm whitespace-nowrap">{s.totals.ot_min ? hm(s.totals.ot_min) : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="border-t border-gray-100 px-3 py-2 text-[11px] text-gray-500">P present · ½ half day · A absent · L leave · H holiday · ? not marked · numbers are hours clocked · ·L late · underlined: missing clock-out · grey: day off. Click a day to open it.</p>
        </div>
      ) : (
        <div className="relative overflow-x-auto rounded-lg border border-gray-200 bg-white">
          <table className="w-full min-w-[900px] text-sm">
            <thead className="border-b border-gray-200 text-left text-gray-600">
              <tr>{['Person', 'Working days', 'Present', 'Half days', 'Absent', 'Leave', 'Holiday', 'Not marked', 'Late', 'Left early', 'Worked', 'Overtime', 'Missing clock-outs'].map((h, i) => <th key={h} className={`px-3 py-2.5 font-medium ${i ? 'text-right' : ''}`}>{h}</th>)}</tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {data.map((s) => { const t = s.totals; return (
                <tr key={s.staff_id}>
                  <td className="px-3 py-2.5 font-medium text-gray-900">{s.name}</td>
                  {[t.basis_days, t.present, t.half_day, t.absent, t.leave, t.holiday, t.unmarked].map((v, i) => <td key={i} className="px-3 py-2.5 text-right">{v || '—'}</td>)}
                  <td className="px-3 py-2.5 text-right">{t.late_days ? `${t.late_days} (${hm(t.late_min)})` : '—'}</td>
                  <td className="px-3 py-2.5 text-right">{t.early_days || '—'}</td>
                  <td className="px-3 py-2.5 text-right">{hm(t.worked_min)}</td>
                  <td className="px-3 py-2.5 text-right">{t.ot_min ? hm(t.ot_min) : '—'}</td>
                  <td className={`px-3 py-2.5 text-right ${t.missing_out ? 'font-medium text-rose-700' : ''}`}>{t.missing_out || '—'}</td>
                </tr>
              ) })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
