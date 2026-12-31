'use client'

import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { ArrowDown, ArrowUp, Loader2, Plus, Trash2 } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { useConfirm } from '@/components/ConfirmProvider'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { FIELD_TYPES, MAX_FIELDS, formError, newFieldId, templateProblem, type Applies, type FieldType, type FormField, type FormTemplate, type RepeatRule } from '@/lib/forms'

export type TemplateDraft = Omit<FormTemplate, 'id' | 'version'> & { id?: string; version?: number }
type Svc = { id: string; name: string; category: string | null }

const sel = 'h-9 rounded-md border border-input bg-white px-2 text-sm text-gray-800'

function QuestionEditor({ f, n, first, last, onChange, onMove, onRemove }: { f: FormField; n: number; first: boolean; last: boolean; onChange: (f: FormField) => void; onMove: (d: -1 | 1) => void; onRemove: () => void }) {
  const choice = f.type === 'single' || f.type === 'multi'
  return (
    <li className="rounded-lg border border-gray-200 p-3">
      <div className="flex items-center gap-2">
        <select aria-label={`Type of question ${n}`} value={f.type} onChange={(e) => onChange({ ...f, type: e.target.value as FieldType, ...(e.target.value === 'single' || e.target.value === 'multi' ? { options: f.options ?? [''] } : {}) })} className={sel}>
          {FIELD_TYPES.map((t) => <option key={t.type} value={t.type}>{t.label}</option>)}
        </select>
        <span className="flex-1" />
        <Button type="button" size="icon" variant="ghost" className="size-8" aria-label={`Move question ${n} up`} disabled={first} onClick={() => onMove(-1)}><ArrowUp className="size-4" /></Button>
        <Button type="button" size="icon" variant="ghost" className="size-8" aria-label={`Move question ${n} down`} disabled={last} onClick={() => onMove(1)}><ArrowDown className="size-4" /></Button>
        <Button type="button" size="icon" variant="ghost" className="size-8 text-red-600" aria-label={`Remove question ${n}`} onClick={onRemove}><Trash2 className="size-4" /></Button>
      </div>
      <Input aria-label={f.type === 'heading' ? 'Section title' : `Question ${n}`} className="mt-2" value={f.label} maxLength={500} placeholder={f.type === 'heading' ? 'Section title' : 'Your question'} onChange={(e) => onChange({ ...f, label: e.target.value })} />
      {choice && (
        <Textarea aria-label="Choices, one per line" className="mt-2" rows={3} placeholder={'One choice per line'} value={(f.options ?? []).join('\n')} onChange={(e) => onChange({ ...f, options: e.target.value.split('\n').slice(0, 30) })} />
      )}
      {f.type !== 'heading' && (
        <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1.5 text-sm text-gray-700">
          <label className="flex items-center gap-2"><input type="checkbox" className="size-4 accent-[#3c3591]" checked={!!f.required} onChange={(e) => onChange({ ...f, required: e.target.checked })} /> Must be answered</label>
          {f.type === 'yes_no' && <>
            <label className="flex items-center gap-2"><input type="checkbox" className="size-4 accent-[#3c3591]" checked={!!f.details} onChange={(e) => onChange({ ...f, details: e.target.checked })} /> Ask for details after a yes</label>
            <label className="flex items-center gap-2"><input type="checkbox" className="size-4 accent-[#3c3591]" checked={!!f.alert} onChange={(e) => onChange({ ...f, alert: e.target.checked })} /> Warn us after a yes</label>
          </>}
        </div>
      )}
    </li>
  )
}

