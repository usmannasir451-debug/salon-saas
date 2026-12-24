'use client'
// Bonuses, allowances, deductions and advances. They count in pay once approved, in the period they are dated in.
import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Plus } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { PageLoader } from '@/components/brand/BrandLoader'
import { useConfirm } from '@/components/ConfirmProvider'
import { ADJ_LABEL, apError, periodLabel, type Adjustment } from '@/lib/ap'
import { useAp, Empty, Field, inputCls, selCls } from './ApShell'

export type StaffLite = { id: string; name: string; is_active: boolean | null; branch_ids: string[] | null }

const KIND_HINT: Record<Adjustment['kind'], string> = {
  bonus: 'Added to pay — e.g. a festival or performance bonus.',
  allowance: 'Added to pay — e.g. travel or meals.',
  deduction: 'Taken from pay — e.g. a fine or damage.',
  advance: 'Money already given; it is taken back from the pay of the period it is dated in.',
}

export function PayAdjustments({ staff }: { staff: StaffLite[] }) {
  const { ctx, can, money } = useAp()
  const askConfirm = useConfirm()
  const [filter, setFilter] = useState<'pending' | 'period' | 'all'>('period')
  const [rows, setRows] = useState<Adjustment[] | null>(null)
  const [edit, setEdit] = useState<Partial<Adjustment> | null>(null)
  const names = Object.fromEntries(staff.map((s) => [s.id, s.name]))

  const load = useCallback(async () => {
    let q = createClient().from('payroll_adjustments').select('*').order('effective_date', { ascending: false }).limit(300)
    if (filter === 'pending') q = q.eq('status', 'pending')
    if (filter === 'period') q = q.gte('effective_date', ctx.previous_period.start)
    const { data, error } = await q
    if (error) { toast.error(apError(error)); setRows([]); return }
    setRows((data ?? []) as Adjustment[])
  }, [filter, ctx.previous_period.start])
  useEffect(() => { setRows(null); void load() }, [load])

  async function decide(a: Adjustment, approve: boolean) {
    const { error } = await createClient().rpc('payroll_adjustment_decide', { p_id: a.id, p_approve: approve, p_note: null })
    if (error) { toast.error(apError(error)); return }
    toast.success(approve ? 'Approved — work out the pay run again to include it' : 'Rejected'); void load()
  }
  async function remove(a: Adjustment) {
    if (!(await askConfirm({ title: `Delete this ${ADJ_LABEL[a.kind].toLowerCase()}?`, body: `${money(a.amount)} for ${names[a.staff_id] ?? 'this person'}: ${a.note}`, confirmLabel: 'Delete', danger: true }))) return
    const { error } = await createClient().rpc('payroll_adjustment_delete', { p_id: a.id })
    if (error) { toast.error(apError(error)); return }
    toast.success('Deleted'); void load()
  }
  const fbtn = (v: typeof filter, l: string) => <button key={v} type="button" aria-pressed={filter === v} onClick={() => setFilter(v)} className={`h-8 rounded-md px-3 text-[13px] font-medium ${filter === v ? 'bg-[#1b1a3f] text-white' : 'text-gray-600 hover:bg-gray-100'}`}>{l}</button>

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-1">
        {fbtn('period', `Since ${periodLabel(ctx.previous_period.start, ctx.previous_period.end)}`)}{fbtn('pending', 'Waiting for approval')}{fbtn('all', 'All')}
        {can('payroll_adjust') && <Button size="sm" className="ml-auto gap-1.5" onClick={() => setEdit({ kind: 'bonus', effective_date: ctx.today })}><Plus className="size-4" />Add</Button>}
      </div>
      {!rows ? <PageLoader className="min-h-[20vh]" /> : rows.length === 0 ? <Empty title="No adjustments" body="Bonuses, allowances, deductions and advances you add appear here." /> : (
        <div className="relative overflow-x-auto rounded-lg border border-gray-200 bg-white">
          <table className="w-full min-w-[760px] text-sm">
            <thead className="border-b border-gray-200 text-left text-gray-600"><tr><th className="px-4 py-2.5 font-medium">Person</th><th className="px-4 py-2.5 font-medium">Type</th><th className="px-4 py-2.5 text-right font-medium">Amount</th><th className="px-4 py-2.5 font-medium">Date</th><th className="px-4 py-2.5 font-medium">Note</th><th className="px-4 py-2.5 font-medium">Status</th><th className="px-4 py-2.5"><span className="sr-only">Actions</span></th></tr></thead>
            <tbody className="divide-y divide-gray-100">
              {rows.map((a) => (
                <tr key={a.id}>
                  <td className="px-4 py-2.5 font-medium text-gray-900">{names[a.staff_id] ?? '—'}</td>
                  <td className="px-4 py-2.5">{ADJ_LABEL[a.kind]}</td>
                  <td className={`px-4 py-2.5 text-right font-medium ${a.kind === 'deduction' || a.kind === 'advance' ? 'text-rose-700' : 'text-gray-900'}`}>{a.kind === 'deduction' || a.kind === 'advance' ? '−' : '+'}{money(a.amount)}</td>
                  <td className="px-4 py-2.5 whitespace-nowrap">{a.effective_date}</td>
                  <td className="px-4 py-2.5 text-gray-700">{a.note}{a.decision_note && <span className="block text-xs text-gray-500">{a.decision_note}</span>}</td>
                  <td className="px-4 py-2.5"><span className={`rounded-full px-2 py-0.5 text-xs font-medium ${a.status === 'pending' ? 'bg-amber-50 text-amber-800' : a.status === 'approved' ? 'bg-emerald-50 text-emerald-700' : 'bg-gray-100 text-gray-600'}`}>{a.status === 'pending' ? 'Waiting' : a.status === 'approved' ? (a.item_id ? 'In a pay run' : 'Approved') : 'Rejected'}</span></td>
                  <td className="px-3 py-2 text-right whitespace-nowrap">
                    {a.status === 'pending' && can('payroll_approve') && <><Button size="sm" variant="outline" className="h-8" onClick={() => decide(a, false)}>Reject</Button> <Button size="sm" className="h-8" onClick={() => decide(a, true)}>Approve</Button></>}
                    {can('payroll_adjust') && (a.status !== 'approved' || can('payroll_approve')) && <><Button size="sm" variant="ghost" className="h-8" onClick={() => setEdit(a)}>Edit</Button><Button size="sm" variant="ghost" className="h-8" onClick={() => remove(a)}>Delete</Button></>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {edit && <AdjustmentDialog value={edit} staff={staff} onClose={() => setEdit(null)} onDone={() => { setEdit(null); void load() }} />}
    </div>
  )
}

function AdjustmentDialog({ value, staff, onClose, onDone }: { value: Partial<Adjustment>; staff: StaffLite[]; onClose: () => void; onDone: () => void }) {
  const { can } = useAp()
  const [v, setV] = useState({ id: value.id, staff_id: value.staff_id ?? '', kind: value.kind ?? 'bonus', amount: value.amount ? String(value.amount) : '', effective_date: value.effective_date ?? '', note: value.note ?? '' })
  const [saving, setSaving] = useState(false)
  async function save() {
    setSaving(true)
    const { data, error } = await createClient().rpc('payroll_adjustment_save', { p: { ...v, amount: Number(v.amount) } })
    setSaving(false)
    if (error) { toast.error(apError(error)); return }
    toast.success((data as { status: string }).status === 'approved' ? 'Saved and approved' : 'Saved — waiting for approval'); onDone()
  }
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>{v.id ? 'Edit adjustment' : 'Add an adjustment'}</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <Field label="Person"><select className={`${selCls} w-full`} value={v.staff_id} onChange={(e) => setV({ ...v, staff_id: e.target.value })}><option value="">Choose…</option>{staff.map((s) => <option key={s.id} value={s.id}>{s.name}{s.is_active === false ? ' (inactive)' : ''}</option>)}</select></Field>
          <Field label="Type" hint={KIND_HINT[v.kind]}>
            <select className={`${selCls} w-full`} value={v.kind} onChange={(e) => setV({ ...v, kind: e.target.value as Adjustment['kind'] })}>{(['bonus', 'allowance', 'deduction', 'advance'] as const).map((k) => <option key={k} value={k}>{ADJ_LABEL[k]}</option>)}</select>
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Amount"><input type="number" min={0} step="0.01" className={inputCls} value={v.amount} onChange={(e) => setV({ ...v, amount: e.target.value })} /></Field>
            <Field label="Date" hint="Decides which pay period it counts in."><input type="date" className={inputCls} value={v.effective_date} onChange={(e) => setV({ ...v, effective_date: e.target.value })} /></Field>
          </div>
          <Field label="Note"><input className={inputCls} value={v.note} onChange={(e) => setV({ ...v, note: e.target.value })} placeholder="What is it for?" /></Field>
          {!can('payroll_approve') && <p className="text-xs text-gray-500">Someone who may approve pay will need to approve it before it counts.</p>}
          <div className="flex justify-end gap-2"><Button variant="outline" onClick={onClose}>Cancel</Button><Button disabled={saving || !v.staff_id || !Number(v.amount) || !v.effective_date || v.note.trim().length < 2} onClick={save}>Save</Button></div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
