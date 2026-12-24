// Pure helpers for the calendar (no React, no Supabase) — unit-tested in tests/logic.test.ts

export const SNAP_MIN = 15
export const DAY_MIN = 24 * 60

/** "HH:MM" or "HH:MM:SS" → minutes after midnight */
export function toMin(t: string | null | undefined): number {
  if (!t) return 0
  const [h, m] = t.split(':').map(Number)
  return (h || 0) * 60 + (m || 0)
}

/** minutes after midnight → "HH:MM" (clamped to the day) */
export function toTime(min: number): string {
  const m = Math.max(0, Math.min(DAY_MIN - 1, Math.round(min)))
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
}

export function snap(min: number, step = SNAP_MIN): number {
  return Math.round(min / step) * step
}

export function overlaps(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  return aStart < bEnd && aEnd > bStart
}

type DurationSource = {
  duration_override?: number | null
  appointment_services?: { services: { duration?: number | null } | null }[] | null
  services?: { duration?: number | null } | null
}

/** Same rule as public.appointment_duration_min: override → sum of services → main service → 30 */
export function apptDuration(a: DurationSource): number {
  if (a.duration_override && a.duration_override > 0) return a.duration_override
  const sum = (a.appointment_services ?? []).reduce((s, x) => s + (x.services?.duration ?? 0), 0)
  if (sum > 0) return Math.max(5, sum)
  return Math.max(5, a.services?.duration || 30)
}

export type Timing = { duration?: number | null; processing_minutes?: number | null; finishing_minutes?: number | null; buffer_before?: number | null; buffer_after?: number | null }
export type Seg = { start: number; end: number; kind: 'work' | 'processing' | 'buffer' }

/**
 * When the stylist is busy, relative to the start — same rule as public.timing_segments:
 * services one after another; a processing gap (stylist free) ends `finishing` minutes before each
 * service's end; extra/fewer minutes from a custom length change the end; buffer before the first
 * service and after the last. Processing gaps are returned too (kind 'processing') for drawing.
 */
export function timingSegments(services: Timing[], total?: number | null): Seg[] {
  const out: Seg[] = []
  let t = 0
  services.forEach((sv) => {
    const d = sv.duration || 30
    const p = sv.processing_minutes ?? 0, f = sv.finishing_minutes ?? 0
    if (p > 0 && p + f <= d - 5) {
      out.push({ start: t, end: t + d - p - f, kind: 'work' })
      out.push({ start: t + d - p - f, end: t + d - f, kind: 'processing' })
      if (f > 0) out.push({ start: t + d - f, end: t + d, kind: 'work' })
    } else out.push({ start: t, end: t + d, kind: 'work' })
    t += d
  })
  if (!services.length) return out
  const len = Math.max(5, total && total > 0 ? total : t)
  if (len > t) out.push({ start: t, end: len, kind: 'work' })
  const clipped = out.filter((x) => x.start < len).map((x) => ({ ...x, end: Math.min(x.end, len) }))
  const bb = services[0].buffer_before ?? 0, ba = services[services.length - 1].buffer_after ?? 0
  if (bb > 0) clipped.push({ start: -bb, end: 0, kind: 'buffer' })
  if (ba > 0) clipped.push({ start: len, end: len + ba, kind: 'buffer' })
  return clipped
}

/** Busy segments only (work + buffers), shifted to `start` — what conflicts are checked against. */
export function busySegments(start: number, services: Timing[], total?: number | null): { start: number; end: number }[] {
  return timingSegments(services, total).filter((x) => x.kind !== 'processing').map((x) => ({ start: start + x.start, end: start + x.end }))
}

export type Span = { id: string; start: number; end: number; busy?: { start: number; end: number }[] }
export type Lane = { lane: number; lanes: number }

/**
 * Side-by-side layout for overlapping items in one column.
 * Items that overlap (directly or through a chain) form a cluster; each item gets
 * the first free lane, and every item in a cluster shares the cluster's lane count.
 */
export function layoutLanes(items: Span[]): Map<string, Lane> {
  const out = new Map<string, Lane>()
  const sorted = [...items].sort((a, b) => a.start - b.start || b.end - a.end || a.id.localeCompare(b.id))
  let cluster: { id: string; lane: number }[] = []
  let laneEnds: number[] = []
  let clusterEnd = -1

  const flush = () => {
    const lanes = Math.max(1, laneEnds.length)
    for (const c of cluster) out.set(c.id, { lane: c.lane, lanes })
    cluster = []
    laneEnds = []
  }

  for (const it of sorted) {
    const end = Math.max(it.end, it.start + 1)
    if (cluster.length && it.start >= clusterEnd) flush()
    let lane = laneEnds.findIndex((e) => e <= it.start)
    if (lane === -1) { lane = laneEnds.length; laneEnds.push(end) } else laneEnds[lane] = end
    cluster.push({ id: it.id, lane })
    clusterEnd = Math.max(clusterEnd, end)
  }
  if (cluster.length) flush()
  return out
}

/** Ids of items that overlap another item (used for the red "double-booked" outline). */
export function overlappingIds(items: Span[], blocks: { start: number; end: number }[] = []): Set<string> {
  const ids = new Set<string>()
  const sorted = [...items].sort((a, b) => a.start - b.start)
  const segs = (x: Span) => x.busy ?? [{ start: x.start, end: x.end }]
  const clash = (a: Span, b: Span) => segs(a).some((p) => segs(b).some((q) => overlaps(p.start, p.end, q.start, q.end)))
  const reach = (x: Span) => Math.max(x.end, ...segs(x).map((p) => p.end))
  for (let i = 0; i < sorted.length; i++) {
    for (let j = i + 1; j < sorted.length; j++) {
      if (Math.min(sorted[j].start, ...segs(sorted[j]).map((p) => p.start)) >= reach(sorted[i])) continue
      if (clash(sorted[i], sorted[j])) { ids.add(sorted[i].id); ids.add(sorted[j].id) }
    }
    if (blocks.some((b) => segs(sorted[i]).some((p) => overlaps(p.start, p.end, b.start, b.end)))) ids.add(sorted[i].id)
  }
  return ids
}

