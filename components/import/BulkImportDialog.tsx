'use client'

import { useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { AlertCircle, CheckCircle2, ChevronDown, Download, FileSpreadsheet, Loader2, Upload } from 'lucide-react'
import type { SupabaseClient } from '@supabase/supabase-js'
import { createClient } from '@/lib/supabase/client'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { COLUMNS, mapRows, parseCsv, toCsv, yesNo, type ImportKind } from '@/lib/import/spec'
import { readXlsx } from '@/lib/import/xlsx-read'

type Change = { field: string; from: string | null; to: string | null }
type ResultRow = { row: number; action: 'new' | 'update' | 'unchanged' | 'error'; id: string | null; label: string | null; changes: Change[]; errors: string[] }
type Preview = { rows: ResultRow[]; counts: { new: number; update: number; unchanged: number; error: number }; new_categories?: string[] }

const NOUN: Record<ImportKind, [string, string]> = { services: ['service', 'services'], staff: ['staff member', 'staff'], clients: ['client', 'clients'] }
const RPC: Record<ImportKind, string> = { services: 'import_services', staff: 'import_staff', clients: 'import_clients' }

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }))
  const a = Object.assign(document.createElement('a'), { href: url, download: name })
  document.body.appendChild(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/** The salon's current records, in the template's columns (with IDs) so they can be edited and uploaded again. */
async function exportRows(sb: SupabaseClient, kind: ImportKind, ownerId: string): Promise<Record<string, unknown>[]> {
  if (kind === 'services') {
    const [s, c] = await Promise.all([
      sb.from('services').select('id, name, price, duration, description, online_bookable, processing_minutes, finishing_minutes, buffer_before, buffer_after, category_id').eq('user_id', ownerId).order('name'),
      sb.from('service_categories').select('id, name').eq('owner_id', ownerId),
    ])
    if (s.error) throw new Error(s.error.message)
    const cat = new Map(((c.data ?? []) as { id: string; name: string }[]).map((x) => [x.id, x.name]))
    return (s.data ?? []).map((x) => ({ ...x, category: x.category_id ? cat.get(x.category_id) ?? '' : '', online_booking: yesNo(x.online_bookable) }))
  }
  if (kind === 'staff') {
    const [s, l, b] = await Promise.all([
      sb.from('staff').select('id, name, phone, designation, gender, birthday, joining_date, emergency_contact_name, emergency_contact_phone, salary_type, fixed_amount, commission_percentage, is_active, provides_services, online_bookable, level_id, branch_ids').eq('user_id', ownerId).order('name'),
      sb.from('staff_levels').select('id, name').eq('owner_id', ownerId),
      sb.from('branches').select('id, name').eq('user_id', ownerId),
    ])
    if (s.error) throw new Error(s.error.message)
    const lv = new Map(((l.data ?? []) as { id: string; name: string }[]).map((x) => [x.id, x.name]))
    const br = new Map(((b.data ?? []) as { id: string; name: string }[]).map((x) => [x.id, x.name]))
    return (s.data ?? []).map((x) => ({
      ...x, pay_type: x.salary_type ?? 'fixed', fixed_salary: x.fixed_amount ?? '', commission_pct: x.commission_percentage ?? '',
      active: yesNo(x.is_active), takes_appointments: yesNo(x.provides_services), online_booking: yesNo(x.online_bookable),
      level: x.level_id ? lv.get(x.level_id) ?? '' : '',
      locations: br.size === 0 ? '' : !x.branch_ids?.length ? 'All' : (x.branch_ids as string[]).map((id) => br.get(id)).filter(Boolean).join('; '),
    }))
  }
  const out: Record<string, unknown>[] = []
  for (let from = 0; from < 50000; from += 1000) {
    const { data, error } = await sb.from('clients').select('id, name, phone, email, birthday, notes').eq('user_id', ownerId).order('created_at').range(from, from + 999)
    if (error) throw new Error(error.message)
    out.push(...(data ?? []))
    if ((data ?? []).length < 1000) break
  }
  return out
}

function readError(msg: string, kind: ImportKind) {
  if (/import_(services|staff|clients)|could not find the function/i.test(msg)) return 'Bulk import needs the 21 Dec database update (20261221_imports_tax_notices.sql).'
  if (msg.includes('NOT_ALLOWED')) return `You don’t have permission to change ${NOUN[kind][1]}.`
  const m = /TOO_MANY_ROWS:(\d+)/.exec(msg)
  if (m) return `That file is too big — split it into files of up to ${m[1]} rows.`
  if (msg.includes('IMPORT_HAS_ERRORS')) return 'Something changed since the preview and some rows can’t be imported now. Check the preview again.'
  return msg
}

/** Import / export for Services, Staff or Clients: download a template or your records, upload, preview, confirm. */
export function BulkImportDialog({ kind, ownerId, open, onOpenChange, onImported }: {
  kind: ImportKind; ownerId: string; open: boolean; onOpenChange: (o: boolean) => void; onImported: () => void
}) {
  const sb = useMemo(() => createClient(), [])
  const fileRef = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState<'' | 'export' | 'read' | 'commit'>('')
  const [preview, setPreview] = useState<(Preview & { file: string; records: Record<string, string>[]; rowNumbers: number[]; unknown: string[]; skipped: number }) | null>(null)
  const [filter, setFilter] = useState<'all' | 'new' | 'update' | 'error' | 'unchanged'>('all')
  const [showGuide, setShowGuide] = useState(false)
  const [done, setDone] = useState<Preview & { skipped: number; rowNumbers: number[] } | null>(null)
  const [one, many] = NOUN[kind]

  function reset() { setPreview(null); setDone(null); setFilter('all'); if (fileRef.current) fileRef.current.value = '' }
  function close(o: boolean) { if (!o) reset(); onOpenChange(o) }

  async function exportCurrent() {
    setBusy('export')
    try {
      const rows = await exportRows(sb, kind, ownerId)
      download(`snipforce-${kind}-${new Date().toISOString().slice(0, 10)}.csv`, toCsv(kind, rows))
      toast.success(`${rows.length} ${rows.length === 1 ? one : many} downloaded. Edit in Excel, save, then upload it here.`)
    } catch (e) { toast.error(e instanceof Error ? e.message : 'Download failed') }
    setBusy('')
  }

  async function onFile(f: File | undefined) {
    if (!f) return
    if (f.size > 10 * 1024 * 1024) { toast.error('That file is over 10 MB'); return }
    setBusy('read')
    try {
      const rows = /\.xlsx$/i.test(f.name) ? await readXlsx(await f.arrayBuffer())
        : /\.(csv|txt)$/i.test(f.name) || f.type.includes('csv') ? parseCsv(await f.text())
        : (() => { throw new Error('Upload a .csv or .xlsx file (in Excel: File → Save As → CSV or Excel Workbook).') })()
      const m = mapRows(kind, rows)
      if (m.error) throw new Error(m.error)
      if (!m.records.length) throw new Error('The file has no rows to import under the column names.')
      const { data, error } = await sb.rpc(RPC[kind], { p_rows: m.records, p_commit: false })
      if (error) throw new Error(readError(error.message, kind))
      const p = data as Preview
      setPreview({ ...p, file: f.name, records: m.records, rowNumbers: m.rowNumbers, unknown: m.unknown, skipped: m.skipped })
      setFilter(p.counts.error ? 'error' : 'all')
    } catch (e) {
      toast.error(e instanceof Error && e.message !== 'NOT_XLSX' ? e.message : 'That file couldn’t be read. Save it as CSV or Excel Workbook (.xlsx) and try again.')
      if (fileRef.current) fileRef.current.value = ''
    }
    setBusy('')
  }

  async function commit(skipErrors = false) {
    if (!preview) return
    setBusy('commit')
    const { data, error } = await sb.rpc(RPC[kind], skipErrors ? { p_rows: preview.records, p_commit: true, p_skip_errors: true } : { p_rows: preview.records, p_commit: true })
    setBusy('')
    if (error) {
      toast.error(/p_skip_errors|could not find the function/i.test(error.message) ? 'Saving only the OK rows needs the 22 Dec database update (20261222_limits_units_roles.sql).' : readError(error.message, kind))
      return
    }
    const r = data as Preview & { skipped?: number }
    const c = r.counts
    onImported()
    if (c.error > 0) {
      setDone({ ...r, skipped: r.skipped ?? c.error, rowNumbers: preview.rowNumbers }); setPreview(null); setFilter('error')
      toast.success(`Imported ${c.new} new and ${c.update} updated — ${c.error} ${c.error === 1 ? 'row' : 'rows'} refused`)
      return
    }
    toast.success(`Imported: ${c.new} new, ${c.update} updated${c.unchanged ? `, ${c.unchanged} unchanged` : ''}`)
    reset(); onOpenChange(false)
  }

  const rows = preview ? preview.rows.filter((r) => filter === 'all' || r.action === filter) : []
  const c = preview?.counts
  const todo = c ? c.new + c.update : 0
  const sheetRow = (i: number) => preview?.rowNumbers[i - 1] ?? i + 1

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader><DialogTitle>Import or update {many}</DialogTitle></DialogHeader>
        {done ? (
          <div className="space-y-4">
            <div className="grid grid-cols-3 gap-2 text-center">
              <div className="rounded-xl bg-emerald-50 p-3"><p className="text-2xl font-bold text-emerald-700">{done.counts.new}</p><p className="text-xs text-emerald-800">added</p></div>
              <div className="rounded-xl bg-blue-50 p-3"><p className="text-2xl font-bold text-blue-700">{done.counts.update}</p><p className="text-xs text-blue-800">updated</p></div>
              <div className="rounded-xl bg-red-50 p-3"><p className="text-2xl font-bold text-red-700">{done.counts.error}</p><p className="text-xs text-red-800">refused — not saved</p></div>
            </div>
            <p className="text-sm text-gray-600">These rows were not saved. Fix them in your file and upload it again — rows already saved will show as “No change”.</p>
            <ul className="max-h-[46vh] divide-y divide-gray-100 overflow-y-auto rounded-xl border border-gray-200">
              {done.rows.filter((r) => r.action === 'error').map((r) => (
                <li key={r.row} className="px-3 py-2.5 text-sm">
                  <span className="mr-2 text-xs text-gray-400">Row {done.rowNumbers[r.row - 1] ?? r.row + 1}</span><span className="font-medium text-gray-900">{r.label || '(no name)'}</span>
                  <ul className="mt-1 space-y-0.5 text-xs text-red-700">{r.errors.map((e, i) => <li key={i} className="flex gap-1"><AlertCircle className="mt-0.5 size-3 shrink-0" />{e}</li>)}</ul>
                </li>
              ))}
            </ul>
            <div className="flex justify-end"><Button onClick={() => close(false)}>Done</Button></div>
          </div>
        ) : !preview ? (
          <div className="space-y-4">
            <p className="text-sm text-gray-600">Add many {many} at once, or change existing ones in Excel. Nothing is saved until you’ve checked the preview and confirmed.</p>
            <div className="grid gap-3 sm:grid-cols-3">
              <button type="button" onClick={() => download(`snipforce-${kind}-template.csv`, toCsv(kind, []))}
                className="rounded-xl border border-gray-200 p-4 text-left transition-colors hover:border-primary/40 hover:bg-primary/5">
                <FileSpreadsheet className="size-5 text-primary" />
                <p className="mt-2 text-sm font-semibold text-gray-900">Blank template</p>
                <p className="mt-0.5 text-xs text-gray-500">For adding new {many}. Fill one row per {one}.</p>
              </button>
              <button type="button" onClick={exportCurrent} disabled={busy === 'export'}
                className="rounded-xl border border-gray-200 p-4 text-left transition-colors hover:border-primary/40 hover:bg-primary/5 disabled:opacity-60">
                {busy === 'export' ? <Loader2 className="size-5 animate-spin text-primary" /> : <Download className="size-5 text-primary" />}
                <p className="mt-2 text-sm font-semibold text-gray-900">Your current {many}</p>
                <p className="mt-0.5 text-xs text-gray-500">Edit them in Excel and upload again. Keep the ID column.</p>
              </button>
              <label className="cursor-pointer rounded-xl border-2 border-dashed border-primary/40 bg-primary/5 p-4 text-left transition-colors hover:bg-primary/10">
                {busy === 'read' ? <Loader2 className="size-5 animate-spin text-primary" /> : <Upload className="size-5 text-primary" />}
                <p className="mt-2 text-sm font-semibold text-gray-900">Upload file</p>
                <p className="mt-0.5 text-xs text-gray-500">CSV or Excel (.xlsx). You’ll see a preview first.</p>
                <input ref={fileRef} type="file" accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" className="sr-only"
                  aria-label={`Upload ${many} file`} onChange={(e) => void onFile(e.target.files?.[0])} disabled={!!busy} />
              </label>
            </div>
            <ul className="space-y-1 rounded-xl bg-gray-50 p-3 text-xs leading-5 text-gray-600">
              <li>• Rows with an <strong>ID</strong> update that {one}. Rows without one are added — or matched to an existing {one} by {kind === 'services' ? 'name' : 'phone number'}, so nothing is duplicated.</li>
              <li>• <strong>An empty cell keeps what’s already saved.</strong> Only the cells you change are updated; history{kind === 'clients' ? ', loyalty points and wallet balances' : kind === 'staff' ? ', payroll and bookings' : ', level prices and bookings'} are never touched.</li>
              <li>• Nothing is deleted. To remove a {one}, do it on this page.</li>
            </ul>
            <div>
              <button type="button" onClick={() => setShowGuide((s) => !s)} aria-expanded={showGuide} className="flex items-center gap-1 text-sm font-medium text-primary">
                <ChevronDown className={`size-4 transition-transform ${showGuide ? 'rotate-180' : ''}`} /> Columns in the file
              </button>
              {showGuide && (
                <table className="mt-2 w-full text-left text-xs">
                  <thead><tr className="text-gray-500"><th className="py-1 pr-3 font-medium">Column</th><th className="py-1 pr-3 font-medium">What to put</th><th className="py-1 font-medium">Example</th></tr></thead>
                  <tbody>
                    {COLUMNS[kind].map((col) => (
                      <tr key={col.key} className="border-t border-gray-100 align-top">
                        <td className="py-1.5 pr-3 font-medium whitespace-nowrap text-gray-900">{col.label}{col.required && <span className="text-red-600"> *</span>}</td>
                        <td className="py-1.5 pr-3 text-gray-600">{col.hint}{col.required && ' (required for new)'}</td>
                        <td className="py-1.5 text-gray-500">{col.example ?? ''}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <p className="text-sm text-gray-600"><span className="font-medium text-gray-900">{preview.file}</span> · checked, nothing saved yet.</p>
            <div role="tablist" aria-label="Rows" className="flex flex-wrap gap-1.5">
              {([['all', 'All', preview.rows.length], ['new', 'New', c!.new], ['update', 'Updated', c!.update], ['unchanged', 'No change', c!.unchanged], ['error', 'Errors', c!.error]] as const).map(([k, l, n]) => (
                <button key={k} type="button" role="tab" aria-selected={filter === k} onClick={() => setFilter(k)}
                  className={`rounded-full border px-3 py-1 text-xs font-medium ${filter === k ? 'border-primary bg-primary/10 text-primary' : 'border-gray-200 text-gray-600 hover:border-gray-300'} ${k === 'error' && n ? 'text-red-700' : ''}`}>
                  {l} <span className="opacity-70">{n}</span>
                </button>
              ))}
            </div>
            {(preview.unknown.length > 0 || preview.skipped > 0 || (preview.new_categories?.length ?? 0) > 0) && (
              <ul className="space-y-0.5 text-xs text-gray-500">
                {preview.unknown.length > 0 && <li>Ignored columns: {preview.unknown.join(', ')}</li>}
                {preview.skipped > 0 && <li>{preview.skipped} empty {preview.skipped === 1 ? 'row' : 'rows'} skipped</li>}
                {(preview.new_categories?.length ?? 0) > 0 && <li>New categories will be created: {preview.new_categories!.join(', ')}</li>}
              </ul>
            )}
            <div className="max-h-[46vh] overflow-y-auto rounded-xl border border-gray-200">
              {rows.length === 0 ? <p className="p-6 text-center text-sm text-gray-500">Nothing here.</p> : (
                <ul className="divide-y divide-gray-100">
                  {rows.map((r) => (
                    <li key={r.row} className="px-3 py-2.5 text-sm">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="w-14 shrink-0 text-xs text-gray-400">Row {sheetRow(r.row)}</span>
                        <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${r.action === 'new' ? 'bg-emerald-50 text-emerald-700' : r.action === 'update' ? 'bg-blue-50 text-blue-700' : r.action === 'error' ? 'bg-red-50 text-red-700' : 'bg-gray-100 text-gray-500'}`}>
                          {r.action === 'new' ? 'New' : r.action === 'update' ? 'Update' : r.action === 'error' ? 'Error' : 'No change'}
                        </span>
                        <span className="font-medium text-gray-900">{r.label || '(no name)'}</span>
                      </div>
                      {r.errors.length > 0 && <ul className="mt-1 space-y-0.5 pl-16 text-xs text-red-700">{r.errors.map((e, i) => <li key={i} className="flex gap-1"><AlertCircle className="mt-0.5 size-3 shrink-0" />{e}</li>)}</ul>}
                      {r.action === 'update' && r.changes.length > 0 && (
                        <p className="mt-1 pl-16 text-xs text-gray-600">{r.changes.map((ch, i) => <span key={i} className="mr-3 inline-block">{ch.field}: <span className="text-gray-400 line-through">{ch.from || 'empty'}</span> → <span className="font-medium text-gray-900">{ch.to}</span></span>)}</p>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
            {c!.error > 0
              ? <p className="flex items-start gap-2 rounded-lg bg-red-50 p-3 text-sm text-red-800"><AlertCircle className="mt-0.5 size-4 shrink-0" />{c!.error} {c!.error === 1 ? 'row has' : 'rows have'} errors and can’t be saved. Fix them in your file and upload again{todo > 0 ? <>, or import only the {todo} {todo === 1 ? 'row' : 'rows'} that are OK — the rest are refused and listed afterwards</> : ''}.</p>
              : todo === 0 ? <p className="flex items-start gap-2 rounded-lg bg-gray-50 p-3 text-sm text-gray-700"><CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-600" />Everything in this file is already saved. Nothing to import.</p>
              : null}
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="outline" onClick={reset}>Cancel</Button>
              {c!.error > 0 && todo > 0 && (
                <Button variant="outline" onClick={() => void commit(true)} disabled={busy === 'commit'} className="gap-1.5">
                  {busy === 'commit' && <Loader2 className="size-4 animate-spin" />} Import {todo} OK, skip {c!.error}
                </Button>
              )}
              <Button onClick={() => void commit()} disabled={busy === 'commit' || c!.error > 0 || todo === 0} className="gap-1.5">
                {busy === 'commit' && <Loader2 className="size-4 animate-spin" />}
                Import {c!.new ? `${c!.new} new` : ''}{c!.new && c!.update ? ' and ' : ''}{c!.update ? `update ${c!.update}` : ''}{!todo ? '' : ''}
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
