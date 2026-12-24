/**
 * Attendance & Payroll: shared types, labels and plain-language messages. The database does every calculation
 * (see 20261231a_attendance_payroll.sql); these helpers only format what it returns. Pure — unit-tested.
 */

export type ApPerm =
  | 'attendance' | 'attendance_mark' | 'attendance_edit' | 'attendance_approve' | 'attendance_reports' | 'attendance_settings'
  | 'payroll' | 'payroll_generate' | 'payroll_adjust' | 'payroll_approve' | 'payroll_pay' | 'payslips' | 'payroll_reports'
  | 'payroll_comp' | 'payroll_commission'

export type AttendancePolicy = { late_grace: number; early_grace: number; day_hours: number; overtime_min: number; corrections_need_approval: boolean }
export type Frequency = 'monthly' | 'semi_monthly' | 'biweekly' | 'weekly'
export type PayPolicyFull = {
  day_basis: 'working_days' | 'calendar_days'; absent: 'deduct' | 'none'; half_day: 'deduct_half' | 'none'
  leave: 'paid' | 'unpaid' | 'allowance'; holiday: 'paid' | 'unpaid'; unmarked: 'paid' | 'absent'
  frequency: Frequency; anchor: string; overtime_multiplier: number; late_deduct: 'none' | 'minutes'
  commission_base: 'after_discount' | 'before_discount'; product_base: 'sale' | 'margin'; tips_in_pay: boolean
}
export type Period = { start: string; end: string; frequency: Frequency }
export type ApContext = {
  perms: ApPerm[]; today: string; branches: string[] | null; attendance_policy: AttendancePolicy; pay_policy: PayPolicyFull | null
  period: Period; previous_period: Period; currency: string; timezone: string; salon_name: string
}

export type DayStatus = 'present' | 'late' | 'half_day' | 'absent' | 'leave' | 'holiday' | 'unmarked'
export type Entry = { id: string; clock_in: string; clock_out: string | null; breaks: { start: string; end?: string }[]; break_minutes: number; branch_id: string | null; source: string; note: string | null; on_break: boolean }
export type DayRow = {
  staff_id: string; name: string; designation: string | null; photo_url: string | null; branch_ids: string[] | null; active: boolean
  basis: boolean; ws: number | null; we: number | null; sched_min: number; status: DayStatus | null; leave_kind: 'paid' | 'unpaid' | null; note: string | null
  worked_min: number; late_min: number; early_min: number; ot_min: number; open: boolean; missing_out: boolean; unmarked: boolean; locked: boolean
  entries: Entry[]; open_entry: Entry | null
}
export type DaySheet = { date: string; today: string; staff: DayRow[]; pending_corrections: number; missing_clock_outs: number }

export type PayType = 'monthly' | 'daily' | 'hourly' | 'commission'
export type StaffPay = {
  staff_id: string; pay_type: PayType; base_rate: number; overtime_eligible: boolean; overtime_rate: number | null
  service_commission_pct: number; product_commission_pct: number; service_tiers: { from: number; pct: number }[]
  tier_mode: 'whole' | 'bracket'; targets: { revenue: number; bonus: number }[]; leave_allowance: number | null
}
export type RunStatus = 'draft' | 'approved' | 'paid'
export type RunSummary = {
  id: string; period_start: string; period_end: string; frequency: Frequency; branch_id: string | null; branch_name: string | null
  status: RunStatus; source: 'engine' | 'legacy'; generated_at: string; approved_at: string | null
  people: number; paid_people: number; earnings: number; net_pay: number; unpaid: number; pending_adjustments: number; stale: boolean
}
export type PayItem = {
  id: string; run_id: string; staff_id: string | null; staff_name: string; period_start: string; period_end: string; pay_type: PayType; base_rate: number
  basis_days: number | null; employed_days: number | null; worked_days: number | null; worked_minutes: number | null; overtime_minutes: number | null
  late_minutes: number | null; late_days: number | null; absent_days: number | null; leave_paid_days: number | null; leave_unpaid_days: number | null; missing_punches: number | null
  base_pay: number; attendance_deduction: number; overtime_pay: number; service_revenue: number; product_revenue: number
  service_commission: number; product_commission: number; commission_clawback: number; target_bonus: number
  bonuses: number; allowances: number; deductions: number; advances: number; tips: number; earnings: number; net_pay: number
  status: RunStatus; paid_on: string | null; paid_method: string | null; paid_reference: string | null
  detail: Record<string, unknown>
}
export type PayLine = { id: string; kind: 'service' | 'product' | 'clawback'; business_date: string | null; description: string | null; base: number; rate_type: string | null; rate: number | null; rule: string | null; amount: number }
export type Adjustment = {
  id: string; staff_id: string; kind: 'bonus' | 'allowance' | 'deduction' | 'advance'; amount: number; effective_date: string; note: string
  status: 'pending' | 'approved' | 'rejected'; item_id: string | null; created_at: string; decided_at: string | null; decision_note: string | null
}

