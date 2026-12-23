'use client'

import { useEffect, useState, useMemo } from 'react'
import { format, startOfMonth, endOfMonth, subMonths, parseISO, addDays, subDays } from 'date-fns'
import { pageAll } from '@/lib/supabase/pageAll'
import { toast } from 'sonner'
import { createClient } from '@/lib/supabase/client'
import { formatMoney } from '@/lib/region'
import { useUserContext } from '@/components/RoleContext'
import type { StaffMember, PayrollEntry } from '@/lib/types'
import { calculateFixedPay, DEFAULT_POLICY, normalizePolicy, type AttendanceStatus, type PayPolicy } from '@/lib/payroll'
import {
  Wallet, Loader2, CheckCircle2, ChevronLeft, ChevronRight, RefreshCw, Hourglass, SlidersHorizontal,
  TrendingUp, Users,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

const SALARY_TYPE_CONFIG = {
  fixed:      { label: 'Fixed',     color: 'bg-blue-50 text-blue-700 border-blue-200' },
  commission: { label: 'Commission', color: 'bg-purple-50 text-purple-700 border-purple-200' },
  both:       { label: 'Fixed + %',  color: 'bg-green-50 text-green-700 border-green-200' },
}

const PAYMENT_METHODS = ['Cash', 'Bank Transfer', 'Other']

function formatCurrency(n: number, currency = 'USD') {
  return formatMoney(Number(n) || 0, currency, typeof navigator !== 'undefined' ? navigator.language : 'en-US')
}

export default function PayrollPage() {
  const { ownerId } = useUserContext()

  const [staffList, setStaffList] = useState<StaffMember[]>([])
  const [payroll, setPayroll] = useState<PayrollEntry[]>([])
  const [currency, setCurrency] = useState('USD')
  const [loading, setLoading] = useState(true)
  const [generating, setGenerating] = useState(false)
  const [selectedMonth, setSelectedMonth] = useState(() => startOfMonth(new Date()))

  // Mark paid dialog
  const [payrollDialogOpen, setPayrollDialogOpen] = useState(false)
  const [editingPayroll, setEditingPayroll] = useState<PayrollEntry | null>(null)
  const [payrollForm, setPayrollForm] = useState({
    fixed_salary:      '',
    revenue_generated: '',
    commission_earned: '',
    total_payable:     '',
    paid_method:       'Cash',
    paid_date:         format(new Date(), 'yyyy-MM-dd'),
    notes:             '',
  })
  const [payrollSaving, setPayrollSaving] = useState(false)
  const [payPolicy, setPayPolicy] = useState<PayPolicy>(DEFAULT_POLICY)
  const [policyOpen, setPolicyOpen] = useState(false)
  const [policyDraft, setPolicyDraft] = useState<PayPolicy>(DEFAULT_POLICY)
  const [policySaving, setPolicySaving] = useState(false)

  useEffect(() => { loadAll() }, [ownerId, selectedMonth]) // eslint-disable-line react-hooks/exhaustive-deps

  async function loadAll() {
    setLoading(true)
    const supabase = createClient()
    const monthStr = format(selectedMonth, 'yyyy-MM-01')

    const [profileRes, staffRes, payrollRes] = await Promise.all([
      supabase.from('profiles').select('salon_currency').eq('id', ownerId).single(),
      supabase.from('staff').select('*').eq('user_id', ownerId).eq('is_active', true).order('name'),
      supabase.from('payroll_entries').select('*, staff(id,name)').eq('user_id', ownerId).eq('month', monthStr),
    ])

    setCurrency(profileRes.data?.salon_currency ?? 'USD')
    const pol = await supabase.from('profiles').select('payroll_policy').eq('id', ownerId).single()
    setPayPolicy(normalizePolicy(pol.error ? null : pol.data?.payroll_policy))
    setStaffList((staffRes.data as StaffMember[]) ?? [])
    setPayroll((payrollRes.data as unknown as PayrollEntry[]) ?? [])
    setLoading(false)
  }

  function prevMonth() { setSelectedMonth(m => startOfMonth(subMonths(m, 1))) }
  function nextMonth() { setSelectedMonth(m => startOfMonth(subMonths(m, -1))) }

  async function generatePayroll() {
    const staffWithSalary = staffList.filter(s => s.salary_type && (
      (s.salary_type === 'fixed' && Number(s.fixed_amount ?? 0) > 0) ||
      (s.salary_type === 'commission' && Number(s.commission_percentage ?? 0) > 0) ||
      (s.salary_type === 'both' && (Number(s.fixed_amount ?? 0) > 0 || Number(s.commission_percentage ?? 0) > 0))
    ))

    if (staffWithSalary.length === 0) {
      toast.error('No staff with salary configuration. Set up salaries on the Staff page.')
      return
    }

    setGenerating(true)
    const supabase = createClient()
    const monthStart = format(selectedMonth, 'yyyy-MM-dd')
    const monthEnd   = format(endOfMonth(selectedMonth), 'yyyy-MM-dd')
    const monthStr   = format(selectedMonth, 'yyyy-MM-01')

    // A sale's month is decided in the salon's own time zone, not UTC — otherwise a
    // late-night sale on the 1st or last day lands in the wrong month's pay. We widen
    // the timestamp window by a day each side and keep only the rows whose local date
    // falls in the month. (Appointments use a plain date, so they need no conversion.)
    const { data: tzRow } = await supabase.from('profiles').select('salon_timezone').eq('id', ownerId).single()
    const tz = (tzRow as { salon_timezone?: string | null } | null)?.salon_timezone || 'UTC'
    const localDay = (ts: string) => { try { return new Date(ts).toLocaleDateString('en-CA', { timeZone: tz }) } catch { return (ts || '').slice(0, 10) } }
    const inMonth = (ts?: string | null) => { const d = ts ? localDay(ts) : ''; return d >= monthStart && d <= monthEnd }
    const winFrom = format(subDays(parseISO(monthStart), 1), 'yyyy-MM-dd') + 'T00:00:00'
    const winTo   = format(addDays(parseISO(monthEnd), 1), 'yyyy-MM-dd') + 'T23:59:59'

    // Revenue per staff and attendance for the month
    const [apptRes, walkinResAll, attendanceRes] = await Promise.all([
      pageAll(() => supabase.from('appointments')
        .select('id, staff_id, services(price)')
        .eq('user_id', ownerId).eq('status', 'completed')
        .gte('appointment_date', monthStart).lte('appointment_date', monthEnd)),
      pageAll(() => supabase.from('walk_ins')
        .select('staff_id, total, service_total, appointment_id, created_at')
        .eq('user_id', ownerId).neq('payment_status', 'refunded')
        .gte('created_at', winFrom).lte('created_at', winTo)),
      supabase.from('attendance')
        .select('staff_id, status, date')
        .eq('owner_id', ownerId)
        .gte('date', monthStart).lte('date', monthEnd),
    ])
    type WRow = { staff_id?: string | null; total?: number | null; service_total?: number | null; appointment_id?: string | null; created_at?: string | null }
    const walkinRes = { data: ((walkinResAll.data ?? []) as WRow[]).filter((w) => inMonth(w.created_at)) }
    // tips (paid sales only), assigned per stylist at checkout
    const tipsResAll = await pageAll(() =>
      supabase.from('walk_in_tips').select('staff_id, amount, walk_ins!inner(payment_status, created_at)')
      .eq('owner_id', ownerId).eq('walk_ins.payment_status', 'paid')
      .gte('walk_ins.created_at', winFrom).lte('walk_ins.created_at', winTo))
    const tipsMap: Record<string, number> = {}
    type TipRow = { staff_id: string | null; amount: number; walk_ins?: { created_at?: string | null } | { created_at?: string | null }[] }
    for (const t of (tipsResAll.error ? [] : tipsResAll.data ?? []) as TipRow[]) {
      const wi = Array.isArray(t.walk_ins) ? t.walk_ins[0] : t.walk_ins
      if (t.staff_id && inMonth(wi?.created_at)) tipsMap[t.staff_id] = Math.round(((tipsMap[t.staff_id] ?? 0) + Number(t.amount)) * 100) / 100
    }
    const [hoursRes, existingRes, leaveRes] = await Promise.all([
      supabase.from('business_hours').select('*').eq('owner_id', ownerId),
      supabase.from('payroll_entries').select('staff_id, is_paid').eq('user_id', ownerId).eq('month', monthStr),
      payPolicy.leave === 'allowance'
        ? supabase.from('attendance').select('staff_id').eq('owner_id', ownerId).eq('status', 'leave')
            .gte('date', `${selectedMonth.getFullYear()}-01-01`).lt('date', monthStart)
        : Promise.resolve({ data: [] as { staff_id: string }[] }),
    ])
    // days switched off (27 Dec) aren't open days
    const openWeekdays = Array.from(new Set(((hoursRes.data ?? []) as { weekday: number; is_open?: boolean | null }[]).filter((h) => h.is_open !== false).map((h) => h.weekday)))
    const paidAlready = new Set(((existingRes.data ?? []) as { staff_id: string; is_paid: boolean }[]).filter((e) => e.is_paid).map((e) => e.staff_id))
    const leaveBefore: Record<string, number> = {}
    for (const r of (leaveRes.data ?? []) as { staff_id: string }[]) leaveBefore[r.staff_id] = (leaveBefore[r.staff_id] ?? 0) + 1

    const revenueMap: Record<string, number> = {}
    const checkedOut = new Set((walkinRes.data ?? []).map((w: { appointment_id?: string | null }) => w.appointment_id).filter(Boolean))
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(apptRes.data ?? []).forEach((a: any) => {
      if (checkedOut.has(a.id)) return // counted through its checkout sale
      if (a.staff_id) revenueMap[a.staff_id] = (revenueMap[a.staff_id] ?? 0) + Number(a.services?.price ?? 0)
    })
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(walkinRes.data ?? []).forEach((w: any) => {
      if (w.staff_id) revenueMap[w.staff_id] = (revenueMap[w.staff_id] ?? 0) + Number(w.service_total ?? w.total ?? 0) // services only — retail products earn no commission
    })

    // Attendance per person, one status per date
    const attByStaff: Record<string, { date: string; status: AttendanceStatus }[]> = {}
    for (const r of (attendanceRes.data ?? []) as { staff_id: string; status: AttendanceStatus; date: string }[]) {
      (attByStaff[r.staff_id] ??= []).push({ date: r.date, status: r.status })
    }

    const toGenerate = staffWithSalary.filter((st) => !paidAlready.has(st.id))
    const skipped = staffWithSalary.length - toGenerate.length
    const entries = toGenerate.map(staff => {
      const revenue   = revenueMap[staff.id] ?? 0
      const fixedBase = ['fixed', 'both'].includes(staff.salary_type ?? '') ? Number(staff.fixed_amount ?? 0) : 0
      const commission = ['commission', 'both'].includes(staff.salary_type ?? '')
        ? Math.round(revenue * Number(staff.commission_percentage ?? 0)) / 100 : 0

      const pay = calculateFixedPay({
        monthlySalary: fixedBase, year: selectedMonth.getFullYear(), month: selectedMonth.getMonth(), policy: payPolicy,
        openWeekdays, joiningDate: staff.joining_date, records: attByStaff[staff.id] ?? [],
        leaveAllowance: staff.leave_allowance, leaveUsedEarlierThisYear: leaveBefore[staff.id] ?? 0,
      })
      const partMonth = pay.employedDays < pay.workingDays
      const hasAttendance = (attByStaff[staff.id] ?? []).length > 0
      return {
        user_id: ownerId, staff_id: staff.id, month: monthStr,
        fixed_salary: pay.fixed, revenue_generated: revenue, commission_earned: commission,
        total_payable: Math.round((pay.fixed + commission) * 100) / 100,
        prorata_pct: partMonth ? Math.round((pay.employedDays / pay.workingDays) * 1000) / 10 : null,
        prorata_detail: partMonth && staff.joining_date ? `Joined ${format(parseISO(staff.joining_date), 'dd MMM')}: paid for ${pay.employedDays} of ${pay.workingDays} days` : null,
        attendance_present_days: fixedBase > 0 && (hasAttendance || pay.deductedDays) ? Math.round(pay.employedDays - pay.deductedDays) : null,
        attendance_working_days: fixedBase > 0 && (hasAttendance || pay.deductedDays) ? pay.workingDays : null,
        attendance_deduction: pay.deduction > 0 ? pay.deduction : null,
        attendance_detail: fixedBase > 0 && (hasAttendance || pay.deductedDays) ? pay.detail : null,
        ...(tipsResAll.error ? {} : { tips: tipsMap[staff.id] ?? 0 }),
        deduction_breakdown: fixedBase > 0 ? { ...pay.counts, deducted_days: pay.deductedDays, unpaid_leave_days: pay.unpaidLeaveDays, day_rate: pay.dayRate, policy: payPolicy } : null,
        is_paid: false,
      }
    })

    if (entries.length === 0) {
      toast.info('Everyone this month is already marked paid — nothing to recalculate.')
      setGenerating(false)
      return
    }
    let { error } = await supabase.from('payroll_entries')
      .upsert(entries, { onConflict: 'user_id,staff_id,month', ignoreDuplicates: false })
    if (error && /deduction_breakdown/.test(error.message)) {
      // database without the 20261130 update
      ({ error } = await supabase.from('payroll_entries')
        .upsert(entries.map(({ deduction_breakdown: _d, ...e }) => { void _d; return e }), { onConflict: 'user_id,staff_id,month', ignoreDuplicates: false }))
    }

    if (error) toast.error(error.message)
    else toast.success(`Payroll calculated for ${entries.length} staff member(s)${skipped ? ` — ${skipped} already paid, left unchanged` : ''}`)
    setGenerating(false)
    await loadAll()
  }

  async function savePolicy() {
    setPolicySaving(true)
    const { error } = await createClient().from('profiles').update({ payroll_policy: policyDraft }).eq('id', ownerId)
    setPolicySaving(false)
    if (error) { toast.error(/payroll_policy/.test(error.message) ? 'Run the 20261130 database update in Supabase first.' : error.message); return }
    setPayPolicy(policyDraft); setPolicyOpen(false)
    toast.success('Pay rules saved — click Generate Payroll to recalculate this month')
  }

  function openMarkPaid(entry: PayrollEntry) {
    setEditingPayroll(entry)
    setPayrollForm({
      fixed_salary:      String(entry.fixed_salary),
      revenue_generated: String(entry.revenue_generated),
      commission_earned: String(entry.commission_earned),
      total_payable:     String(entry.total_payable),
      paid_method:       'Cash',
      paid_date:         format(new Date(), 'yyyy-MM-dd'),
      notes:             entry.notes ?? '',
    })
    setPayrollDialogOpen(true)
  }

  async function handleMarkPaid(e: React.FormEvent) {
    e.preventDefault()
    if (!editingPayroll) return
    setPayrollSaving(true)
    const supabase = createClient()
    const { error } = await supabase.from('payroll_entries').update({
      fixed_salary:      parseFloat(payrollForm.fixed_salary || '0'),
      revenue_generated: parseFloat(payrollForm.revenue_generated || '0'),
      commission_earned: parseFloat(payrollForm.commission_earned || '0'),
      total_payable:     parseFloat(payrollForm.total_payable || '0'),
      is_paid:           true,
      paid_date:         payrollForm.paid_date,
      paid_method:       payrollForm.paid_method,
      notes:             payrollForm.notes.trim() || null,
    }).eq('id', editingPayroll.id)

    if (error) toast.error(error.message)
    else toast.success('Salary marked as paid')
    setPayrollDialogOpen(false)
    setPayrollSaving(false)
    await loadAll()
  }

  const totalPayable  = useMemo(() => payroll.reduce((s, p) => s + Number(p.total_payable), 0), [payroll])
  const totalPaid     = useMemo(() => payroll.filter(p => p.is_paid).reduce((s, p) => s + Number(p.total_payable), 0), [payroll])
  const staffSalaryMap = useMemo(() => Object.fromEntries(staffList.map(s => [s.id, s])), [staffList])

  // Staff without salary configuration
  const unconfiguredStaff = useMemo(() =>
    staffList.filter(s => !s.salary_type || (
      Number(s.fixed_amount ?? 0) === 0 && Number(s.commission_percentage ?? 0) === 0
    )), [staffList])

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto space-y-6">

      {/* Header */}
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <Wallet className="w-5 h-5 text-primary" />
            <h1 className="text-2xl font-bold text-gray-900">Payroll</h1>
          </div>
          <p className="text-gray-500 text-sm">Calculate and manage monthly staff salaries</p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" onClick={() => { setPolicyDraft(payPolicy); setPolicyOpen(true) }} className="gap-2">
            <SlidersHorizontal className="w-4 h-4" /> Pay rules
          </Button>
          <Button onClick={generatePayroll} className="bg-primary hover:bg-primary/90 gap-2" disabled={generating}>
            {generating ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />}
            Generate Payroll
          </Button>
        </div>
      </div>

      {/* Month navigation */}
      <div className="flex items-center gap-3">
        <button onClick={prevMonth} className="p-1.5 rounded-lg hover:bg-gray-100 transition-colors">
          <ChevronLeft className="w-4 h-4 text-gray-600" />
        </button>
        <span className="font-semibold text-gray-900 min-w-[130px] text-center">{format(selectedMonth, 'MMMM yyyy')}</span>
        <button onClick={nextMonth} className="p-1.5 rounded-lg hover:bg-gray-100 transition-colors">
          <ChevronRight className="w-4 h-4 text-gray-600" />
        </button>
      </div>

      {/* Unconfigured staff warning */}
      {unconfiguredStaff.length > 0 && (
        <div className="bg-yellow-50 border border-yellow-200 rounded-xl p-3 flex items-start gap-3">
          <Users className="w-4 h-4 text-yellow-500 flex-shrink-0 mt-0.5" />
          <div className="flex-1">
            <p className="text-sm text-yellow-800 font-medium">
              {unconfiguredStaff.length} staff member{unconfiguredStaff.length !== 1 ? 's' : ''} without salary configuration:
            </p>
            <p className="text-xs text-yellow-700 mt-0.5">
              {unconfiguredStaff.map(s => s.name).join(', ')}
            </p>
          </div>
          <a href="/staff" className="text-xs text-yellow-700 underline font-medium whitespace-nowrap">Set up on Staff page →</a>
        </div>
      )}

      {/* Stats */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {[
          { label: 'Total Payable',    value: formatCurrency(totalPayable, currency),          icon: Wallet,       color: 'text-primary',    bg: 'bg-primary/10' },
          { label: 'Paid',             value: formatCurrency(totalPaid, currency),              icon: CheckCircle2, color: 'text-green-600',  bg: 'bg-green-50' },
          { label: 'Pending',          value: formatCurrency(totalPayable - totalPaid, currency), icon: Hourglass,  color: 'text-orange-500', bg: 'bg-orange-50' },
          { label: 'Staff on Payroll', value: String(payroll.length),                          icon: TrendingUp,   color: 'text-blue-500',   bg: 'bg-blue-50' },
        ].map(s => (
          <Card key={s.label} className="border-gray-100">
            <CardContent className="pt-5 pb-4">
              <div className={`w-10 h-10 rounded-xl ${s.bg} flex items-center justify-center mb-3`}>
                <s.icon className={`w-5 h-5 ${s.color}`} />
              </div>
              <p className="text-xl font-bold text-gray-900 leading-tight">{s.value}</p>
              <p className="text-xs text-gray-500">{s.label}</p>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* Payroll entries */}
      <Card className="border-gray-100">
        <CardHeader className="pb-3 border-b border-gray-50">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <CardTitle className="text-base">Payroll — {format(selectedMonth, 'MMMM yyyy')}</CardTitle>
            <Button onClick={generatePayroll} variant="outline" size="sm" disabled={generating}
              className="gap-1.5 text-primary border-primary/30 hover:bg-primary/5">
              {generating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
              Regenerate
            </Button>
          </div>
        </CardHeader>
        <CardContent className="pt-4">
          {loading ? (
            <div className="flex items-center justify-center h-32">
              <Loader2 className="w-5 h-5 text-primary animate-spin" />
            </div>
          ) : payroll.length === 0 ? (
            <div className="text-center py-10">
              <Wallet className="w-10 h-10 text-gray-200 mx-auto mb-3" />
              <p className="text-gray-500">No payroll entries for this month</p>
              <p className="text-xs text-gray-400 mt-1">
                Click &quot;Generate Payroll&quot; to auto-calculate based on staff salary settings
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {payroll.map(entry => {
                const staffRecord = staffSalaryMap[entry.staff_id]
                const salaryTypeCfg = SALARY_TYPE_CONFIG[staffRecord?.salary_type ?? 'fixed']
                return (
                  <div key={entry.id} className="p-4 rounded-xl border border-gray-100 hover:border-gray-200 transition-colors">
                    <div className="flex items-start gap-3">
                      {/* Avatar */}
                      <div className={`w-10 h-10 rounded-xl flex items-center justify-center flex-shrink-0 ${entry.is_paid ? 'bg-green-100' : 'bg-orange-50'}`}>
                        <span className={`text-sm font-bold ${entry.is_paid ? 'text-green-700' : 'text-orange-600'}`}>
                          {entry.staff?.name?.[0]?.toUpperCase() ?? '?'}
                        </span>
                      </div>

                      <div className="flex-1 min-w-0">
                        {/* Name + badges */}
                        <div className="flex items-center gap-2 flex-wrap mb-1">
                          <p className="text-sm font-semibold text-gray-900">{entry.staff?.name}</p>
                          {staffRecord?.salary_type && (
                            <Badge className={`text-[10px] border ${salaryTypeCfg.color}`}>{salaryTypeCfg.label}</Badge>
                          )}
                          <Badge className={entry.is_paid
                            ? 'bg-green-50 text-green-700 border-green-200'
                            : 'bg-orange-50 text-orange-700 border-orange-200'}>
                            {entry.is_paid ? 'Paid' : 'Pending'}
                          </Badge>
                          {entry.is_paid && entry.paid_date && (
                            <span className="text-xs text-gray-400">
                              {format(parseISO(entry.paid_date), 'MMM d')} via {entry.paid_method}
                            </span>
                          )}
                        </div>

                        {/* Salary breakdown */}
                        <div className="flex flex-wrap gap-x-4 gap-y-1 mt-1">
                          {Number(entry.fixed_salary) > 0 && (
                            <div className="flex items-center gap-1 text-xs text-gray-500">
                              <span className="text-gray-400">Fixed:</span>
                              <span className="font-medium text-gray-700">{formatCurrency(Number(entry.fixed_salary), currency)}</span>
                            </div>
                          )}
                          {Number(entry.revenue_generated) > 0 && (
                            <div className="flex items-center gap-1 text-xs text-gray-500">
                              <span className="text-gray-400">Revenue:</span>
                              <span className="font-medium text-gray-700">{formatCurrency(Number(entry.revenue_generated), currency)}</span>
                            </div>
                          )}
                          {Number(entry.commission_earned) > 0 && (
                            <div className="flex items-center gap-1 text-xs text-gray-500">
                              <span className="text-gray-400">Commission:</span>
                              <span className="font-medium text-green-700">{formatCurrency(Number(entry.commission_earned), currency)}</span>
                            </div>
                          )}
                          {staffRecord?.joining_date && (
                            <div className="flex items-center gap-1 text-xs text-gray-400">
                              <span>Joined: {new Date(staffRecord.joining_date + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</span>
                            </div>
                          )}
                        </div>

                        {/* Attendance detail */}
                        {entry.attendance_detail && (
                          <div className="text-xs text-indigo-600 font-medium mt-1">
                            {entry.attendance_detail}
                          </div>
                        )}
                        {Number(entry.attendance_deduction ?? 0) > 0 && (
                          <div className="text-xs text-red-500 font-medium">
                            Attendance deduction: -{formatCurrency(Number(entry.attendance_deduction), currency)}
                          </div>
                        )}
                        {/* Pro-rata detail */}
                        {entry.prorata_detail && !entry.attendance_detail && (
                          <p className="text-xs text-orange-500 font-medium mt-1">{entry.prorata_detail}</p>
                        )}
                      </div>

                      {/* Total + action */}
                      <div className="flex flex-col items-end gap-2 flex-shrink-0">
                        <span className="text-base font-bold text-gray-900">{formatCurrency(Number(entry.total_payable), currency)}</span>
                        {Number((entry as { tips?: number }).tips ?? 0) > 0 && (
                          <span className="-mt-1.5 text-[11px] text-gray-500">+ {formatCurrency(Number((entry as { tips?: number }).tips), currency)} tips · pay {formatCurrency(Number(entry.total_payable) + Number((entry as { tips?: number }).tips), currency)}</span>
                        )}
                        {!entry.is_paid && (
                          <Button onClick={() => openMarkPaid(entry)} size="sm"
                            className="bg-primary hover:bg-primary/90 text-xs h-7 px-3">
                            Mark Paid
                          </Button>
                        )}
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Mark Paid Dialog */}
      <Dialog open={policyOpen} onOpenChange={setPolicyOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>Pay rules</DialogTitle></DialogHeader>
          <p className="text-xs text-gray-500 -mt-2">How attendance changes a fixed monthly salary. Commission is never affected. Paid months are never recalculated.</p>
          <div className="space-y-3">
            {([
              ['day_basis', 'A day’s pay is', [['working_days', 'Salary ÷ days the salon is open'], ['calendar_days', 'Salary ÷ all days in the month']]],
              ['absent', 'Absent', [['deduct', 'Deduct a day’s pay'], ['none', 'No deduction']]],
              ['half_day', 'Half day', [['deduct_half', 'Deduct half a day'], ['none', 'No deduction']]],
              ['leave', 'Approved leave', [['paid', 'Paid'], ['allowance', 'Paid up to each person’s yearly leave allowance'], ['unpaid', 'Unpaid (deduct a day)']]],
              ['holiday', 'Holiday', [['paid', 'Paid'], ['unpaid', 'Unpaid (deduct a day)']]],
              ['unmarked', 'Day not marked', [['paid', 'Count as worked'], ['absent', 'Count as absent']]],
            ] as [keyof PayPolicy, string, [string, string][]][]).map(([key, label, opts]) => (
              <div key={key} className="grid grid-cols-[110px_1fr] items-center gap-2">
                <Label className="text-xs">{label}</Label>
                <Select value={policyDraft[key]} onValueChange={(v) => v && setPolicyDraft((d) => ({ ...d, [key]: v } as PayPolicy))}>
                  <SelectTrigger className="h-9 text-xs"><SelectValue /></SelectTrigger>
                  <SelectContent>{opts.map(([v, l]) => <SelectItem key={v} value={v} className="text-xs">{l}</SelectItem>)}</SelectContent>
                </Select>
              </div>
            ))}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPolicyOpen(false)}>Cancel</Button>
            <Button onClick={savePolicy} disabled={policySaving}>{policySaving && <Loader2 className="w-4 h-4 animate-spin mr-1" />}Save rules</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={payrollDialogOpen} onOpenChange={setPayrollDialogOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Mark Paid — {editingPayroll?.staff?.name}</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleMarkPaid} className="space-y-4">
            {/* Breakdown */}
            <div className="bg-gray-50 rounded-xl p-3 space-y-2 border border-gray-100">
              <p className="text-xs font-semibold text-gray-600">Salary Breakdown</p>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label className="text-xs">Fixed Salary</Label>
                  <Input type="number" step="0.01" value={payrollForm.fixed_salary}
                    onChange={e => {
                      const v = e.target.value
                      setPayrollForm(f => ({ ...f, fixed_salary: v, total_payable: String(parseFloat(v || '0') + parseFloat(f.commission_earned || '0')) }))
                    }} className="h-8 text-sm" />
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs">Commission Earned</Label>
                  <Input type="number" step="0.01" value={payrollForm.commission_earned}
                    onChange={e => {
                      const v = e.target.value
                      setPayrollForm(f => ({ ...f, commission_earned: v, total_payable: String(parseFloat(f.fixed_salary || '0') + parseFloat(v || '0')) }))
                    }} className="h-8 text-sm" />
                </div>
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs">Revenue Generated</Label>
                <Input type="number" step="0.01" value={payrollForm.revenue_generated}
                  onChange={e => setPayrollForm(f => ({ ...f, revenue_generated: e.target.value }))} className="h-8 text-sm" />
              </div>
              <div className="pt-1 border-t border-gray-200">
                <div className="flex items-center justify-between">
                  <Label className="text-sm font-semibold">Total Payable</Label>
                  <Input type="number" step="0.01" value={payrollForm.total_payable}
                    onChange={e => setPayrollForm(f => ({ ...f, total_payable: e.target.value }))}
                    className="h-8 text-sm font-bold w-32 text-right" />
                </div>
              </div>
            </div>

            {/* Payment details */}
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>Method</Label>
                <Select value={payrollForm.paid_method} onValueChange={v => setPayrollForm(f => ({ ...f, paid_method: v || 'Cash' }))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {PAYMENT_METHODS.map(m => <SelectItem key={m} value={m}>{m}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label>Date</Label>
                <Input type="date" value={payrollForm.paid_date}
                  onChange={e => setPayrollForm(f => ({ ...f, paid_date: e.target.value }))} />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label>Notes</Label>
              <textarea value={payrollForm.notes} onChange={e => setPayrollForm(f => ({ ...f, notes: e.target.value }))}
                rows={2}
                className="w-full px-3 py-2 text-sm border border-gray-200 rounded-md focus:outline-none focus:ring-2 focus:ring-primary/30 resize-none"
                placeholder="Optional notes..." />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setPayrollDialogOpen(false)}>Cancel</Button>
              <Button type="submit" className="bg-primary hover:bg-primary/90" disabled={payrollSaving}>
                {payrollSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Mark as Paid'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  )
}
