'use client'

import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import { Loader2 } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { useConfirm } from '@/components/ConfirmProvider'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { AUDIENCES, audienceCount, campaignError, draftProblem, fillIn, type AudienceRule, type CampaignPerson, type CampaignsOverview, type Draft } from '@/lib/campaigns/core'
import { zonedIso } from '@/lib/ap'
import type { SegmentKey } from '@/lib/clients'

const sel = 'h-9 w-full rounded-md border border-input bg-white px-2 text-sm text-gray-800'
const n = (x: number, one: string, many: string) => `${x.toLocaleString()} ${x === 1 ? one : many}`

/** Write a campaign: who, what, how it looks, then send, schedule or save. */
export function CampaignDialog({ draft, people, services, overview, onClose, onDone }: { draft: Draft; people: CampaignPerson[]; services: { id: string; name: string }[]; overview: CampaignsOverview; onClose: () => void; onDone: () => void }) {
  const askConfirm = useConfirm()
  const [d, setD] = useState<Draft>(draft)
  const [dirty, setDirty] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [later, setLater] = useState(false)
  const [when, setWhen] = useState({ date: '', time: '10:00' })
  const { salon } = overview
  const rule: AudienceRule = overview.settings.audience_rule
  const oneOff = d.kind === 'broadcast'
  const count = useMemo(() => audienceCount(people, d.audience, salon.today, rule), [people, d.audience, salon.today, rule])
  const problem = draftProblem(d)
  const patch = (p: Partial<Draft>) => { setD((x) => ({ ...x, ...p })); setDirty(true) }
  const example = count.list[0]?.name ?? 'Alex'
  const shown = { name: example, salon: salon.name ?? 'Your salon' }

  async function save(): Promise<string | null> {
    if (problem) { toast.error(problem); return null }
    const { data, error } = await createClient().rpc('campaign_save', { p: d })
    if (error) { toast.error(campaignError(error.message)); return null }
    setD((x) => ({ ...x, id: data as string })); setDirty(false)
    return data as string
  }
  async function saveOnly() {
    setBusy('save'); const id = await save(); setBusy(null)
    if (id) { toast.success(oneOff ? 'Draft saved' : 'Saved'); onDone() }
  }
  async function test() {
    if (problem) { toast.error(problem); return }
    setBusy('test')
    const r = await fetch('/api/campaigns/test', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(d) })
    const j = (await r.json().catch(() => ({}))) as { error?: string; email?: string }
    setBusy(null)
    if (r.ok) toast.success(`Test sent to ${j.email}`); else toast.error(j.error ?? 'The test couldn’t be sent')
  }
  async function send() {
    if (problem) { toast.error(problem); return }
    const at = later ? (when.date && when.time ? zonedIso(when.date, when.time, salon.timezone) : null) : null
    if (later && !at) { toast.error('Choose the day and time'); return }
    if (at && Date.parse(at) < Date.now()) { toast.error('Choose a time in the future'); return }
    const c = n(count.list.length, 'client', 'clients')
    if (!(await askConfirm({ title: later ? `Schedule this email for ${c}?` : `Send this email to ${c} now?`, body: later ? 'The list is made again at that time, so new clients in the group are included. You can take it back until then.' : 'It can’t be taken back once it’s sent.', confirmLabel: later ? 'Schedule' : 'Send now' }))) return
    setBusy('send')
    const id = await save()
    if (!id) { setBusy(null); return }
    const r = await fetch('/api/campaigns/send', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, at }) })
    const j = (await r.json().catch(() => ({}))) as { error?: string }
    setBusy(null)
    if (!r.ok) { toast.error(j.error ?? campaignError(null)); return }
    toast.success(later ? 'Scheduled' : 'On its way'); onDone()
  }
  async function close() {
    if (dirty && !(await askConfirm({ title: 'Close without saving?', body: 'What you’ve written will be lost.', confirmLabel: 'Close without saving', danger: true }))) return
    onClose()
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o) void close() }}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>{d.kind === 'birthday' ? 'Birthday email' : d.kind === 'win_back' ? 'Win-back email' : d.id ? 'Edit email' : 'New email'}</DialogTitle>
          <DialogDescription>Use {'{first_name}'} for the client’s first name and {'{salon}'} for your salon’s name.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-6 md:grid-cols-2">
          <div className="space-y-4">
            {oneOff ? (
              <div className="space-y-3">
                <div className="space-y-1.5"><Label htmlFor="cp-aud">Send to</Label>
                  <select id="cp-aud" className={sel} value={d.audience.segment ?? 'all'} onChange={(e) => patch({ audience: { ...d.audience, segment: e.target.value as SegmentKey | 'all' } })}>
                    {AUDIENCES.map((a) => <option key={a.key} value={a.key}>{a.label}</option>)}
                  </select>
                  <p className="text-xs text-gray-500">{AUDIENCES.find((a) => a.key === (d.audience.segment ?? 'all'))?.hint}</p></div>
                <div className="space-y-1.5"><Label htmlFor="cp-svc">Who usually book</Label>
                  <select id="cp-svc" className={sel} value={d.audience.service_id ?? ''} onChange={(e) => patch({ audience: { ...d.audience, service_id: e.target.value || undefined } })}>
                    <option value="">Any service</option>{services.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </select></div>
                <div className="rounded-lg bg-[#f7f7fa] p-3 text-sm text-gray-700" aria-live="polite">
                  <p className="font-semibold text-gray-900">{n(count.list.length, 'client will get it', 'clients will get it')}</p>
                  {count.group > count.list.length && <p className="mt-1 text-[13px]">Of {count.group.toLocaleString()} in this group: {[count.notAsked && `${count.notAsked} haven’t agreed to marketing emails`, count.saidNo && `${count.saidNo} said no`, count.noEmail && `${count.noEmail} have no email`].filter(Boolean).join(', ') || 'some share an email address'}.</p>}
                </div>
              </div>
            ) : d.kind === 'birthday' ? (
              <div className="space-y-1.5"><Label htmlFor="cp-days">Days before the birthday</Label><Input id="cp-days" type="number" min={0} max={21} className="w-28" value={d.days_before} onChange={(e) => patch({ days_before: Number(e.target.value) })} />
                <p className="text-xs text-gray-500">0 sends it on the day. Only clients whose birthday you’ve saved get it, once a year.</p></div>
            ) : (
              <div className="space-y-1.5"><Label htmlFor="cp-inactive">Days since the last visit</Label><Input id="cp-inactive" type="number" min={14} max={730} className="w-28" value={d.inactive_days} onChange={(e) => patch({ inactive_days: Number(e.target.value) })} />
                <p className="text-xs text-gray-500">Sent once per gap, if nothing is booked. Clients who left much longer ago aren’t included: write them a one-off email instead.</p></div>
            )}
            <div className="space-y-1.5"><Label htmlFor="cp-subject">Subject</Label><Input id="cp-subject" maxLength={150} value={d.subject} onChange={(e) => patch({ subject: e.target.value })} /></div>
            <div className="space-y-1.5"><Label htmlFor="cp-body">Message</Label><Textarea id="cp-body" rows={10} maxLength={5000} value={d.body} onChange={(e) => patch({ body: e.target.value })} /></div>
            {salon.booking ? <label className="flex items-center gap-3 text-sm text-gray-800"><Switch checked={d.book_button} onCheckedChange={(v) => patch({ book_button: v })} aria-label="Add a Book now button" /> Add a “Book now” button</label>
              : <p className="text-xs text-gray-500">Turn on online booking to add a “Book now” button.</p>}
          </div>
          <div>
            <p className="mb-1.5 text-sm font-medium text-gray-900">Preview</p>
            <div className="rounded-xl border border-gray-200 bg-white p-5 text-sm text-gray-800">
              <p className="text-xs text-gray-500">{shown.salon}</p>
              <p className="mt-2 text-lg font-semibold break-words text-gray-900">{d.subject.trim() ? fillIn(d.subject, shown) : 'Your subject'}</p>
              <p className="mt-3 break-words whitespace-pre-wrap">{d.body.trim() ? fillIn(d.body, shown) : 'Your message'}</p>
              {salon.booking && d.book_button && <span className="mt-4 inline-block rounded-lg bg-[#1f1d4f] px-4 py-2 font-semibold text-white">Book now</span>}
              <p className="mt-5 border-t border-gray-100 pt-3 text-xs text-gray-500">Your address and an unsubscribe link are added to every email.</p>
            </div>
          </div>
        </div>

        {!salon.has_address && <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">Add your salon’s address in Settings before you send: marketing emails must show it.</p>}
        {oneOff && (
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-gray-100 pt-4 text-sm">
            <label className="flex items-center gap-2"><input type="radio" name="cp-when" className="size-4 accent-[#3c3591]" checked={!later} onChange={() => setLater(false)} /> Send now</label>
            <label className="flex items-center gap-2"><input type="radio" name="cp-when" className="size-4 accent-[#3c3591]" checked={later} onChange={() => setLater(true)} /> Send later</label>
            {later && <><Input type="date" aria-label="Day" className="h-9 w-40" min={salon.today} value={when.date} onChange={(e) => setWhen({ ...when, date: e.target.value })} /><Input type="time" aria-label="Time" className="h-9 w-28" value={when.time} onChange={(e) => setWhen({ ...when, time: e.target.value })} /></>}
          </div>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="ghost" className="mr-auto" disabled={!!busy} onClick={() => void test()}>{busy === 'test' && <Loader2 className="size-4 animate-spin" />} Send me a test</Button>
          <Button variant={oneOff ? 'outline' : 'default'} disabled={!!busy} onClick={() => void saveOnly()}>{busy === 'save' && <Loader2 className="size-4 animate-spin" />} {oneOff ? 'Save draft' : 'Save'}</Button>
          {oneOff && <Button disabled={!!busy || count.list.length === 0 || !salon.has_address} onClick={() => void send()}>{busy === 'send' && <Loader2 className="size-4 animate-spin" />} {later ? 'Schedule' : 'Send'}</Button>}
        </div>
      </DialogContent>
    </Dialog>
  )
}
