// Operating hours: up to two sessions a day; a session may end after midnight (11:00 → 03:00).
// After-midnight time belongs to the day the session started. Mirrors public.op_sessions in the database.

export type DayHours = {
  weekday: number            // 0 = Sunday
  open: boolean
  opens: string; closes: string          // 'HH:MM'
  split: boolean
  opens2: string; closes2: string
}
export type Session = { s: number; e: number }   // minutes from that day's midnight; e may pass 1440

export const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
export const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0]

export const toMin = (t: string) => { const [h, m] = t.slice(0, 5).split(':').map(Number); return (h || 0) * 60 + (m || 0) }

/** The day's sessions in operating-day minutes (null-safe, invalid second sessions dropped). */
export function sessionsOf(d: Pick<DayHours, 'open' | 'opens' | 'closes' | 'split' | 'opens2' | 'closes2'>): Session[] {
  if (!d.open || !d.opens || !d.closes) return []
  const s1 = toMin(d.opens)
  let e1 = toMin(d.closes)
  if (e1 === s1) return []
  if (e1 < s1) e1 += 1440
  const out: Session[] = [{ s: s1, e: e1 }]
  if (d.split && d.opens2 && d.closes2) {
    let s2 = toMin(d.opens2)
    if (s2 < e1) s2 += 1440
    let e2 = toMin(d.closes2)
    while (e2 <= s2) e2 += 1440
    if (s2 >= e1 && e2 <= s1 + 1440) out.push({ s: s2, e: e2 })
  }
  return out
}

/** Why a day's hours can't be saved, or null when they're fine. */
export function dayProblem(d: DayHours): string | null {
  if (!d.open) return null
  if (!d.opens || !d.closes) return 'Enter opening and closing times'
  if (d.opens === d.closes) return 'Opening and closing times can’t be the same'
  if (!d.split) return null
  if (!d.opens2 || !d.closes2) return 'Enter times for the second half, or switch it off'
  if (d.opens2 === d.closes2) return 'Second half: opening and closing times can’t be the same'
  const s = sessionsOf(d)
  if (s.length < 2) {
    let e1 = toMin(d.closes); if (e1 <= toMin(d.opens)) e1 += 1440
    let s2 = toMin(d.opens2); if (s2 < e1) s2 += 1440
    return s2 < e1 ? 'The second half must start after the first half ends' : 'Both halves together can’t be longer than 24 hours'
  }
  return null
}

/** 870 → "2:30 PM", 1620 → "3:00 AM" */
export function clock(min: number, fmt: '12h' | '24h' = '12h'): string {
  const t = ((min % 1440) + 1440) % 1440
  const h = Math.floor(t / 60), m = t % 60
  if (fmt === '24h') return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`
}

/** "11:00 AM – 3:00 AM (next day)" for each session, joined with " · " */
export function sessionsLabel(list: Session[], fmt: '12h' | '24h' = '12h'): string {
  if (!list.length) return 'Closed'
  return list.map((x) => `${clock(x.s, fmt)} – ${clock(x.e, fmt)}${x.e > 1440 ? ' (next day)' : ''}`).join(' · ')
}

/** Total open time, e.g. "16 h" or "9 h 30 min" */
export function openLength(list: Session[]): string {
  const m = list.reduce((a, x) => a + (x.e - x.s), 0)
  if (!m) return ''
  return `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`
}

/** A calendar day's open windows (00:00–24:00): its own sessions plus the previous day's after-midnight part. */
export function calendarWindows(today: Session[], yesterday: Session[]): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = []
  for (const x of yesterday) if (x.e > 1440) out.push({ start: 0, end: x.e - 1440 })
  for (const x of today) out.push({ start: x.s, end: Math.min(x.e, 1440) })
  return out.filter((w) => w.end > w.start)
}

/** Database row → editor day */
export function fromRow(weekday: number, row?: { opens: string; closes: string; opens2?: string | null; closes2?: string | null; is_open?: boolean | null } | null): DayHours {
  if (!row) return { weekday, open: false, opens: '11:00', closes: '23:00', split: false, opens2: '17:00', closes2: '23:00' }
  return {
    weekday, open: row.is_open !== false, opens: String(row.opens).slice(0, 5), closes: String(row.closes).slice(0, 5),
    split: !!row.opens2 && !!row.closes2, opens2: row.opens2 ? String(row.opens2).slice(0, 5) : '17:00', closes2: row.closes2 ? String(row.closes2).slice(0, 5) : '23:00',
  }
}

/** Editor day → database row (closed days are kept, switched off, so their times aren't lost) */
export function toRow(d: DayHours) {
  return { weekday: d.weekday, opens: d.opens, closes: d.closes, opens2: d.split ? d.opens2 : null, closes2: d.split ? d.closes2 : null, is_open: d.open }
}

/** Do all open days share the same times? (then the simple editor can show them) */
export function sameEveryDay(week: DayHours[]): boolean {
  const open = week.filter((d) => d.open)
  if (open.length <= 1) return true
  const k = (d: DayHours) => [d.opens, d.closes, d.split, d.split ? d.opens2 : '', d.split ? d.closes2 : ''].join('|')
  return open.every((d) => k(d) === k(open[0]))
}
