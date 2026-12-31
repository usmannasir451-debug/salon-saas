'use client'

import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { AlertTriangle, Check, FileText } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { useFeatures } from '@/lib/features'
import { Button } from '@/components/ui/button'
import { useConfirm } from '@/components/ConfirmProvider'
import { FormDetailDialog } from '@/components/forms/FormDetailDialog'
import { ShareFormDialog, type WaitingForm } from '@/components/forms/ShareFormDialog'
import { formError, type AppointmentForm } from '@/lib/forms'

/** On a booking: which forms it needs, whether they're signed, and what to look out for. Nothing shows when no form is needed. */
export function AppointmentForms({ appointmentId, clientName, clientPhone, open, className = '' }: { appointmentId: string; clientName: string; clientPhone: string | null | undefined; open: boolean; className?: string }) {
  const askConfirm = useConfirm()
  const { features } = useFeatures()
  const [list, setList] = useState<AppointmentForm[]>([])
  const [share, setShare] = useState<WaitingForm | null>(null)
  const [read, setRead] = useState<string | null>(null)

  const load = useCallback(async () => {
    const { data, error } = await createClient().rpc('appointment_forms', { p_appt: appointmentId })
    setList(error ? [] : ((data ?? []) as AppointmentForm[]))   // before the database update there is simply nothing to show
  }, [appointmentId])
  useEffect(() => {
    if (!features.forms) { setList([]); return }
    void load()
    // the client may have just signed on the tablet or their phone
    const again = () => { if (document.visibilityState === 'visible') void load() }
    document.addEventListener('visibilitychange', again)
    return () => document.removeEventListener('visibilitychange', again)
  }, [load, features.forms])

  async function skip(f: AppointmentForm) {
    if (!(await askConfirm({ title: `Skip “${f.name}” for this booking?`, body: 'The client won’t be asked to sign it this time. This is recorded in the activity log.', confirmLabel: 'Skip this time' }))) return
    const { error } = await createClient().rpc('form_skip', { p_id: f.id, p_appt: appointmentId })
    if (error) toast.error(formError(error.message))
    void load()
  }

  const shown = list.filter((f) => f.status !== 'skipped' || open)
  if (shown.length === 0) return null
  return (
    <div className={className}>
      <p className="mb-2 text-[11.5px] font-medium text-muted-foreground">Forms</p>
      <ul className="space-y-2">
        {shown.map((f) => (
          <li key={f.id} className="rounded-xl border border-[#e6e5ef] p-3 text-sm dark:border-white/10">
            <div className="flex items-center gap-2">
              {f.status === 'signed' ? <Check className="size-4 shrink-0 text-emerald-700" /> : <FileText className="size-4 shrink-0 text-muted-foreground" />}
              <span className="min-w-0 flex-1 truncate font-medium">{f.name}</span>
              <span className={`shrink-0 text-[12.5px] ${f.status === 'signed' ? 'text-emerald-700' : f.status === 'pending' ? 'font-medium text-amber-700' : 'text-muted-foreground'}`}>
                {f.status === 'signed' ? 'Signed' : f.status === 'pending' ? 'Not signed' : 'Skipped'}</span>
            </div>
            {f.flagged && (
              <div className="mt-2 rounded-lg bg-amber-50 p-2 text-[13px] text-amber-950">
                <p className="flex items-center gap-1.5 font-medium"><AlertTriangle className="size-3.5" /> Check before the treatment</p>
                {f.alerts.length > 0 ? <ul className="mt-1 list-disc pl-5">{f.alerts.map((a, i) => <li key={i}>{a.question}{a.details ? <> <strong>{a.details}</strong></> : null}</li>)}</ul>
                  : <p className="mt-0.5">Ask a colleague who can open signed forms.</p>}
              </div>
            )}
            {f.status === 'pending' && open && (
              <div className="mt-2 flex flex-wrap gap-2">
                <Button size="sm" variant="outline" onClick={() => setShare({ id: f.id, name: f.name, token: f.token!, client_name: clientName, client_phone: clientPhone ?? null })}>Fill in or send</Button>
                {f.can_open && <Button size="sm" variant="ghost" onClick={() => skip(f)}>Skip this time</Button>}
              </div>
            )}
            {f.status === 'signed' && f.can_open && <Button size="sm" variant="ghost" className="mt-1.5 -ml-2" onClick={() => setRead(f.id)}>Open form</Button>}
          </li>
        ))}
      </ul>
      <ShareFormDialog form={share} canEmail={!!list.find((f) => f.id === share?.id)?.can_open} onClose={() => { setShare(null); void load() }} />
      <FormDetailDialog id={read} onClose={() => setRead(null)} onChanged={load} />
    </div>
  )
}
