'use client'
// Pay setup per person (salary / day rate / hourly / commission only, overtime, leave, commission tiers and targets)
// and the salon's commission rules for particular services and products.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { Plus, Trash2 } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { PageLoader } from '@/components/brand/BrandLoader'
import { useConfirm } from '@/components/ConfirmProvider'
import { apError, PAY_TYPE_LABEL, type PayType, type StaffPay } from '@/lib/ap'
import { useAp, Empty, Field, inputCls, selCls } from './ApShell'
import type { StaffLite } from './PayAdjustments'

const RATE_LABEL: Record<PayType, string> = { monthly: 'Monthly salary', daily: 'Pay per day', hourly: 'Pay per hour', commission: '' }
const blank = (staff_id: string): StaffPay => ({ staff_id, pay_type: 'monthly', base_rate: 0, overtime_eligible: false, overtime_rate: null, service_commission_pct: 0,
  product_commission_pct: 0, service_tiers: [], tier_mode: 'whole', targets: [], leave_allowance: null })

export function PaySetup({ staff }: { staff: StaffLite[] }) {
  const { can, money, ctx } = useAp()
  const [pay, setPay] = useState<Record<string, StaffPay> | null>(null)
  const [edit, setEdit] = useState<{ s: StaffLite; p: StaffPay } | null>(null)
  const [preview, setPreview] = useState<Record<string, { net_pay: number; earnings: number } | 'loading'>>({})
  const load = useCallback(async () => {
    const { data, error } = await createClient().from('staff_pay').select('*')
    if (error) { toast.error(apError(error)); setPay({}); return }
    setPay(Object.fromEntries(((data ?? []) as StaffPay[]).map((p) => [p.staff_id, p])))
  }, [])
  useEffect(() => { void load() }, [load])
  async function soFar(id: string) {
    setPreview((x) => ({ ...x, [id]: 'loading' }))
    const { data, error } = await createClient().rpc('payroll_preview', { p_staff: id, p_start: ctx.period.start, p_end: ctx.period.end })
    if (error) { toast.error(apError(error)); setPreview((x) => { const n = { ...x }; delete n[id]; return n }); return }
    setPreview((x) => ({ ...x, [id]: data as { net_pay: number; earnings: number } }))
  }
  if (!pay) return <PageLoader className="min-h-[20vh]" />
  if (!staff.length) return <Empty title="No staff yet" body="Add staff in Team → Staff first." />
  const commText = (p?: StaffPay) => {
    if (!p) return '—'
    const parts: string[] = []
    if (p.service_tiers.length > 1) parts.push(`services ${p.service_tiers.map((t) => `${t.pct}%`).join(' → ')}`)
    else if (Number(p.service_tiers[0]?.pct ?? p.service_commission_pct)) parts.push(`services ${p.service_tiers[0]?.pct ?? p.service_commission_pct}%`)
    if (Number(p.product_commission_pct)) parts.push(`products ${p.product_commission_pct}%`)
    if (p.targets.length) parts.push(`${p.targets.length} target bonus${p.targets.length === 1 ? '' : 'es'}`)
    return parts.join(' · ') || '—'
  }
  return (
    <div className="space-y-3">
      <p className="text-sm text-gray-600">Pay is only visible to people allowed to see payroll. Commission rules for particular services or products are below and apply on top of these rates.</p>
      <div className="relative overflow-x-auto rounded-lg border border-gray-200 bg-white">
        <table className="w-full min-w-[820px] text-sm">
          <thead className="border-b border-gray-200 text-left text-gray-600"><tr><th className="px-4 py-2.5 font-medium">Person</th><th className="px-4 py-2.5 font-medium">Pay</th><th className="px-4 py-2.5 font-medium">Commission</th><th className="px-4 py-2.5 font-medium">Overtime</th><th className="px-4 py-2.5 font-medium">Leave a year</th><th className="px-4 py-2.5 text-right font-medium">This period so far</th><th className="px-4 py-2.5"><span className="sr-only">Edit</span></th></tr></thead>
          <tbody className="divide-y divide-gray-100">
            {staff.map((s) => {
              const p = pay[s.id], pv = preview[s.id]
              return (
                <tr key={s.id} className={s.is_active === false ? 'opacity-60' : ''}>
                  <td className="px-4 py-2.5 font-medium text-gray-900">{s.name}{s.is_active === false && <span className="ml-1 text-xs font-normal text-gray-500">inactive</span>}</td>
                  <td className="px-4 py-2.5">{p ? <>{PAY_TYPE_LABEL[p.pay_type]}{p.pay_type !== 'commission' && <span className="block text-xs text-gray-500">{money(p.base_rate)}{p.pay_type === 'hourly' ? ' an hour' : p.pay_type === 'daily' ? ' a day' : ' a month'}</span>}</> : <span className="text-gray-400">Not set up</span>}</td>
                  <td className="px-4 py-2.5 text-gray-700">{commText(p)}</td>
                  <td className="px-4 py-2.5 text-gray-700">{p?.overtime_eligible ? (p.overtime_rate ? `${money(p.overtime_rate)}/h` : `${ctx.pay_policy?.overtime_multiplier ?? 1.5}× rate`) : '—'}</td>
                  <td className="px-4 py-2.5 text-gray-700">{p?.leave_allowance ?? '—'}</td>
                  <td className="px-4 py-2.5 text-right">{pv === 'loading' ? '…' : pv ? <span className="font-medium">{money(pv.net_pay)}</span> : can('payroll') && p && <button type="button" className="text-xs text-gray-600 underline" onClick={() => soFar(s.id)}>Show</button>}</td>
                  <td className="px-3 py-2 text-right">{can('payroll_comp') && <Button size="sm" variant="outline" className="h-8" onClick={() => setEdit({ s, p: p ?? blank(s.id) })}>{p ? 'Edit' : 'Set up'}</Button>}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      {edit && <PayDialog s={edit.s} p={edit.p} onClose={() => setEdit(null)} onDone={() => { setEdit(null); void load() }} />}
      <CommissionRules staff={staff} />
    </div>
  )
}

function PayDialog({ s, p: init, onClose, onDone }: { s: StaffLite; p: StaffPay; onClose: () => void; onDone: () => void }) {
  const { ctx } = useAp()
  const [p, setP] = useState<StaffPay>({ ...init, service_tiers: init.service_tiers.length ? init.service_tiers : [], targets: init.targets ?? [] })
  const [tiered, setTiered] = useState(init.service_tiers.length > 1)
  const [saving, setSaving] = useState(false)
  async function save() {
    setSaving(true)
    const body = { ...p, service_tiers: tiered ? p.service_tiers : [], service_commission_pct: tiered ? (p.service_tiers[0]?.pct ?? 0) : p.service_commission_pct }
    const { error } = await createClient().rpc('staff_pay_save', { p_staff: s.id, p: body })
    setSaving(false)
    if (error) { toast.error(apError(error)); return }
    toast.success(`Pay saved for ${s.name}`); onDone()
  }
  const num = (v: string) => (v === '' ? 0 : Number(v))
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader><DialogTitle>Pay for {s.name}</DialogTitle></DialogHeader>
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-2">
            {(['monthly', 'daily', 'hourly', 'commission'] as PayType[]).map((t) => (
              <button key={t} type="button" aria-pressed={p.pay_type === t} onClick={() => setP({ ...p, pay_type: t })}
                className={`rounded-md border px-3 py-2 text-left text-sm ${p.pay_type === t ? 'border-[#1b1a3f] bg-[#1b1a3f]/5 font-medium' : 'border-gray-200 hover:bg-gray-50'}`}>{PAY_TYPE_LABEL[t]}</button>
            ))}
          </div>
          {p.pay_type !== 'commission' && (
            <div className="grid grid-cols-2 gap-3">
              <Field label={RATE_LABEL[p.pay_type]}><input type="number" min={0} step="0.01" className={inputCls} value={p.base_rate || ''} onChange={(e) => setP({ ...p, base_rate: num(e.target.value) })} /></Field>
              <Field label="Leave days a year" hint="Used when leave is paid up to an allowance (Pay rules)."><input type="number" min={0} className={inputCls} value={p.leave_allowance ?? ''} onChange={(e) => setP({ ...p, leave_allowance: e.target.value === '' ? null : Number(e.target.value) })} /></Field>
              <label className="col-span-2 flex items-center gap-2 text-sm"><input type="checkbox" className="size-4" checked={p.overtime_eligible} onChange={(e) => setP({ ...p, overtime_eligible: e.target.checked })} /> Paid for overtime</label>
              {p.overtime_eligible && <Field label="Overtime rate per hour (optional)" hint={`Empty = their hourly rate × ${ctx.pay_policy?.overtime_multiplier ?? 1.5} (Pay rules).`}><input type="number" min={0} step="0.01" className={inputCls} value={p.overtime_rate ?? ''} onChange={(e) => setP({ ...p, overtime_rate: e.target.value === '' ? null : Number(e.target.value) })} /></Field>}
            </div>
          )}
          <div className="space-y-2 rounded-md border border-gray-200 p-3">
            <div className="flex items-center justify-between"><p className="text-sm font-medium text-gray-900">Service commission</p>
              <label className="flex items-center gap-1.5 text-xs text-gray-600"><input type="checkbox" className="size-3.5" checked={tiered} onChange={(e) => { setTiered(e.target.checked); if (e.target.checked && p.service_tiers.length < 2) setP({ ...p, service_tiers: [{ from: 0, pct: Number(p.service_commission_pct) || 0 }, { from: 100000, pct: (Number(p.service_commission_pct) || 0) + 5 }] }) }} /> Tiers</label></div>
            {!tiered ? (
              <Field label="% of each service sale"><input type="number" min={0} max={100} step="0.5" className={`${inputCls} w-28`} value={p.service_commission_pct || ''} onChange={(e) => setP({ ...p, service_commission_pct: num(e.target.value) })} /></Field>
            ) : (
              <div className="space-y-2">
                {p.service_tiers.map((t, k) => (
                  <div key={k} className="flex items-center gap-2 text-sm">
                    <span className="w-24 text-gray-600">{k === 0 ? 'From 0' : 'From sales of'}</span>
                    <input type="number" min={0} disabled={k === 0} aria-label="From" className={`${inputCls} w-32`} value={t.from} onChange={(e) => setP({ ...p, service_tiers: p.service_tiers.map((x, j) => j === k ? { ...x, from: num(e.target.value) } : x) })} />
                    <input type="number" min={0} max={100} step="0.5" aria-label="Percent" className={`${inputCls} w-20`} value={t.pct} onChange={(e) => setP({ ...p, service_tiers: p.service_tiers.map((x, j) => j === k ? { ...x, pct: num(e.target.value) } : x) })} /><span>%</span>
                    {k > 0 && <Button size="icon" variant="ghost" aria-label="Remove tier" onClick={() => setP({ ...p, service_tiers: p.service_tiers.filter((_, j) => j !== k) })}><Trash2 className="size-4" /></Button>}
                  </div>
                ))}
                {p.service_tiers.length < 6 && <Button size="sm" variant="ghost" className="gap-1" onClick={() => setP({ ...p, service_tiers: [...p.service_tiers, { from: (p.service_tiers.at(-1)?.from ?? 0) + 50000, pct: p.service_tiers.at(-1)?.pct ?? 0 }] })}><Plus className="size-3.5" />Tier</Button>}
                <select className={`${selCls} w-full`} value={p.tier_mode} onChange={(e) => setP({ ...p, tier_mode: e.target.value as StaffPay['tier_mode'] })}>
                  <option value="whole">The highest tier reached applies to all their service sales</option>
                  <option value="bracket">Each band of sales is paid at its own rate</option>
                </select>
                <p className="text-xs text-gray-500">Sales are counted per pay period, after discounts.</p>
              </div>
            )}
          </div>
          <Field label="Product commission (% of each product sale)" hint={ctx.pay_policy?.product_base === 'margin' ? 'Paid on profit (price − cost), per Pay rules.' : undefined}>
            <input type="number" min={0} max={100} step="0.5" className={`${inputCls} w-28`} value={p.product_commission_pct || ''} onChange={(e) => setP({ ...p, product_commission_pct: num(e.target.value) })} />
          </Field>
          <div className="space-y-2 rounded-md border border-gray-200 p-3">
            <p className="text-sm font-medium text-gray-900">Target bonus</p>
            <p className="text-xs text-gray-500">A fixed bonus when their sales in a pay period reach a target. The highest target reached pays.</p>
            {p.targets.map((t, k) => (
              <div key={k} className="flex items-center gap-2 text-sm">
                <span className="text-gray-600">Sales of</span><input type="number" min={0} aria-label="Sales target" className={`${inputCls} w-32`} value={t.revenue} onChange={(e) => setP({ ...p, targets: p.targets.map((x, j) => j === k ? { ...x, revenue: num(e.target.value) } : x) })} />
                <span className="text-gray-600">pay</span><input type="number" min={0} aria-label="Bonus" className={`${inputCls} w-28`} value={t.bonus} onChange={(e) => setP({ ...p, targets: p.targets.map((x, j) => j === k ? { ...x, bonus: num(e.target.value) } : x) })} />
                <Button size="icon" variant="ghost" aria-label="Remove target" onClick={() => setP({ ...p, targets: p.targets.filter((_, j) => j !== k) })}><Trash2 className="size-4" /></Button>
              </div>
            ))}
            {p.targets.length < 6 && <Button size="sm" variant="ghost" className="gap-1" onClick={() => setP({ ...p, targets: [...p.targets, { revenue: 100000, bonus: 5000 }] })}><Plus className="size-3.5" />Target</Button>}
          </div>
          <div className="flex justify-end gap-2"><Button variant="outline" onClick={onClose}>Cancel</Button><Button disabled={saving} onClick={save}>Save pay</Button></div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

type Rule = { id: string; applies_to: 'service' | 'product'; service_id: string | null; item_id: string | null; staff_id: string | null; rate_type: 'percent' | 'fixed'; rate: number; active: boolean }

function CommissionRules({ staff }: { staff: StaffLite[] }) {
  const { can, money } = useAp()
  const askConfirm = useConfirm()
  const [rules, setRules] = useState<Rule[] | null>(null)
  const [services, setServices] = useState<{ id: string; name: string }[]>([])
  const [items, setItems] = useState<{ id: string; name: string }[]>([])
  const [edit, setEdit] = useState<Partial<Rule> | null>(null)
  const load = useCallback(async () => {
    const sb = createClient()
    const [r, s, i] = await Promise.all([
      sb.from('commission_rules').select('*').order('applies_to'),
      sb.from('services').select('id, name').order('name'),
      sb.from('inventory_items').select('id, name').order('name'),
    ])
    setRules((r.data ?? []) as Rule[]); setServices(s.data ?? []); setItems(i.data ?? [])
  }, [])
  useEffect(() => { void load() }, [load])
  const names = useMemo(() => ({ s: Object.fromEntries(services.map((x) => [x.id, x.name])), i: Object.fromEntries(items.map((x) => [x.id, x.name])), st: Object.fromEntries(staff.map((x) => [x.id, x.name])) }), [services, items, staff])
  async function remove(r: Rule) {
    if (!(await askConfirm({ title: 'Delete this rule?', body: 'Pay already worked out keeps its figures; new pay runs use the person’s own rate instead.', confirmLabel: 'Delete', danger: true }))) return
    const { error } = await createClient().rpc('commission_rule_delete', { p_id: r.id })
    if (error) { toast.error(apError(error)); return }
    void load()
  }
  async function save() {
    if (!edit) return
    const { error } = await createClient().rpc('commission_rule_save', { p: { id: edit.id ?? null, applies_to: edit.applies_to, ref_id: edit.applies_to === 'service' ? edit.service_id : edit.item_id, staff_id: edit.staff_id || null, rate_type: edit.rate_type, rate: Number(edit.rate), active: edit.active ?? true } })
    if (error) { toast.error(apError(error)); return }
    toast.success('Rule saved'); setEdit(null); void load()
  }
  return (
    <div className="space-y-2 pt-4">
      <div className="flex items-center justify-between">
        <div><h3 className="text-base font-semibold text-gray-900">Commission rules</h3><p className="text-sm text-gray-500">A rate for one service or product — for everyone, or one person. The most specific rule wins; everything else uses the person’s own rate.</p></div>
        {can('payroll_commission') && <Button size="sm" className="gap-1.5" onClick={() => setEdit({ applies_to: 'service', rate_type: 'percent', rate: 0, active: true })}><Plus className="size-4" />Add rule</Button>}
      </div>
      {!rules ? <PageLoader className="min-h-[10vh]" /> : rules.length === 0 ? <Empty title="No rules" body="Everyone earns their own rate on every sale." /> : (
        <div className="divide-y divide-gray-100 rounded-lg border border-gray-200 bg-white">
          {rules.map((r) => (
            <div key={r.id} className={`flex flex-wrap items-center gap-3 px-4 py-2.5 text-sm ${r.active ? '' : 'opacity-60'}`}>
              <span className="min-w-[180px] flex-1 font-medium text-gray-900">{r.applies_to === 'service' ? names.s[r.service_id ?? ''] ?? 'Service' : names.i[r.item_id ?? ''] ?? 'Product'}<span className="ml-1.5 text-xs font-normal text-gray-500">{r.applies_to}</span></span>
              <span className="w-40 text-gray-700">{r.staff_id ? names.st[r.staff_id] ?? 'One person' : 'Everyone'}</span>
              <span className="w-32 font-medium">{r.rate_type === 'percent' ? `${r.rate}%` : `${money(r.rate)} each`}</span>
              {!r.active && <span className="text-xs text-gray-500">Off</span>}
              {can('payroll_commission') && <><Button size="sm" variant="ghost" className="h-8" onClick={() => setEdit(r)}>Edit</Button><Button size="sm" variant="ghost" className="h-8" onClick={() => remove(r)}>Delete</Button></>}
            </div>
          ))}
        </div>
      )}
      {edit && (
        <Dialog open onOpenChange={(o) => { if (!o) setEdit(null) }}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader><DialogTitle>{edit.id ? 'Edit rule' : 'Add a commission rule'}</DialogTitle></DialogHeader>
            <div className="space-y-3">
              <div className="flex gap-2">{(['service', 'product'] as const).map((k) => <button key={k} type="button" aria-pressed={edit.applies_to === k} onClick={() => setEdit({ ...edit, applies_to: k })} className={`rounded-md px-3 py-1.5 text-sm ${edit.applies_to === k ? 'bg-[#1b1a3f] text-white' : 'bg-gray-100 text-gray-700'}`}>{k === 'service' ? 'Service' : 'Product'}</button>)}</div>
              <Field label={edit.applies_to === 'service' ? 'Service' : 'Product'}>
                <select className={`${selCls} w-full`} value={(edit.applies_to === 'service' ? edit.service_id : edit.item_id) ?? ''} onChange={(e) => setEdit(edit.applies_to === 'service' ? { ...edit, service_id: e.target.value } : { ...edit, item_id: e.target.value })}>
                  <option value="">Choose…</option>{(edit.applies_to === 'service' ? services : items).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                </select>
              </Field>
              <Field label="Who"><select className={`${selCls} w-full`} value={edit.staff_id ?? ''} onChange={(e) => setEdit({ ...edit, staff_id: e.target.value || null })}><option value="">Everyone</option>{staff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>
              <div className="grid grid-cols-2 gap-3">
                <Field label="Paid as"><select className={`${selCls} w-full`} value={edit.rate_type} onChange={(e) => setEdit({ ...edit, rate_type: e.target.value as Rule['rate_type'] })}><option value="percent">% of the sale</option><option value="fixed">Fixed amount each</option></select></Field>
                <Field label={edit.rate_type === 'percent' ? 'Percent' : 'Amount'}><input type="number" min={0} step="0.01" className={inputCls} value={edit.rate ?? ''} onChange={(e) => setEdit({ ...edit, rate: Number(e.target.value) })} /></Field>
              </div>
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="size-4" checked={edit.active ?? true} onChange={(e) => setEdit({ ...edit, active: e.target.checked })} /> Rule is on</label>
              <div className="flex justify-end gap-2"><Button variant="outline" onClick={() => setEdit(null)}>Cancel</Button><Button disabled={!(edit.applies_to === 'service' ? edit.service_id : edit.item_id)} onClick={save}>Save rule</Button></div>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </div>
  )
}
