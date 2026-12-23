'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { toast } from 'sonner'
import { BarChart3, BellRing, CheckCircle2, Clock, CreditCard, ListOrdered, Loader2, Play, Plus, Printer, Settings2, UserCheck, Users } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { useUserContext } from '@/components/RoleContext'
import { can } from '@/lib/permissions'
import { Button } from '@/components/ui/button'
import { PageLoader } from '@/components/brand/BrandLoader'
import {
  formatWait, groupTickets, minutesSince, minutesToTime, queueErrorMessage, shortName,
  type Board, type BoardStaff, type BoardTicket,
} from '@/lib/queue'
import { AddWalkinDialog, QueueSettingsDialog, TicketDialog, type QService, type QStaff } from '@/components/queue/QueueDialogs'
import { StaffAvatar } from '@/components/StaffAvatar'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { CheckoutScreen, type CheckoutPrefill } from '@/components/checkout/CheckoutScreen'

type Branch = { id: string; name: string }
const sb = createClient()

const sourceLabel: Record<BoardTicket['source'], string> = { online: 'Link', kiosk: 'Kiosk', staff: 'Desk' }

function StaffCard({ p, station, serving, called, waitingFor, now, timeFormat, serviceName, onFinish, onStart, onMissed, onCallNext, busy }: {
  p: BoardStaff; station: string | null; serving: BoardTicket | undefined; called: BoardTicket | undefined; waitingFor: number; now: number | null
  timeFormat: '12h' | '24h'; serviceName: (id: string) => string; busy: boolean
  onFinish: (t: BoardTicket) => void; onStart: (t: BoardTicket) => void; onMissed: (t: BoardTicket) => void; onCallNext: (p: BoardStaff) => void
}) {
  const state = serving ? 'serving' : called ? 'called' : p.serving ? 'booked' : p.working_now ? 'free' : 'off'
  const dot = { serving: 'bg-sky-500', called: 'bg-green-500', booked: 'bg-amber-500', free: 'bg-green-500', off: 'bg-gray-300' }[state]
  const label = { serving: 'Serving', called: 'Called a customer', booked: 'With a booked client', free: 'Free', off: 'Not working now' }[state]
  return (
    <div className="flex flex-col rounded-lg border border-gray-200 bg-white p-3.5">
      <div className="flex items-center gap-2">
        <StaffAvatar name={p.name} photo={p.photo} size={32} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold text-gray-900">{p.name}{station && <span className="ml-1.5 font-normal text-gray-500">· {station}</span>}</p>
          <p className="flex items-center gap-1.5 text-xs text-gray-500"><span className={`h-2 w-2 rounded-full ${dot}`} />{label}
            {state === 'booked' && p.serving_until != null && ` until ${minutesToTime(p.serving_until, timeFormat)}`}
            {state === 'off' && p.works_from != null && now != null && p.works_from > now && ` · starts ${minutesToTime(p.works_from, timeFormat)}`}
          </p>
        </div>
        {waitingFor > 0 && <span className="rounded-full bg-gray-100 px-2 py-0.5 text-xs font-medium text-gray-700" title="Customers planned for this person">{waitingFor} next</span>}
      </div>
      <div className="mt-3 flex-1 text-sm">
        {serving && (
          <p className="text-gray-700"><span className="font-semibold text-gray-900">#{serving.number} {shortName(serving.client_name)}</span> · {serving.service_ids.map(serviceName).join(', ')}
            <span className="block text-xs text-gray-500">{minutesSince(serving.started_at)} of {serving.duration} min</span></p>
        )}
        {!serving && called && (
          <p className="text-gray-700"><span className="font-semibold text-gray-900">#{called.number} {shortName(called.client_name)}</span>
            <span className="block text-xs text-gray-500">Called {minutesSince(called.called_at)} min ago</span></p>
        )}
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        {serving && <Button size="sm" disabled={busy} onClick={() => onFinish(serving)}><CheckCircle2 className="h-4 w-4" /> Finish</Button>}
        {!serving && called && <>
          <Button size="sm" disabled={busy} onClick={() => onStart(called)}><Play className="h-4 w-4" /> Start</Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => onMissed(called)}>Didn’t come</Button>
        </>}
        {!serving && !called && state !== 'off' && (
          <Button size="sm" variant="outline" disabled={busy} onClick={() => onCallNext(p)}><BellRing className="h-4 w-4" /> Call next</Button>
        )}
      </div>
    </div>
  )
}

