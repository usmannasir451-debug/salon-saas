'use client'

import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Printer } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { BrandLoader } from '@/components/brand/BrandLoader'
import { useConfirm } from '@/components/ConfirmProvider'
import { FormReadout } from '@/components/forms/FormReadout'
import { formError, type FormDetail } from '@/lib/forms'

/** A signed form: read, print, mark as withdrawn, or (owner) erase. */
export function FormDetailDialog({ id, onClose, onChanged }: { id: string | null; onClose: () => void; onChanged?: () => void }) {
  const askConfirm = useConfirm()
  const [d, setD] = useState<FormDetail | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [voiding, setVoiding] = useState(false)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    setD(null); setProblem(null); setVoiding(false); setReason('')
    if (!id) return
    let live = true
    createClient().rpc('form_detail', { p_id: id }).then(({ data, error }) => {
      if (!live) return
      if (error || !data) setProblem(error ? formError(error.message) : 'This form isn’t there any more, or your role can’t open it.')
      else setD(data as FormDetail)
    })
    return () => { live = false }
  }, [id])

  async function run(fn: 'form_void' | 'form_erase', done: string) {
    setBusy(true)
    const { error } = await createClient().rpc(fn, fn === 'form_void' ? { p_id: id, p_reason: reason } : { p_id: id })
    setBusy(false)
    if (error) { toast.error(formError(error.message)); return }
    toast.success(done); onChanged?.(); onClose()
  }
  async function erase() {
    if (!(await askConfirm({ title: 'Erase this form for good?', body: 'The answers and the signature are deleted and can’t be brought back. Do this only when the client asks for their data to be erased and you don’t have to keep it, for example for your insurer.', confirmLabel: 'Erase for good', danger: true }))) return
    await run('form_erase', 'Form erased')
  }

  return (
    <Dialog open={!!id} onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{d?.name ?? 'Form'}</DialogTitle>
          <DialogDescription>{d ? `${d.client_name}${d.client_phone ? ` · ${d.client_phone}` : ''}` : 'Signed form'}</DialogDescription>
        </DialogHeader>
        {problem && <p className="py-6 text-sm text-gray-600">{problem}</p>}
        {!d && !problem && <div className="flex justify-center py-10"><BrandLoader /></div>}
        {d && !d.snapshot && <p className="py-4 text-sm text-gray-600">The client hasn’t filled in this form yet.</p>}
        {d?.snapshot && <FormReadout d={d} />}
        {d && voiding && (
          <div className="space-y-2 rounded-lg border border-gray-200 p-3">
            <Label htmlFor="void-reason">Why is it withdrawn?</Label>
            <Input id="void-reason" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} placeholder="E.g. the client withdrew their consent" />
            <p className="text-xs text-gray-500">The form stays on record as withdrawn. If the client’s booking needs it, they’ll be asked to sign again.</p>
            <div className="flex gap-2">
              <Button size="sm" disabled={busy || !reason.trim()} onClick={() => run('form_void', 'Form marked as withdrawn')}>Mark as withdrawn</Button>
              <Button size="sm" variant="outline" onClick={() => setVoiding(false)}>Back</Button>
            </div>
          </div>
        )}
        {d?.snapshot && !voiding && (
          <div className="flex flex-wrap gap-2 border-t border-gray-100 pt-4">
            <Button size="sm" variant="outline" className="gap-1.5" onClick={() => window.open(`/print/form/${d.id}?auto=1`, '_blank', 'noopener')}><Printer className="size-4" /> Print or save as PDF</Button>
            {d.can_void && <Button size="sm" variant="outline" onClick={() => setVoiding(true)}>Mark as withdrawn</Button>}
            {d.can_erase && <Button size="sm" variant="ghost" className="ml-auto text-red-600 hover:bg-red-50 hover:text-red-700" disabled={busy} onClick={erase}>Erase for good</Button>}
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
