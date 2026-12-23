'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { createClient } from '@/lib/supabase/client'
import { findConflicts, conflictMessage } from '@/lib/appointments'
import { eligibilityError } from '@/lib/staff-services'
import { useUserContext } from '@/components/RoleContext'
import { canCreate, canDelete, canEdit } from '@/lib/roles'
import { formatTime } from '@/lib/booking'
import { statusPatch } from '@/lib/appointment-status'
import type { AppointmentStatus } from '@/lib/types'
import { useCurrency } from '@/hooks/useCurrency'
import {
  DAY_MIN, SNAP_MIN, apptDuration, gridRange, isoAddDays, isoWeekday, layoutLanes, monthDays, nowInZone,
  outsideWindows, overlappingIds, snap, timingSegments, toMin, toTime, weekStart,
} from '@/lib/calendar'
import { Button } from '@/components/ui/button'
import { WaitlistPanel, covers, useWaitlist } from '@/components/calendar/WaitlistPanel'
import { ApptDetailDialog, BlockDetailDialog, BlockTimeDialog, WorkingHoursDialog } from '@/components/calendar/CalendarDialogs'
import {
  HATCH, apptServices, serviceNames, serviceColor, primaryServiceId,
  type BizHours, type BlockedTime, type CalAppt, type CalBranch, type CalStaff, type StaffHours,
} from '@/components/calendar/types'
import { Ban, Check, ChevronLeft, ChevronRight, Clock3, Globe, ListOrdered, Loader2, Plus, RefreshCw } from 'lucide-react'
import { StaffAvatar } from '@/components/StaffAvatar'
import { calendarWindows, fromRow, sessionsOf } from '@/lib/hours'
import { useConfirm } from '@/components/ConfirmProvider'

// ─── Layout constants ────────────────────────────────────────────────────────
const PX_PER_MIN = 1.6        // 96px per hour, 24px per 15 min
const MIN_BLOCK_PX = 22
const DRAG_THRESHOLD = 4
type View = 'day' | 'week' | 'month'

type Column = {
  key: string
  title: string
  subtitle?: string
  date: string
  staffId: string | null
  droppable: boolean
  windows: { start: number; end: number }[]
  blocks: BlockedTime[]
  appts: CalAppt[]
  isToday: boolean
}

type DragState = { id: string; mode: 'move' | 'resize'; col: string; start: number; dur: number }

const APPT_SELECT =
  // * = every column, so newer ones (group_id) come along when the database has them
  '*, services(id, name, price, duration, processing_minutes, finishing_minutes, buffer_before, buffer_after), appointment_services(services(id, name, price, duration, processing_minutes, finishing_minutes, buffer_before, buffer_after))'

const selectCls = 'h-9 rounded-[10px] border border-input bg-card px-2.5 text-sm shadow-[0_1px_2px_rgb(23_22_58/0.04)] outline-none hover:border-[#c9c7da] focus-visible:ring-4 focus-visible:ring-[#6a5fc9]/15'

function readPref<T extends string>(key: string, allowed: readonly T[]): T | null {
  try { const v = localStorage.getItem(key) as T | null; return v && allowed.includes(v) ? v : null } catch { return null }
}
function writePref(key: string, v: string) { try { localStorage.setItem(key, v) } catch { /* private mode */ } }