export default function QueuePage() {
  const ctx = useUserContext()
  const { ownerId, isOwner, branchIds } = ctx
  const allowed = can(ctx, 'queue')
  const [branches, setBranches] = useState<Branch[] | null>(null)
  const [branch, setBranch] = useState<string | null>(null)
  const [board, setBoard] = useState<Board | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [services, setServices] = useState<QService[]>([])
  const [staff, setStaff] = useState<QStaff[]>([])
  const [timeFormat, setTimeFormat] = useState<'12h' | '24h'>('12h')
  const [busy, setBusy] = useState(false)
  const [adding, setAdding] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [openTicket, setOpenTicket] = useState<string | null>(null)
  const [showFinished, setShowFinished] = useState(false)
  const seq = useRef(0)

  useEffect(() => {
    if (!ownerId || !allowed) return
    void (async () => {
      const [p, br, sv, st, ss] = await Promise.all([
        sb.from('profiles').select('time_format').eq('id', ownerId).maybeSingle(),
        sb.from('branches').select('id, name').eq('user_id', ownerId).order('name'),
        sb.from('services').select('id, name, duration, price').eq('user_id', ownerId).order('name'),
        sb.from('staff').select('id, name, all_services').eq('user_id', ownerId).order('name'),
        sb.from('staff_services').select('staff_id, service_id'),
      ])
      setTimeFormat(p.data?.time_format === '24h' ? '24h' : '12h')
      let list = (br.data ?? []) as Branch[]
      if (branchIds && branchIds.length) list = list.filter((b) => branchIds.includes(b.id))
      let last: string | null = null
      try { last = localStorage.getItem('sf.lastBranch') } catch { /* storage off */ }
      setBranches(list); setBranch(list.find((b) => b.id === last)?.id ?? list[0]?.id ?? null)
      setServices(((sv.data ?? []) as QService[]).map((s) => ({ ...s, price: Number(s.price) })))
      const links = (ss.data ?? []) as { staff_id: string; service_id: string }[]
      setStaff(((st.data ?? []) as { id: string; name: string; all_services: boolean | null }[]).map((s) => ({
        id: s.id, name: s.name, services: s.all_services === false ? links.filter((l) => l.staff_id === s.id).map((l) => l.service_id) : null,
      })))
    })()
  }, [ownerId, allowed, branchIds])

  const load = useCallback(async () => {
    if (branches === null) return
    const my = ++seq.current
    const { data, error: e } = await sb.rpc('queue_board', { p_branch: branch })
    if (my !== seq.current) return // a newer request is on its way
    if (e) {
      setError(e.message.includes('queue_board') && e.message.includes('does not exist') ? 'The queue needs the 24 Dec database update (20261224_queue.sql).' : queueErrorMessage(e.message))
      return
    }
    setError(null); setBoard(data as Board)
  }, [branch, branches])

  // live: every 5 seconds while this tab is in front
  useEffect(() => {
    if (!allowed) return
    void load()
    const id = setInterval(() => { if (document.visibilityState === 'visible') void load() }, 5000)
    const onShow = () => { if (document.visibilityState === 'visible') void load() }
    document.addEventListener('visibilitychange', onShow)
    return () => { clearInterval(id); document.removeEventListener('visibilitychange', onShow) }
  }, [allowed, load])

  const serviceName = useCallback((id: string) => services.find((s) => s.id === id)?.name ?? 'Service', [services])
  const staffName = useCallback((id: string | null) => staff.find((s) => s.id === id)?.name ?? null, [staff])
  const g = useMemo(() => groupTickets(board?.tickets ?? []), [board])
  const ticket = board?.tickets.find((t) => t.id === openTicket) ?? null

  // Checkout opens over the queue: the same checkout screen as the Checkout page, with this ticket filled in
  const [paying, setPaying] = useState<{ key: number; prefill: CheckoutPrefill } | null>(null)
  const checkout = useCallback((t: BoardTicket) => {
    setPaying({ key: Date.now(), prefill: {
      client_name: t.client_name, client_phone: t.client_phone || undefined, staff_id: t.staff_id ?? undefined,
      branch_id: branch ?? undefined, service_ids: t.service_ids, appointment_id: t.appointment_id ?? undefined,
    } })
  }, [branch])
  const checkoutDone = useCallback(() => { setPaying(null); void load() }, [load])

  const act = useCallback(async (t: BoardTicket, action: string, staffId?: string | null, reason?: string | null) => {
    setBusy(true)
    const { error: e } = await sb.rpc('queue_act', { p_ticket: t.id, p_action: action, p_staff: staffId ?? null, p_reason: reason ?? null })
    setBusy(false)
    if (e) { toast.error(queueErrorMessage(e.message)); void load(); return false }
    if (action === 'complete') toast.success(`#${t.number} finished — ready to pay`, { action: { label: 'Checkout', onClick: () => checkout(t) } })
    if (action === 'missed') toast(`#${t.number} moved back in the queue`)
    await load()
    return true
  }, [load, checkout])

  const callNext = useCallback(async (p: BoardStaff) => {
    setBusy(true)
    const { data, error: e } = await sb.rpc('queue_call_next', { p_branch: branch, p_staff: p.id })
    setBusy(false)
    if (e) { toast.error(queueErrorMessage(e.message)); return }
    const r = data as { number: number; client_name: string }
    toast.success(`Calling #${r.number} ${shortName(r.client_name)} for ${p.name}`)
    void load()
  }, [branch, load])

  if (!allowed) {
    return <div className="mx-auto max-w-xl p-8 text-center text-sm text-gray-600">You don’t have access to the queue. Ask the owner to add “Run the walk-in queue” to your role.</div>
  }

  const branchName = branches?.find((b) => b.id === branch)?.name ?? null
  const now = board?.now ?? null
  const waitingFor = (id: string) => g.waiting.filter((t) => t.plan_staff_id === id).length

  return (
    <div className="mx-auto max-w-7xl space-y-5 p-4 sm:p-6 lg:p-8">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-semibold text-gray-900"><ListOrdered className="h-6 w-6 text-[#3c3591]" /> Queue</h1>
          <p className="mt-1 text-sm text-gray-500">Today’s walk-ins in order. Updates live; payment happens at checkout.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {branches && branches.length > 1 && (
            <select aria-label="Location" value={branch ?? ''} onChange={(e) => { setBoard(null); setBranch(e.target.value || null); try { localStorage.setItem('sf.lastBranch', e.target.value) } catch { /* storage off */ } }} className="h-9 rounded-md border border-input bg-white px-2 text-sm">
              {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          )}
          {(can(ctx, 'queue_manage') || can(ctx, 'reports_pnl')) && <Link href="/queue/reports" className="inline-flex h-9 items-center gap-1.5 rounded-md border border-input bg-white px-3 text-sm font-medium hover:bg-gray-50"><BarChart3 className="h-4 w-4" /> Reports</Link>}
          {board && <a href={`/print/queue-poster${branch ? `?branch=${branch}` : ''}`} target="_blank" rel="noreferrer" className="inline-flex h-9 items-center gap-1.5 rounded-md border border-input bg-white px-3 text-sm font-medium hover:bg-gray-50"><Printer className="h-4 w-4" /> QR poster</a>}
          {isOwner && board && <Button variant="outline" onClick={() => setSettingsOpen(true)}><Settings2 className="h-4 w-4" /> Check-in settings</Button>}
          <Button onClick={() => setAdding(true)} disabled={!board}><Plus className="h-4 w-4" /> Add walk-in</Button>
        </div>
      </div>

      {error && <p role="alert" className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">{error}</p>}
      {!error && !board && <PageLoader className="min-h-[30vh]" />}

      {board && (
        <>
          {!board.settings.checkin_enabled && (
            <p className="rounded-lg border border-gray-200 bg-gray-50 p-3 text-sm text-gray-700">
              Customers can’t check themselves in yet{branchName ? ` at ${branchName}` : ''} — you can still add walk-ins here.
              {isOwner && <> <button className="font-medium text-[#3c3591] underline" onClick={() => setSettingsOpen(true)}>Turn on self check-in</button></>}
            </p>
          )}

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {[
              { label: 'Waiting', n: g.waiting.length, icon: Users },
              { label: 'Called', n: g.called.length, icon: BellRing },
              { label: 'In service', n: g.serving.length, icon: Play },
              { label: 'Ready to pay', n: g.toPay.length, icon: CreditCard },
            ].map((x) => (
              <div key={x.label} className="rounded-lg border border-gray-200 bg-white px-3.5 py-3">
                <p className="flex items-center gap-1.5 text-xs text-gray-500"><x.icon className="h-3.5 w-3.5" /> {x.label}</p>
                <p className="mt-0.5 text-2xl font-semibold tabular-nums text-gray-900">{x.n}</p>
              </div>
            ))}
          </div>

          <section>
            <h2 className="mb-2 text-sm font-semibold text-gray-900">Team today</h2>
            {board.staff.length === 0
              ? <p className="rounded-lg border border-dashed border-gray-300 bg-white p-5 text-sm text-gray-500">Nobody is set up to serve here today. Check staff hours, locations and “Provides services” on the <Link className="underline" href="/staff">Staff</Link> page.</p>
              : (
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  {board.staff.map((p) => (
                    <StaffCard key={p.id} p={p} station={board.stations?.find((s) => s.id === p.station_id)?.name ?? null} now={now} timeFormat={timeFormat} serviceName={serviceName} busy={busy}
                      serving={g.serving.find((t) => t.staff_id === p.id)} called={g.called.find((t) => t.staff_id === p.id)} waitingFor={waitingFor(p.id)}
                      onFinish={(t) => act(t, 'complete')} onStart={(t) => act(t, 'start', t.staff_id)} onMissed={(t) => act(t, 'missed')} onCallNext={callNext} />
                  ))}
                </div>
              )}
          </section>

          <div className="grid gap-5 lg:grid-cols-[1fr_340px]">
            <section>
              <h2 className="mb-2 text-sm font-semibold text-gray-900">Waiting <span className="font-normal text-gray-500">· in order</span></h2>
              <div className="overflow-hidden rounded-lg border border-gray-200 bg-white">
                {g.waiting.length === 0 && g.called.length === 0 && <p className="p-6 text-center text-sm text-gray-500">Nobody is waiting. New walk-ins appear here straight away.</p>}
                <ul className="divide-y divide-gray-100">
                  {[...g.called, ...g.waiting].map((t) => (
                    <li key={t.id}>
                      <button onClick={() => setOpenTicket(t.id)} className="flex w-full items-center gap-3 px-3.5 py-3 text-left hover:bg-gray-50">
                        <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-base font-bold tabular-nums ${t.status === 'called' ? 'bg-green-600 text-white' : 'bg-[#eef0ff] text-[#3c3591]'}`}>{t.number}</span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-semibold text-gray-900">{t.client_name}
                            {t.missed > 0 && <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-medium text-amber-800">missed {t.missed}</span>}
                          </span>
                          <span className="block truncate text-xs text-gray-500">{t.service_ids.map(serviceName).join(', ')} · {t.preferred_staff_id ? `asked for ${staffName(t.preferred_staff_id)}` : 'anyone'} · {sourceLabel[t.source]}</span>
                        </span>
                        <span className="shrink-0 text-right text-xs">
                          {t.status === 'called'
                            ? <span className="font-semibold text-green-700">Called · {staffName(t.staff_id)}</span>
                            : <span className="block font-medium text-gray-900">{t.plan_start == null || now == null ? 'No time today' : formatWait(t.plan_start - now)}</span>}
                          <span className="flex items-center justify-end gap-1 text-gray-500"><Clock className="h-3 w-3" /> {minutesSince(t.joined_at)} min{t.status === 'waiting' && t.plan_staff_id ? ` · ${staffName(t.plan_staff_id)}` : ''}</span>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            </section>

            <aside className="space-y-5">
              <section>
                <h2 className="mb-2 text-sm font-semibold text-gray-900">Ready to pay</h2>
                <div className="rounded-lg border border-gray-200 bg-white">
                  {g.toPay.length === 0 && <p className="p-4 text-sm text-gray-500">Finished customers appear here for checkout.</p>}
                  <ul className="divide-y divide-gray-100">
                    {g.toPay.map((t) => (
                      <li key={t.id} className="flex items-center gap-3 px-3.5 py-2.5">
                        <span className="min-w-0 flex-1 text-sm"><span className="font-semibold text-gray-900">#{t.number} {t.client_name}</span>
                          <span className="block truncate text-xs text-gray-500">{t.service_ids.map(serviceName).join(', ')} · {staffName(t.staff_id)}</span></span>
                        <Button size="sm" onClick={() => checkout(t)}><CreditCard className="h-4 w-4" /> Checkout</Button>
                      </li>
                    ))}
                  </ul>
                </div>
              </section>

              {board.arrived.length > 0 && (
                <section>
                  <h2 className="mb-2 text-sm font-semibold text-gray-900">Booked clients here</h2>
                  <ul className="divide-y divide-gray-100 rounded-lg border border-gray-200 bg-white">
                    {board.arrived.map((a) => (
                      <li key={a.id} className="flex items-center gap-2 px-3.5 py-2.5 text-sm">
                        <UserCheck className="h-4 w-4 text-gray-400" />
                        <span className="min-w-0 flex-1 truncate"><span className="font-medium text-gray-900">{a.client_name}</span> <span className="text-gray-500">· {minutesToTime(Number(a.time.slice(0, 2)) * 60 + Number(a.time.slice(3, 5)), timeFormat)}{a.staff_id ? ` · ${staffName(a.staff_id)}` : ''}</span></span>
                        <span className="text-xs text-gray-500">{a.status === 'in_service' ? 'In service' : 'Arrived'}</span>
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              {g.finished.length > 0 && (
                <section>
                  <button onClick={() => setShowFinished((v) => !v)} className="mb-2 text-sm font-semibold text-gray-900">Finished today ({g.finished.length}) <span className="font-normal text-[#3c3591]">{showFinished ? 'Hide' : 'Show'}</span></button>
                  {showFinished && (
                    <ul className="divide-y divide-gray-100 rounded-lg border border-gray-200 bg-white">
                      {g.finished.map((t) => (
                        <li key={t.id} className="flex items-center justify-between gap-2 px-3.5 py-2 text-sm">
                          <span className="truncate">#{t.number} {t.client_name}</span>
                          <span className="shrink-0 text-xs text-gray-500">{t.status === 'done' ? 'Paid' : t.status === 'no_show' ? 'Didn’t come' : 'Removed'}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              )}
            </aside>
          </div>
        </>
      )}

      {busy && <Loader2 className="fixed bottom-6 right-6 h-5 w-5 animate-spin text-[#3c3591]" aria-label="Working" />}

      <AddWalkinDialog open={adding} onOpenChange={setAdding} branchId={branch} services={services}
        staff={staff.filter((s) => board?.staff.some((b) => b.id === s.id))}
        onAdded={(n) => { toast.success(`Added as #${n}`); void load() }} />
      <TicketDialog ticket={ticket} onClose={() => setOpenTicket(null)} staff={staff} boardStaff={board?.staff ?? []} serviceName={serviceName}
        now={now} canManage={!!board?.can_manage} act={act} timeFormat={timeFormat} />
      <Dialog open={!!paying} onOpenChange={(o) => { if (!o) { setPaying(null); void load() } }}>
        <DialogContent className="flex h-[100dvh] max-h-[100dvh] w-full max-w-full flex-col gap-0 overflow-hidden rounded-none p-0 sm:h-[92dvh] sm:max-h-[92dvh] sm:max-w-[min(1200px,calc(100%-2rem))] sm:rounded-xl">
          <DialogTitle className="sr-only">Checkout</DialogTitle>
          {paying && <div className="min-h-0 flex-1"><CheckoutScreen key={paying.key} embedded prefill={paying.prefill} onDone={checkoutDone} /></div>}
        </DialogContent>
      </Dialog>
      {isOwner && <QueueSettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} branchId={branch} branchName={branchName}
        settings={board?.settings ?? null} onSaved={() => void load()} />}
    </div>
  )
}