export const STATUS_LABEL: Record<DayStatus, string> = {
  present: 'Present', late: 'Present', half_day: 'Half day', absent: 'Absent', leave: 'Leave', holiday: 'Holiday', unmarked: 'Not marked',
}
export const STATUS_CLS: Record<DayStatus, string> = {
  present: 'bg-emerald-50 text-emerald-700', late: 'bg-emerald-50 text-emerald-700', half_day: 'bg-amber-50 text-amber-800',
  absent: 'bg-rose-50 text-rose-700', leave: 'bg-sky-50 text-sky-700', holiday: 'bg-gray-100 text-gray-700', unmarked: 'bg-gray-50 text-gray-500',
}
export const PAY_TYPE_LABEL: Record<PayType, string> = { monthly: 'Monthly salary', daily: 'Day rate', hourly: 'Hourly', commission: 'Commission only' }
export const FREQ_LABEL: Record<Frequency, string> = { monthly: 'Monthly', semi_monthly: 'Twice a month', biweekly: 'Every 2 weeks', weekly: 'Weekly' }
export const RUN_LABEL: Record<RunStatus, string> = { draft: 'Draft', approved: 'Approved', paid: 'Paid' }
export const RUN_CLS: Record<RunStatus, string> = { draft: 'bg-amber-50 text-amber-800', approved: 'bg-sky-50 text-sky-700', paid: 'bg-emerald-50 text-emerald-700' }
export const ADJ_LABEL: Record<Adjustment['kind'], string> = { bonus: 'Bonus', allowance: 'Allowance', deduction: 'Deduction', advance: 'Advance' }

/** 485 → "8h 05m"; 0 → "0h" */
export function hm(min: number | null | undefined): string {
  const m = Math.max(0, Math.round(Number(min) || 0))
  const h = Math.floor(m / 60), r = m % 60
  return r ? `${h}h ${String(r).padStart(2, '0')}m` : `${h}h`
}

/** minutes after the business day's midnight → "9:30 AM" (past midnight wraps: 1500 → "1:00 AM") */
export function clockLabel(min: number | null | undefined): string {
  if (min === null || min === undefined) return '—'
  const m = ((Math.round(min) % 1440) + 1440) % 1440
  const h = Math.floor(m / 60), mm = m % 60
  return `${h % 12 === 0 ? 12 : h % 12}:${String(mm).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`
}

/** a timestamp shown in the salon's time zone */
export function timeIn(iso: string | null | undefined, tz: string): string {
  if (!iso) return '—'
  return new Intl.DateTimeFormat('en-GB', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: tz }).format(new Date(iso))
}

/** "2026-12-01".."2026-12-31" → "1–31 Dec 2026"; across months "25 Nov – 1 Dec 2026" */
export function periodLabel(start: string, end: string): string {
  const s = new Date(start + 'T00:00:00Z'), e = new Date(end + 'T00:00:00Z')
  const mon = (d: Date) => d.toLocaleString('en-GB', { month: 'short', timeZone: 'UTC' })
  if (s.getUTCFullYear() === e.getUTCFullYear() && s.getUTCMonth() === e.getUTCMonth()) {
    if (s.getUTCDate() === 1 && new Date(Date.UTC(e.getUTCFullYear(), e.getUTCMonth() + 1, 0)).getUTCDate() === e.getUTCDate())
      return `${s.toLocaleString('en-GB', { month: 'long', timeZone: 'UTC' })} ${s.getUTCFullYear()}`
    return `${s.getUTCDate()}–${e.getUTCDate()} ${mon(e)} ${e.getUTCFullYear()}`
  }
  const sameYear = s.getUTCFullYear() === e.getUTCFullYear()
  return `${s.getUTCDate()} ${mon(s)}${sameYear ? '' : ' ' + s.getUTCFullYear()} – ${e.getUTCDate()} ${mon(e)} ${e.getUTCFullYear()}`
}