/** Create or edit a form. */
export function TemplateDialog({ draft, services, onClose, onSaved }: { draft: TemplateDraft | null; services: Svc[]; onClose: () => void; onSaved: () => void }) {
  const askConfirm = useConfirm()
  const [t, setT] = useState<TemplateDraft | null>(draft)
  const [busy, setBusy] = useState(false)
  const [dirty, setDirty] = useState(false)
  useEffect(() => { setT(draft); setDirty(false) }, [draft])
  if (!t) return null

  const patch = (p: Partial<TemplateDraft>) => { setT({ ...t, ...p }); setDirty(true) }
  const fields = (list: FormField[]) => patch({ fields: list })
  const move = (i: number, d: -1 | 1) => { const l = [...t.fields]; [l[i], l[i + d]] = [l[i + d], l[i]]; fields(l) }
  const problem = templateProblem(t)
  const cats = Array.from(new Set(services.map((s) => s.category ?? 'Other')))

  async function close() {
    if (dirty && !(await askConfirm({ title: 'Close without saving?', body: 'Your changes to this form will be lost.', confirmLabel: 'Close without saving', danger: true }))) return
    onClose()
  }
  async function save(e: React.FormEvent) {
    e.preventDefault()
    if (problem) { toast.error(problem); return }
    setBusy(true)
    const clean = t!.fields.map((f) => ({ ...f, options: f.options?.map((o) => o.trim()).filter(Boolean) }))
    const { error } = await createClient().rpc('form_template_save', { p: { ...t, fields: clean } })
    setBusy(false)
    if (error) { toast.error(formError(error.message)); return }
    toast.success(t!.id ? 'Form saved' : 'Form created'); setDirty(false); onSaved()
  }
  const radio = (name: string, on: boolean, label: string, pick: () => void) => (
    <label key={label} className="flex items-center gap-2 text-sm text-gray-800"><input type="radio" name={name} checked={on} onChange={pick} className="size-4 accent-[#3c3591]" />{label}</label>
  )

  return (
    <Dialog open onOpenChange={(o) => { if (!o) void close() }}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t.id ? 'Edit form' : 'New form'}</DialogTitle>
          <DialogDescription>Forms already signed keep the wording they were signed with.</DialogDescription>
        </DialogHeader>
        <form onSubmit={save} className="space-y-6">
          <div className="space-y-3">
            <div className="space-y-1.5"><Label htmlFor="ft-name">Name</Label><Input id="ft-name" value={t.name} maxLength={120} onChange={(e) => patch({ name: e.target.value })} placeholder="E.g. Hair colour consultation" /></div>
            <div className="space-y-1.5"><Label htmlFor="ft-intro">Introduction (optional)</Label><Textarea id="ft-intro" rows={2} maxLength={4000} value={t.intro ?? ''} onChange={(e) => patch({ intro: e.target.value })} /></div>
          </div>

          <section aria-labelledby="ft-q">
            <h3 id="ft-q" className="text-sm font-semibold text-gray-900">Questions</h3>
            <ul className="mt-2 space-y-2">
              {t.fields.map((f, i) => (
                <QuestionEditor key={f.id} f={f} n={i + 1} first={i === 0} last={i === t.fields.length - 1} onChange={(x) => fields(t.fields.map((y, j) => (j === i ? x : y)))}
                  onMove={(d) => move(i, d)} onRemove={() => fields(t.fields.filter((_, j) => j !== i))} />
              ))}
            </ul>
            <Button type="button" size="sm" variant="outline" className="mt-2 gap-1.5" disabled={t.fields.length >= MAX_FIELDS} onClick={() => fields([...t.fields, { id: newFieldId(), type: 'yes_no', label: '', required: true }])}><Plus className="size-4" /> Add a question</Button>
          </section>

          <section className="space-y-3">
            <div className="space-y-1.5"><Label htmlFor="ft-consent">What the client agrees to (optional)</Label>
              <Textarea id="ft-consent" rows={6} maxLength={12000} value={t.consent_text ?? ''} onChange={(e) => patch({ consent_text: e.target.value })} /></div>
            <label className="flex items-center gap-3 text-sm text-gray-800"><Switch checked={t.require_signature} onCheckedChange={(v) => patch({ require_signature: v })} aria-label="Ask for a signature" /> Ask for a signature</label>
          </section>

          <section className="grid gap-5 sm:grid-cols-2">
            <fieldset className="space-y-2">
              <legend className="mb-2 text-sm font-semibold text-gray-900">Who needs it</legend>
              {([['services', 'Clients booking these services'], ['all', 'Every booking'], ['manual', 'Only when we send it']] as [Applies, string][]).map(([k, l]) => radio('ft-applies', t.applies === k, l, () => patch({ applies: k })))}
            </fieldset>
            <fieldset className="space-y-2">
              <legend className="mb-2 text-sm font-semibold text-gray-900">How often</legend>
              {([['once', 'Once per client'], ['months', 'Again after some months'], ['visit', 'Before every visit']] as [RepeatRule, string][]).map(([k, l]) => radio('ft-repeat', t.repeat_rule === k, l, () => patch({ repeat_rule: k, valid_months: k === 'months' ? t.valid_months ?? 6 : null })))}
              {t.repeat_rule === 'months' && <label className="flex items-center gap-2 pl-6 text-sm text-gray-700">Valid for <Input type="number" min={1} max={60} className="h-8 w-20" value={t.valid_months ?? ''} onChange={(e) => patch({ valid_months: e.target.value === '' ? null : Number(e.target.value) })} /> months</label>}
            </fieldset>
          </section>
          {t.applies === 'services' && (
            <div className="max-h-56 overflow-y-auto rounded-lg border border-gray-200 p-3">
              {services.length === 0 && <p className="text-sm text-gray-500">Add your services first.</p>}
              {cats.map((c) => (
                <div key={c} className="mb-3 last:mb-0">
                  <p className="mb-1 text-xs font-medium text-gray-500">{c}</p>
                  <div className="grid gap-1.5 sm:grid-cols-2">
                    {services.filter((s) => (s.category ?? 'Other') === c).map((s) => (
                      <label key={s.id} className="flex items-center gap-2 text-sm text-gray-800"><input type="checkbox" className="size-4 accent-[#3c3591]" checked={t.service_ids.includes(s.id)}
                        onChange={(e) => patch({ service_ids: e.target.checked ? [...t.service_ids, s.id] : t.service_ids.filter((x) => x !== s.id) })} />{s.name}</label>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="flex items-center justify-between gap-3 border-t border-gray-100 pt-4">
            <label className="flex items-center gap-3 text-sm text-gray-800"><Switch checked={t.is_active} onCheckedChange={(v) => patch({ is_active: v })} aria-label="Form in use" /> In use</label>
            <div className="flex gap-2"><Button type="button" variant="outline" onClick={() => void close()}>Cancel</Button><Button type="submit" disabled={busy} className="gap-2">{busy && <Loader2 className="size-4 animate-spin" />} Save form</Button></div>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}
