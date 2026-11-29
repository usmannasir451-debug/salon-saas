'use client'

import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { createClient } from '@/lib/supabase/client'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Loader2, Plus, Trash2, ListChecks } from 'lucide-react'

type Choice = { id?: string; key: string; label: string; price: string; minutes: string }
type Question = { id?: string; key: string; label: string; kind: 'single' | 'multi'; required: boolean; choices: Choice[] }

let seq = 0
const k = () => `n${++seq}`
const blankChoice = (label = ''): Choice => ({ key: k(), label, price: '', minutes: '' })

const PRESETS: { label: string; make: () => Question }[] = [
  { label: 'Yes / No', make: () => ({ key: k(), label: '', kind: 'single', required: true, choices: [blankChoice('Yes'), blankChoice('No')] }) },
  { label: 'Pick one', make: () => ({ key: k(), label: '', kind: 'single', required: true, choices: [blankChoice(), blankChoice()] }) },
  { label: 'Optional add-ons', make: () => ({ key: k(), label: 'Add-ons', kind: 'multi', required: false, choices: [blankChoice()] }) },
]

/**
 * Questions on a service ("Hair length?", "Add a treatment?") whose answers can add price and time.
 * Shown in online booking and at checkout.
 */
export function ServiceOptionsDialog({ open, onOpenChange, ownerId, service, currency, onSaved }: {
  open: boolean; onOpenChange: (o: boolean) => void; ownerId: string
  service: { id: string; name: string; price: number; duration: number } | null; currency: string; onSaved?: (count: number) => void
}) {
  const [qs, setQs] = useState<Question[]>([])
  const [original, setOriginal] = useState<{ q: string[]; c: string[] }>({ q: [], c: [] })
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [missing, setMissing] = useState(false)

  useEffect(() => {
    if (!open || !service) return
    setLoading(true)
    createClient().from('service_questions')
      .select('id, label, kind, required, sort, service_question_choices(id, label, price_delta, duration_delta, sort)')
      .eq('service_id', service.id).order('sort')
      .then(({ data, error }) => {
        setLoading(false)
        if (error) { setMissing(true); return }
        setMissing(false)
        type Row = { id: string; label: string; kind: 'single' | 'multi'; required: boolean; service_question_choices: { id: string; label: string; price_delta: number; duration_delta: number; sort: number }[] }
        const rows = (data ?? []) as Row[]
        setQs(rows.map((q) => ({
          id: q.id, key: q.id, label: q.label, kind: q.kind, required: q.required,
          choices: [...q.service_question_choices].sort((a, b) => a.sort - b.sort).map((c) => ({
            id: c.id, key: c.id, label: c.label, price: Number(c.price_delta) ? String(Number(c.price_delta)) : '', minutes: c.duration_delta ? String(c.duration_delta) : '',
          })),
        })))
        setOriginal({ q: rows.map((q) => q.id), c: rows.flatMap((q) => q.service_question_choices.map((c) => c.id)) })
      })
  }, [open, service])

  const setQ = (key: string, patch: Partial<Question>) => setQs((l) => l.map((q) => (q.key === key ? { ...q, ...patch } : q)))
  const setC = (qk: string, ck: string, patch: Partial<Choice>) =>
    setQs((l) => l.map((q) => (q.key === qk ? { ...q, choices: q.choices.map((c) => (c.key === ck ? { ...c, ...patch } : c)) } : q)))

  async function save() {
    if (!service) return
    // validate
    for (const q of qs) {
      if (q.label.trim().length < 2) { toast.error('Each question needs a short label, e.g. “Hair length?”'); return }
      const named = q.choices.filter((c) => c.label.trim())
      if (named.length < (q.kind === 'single' ? 2 : 1)) { toast.error(`“${q.label}” needs ${q.kind === 'single' ? 'at least two answers' : 'at least one option'}`); return }
      for (const c of named) {
        const p = c.price.trim() === '' ? 0 : Number(c.price), m = c.minutes.trim() === '' ? 0 : Number(c.minutes)
        if (!Number.isFinite(p) || !Number.isInteger(m) || m < -240 || m > 480) { toast.error(`Check the price and minutes for “${c.label}”`); return }
        if (Number(service.price) + p < 0) { toast.error(`“${c.label}” would make the price negative`); return }
        if (Number(service.duration) + m < 5) { toast.error(`“${c.label}” would make the service shorter than 5 minutes`); return }
      }
    }
    setSaving(true)
    const sb = createClient()
    try {
      const keepQ = new Set(qs.filter((q) => q.id).map((q) => q.id!))
      const keepC = new Set(qs.flatMap((q) => q.choices.filter((c) => c.id && c.label.trim()).map((c) => c.id!)))
      const dropQ = original.q.filter((id) => !keepQ.has(id))
      const dropC = original.c.filter((id) => !keepC.has(id))
      if (dropC.length) { const { error } = await sb.from('service_question_choices').delete().in('id', dropC); if (error) throw error }
      if (dropQ.length) { const { error } = await sb.from('service_questions').delete().in('id', dropQ); if (error) throw error }
      for (const [qi, q] of qs.entries()) {
        const row = { owner_id: ownerId, service_id: service.id, label: q.label.trim(), kind: q.kind, required: q.required, sort: qi }
        let qid = q.id
        if (qid) { const { error } = await sb.from('service_questions').update(row).eq('id', qid); if (error) throw error }
        else { const { data, error } = await sb.from('service_questions').insert(row).select('id').single(); if (error) throw error; qid = data.id }
        for (const [ci, c] of q.choices.filter((c) => c.label.trim()).entries()) {
          const crow = { owner_id: ownerId, question_id: qid, label: c.label.trim(), price_delta: c.price.trim() ? Number(c.price) : 0, duration_delta: c.minutes.trim() ? Number(c.minutes) : 0, sort: ci }
          const { error } = c.id ? await sb.from('service_question_choices').update(crow).eq('id', c.id) : await sb.from('service_question_choices').insert(crow)
          if (error) throw error
        }
      }
      toast.success(qs.length ? 'Options saved' : 'Options removed')
      onSaved?.(qs.length)
      onOpenChange(false)
    } catch (e) {
      toast.error((e as { message?: string }).message ?? 'Could not save')
    }
    setSaving(false)
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle className="flex items-center gap-2"><ListChecks className="size-4 text-primary" /> Options for {service?.name}</DialogTitle></DialogHeader>
        <p className="-mt-2 text-xs text-gray-500">Ask clients a question when they book or check out. Answers can add price and time — e.g. “Long hair? +{currency} 20, +15 min”. Use a negative number to take some off.</p>
        {loading ? <div className="flex h-24 items-center justify-center"><Loader2 className="size-5 animate-spin text-primary" /></div>
          : missing ? <div className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">Run the 20261130 database update in Supabase to add options.</div>
          : (
            <div className="space-y-4">
              {qs.map((q) => (
                <div key={q.key} className="space-y-2 rounded-xl border border-gray-200 p-3">
                  <div className="flex gap-2">
                    <Input value={q.label} onChange={(e) => setQ(q.key, { label: e.target.value })} placeholder="Question, e.g. Hair length?" maxLength={160} className="h-9" />
                    <button type="button" onClick={() => setQs((l) => l.filter((x) => x.key !== q.key))} className="p-2 text-gray-400 hover:text-red-500" aria-label="Remove question"><Trash2 className="size-4" /></button>
                  </div>
                  <div className="flex flex-wrap items-center gap-3 text-xs text-gray-600">
                    <select value={q.kind} onChange={(e) => setQ(q.key, { kind: e.target.value as 'single' | 'multi' })} className="h-8 rounded-md border border-gray-200 bg-transparent px-2">
                      <option value="single">Client picks one</option>
                      <option value="multi">Client can pick several</option>
                    </select>
                    <label className="flex items-center gap-1.5"><input type="checkbox" checked={q.required} onChange={(e) => setQ(q.key, { required: e.target.checked })} className="size-3.5" /> Must answer</label>
                  </div>
                  <div className="space-y-1.5">
                    <div className="grid grid-cols-[1fr_96px_80px_28px] gap-1.5 text-[10.5px] font-medium text-gray-400"><span>Answer</span><span>Extra price</span><span>Extra min</span><span /></div>
                    {q.choices.map((c) => (
                      <div key={c.key} className="grid grid-cols-[1fr_96px_80px_28px] gap-1.5">
                        <Input value={c.label} onChange={(e) => setC(q.key, c.key, { label: e.target.value })} placeholder="e.g. Long" maxLength={120} className="h-8 text-sm" />
                        <Input value={c.price} onChange={(e) => setC(q.key, c.key, { price: e.target.value })} placeholder="0" inputMode="decimal" className="h-8 text-sm" />
                        <Input value={c.minutes} onChange={(e) => setC(q.key, c.key, { minutes: e.target.value })} placeholder="0" inputMode="numeric" className="h-8 text-sm" />
                        <button type="button" onClick={() => setQ(q.key, { choices: q.choices.filter((x) => x.key !== c.key) })} className="text-gray-400 hover:text-red-500" aria-label="Remove answer"><Trash2 className="size-3.5" /></button>
                      </div>
                    ))}
                    <button type="button" onClick={() => setQ(q.key, { choices: [...q.choices, blankChoice()] })} className="inline-flex items-center gap-1 text-xs font-medium text-primary"><Plus className="size-3.5" /> Add answer</button>
                  </div>
                </div>
              ))}
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs text-gray-500">Add a question:</span>
                {PRESETS.map((p) => <Button key={p.label} type="button" size="sm" variant="outline" className="h-8 gap-1" onClick={() => setQs((l) => [...l, p.make()])}><Plus className="size-3.5" /> {p.label}</Button>)}
              </div>
            </div>
          )}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={save} disabled={saving || loading || missing}>{saving && <Loader2 className="mr-1 size-4 animate-spin" />}Save options</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
