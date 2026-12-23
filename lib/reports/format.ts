// How report values are shown. The screen, the Excel file and the PDF all use these,
// so the three always show the same thing.
import { formatMoney } from '@/lib/region'

export type ColType = 'text' | 'int' | 'num' | 'money' | 'pct' | 'date' | 'datetime' | 'period' | 'month' | 'hour' | 'weekday' | 'invoice'
export type ReportColumn = { key: string; label: string; type: ColType }
export type ReportKpi = { label: string; value: number | null; type: ColType; hint?: string | null }
export type ReportChart = { type: 'bar' | 'hbar' | 'line' | 'pie'; x: string; series: { key: string; label: string }[]; stacked?: boolean; limit?: number }
export type ReportRow = Record<string, unknown> & { _strong?: boolean }

export type ReportResult = {
  key: string
  title: string
  from: string
  to: string
  group: 'day' | 'week' | 'month'
  currency: string
  timezone: string
  /** names of the branches covered, or null for all branches */
  branches: string[] | null
  all_branches: boolean
  generated_at: string
  summary: ReportKpi[]
  columns: ReportColumn[]
  rows: ReportRow[]
  chart: ReportChart | null
  notes: string[]
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

const ymd = (s: string) => { const [y, m, d] = s.slice(0, 10).split('-').map(Number); return { y, m, d } }
export const fmtDate = (s: string) => { const { y, m, d } = ymd(s); return `${d} ${MONTHS[m - 1]} ${y}` }

export function fmtPeriod(s: string, group: ReportResult['group']) {
  const { y, m, d } = ymd(s)
  if (group === 'month') return `${MONTHS[m - 1]} ${y}`
  if (group === 'week') return `Week of ${d} ${MONTHS[m - 1]}`
  return `${d} ${MONTHS[m - 1]}`
}

export function fmtHour(h: number) {
  const hr = ((h % 24) + 24) % 24
  const ap = hr < 12 ? 'am' : 'pm'
  return `${hr % 12 === 0 ? 12 : hr % 12}${ap}`
}

/** datetime values come from the database as ISO timestamps; shown in the salon's time zone */
export function fmtDateTime(s: string, timezone: string) {
  try {
    return new Intl.DateTimeFormat('en-GB', { timeZone: timezone, day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(s))
  } catch { return s }
}

export type Formatter = (v: unknown, type: ColType) => string

export function makeFormatter(r: Pick<ReportResult, 'currency' | 'timezone' | 'group'>, locale?: string): Formatter {
  return (v, type) => {
    if (v === null || v === undefined || v === '') return type === 'text' || type === 'invoice' ? '' : '—'
    switch (type) {
      case 'money': return formatMoney(Number(v), r.currency, locale)
      case 'int': return Math.round(Number(v)).toLocaleString(locale)
      case 'num': return Number(v).toLocaleString(locale, { maximumFractionDigits: 2 })
      case 'pct': return `${Number(v).toLocaleString(locale, { maximumFractionDigits: 1 })}%`
      case 'date': return fmtDate(String(v))
      case 'period': return fmtPeriod(String(v), r.group)
      case 'month': return fmtPeriod(String(v), 'month')
      case 'datetime': return fmtDateTime(String(v), r.timezone)
      case 'hour': return fmtHour(Number(v))
      case 'weekday': return WEEKDAYS[Number(v) % 7] ?? String(v)
      case 'invoice': return `#${v}`
      default: return String(v)
    }
  }
}

export const isNumeric = (t: ColType) => t === 'int' || t === 'num' || t === 'money' || t === 'pct'

/** "All branches" or the branch names, for headers of exported files */
export const branchLabel = (r: Pick<ReportResult, 'branches'>) => (r.branches && r.branches.length ? r.branches.join(', ') : 'All branches')

export const periodLabel = (r: Pick<ReportResult, 'from' | 'to'>) => r.from === r.to ? fmtDate(r.from) : `${fmtDate(r.from)} – ${fmtDate(r.to)}`

/** Plain-language message for a report error from the database. */
export function reportError(message: string) {
  if (/BRANCH_NOT_ALLOWED/.test(message)) return 'You can only see reports for your own branches.'
  if (/NOT_ALLOWED/.test(message)) return 'You don’t have access to business reports. Ask the salon owner to turn on Reports for you.'
  if (/BAD_RANGE/.test(message)) return 'Choose a period of up to two years.'
  if (/run_report|insights_data|dashboard_finance|function .* does not exist|Could not find the function/i.test(message)) return 'Run the 20261229a database update in Supabase to turn on the new reports.'
  return message
}