/** local date + "HH:MM" in a time zone → ISO timestamp (for corrections). Handles any offset, incl. DST. */
export function zonedIso(date: string, time: string, tz: string): string {
  const [y, mo, d] = date.split('-').map(Number), [h, mi] = time.split(':').map(Number)
  const guess = Date.UTC(y, mo - 1, d, h, mi)
  const offset = (t: number) => {
    const p = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
      .formatToParts(new Date(t)).reduce<Record<string, number>>((a, x) => (x.type !== 'literal' ? { ...a, [x.type]: Number(x.value) } : a), {})
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - t
  }
  let t = guess - offset(guess)
  t = guess - offset(t)
  return new Date(t).toISOString()
}

/** the local "HH:MM" of a timestamp in a time zone */
export function zonedHm(iso: string, tz: string): string {
  const p = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(iso))
  return `${p.find((x) => x.type === 'hour')?.value ?? '00'}:${p.find((x) => x.type === 'minute')?.value ?? '00'}`
}

const MESSAGES: Record<string, string> = {
  NOT_ALLOWED: 'You don’t have permission to do that. Ask the owner to change your role.',
  NOT_FOUND: 'That record isn’t available to you.',
  ALREADY_IN: 'Already clocked in.',
  OPEN_FROM_EARLIER: 'Still clocked in from an earlier day. Fix that day with a correction first.',
  NOT_CLOCKED_IN: 'Not clocked in.',
  ALREADY_ON_BREAK: 'Already on a break.',
  NOT_ON_BREAK: 'Not on a break.',
  TOO_LONG_USE_CORRECTION: 'This shift is over 24 hours. Enter the right times with a correction.',
  STAFF_INACTIVE: 'This person is inactive.',
  BRANCH_REQUIRED: 'Choose a location first.',
  BRANCH_NOT_ALLOWED: 'You can’t record attendance for that location.',
  PERIOD_FINALISED: 'This pay period is approved, so its attendance and adjustments are locked. Reopen the pay run to change it.',
  USE_CORRECTION: 'Past days are changed with a correction.',
  INVALID_DATE: 'Choose a valid date.',
  INVALID_STATUS: 'Choose a valid status.',
  INVALID_LEAVE: 'Paid or unpaid applies only to leave.',
  REASON_REQUIRED: 'Add a reason (at least 3 characters).',
  TIMES_REQUIRED: 'Enter both the clock-in and clock-out time.',
  OUT_BEFORE_IN: 'Clock-out must be after clock-in.',
  TOO_LONG: 'A shift can’t be longer than 24 hours.',
  IN_THE_FUTURE: 'Clock-out can’t be in the future.',
  INVALID_BREAK: 'The break must be shorter than the shift.',
  WRONG_DAY: 'Those times belong to a different business day. Pick that day instead.',
  OVERLAPS_ANOTHER_ENTRY: 'Those times overlap another shift for this person.',
  ENTRY_NOT_FOUND: 'That shift no longer exists.',
  ENTRY_GONE: 'That shift no longer exists.',
  ALREADY_PENDING: 'A correction for this is already waiting for approval.',
  ALREADY_DECIDED: 'This was already approved or rejected.',
  INVALID_PERIOD: 'Those dates don’t match your pay period. Pick a period from the list.',
  PERIOD_NOT_STARTED: 'That pay period hasn’t started yet.',
  RUN_FINALISED: 'This pay run is approved. Reopen it to make changes.',
  NOT_DRAFT: 'Only a draft can be changed this way.',
  NOT_APPROVED: 'Only an approved pay run can be reopened.',
  HAS_PAID_PEOPLE: 'Someone in this run is already marked paid. Undo that first.',
  LEGACY_RUN: 'Pay made with the earlier Payroll page can’t be reopened.',
  PERIOD_NOT_FINISHED: 'Approve on or after the last day of the period, so its attendance is complete.',
  NEGATIVE_PAY: 'Deductions are more than pay for: ',
  NOT_PAYABLE: 'Only approved pay that isn’t paid yet can be marked paid.',
  NOT_PAID: 'This isn’t marked paid.',
  METHOD_REQUIRED: 'Choose how it was paid.',
  INVALID_AMOUNT: 'Enter an amount above zero.',
  NOTE_REQUIRED: 'Add a short note.',
  INVALID_KIND: 'Choose a type.',
  TOO_MANY_TIERS: 'Up to 6 tiers.',
  INVALID_TIER: 'Each tier needs a rate between 0 and 100%.',
  FIRST_TIER_FROM_ZERO: 'The first tier must start at 0.',
  DUPLICATE_TIER: 'Two tiers start at the same amount.',
  TOO_MANY_TARGETS: 'Up to 6 targets.',
  INVALID_TARGET: 'Each target needs sales above zero and a bonus.',
  INVALID_RATE: 'Enter a valid rate (a % can’t be over 100).',
  RULE_EXISTS: 'There’s already a rule for this item and person. Edit that one.',
  INVALID_DATES: 'Choose a shorter date range.',
}

