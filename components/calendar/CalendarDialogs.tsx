'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { toast } from 'sonner'
import { createClient } from '@/lib/supabase/client'
import { formatTime } from '@/lib/booking'
import { phoneKey } from '@/lib/phone'
import { apptDuration, isoAddDays, toMin, toTime, whatsappLink } from '@/lib/calendar'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import {
  Ban, CalendarClock, Check, Globe, Loader2, MapPin, MessageCircle, Pencil, Phone, Play, Receipt, Trash2, Undo2, User, UserCheck, UserX, XCircle,
} from 'lucide-react'
import type { AppointmentStatus } from '@/lib/types'
import { AppointmentForms } from '@/components/forms/AppointmentForms'
import {
  STATUS_STYLE, WEEKDAYS,
  type BizHours, type BlockedTime, type CalAppt, type CalBranch, type CalStaff, type StaffHours,
} from './types'

const selectCls = 'h-9 w-full rounded-[10px] border border-input bg-card px-2.5 text-sm shadow-[0_1px_2px_rgb(23_22_58/0.04)] outline-none hover:border-[#c9c7da] focus-visible:ring-4 focus-visible:ring-[#6a5fc9]/15'

// ─── Appointment details ─────────────────────────────────────────────────────

export function ApptDetailDialog(props: {
  appt: CalAppt | null
  staffName?: string
  /** the other appointments of the same booking (different people), already worded */
  linked?: string
  branchName?: string
  timeFormat: '12h' | '24h'
  dateLabel: (iso: string) => string
  money?: (n: number) => string
  canEdit: boolean
  canDelete: boolean
  busy: boolean
  onClose: () => void
  onStatus: (status: AppointmentStatus) => void
  onCheckIn: () => void
  onDelete: () => void
}) {
  const a = props.appt
  if (!a) return null
  const start = toMin(a.appointment_time)
  const dur = apptDuration(a)
  const style = STATUS_STYLE[a.status] ?? STATUS_STYLE.pending
  const wa = whatsappLink(a.client_phone)
  const closed = a.status === 'completed' || a.status === 'cancelled' || a.status === 'no_show'
  const svcList = (a.appointment_services ?? []).map((x) => x.services).filter(Boolean) as { id: string; name: string; price: number; duration: number }[]
  const lines = svcList.length ? svcList : a.services ? [a.services] : []
  const total = lines.reduce((t, x) => t + (Number(x.price) || 0), 0)
  const money = props.money ?? ((n: number) => n.toFixed(2))
  const initials = a.client_name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '?'

  return (
    <Dialog open onOpenChange={(o) => { if (!o) props.onClose() }}>
      <DialogContent
        className="!top-0 !right-0 !left-auto flex h-dvh max-h-dvh w-full !translate-x-0 !translate-y-0 flex-col gap-0 overflow-hidden rounded-none p-0 sm:max-w-[420px] sm:rounded-l-2xl data-open:!zoom-in-100 data-open:slide-in-from-right-8 data-closed:!zoom-out-100 data-closed:slide-out-to-right-8"
      >
        <DialogHeader className="flex-row items-center gap-2 border-b border-[#efeef5] px-5 py-4 dark:border-white/8">
          <DialogTitle className="text-[15px]">Appointment</DialogTitle>
          {a.source === 'online' && (
            <span className="inline-flex items-center gap-1 rounded-full bg-[#efeefb] px-2 py-0.5 text-[11px] font-medium text-[#3c3591] dark:bg-white/10 dark:text-white">
              <Globe className="size-3" /> Booked online
            </span>
          )}
        </DialogHeader>

        <div className="flex-1 overflow-y-auto">
          {/* status + primary action */}
          <div className="flex items-center justify-between gap-3 border-b border-[#efeef5] px-5 py-3.5 dark:border-white/8">
            <span className="flex items-center gap-2 text-sm font-medium">
              <span className={`size-2.5 rounded-full ${style.dot}`} /> {style.label}
              {a.payment_status === 'paid' && <span className="rounded-full bg-sky-100 px-2 py-0.5 text-[11px] font-medium text-sky-800">Paid</span>}
            </span>
            {props.canEdit && !closed && (
              a.status === 'pending'
                ? <Button size="sm" variant="outline" onClick={() => props.onStatus('confirmed')} disabled={props.busy} className="gap-1.5 rounded-full px-4"><Check className="size-3.5" /> Confirm</Button>
                : a.status === 'confirmed'
                ? <Button size="sm" variant="outline" onClick={() => props.onStatus('arrived')} disabled={props.busy} className="gap-1.5 rounded-full px-4"><UserCheck className="size-3.5" /> Arrived</Button>
                : a.status === 'arrived'
                ? <Button size="sm" variant="outline" onClick={() => props.onStatus('in_service')} disabled={props.busy} className="gap-1.5 rounded-full px-4"><Play className="size-3.5" /> Start service</Button>
                : <Button size="sm" variant="outline" onClick={props.onCheckIn} disabled={props.busy} className="gap-1.5 rounded-full px-4 uppercase tracking-[0.06em] text-[11.5px]"><Receipt className="size-3.5" /> Checkout</Button>
            )}
          </div>

          {/* when */}
          <div className="grid grid-cols-2 border-b border-[#efeef5] text-sm dark:border-white/8">
            <div className="border-r border-[#efeef5] px-5 py-3 dark:border-white/8">
              <p className="text-[11.5px] text-muted-foreground">On</p>
              <p className="mt-0.5 font-medium">{props.dateLabel(a.appointment_date)}</p>
            </div>
            <div className="px-5 py-3">
              <p className="text-[11.5px] text-muted-foreground">At</p>
              <p className="mt-0.5 font-medium">{formatTime(toTime(start), props.timeFormat)} <span className="font-normal text-muted-foreground">· {dur} min</span></p>
            </div>
          </div>

          {/* client */}
          <div className="border-b border-[#efeef5] px-5 py-4 dark:border-white/8">
            <div className="flex items-center gap-3">
              <span className="flex size-11 shrink-0 items-center justify-center rounded-full bg-[#b4246e] text-sm font-semibold text-white">{initials}</span>
              <div className="min-w-0 flex-1">
                <Link href={`/clients/${(phoneKey(a.client_phone)?.length ?? 0) >= 5 ? phoneKey(a.client_phone) : encodeURIComponent(a.client_name)}`} className="block truncate text-[15px] font-semibold hover:underline">{a.client_name}</Link>
                {a.client_phone && <a href={`tel:${a.client_phone.replace(/[^\d+]/g, '')}`} className="text-[13px] text-muted-foreground hover:text-foreground">{a.client_phone}</a>}
              </div>
              {wa && (
                <a href={wa} target="_blank" rel="noopener noreferrer" title="WhatsApp"
                  className="flex size-9 items-center justify-center rounded-[10px] border border-[#e6e5ef] text-emerald-700 transition hover:bg-emerald-50 dark:border-white/10">
                  <MessageCircle className="size-4" />
                </a>
              )}
              {a.client_phone && (
                <a href={`tel:${a.client_phone.replace(/[^\d+]/g, '')}`} title="Call"
                  className="flex size-9 items-center justify-center rounded-[10px] border border-[#e6e5ef] text-[#3c3591] transition hover:bg-[#f2f1fc] dark:border-white/10 dark:text-white">
                  <Phone className="size-4" />
                </a>
              )}
            </div>
          </div>

          {/* services */}
          <div className="border-b border-[#efeef5] px-5 py-4 dark:border-white/8">
            {lines.length === 0 && <p className="text-sm text-muted-foreground">No service selected</p>}
            <div className="space-y-3">
              {lines.map((x, i) => (
                <div key={x.id + i} className="flex items-start gap-3">
                  <span className="mt-1 h-9 w-1 shrink-0 rounded-full bg-[#8a80d9]" />
                  <div className="min-w-0 flex-1">
                    <p className="font-semibold">{x.name}</p>
                    <p className="text-[12.5px] text-muted-foreground">
                      <User className="mr-1 inline size-3 -translate-y-px" />{props.staffName ?? 'No staff assigned'} · {x.duration} min
                    </p>
                  </div>
                  <span className="font-semibold tabular-nums">{money(Number(x.price) || 0)}</span>
                </div>
              ))}
            </div>
            {lines.length > 1 && (
              <div className="mt-3 flex justify-between border-t border-dashed border-[#e6e5ef] pt-3 text-sm dark:border-white/10">
                <span className="text-muted-foreground">Total</span><span className="font-semibold tabular-nums">{money(total)}</span>
              </div>
            )}
            {a.duration_override && <p className="mt-2 text-[12px] text-muted-foreground">Custom length: {dur} min</p>}
          </div>

          <AppointmentForms appointmentId={a.id} clientName={a.client_name} clientPhone={a.client_phone} open={!closed} className="border-b border-[#efeef5] px-5 py-4 dark:border-white/8" />

          {(props.branchName || a.notes) && (
            <div className="space-y-3 px-5 py-4 text-sm">
              {props.branchName && <p className="flex items-center gap-2 text-muted-foreground"><MapPin className="size-4" /><span className="text-foreground">{props.branchName}</span></p>}
              {props.linked && <p className="rounded-lg bg-[#f1f0f7] px-2.5 py-1.5 text-[12.5px] text-[#3c3591] dark:bg-white/5 dark:text-[#cfcbf2]">Booked together with {props.linked}. Each part is checked out separately.</p>}
              {a.notes && (
                <div>
                  <p className="mb-1 text-[11.5px] font-medium text-muted-foreground">Notes</p>
                  <p className="rounded-xl bg-[#faf6e8] p-3 text-[13px] whitespace-pre-wrap text-[#4a3d10] dark:bg-white/5 dark:text-white/80">{a.notes}</p>
                </div>
              )}
            </div>
          )}

          {props.canEdit && (
            <div className="grid grid-cols-2 gap-2 px-5 pb-5">
              {!closed && a.status !== 'in_service' && (
                <Button size="sm" variant="outline" onClick={props.onCheckIn} disabled={props.busy} className="gap-1.5"><Receipt className="size-4" /> Checkout</Button>
              )}
              {(a.status === 'arrived' || a.status === 'in_service') && (
                <Button size="sm" variant="outline" onClick={() => props.onStatus('confirmed')} disabled={props.busy} className="gap-1.5"><Undo2 className="size-4" /> Not arrived</Button>
              )}
              {!closed && (
                <Button size="sm" variant="outline" onClick={() => props.onStatus('no_show')} disabled={props.busy} className="gap-1.5"><UserX className="size-4" /> No-show</Button>
              )}
              {!closed && (
                <Button size="sm" variant="outline" onClick={() => props.onStatus('cancelled')} disabled={props.busy} className="gap-1.5"><XCircle className="size-4" /> Cancel</Button>
              )}
              {(a.status === 'cancelled' || a.status === 'no_show') && (
                <Button size="sm" variant="outline" onClick={() => props.onStatus('pending')} disabled={props.busy} className="gap-1.5"><CalendarClock className="size-4" /> Restore</Button>
              )}
            </div>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-[#efeef5] bg-[#faf9fd] px-5 py-3 dark:border-white/8 dark:bg-white/3">
          {props.canDelete ? (
            <Button size="sm" variant="ghost" onClick={props.onDelete} disabled={props.busy} className="gap-1.5 text-red-600 hover:bg-red-50 hover:text-red-700">
              {props.busy ? <Loader2 className="size-4 animate-spin" /> : <Trash2 className="size-4" />} Delete
            </Button>
          ) : <span />}
          {props.canEdit && (
            <Link href={`/appointments?edit=${a.id}`}
                  className="inline-flex h-8 items-center gap-1.5 rounded-[9px] bg-[#1f1d4f] px-3 text-[13px] font-medium text-white hover:bg-[#2b2867]">
              <Pencil className="size-3.5" /> Edit details
            </Link>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}

// ─── Block time / time off ───────────────────────────────────────────────────

export function BlockTimeDialog(props: {
  open: boolean
  defaults: { date: string; staffId: string | null; start?: string; branchId?: string | null }
  staff: CalStaff[]
  branches: CalBranch[]
  ownerId: string
  lockStaffId?: string | null
  onClose: () => void
  onSaved: () => void
}) {
  const { open, defaults } = props
  const [from, setFrom] = useState(defaults.date)
  const [to, setTo] = useState(defaults.date)
  const [allDay, setAllDay] = useState(!defaults.start)
  const [starts, setStarts] = useState(defaults.start ?? '12:00')
  const [ends, setEnds] = useState(defaults.start ? toTime(toMin(defaults.start) + 60) : '13:00')
  const [who, setWho] = useState(props.lockStaffId ?? defaults.staffId ?? '')
  const [branch, setBranch] = useState(defaults.branchId ?? '')
  const [reason, setReason] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!open) return
    setFrom(defaults.date); setTo(defaults.date)
    setAllDay(!defaults.start)
    setStarts(defaults.start ?? '12:00')
    setEnds(defaults.start ? toTime(toMin(defaults.start) + 60) : '13:00')
    setWho(props.lockStaffId ?? defaults.staffId ?? '')
    setBranch(defaults.branchId ?? '')
    setReason('')
  }, [open, defaults.date, defaults.start, defaults.staffId, defaults.branchId, props.lockStaffId])

  async function save() {
    if (!from || !to || to < from) { toast.error('Check the dates'); return }
    const days: string[] = []
    for (let d = from; d <= to && days.length <= 62; d = isoAddDays(d, 1)) days.push(d)
    if (days.length > 62) { toast.error('Block up to 62 days at a time'); return }
    if (!allDay && toMin(ends) <= toMin(starts)) { toast.error('End time must be after start time'); return }
    setSaving(true)
    const rows = days.map((d) => ({
      owner_id: props.ownerId,
      staff_id: who || null,
      branch_id: branch || null,
      block_date: d,
      starts: allDay ? '00:00' : starts,
      ends: allDay ? '23:59' : ends,
      reason: reason.trim() || null,
    }))
    const { error } = await createClient().from('blocked_times').insert(rows)
    setSaving(false)
    if (error) { toast.error(error.message); return }
    toast.success(days.length > 1 ? `Blocked ${days.length} days` : 'Time blocked')
    props.onSaved()
  }

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) props.onClose() }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>Block time</DialogTitle></DialogHeader>
        <p className="-mt-1 text-[13px] text-muted-foreground">
          Blocked time shows on the calendar and can&apos;t be booked online. Use it for days off, breaks, training or holidays.
        </p>
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5"><Label htmlFor="bt-from">From</Label>
              <Input id="bt-from" type="date" value={from} onChange={(e) => { setFrom(e.target.value); if (to < e.target.value) setTo(e.target.value) }} /></div>
            <div className="space-y-1.5"><Label htmlFor="bt-to">To</Label>
              <Input id="bt-to" type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} /></div>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={allDay} onChange={(e) => setAllDay(e.target.checked)} className="size-4 accent-[var(--primary)]" />
            All day
          </label>
          {!allDay && (
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5"><Label htmlFor="bt-s">Starts</Label>
                <Input id="bt-s" type="time" step={900} value={starts} onChange={(e) => setStarts(e.target.value)} /></div>
              <div className="space-y-1.5"><Label htmlFor="bt-e">Ends</Label>
                <Input id="bt-e" type="time" step={900} value={ends} onChange={(e) => setEnds(e.target.value)} /></div>
            </div>
          )}
          <div className="space-y-1.5">
            <Label htmlFor="bt-who">Who</Label>
            <select id="bt-who" className={selectCls} value={who} onChange={(e) => setWho(e.target.value)} disabled={!!props.lockStaffId}>
              {!props.lockStaffId && <option value="">Everyone (whole business)</option>}
              {props.staff.filter((s) => s.is_active !== false || s.id === who).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </div>
          {props.branches.length > 1 && (
            <div className="space-y-1.5">
              <Label htmlFor="bt-br">Location</Label>
              <select id="bt-br" className={selectCls} value={branch} onChange={(e) => setBranch(e.target.value)}>
                <option value="">All locations</option>
                {props.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
            </div>
          )}
          <div className="space-y-1.5">
            <Label htmlFor="bt-r">Reason (optional)</Label>
            <Input id="bt-r" value={reason} maxLength={80} placeholder="e.g. Lunch, Day off, Training" onChange={(e) => setReason(e.target.value)} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={props.onClose}>Cancel</Button>
          <Button size="sm" onClick={save} disabled={saving} className="gap-1.5">
            {saving ? <Loader2 className="size-4 animate-spin" /> : <Ban className="size-4" />} Block time
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function BlockDetailDialog(props: {
  block: BlockedTime | null
  staffName?: string
  branchName?: string
  timeFormat: '12h' | '24h'
  dateLabel: (iso: string) => string
  canEdit: boolean
  onClose: () => void
  onDeleted: () => void
}) {
  const [busy, setBusy] = useState(false)
  const b = props.block
  if (!b) return null
  const allDay = b.starts.slice(0, 5) === '00:00' && b.ends.slice(0, 5) >= '23:59'
  async function remove() {
    if (!b) return
    setBusy(true)
    const { error } = await createClient().from('blocked_times').delete().eq('id', b.id)
    setBusy(false)
    if (error) { toast.error(error.message); return }
    toast.success('Blocked time removed')
    props.onDeleted()
  }
  return (
    <Dialog open onOpenChange={(o) => { if (!o) props.onClose() }}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader><DialogTitle>{b.reason || 'Blocked time'}</DialogTitle></DialogHeader>
        <div className="space-y-2 text-sm">
          <p>{props.dateLabel(b.block_date)} · {allDay ? 'All day' : `${formatTime(b.starts.slice(0, 5), props.timeFormat)} – ${formatTime(b.ends.slice(0, 5), props.timeFormat)}`}</p>
          <p className="text-muted-foreground">{props.staffName ?? 'Everyone'}{props.branchName ? ` · ${props.branchName}` : ''}</p>
        </div>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={props.onClose}>Close</Button>
          {props.canEdit && (
            <Button variant="destructive" size="sm" onClick={remove} disabled={busy} className="gap-1.5">
              {busy ? <Loader2 className="size-4 animate-spin" /> : <Trash2 className="size-4" />} Remove
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

// ─── Working hours per team member ───────────────────────────────────────────

type DayRow = { on: boolean; starts: string; ends: string }

export function WorkingHoursDialog(props: {
  open: boolean
  staff: CalStaff[]
  staffHours: StaffHours[]
  businessHours: BizHours[]
  weekStartsOn: number
  ownerId: string
  onClose: () => void
  onSaved: () => void
}) {
  const active = props.staff.filter((s) => s.is_active !== false)
  const [staffId, setStaffId] = useState(active[0]?.id ?? '')
  const [custom, setCustom] = useState(false)
  const [rows, setRows] = useState<DayRow[]>([])
  const [saving, setSaving] = useState(false)
  const order = Array.from({ length: 7 }, (_, i) => (props.weekStartsOn + i) % 7)

  useEffect(() => {
    if (!props.open || !staffId) return
    const mine = props.staffHours.filter((h) => h.staff_id === staffId)
    const biz = props.businessHours.filter((h) => h.branch_id === null && h.is_open !== false)
    setCustom(mine.length > 0)
    setRows(Array.from({ length: 7 }, (_, d) => {
      const own = mine.find((h) => h.weekday === d)
      const b = biz.find((h) => h.weekday === d)
      if (mine.length) return own ? { on: true, starts: own.starts.slice(0, 5), ends: own.ends.slice(0, 5) } : { on: false, starts: b?.opens.slice(0, 5) ?? '10:00', ends: b?.closes.slice(0, 5) ?? '19:00' }
      return b ? { on: true, starts: b.opens.slice(0, 5), ends: b.closes.slice(0, 5) } : { on: false, starts: '10:00', ends: '19:00' }
    }))
  }, [props.open, staffId, props.staffHours, props.businessHours])

  async function save() {
    if (!staffId) return
    // an end time earlier than the start means they work past midnight (27 Dec); the same time is a mistake
    if (custom && rows.some((r) => r.on && toMin(r.ends) === toMin(r.starts))) { toast.error('Start and end times can’t be the same'); return }
    setSaving(true)
    const supabase = createClient()
    const { error: delErr } = await supabase.from('staff_hours').delete().eq('staff_id', staffId)
    if (delErr) { setSaving(false); toast.error(delErr.message); return }
    if (custom) {
      const insert = rows.map((r, d) => ({ r, d })).filter(({ r }) => r.on)
        .map(({ r, d }) => ({ owner_id: props.ownerId, staff_id: staffId, weekday: d, starts: r.starts, ends: r.ends }))
      if (insert.length) {
        const { error } = await supabase.from('staff_hours').insert(insert)
        if (error) { setSaving(false); toast.error(error.message); return }
      }
    }
    setSaving(false)
    toast.success('Working hours saved')
    props.onSaved()
  }

  const setRow = (d: number, patch: Partial<DayRow>) => setRows((rs) => rs.map((r, i) => (i === d ? { ...r, ...patch } : r)))

  return (
    <Dialog open={props.open} onOpenChange={(o) => { if (!o) props.onClose() }}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader><DialogTitle>Working hours</DialogTitle></DialogHeader>
        {active.length === 0 ? (
          <p className="text-sm text-muted-foreground">Add team members first, then set their hours here.</p>
        ) : (
          <div className="space-y-3">
            <select className={selectCls} value={staffId} onChange={(e) => setStaffId(e.target.value)} aria-label="Team member">
              {active.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
            <div className="grid grid-cols-2 gap-2 rounded-lg bg-muted p-1 text-sm">
              <button type="button" onClick={() => setCustom(false)}
                className={`rounded-md px-3 py-1.5 ${!custom ? 'bg-background font-medium shadow-sm' : 'text-muted-foreground'}`}>Same as business hours</button>
              <button type="button" onClick={() => setCustom(true)}
                className={`rounded-md px-3 py-1.5 ${custom ? 'bg-background font-medium shadow-sm' : 'text-muted-foreground'}`}>Custom schedule</button>
            </div>
            {custom ? (
              <div className="divide-y rounded-lg border">
                {order.map((d) => (
                  <div key={d} className="flex items-center gap-2 px-3 py-2">
                    <label className="flex w-28 shrink-0 items-center gap-2 text-sm">
                      <input type="checkbox" checked={rows[d]?.on ?? false} onChange={(e) => setRow(d, { on: e.target.checked })} className="size-4 accent-[var(--primary)]" />
                      {WEEKDAYS[d].slice(0, 3)}
                    </label>
                    {rows[d]?.on ? (
                      <div className="flex flex-1 items-center gap-1.5">
                        <Input type="time" step={900} className="h-8" value={rows[d].starts} onChange={(e) => setRow(d, { starts: e.target.value })} aria-label={`${WEEKDAYS[d]} start`} />
                        <span className="text-muted-foreground">–</span>
                        <Input type="time" step={900} className="h-8" value={rows[d].ends} onChange={(e) => setRow(d, { ends: e.target.value })} aria-label={`${WEEKDAYS[d]} end`} />
                      </div>
                    ) : <span className="text-sm text-muted-foreground">Day off</span>}
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-[13px] text-muted-foreground">
                This person works whenever the business is open. Change opening hours in{' '}
                <Link href="/settings/booking" className="text-primary underline-offset-4 hover:underline">Online booking settings</Link>.
              </p>
            )}
            <p className="text-[12px] text-muted-foreground">Online booking only offers times inside these hours. For one-off days off, use Block time instead.</p>
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={props.onClose}>Close</Button>
          {active.length > 0 && (
            <Button size="sm" onClick={save} disabled={saving} className="gap-1.5">
              {saving && <Loader2 className="size-4 animate-spin" />} Save hours
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
