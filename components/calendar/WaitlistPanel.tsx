'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { createClient } from '@/lib/supabase/client'
import { whatsappLink } from '@/lib/calendar'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { CalendarPlus, Check, Globe, Loader2, MessageCircle, Plus, Trash2 } from 'lucide-react'

export type WaitlistEntry = {
  id: string; client_name: string; client_phone: string; client_email: string | null; service_ids: string[]; staff_id: string | null
  branch_id: string | null; date_from: string; date_to: string; time_of_day: 'any' | 'morning' | 'afternoon' | 'evening'
  notes: string | null; status: string; source: 'staff' | 'online'; contacted_at: string | null; created_at: string
}
const TOD: Record<WaitlistEntry['time_of_day'], string> = { any: 'Any time', morning: 'Morning', afternoon: 'Afternoon', evening: 'Evening' }
const fmt = (iso: string) => new Date(iso + 'T12:00:00Z').toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })

/** Open waitlist entries count for a day (for the toolbar badge and the cancellation prompt). */
export function covers(e: WaitlistEntry, date: string) { return e.date_from <= date && e.date_to >= date }

export function useWaitlist(ownerId: string | null) {
  const [entries, setEntries] = useState<WaitlistEntry[] | null>(null)
  const reload = useCallback(async () => {
    if (!ownerId) return
    const { data, error } = await createClient().from('waitlist_entries').select('*').eq('owner_id', ownerId).eq('status', 'open')
      .gte('date_to', new Date(Date.now() - 86400000).toISOString().slice(0, 10)).order('date_from').limit(300)
    setEntries(error ? null : ((data ?? []) as WaitlistEntry[]))
  }, [ownerId])
  useEffect(() => { void reload() }, [reload])
  return { entries, reload }
}

