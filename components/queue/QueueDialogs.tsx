'use client'

import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { toast } from 'sonner'
import { ArrowDown, ArrowUp, Check, Copy, Loader2, Phone, Plus, Trash2 } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { QrCode } from '@/components/QrCode'
import { checkinUrl, displayUrl, formatWait, minutesSince, minutesToTime, queueErrorMessage, type BoardStaff, type BoardTicket, type QueueSettings } from '@/lib/queue'

export type QService = { id: string; name: string; duration: number; price: number }
export type QStaff = { id: string; name: string; services: string[] | null }

const doesAll = (p: QStaff | undefined, ids: string[]) => !!p && (!p.services || ids.every((i) => p.services!.includes(i)))

// ─── Add a walk-in from the front desk ─────────────────────────────────────
export function AddWalkinDialog({ open, onOpenChange, branchId, services, staff, onAdded }: {
  open: boolean; onOpenChange: (v: boolean) => void; branchId: string | null
  services: QService[]; staff: QStaff[]; onAdded: (number: number) => void
}) {
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [ids, setIds] = useState<string[]>([])
  const [who, setWho] = useState<string>('')
  const [notes, setNotes] = useState('')
  const [q, setQ] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => { if (open) { setName(''); setPhone(''); setIds([]); setWho(''); setNotes(''); setQ(''); setError(null) } }, [open])

  const shown = services.filter((s) => !q.trim() || s.name.toLowerCase().includes(q.trim().toLowerCase()))
  const able = staff.filter((p) => ids.length === 0 || doesAll(p, ids))
  useEffect(() => { if (who && !able.some((p) => p.id === who)) setWho('') }, [able, who])

  async function save() {
    setError(null)
    if (name.trim().length < 2) { setError('Enter the customer’s name.'); return }
    if (phone.replace(/\D/g, '').length < 6) { setError('Enter a phone number.'); return }
    if (ids.length === 0) { setError('Choose at least one service.'); return }
    setSaving(true)
    const { data, error: e } = await createClient().rpc('queue_add', {
      p_branch: branchId, p_name: name.trim(), p_phone: phone.trim(), p_service_ids: ids, p_staff_id: who || null, p_notes: notes.trim() || null,
    })
    setSaving(false)
    if (e) { setError(queueErrorMessage(e.message)); return }
    onAdded((data as { number: number }).number)
    onOpenChange(false)
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader><DialogTitle>Add a walk-in</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <div><Label htmlFor="qa-name">Name</Label><Input id="qa-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} className="mt-1" /></div>
            <div><Label htmlFor="qa-phone">Phone</Label><Input id="qa-phone" type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={30} className="mt-1" /></div>
          </div>
          <div>
            <div className="flex items-center justify-between gap-2">
              <Label>Services</Label>
              <Input aria-label="Search services" placeholder="Search" value={q} onChange={(e) => setQ(e.target.value)} className="h-8 w-40" />
            </div>
            <div className="mt-1 max-h-48 divide-y divide-gray-100 overflow-y-auto rounded-md border">
              {shown.map((s) => {
                const on = ids.includes(s.id)
                return (
                  <button key={s.id} type="button" aria-pressed={on} onClick={() => setIds((c) => (on ? c.filter((x) => x !== s.id) : [...c, s.id]))}
                    className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-gray-50">
                    <span className={`flex h-4 w-4 items-center justify-center rounded border ${on ? 'border-[#3c3591] bg-[#3c3591]' : 'border-gray-300'}`}>{on && <Check className="h-3 w-3 text-white" />}</span>
                    <span className="flex-1">{s.name}</span><span className="text-xs text-gray-500">{s.duration} min</span>
                  </button>
                )
              })}
              {shown.length === 0 && <p className="p-3 text-sm text-gray-500">No services match.</p>}
            </div>
          </div>
          <div>
            <Label htmlFor="qa-who">Team member</Label>
            <select id="qa-who" value={who} onChange={(e) => setWho(e.target.value)} className="mt-1 h-9 w-full rounded-md border border-input bg-white px-2 text-sm">
              <option value="">Anyone available</option>
              {able.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
            {ids.length > 0 && able.length === 0 && <p className="mt-1 text-xs text-amber-700">Nobody working here does all of these services.</p>}
          </div>
          <div><Label htmlFor="qa-notes">Note <span className="font-normal text-gray-400">(optional)</span></Label><Input id="qa-notes" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={500} className="mt-1" /></div>
          {error && <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={save} disabled={saving}>{saving && <Loader2 className="h-4 w-4 animate-spin" />} Add to queue</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

// ─── One ticket: details and every action ──────────────────────────────────
export function TicketDialog({ ticket, onClose, staff, boardStaff, serviceName, now, canManage, act, timeFormat }: {
  ticket: BoardTicket | null; onClose: () => void; staff: QStaff[]; boardStaff: BoardStaff[]
  serviceName: (id: string) => string; now: number | null; canManage: boolean; timeFormat: '12h' | '24h'
  act: (t: BoardTicket, action: string, staffId?: string | null, reason?: string | null) => Promise<boolean>
}) {
  const [who, setWho] = useState<string>('')
  const [reason, setReason] = useState('')
  const [confirmCancel, setConfirmCancel] = useState(false)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (ticket) { setWho(ticket.staff_id ?? ticket.preferred_staff_id ?? ticket.plan_staff_id ?? ''); setReason(''); setConfirmCancel(false) }
  }, [ticket])
  const able = useMemo(() => (ticket ? staff.filter((p) => doesAll(p, ticket.service_ids) && boardStaff.some((b) => b.id === p.id)) : []), [ticket, staff, boardStaff])
  if (!ticket) return null
  const t = ticket
  const nameOf = (id: string | null) => staff.find((p) => p.id === id)?.name ?? null

  async function run(action: string, staffId?: string | null, why?: string | null, close = true) {
    setBusy(true)
    const ok = await act(t, action, staffId, why)
    setBusy(false)
    if (ok && close) onClose()
  }

  const waiting = t.status === 'waiting'
  const called = t.status === 'called'
  return (
    <Dialog open onOpenChange={(v) => { if (!v) onClose() }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>#{t.number} · {t.client_name}</DialogTitle></DialogHeader>
        <dl className="space-y-1.5 text-sm">
          <div className="flex justify-between gap-3"><dt className="text-gray-500">Services</dt><dd className="text-right font-medium">{t.service_ids.map(serviceName).join(', ')} · {t.duration} min</dd></div>
          <div className="flex justify-between gap-3"><dt className="text-gray-500">Asked for</dt><dd className="text-right">{nameOf(t.preferred_staff_id) ?? 'Anyone'}</dd></div>
          <div className="flex justify-between gap-3"><dt className="text-gray-500">Phone</dt><dd className="text-right"><a className="inline-flex items-center gap-1 underline" href={`tel:${t.client_phone}`}><Phone className="h-3.5 w-3.5" />{t.client_phone}</a></dd></div>
          <div className="flex justify-between gap-3"><dt className="text-gray-500">Joined</dt><dd className="text-right">{minutesSince(t.joined_at)} min ago · {t.source === 'kiosk' ? 'at the kiosk' : t.source === 'online' ? 'from the link' : 'by the team'}</dd></div>
          {waiting && <div className="flex justify-between gap-3"><dt className="text-gray-500">Expected</dt><dd className="text-right">{t.plan_start == null ? 'No time left today' : `${minutesToTime(t.plan_start, timeFormat)} (${formatWait(now == null ? null : t.plan_start - now)})${t.plan_staff_id ? ` with ${nameOf(t.plan_staff_id)}` : ''}`}</dd></div>}
          {t.missed > 0 && <div className="flex justify-between gap-3"><dt className="text-gray-500">Missed turns</dt><dd className="text-right">{t.missed}</dd></div>}
          {t.notes && <div className="rounded-md bg-gray-50 p-2 text-gray-700">{t.notes}</div>}
        </dl>

        {(waiting || called) && (
          <div className="space-y-3 border-t pt-3">
            <div>
              <Label htmlFor="qt-who">Team member</Label>
              <select id="qt-who" value={who} onChange={(e) => setWho(e.target.value)} className="mt-1 h-9 w-full rounded-md border border-input bg-white px-2 text-sm">
                <option value="">Anyone available</option>
                {able.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </div>
            <div className="flex flex-wrap gap-2">
              {waiting && <Button size="sm" disabled={busy || !who} onClick={() => run('call', who)}>Call now</Button>}
              <Button size="sm" variant={waiting ? 'outline' : 'default'} disabled={busy || !who} onClick={() => run('start', who)}>Start service</Button>
              {who !== (t.preferred_staff_id ?? '') && <Button size="sm" variant="outline" disabled={busy} onClick={() => run('reassign', who || null)}>{who ? `Ask for ${nameOf(who)}` : 'Anyone available'}</Button>}
              {called && <Button size="sm" variant="outline" disabled={busy} onClick={() => run('recall')}>Call again</Button>}
              {called && <Button size="sm" variant="outline" disabled={busy} onClick={() => run('uncall')}>Back to waiting</Button>}
              {(called || waiting) && <Button size="sm" variant="outline" disabled={busy} onClick={() => run('missed')}>Didn’t come</Button>}
            </div>
            {waiting && canManage && (
              <div className="flex gap-2">
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => run('up', null, null, false)}><ArrowUp className="h-4 w-4" /> Move up</Button>
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => run('down', null, null, false)}><ArrowDown className="h-4 w-4" /> Move down</Button>
              </div>
            )}
            {!confirmCancel ? (
              <Button size="sm" variant="ghost" className="text-red-700" onClick={() => setConfirmCancel(true)}>Remove from queue</Button>
            ) : (
              <div className="rounded-md border border-red-200 bg-red-50 p-3">
                <Label htmlFor="qt-why" className="text-red-900">Reason <span className="font-normal">(optional)</span></Label>
                <Input id="qt-why" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} className="mt-1 bg-white" />
                <div className="mt-2 flex gap-2">
                  <Button size="sm" variant="outline" onClick={() => setConfirmCancel(false)}>Keep</Button>
                  <Button size="sm" variant="destructive" disabled={busy} onClick={() => run('cancel', null, reason.trim() || null)}>Remove</Button>
                </div>
              </div>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}

// ─── Check-in settings and links (owner) ───────────────────────────────────
// Chairs at this location and who usually works at each. Changes save straight away.
function StationsEditor({ branchId }: { branchId: string | null }) {
  type Row = { id: string; name: string }
  const [rows, setRows] = useState<Row[] | null>(null)
  const [staff, setStaff] = useState<{ id: string; name: string; default_station_id: string | null }[]>([])
  const [adding, setAdding] = useState('')
  const sb = createClient()
  const load = async () => {
    const { data: auth } = await sb.auth.getUser()
    const q = sb.from('queue_stations').select('id, name').eq('is_active', true).order('sort').order('name')
    const [st, sf] = await Promise.all([
      branchId ? q.eq('branch_id', branchId) : q.is('branch_id', null),
      sb.from('staff').select('id, name, default_station_id').eq('user_id', auth.user?.id ?? '').eq('is_active', true).order('name'),
    ])
    setRows((st.data ?? []) as Row[]); setStaff((sf.data ?? []) as typeof staff)
  }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- reload when the location changes
  useEffect(() => { void load() }, [branchId])
  const fail = (e: { message: string } | null) => { if (e) { toast.error(e.message.includes('row-level security') ? 'Only the owner can change chairs.' : 'Couldn’t save. Please try again.'); return true } return false }

  async function add() {
    const name = adding.trim()
    if (!name || !rows) return
    const { data: auth } = await sb.auth.getUser()
    const { error } = await sb.from('queue_stations').insert({ owner_id: auth.user?.id, branch_id: branchId, name: name.slice(0, 40), sort: rows.length + 1 })
    if (fail(error)) return
    setAdding(''); void load()
  }
  async function rename(id: string, name: string) {
    if (!name.trim()) return
    if (fail((await sb.from('queue_stations').update({ name: name.trim().slice(0, 40) }).eq('id', id)).error)) return
    void load()
  }
  async function remove(id: string) {
    if (fail((await sb.from('queue_stations').update({ is_active: false }).eq('id', id)).error)) return
    await sb.from('staff').update({ default_station_id: null }).eq('default_station_id', id)
    void load()
  }
  async function assign(stationId: string, staffId: string) {
    // one usual person per chair: clear whoever had it, then set the new one
    const prev = staff.find((x) => x.default_station_id === stationId)
    if (prev && prev.id !== staffId && fail((await sb.from('staff').update({ default_station_id: null }).eq('id', prev.id)).error)) return
    if (staffId && fail((await sb.from('staff').update({ default_station_id: stationId }).eq('id', staffId)).error)) return
    void load()
  }

  if (!rows) return <Loader2 className="h-4 w-4 animate-spin text-gray-400" />
  return (
    <div className="space-y-2">
      {rows.length === 0 && <p className="text-xs text-gray-500">No chairs yet. Without chairs, customers are sent to the team member by name.</p>}
      {rows.map((r) => (
        <div key={r.id} className="flex items-center gap-2">
          <Input aria-label="Chair name" defaultValue={r.name} maxLength={40} onBlur={(e) => { if (e.target.value.trim() !== r.name) void rename(r.id, e.target.value) }} className="h-9 flex-1" />
          <select aria-label={`Usually at ${r.name}`} value={staff.find((x) => x.default_station_id === r.id)?.id ?? ''} onChange={(e) => void assign(r.id, e.target.value)}
            className="h-9 w-48 rounded-md border border-input bg-white px-2 text-sm">
            <option value="">Usually: anyone</option>
            {staff.map((x) => <option key={x.id} value={x.id}>Usually: {x.name}</option>)}
          </select>
          <Button size="icon" variant="ghost" aria-label={`Remove ${r.name}`} onClick={() => void remove(r.id)}><Trash2 className="h-4 w-4" /></Button>
        </div>
      ))}
      <div className="flex items-center gap-2">
        <Input aria-label="New chair name" placeholder="e.g. Chair 1" value={adding} maxLength={40} onChange={(e) => setAdding(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void add() } }} className="h-9 flex-1" />
        <Button size="sm" variant="outline" onClick={() => void add()} disabled={!adding.trim()}><Plus className="h-4 w-4" /> Add chair</Button>
      </div>
      <p className="text-xs text-gray-500">Team members can change their chair for the day on their phone (My queue).</p>
    </div>
  )
}

function LinkRow({ label, url, hint }: { label: string; url: string; hint: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <div className="flex items-start gap-3 rounded-lg border p-3">
      <div className="shrink-0 rounded-md bg-white p-1 ring-1 ring-gray-200"><QrCode value={url} size={84} label={`QR code for ${label}`} /></div>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium text-gray-900">{label}</p>
        <p className="text-xs text-gray-500">{hint}</p>
        <p className="mt-1 break-all text-xs text-gray-700">{url}</p>
        <div className="mt-1.5 flex gap-3 text-xs font-medium">
          <button type="button" className="inline-flex items-center gap-1 text-[#3c3591]" onClick={async () => { try { await navigator.clipboard.writeText(url) } catch { /* blocked */ } setCopied(true); setTimeout(() => setCopied(false), 1500) }}>
            {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}{copied ? 'Copied' : 'Copy'}
          </button>
          <a className="text-[#3c3591]" href={url} target="_blank" rel="noreferrer">Open</a>
        </div>
      </div>
    </div>
  )
}

export function QueueSettingsDialog({ open, onOpenChange, branchId, branchName, settings, onSaved }: {
  open: boolean; onOpenChange: (v: boolean) => void; branchId: string | null; branchName: string | null
  settings: QueueSettings | null; onSaved: () => void
}) {
  const [s, setS] = useState<QueueSettings | null>(settings)
  const [link, setLink] = useState<{ slug: string | null; enabled: boolean; branchSlug: string | null } | null>(null)
  const [saving, setSaving] = useState(false)
  const [origin, setOrigin] = useState('')
  const [screen, setScreen] = useState<string | null>(null)
  const [confirmReset, setConfirmReset] = useState(false)
  useEffect(() => { if (open) setS(settings) }, [open, settings])
  useEffect(() => {
    if (!open) return
    setConfirmReset(false)
    void createClient().rpc('queue_display_link', { p_branch: branchId, p_reset: false }).then(({ data }) => setScreen((data as string | null) ?? null))
  }, [open, branchId])
  async function resetScreen() {
    const { data, error } = await createClient().rpc('queue_display_link', { p_branch: branchId, p_reset: true })
    if (error) { toast.error(queueErrorMessage(error.message)); return }
    setScreen(data as string); setConfirmReset(false)
    toast.success('New TV screen link made — the old one has stopped working')
  }
  useEffect(() => {
    if (!open) return
    setOrigin(window.location.origin)
    const sb = createClient()
    void (async () => {
      const { data: auth } = await sb.auth.getUser()
      const [p, b] = await Promise.all([
        sb.from('profiles').select('booking_slug, booking_enabled').eq('id', auth.user?.id ?? '').maybeSingle(),
        branchId ? sb.from('branches').select('slug').eq('id', branchId).maybeSingle() : Promise.resolve({ data: null }),
      ])
      setLink({ slug: p.data?.booking_slug ?? null, enabled: !!p.data?.booking_enabled, branchSlug: (b.data as { slug?: string } | null)?.slug ?? null })
    })()
  }, [open, branchId])
  if (!s) return null
  const set = <K extends keyof QueueSettings>(k: K, v: QueueSettings[K]) => setS({ ...s, [k]: v })
  const num = (k: keyof QueueSettings, label: string, min: number, max: number, hint?: string) => (
    <label className="block text-sm">
      <span className="font-medium text-gray-800">{label}</span>
      <Input type="number" min={min} max={max} value={String(s[k] ?? '')} onChange={(e) => set(k, Math.max(min, Math.min(max, Number(e.target.value) || min)) as never)} className="mt-1 h-9" />
      {hint && <span className="mt-0.5 block text-xs text-gray-500">{hint}</span>}
    </label>
  )

  async function save() {
    if (!s) return
    setSaving(true)
    const { error } = await createClient().rpc('queue_save_settings', { p_branch: branchId, p: s })
    setSaving(false)
    if (error) { toast.error(queueErrorMessage(error.message)); return }
    toast.success('Queue settings saved')
    onSaved(); onOpenChange(false)
  }

  const toggle = (k: 'checkin_enabled' | 'remote_join' | 'bookings_enabled', label: string, hint: string) => (
    <div className="flex items-start justify-between gap-4">
      <div><p className="text-sm font-medium text-gray-900">{label}</p><p className="text-xs text-gray-500">{hint}</p></div>
      <Switch checked={!!s[k]} onCheckedChange={(v: boolean) => set(k, v)} aria-label={label} />
    </div>
  )

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader><DialogTitle>Walk-in check-in{branchName ? ` · ${branchName}` : ''}</DialogTitle></DialogHeader>
        <div className="space-y-4">
          {toggle('checkin_enabled', 'Customers can check themselves in', 'From the link, a QR code or a tablet at the salon. Your team can always add walk-ins here.')}
          {toggle('remote_join', 'Allow joining before arriving', 'Off: only the tablet at the salon can add customers to the queue.')}
          {toggle('bookings_enabled', 'Show “Book for later” on the check-in page', 'Uses your normal online booking.')}
          <div className="grid gap-3 sm:grid-cols-2">
            {num('grace_minutes', 'Minutes to come when called', 1, 60, 'Then they move back in the queue')}
            {num('missed_moves_back', 'Places moved back when missed', 0, 50)}
            {num('max_missed', 'Missed turns before removed', 1, 10)}
            {num('overrun_minutes', 'Allowed overrun into a booking', 0, 60, 'A walk-in may start if it ends this close to the next appointment')}
            {num('max_waiting', 'Most people waiting at once', 1, 500, 'Self check-in stops when reached')}
          </div>

          <div className="space-y-2 border-t pt-4">
            <p className="text-sm font-semibold text-gray-900">Chairs</p>
            <StationsEditor branchId={branchId} />
          </div>

          <div className="space-y-2 border-t pt-4">
            <p className="text-sm font-semibold text-gray-900">TV screen</p>
            {!screen || !origin ? <Loader2 className="h-4 w-4 animate-spin text-gray-400" /> : (
              <>
                <LinkRow label="TV screen link" url={displayUrl(origin, screen)} hint="Open it on a TV or screen in the waiting area. It shows numbers and first names only." />
                {!confirmReset
                  ? <button type="button" className="text-xs text-gray-500 underline" onClick={() => setConfirmReset(true)}>Make a new link (stops the old one)</button>
                  : (
                    <div className="flex items-center gap-2 rounded-md bg-amber-50 p-2 text-xs text-amber-900">
                      <span className="flex-1">Screens using the old link will stop updating.</span>
                      <Button size="sm" variant="outline" onClick={() => setConfirmReset(false)}>Keep</Button>
                      <Button size="sm" onClick={() => void resetScreen()}>Make new link</Button>
                    </div>
                  )}
              </>
            )}
          </div>

          <div className="space-y-2 border-t pt-4">
            <p className="text-sm font-semibold text-gray-900">Links and QR codes</p>
            {!link ? <Loader2 className="h-4 w-4 animate-spin text-gray-400" />
              : !link.slug || !link.enabled ? (
                <p className="rounded-md bg-amber-50 p-3 text-sm text-amber-900">The check-in page uses your booking link. Turn it on in <Link className="underline" href="/settings/booking">Settings → Online booking</Link> first.</p>
              ) : (
                <>
                  <LinkRow label="Check-in link" url={checkinUrl(origin, link.slug, link.branchSlug)} hint="Share it or print the QR code for the door or window." />
                  <a href={`/print/queue-poster${branchId ? `?branch=${branchId}` : ''}`} target="_blank" rel="noreferrer" className="inline-block text-xs font-medium text-[#3c3591] underline">Print a QR poster (A4, A5 or counter card)</a>
                  <LinkRow label="Salon tablet (kiosk)" url={checkinUrl(origin, link.slug, link.branchSlug, true)} hint="Open this on a tablet at reception. It resets itself after each customer." />
                </>
              )}
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={save} disabled={saving}>{saving && <Loader2 className="h-4 w-4 animate-spin" />} Save changes</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
