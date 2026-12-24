'use client'
// Staff cost from pay runs (what was actually worked out), and the salon's pay rules.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { createClient } from '@/lib/supabase/client'
import { Button } from '@/components/ui/button'
import { PageLoader } from '@/components/brand/BrandLoader'
import { apError, FREQ_LABEL, periodLabel, type Frequency, type PayPolicyFull } from '@/lib/ap'
import { useAp, Empty, Field, inputCls, selCls } from './ApShell'

type Ins = {
  revenue: number | null
  periods: { period_start: string; period_end: string; people: number; base: number; overtime: number; commission: number; bonuses: number; deductions: number; earnings: number; net_pay: number; paid: number | null }[]
  people: { staff_id: string; name: string; earnings: number; commission: number; overtime: number; sales: number; cost_pct: number | null; periods: number }[]
}
const iso = (d: Date) => d.toISOString().slice(0, 10)

export function PayInsights() {
  const { ctx, money } = useAp()
  const [months, setMonths] = useState(6)
  const [data, setData] = useState<Ins | null>(null)
  const [from, to] = useMemo(() => { const t = new Date(ctx.today + 'T00:00:00Z'); return [iso(new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() - months + 1, 1))), ctx.today] }, [months, ctx.today])
  const load = useCallback(async () => {
    const { data, error } = await createClient().rpc('payroll_insights', { p_from: from, p_to: to })
    if (error) { toast.error(apError(error)); return }
    setData(data as Ins)
  }, [from, to])
  useEffect(() => { setData(null); void load() }, [load])
  const t = useMemo(() => (data?.periods ?? []).reduce((a, p) => ({ earnings: a.earnings + Number(p.earnings), commission: a.commission + Number(p.commission), overtime: a.overtime + Number(p.overtime), bonuses: a.bonuses + Number(p.bonuses) }), { earnings: 0, commission: 0, overtime: 0, bonuses: 0 }), [data])
  const max = Math.max(1, ...(data?.periods ?? []).map((p) => Number(p.earnings)))
  const mbtn = (n: number) => <button key={n} type="button" aria-pressed={months === n} onClick={() => setMonths(n)} className={`h-8 rounded-md px-3 text-[13px] font-medium ${months === n ? 'bg-[#1b1a3f] text-white' : 'text-gray-600 hover:bg-gray-100'}`}>Last {n} months</button>

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-1">{mbtn(3)}{mbtn(6)}{mbtn(12)}</div>
      {!data ? <PageLoader className="min-h-[20vh]" /> : data.periods.length === 0 ? <Empty title="No pay runs in these months" body="Staff cost appears here once pay is worked out." /> : (
        <>
          <div className="grid gap-3 sm:grid-cols-4">
            {[['Staff cost', money(t.earnings), 'Earnings before deductions, from pay runs.'],
              ['Of sales', data.revenue ? `${(t.earnings / data.revenue * 100).toFixed(1)}%` : '—', data.revenue ? `Of ${money(data.revenue)} net sales.` : 'Shown to people who can see sales reports, for the whole salon.'],
              ['Commission', money(t.commission), t.earnings ? `${(t.commission / t.earnings * 100).toFixed(0)}% of staff cost.` : ''],
              ['Overtime', money(t.overtime), t.earnings ? `${(t.overtime / t.earnings * 100).toFixed(1)}% of staff cost.` : '']].map(([l, v, h]) => (
              <div key={l} className="rounded-lg border border-gray-200 bg-white p-4"><p className="text-xs text-gray-500">{l}</p><p className="mt-1 text-xl font-semibold text-gray-900">{v}</p><p className="mt-1 text-xs text-gray-500">{h}</p></div>
            ))}
          </div>
          <div className="rounded-lg border border-gray-200 bg-white p-4">
            <p className="mb-3 text-sm font-medium text-gray-900">Staff cost by pay period</p>
            <div className="space-y-2">
              {data.periods.map((p) => {
                const base = Number(p.base), comm = Number(p.commission), extra = Number(p.overtime) + Number(p.bonuses)
                return (
                  <div key={p.period_start} className="flex items-center gap-3 text-sm">
                    <span className="w-40 shrink-0 text-gray-600">{periodLabel(p.period_start, p.period_end)}</span>
                    <div className="flex h-4 flex-1 gap-0.5 overflow-hidden rounded" role="img" aria-label={`Base ${money(base)}, commission ${money(comm)}, overtime and bonuses ${money(extra)}`}>
                      <div className="bg-[#1b1a3f]" style={{ width: `${(base / max) * 100}%` }} />
                      <div className="bg-[#6b6ab8]" style={{ width: `${(Math.max(0, comm) / max) * 100}%` }} />
                      <div className="bg-[#b7b6e0]" style={{ width: `${(extra / max) * 100}%` }} />
                    </div>
                    <span className="w-28 shrink-0 text-right font-medium text-gray-900">{money(p.earnings)}</span>
                  </div>
                )
              })}
            </div>
            <div className="mt-3 flex gap-4 text-xs text-gray-600"><span className="flex items-center gap-1"><span className="size-2.5 rounded-sm bg-[#1b1a3f]" />Base pay</span><span className="flex items-center gap-1"><span className="size-2.5 rounded-sm bg-[#6b6ab8]" />Commission</span><span className="flex items-center gap-1"><span className="size-2.5 rounded-sm bg-[#b7b6e0]" />Overtime &amp; bonuses</span></div>
          </div>
          <div className="relative overflow-x-auto rounded-lg border border-gray-200 bg-white">
            <table className="w-full min-w-[640px] text-sm">
              <thead className="border-b border-gray-200 text-left text-gray-600"><tr><th className="px-4 py-2.5 font-medium">Person</th><th className="px-4 py-2.5 text-right font-medium">Pay</th><th className="px-4 py-2.5 text-right font-medium">Commission</th><th className="px-4 py-2.5 text-right font-medium">Overtime</th><th className="px-4 py-2.5 text-right font-medium">Their sales</th><th className="px-4 py-2.5 text-right font-medium">Pay as % of their sales</th></tr></thead>
              <tbody className="divide-y divide-gray-100">
                {data.people.map((p) => (
                  <tr key={p.staff_id ?? p.name}><td className="px-4 py-2.5 font-medium text-gray-900">{p.name}</td><td className="px-4 py-2.5 text-right">{money(p.earnings)}</td><td className="px-4 py-2.5 text-right">{money(p.commission)}</td><td className="px-4 py-2.5 text-right">{Number(p.overtime) ? money(p.overtime) : '—'}</td><td className="px-4 py-2.5 text-right">{Number(p.sales) ? money(p.sales) : '—'}</td><td className="px-4 py-2.5 text-right">{p.cost_pct !== null ? `${p.cost_pct}%` : '—'}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  )
}

export function PayRules() {
  const { ctx, reload } = useAp()
  const [p, setP] = useState<PayPolicyFull>(ctx.pay_policy as PayPolicyFull)
  const [saving, setSaving] = useState(false)
  async function save() {
    setSaving(true)
    const { error } = await createClient().rpc('payroll_settings_save', { p })
    setSaving(false)
    if (error) { toast.error(apError(error)); return }
    toast.success('Pay rules saved'); reload()
  }
  const sel = <K extends keyof PayPolicyFull>(k: K, label: string, opts: [string, string][], hint?: string) => (
    <Field label={label} hint={hint}><select className={`${selCls} w-full`} value={String(p[k])} onChange={(e) => setP({ ...p, [k]: e.target.value })}>{opts.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
  )
  return (
    <div className="max-w-3xl space-y-6 rounded-lg border border-gray-200 bg-white p-5">
      <section className="grid gap-4 sm:grid-cols-2">
        <h3 className="text-sm font-semibold text-gray-900 sm:col-span-2">Pay period</h3>
        {sel('frequency', 'How often you pay', (Object.keys(FREQ_LABEL) as Frequency[]).map((f) => [f, FREQ_LABEL[f]]), 'A monthly salary is shared out for shorter periods (a week is 12/52 of a month’s pay).')}
        {(p.frequency === 'weekly' || p.frequency === 'biweekly') && <Field label="Periods start on" hint="Any date that a period starts on; later periods follow every 1 or 2 weeks."><input type="date" className={inputCls} value={p.anchor} onChange={(e) => setP({ ...p, anchor: e.target.value })} /></Field>}
      </section>
      <section className="grid gap-4 sm:grid-cols-2">
        <h3 className="text-sm font-semibold text-gray-900 sm:col-span-2">Monthly salary and attendance</h3>
        {sel('day_basis', 'A day’s pay is the salary divided by', [['working_days', 'working days in the period'], ['calendar_days', 'all days in the period']])}
        {sel('absent', 'Absent days', [['deduct', 'Deduct a day’s pay'], ['none', 'No deduction']])}
        {sel('half_day', 'Half days', [['deduct_half', 'Deduct half a day'], ['none', 'No deduction']])}
        {sel('leave', 'Leave', [['paid', 'Paid'], ['unpaid', 'Unpaid'], ['allowance', 'Paid up to each person’s yearly allowance']], 'A day marked “Leave — paid / unpaid” follows that choice instead.')}
        {sel('holiday', 'Holidays', [['paid', 'Paid'], ['unpaid', 'Unpaid']])}
        {sel('unmarked', 'Working days with nothing recorded', [['paid', 'Count as worked'], ['absent', 'Count as absent']])}
        {sel('late_deduct', 'Late arrivals', [['none', 'No deduction (shown only)'], ['minutes', 'Deduct the minutes late']])}
        <Field label="Overtime pay" hint="Times the person’s hourly rate, unless they have their own overtime rate."><input type="number" min={1} max={5} step="0.25" className={`${inputCls} w-28`} value={p.overtime_multiplier} onChange={(e) => setP({ ...p, overtime_multiplier: Number(e.target.value) })} /></Field>
      </section>
      <section className="grid gap-4 sm:grid-cols-2">
        <h3 className="text-sm font-semibold text-gray-900 sm:col-span-2">Commission and tips</h3>
        {sel('commission_base', 'Commission is worked out on', [['after_discount', 'the price after discounts'], ['before_discount', 'the price before discounts']], 'Only paid sales count. Refunds after payday are taken back in the next pay run.')}
        {sel('product_base', 'Product commission on', [['sale', 'the product price'], ['margin', 'the profit (price − cost)']])}
        <label className="flex items-start gap-2.5 text-sm sm:col-span-2"><input type="checkbox" className="mt-0.5 size-4" checked={p.tips_in_pay} onChange={(e) => setP({ ...p, tips_in_pay: e.target.checked })} />
          <span><span className="font-medium text-gray-800">Pay tips through payroll</span><span className="block text-xs text-gray-500">Off: tips are handed out at the till and only shown on payslips. On: they are added to net pay.</span></span></label>
      </section>
      <p className="text-xs text-gray-500">Changes apply the next time pay is worked out. Approved pay runs keep the figures they were approved with.</p>
      <Button onClick={save} disabled={saving}>Save pay rules</Button>
    </div>
  )
}
