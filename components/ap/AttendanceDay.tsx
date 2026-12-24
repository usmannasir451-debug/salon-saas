'use client'
// One day: everyone's hours, punches and status. Today it is the time clock (clock in / out, breaks, mark leave);
// on a past day it shows what happened, and people who may correct records can fix it from here.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { ChevronLeft, ChevronRight, Coffee, LogIn, LogOut, Pencil, AlertTriangle } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { Button } from '@/components/ui/button'
import { StaffAvatar } from '@/components/StaffAvatar'
import { PageLoader } from '@/components/brand/BrandLoader'
import { apError, clockLabel, hm, STATUS_CLS, STATUS_LABEL, timeIn, type DayRow, type DaySheet } from '@/lib/ap'
import { useAp, Empty, selCls } from './ApShell'
import { CorrectionDialog } from './CorrectionDialog'

const addDay = (d: string, n: number) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10) }
const dayTitle = (d: string) => new Date(d + 'T00:00:00Z').toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' })

export function AttendanceDay({ date, setDate, branches }: { date: string; setDate: (d: string) => void; branches: { id: string; name: string }[] }) {
  const { ctx, can } = useAp()
  const mine = ctx.branches
  const shown = mine ? branches.filter((b) => mine.includes(b.id)) : branches
  const [branch, setBranch] = useState<string>(mine && shown[0] ? shown[0].id : '')
  const [sheet, setSheet] = useState<DaySheet | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [fix, setFix] = useState<DayRow | null>(null)
  const tz = ctx.timezone

  const load = useCallback(async () => {
    const { data, error } = await createClient().rpc('att_day', { p_date: date, p_branch: branch || null })
    if (error) { toast.error(apError(error)); return }
    setSheet(data as DaySheet)
  }, [date, branch])
  useEffect(() => { setSheet(null); void load() }, [load])

  const today = sheet?.today ?? ctx.today
  const isToday = date === today, isPast = date < today
  const rows = useMemo(() => sheet?.staff ?? [], [sheet])
  const counts = useMemo(() => ({
    in: rows.filter((r) => r.open_entry && !r.open_entry.on_break).length,
    brk: rows.filter((r) => r.open_entry?.on_break).length,
    waiting: rows.filter((r) => isToday && r.basis && r.active && !r.entries.length && !['leave', 'holiday', 'absent'].includes(r.status ?? '')).length,
    late: rows.filter((r) => r.late_min > 0).length,
    leave: rows.filter((r) => r.status === 'leave').length,
  }), [rows, isToday])

  async function clock(r: DayRow, action: 'in' | 'out' | 'break_start' | 'break_end') {
    let br: string | null = branch || null
    if (action === 'in' && !br && branches.length > 0) br = r.branch_ids?.length === 1 ? r.branch_ids[0] : null
    if (action === 'in' && !br && mine) { toast.error('Choose a location first.'); return }
    setBusy(r.staff_id)
    const { error } = await createClient().rpc('att_clock', { p_staff: r.staff_id, p_action: action, p_branch: br })
    setBusy(null)
    if (error) { toast.error(apError(error)); return }
    toast.success({ in: `${r.name} clocked in`, out: `${r.name} clocked out`, break_start: `${r.name} is on a break`, break_end: `${r.name} is back from break` }[action])
    void load()
  }
  async function mark(ids: string[], v: string) {
    const status = v === '' ? null : v.startsWith('leave_') ? 'leave' : v
    const kind = v.startsWith('leave_') ? v.slice(6) : null
    const { error } = await createClient().rpc('att_mark', { p_staff: ids, p_date: date, p_status: status, p_leave_kind: kind })
    if (error) { toast.error(apError(error)); return }
    void load()
  }

  const unmarkedToday = rows.filter((r) => isToday && r.basis && r.active && !r.status && !r.entries.length)
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="icon" aria-label="Previous day" onClick={() => setDate(addDay(date, -1))}><ChevronLeft className="size-4" /></Button>
        <input type="date" aria-label="Day" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} className={selCls} />
        <Button variant="outline" size="icon" aria-label="Next day" onClick={() => setDate(addDay(date, 1))}><ChevronRight className="size-4" /></Button>
        {!isToday && <Button variant="ghost" size="sm" onClick={() => setDate(today)}>Today</Button>}
        {shown.length > 0 && (
          <select aria-label="Location" className={selCls} value={branch} onChange={(e) => setBranch(e.target.value)}>
            {!mine && <option value="">All locations</option>}
            {shown.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        )}
        <span className="ml-auto text-sm font-medium text-gray-700">{dayTitle(date)}{isToday && ' · today'}</span>
      </div>

      {sheet && (sheet.missing_clock_outs > 0 || (sheet.pending_corrections > 0 && can('attendance_approve'))) && (
        <div className="flex flex-wrap gap-x-6 gap-y-1 rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5 text-sm text-amber-900">
          {sheet.missing_clock_outs > 0 && <span className="flex items-center gap-1.5"><AlertTriangle className="size-4" />{sheet.missing_clock_outs} clock-out{sheet.missing_clock_outs === 1 ? '' : 's'} missing from earlier days — open that day and correct it.</span>}
          {sheet.pending_corrections > 0 && can('attendance_approve') && <span>{sheet.pending_corrections} correction{sheet.pending_corrections === 1 ? '' : 's'} waiting for approval.</span>}
        </div>
      )}

      {isToday && sheet && (
        <div className="flex flex-wrap items-center gap-x-8 gap-y-2 text-sm">
          <p><span className="text-gray-500">In now</span> <span className="ml-1 font-semibold text-gray-900">{counts.in}</span></p>
          <p><span className="text-gray-500">On break</span> <span className="ml-1 font-semibold text-gray-900">{counts.brk}</span></p>
          <p><span className="text-gray-500">Not in yet</span> <span className="ml-1 font-semibold text-gray-900">{counts.waiting}</span></p>
          <p><span className="text-gray-500">Late</span> <span className="ml-1 font-semibold text-gray-900">{counts.late}</span></p>
          <p><span className="text-gray-500">On leave</span> <span className="ml-1 font-semibold text-gray-900">{counts.leave}</span></p>
          {can('attendance_mark') && unmarkedToday.length > 0 && (
            <Button size="sm" variant="outline" className="ml-auto" onClick={() => mark(unmarkedToday.map((r) => r.staff_id), 'present')}>Mark the {unmarkedToday.length} not marked as present</Button>
          )}
        </div>
      )}

      {!sheet ? <PageLoader className="min-h-[30vh]" /> : rows.length === 0 ? <Empty title="No staff here" body="Add staff in Team → Staff, or pick another location." /> : (
        <div className="relative overflow-x-auto rounded-lg border border-gray-200 bg-white">
          <table className="w-full min-w-[900px] text-sm">
            <thead className="border-b border-gray-200 text-left text-gray-600">
              <tr><th className="px-4 py-2.5 font-medium">Person</th><th className="px-4 py-2.5 font-medium">Hours</th><th className="px-4 py-2.5 font-medium">Status</th>
                <th className="px-4 py-2.5 font-medium">Clocked</th><th className="px-4 py-2.5 text-right font-medium">Worked</th><th className="px-4 py-2.5 font-medium">Notes</th><th className="px-4 py-2.5"><span className="sr-only">Actions</span></th></tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {rows.map((r) => {
                const st = r.status ?? (r.unmarked ? 'unmarked' : null)
                const open = r.open_entry && r.entries.some((e) => e.id === r.open_entry?.id) ? r.open_entry : null
                return (
                  <tr key={r.staff_id} className={!r.active ? 'opacity-60' : ''}>
                    <td className="px-4 py-3"><div className="flex items-center gap-2.5"><StaffAvatar name={r.name} photo={r.photo_url} size={30} />
                      <div><p className="font-medium text-gray-900">{r.name}</p>{r.designation && <p className="text-xs text-gray-500">{r.designation}</p>}</div></div></td>
                    <td className="px-4 py-3 whitespace-nowrap text-gray-700">{!r.basis ? <span className="text-gray-400">Day off</span> : r.ws !== null ? `${clockLabel(r.ws)} – ${clockLabel(r.we)}` : <span className="text-gray-500">{hm(r.sched_min)} day</span>}</td>
                    <td className="px-4 py-3">
                      {st ? <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_CLS[st]}`}>{STATUS_LABEL[st]}{st === 'leave' && r.leave_kind ? ` · ${r.leave_kind}` : ''}</span> : <span className="text-gray-400">—</span>}
                      {open && <span className={`ml-1.5 rounded-full px-2 py-0.5 text-xs font-medium ${open.on_break ? 'bg-violet-50 text-violet-700' : 'bg-emerald-600 text-white'}`}>{open.on_break ? 'On break' : 'In'}</span>}
                    </td>
                    <td className="px-4 py-3 text-gray-700">
                      {r.entries.length === 0 ? <span className="text-gray-400">—</span> : r.entries.map((e) => (
                        <span key={e.id} className="block whitespace-nowrap">{timeIn(e.clock_in, tz)} – {e.clock_out ? timeIn(e.clock_out, tz) : <span className={r.missing_out ? 'font-medium text-rose-700' : 'text-gray-500'}>{r.missing_out ? 'no clock-out' : 'now'}</span>}
                          {e.break_minutes > 0 && <span className="text-xs text-gray-500"> · {e.break_minutes}m break</span>}{e.source === 'correction' && <span className="text-xs text-gray-400"> · corrected</span>}</span>
                      ))}
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap text-gray-900">{r.worked_min ? hm(r.worked_min) : '—'}</td>
                    <td className="px-4 py-3 text-xs">
                      <div className="flex flex-wrap gap-1">
                        {r.late_min > 0 && <span className="rounded bg-amber-50 px-1.5 py-0.5 text-amber-800">Late {hm(r.late_min)}</span>}
                        {r.early_min > 0 && <span className="rounded bg-amber-50 px-1.5 py-0.5 text-amber-800">Left {hm(r.early_min)} early</span>}
                        {r.ot_min > 0 && <span className="rounded bg-sky-50 px-1.5 py-0.5 text-sky-700">Overtime {hm(r.ot_min)}</span>}
                        {r.missing_out && <span className="rounded bg-rose-50 px-1.5 py-0.5 text-rose-700">Missing clock-out</span>}
                        {r.locked && <span className="rounded bg-gray-100 px-1.5 py-0.5 text-gray-600">Pay approved</span>}
                        {r.note && <span className="text-gray-500">{r.note}</span>}
                      </div>
                    </td>
                    <td className="px-3 py-2.5">
                      <div className="flex items-center justify-end gap-1.5">
                        {isToday && can('attendance_mark') && r.active && (open ? (
                          <>
                            <Button size="sm" variant="outline" className="h-8 gap-1" disabled={busy === r.staff_id} onClick={() => clock(r, open.on_break ? 'break_end' : 'break_start')}><Coffee className="size-3.5" />{open.on_break ? 'End break' : 'Break'}</Button>
                            <Button size="sm" className="h-8 gap-1" disabled={busy === r.staff_id} onClick={() => clock(r, 'out')}><LogOut className="size-3.5" />Clock out</Button>
                          </>
                        ) : !r.open_entry && (
                          <Button size="sm" className="h-8 gap-1" disabled={busy === r.staff_id || r.locked} onClick={() => clock(r, 'in')}><LogIn className="size-3.5" />Clock in</Button>
                        ))}
                        {!isToday && r.open_entry && r.open_entry.id && can('attendance_mark') && r.entries.some((e) => e.id === r.open_entry?.id) && (
                          <Button size="sm" variant="outline" className="h-8 gap-1" disabled={busy === r.staff_id} onClick={() => clock(r, 'out')}><LogOut className="size-3.5" />Clock out now</Button>
                        )}
                        {!isPast && can('attendance_mark') && !r.locked && (
                          <select aria-label={`Status for ${r.name}`} className={`${selCls} h-8 text-[13px]`} value=""
                            onChange={(e) => { if (e.target.value !== '-') void mark([r.staff_id], e.target.value) }}>
                            <option value="" disabled>Mark…</option>
                            <option value="present">Present</option><option value="half_day">Half day</option><option value="absent">Absent</option>
                            <option value="leave">Leave</option><option value="leave_paid">Leave — paid</option><option value="leave_unpaid">Leave — unpaid</option>
                            <option value="holiday">Holiday</option>{r.status && <option value="">Clear status</option>}
                          </select>
                        )}
                        {(isPast || isToday) && can('attendance_edit') && !r.locked && (
                          <Button size="sm" variant="ghost" className="h-8 gap-1" onClick={() => setFix(r)} aria-label={`Correct ${r.name}`}><Pencil className="size-3.5" />Correct</Button>
                        )}
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
      {isPast && !can('attendance_edit') && <p className="text-xs text-gray-500">Past days can only be changed with a correction, by people allowed to correct records.</p>}
      {fix && <CorrectionDialog row={fix} date={date} tz={tz} branchId={branch || null} branches={shown} onClose={() => setFix(null)} onDone={() => { setFix(null); void load() }} />}
    </div>
  )
}
