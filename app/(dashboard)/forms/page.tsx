'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { AlertTriangle, Plus, Search, Send } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { useUserContext } from '@/components/RoleContext'
import { useConfirm } from '@/components/ConfirmProvider'
import { can } from '@/lib/permissions'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { PageLoader } from '@/components/brand/BrandLoader'
import { Pagination } from '@/components/ui/pagination'
import { readPageSize, savePageSize, type PageSize } from '@/lib/pagination'
import { TemplateDialog, type TemplateDraft } from '@/components/forms/TemplateDialog'
import { FormDetailDialog } from '@/components/forms/FormDetailDialog'
import { SendFormDialog } from '@/components/forms/SendFormDialog'
import { ShareFormDialog, type WaitingForm } from '@/components/forms/ShareFormDialog'
import { appliesText, blankTemplate, formError, repeatText, STARTERS, type FormRow, type FormTemplate } from '@/lib/forms'

type Svc = { id: string; name: string; category: string | null }
type Status = 'all' | 'signed' | 'pending' | 'flagged' | 'void'
const STATUSES: [Status, string][] = [['all', 'All'], ['flagged', 'To check'], ['signed', 'Signed'], ['pending', 'Not signed'], ['void', 'Withdrawn']]

/** Consultation and consent forms: the forms the salon uses, and the ones clients have signed. */
export default function FormsPage() {
  const ctx = useUserContext()
  const askConfirm = useConfirm()
  const { ownerId } = ctx
  const canManage = can(ctx, 'forms_manage')
  const [tab, setTab] = useState<'signed' | 'templates'>('signed')
  const [error, setError] = useState<string | null>(null)

  // the salon's forms
  const [templates, setTemplates] = useState<FormTemplate[] | null>(null)
  const [services, setServices] = useState<Svc[]>([])
  const [draft, setDraft] = useState<TemplateDraft | null>(null)
  const loadTemplates = useCallback(async () => {
    if (!ownerId) return
    const sb = createClient()
    const [t, s] = await Promise.all([
      sb.from('form_templates').select('id, name, intro, fields, consent_text, require_signature, applies, service_ids, repeat_rule, valid_months, is_active, version').eq('owner_id', ownerId).order('created_at'),
      sb.from('services').select('id, name, service_categories(name)').eq('user_id', ownerId).order('name'),
    ])
    if (t.error) { setError(formError(t.error.message)); setTemplates([]); return }
    const list = (t.data ?? []) as FormTemplate[]
    setTemplates(list)
    if (list.length === 0) setTab('templates')   // nothing set up yet: start there
    setServices(((s.data ?? []) as unknown as { id: string; name: string; service_categories: { name: string } | { name: string }[] | null }[]).map((x) => {
      const c = Array.isArray(x.service_categories) ? x.service_categories[0] : x.service_categories
      return { id: x.id, name: x.name, category: c?.name ?? null }
    }))
  }, [ownerId])
  useEffect(() => { void loadTemplates() }, [loadTemplates])
  const names = useMemo(() => Object.fromEntries(services.map((s) => [s.id, s.name])), [services])

  // clients' forms, one page at a time from the database
  const [status, setStatus] = useState<Status>('all')
  const [q, setQ] = useState('')
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [size, setSize] = useState<PageSize>(20)
  const [data, setData] = useState<{ total: number; rows: FormRow[] } | null>(null)
  const [read, setRead] = useState<string | null>(null)
  const [send, setSend] = useState(false)
  const [share, setShare] = useState<WaitingForm | null>(null)
  useEffect(() => {
    setSize(readPageSize('forms'))
    const open = new URLSearchParams(window.location.search).get('open')   // from the bell
    if (open) { setRead(open); window.history.replaceState(null, '', '/forms') }
  }, [])
  useEffect(() => { const t = setTimeout(() => { setSearch(q.trim()); setPage(1) }, 350); return () => clearTimeout(t) }, [q])
  const seq = useRef(0)
  const loadRows = useCallback(async () => {
    if (!ownerId) return
    const mine = ++seq.current
    const { data: d, error: e } = await createClient().rpc('forms_list', { p_status: status, p_search: search || null, p_limit: size, p_offset: (page - 1) * size })
    if (mine !== seq.current) return
    if (e) { setError(formError(e.message)); return }
    setData(d as { total: number; rows: FormRow[] })
  }, [ownerId, status, search, page, size])
  useEffect(() => { void loadRows() }, [loadRows])

  async function remove(t: FormTemplate) {
    if (!(await askConfirm({ title: `Delete “${t.name}”?`, body: 'Clients who haven’t signed it yet won’t be asked any more. Forms already signed are kept.', confirmLabel: 'Delete form', danger: true }))) return
    const { error: e } = await createClient().rpc('form_template_delete', { p_id: t.id })
    if (e) { toast.error(formError(e.message)); return }
    toast.success('Form deleted'); void loadTemplates(); void loadRows()
  }

  const day = (iso: string) => new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(iso))
  const starters = STARTERS.filter((s) => !(templates ?? []).some((t) => t.name === s.name))

  return (
    <div className="mx-auto max-w-6xl space-y-5 p-4 sm:p-6 lg:p-8">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-gray-900">Forms</h1>
          <p className="mt-1 text-sm text-gray-500">Consultation and consent forms. Clients get them with their booking, or sign on your device.</p>
        </div>
        <div className="flex gap-2">
          {(templates ?? []).some((t) => t.is_active) && <Button variant="outline" className="gap-1.5" onClick={() => setSend(true)}><Send className="size-4" /> Send a form</Button>}
          {canManage && <Button className="gap-1.5" onClick={() => setDraft(blankTemplate())}><Plus className="size-4" /> New form</Button>}
        </div>
      </div>
      {error && <p className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">{error}</p>}

      <div className="flex gap-1 border-b border-gray-200" role="tablist">
        {([['signed', 'Clients’ forms'], ['templates', 'Your forms']] as const).map(([k, l]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={`-mb-px border-b-2 px-4 py-2 text-sm font-medium ${tab === k ? 'border-[#3c3591] text-gray-900' : 'border-transparent text-gray-500 hover:text-gray-900'}`}>{l}</button>
        ))}
      </div>

      {tab === 'signed' && !error && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            {STATUSES.map(([k, l]) => <button key={k} type="button" aria-pressed={status === k} onClick={() => { setStatus(k); setPage(1) }} className={`h-8 rounded-md px-3 text-[13px] font-medium ${status === k ? 'bg-[#1b1a3f] text-white' : 'text-gray-600 hover:bg-gray-100'}`}>{l}</button>)}
            <div className="relative ml-auto w-full sm:w-72"><Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-gray-400" /><Input aria-label="Search forms" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Client, phone or form" className="h-9 pl-9" /></div>
          </div>
          {!data ? <PageLoader className="min-h-[30vh]" /> : data.rows.length === 0 ? (
            <div className="rounded-lg border border-dashed border-gray-300 bg-white py-14 text-center">
              <p className="text-sm font-medium text-gray-900">{search || status !== 'all' ? 'No forms match' : 'No client forms yet'}</p>
              <p className="mt-1 text-sm text-gray-500">{search || status !== 'all' ? 'Try another search or filter.' : 'They appear here when a booking needs one, or when you send one.'}</p>
            </div>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-gray-200 bg-white">
              <table className="w-full min-w-[640px] text-sm">
                <thead className="border-b border-gray-200 text-left"><tr><th className="px-4 py-2.5">Client</th><th className="px-4 py-2.5">Form</th><th className="px-4 py-2.5">Visit</th><th className="px-4 py-2.5">Status</th><th className="px-4 py-2.5"><span className="sr-only">Actions</span></th></tr></thead>
                <tbody className="divide-y divide-gray-100">
                  {data.rows.map((r) => (
                    <tr key={r.id}>
                      <td className="px-4 py-3"><span className="block font-medium text-gray-900">{r.client_name}</span>{r.client_phone && <span className="block text-xs text-gray-500">{r.client_phone}</span>}</td>
                      <td className="px-4 py-3 text-gray-700">{r.name}</td>
                      <td className="px-4 py-3 whitespace-nowrap text-gray-600">{r.appointment_date ? day(r.appointment_date + 'T12:00:00') : '—'}{r.branch && <span className="block text-xs text-gray-500">{r.branch}</span>}</td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        {r.status === 'signed' ? <span className="text-emerald-700">Signed {day(r.signed_at!)}</span> : r.status === 'void' ? <span className="text-gray-500">Withdrawn</span> : <span className="text-amber-700">Not signed</span>}
                        {r.status === 'signed' && r.alerts.length > 0 && <span className="mt-0.5 flex items-center gap-1 text-xs font-medium text-amber-800"><AlertTriangle className="size-3.5" /> To check</span>}
                      </td>
                      <td className="px-4 py-3 text-right">
                        {r.status === 'pending' ? <Button size="sm" variant="outline" onClick={() => setShare({ id: r.id, name: r.name, token: r.token!, client_name: r.client_name, client_phone: r.client_phone })}>Fill in or send</Button>
                          : <Button size="sm" variant="outline" onClick={() => setRead(r.id)}>Open</Button>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="border-t border-gray-100 px-3"><Pagination page={page} size={size} total={data.total} onPage={setPage} onSize={(n) => { setSize(n); savePageSize('forms', n); setPage(1) }} label="forms" one="form" /></div>
            </div>
          )}
        </>
      )}

      {tab === 'templates' && (templates === null ? <PageLoader className="min-h-[30vh]" /> : (
        <div className="space-y-6">
          {templates.length > 0 && (
            <ul className="divide-y divide-gray-100 rounded-lg border border-gray-200 bg-white">
              {templates.map((t) => (
                <li key={t.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="font-medium text-gray-900">{t.name}{!t.is_active && <span className="ml-2 rounded-full bg-gray-100 px-2 py-0.5 text-xs font-normal text-gray-600">Not in use</span>}</p>
                    <p className="mt-0.5 text-sm text-gray-500">{appliesText(t, names)} · {repeatText(t)} · {t.fields.filter((f) => f.type !== 'heading').length} questions</p>
                  </div>
                  {canManage && <div className="flex gap-1"><Button size="sm" variant="outline" onClick={() => setDraft(t)}>Edit</Button><Button size="sm" variant="ghost" className="text-red-600 hover:bg-red-50 hover:text-red-700" onClick={() => void remove(t)}>Delete</Button></div>}
                </li>
              ))}
            </ul>
          )}
          {canManage && !error && starters.length > 0 && (
            <section>
              <h2 className="text-[15px] font-semibold text-gray-900">Start from an example</h2>
              <p className="mt-1 max-w-2xl text-sm text-gray-500">Change these to suit your treatments. They aren’t legal or medical advice: have your insurer or a lawyer check the wording before you rely on it.</p>
              <ul className="mt-3 divide-y divide-gray-100 rounded-lg border border-gray-200 bg-white">
                {starters.map((s) => (
                  <li key={s.key} className="flex items-center gap-3 px-4 py-3">
                    <div className="min-w-0 flex-1"><p className="font-medium text-gray-900">{s.name}</p><p className="text-sm text-gray-500">{s.description}</p></div>
                    <Button size="sm" variant="outline" onClick={() => setDraft({ name: s.name, intro: s.intro, fields: s.fields, consent_text: s.consent_text, require_signature: s.require_signature, applies: s.applies, repeat_rule: s.repeat_rule, valid_months: s.valid_months, service_ids: [], is_active: true })}>Use this</Button>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {templates.length === 0 && !canManage && <p className="text-sm text-gray-500">There are no forms yet. The owner can create them.</p>}
        </div>
      ))}

      <TemplateDialog key={draft?.id ?? draft?.name ?? 'none'} draft={draft} services={services} onClose={() => setDraft(null)} onSaved={() => { setDraft(null); void loadTemplates() }} />
      <SendFormDialog open={send} onClose={() => setSend(false)} onCreated={(f) => { setSend(false); setShare(f); void loadRows() }} />
      <ShareFormDialog form={share} canEmail onClose={() => { setShare(null); void loadRows() }} />
      <FormDetailDialog id={read} onClose={() => setRead(null)} onChanged={loadRows} />
    </div>
  )
}
