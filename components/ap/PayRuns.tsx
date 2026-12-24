'use client'
// Pay runs: work out pay for a period, review each person's breakdown, approve, mark paid, payslips.
import { Fragment, useCallback, useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { ArrowLeft, ChevronDown, ChevronRight, Download, FileText, RefreshCw } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { PageLoader } from '@/components/brand/BrandLoader'
import { useConfirm } from '@/components/ConfirmProvider'
import { csvBlob, download } from '@/lib/xlsx'
import { downloadPayslips, type PayslipData } from '@/lib/payslip'
import { apError, deductionRows, earningsRows, FREQ_LABEL, hm, PAY_TYPE_LABEL, periodLabel, RUN_CLS, RUN_LABEL, ADJ_LABEL,
  type Adjustment, type PayItem, type PayLine, type Period, type RunSummary } from '@/lib/ap'
import { useAp, Empty, Field, inputCls, selCls } from './ApShell'

export function PayRuns({ branches, openRun, setOpenRun }: { branches: { id: string; name: string }[]; openRun: string | null; setOpenRun: (id: string | null) => void }) {
  const { ctx, can, money } = useAp()
  const [runs, setRuns] = useState<RunSummary[] | null>(null)
  const [periods, setPeriods] = useState<Period[]>([])
  const [pick, setPick] = useState(0)
  const mine = ctx.branches
  const shown = mine ? branches.filter((b) => mine.includes(b.id)) : branches
  const [branch, setBranch] = useState(mine && shown[0] ? shown[0].id : '')
  const [working, setWorking] = useState(false)

  const load = useCallback(async () => {
    const { data, error } = await createClient().rpc('payroll_runs_list', { p_limit: 60 })
    if (error) { toast.error(apError(error)); setRuns([]); return }
    setRuns(data as RunSummary[])
  }, [])
  useEffect(() => { void load() }, [load])
  useEffect(() => {
    // the current period and the five before it, from the salon's own pay frequency
    void (async () => {
      const list: Period[] = [ctx.period]
      let d = ctx.period.start
      for (let k = 0; k < 5; k++) {
        const prev = new Date(d + 'T00:00:00Z'); prev.setUTCDate(prev.getUTCDate() - 1)
        const { data } = await createClient().rpc('payroll_period_of', { p_date: prev.toISOString().slice(0, 10) })
        if (!data) break
        list.push(data as Period); d = (data as Period).start
      }
      setPeriods(list); setPick(list.length > 1 && ctx.today > ctx.period.start ? 1 : 0)
    })()
  }, [ctx.period, ctx.today])
  useEffect(() => { if (branches.length && mine && !branch && shown[0]) setBranch(shown[0].id) }, [branches, mine, branch, shown])

  async function generate() {
    const p = periods[pick]
    if (!p) return
    setWorking(true)
    const { data, error } = await createClient().rpc('payroll_generate', { p_start: p.start, p_end: p.end, p_branch: branch || null })
    setWorking(false)
    if (error) { toast.error(apError(error)); return }
    const r = data as { run_id: string | null; people: number; skipped: { name: string; reason: string }[] }
    if (!r.run_id) { toast.info('Nobody has pay to work out for this period. Set up pay in Pay setup.'); return }
    toast.success(`Pay worked out for ${r.people} ${r.people === 1 ? 'person' : 'people'}${r.skipped.length ? ` · ${r.skipped.length} already in another run` : ''}`)
    await load(); setOpenRun(r.run_id)
  }

  if (openRun) return <RunDetail runId={openRun} onBack={() => { setOpenRun(null); void load() }} branches={branches} />
  return (
    <div className="space-y-4">
      {can('payroll_generate') && (
        <div className="flex flex-wrap items-end gap-3 rounded-lg border border-gray-200 bg-white p-4">
          <Field label="Pay period">
            <select className={`${selCls} min-w-[220px]`} value={pick} onChange={(e) => setPick(Number(e.target.value))}>
              {periods.map((p, k) => <option key={p.start} value={k}>{periodLabel(p.start, p.end)}{k === 0 ? ' (current)' : ''}</option>)}
            </select>
          </Field>
          {shown.length > 0 && (
            <Field label="Who">
              <select className={selCls} value={branch} onChange={(e) => setBranch(e.target.value)}>
                {!mine && <option value="">Everyone</option>}
                {shown.map((b) => <option key={b.id} value={b.id}>Staff of {b.name}</option>)}
              </select>
            </Field>
          )}
          <Button onClick={generate} disabled={working || !periods.length}>{working ? 'Working out…' : 'Work out pay'}</Button>
          <p className="basis-full text-xs text-gray-500">Pay is {FREQ_LABEL[ctx.pay_policy?.frequency ?? 'monthly'].toLowerCase()}, from attendance, paid sales and approved adjustments. Working it out again replaces a draft; approved runs are locked.</p>
        </div>
      )}
      {!runs ? <PageLoader className="min-h-[20vh]" /> : runs.length === 0 ? <Empty title="No pay runs yet" body={can('payroll_generate') ? 'Pick a period above and work out pay. You can review everything before approving.' : 'Pay runs appear here once someone works out pay.'} /> : (
        <div className="relative overflow-x-auto rounded-lg border border-gray-200 bg-white">
          <table className="w-full min-w-[760px] text-sm">
            <thead className="border-b border-gray-200 text-left text-gray-600">
              <tr><th className="px-4 py-2.5 font-medium">Period</th><th className="px-4 py-2.5 font-medium">Status</th><th className="px-4 py-2.5 text-right font-medium">People</th>
                <th className="px-4 py-2.5 text-right font-medium">Net pay</th><th className="px-4 py-2.5 text-right font-medium">Still to pay</th><th className="px-4 py-2.5 font-medium">Notes</th></tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {runs.map((r) => (
                <tr key={r.id} className="cursor-pointer hover:bg-gray-50" tabIndex={0} onClick={() => setOpenRun(r.id)} onKeyDown={(e) => { if (e.key === 'Enter') setOpenRun(r.id) }}>
                  <td className="px-4 py-3"><span className="font-medium text-gray-900">{periodLabel(r.period_start, r.period_end)}</span>
                    <span className="block text-xs text-gray-500">{r.branch_name ? `Staff of ${r.branch_name}` : 'Everyone'} · {FREQ_LABEL[r.frequency]}{r.source === 'legacy' ? ' · earlier Payroll page' : ''}</span></td>
                  <td className="px-4 py-3"><span className={`rounded-full px-2 py-0.5 text-xs font-medium ${RUN_CLS[r.status]}`}>{RUN_LABEL[r.status]}</span></td>
                  <td className="px-4 py-3 text-right">{r.people}</td>
                  <td className="px-4 py-3 text-right font-medium text-gray-900">{money(r.net_pay)}</td>
                  <td className="px-4 py-3 text-right">{Number(r.unpaid) && r.status !== 'draft' ? money(r.unpaid) : '—'}</td>
                  <td className="px-4 py-3 text-xs text-gray-600">
                    {r.stale && <span className="mr-2 rounded bg-amber-50 px-1.5 py-0.5 text-amber-800">Changed since worked out</span>}
                    {r.pending_adjustments > 0 && <span className="rounded bg-amber-50 px-1.5 py-0.5 text-amber-800">{r.pending_adjustments} adjustment{r.pending_adjustments === 1 ? '' : 's'} waiting</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

type RunRow = { id: string; period_start: string; period_end: string; frequency: string; branch_id: string | null; status: 'draft' | 'approved' | 'paid'; source: string; generated_at: string; approved_at: string | null }

function RunDetail({ runId, onBack, branches }: { runId: string; onBack: () => void; branches: { id: string; name: string }[] }) {
  const { ctx, can, money } = useAp()
  const askConfirm = useConfirm()
  const [run, setRun] = useState<RunRow | null>(null)
  const [items, setItems] = useState<PayItem[] | null>(null)
  const [summary, setSummary] = useState<RunSummary | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  const [sel, setSel] = useState<Set<string>>(new Set())
  const [payOpen, setPayOpen] = useState(false)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    const sb = createClient()
    const [r, i, l] = await Promise.all([
      sb.from('payroll_runs').select('id, period_start, period_end, frequency, branch_id, status, source, generated_at, approved_at').eq('id', runId).maybeSingle(),
      sb.from('payroll_items').select('*').eq('run_id', runId).order('staff_name'),
      sb.rpc('payroll_runs_list', { p_limit: 200 }),
    ])
    if (!r.data) { toast.error('This pay run isn’t available.'); onBack(); return }
    setRun(r.data as RunRow); setItems((i.data ?? []) as PayItem[])
    setSummary(((l.data ?? []) as RunSummary[]).find((x) => x.id === runId) ?? null)
    setSel(new Set())
  }, [runId, onBack])
  useEffect(() => { void load() }, [load])

  const totals = useMemo(() => (items ?? []).reduce((a, i) => ({
    earnings: a.earnings + Number(i.earnings), less: a.less + Number(i.deductions) + Number(i.advances), net: a.net + Number(i.net_pay),
    paid: a.paid + (i.status === 'paid' ? Number(i.net_pay) : 0), missing: a.missing + (Number(i.missing_punches) > 0 ? 1 : 0),
  }), { earnings: 0, less: 0, net: 0, paid: 0, missing: 0 }), [items])

  if (!run || !items) return <PageLoader className="min-h-[30vh]" />
  const unfinished = run.period_end > ctx.today
  const endLabel = new Date(run.period_end + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' })
  const negative = items.filter((i) => Number(i.net_pay) < 0)
  const branchName = branches.find((b) => b.id === run.branch_id)?.name

  async function act(fn: string, args: Record<string, unknown>, done: string) {
    setBusy(true)
    const { error } = await createClient().rpc(fn, args)
    setBusy(false)
    if (error) { toast.error(apError(error)); return false }
    toast.success(done); await load(); return true
  }
  async function regenerate() { if (!run) return; await act('payroll_generate', { p_start: run.period_start, p_end: run.period_end, p_branch: run.branch_id }, 'Pay worked out again') }
  async function approve() {
    if (!(await askConfirm({ title: 'Approve this pay run?', body: 'Approving locks the period: its attendance and adjustments can’t change unless someone reopens the run.', confirmLabel: 'Approve' }))) return
    await act('payroll_run_approve', { p_run: runId }, 'Pay run approved')
  }
  async function reopen() {
    if (!(await askConfirm({ title: 'Reopen this pay run?', body: run?.source === 'legacy' ? 'This month was made with the earlier Payroll page. Reopening makes it a draft; working it out again uses the new rules (attendance, commission and adjustments). The original figures are kept in your database.' : 'It goes back to draft so it can be worked out again. Attendance for the period unlocks.', confirmLabel: 'Reopen' }))) return
    await act('payroll_run_reopen', { p_run: runId }, 'Reopened as a draft')
  }
  async function discard() {
    if (!(await askConfirm({ title: 'Delete this draft?', body: 'The draft is removed. Attendance, sales and adjustments are not affected — you can work it out again any time.', confirmLabel: 'Delete draft', danger: true }))) return
    if (await act('payroll_run_discard', { p_run: runId }, 'Draft deleted')) onBack()
  }
  async function unpay(i: PayItem) {
    if (!(await askConfirm({ title: `Undo “paid” for ${i.staff_name}?`, body: 'Use this only if the payment was recorded by mistake.', confirmLabel: 'Undo paid' }))) return
    await act('payroll_unmark_paid', { p_item: i.id }, 'Marked not paid')
  }
  async function slips(list: PayItem[]) {
    const sb = createClient()
    const out: PayslipData[] = []
    for (const i of list) {
      const { data, error } = await sb.rpc('payroll_payslip', { p_item: i.id })
      if (error) { toast.error(apError(error)); return }
      out.push(data as PayslipData)
    }
    await downloadPayslips(out, list.length > 1 && run ? `payslips-${run.period_start}.pdf` : undefined)
  }
  function exportCsv() {
    if (!items || !run) return
    const rows: (string | number)[][] = [['Person', 'Pay type', 'Rate', 'Days worked', 'Hours clocked', 'Overtime (h)', 'Base pay', 'Attendance deduction', 'Overtime pay',
      'Service sales', 'Product sales', 'Service commission', 'Product commission', 'Refund clawback', 'Target bonus', 'Bonuses', 'Allowances', 'Deductions', 'Advances', 'Tips', 'Earnings', 'Net pay', 'Status', 'Paid on', 'Paid by']]
    for (const i of items) rows.push([i.staff_name, PAY_TYPE_LABEL[i.pay_type], Number(i.base_rate), Number(i.worked_days ?? 0), +((Number(i.worked_minutes) || 0) / 60).toFixed(2), +((Number(i.overtime_minutes) || 0) / 60).toFixed(2),
      Number(i.base_pay), Number(i.attendance_deduction), Number(i.overtime_pay), Number(i.service_revenue), Number(i.product_revenue), Number(i.service_commission), Number(i.product_commission),
      Number(i.commission_clawback), Number(i.target_bonus), Number(i.bonuses), Number(i.allowances), Number(i.deductions), Number(i.advances), Number(i.tips), Number(i.earnings), Number(i.net_pay),
      RUN_LABEL[i.status], i.paid_on ?? '', i.paid_method ?? ''])
    download(csvBlob(rows), `pay-run-${run.period_start}-to-${run.period_end}.csv`)
  }
  const payable = items.filter((i) => i.status === 'approved')
  const toggle = (id: string) => setSel((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n })

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="ghost" size="sm" className="gap-1" onClick={onBack}><ArrowLeft className="size-4" />Pay runs</Button>
        <h2 className="text-lg font-semibold text-gray-900">{periodLabel(run.period_start, run.period_end)}</h2>
        <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${RUN_CLS[run.status]}`}>{RUN_LABEL[run.status]}</span>
        <span className="text-sm text-gray-500">{branchName ? `Staff of ${branchName}` : 'Everyone'} · worked out {new Date(run.generated_at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: ctx.timezone })}</span>
        <div className="ml-auto flex flex-wrap gap-2">
          {run.status === 'draft' && can('payroll_generate') && <Button variant="outline" size="sm" className="gap-1.5" disabled={busy} onClick={regenerate}><RefreshCw className="size-4" />Work out again</Button>}
          {run.status === 'draft' && can('payroll_generate') && <Button variant="outline" size="sm" disabled={busy} onClick={discard}>Delete draft</Button>}
          {run.status === 'approved' && can('payroll_approve') && !items.some((i) => i.status === 'paid') && <Button variant="outline" size="sm" disabled={busy} onClick={reopen}>Reopen</Button>}
          {can('payroll') && <Button variant="outline" size="sm" className="gap-1.5" onClick={exportCsv}><Download className="size-4" />CSV</Button>}
          {can('payslips') && <Button variant="outline" size="sm" className="gap-1.5" onClick={() => slips(items)}><FileText className="size-4" />All payslips</Button>}
          {run.status === 'draft' && can('payroll_approve') && <Button size="sm" disabled={busy || unfinished || negative.length > 0} onClick={approve}>Approve</Button>}
        </div>
      </div>

      {(summary?.stale || unfinished || (summary?.pending_adjustments ?? 0) > 0 || negative.length > 0 || totals.missing > 0) && (
        <div className="space-y-1 rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5 text-sm text-amber-900">
          {summary?.stale && <p>Something changed after this was worked out (an approved correction or adjustment). Work it out again to include it.</p>}
          {unfinished && run.status === 'draft' && <p>This period isn’t over yet, so these are figures so far. It can be approved from {endLabel}.</p>}
          {(summary?.pending_adjustments ?? 0) > 0 && <p>{summary?.pending_adjustments} adjustment{summary?.pending_adjustments === 1 ? ' is' : 's are'} waiting for approval and not included yet.</p>}
          {negative.length > 0 && <p>Deductions are more than pay for {negative.map((i) => i.staff_name).join(', ')}. Lower an advance or deduction, or date it in a later period, before approving.</p>}
          {totals.missing > 0 && <p>{totals.missing} {totals.missing === 1 ? 'person has' : 'people have'} missing clock-outs in this period: those shifts aren’t counted until corrected.</p>}
        </div>
      )}

      <div className="flex flex-wrap gap-x-8 gap-y-2 text-sm">
        <p><span className="text-gray-500">People</span> <span className="ml-1 font-semibold text-gray-900">{items.length}</span></p>
        <p><span className="text-gray-500">Earnings</span> <span className="ml-1 font-semibold text-gray-900">{money(totals.earnings)}</span></p>
        <p><span className="text-gray-500">Deductions &amp; advances</span> <span className="ml-1 font-semibold text-gray-900">{money(totals.less)}</span></p>
        <p><span className="text-gray-500">Net pay</span> <span className="ml-1 font-semibold text-gray-900">{money(totals.net)}</span></p>
        {run.status !== 'draft' && <p><span className="text-gray-500">Paid</span> <span className="ml-1 font-semibold text-gray-900">{money(totals.paid)}</span></p>}
        {can('payroll_pay') && payable.length > 0 && (
          <div className="ml-auto flex items-center gap-2">
            <button type="button" className="text-xs text-gray-600 underline" onClick={() => setSel(new Set(sel.size === payable.length ? [] : payable.map((i) => i.id)))}>{sel.size === payable.length ? 'Clear' : 'Select all unpaid'}</button>
            <Button size="sm" disabled={!sel.size} onClick={() => setPayOpen(true)}>Mark {sel.size || ''} paid</Button>
          </div>
        )}
      </div>

      <div className="relative overflow-x-auto rounded-lg border border-gray-200 bg-white">
        <table className="w-full min-w-[980px] text-sm">
          <thead className="border-b border-gray-200 text-left text-gray-600">
            <tr>
              {can('payroll_pay') && payable.length > 0 && <th className="w-8 px-3"><span className="sr-only">Select</span></th>}
              <th className="px-3 py-2.5 font-medium">Person</th><th className="px-3 py-2.5 text-right font-medium">Base</th><th className="px-3 py-2.5 text-right font-medium">Overtime</th>
              <th className="px-3 py-2.5 text-right font-medium">Commission</th><th className="px-3 py-2.5 text-right font-medium">Bonuses</th><th className="px-3 py-2.5 text-right font-medium">Deductions</th>
              <th className="px-3 py-2.5 text-right font-medium">Net pay</th><th className="px-3 py-2.5 font-medium">Status</th><th className="px-3 py-2.5"><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {items.map((i) => {
              const comm = Number(i.service_commission) + Number(i.product_commission) + Number(i.commission_clawback)
              const bon = Number(i.bonuses) + Number(i.allowances) + Number(i.target_bonus)
              const less = Number(i.deductions) + Number(i.advances)
              const isOpen = open === i.id
              return (
                <Fragment key={i.id}>
                  <tr className={isOpen ? 'bg-gray-50' : ''}>
                    {can('payroll_pay') && payable.length > 0 && <td className="px-3">{i.status === 'approved' && <input type="checkbox" className="size-4" aria-label={`Select ${i.staff_name}`} checked={sel.has(i.id)} onChange={() => toggle(i.id)} />}</td>}
                    <td className="px-3 py-2.5">
                      <button type="button" className="flex items-center gap-1.5 text-left" onClick={() => setOpen(isOpen ? null : i.id)} aria-expanded={isOpen}>
                        {isOpen ? <ChevronDown className="size-4 text-gray-400" /> : <ChevronRight className="size-4 text-gray-400" />}
                        <span><span className="font-medium text-gray-900">{i.staff_name}</span><span className="block text-xs text-gray-500">{PAY_TYPE_LABEL[i.pay_type]}{Number(i.missing_punches) ? ' · missing clock-out' : ''}</span></span>
                      </button>
                    </td>
                    <td className="px-3 py-2.5 text-right">{i.pay_type === 'commission' ? '—' : money(i.base_pay)}{Number(i.attendance_deduction) > 0 && <span className="block text-xs text-rose-700">−{money(i.attendance_deduction)}</span>}</td>
                    <td className="px-3 py-2.5 text-right">{Number(i.overtime_pay) ? money(i.overtime_pay) : '—'}</td>
                    <td className="px-3 py-2.5 text-right">{comm ? money(comm) : '—'}{Number(i.commission_clawback) < 0 && <span className="block text-xs text-rose-700">incl. {money(i.commission_clawback)} refunds</span>}</td>
                    <td className="px-3 py-2.5 text-right">{bon ? money(bon) : '—'}</td>
                    <td className="px-3 py-2.5 text-right">{less ? <span className="text-rose-700">−{money(less)}</span> : '—'}</td>
                    <td className={`px-3 py-2.5 text-right font-semibold ${Number(i.net_pay) < 0 ? 'text-rose-700' : 'text-gray-900'}`}>{money(i.net_pay)}</td>
                    <td className="px-3 py-2.5"><span className={`rounded-full px-2 py-0.5 text-xs font-medium ${RUN_CLS[i.status]}`}>{RUN_LABEL[i.status]}</span>{i.paid_on && <span className="block text-xs text-gray-500">{i.paid_on}{i.paid_method ? ` · ${i.paid_method}` : ''}</span>}</td>
                    <td className="px-3 py-2.5 text-right whitespace-nowrap">
                      {can('payslips') && <Button size="sm" variant="ghost" className="h-8 gap-1" onClick={() => slips([i])} aria-label={`Payslip for ${i.staff_name}`}><FileText className="size-3.5" />Payslip</Button>}
                      {i.status === 'paid' && can('payroll_pay') && <Button size="sm" variant="ghost" className="h-8" onClick={() => unpay(i)}>Undo paid</Button>}
                    </td>
                  </tr>
                  {isOpen && <tr><td colSpan={10} className="bg-gray-50 px-4 pb-4"><ItemBreakdown item={i} /></td></tr>}
                </Fragment>
              )
            })}
          </tbody>
        </table>
      </div>
      {payOpen && <PayDialog ids={[...sel]} total={items.filter((i) => sel.has(i.id)).reduce((a, i) => a + Number(i.net_pay), 0)} onClose={() => setPayOpen(false)} onDone={() => { setPayOpen(false); void load() }} />}
    </div>
  )
}

function ItemBreakdown({ item: i }: { item: PayItem }) {
  const { money } = useAp()
  const [lines, setLines] = useState<PayLine[] | null>(null)
  const [adj, setAdj] = useState<Adjustment[]>([])
  const [all, setAll] = useState(false)
  useEffect(() => {
    const sb = createClient()
    void sb.from('payroll_lines').select('id, kind, business_date, description, base, rate_type, rate, rule, amount').eq('item_id', i.id).order('business_date').then(({ data }) => setLines((data ?? []) as PayLine[]))
    void sb.from('payroll_adjustments').select('*').eq('item_id', i.id).order('effective_date').then(({ data }) => setAdj((data ?? []) as Adjustment[]))
  }, [i.id])
  const d = i.detail as { day_rate?: number; paid_hours?: number; overtime_rate_hour?: number; overtime_eligible?: boolean; legacy?: boolean; attendance?: string; notes?: string; commission?: { own_rate_pct?: number; own_rate_sales?: number; tiered?: boolean; tier_mode?: string; target_revenue?: number } }
  const shownLines = lines ? (all ? lines : lines.slice(0, 12)) : []
  return (
    <div className="grid gap-4 pt-3 lg:grid-cols-3">
      <div className="space-y-1 text-sm">
        <p className="font-medium text-gray-900">Attendance</p>
        {d.legacy ? <p className="text-gray-600">{d.attendance || 'Worked out with the earlier Payroll page.'}{d.notes ? ` · ${d.notes}` : ''}</p> : (
          <dl className="grid grid-cols-2 gap-x-3 gap-y-0.5 text-gray-700">
            {i.pay_type !== 'commission' && <><dt className="text-gray-500">Days worked</dt><dd>{Number(i.worked_days ?? 0)} of {i.employed_days ?? i.basis_days ?? 0}</dd></>}
            {Number(i.worked_minutes) > 0 && <><dt className="text-gray-500">Hours clocked</dt><dd>{hm(i.worked_minutes)}</dd></>}
            {i.pay_type === 'hourly' && <><dt className="text-gray-500">Hours paid</dt><dd>{d.paid_hours ?? 0}h</dd></>}
            {Number(i.absent_days) > 0 && <><dt className="text-gray-500">Absent</dt><dd>{i.absent_days} day(s)</dd></>}
            {(Number(i.leave_paid_days) > 0 || Number(i.leave_unpaid_days) > 0) && <><dt className="text-gray-500">Leave</dt><dd>{i.leave_paid_days} paid · {i.leave_unpaid_days} unpaid</dd></>}
            {Number(i.late_days) > 0 && <><dt className="text-gray-500">Late</dt><dd>{i.late_days} day(s), {hm(i.late_minutes)}</dd></>}
            {Number(i.overtime_minutes) > 0 && <><dt className="text-gray-500">Overtime</dt><dd>{hm(i.overtime_minutes)}{d.overtime_eligible ? ` at ${money(d.overtime_rate_hour ?? 0)}/h` : ' (not paid: not eligible)'}</dd></>}
            {i.pay_type !== 'commission' && !!d.day_rate && <><dt className="text-gray-500">Day’s pay</dt><dd>{money(d.day_rate)}</dd></>}
            {Number(i.missing_punches) > 0 && <><dt className="text-rose-700">Missing clock-outs</dt><dd className="text-rose-700">{i.missing_punches} (not counted)</dd></>}
          </dl>
        )}
      </div>
      <div className="space-y-1 text-sm">
        <p className="font-medium text-gray-900">Pay</p>
        <dl className="space-y-0.5">
          {earningsRows(i).map((r) => <div key={r.label} className="flex justify-between gap-3"><dt className="text-gray-600">{r.label}</dt><dd className={r.amount < 0 ? 'text-rose-700' : ''}>{money(r.amount)}</dd></div>)}
          {deductionRows(i).map((r) => <div key={r.label} className="flex justify-between gap-3"><dt className="text-gray-600">{r.label}</dt><dd className="text-rose-700">−{money(r.amount)}</dd></div>)}
          <div className="flex justify-between gap-3 border-t border-gray-200 pt-1 font-semibold"><dt>Net pay</dt><dd>{money(i.net_pay)}</dd></div>
          {Number(i.tips) > 0 && <div className="flex justify-between gap-3 text-xs text-gray-500"><dt>Tips {(i.detail as { tips_in_pay?: boolean }).tips_in_pay ? '(included)' : '(paid at the till, not included)'}</dt><dd>{money(i.tips)}</dd></div>}
        </dl>
        {adj.length > 0 && <div className="pt-2"><p className="text-xs font-medium text-gray-700">Adjustments</p>{adj.map((a) => <p key={a.id} className="text-xs text-gray-600">{ADJ_LABEL[a.kind]} {money(a.amount)} · {a.effective_date} · {a.note}</p>)}</div>}
      </div>
      <div className="space-y-1 text-sm">
        <p className="font-medium text-gray-900">Commission</p>
        {d.commission?.tiered && <p className="text-xs text-gray-500">Tiered ({d.commission.tier_mode === 'bracket' ? 'each band at its rate' : 'highest tier reached on all'}): {money(d.commission.own_rate_sales ?? 0)} of sales on their own rate → {d.commission.own_rate_pct}%</p>}
        {!lines ? <p className="text-xs text-gray-500">Loading…</p> : lines.length === 0 ? <p className="text-gray-500">No commission sales.</p> : (
          <>
            <table className="w-full text-xs">
              <tbody className="divide-y divide-gray-100">
                {shownLines.map((l) => (
                  <tr key={l.id}><td className="py-1 pr-2 text-gray-500">{l.business_date?.slice(5)}</td><td className="py-1 pr-2 text-gray-800">{l.description}<span className="block text-gray-400">{l.kind === 'clawback' ? 'refund' : `${money(l.base)} · ${l.rate_type === 'fixed' ? `${money(l.rate ?? 0)} fixed` : `${l.rate}%`} · ${l.rule}`}</span></td><td className={`py-1 text-right ${l.amount < 0 ? 'text-rose-700' : ''}`}>{money(l.amount)}</td></tr>
                ))}
              </tbody>
            </table>
            {lines.length > 12 && <button type="button" className="text-xs text-gray-600 underline" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${lines.length}`}</button>}
          </>
        )}
      </div>
    </div>
  )
}

function PayDialog({ ids, total, onClose, onDone }: { ids: string[]; total: number; onClose: () => void; onDone: () => void }) {
  const { ctx, money } = useAp()
  const [method, setMethod] = useState('Bank transfer'), [date, setDate] = useState(ctx.today), [ref, setRef] = useState('')
  const [saving, setSaving] = useState(false)
  async function save() {
    setSaving(true)
    const { error } = await createClient().rpc('payroll_mark_paid', { p_items: ids, p_method: method, p_paid_on: date, p_reference: ref || null })
    setSaving(false)
    if (error) { toast.error(apError(error)); return }
    toast.success(`${ids.length} marked paid`); onDone()
  }
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>Mark {ids.length} {ids.length === 1 ? 'person' : 'people'} paid · {money(total)}</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <Field label="Paid by"><select className={`${selCls} w-full`} value={method} onChange={(e) => setMethod(e.target.value)}>{['Bank transfer', 'Cash', 'Cheque', 'Mobile wallet', 'Other'].map((m) => <option key={m}>{m}</option>)}</select></Field>
          <Field label="Paid on"><input type="date" className={inputCls} value={date} max={ctx.today} onChange={(e) => setDate(e.target.value)} /></Field>
          <Field label="Reference (optional)" hint="A transfer or cheque number, for your records."><input className={inputCls} value={ref} onChange={(e) => setRef(e.target.value)} /></Field>
          <p className="text-xs text-gray-500">This records the payment; it doesn’t send money.</p>
          <div className="flex justify-end gap-2"><Button variant="outline" onClick={onClose}>Cancel</Button><Button disabled={saving} onClick={save}>Mark paid</Button></div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