export default function CalendarPage() {
  const askConfirm = useConfirm()
  const router = useRouter()
  const { role, ownerId, staffId: myStaffId, isOwner, branchIds } = useUserContext()
  const staffRole = role === 'staff' && !!myStaffId
  const mayEdit = canEdit(role)
  const mayCreate = canCreate(role)
  const mayDelete = canDelete(role)
  const { formatAmount } = useCurrency()

  // settings
  const [tz, setTz] = useState('UTC')
  const [timeFormat, setTimeFormat] = useState<'12h' | '24h'>('12h')
  const [weekStartsOn, setWeekStartsOn] = useState(1)
  const [locale, setLocale] = useState('en-US')

  // view state
  const [view, setView] = useState<View>('week')
  const [date, setDate] = useState(() => nowInZone('UTC').date)
  const [branchFilter, setBranchFilter] = useState('')
  const [staffFilter, setStaffFilter] = useState('')
  const [hideCancelled, setHideCancelled] = useState(true)

  // data
  const [appts, setAppts] = useState<CalAppt[]>([])
  const [staff, setStaff] = useState<CalStaff[]>([])
  // Waitlist
  const { entries: waitlist, reload: reloadWaitlist } = useWaitlist(ownerId)
  const [waitlistOpen, setWaitlistOpen] = useState(false)
  const [svcList, setSvcList] = useState<{ id: string; name: string }[]>([])
  useEffect(() => {
    if (!ownerId) return
    createClient().from('services').select('id, name').eq('user_id', ownerId).order('name').then(({ data }) => setSvcList(data ?? []))
    if (new URLSearchParams(window.location.search).get('waitlist')) setWaitlistOpen(true)
  }, [ownerId])
  const [branches, setBranches] = useState<CalBranch[]>([])
  const [bizHours, setBizHours] = useState<BizHours[]>([])
  const [staffHours, setStaffHours] = useState<StaffHours[]>([])
  const [blocks, setBlocks] = useState<BlockedTime[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [settingsLoaded, setSettingsLoaded] = useState(false)

  // dialogs
  const [selected, setSelected] = useState<CalAppt | null>(null)
  const [selectedBlock, setSelectedBlock] = useState<BlockedTime | null>(null)
  const [blockDialog, setBlockDialog] = useState<{ date: string; staffId: string | null; start?: string; branchId?: string | null } | null>(null)
  const [hoursOpen, setHoursOpen] = useState(false)
  const [busy, setBusy] = useState(false)

  // pointer interaction
  const [drag, setDrag] = useState<DragState | null>(null)
  const dragRef = useRef<(DragState & { startX: number; startY: number; origStart: number; origDur: number; origCol: string; moved: boolean }) | null>(null)
  const suppressClick = useRef(false)
  const [hover, setHover] = useState<{ col: string; min: number } | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const [nowTick, setNowTick] = useState(0)

  // ── settings (once) ──
  useEffect(() => {
    if (!ownerId) return
    const supabase = createClient()
    supabase.from('profiles').select('salon_timezone, time_format, week_starts_on, locale').eq('id', ownerId).single()
      .then(({ data }) => {
        const zone = data?.salon_timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
        setTz(zone)
        setTimeFormat(data?.time_format === '24h' ? '24h' : '12h')
        setWeekStartsOn(typeof data?.week_starts_on === 'number' ? data.week_starts_on : 1)
        setLocale(data?.locale || 'en-US')
        const linked = new URLSearchParams(window.location.search).get('date')
        const linkedOk = !!linked && /^\d{4}-\d{2}-\d{2}$/.test(linked) && !Number.isNaN(Date.parse(linked))
        setDate(linkedOk ? linked! : nowInZone(zone).date)
        const saved = readPref('sf.calendar.view', ['day', 'week', 'month'] as const)
        setView(linkedOk ? 'day' : saved ?? (window.innerWidth < 768 ? 'day' : 'week'))
        const hide = readPref('sf.calendar.hideCancelled', ['0', '1'] as const)
        if (hide) setHideCancelled(hide === '1')
        setSettingsLoaded(true)
      })
  }, [ownerId])

  // ── visible range ──
  const range = useMemo(() => {
    if (view === 'day') return { from: date, to: date, days: [date] }
    if (view === 'week') {
      const s = weekStart(date, weekStartsOn)
      const days = Array.from({ length: 7 }, (_, i) => isoAddDays(s, i))
      return { from: days[0], to: days[6], days }
    }
    const days = monthDays(date, weekStartsOn)
    return { from: days[0], to: days[days.length - 1], days }
  }, [view, date, weekStartsOn])

  const loadData = useCallback(async (quiet = false) => {
    if (!ownerId || !settingsLoaded) return
    if (!quiet) setLoading(true)
    const supabase = createClient()
    let apptQ = supabase.from('appointments').select(APPT_SELECT)
      .eq('user_id', ownerId).gte('appointment_date', range.from).lte('appointment_date', range.to)
      .order('appointment_time')
    if (staffRole) apptQ = apptQ.eq('staff_id', myStaffId!)
    const [a, s, b, h, sh, bt] = await Promise.all([
      apptQ,
      supabase.from('staff').select('*').eq('user_id', ownerId).order('name'),
      supabase.from('branches').select('id, name').eq('user_id', ownerId).order('name'),
      supabase.from('business_hours').select('*').eq('owner_id', ownerId),
      supabase.from('staff_hours').select('staff_id, weekday, starts, ends').eq('owner_id', ownerId),
      supabase.from('blocked_times').select('id, staff_id, branch_id, block_date, starts, ends, reason')
        .eq('owner_id', ownerId).gte('block_date', range.from).lte('block_date', range.to),
    ])
    const err = a.error ?? bt.error ?? sh.error
    if (err) {
      setLoadError(/duration_override|blocked_times|staff_hours/.test(err.message)
        ? 'The calendar update has not been installed in the database yet (run 20261129c_calendar.sql in Supabase).'
        : err.message)
    } else setLoadError(null)
    setAppts((a.data as unknown as CalAppt[]) ?? [])
    setStaff(((s.data ?? []).filter((x: { provides_services?: boolean | null }) => x.provides_services !== false)) as CalStaff[])
    setBranches(((b.data as CalBranch[]) ?? []).filter(x => !branchIds?.length || branchIds.includes(x.id)))
    setBizHours((h.data as BizHours[]) ?? [])
    setStaffHours((sh.data as StaffHours[]) ?? [])
    setBlocks((bt.data as BlockedTime[]) ?? [])
    setLoading(false)
  }, [ownerId, settingsLoaded, range.from, range.to, staffRole, myStaffId, branchIds])

  useEffect(() => { void loadData() }, [loadData])

  // refresh when the tab comes back into focus (e.g. new online bookings) and tick the "now" line
  useEffect(() => {
    const onVis = () => { if (document.visibilityState === 'visible' && !dragRef.current) void loadData(true) }
    document.addEventListener('visibilitychange', onVis)
    const t = setInterval(() => setNowTick((n) => n + 1), 60_000)
    return () => { document.removeEventListener('visibilitychange', onVis); clearInterval(t) }
  }, [loadData])

  // ── derived ──
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const now = useMemo(() => nowInZone(tz), [tz, nowTick])
  const staffName = useCallback((id: string | null) => staff.find((s) => s.id === id)?.name, [staff])
  const branchName = useCallback((id: string | null) => (branches.length > 1 ? branches.find((b) => b.id === id)?.name : undefined), [branches])

  const visibleAppts = useMemo(() => appts.filter((a) =>
    (!hideCancelled || (a.status !== 'cancelled' && a.status !== 'no_show')) &&
    (!branchFilter || !a.branch_id || a.branch_id === branchFilter) &&
    (!staffFilter || view === 'day' || a.staff_id === staffFilter),
  ), [appts, hideCancelled, branchFilter, staffFilter, view])

  const visibleBlocks = useMemo(() => blocks.filter((b) => !branchFilter || !b.branch_id || b.branch_id === branchFilter), [blocks, branchFilter])

  // open hours shown on a calendar day: that day's sessions, plus the night before's after-midnight part (27 Dec)
  const businessWindows = useCallback((iso: string) => {
    const useBranch = !!branchFilter && bizHours.some((h) => h.branch_id === branchFilter)
    const day = (wd: number) => {
      const h = bizHours.find((x) => x.weekday === wd && (useBranch ? x.branch_id === branchFilter : x.branch_id === null))
      return h ? sessionsOf(fromRow(wd, h)) : []
    }
    const wd = isoWeekday(iso)
    return calendarWindows(day(wd), day((wd + 6) % 7))
  }, [bizHours, branchFilter])

  const staffWindows = useCallback((sid: string, iso: string) => {
    const own = staffHours.filter((h) => h.staff_id === sid)
    if (!own.length) return businessWindows(iso)
    const day = (wd: number) => own.filter((h) => h.weekday === wd).map((h) => {
      const s = toMin(h.starts); let e = toMin(h.ends); if (e <= s) e += 1440
      return { s, e }
    })
    const wd = isoWeekday(iso)
    return calendarWindows(day(wd), day((wd + 6) % 7))
  }, [staffHours, businessWindows])

  const columns: Column[] = useMemo(() => {
    if (view === 'month') return []
    if (view === 'week') {
      const sid = staffRole ? myStaffId! : staffFilter || null
      return range.days.map((d) => ({
        key: d,
        title: new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' }).format(new Date(`${d}T00:00:00Z`)),
        subtitle: String(Number(d.slice(8))),
        date: d,
        staffId: sid,
        droppable: true,
        windows: sid ? staffWindows(sid, d) : businessWindows(d),
        blocks: visibleBlocks.filter((b) => b.block_date === d && (b.staff_id === null || (sid && b.staff_id === sid))),
        appts: visibleAppts.filter((a) => a.appointment_date === d),
        isToday: d === now.date,
      }))
    }
    // day view: one column per team member
    const dayAppts = visibleAppts.filter((a) => a.appointment_date === date)
    const withAppts = new Set(dayAppts.map((a) => a.staff_id).filter(Boolean) as string[])
    let people = staff.filter((s) => s.is_active !== false || withAppts.has(s.id))
    if (staffRole) people = people.filter((s) => s.id === myStaffId)
    else if (staffFilter) people = people.filter((s) => s.id === staffFilter)
    const cols: Column[] = people.map((s) => ({
      key: s.id,
      title: s.name,
      subtitle: s.is_active === false ? 'Inactive' : undefined,
      date,
      staffId: s.id,
      droppable: s.is_active !== false,
      windows: staffWindows(s.id, date),
      blocks: visibleBlocks.filter((b) => b.block_date === date && (b.staff_id === null || b.staff_id === s.id)),
      appts: dayAppts.filter((a) => a.staff_id === s.id),
      isToday: date === now.date,
    }))
    const known = new Set(people.map((p) => p.id))
    const orphans = dayAppts.filter((a) => !a.staff_id || (!known.has(a.staff_id) && !staffFilter && !staffRole))
    if (orphans.length || !cols.length) {
      cols.push({
        key: 'unassigned', title: cols.length ? 'Unassigned' : 'Appointments', date, staffId: null, droppable: false,
        windows: businessWindows(date), blocks: visibleBlocks.filter((b) => b.block_date === date && b.staff_id === null),
        appts: cols.length ? orphans : dayAppts, isToday: date === now.date,
      })
    }
    return cols
  }, [view, range.days, staffRole, myStaffId, staffFilter, staffWindows, businessWindows, visibleBlocks, visibleAppts, now.date, date, staff, locale])

  const grid = useMemo(() => {
    const spans: { start: number; end: number }[] = []
    for (const c of columns) {
      spans.push(...c.windows)
      for (const a of c.appts) { const s = toMin(a.appointment_time); spans.push({ start: s, end: s + apptDuration(a) }) }
      for (const b of c.blocks) { const s = toMin(b.starts), e = toMin(b.ends); if (e - s < 20 * 60) spans.push({ start: s, end: e }) }
    }
    if (columns.some((c) => c.isToday)) spans.push({ start: now.minutes, end: now.minutes + 30 })
    return gridRange(spans)
  }, [columns, now.minutes])

  // scroll to "now" (or opening time) when the view changes
  useEffect(() => {
    const el = scrollRef.current
    if (!el || loading) return
    const target = columns.some((c) => c.isToday) ? now.minutes - 60 : grid.start
    el.scrollTop = Math.max(0, (target - grid.start) * PX_PER_MIN)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, date, loading])

  // ── navigation ──
  function shift(dir: -1 | 1) {
    if (view === 'day') setDate((d) => isoAddDays(d, dir))
    else if (view === 'week') setDate((d) => isoAddDays(d, 7 * dir))
    else setDate((d) => {
      const [y, m] = d.split('-').map(Number)
      const dt = new Date(Date.UTC(y, m - 1 + dir, 1))
      return dt.toISOString().slice(0, 10)
    })
  }
  function changeView(v: View) { setView(v); writePref('sf.calendar.view', v) }
  const fmtDate = useCallback((iso: string, opts: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(locale, { ...opts, timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`)), [locale])
  const dateLabel = useCallback((iso: string) => fmtDate(iso, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }), [fmtDate])

  const heading = view === 'day'
    ? fmtDate(date, { weekday: 'long', day: 'numeric', month: 'long' })
    : view === 'week'
      ? `${fmtDate(range.from, { day: 'numeric', month: 'short' })} – ${fmtDate(range.to, { day: 'numeric', month: 'short', year: 'numeric' })}`
      : fmtDate(date, { month: 'long', year: 'numeric' })

  // ── pointer: drag to move / resize ──
  const colFor = (key: string) => columns.find((c) => c.key === key)

  function minuteAt(e: { clientY: number }, el: HTMLElement) {
    const rect = el.getBoundingClientRect()
    return grid.start + (e.clientY - rect.top) / PX_PER_MIN
  }

  function onApptPointerDown(e: React.PointerEvent, a: CalAppt, col: Column, mode: 'move' | 'resize') {
    if (e.button !== 0 || e.pointerType === 'touch' || !mayEdit) return
    if (a.status === 'completed' || a.payment_status === 'paid') return
    if (mode === 'move' && !col.droppable) return
    e.stopPropagation()
    const start = toMin(a.appointment_time)
    const dur = apptDuration(a)
    dragRef.current = { id: a.id, mode, col: col.key, start, dur, startX: e.clientX, startY: e.clientY, origStart: start, origDur: dur, origCol: col.key, moved: false }
    window.addEventListener('pointermove', onWindowMove)
    window.addEventListener('pointerup', onWindowUp, { once: true })
    window.addEventListener('pointercancel', onWindowCancel, { once: true })
  }

  function onWindowMove(ev: PointerEvent) {
    const d = dragRef.current
    if (!d) return
    const dx = ev.clientX - d.startX, dy = ev.clientY - d.startY
    if (!d.moved && Math.abs(dx) < DRAG_THRESHOLD && Math.abs(dy) < DRAG_THRESHOLD) return
    d.moved = true
    setHover(null)
    const delta = snap(dy / PX_PER_MIN)
    if (d.mode === 'move') {
      d.start = Math.max(0, Math.min(DAY_MIN - d.dur, d.origStart + delta))
      const el = (document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null)?.closest<HTMLElement>('[data-col]')
      if (el?.dataset.drop === '1' && el.dataset.col) d.col = el.dataset.col
    } else {
      d.dur = Math.max(SNAP_MIN, Math.min(DAY_MIN - d.origStart, snap(d.origDur + dy / PX_PER_MIN)))
    }
    setDrag({ id: d.id, mode: d.mode, col: d.col, start: d.start, dur: d.dur })
  }

  function cleanupDrag() {
    window.removeEventListener('pointermove', onWindowMove)
    window.removeEventListener('pointerup', onWindowUp)
    window.removeEventListener('pointercancel', onWindowCancel)
  }
  function onWindowCancel() { cleanupDrag(); dragRef.current = null; setDrag(null) }

  function onWindowUp() {
    cleanupDrag()
    const d = dragRef.current
    dragRef.current = null
    if (!d || !d.moved) { setDrag(null); return }
    suppressClick.current = true
    setTimeout(() => { suppressClick.current = false }, 0)
    void commitDrag(d)
  }

  async function commitDrag(d: DragState & { origStart: number; origDur: number; origCol: string }) {
    const a = appts.find((x) => x.id === d.id)
    const target = colFor(d.col)
    if (!a || !target) { setDrag(null); return }
    const before = { ...a }
    let patch: Partial<CalAppt>
    if (d.mode === 'resize') {
      if (d.dur === d.origDur) { setDrag(null); return }
      patch = { duration_override: d.dur }
    } else {
      if (d.start === d.origStart && d.col === d.origCol) { setDrag(null); return }
      patch = {
        appointment_time: `${toTime(d.start)}:00`,
        appointment_date: target.date,
        ...(view === 'day' ? { staff_id: target.staffId } : {}),
      }
    }
    const next = { ...a, ...patch }
    const supabase = createClient()

    if (next.staff_id && a.status !== 'cancelled' && a.status !== 'no_show') {
      const conflicts = await findConflicts(supabase, {
        staffId: next.staff_id, date: next.appointment_date, time: next.appointment_time.slice(0, 5),
        durationMin: d.mode === 'resize' ? d.dur : apptDuration(next), excludeId: a.id,
        serviceIds: apptServices(next).map((x) => x.id),
      })
      if (conflicts.length && !(await askConfirm({ title: 'Double booking', body: <div className="whitespace-pre-line">{conflictMessage(staffName(next.staff_id), conflicts)}</div>, confirmLabel: 'Move anyway' }))) { setDrag(null); return }
    }

    setAppts((list) => list.map((x) => (x.id === a.id ? next : x)))
    setDrag(null)
    const { error } = await supabase.from('appointments').update(patch).eq('id', a.id)
    if (error) {
      setAppts((list) => list.map((x) => (x.id === a.id ? before : x)))
      toast.error(eligibilityError(error.message, error.details) ?? `Couldn't save: ${error.message}`)
      return
    }
    const undoPatch: Partial<CalAppt> = d.mode === 'resize'
      ? { duration_override: before.duration_override }
      : { appointment_time: before.appointment_time, appointment_date: before.appointment_date, staff_id: before.staff_id }
    const msg = d.mode === 'resize'
      ? `${a.client_name}: now ${d.dur} min`
      : `${a.client_name} moved to ${fmtDate(next.appointment_date, { weekday: 'short' })} ${formatTime(toTime(d.start), timeFormat)}${view === 'day' && next.staff_id !== before.staff_id ? ` with ${staffName(next.staff_id) ?? 'staff'}` : ''}`
    toast.success(msg, {
      action: {
        label: 'Undo',
        onClick: async () => {
          const { error: e2 } = await createClient().from('appointments').update(undoPatch).eq('id', a.id)
          if (e2) { toast.error(e2.message); return }
          setAppts((list) => list.map((x) => (x.id === a.id ? { ...x, ...undoPatch } : x)))
        },
      },
    })
  }

  // ── empty slot: hover + click to book ──
  function onColumnMove(e: React.PointerEvent<HTMLDivElement>, col: Column) {
    if (dragRef.current || e.pointerType === 'touch' || !mayCreate) return
    const m = Math.floor(minuteAt(e, e.currentTarget) / SNAP_MIN) * SNAP_MIN
    if (!hover || hover.col !== col.key || hover.min !== m) setHover({ col: col.key, min: m })
  }
  function onColumnClick(e: React.MouseEvent<HTMLDivElement>, col: Column) {
    if (suppressClick.current || !mayCreate) return
    const m = Math.floor(minuteAt(e, e.currentTarget) / SNAP_MIN) * SNAP_MIN
    const q = new URLSearchParams({ new: '1', date: col.date, time: toTime(m) })
    const sid = col.staffId ?? (staffRole ? myStaffId : null)
    if (sid) q.set('staff', sid)
    if (branchFilter) q.set('branch', branchFilter)
    router.push(`/appointments?${q.toString()}`)
  }

  // ── detail actions ──
  async function setStatus(status: AppointmentStatus) {
    if (!selected) return
    const was = selected.status
    setBusy(true)
    const { error } = await createClient().from('appointments').update(statusPatch(status)).eq('id', selected.id)
    setBusy(false)
    if (error) { toast.error(error.message); return }
    setAppts((list) => list.map((x) => (x.id === selected.id ? { ...x, status } : x)))
    toast.success(status === 'confirmed' ? (was === 'pending' ? 'Confirmed' : 'Back to confirmed') : status === 'cancelled' ? 'Cancelled' : status === 'no_show' ? 'Marked as no-show'
      : status === 'arrived' ? 'Checked in — waiting' : status === 'in_service' ? 'Service started' : 'Restored')
    if (status === 'cancelled' || status === 'no_show') {
      const n = (waitlist ?? []).filter((e) => covers(e, selected.appointment_date)).length
      if (n) toast.message(`${n} ${n === 1 ? 'person is' : 'people are'} on the waitlist for this day`, { action: { label: 'See waitlist', onClick: () => setWaitlistOpen(true) } })
    }
    if (status === 'confirmed' && was === 'pending') {
      fetch('/api/appointments/confirmed', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: selected.id }) })
        .then((r) => r.json()).then((r) => { if (r?.emailed) toast.message('Confirmation emailed to the client') }).catch(() => {})
    }
    setSelected(null)
  }

  function checkIn() {
    if (!selected) return
    const svcIds = (selected.appointment_services ?? []).map((x) => x.services?.id).filter(Boolean) as string[]
    const prefill = {
      client_name: selected.client_name,
      client_phone: selected.client_phone ?? '',
      staff_id: selected.staff_id ?? '',
      branch_id: selected.branch_id ?? '',
      service_ids: svcIds.length ? svcIds : selected.service_id ? [selected.service_id] : [],
      appointment_id: selected.id,
    }
    try { localStorage.setItem('walkin_prefill', JSON.stringify(prefill)) } catch { /* ignore */ }
    router.push('/walkin')
  }

  async function removeAppt() {
    if (!selected || !(await askConfirm({ title: `Delete ${selected.client_name}’s appointment?`, body: 'This can’t be undone.', confirmLabel: 'Delete', danger: true }))) return
    setBusy(true)
    const supabase = createClient()
    await supabase.from('appointment_services').delete().eq('appointment_id', selected.id)
    const { error } = await supabase.from('appointments').delete().eq('id', selected.id)
    setBusy(false)
    if (error) { toast.error(error.message); return }
    supabase.from('audit_log').insert({
      user_id: ownerId, actor_role: role, action: 'delete_appointment', entity_type: 'appointment', entity_id: selected.id,
      details: { client: selected.client_name, source: 'calendar' },
    }).then(() => {})
    setAppts((list) => list.filter((x) => x.id !== selected.id))
    toast.success('Appointment deleted')
    setSelected(null)
  }

  // ── render helpers ──
  const gridHeight = (grid.end - grid.start) * PX_PER_MIN
  const hours: number[] = []
  for (let m = grid.start; m < grid.end; m += 60) hours.push(m)
  const y = (min: number) => (min - grid.start) * PX_PER_MIN

  function renderColumn(col: Column) {
    // apply drag preview
    const items = col.appts.filter((a) => !(drag && drag.id === a.id && drag.mode === 'move' && drag.col !== col.key))
    const dragged = drag && drag.mode === 'move' && drag.col === col.key && !col.appts.some((a) => a.id === drag.id)
      ? appts.find((a) => a.id === drag.id) : undefined
    const all = dragged ? [...items, dragged] : items
    const span = (a: CalAppt) => {
      if (drag && drag.id === a.id) return { start: drag.start, end: drag.start + drag.dur }
      const s = toMin(a.appointment_time)
      return { start: s, end: s + apptDuration(a) }
    }
    // processing gaps and buffers (relative to the start); custom length / drag-resize changes the end
    const segsOf = (a: CalAppt, sp: { start: number; end: number }) => timingSegments(apptServices(a), sp.end - sp.start)
    const active = all.filter((a) => a.status !== 'cancelled' && a.status !== 'no_show')
    const spans = all.map((a) => ({ id: a.id, ...span(a) }))
    const lanes = layoutLanes(spans)

    // conflicts: same person overlapping, or overlapping their time off
    const conflictIds = new Set<string>()
    const byStaff = new Map<string, CalAppt[]>()
    for (const a of active) if (a.staff_id) byStaff.set(a.staff_id, [...(byStaff.get(a.staff_id) ?? []), a])
    for (const [sid, list] of byStaff) {
      const offs = visibleBlocks
        .filter((b) => b.block_date === col.date && (b.staff_id === null || b.staff_id === sid))
        .map((b) => ({ start: toMin(b.starts), end: toMin(b.ends) }))
      overlappingIds(list.map((a) => { const sp = span(a); return { id: a.id, ...sp, busy: segsOf(a, sp).filter((x) => x.kind !== 'processing').map((x) => ({ start: sp.start + x.start, end: sp.start + x.end })) } }), offs).forEach((id) => conflictIds.add(id))
    }

    return (
      <div
        key={col.key}
        data-col={col.key}
        data-drop={col.droppable ? '1' : '0'}
        className={`relative border-l border-border/70 ${mayCreate ? 'cursor-pointer' : ''} ${col.isToday && view === 'week' ? 'bg-primary/[0.025]' : ''}`}
        style={{ height: gridHeight }}
        onPointerMove={(e) => onColumnMove(e, col)}
        onPointerLeave={() => setHover(null)}
        onClick={(e) => onColumnClick(e, col)}
      >
        {/* closed / not working */}
        {outsideWindows(grid, col.windows).map((o, i) => (
          <div key={`o${i}`} className="pointer-events-none absolute inset-x-0 bg-muted/70" style={{ top: y(o.start), height: (o.end - o.start) * PX_PER_MIN }} />
        ))}
        {/* hour + half-hour lines */}
        {hours.map((m) => (
          <div key={m} className="pointer-events-none absolute inset-x-0" style={{ top: y(m) }}>
            <div className="border-t border-border/70" />
            <div className="border-t border-dashed border-border/40" style={{ marginTop: 30 * PX_PER_MIN - 1 }} />
          </div>
        ))}
        {/* blocked time */}
        {col.blocks.map((b) => {
          const s = Math.max(grid.start, toMin(b.starts)), e = Math.min(grid.end, Math.max(toMin(b.ends), toMin(b.starts) + 5))
          if (e <= s) return null
          return (
            <button
              key={b.id} type="button"
              onClick={(ev) => { ev.stopPropagation(); setSelectedBlock(b) }}
              onPointerMove={(ev) => { ev.stopPropagation(); if (hover) setHover(null) }}
              className="absolute inset-x-0.5 z-[1] overflow-hidden rounded-md border border-slate-300/70 px-1.5 py-1 text-left text-[11px] font-medium text-slate-600"
              style={{ top: y(s), height: (e - s) * PX_PER_MIN, backgroundImage: HATCH }}
              title={b.reason ?? 'Blocked'}
            >
              <span className="inline-flex items-center gap-1"><Ban className="size-3" />{b.reason || 'Blocked'}</span>
              {view === 'week' && b.staff_id && <span className="block truncate font-normal">{staffName(b.staff_id)}</span>}
            </button>
          )
        })}
        {/* hover ghost */}
        {hover && hover.col === col.key && !drag && (
          <div className="pointer-events-none absolute inset-x-1 z-[2] flex items-center gap-1 rounded-md border border-dashed border-primary/50 bg-primary/5 px-1.5 text-[11px] font-medium text-primary"
               style={{ top: y(hover.min), height: SNAP_MIN * PX_PER_MIN }}>
            <Plus className="size-3" /> {formatTime(toTime(hover.min), timeFormat)}
          </div>
        )}
        {/* appointments */}
        {all.map((a) => {
          const sp = span(a)
          const ln = lanes.get(a.id) ?? { lane: 0, lanes: 1 }
          const pal = serviceColor(primaryServiceId(a))
          const faded = a.status === 'cancelled' || a.status === 'no_show'
          const isDragging = drag?.id === a.id
          const isSelected = selected?.id === a.id
          const locked = a.status === 'completed' || a.payment_status === 'paid'
          const h = Math.max(MIN_BLOCK_PX, (sp.end - sp.start) * PX_PER_MIN - 2)
          const names = serviceNames(a)
          const conflict = conflictIds.has(a.id)
          const timeLabel = `${formatTime(toTime(sp.start), timeFormat)} – ${formatTime(toTime(sp.end), timeFormat)}`
          const timing = faded ? [] : segsOf(a, sp).filter((x) => x.kind !== 'work')
          const left = `calc(${(ln.lane / ln.lanes) * 100}% + 3px)`, width = `calc(${100 / ln.lanes}% - 6px)`
          return (
            <div key={a.id} className="contents">
            {/* buffers: outlined, nothing else can be booked */}
            {timing.filter((x) => x.kind === 'buffer').map((x, i) => (
              <div key={`b${i}`} aria-hidden className="pointer-events-none absolute z-[2] rounded-[6px] border border-dashed"
                style={{ top: y(sp.start + x.start) + 1, height: Math.max(2, (x.end - x.start) * PX_PER_MIN - 2), left, width, borderColor: pal.sub, opacity: 0.55 }} />
            ))}
            <div
              role="button"
              tabIndex={0}
              data-appt={a.id}
              onPointerDown={(e) => onApptPointerDown(e, a, col, 'move')}
              onPointerMove={(e) => { e.stopPropagation(); if (hover) setHover(null) }}
              onClick={(e) => { e.stopPropagation(); if (!suppressClick.current) setSelected(a) }}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSelected(a) } }}
              className={`group absolute z-[3] select-none overflow-hidden rounded-[8px] px-2 py-1.5 text-left outline-none transition-[box-shadow,transform] duration-150 focus-visible:ring-2 focus-visible:ring-[#1f1d4f]
                ${faded ? 'opacity-55' : ''}
                ${conflict ? 'ring-2 ring-red-500' : isSelected ? 'ring-2 ring-[#1f1d4f] dark:ring-white' : ''}
                ${a.status === 'pending' && !conflict && !isSelected ? 'outline-dashed outline-[1.5px] -outline-offset-[1.5px] outline-current/30' : ''}
                ${isDragging ? 'pointer-events-none z-20 scale-[1.02] shadow-[0_16px_32px_-12px_rgb(23_22_58/0.45)] ring-2 ring-[#1f1d4f]' : 'hover:shadow-[0_6px_16px_-8px_rgb(23_22_58/0.35)]'}
                ${mayEdit && !locked && col.droppable ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer'}`}
              style={{
                top: y(sp.start) + 1, height: h,
                left, width,
                background: faded ? `repeating-linear-gradient(135deg, ${pal.bg} 0 6px, #ffffff 6px 12px)` : pal.bg,
                color: pal.text,
              }}
              title={`${a.client_name} · ${timeLabel}${names.length ? ` · ${names.join(', ')}` : ''}${a.status === 'pending' ? ' · unconfirmed' : ''}${conflict ? ' · overlaps another booking or time off' : ''}`}
            >
              {h > 44 && names.length > 0 && (
                <div className="truncate text-[9.5px] font-semibold uppercase leading-tight tracking-[0.06em]" style={{ color: pal.sub }}>{names.join(' + ')}</div>
              )}
              <div className="flex items-center gap-1 text-[12px] font-semibold leading-tight">
                <span className={`truncate ${faded ? 'line-through' : ''}`}>{a.client_name}</span>
                {a.source === 'online' && <Globe className="size-3 shrink-0 opacity-60" aria-label="Booked online" />}
                {a.status === 'completed' && <Check className="size-3 shrink-0 opacity-70" aria-label="Completed" />}
              </div>
              {h > 30 && (
                <div className="truncate text-[11px] leading-tight" style={{ color: pal.sub }}>
                  {isDragging ? timeLabel : (h > 44 ? timeLabel : formatTime(toTime(sp.start), timeFormat))}
                  {h <= 44 && names.length ? ` · ${names.join(', ')}` : ''}
                </div>
              )}
              {h > 62 && view === 'week' && a.staff_id && !staffFilter && (
                <div className="mt-0.5 truncate text-[10.5px] leading-tight" style={{ color: pal.sub }}>{staffName(a.staff_id)}</div>
              )}
              {a.status === 'pending' && <span className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-amber-500" aria-label="Unconfirmed" />}
              {(a.status === 'arrived' || a.status === 'in_service') && (
                <span className={`absolute top-1 right-1 rounded-full px-1.5 text-[9px] font-semibold uppercase leading-[14px] tracking-[0.04em] text-white ${a.status === 'arrived' ? 'bg-violet-600' : 'bg-pink-600'}`}>
                  {a.status === 'arrived' ? 'Waiting' : 'In service'}
                </span>
              )}
              {/* processing: the stylist is free — drawn see-through */}
              {timing.filter((x) => x.kind === 'processing').map((x, i) => (
                <div key={`p${i}`} aria-hidden className="pointer-events-none absolute inset-x-0 flex items-start justify-end px-1.5"
                  style={{ top: x.start * PX_PER_MIN, height: (x.end - x.start) * PX_PER_MIN, background: 'repeating-linear-gradient(135deg, rgba(255,255,255,.62) 0 5px, rgba(255,255,255,.4) 5px 10px)' }}>
                  {(x.end - x.start) * PX_PER_MIN > 18 && <span className="mt-0.5 text-[9.5px] font-semibold uppercase tracking-[0.06em]" style={{ color: pal.sub }}>Processing</span>}
                </div>
              ))}
              {mayEdit && !locked && !faded && (
                <div
                  onPointerDown={(e) => onApptPointerDown(e, a, col, 'resize')}
                  className="absolute inset-x-0 bottom-0 h-2 cursor-ns-resize opacity-0 group-hover:opacity-100"
                  aria-hidden
                >
                  <div className="mx-auto mt-0.5 h-1 w-6 rounded-full bg-current opacity-30" />
                </div>
              )}
            </div>
            </div>
          )
        })}
        {/* now line */}
        {col.isToday && now.minutes >= grid.start && now.minutes <= grid.end && (
          <div className="pointer-events-none absolute inset-x-0 z-[4]" style={{ top: y(now.minutes) }}>
            <div className="relative border-t-2 border-red-500">
              <span className="absolute -left-1 -top-[5px] size-2 rounded-full bg-red-500" />
            </div>
          </div>
        )}
      </div>
    )
  }

  function renderTimeGrid() {
    const minCol = view === 'day' ? 150 : 110
    const template = `56px repeat(${columns.length}, minmax(${minCol}px, 1fr))`
    return (
      <div ref={scrollRef} className="relative overflow-auto rounded-2xl bg-card shadow-sf-card ring-1 ring-[#e6e5ef] dark:ring-white/8" style={{ maxHeight: 'calc(100dvh - 210px)', minHeight: 420 }}>
        <div style={{ minWidth: 56 + columns.length * minCol }}>
          {/* header */}
          <div className="sticky top-0 z-10 grid border-b bg-background/95 backdrop-blur" style={{ gridTemplateColumns: template }}>
            <div className="sticky left-0 z-10 bg-background/95" />
            {columns.map((c) => (
              <button
                key={c.key}
                type="button"
                onClick={() => { if (view === 'week') { setDate(c.date); changeView('day') } }}
                className={`flex min-w-0 flex-col items-center justify-center border-l px-2 py-2 text-center ${view === 'week' ? 'hover:bg-muted/60' : 'cursor-default'}`}
              >
                {view === 'week' ? (
                  <>
                    <span className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{c.title}</span>
                    <span className={`mt-0.5 grid size-7 place-items-center rounded-full text-sm font-semibold ${c.isToday ? 'bg-[#1f1d4f] text-white dark:bg-white dark:text-[#1f1d4f]' : ''}`}>{c.subtitle}</span>
                  </>
                ) : (
                  <>
                    <span className="flex max-w-full items-center gap-1.5">
                      {c.staffId && (staff.find((x) => x.id === c.staffId)?.photo_url
                        ? <StaffAvatar name={c.title} photo={staff.find((x) => x.id === c.staffId)?.photo_url} size={32} ring />
                        : <span className="grid size-8 shrink-0 place-items-center rounded-full text-[11px] font-semibold ring-2 ring-white dark:ring-[#1b1a3a]" style={{ background: serviceColor(c.staffId).bg, color: serviceColor(c.staffId).text }}>{initials(c.title)}</span>)}
                      <span className="truncate text-[13.5px] font-semibold">{c.title}</span>
                    </span>
                    <span className="text-[11px] text-muted-foreground">
                      {c.subtitle ?? (c.windows.length ? c.windows.map((w) => `${formatTime(toTime(w.start), timeFormat)}–${formatTime(toTime(w.end), timeFormat)}`).join(', ') : 'Not working')}
                    </span>
                  </>
                )}
              </button>
            ))}
          </div>
          {/* body */}
          <div className="grid" style={{ gridTemplateColumns: template }}>
            <div className="sticky left-0 z-[5] bg-background" style={{ height: gridHeight }}>
              {hours.map((m) => (
                <div key={m} className="absolute right-2 -translate-y-1/2 text-[11px] tabular-nums text-muted-foreground" style={{ top: y(m) }}>
                  {m === grid.start ? '' : formatTime(toTime(m), timeFormat).replace(':00', '')}
                </div>
              ))}
            </div>
            {columns.map(renderColumn)}
          </div>
        </div>
      </div>
    )
  }

  function renderMonth() {
    const order = Array.from({ length: 7 }, (_, i) => (weekStartsOn + i) % 7)
    const month = date.slice(0, 7)
    return (
      <div className="overflow-hidden rounded-2xl bg-card shadow-sf-card ring-1 ring-[#e6e5ef] dark:ring-white/8">
        <div className="grid grid-cols-7 border-b bg-muted/40">
          {order.map((d) => (
            <div key={d} className="px-2 py-2 text-center text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
              {new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' }).format(new Date(Date.UTC(2023, 0, 1 + d)))}
            </div>
          ))}
        </div>
        <div className="grid grid-cols-7">
          {range.days.map((d, i) => {
            const list = visibleAppts.filter((a) => a.appointment_date === d).sort((a, b) => a.appointment_time.localeCompare(b.appointment_time))
            const closedAll = visibleBlocks.find((b) => b.block_date === d && b.staff_id === null && toMin(b.ends) - toMin(b.starts) >= 20 * 60)
            const off = d.slice(0, 7) !== month
            const isToday = d === now.date
            return (
              <button
                key={d}
                type="button"
                onClick={() => { setDate(d); changeView('day') }}
                className={`flex min-h-[92px] min-w-0 flex-col gap-0.5 border-b p-1.5 text-left hover:bg-muted/50 sm:min-h-[112px] ${i % 7 ? 'border-l' : ''} ${off ? 'bg-muted/30 text-muted-foreground' : ''}`}
              >
                <span className={`mb-0.5 grid size-6 place-items-center rounded-full text-xs font-semibold ${isToday ? 'bg-[#1f1d4f] text-white dark:bg-white dark:text-[#1f1d4f]' : ''}`}>{Number(d.slice(8))}</span>
                {closedAll && <span className="truncate rounded px-1 text-[10.5px] text-slate-600" style={{ backgroundImage: HATCH }}>{closedAll.reason || 'Closed'}</span>}
                {list.slice(0, 3).map((a) => (
                  <span key={a.id} className={`flex min-w-0 items-center gap-1 truncate text-[11px] ${a.status === 'cancelled' || a.status === 'no_show' ? 'line-through opacity-60' : ''}`}>
                    <span className="size-2 shrink-0 rounded-[3px]" style={{ background: serviceColor(primaryServiceId(a)).sub }} />
                    <span className="hidden tabular-nums text-muted-foreground sm:inline">{formatTime(a.appointment_time.slice(0, 5), timeFormat).replace(/:00(?= |$)/, '')}</span>
                    <span className="truncate">{a.client_name}</span>
                  </span>
                ))}
                {list.length > 3 && <span className="text-[11px] font-medium text-primary">+{list.length - 3} more</span>}
              </button>
            )
          })}
        </div>
      </div>
    )
  }

  const activeStaff = staff.filter((s) => s.is_active !== false)
  const counts = useMemo(() => {
    const live = visibleAppts.filter((a) => a.status !== 'cancelled' && a.status !== 'no_show' && (view !== 'day' || a.appointment_date === date))
    return { total: live.length, pending: live.filter((a) => a.status === 'pending').length }
  }, [visibleAppts, view, date])

  return (
    <div className="mx-auto max-w-[1600px] p-3 sm:p-5 lg:p-6">
      {/* toolbar */}
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="mr-auto flex min-w-0 items-center gap-1.5">
          <Button variant="outline" size="sm" onClick={() => setDate(now.date)}>Today</Button>
          <Button variant="ghost" size="icon-sm" onClick={() => shift(-1)} aria-label="Previous"><ChevronLeft /></Button>
          <Button variant="ghost" size="icon-sm" onClick={() => shift(1)} aria-label="Next"><ChevronRight /></Button>
          <h1 className="ml-1 truncate text-lg font-semibold tracking-tight sm:text-xl">{heading}</h1>
          {loading && <Loader2 className="size-4 animate-spin text-muted-foreground" />}
        </div>

        <div className="flex rounded-[11px] bg-card p-[3px] text-sm shadow-[0_1px_2px_rgb(23_22_58/0.05)] ring-1 ring-[#e6e5ef] dark:ring-white/10" role="tablist" aria-label="Calendar view">
          {(['day', 'week', 'month'] as const).map((v) => (
            <button key={v} type="button" role="tab" aria-selected={view === v} onClick={() => changeView(v)}
              className={`rounded-[8px] px-3.5 py-1 capitalize transition ${view === v ? 'bg-[#1f1d4f] font-medium text-white shadow-sm dark:bg-white dark:text-[#1f1d4f]' : 'text-muted-foreground hover:text-foreground'}`}>{v}</button>
          ))}
        </div>
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-2">
        {branches.length > 1 && (
          <select className={selectCls} value={branchFilter} onChange={(e) => setBranchFilter(e.target.value)} aria-label="Location">
            <option value="">All locations</option>
            {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        )}
        {!staffRole && activeStaff.length > 0 && (
          <select className={selectCls} value={staffFilter} onChange={(e) => setStaffFilter(e.target.value)} aria-label="Team member">
            <option value="">{view === 'day' ? 'Whole team' : 'All team'}</option>
            {activeStaff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        )}
        <label className="flex h-9 cursor-pointer items-center gap-2 rounded-[10px] border border-input bg-card px-3 text-sm shadow-[0_1px_2px_rgb(23_22_58/0.04)]">
          <input type="checkbox" className="size-3.5 accent-[var(--primary)]" checked={hideCancelled}
                 onChange={(e) => { setHideCancelled(e.target.checked); writePref('sf.calendar.hideCancelled', e.target.checked ? '1' : '0') }} />
          Hide cancelled
        </label>
        <span className="hidden text-[13px] text-muted-foreground md:inline">
          {counts.total} booking{counts.total === 1 ? '' : 's'}{counts.pending ? ` · ${counts.pending} to confirm` : ''}
        </span>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <Button variant="ghost" size="icon-sm" onClick={() => void loadData()} aria-label="Refresh"><RefreshCw /></Button>
          {waitlist && (
            <Button variant="outline" size="sm" onClick={() => setWaitlistOpen(true)} className="gap-1.5" aria-label="Waitlist">
              <ListOrdered className="size-3.5" /><span className="hidden sm:inline">Waitlist</span>
              {waitlist.filter((e) => covers(e, view === 'day' ? date : now.date)).length > 0 && (
                <span className="rounded-full bg-primary px-1.5 text-[10.5px] font-semibold leading-4 text-white">{waitlist.filter((e) => covers(e, view === 'day' ? date : now.date)).length}</span>
              )}
            </Button>
          )}
          {isOwner && (
            <Button variant="outline" size="sm" onClick={() => setHoursOpen(true)} className="gap-1.5" aria-label="Working hours"><Clock3 className="size-3.5" /><span className="hidden sm:inline">Working hours</span></Button>
          )}
          {mayEdit && (
            <Button variant="outline" size="sm" className="gap-1.5" aria-label="Block time"
              onClick={() => setBlockDialog({ date: view === 'week' ? (range.days.includes(now.date) ? now.date : range.from) : date, staffId: staffFilter || null, branchId: branchFilter || null })}>
              <Ban className="size-3.5" /><span className="hidden sm:inline">Block time</span>
            </Button>
          )}
          {mayCreate && (
            <Button size="sm" variant="accent" className="gap-1.5" onClick={() => router.push(`/appointments?new=1&date=${view === 'day' ? date : now.date}${staffFilter ? `&staff=${staffFilter}` : ''}${branchFilter ? `&branch=${branchFilter}` : ''}`)}>
              <Plus className="size-3.5" /> New<span className="hidden sm:inline"> appointment</span>
            </Button>
          )}
        </div>
      </div>

      {loadError && (
        <div className="mb-3 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">{loadError}</div>
      )}

      {view === 'month' ? renderMonth() : renderTimeGrid()}

      <p className={`mt-2 hidden text-[12px] text-muted-foreground ${view === 'month' ? '' : 'sm:block'}`}>
        {mayEdit ? 'Drag a booking to move it, drag its bottom edge to change its length, or click an empty slot to book. ' : ''}
        Grey = closed or not working · striped = blocked time · dashed = unconfirmed · red outline = double-booked.
      </p>

      <ApptDetailDialog
        appt={selected}
        staffName={selected ? staffName(selected.staff_id) : undefined}
        linked={selected?.group_id ? appts.filter((x) => x.group_id === selected.group_id && x.id !== selected.id)
          .map((x) => `${staffName(x.staff_id) ?? 'Staff'} at ${formatTime(x.appointment_time.slice(0, 5), timeFormat)} (${serviceNames(x).join(", ")})`).join(' · ') || undefined : undefined}
        branchName={selected ? branchName(selected.branch_id) : undefined}
        timeFormat={timeFormat}
        dateLabel={dateLabel}
        money={formatAmount}
        canEdit={mayEdit}
        canDelete={mayDelete}
        busy={busy}
        onClose={() => setSelected(null)}
        onStatus={setStatus}
        onCheckIn={checkIn}
        onDelete={removeAppt}
      />
      <BlockDetailDialog
        block={selectedBlock}
        staffName={selectedBlock ? staffName(selectedBlock.staff_id) : undefined}
        branchName={selectedBlock ? branchName(selectedBlock.branch_id) : undefined}
        timeFormat={timeFormat}
        dateLabel={dateLabel}
        canEdit={mayEdit && (!staffRole || selectedBlock?.staff_id === myStaffId)}
        onClose={() => setSelectedBlock(null)}
        onDeleted={() => { setBlocks((l) => l.filter((b) => b.id !== selectedBlock?.id)); setSelectedBlock(null) }}
      />
      <BlockTimeDialog
        open={!!blockDialog}
        defaults={blockDialog ?? { date, staffId: null }}
        staff={staff}
        branches={branches}
        ownerId={ownerId}
        lockStaffId={staffRole ? myStaffId : null}
        onClose={() => setBlockDialog(null)}
        onSaved={() => { setBlockDialog(null); void loadData(true) }}
      />
      {isOwner && (
        <WorkingHoursDialog
          open={hoursOpen}
          staff={staff}
          staffHours={staffHours}
          businessHours={bizHours}
          weekStartsOn={weekStartsOn}
          ownerId={ownerId}
          onClose={() => setHoursOpen(false)}
          onSaved={() => { setHoursOpen(false); void loadData(true) }}
        />
      )}
      {waitlist && (
        <WaitlistPanel open={waitlistOpen} onOpenChange={setWaitlistOpen} ownerId={ownerId} date={view === 'day' ? date : now.date}
          entries={waitlist} reload={reloadWaitlist} services={svcList} staff={staff.filter((x) => x.is_active !== false)} canEdit={mayEdit || mayCreate} />
      )}
    </div>
  )
}

function initials(name: string) {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '?'
}
