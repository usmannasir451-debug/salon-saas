'use client'

import { useCallback, useEffect, useState } from 'react'
import { AlertTriangle } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { useFeatures } from '@/lib/features'
import { useUserContext } from '@/components/RoleContext'
import { can } from '@/lib/permissions'
import { Button } from '@/components/ui/button'
import { FormDetailDialog } from '@/components/forms/FormDetailDialog'
import { SendFormDialog } from '@/components/forms/SendFormDialog'
import { ShareFormDialog, type WaitingForm } from '@/components/forms/ShareFormDialog'
import type { FormRow } from '@/lib/forms'

/** A client's forms on their profile: what to look out for first, then signed and waiting forms. */
export function ClientFormsCard({ phone, name, locale }: { phone: string; name: string; locale: string }) {
  const ctx = useUserContext()
  const { features } = useFeatures()
  const allowed = can(ctx, 'forms')
  const [rows, setRows] = useState<FormRow[] | null>(null)
  const [read, setRead] = useState<string | null>(null)
  const [send, setSend] = useState(false)
  const [share, setShare] = useState<WaitingForm | null>(null)
  const [all, setAll] = useState(false)

  const load = useCallback(async () => {
    if (!allowed) return
    const { data, error } = await createClient().rpc('client_forms_for', { p_phone: phone })
    setRows(error || !data ? null : (data as FormRow[]))
  }, [phone, allowed])
  useEffect(() => { void load() }, [load])

  if (!rows || (!features.forms && rows.length === 0)) return null
  const today = new Date().toISOString().slice(0, 10)
  const day = (iso: string) => new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(new Date(iso))
  const valid = (r: FormRow) => r.status === 'signed' && (!r.expires_on || r.expires_on >= today)
  // only what still counts: withdrawn and expired forms don't warn
  const seen = new Set<string>()
  const alerts = rows.filter(valid).filter((r) => !seen.has(r.name) && seen.add(r.name)).flatMap((r) => r.alerts)

  return (
    <div className="rounded-2xl bg-card p-4 shadow-sf-card ring-1 ring-[#e6e5ef] dark:ring-white/8">
      <div className="flex items-center justify-between gap-2">
        <p className="text-[15px] font-semibold text-gray-900">Forms</p>
        {features.forms && <Button size="sm" variant="outline" onClick={() => setSend(true)}>Send a form</Button>}
      </div>
      {alerts.length > 0 && (
        <div className="mt-3 rounded-lg bg-amber-50 p-3 text-[13px] text-amber-950">
          <p className="flex items-center gap-1.5 font-semibold"><AlertTriangle className="size-4" /> Check before any treatment</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5">{alerts.map((a, i) => <li key={i}>{a.question}{a.details ? <> <strong>{a.details}</strong></> : null}</li>)}</ul>
        </div>
      )}
      {rows.length === 0 ? <p className="mt-2 text-sm text-gray-500">No forms yet.</p> : (
        <ul className="mt-2 divide-y divide-[#efeef5] dark:divide-white/8">
          {(all ? rows : rows.slice(0, 4)).map((r) => (
            <li key={r.id}>
              <button type="button" className="flex w-full items-center justify-between gap-3 rounded-md py-2.5 text-left hover:bg-gray-50 dark:hover:bg-white/5"
                onClick={() => (r.status === 'pending' ? setShare({ id: r.id, name: r.name, token: r.token!, client_name: r.client_name, client_phone: r.client_phone }) : setRead(r.id))}>
                <span className="min-w-0"><span className="block truncate text-sm font-medium text-gray-900">{r.name}</span>
                  <span className="block text-[12.5px] text-gray-500">{r.status === 'pending' ? 'Waiting for the client' : `Signed ${day(r.signed_at!)}`}</span></span>
                <span className={`shrink-0 text-[12.5px] ${r.status === 'pending' ? 'text-amber-700' : valid(r) ? 'text-emerald-700' : 'text-gray-500'}`}>{r.status === 'pending' ? 'Not signed' : r.status === 'void' ? 'Withdrawn' : valid(r) ? 'Valid' : 'Expired'}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {rows.length > 4 && <button type="button" onClick={() => setAll(!all)} className="mt-1 text-[12.5px] font-medium text-primary hover:underline">{all ? 'Show fewer' : `Show all ${rows.length}`}</button>}
      <SendFormDialog open={send} client={{ name, phone }} onClose={() => { setSend(false); void load() }} onCreated={(f) => { setSend(false); setShare(f); void load() }} />
      <ShareFormDialog form={share} canEmail onClose={() => { setShare(null); void load() }} />
      <FormDetailDialog id={read} onClose={() => setRead(null)} onChanged={load} />
    </div>
  )
}