/**
 * Visible hour range for the grid: covers opening hours and every appointment,
 * rounded out to whole hours. Falls back to 9:00–18:00 when nothing is known.
 */
export function gridRange(windows: { start: number; end: number }[]): { start: number; end: number } {
  const valid = windows.filter((w) => w.end > w.start)
  if (!valid.length) return { start: 9 * 60, end: 18 * 60 }
  const start = Math.max(0, Math.floor(Math.min(...valid.map((w) => w.start)) / 60) * 60)
  let end = Math.min(DAY_MIN, Math.ceil(Math.max(...valid.map((w) => w.end)) / 60) * 60)
  if (end - start < 4 * 60) end = Math.min(DAY_MIN, start + 4 * 60)
  return { start, end }
}

/** Parts of [start, end) that fall outside the given working windows (for grey shading). */
export function outsideWindows(range: { start: number; end: number }, windows: { start: number; end: number }[]) {
  const ws = windows.filter((w) => w.end > w.start).sort((a, b) => a.start - b.start)
  const out: { start: number; end: number }[] = []
  let cursor = range.start
  for (const w of ws) {
    if (w.start > cursor) out.push({ start: cursor, end: Math.min(w.start, range.end) })
    cursor = Math.max(cursor, w.end)
    if (cursor >= range.end) break
  }
  if (cursor < range.end) out.push({ start: cursor, end: range.end })
  return out.filter((o) => o.end > o.start)
}

/** ISO date helpers that never touch the browser's time zone */
export function isoAddDays(iso: string, n: number): string {
  const [y, m, d] = iso.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d + n))
  return dt.toISOString().slice(0, 10)
}

export function isoWeekday(iso: string): number {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay()
}

export function weekStart(iso: string, weekStartsOn: number): string {
  const diff = (isoWeekday(iso) - weekStartsOn + 7) % 7
  return isoAddDays(iso, -diff)
}

/** Days shown in a month view: whole weeks covering the month. */
export function monthDays(iso: string, weekStartsOn: number): string[] {
  const first = `${iso.slice(0, 7)}-01`
  const [y, m] = iso.split('-').map(Number)
  const last = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10)
  const start = weekStart(first, weekStartsOn)
  const days: string[] = []
  for (let d = start; d <= last || days.length % 7 !== 0; d = isoAddDays(d, 1)) days.push(d)
  return days
}

/** Today's date and minutes-after-midnight in the salon's time zone. */
export function nowInZone(timeZone: string, at: Date = new Date()): { date: string; minutes: number } {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(at)
    const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '00'
    return { date: `${get('year')}-${get('month')}-${get('day')}`, minutes: Number(get('hour')) * 60 + Number(get('minute')) }
  } catch {
    return { date: at.toISOString().slice(0, 10), minutes: at.getUTCHours() * 60 + at.getUTCMinutes() }
  }
}

/** wa.me needs an international number; only offer WhatsApp when the number looks international. */
export function whatsappLink(phone: string | null | undefined): string | null {
  if (!phone) return null
  const trimmed = phone.trim()
  const digits = trimmed.replace(/\D/g, '')
  const international = trimmed.startsWith('+') || trimmed.startsWith('00') || (digits.length >= 11 && !digits.startsWith('0'))
  if (!international || digits.length < 8) return null
  return `https://wa.me/${digits.replace(/^00/, '')}`
}

/** Minutes the zone is ahead of UTC at a given moment (Karachi: +300). */
function zoneOffsetMinutes(timeZone: string, at: Date): number {
  try {
    const p = new Intl.DateTimeFormat('en-US', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    }).formatToParts(at)
    const g = (t: string) => Number(p.find((x) => x.type === t)?.value ?? 0)
    return Math.round((Date.UTC(g('year'), g('month') - 1, g('day'), g('hour'), g('minute'), g('second')) - at.getTime()) / 60000)
  } catch { return 0 }
}

/** The moment (ISO, UTC) a calendar day starts in the salon's time zone. Database timestamps must be compared with this, never with a bare 'YYYY-MM-DDT00:00:00' (the database reads that as UTC). */
export function zoneDayStart(date: string, timeZone: string): string {
  const guess = Date.parse(`${date}T00:00:00Z`)
  let t = guess - zoneOffsetMinutes(timeZone, new Date(guess)) * 60000
  t = guess - zoneOffsetMinutes(timeZone, new Date(t)) * 60000   // second pass settles days when clocks change
  return new Date(t).toISOString()
}

/** Timestamp bounds covering whole salon days from `from` to `to` (inclusive), for gte / lte filters. */
export function zoneDayRange(from: string, to: string, timeZone: string): { from: string; to: string } {
  const end = Date.parse(zoneDayStart(isoAddDays(to, 1), timeZone)) - 1
  return { from: zoneDayStart(from, timeZone), to: new Date(end).toISOString() }
}

/** The salon-local calendar date (YYYY-MM-DD), weekday (0 = Sunday) and hour of a timestamp. */
export function zoneParts(ts: string | Date, timeZone: string): { date: string; weekday: number; hour: number } {
  const at = typeof ts === 'string' ? new Date(ts) : ts
  const local = new Date(at.getTime() + zoneOffsetMinutes(timeZone, at) * 60000)
  return { date: local.toISOString().slice(0, 10), weekday: local.getUTCDay(), hour: local.getUTCHours() }
}
