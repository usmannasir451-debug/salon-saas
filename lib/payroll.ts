/**
 * Monthly fixed-salary calculation from attendance, following the salon's own pay rules.
 * Pure (no database), so it can be tested and reused.
 *
 * Rules the owner chooses (Payroll → Pay rules):
 *  - day_basis: a day's pay = monthly salary ÷ the salon's working days (default) or ÷ calendar days
 *  - absent:    deduct a day's pay, or no deduction
 *  - half_day:  deduct half a day's pay, or no deduction
 *  - leave:     paid, unpaid, or paid up to the person's yearly leave allowance
 *  - holiday:   paid or unpaid
 *  - unmarked:  a working day with no attendance record counts as worked (default) or as absent
 *
 * Each date has one attendance status, and only working days within employment are looked at,
 * so nothing is ever deducted twice. People who join mid-month are paid from their start date.
 */

export type AttendanceStatus = 'present' | 'half_day' | 'absent' | 'leave' | 'holiday'

export type PayPolicy = {
  day_basis: 'working_days' | 'calendar_days'
  absent: 'deduct' | 'none'
  half_day: 'deduct_half' | 'none'
  leave: 'paid' | 'unpaid' | 'allowance'
  holiday: 'paid' | 'unpaid'
  unmarked: 'paid' | 'absent'
}

export const DEFAULT_POLICY: PayPolicy = {
  day_basis: 'working_days', absent: 'deduct', half_day: 'deduct_half', leave: 'paid', holiday: 'paid', unmarked: 'paid',
}

export function normalizePolicy(raw: unknown): PayPolicy {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<Record<keyof PayPolicy, string>>
  const pick = <K extends keyof PayPolicy>(k: K, allowed: PayPolicy[K][]): PayPolicy[K] =>
    (allowed as string[]).includes(r[k] ?? '') ? (r[k] as PayPolicy[K]) : DEFAULT_POLICY[k]
  return {
    day_basis: pick('day_basis', ['working_days', 'calendar_days']),
    absent: pick('absent', ['deduct', 'none']),
    half_day: pick('half_day', ['deduct_half', 'none']),
    leave: pick('leave', ['paid', 'unpaid', 'allowance']),
    holiday: pick('holiday', ['paid', 'unpaid']),
    unmarked: pick('unmarked', ['paid', 'absent']),
  }
}

export type PayInput = {
  monthlySalary: number
  year: number
  month: number                 // 0–11
  policy: PayPolicy
  /** weekdays the salon opens (0 = Sunday); empty → Monday–Saturday */
  openWeekdays: number[]
  joiningDate?: string | null   // YYYY-MM-DD
  records: { date: string; status: AttendanceStatus }[]
  leaveAllowance?: number | null  // days per year
  leaveUsedEarlierThisYear?: number
}

export type PayResult = {
  fixed: number
  fullSalary: number
  deduction: number
  dayRate: number
  workingDays: number          // basis days in the month
  employedDays: number         // basis days from the joining date
  counts: Record<AttendanceStatus | 'unmarked', number>
  deductedDays: number
  unpaidLeaveDays: number
  detail: string
}

const iso = (y: number, m: number, d: number) => `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`
const r2 = (n: number) => Math.round(n * 100) / 100

export function calculateFixedPay(input: PayInput): PayResult {
  const { year, month, policy } = input
  const open = new Set(input.openWeekdays.length ? input.openWeekdays : [1, 2, 3, 4, 5, 6])
  const days = new Date(year, month + 1, 0).getDate()
  const isBasis = (d: number) => policy.day_basis === 'calendar_days' || open.has(new Date(year, month, d).getDay())

  const allBasis = Array.from({ length: days }, (_, i) => i + 1).filter(isBasis)
  const startIso = input.joiningDate && input.joiningDate > iso(year, month, 1) ? input.joiningDate : iso(year, month, 1)
  const employed = allBasis.filter((d) => iso(year, month, d) >= startIso)

  const byDate = new Map(input.records.map((r) => [r.date, r.status]))
  const counts: PayResult['counts'] = { present: 0, half_day: 0, absent: 0, leave: 0, holiday: 0, unmarked: 0 }
  let deducted = 0
  let unpaidLeave = 0
  let leaveUsed = input.leaveUsedEarlierThisYear ?? 0
  const allowance = input.leaveAllowance ?? 0

  for (const d of employed) {
    const status = byDate.get(iso(year, month, d)) ?? 'unmarked'
    counts[status]++
    switch (status) {
      case 'absent': if (policy.absent === 'deduct') deducted += 1; break
      case 'half_day': if (policy.half_day === 'deduct_half') deducted += 0.5; break
      case 'holiday': if (policy.holiday === 'unpaid') deducted += 1; break
      case 'unmarked': if (policy.unmarked === 'absent' && policy.absent === 'deduct') deducted += 1; break
      case 'leave':
        if (policy.leave === 'unpaid') { deducted += 1; unpaidLeave++ }
        else if (policy.leave === 'allowance') {
          leaveUsed++
          if (leaveUsed > allowance) { deducted += 1; unpaidLeave++ }
        }
        break
      default: break
    }
  }

  const salary = Number(input.monthlySalary) || 0
  const dayRate = allBasis.length ? salary / allBasis.length : 0
  const earned = dayRate * employed.length
  const deduction = Math.min(earned, dayRate * deducted)
  const fixed = r2(Math.max(0, earned - deduction))

  const parts = [`${employed.length}${employed.length !== allBasis.length ? ` of ${allBasis.length}` : ''} working days`]
  for (const [k, label] of [['present', 'present'], ['half_day', 'half day'], ['absent', 'absent'], ['leave', 'leave'], ['holiday', 'holiday'], ['unmarked', 'not marked']] as const) {
    if (counts[k]) parts.push(`${counts[k]} ${label}`)
  }
  if (unpaidLeave) parts.push(`${unpaidLeave} unpaid leave`)
  if (deducted) parts.push(`${deducted} day${deducted === 1 ? '' : 's'} deducted`)

  return {
    fixed, fullSalary: r2(salary), deduction: r2(deduction), dayRate: r2(dayRate),
    workingDays: allBasis.length, employedDays: employed.length, counts,
    deductedDays: deducted, unpaidLeaveDays: unpaidLeave, detail: parts.join(' · '),
  }
}