/** a database error → a sentence for the person */
export function apError(e: { message?: string; details?: string | null } | string | null | undefined): string {
  const msg = typeof e === 'string' ? e : e?.message ?? ''
  const details = typeof e === 'string' ? '' : e?.details ?? ''
  const code = MESSAGES[msg] ? msg : Object.keys(MESSAGES).filter((k) => msg.includes(k)).sort((a, b) => b.length - a.length)[0]
  if (!code) return msg || 'Something went wrong. Try again.'
  if (code === 'NEGATIVE_PAY') return MESSAGES[code] + (details || 'some people') + '. Lower an advance or deduction, or date it in a later period.'
  if (code === 'WRONG_DAY' && details) return `Those times belong to ${details}. Pick that day instead.`
  if (code === 'OPEN_FROM_EARLIER' && details) return `Still clocked in from ${details}. Fix that day with a correction first.`
  return MESSAGES[code]
}

/** can the person do this, from the module context the database returned */
export const has = (ctx: Pick<ApContext, 'perms'> | null | undefined, p: ApPerm) => !!ctx?.perms.includes(p)

/** earnings breakdown rows for a payslip / review, in order, without empty rows */
export function earningsRows(i: PayItem): { label: string; amount: number }[] {
  const rows: { label: string; amount: number }[] = []
  const gross = Number(i.base_pay) + Number(i.attendance_deduction)
  if (i.pay_type !== 'commission') rows.push({ label: i.pay_type === 'monthly' ? 'Salary' : i.pay_type === 'daily' ? 'Day pay' : 'Hours worked', amount: gross })
  if (Number(i.attendance_deduction)) rows.push({ label: i.pay_type === 'monthly' ? 'Absence and leave deductions' : 'Late deductions', amount: -Number(i.attendance_deduction) })
  if (Number(i.overtime_pay)) rows.push({ label: 'Overtime', amount: Number(i.overtime_pay) })
  if (Number(i.service_commission)) rows.push({ label: 'Service commission', amount: Number(i.service_commission) })
  if (Number(i.product_commission)) rows.push({ label: 'Product commission', amount: Number(i.product_commission) })
  if (Number(i.commission_clawback)) rows.push({ label: 'Commission on refunded sales', amount: Number(i.commission_clawback) })
  if (Number(i.target_bonus)) rows.push({ label: 'Target bonus', amount: Number(i.target_bonus) })
  if (Number(i.bonuses)) rows.push({ label: 'Bonuses', amount: Number(i.bonuses) })
  if (Number(i.allowances)) rows.push({ label: 'Allowances', amount: Number(i.allowances) })
  return rows
}
export function deductionRows(i: PayItem): { label: string; amount: number }[] {
  const rows: { label: string; amount: number }[] = []
  if (Number(i.deductions)) rows.push({ label: 'Deductions', amount: Number(i.deductions) })
  if (Number(i.advances)) rows.push({ label: 'Advances taken back', amount: Number(i.advances) })
  return rows
}