export function WaitlistPanel({ open, onOpenChange, ownerId, date, entries, reload, services, staff, canEdit }: {
  open: boolean; onOpenChange: (o: boolean) => void; ownerId: string; date: string; entries: WaitlistEntry[]; reload: () => void
  services: { id: string; name: string }[]; staff: { id: string; name: string }[]; canEdit: boolean
}) {
  const router = useRouter()
  const [tab, setTab] = useState<'day' | 'all'>('day')
  const [adding, setAdding] = useState(false)
  const [busy, setBusy] = useState(false)
  const blank = { name: '', phone: '', services: [] as string[], staff: '', from: date, to: date, tod: 'any' as WaitlistEntry['time_of_day'], notes: '' }
  const [f, setF] = useState(blank)
  useEffect(() => { if (open) setF((x) => ({ ...x, from: date, to: date })) }, [open, date])

  const list = useMemo(() => (tab === 'day' ? entries.filter((e) => covers(e, date)) : entries), [entries, tab, date])
  const svcName = (ids: string[]) => ids.map((id) => services.find((s) => s.id === id)?.name).filter(Boolean).join(', ') || 'Any service'

  async function update(id: string, patch: Record<string, unknown>, ok: string) {
    const { error } = await createClient().from('waitlist_entries').update(patch).eq('id', id)
    if (error) { toast.error(error.message); return }
    toast.success(ok); reload()
  }

  async function add(e: React.FormEvent) {
    e.preventDefault()
    if (f.to < f.from) { toast.error('The end date is before the start date'); return }
    setBusy(true)
    const { error } = await createClient().from('waitlist_entries').insert({
      owner_id: ownerId, client_name: f.name.trim(), client_phone: f.phone.trim(), service_ids: f.services, staff_id: f.staff || null,
      date_from: f.from, date_to: f.to, time_of_day: f.tod, notes: f.notes.trim() || null, source: 'staff',
    })
    setBusy(false)
    if (error) { toast.error(/date_to/.test(error.message) ? 'Pick at most 90 days' : error.message); return }
    toast.success('Added to the waitlist'); setAdding(false); setF(blank); reload()
  }

  function book(e: WaitlistEntry) {
    const q = new URLSearchParams({ new: '1', date: covers(e, date) ? date : e.date_from, name: e.client_name, phone: e.client_phone, waitlist: e.id })
    if (e.staff_id) q.set('staff', e.staff_id)
    if (e.service_ids.length) q.set('services', e.service_ids.join(','))
    router.push(`/appointments?${q.toString()}`)
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg max-h-[88vh] overflow-y-auto">
        <DialogHeader><DialogTitle>Waitlist</DialogTitle></DialogHeader>
        <div className="flex items-center justify-between gap-2">
          <div className="inline-flex rounded-lg bg-gray-100 p-0.5 dark:bg-white/5">
            {([['day', `Wants ${fmt(date)}`], ['all', `All open (${entries.length})`]] as const).map(([k, l]) => (
              <button key={k} type="button" onClick={() => setTab(k)} className={`rounded-md px-3 py-1 text-[13px] font-medium ${tab === k ? 'bg-white text-gray-900 shadow-sm dark:bg-white/15' : 'text-gray-500'}`}>{l}</button>
            ))}
          </div>
          {canEdit && !adding && <Button size="sm" variant="outline" className="gap-1" onClick={() => setAdding(true)}><Plus className="size-3.5" /> Add</Button>}
        </div>

        {adding && (
          <form onSubmit={add} className="space-y-2.5 rounded-xl border border-gray-200 p-3">
            <div className="grid grid-cols-2 gap-2">
              <Input required minLength={1} maxLength={120} placeholder="Client name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} className="h-9" />
              <Input required minLength={5} maxLength={40} placeholder="Phone" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} className="h-9" />
              <div className="space-y-1"><Label className="text-xs">From</Label><Input type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} className="h-9" /></div>
              <div className="space-y-1"><Label className="text-xs">To</Label><Input type="date" value={f.to} min={f.from} onChange={(e) => setF({ ...f, to: e.target.value })} className="h-9" /></div>
              <select value={f.staff} onChange={(e) => setF({ ...f, staff: e.target.value })} className="h-9 rounded-md border border-input bg-transparent px-2 text-sm">
                <option value="">Anyone</option>{staff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
              <select value={f.tod} onChange={(e) => setF({ ...f, tod: e.target.value as WaitlistEntry['time_of_day'] })} className="h-9 rounded-md border border-input bg-transparent px-2 text-sm">
                {Object.entries(TOD).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              </select>
            </div>
            <div className="flex max-h-28 flex-wrap gap-1.5 overflow-y-auto">
              {services.map((s) => {
                const on = f.services.includes(s.id)
                return <button key={s.id} type="button" onClick={() => setF({ ...f, services: on ? f.services.filter((x) => x !== s.id) : [...f.services, s.id] })}
                  className={`rounded-full border px-2.5 py-1 text-xs ${on ? 'border-primary bg-primary text-white' : 'border-gray-200 text-gray-700'}`}>{s.name}</button>
              })}
            </div>
            <Input maxLength={500} placeholder="Notes (optional)" value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} className="h-9" />
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" size="sm" onClick={() => setAdding(false)}>Cancel</Button>
              <Button size="sm" disabled={busy}>{busy && <Loader2 className="mr-1 size-3.5 animate-spin" />}Add to waitlist</Button>
            </div>
          </form>
        )}

        {list.length === 0 ? (
          <p className="py-8 text-center text-sm text-muted-foreground">{tab === 'day' ? 'Nobody is waiting for this day.' : 'The waitlist is empty.'}</p>
        ) : (
          <ul className="space-y-2">
            {list.map((e) => {
              const wa = whatsappLink(e.client_phone)
              const text = encodeURIComponent(`Hi ${e.client_name.split(' ')[0]}, a spot has opened up${covers(e, date) ? ` on ${fmt(date)}` : ''}. Would you like it?`)
              return (
                <li key={e.id} className="rounded-xl border border-gray-200 p-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="flex items-center gap-1.5 font-semibold text-gray-900">{e.client_name}
                        {e.source === 'online' && <Globe className="size-3.5 text-gray-400" aria-label="Joined online" />}
                        {e.contacted_at && <span className="rounded-full bg-emerald-50 px-1.5 text-[10.5px] font-medium text-emerald-700">Contacted</span>}
                      </p>
                      <p className="text-[13px] text-gray-600">{svcName(e.service_ids)} · {e.staff_id ? staff.find((s) => s.id === e.staff_id)?.name ?? 'Specific stylist' : 'Anyone'}</p>
                      <p className="text-[12.5px] text-gray-500">{e.date_from === e.date_to ? fmt(e.date_from) : `${fmt(e.date_from)} – ${fmt(e.date_to)}`} · {TOD[e.time_of_day]} · <a href={`tel:${e.client_phone.replace(/[^\d+]/g, '')}`} className="hover:underline">{e.client_phone}</a></p>
                      {e.notes && <p className="mt-1 text-[12.5px] italic text-gray-500">“{e.notes}”</p>}
                    </div>
                  </div>
                  {canEdit && (
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      <Button size="sm" className="h-7 gap-1 text-xs" onClick={() => book(e)}><CalendarPlus className="size-3.5" /> Book</Button>
                      {wa && <a href={`${wa}?text=${text}`} target="_blank" rel="noopener noreferrer" onClick={() => { if (!e.contacted_at) void update(e.id, { contacted_at: new Date().toISOString() }, 'Marked as contacted') }}
                        className="inline-flex h-7 items-center gap-1 rounded-md border border-gray-200 px-2 text-xs font-medium text-emerald-700 hover:bg-emerald-50"><MessageCircle className="size-3.5" /> WhatsApp</a>}
                      {!e.contacted_at && <Button size="sm" variant="outline" className="h-7 gap-1 text-xs" onClick={() => update(e.id, { contacted_at: new Date().toISOString() }, 'Marked as contacted')}><Check className="size-3.5" /> Contacted</Button>}
                      <Button size="sm" variant="ghost" className="h-7 gap-1 text-xs text-red-600 hover:bg-red-50" onClick={() => update(e.id, { status: 'closed' }, 'Removed from the waitlist')}><Trash2 className="size-3.5" /> Remove</Button>
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  )
}
