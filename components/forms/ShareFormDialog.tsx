'use client'

import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Copy, Loader2, Mail, MessageCircle, TabletSmartphone } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { useUserContext } from '@/components/RoleContext'
import { usePhonePrefix } from '@/hooks/usePhonePrefix'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { whatsappUrl } from '@/lib/clients'
import { formMessage, formPath } from '@/lib/forms'

export type WaitingForm = { id: string; name: string; token: string; client_name: string; client_phone: string | null }

/** Give a waiting form to the client: on this device, by email, by WhatsApp from the salon's own phone, or as a link. */
export function ShareFormDialog({ form, canEmail, onClose }: { form: WaitingForm | null; canEmail: boolean; onClose: () => void }) {
  const { ownerId } = useUserContext()
  const prefix = usePhonePrefix()
  const [salon, setSalon] = useState('')
  const [email, setEmail] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!form || !ownerId) return
    let live = true
    setEmail('')
    void Promise.resolve(createClient().from('profiles').select('salon_name').eq('id', ownerId).single()).then(({ data }) => { if (live) setSalon(data?.salon_name ?? '') })
    if (canEmail) void Promise.resolve(createClient().rpc('form_send_info', { p_id: form.id })).then(({ data }) => { if (live) setEmail((data as { email?: string | null } | null)?.email ?? '') })
    return () => { live = false }
  }, [form, ownerId, canEmail])

  if (!form) return null
  const link = `${window.location.origin}${formPath(form.token)}`
  const wa = whatsappUrl(form.client_phone, prefix, formMessage(salon || 'the salon', form.client_name.split(' ')[0], form.name, link))

  async function sendEmail() {
    setBusy(true)
    const r = await fetch('/api/forms/send', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: form!.id, email }) })
    const j = (await r.json().catch(() => ({}))) as { error?: string; email?: string }
    setBusy(false)
    if (!r.ok) { toast.error(j.error ?? 'The email couldn’t be sent'); return }
    toast.success(`Sent to ${j.email}`); onClose()
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{form.name}</DialogTitle>
          <DialogDescription>For {form.client_name}. The link is private and opens only this form.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <Button className="w-full gap-2" onClick={() => { window.open(`${formPath(form.token)}?here=1`, '_blank', 'noopener'); onClose() }}><TabletSmartphone className="size-4" /> Fill in on this device</Button>
          <div className="grid grid-cols-2 gap-2">
            {wa ? <Button variant="outline" className="gap-2" onClick={() => window.open(wa, '_blank', 'noopener')}><MessageCircle className="size-4" /> WhatsApp</Button>
              : <Button variant="outline" className="gap-2" disabled title="This client has no phone number WhatsApp can use"><MessageCircle className="size-4" /> WhatsApp</Button>}
            <Button variant="outline" className="gap-2" onClick={() => { navigator.clipboard.writeText(link).then(() => toast.success('Link copied'), () => toast.error('Couldn’t copy the link')) }}><Copy className="size-4" /> Copy link</Button>
          </div>
          {canEmail && (
            <form className="space-y-1.5" onSubmit={(e) => { e.preventDefault(); void sendEmail() }}>
              <Label htmlFor="form-email">Send by email</Label>
              <div className="flex gap-2">
                <Input id="form-email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="client@example.com" />
                <Button type="submit" variant="outline" disabled={busy || !email.trim()} className="gap-2">{busy ? <Loader2 className="size-4 animate-spin" /> : <Mail className="size-4" />} Send</Button>
              </div>
            </form>
          )}
          <p className="text-xs text-gray-500">WhatsApp opens with the message ready: you press Send.</p>
        </div>
      </DialogContent>
    </Dialog>
  )
}
