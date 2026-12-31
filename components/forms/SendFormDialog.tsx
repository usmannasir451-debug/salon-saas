'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { toast } from 'sonner'
import { createClient } from '@/lib/supabase/client'
import { useUserContext } from '@/components/RoleContext'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import type { WaitingForm } from '@/components/forms/ShareFormDialog'
import { formError } from '@/lib/forms'

/** Choose a form for a client; gives back its private link to share. */
export function SendFormDialog({ open, client, onClose, onCreated }: { open: boolean; client?: { name: string; phone: string }; onClose: () => void; onCreated: (f: WaitingForm) => void }) {
  const { ownerId } = useUserContext()
  const [forms, setForms] = useState<{ id: string; name: string }[] | null>(null)
  const [branches, setBranches] = useState<{ id: string; name: string }[]>([])
  const [form, setForm] = useState('')
  const [branch, setBranch] = useState('')
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!open || !ownerId) return
    setName(client?.name ?? ''); setPhone(client?.phone ?? '')
    const sb = createClient()
    void Promise.all([
      sb.from('form_templates').select('id, name').eq('owner_id', ownerId).eq('is_active', true).order('name'),
      sb.from('branches').select('id, name').eq('user_id', ownerId).order('name'),
    ]).then(([t, b]) => {
      const list = (t.data ?? []) as { id: string; name: string }[]
      setForms(list); setForm((x) => (list.some((f) => f.id === x) ? x : list[0]?.id ?? ''))
      const bl = (b.data ?? []) as { id: string; name: string }[]
      setBranches(bl); setBranch((x) => x || bl[0]?.id || '')
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, ownerId])

  async function create(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    const { data, error } = await createClient().rpc('form_create', { p_template: form, p_client_name: name, p_client_phone: phone || null, p_branch: branch || null })
    setBusy(false)
    if (error) { toast.error(formError(error.message)); return }
    const d = data as { id: string; token: string }
    onCreated({ id: d.id, token: d.token, name: forms?.find((f) => f.id === form)?.name ?? 'Form', client_name: name.trim(), client_phone: phone.trim() || null })
  }
  const sel = 'h-9 w-full rounded-md border border-input bg-white px-2 text-sm text-gray-800'

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Send a form</DialogTitle>
          <DialogDescription>{client ? `For ${client.name}` : 'The client gets a private link, or fills it in on this device.'}</DialogDescription>
        </DialogHeader>
        {forms && forms.length === 0 ? (
          <p className="text-sm text-gray-600">You don’t have any forms yet. <Link href="/forms" className="font-medium text-primary underline">Create one in Forms</Link>.</p>
        ) : (
          <form onSubmit={create} className="space-y-4">
            {!client && (
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5"><Label htmlFor="sf-name">Client’s name</Label><Input id="sf-name" required value={name} maxLength={120} onChange={(e) => setName(e.target.value)} /></div>
                <div className="space-y-1.5"><Label htmlFor="sf-phone">Phone</Label><Input id="sf-phone" type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} /></div>
              </div>
            )}
            <div className="space-y-1.5"><Label htmlFor="sf-form">Form</Label>
              <select id="sf-form" required value={form} onChange={(e) => setForm(e.target.value)} className={sel}>{(forms ?? []).map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}</select></div>
            {branches.length > 1 && <div className="space-y-1.5"><Label htmlFor="sf-branch">Location</Label>
              <select id="sf-branch" value={branch} onChange={(e) => setBranch(e.target.value)} className={sel}>{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></div>}
            <Button type="submit" disabled={busy || !form || !name.trim()} className="w-full">Continue</Button>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}
