'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { BellRing, CalendarClock, CheckCircle2, Clock, Loader2, Play, RotateCcw, UserX } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { Button } from '@/components/ui/button'
import { PageLoader } from '@/components/brand/BrandLoader'
import { formatWait, minutesSince, minutesToTime, queueErrorMessage, type MyQueue } from '@/lib/queue'
import { StaffAvatar } from '@/components/StaffAvatar'

const sb = createClient()
type Linked = Extract<MyQueue, { linked: true }>
const PICK_KEY = 'sf.myqueue.staff'
const BRANCH_KEY = 'sf.myqueue.branch'

export default function MyQueuePage() {
  const [data, setData] = useState<MyQueue | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [picked, setPicked] = useState<string | null>(null)
  const [branch, setBranch] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [tick, setTick] = useState(0)
  const seq = useRef(0)
  const ready = useRef(false)

  useEffect(() => {
    try { setPicked(localStorage.getItem(PICK_KEY)); setBranch(localStorage.getItem(BRANCH_KEY)) } catch { /* storage off */ }
    ready.current = true
    setTick((n) => n + 1)
  }, [])

  const load = useCallback(async () => {
    if (!ready.current) return
    const my = ++seq.current
    const { data: d, error: e } = await sb.rpc('my_queue', { p_branch: branch, p_staff: picked })
    if (my !== seq.current) return
    if (e) {
      // someone picked earlier who can't be used any more: forget them
      if (picked && (e.message.includes('NOT_FOUND') || e.message.includes('NOT_ALLOWED'))) {
        try { localStorage.removeItem(PICK_KEY) } catch { /* storage off */ }
        setPicked(null); return
      }
      // a location remembered on this phone that isn't theirs (any more): go back to their own
      if (branch && e.message.includes('BRANCH_NOT_ALLOWED')) {
        try { localStorage.removeItem(BRANCH_KEY) } catch { /* storage off */ }
        setBranch(null); return
      }
      setError(e.message.includes('my_queue') && e.message.includes('does not exist') ? 'This needs the 25 Dec database update (20261225_queue_c.sql).'
        : e.message.includes('NO_LOCATION') ? 'You aren’t set up for any location where this team member works. Ask the owner to check your locations in Team → Users & roles.'
        : queueErrorMessage(e.message))
      return
    }
    setError(null); setData(d as MyQueue)
    // stay at this location from now on, even when nobody is waiting there
    const got = d as MyQueue
    if (got.linked && got.branch_id && !branch) setBranch(got.branch_id)
  }, [branch, picked])

  // live: every 5 seconds while the phone screen is on
  useEffect(() => {
    void load()
    const id = setInterval(() => { if (document.visibilityState === 'visible') void load() }, 5000)
    const onShow = () => { if (document.visibilityState === 'visible') void load() }
    document.addEventListener('visibilitychange', onShow)
    return () => { clearInterval(id); document.removeEventListener('visibilitychange', onShow) }
  }, [load, tick])

  const linked = data && data.linked ? (data as Linked) : null
  const staffArg = linked?.me.id ?? null

  async function run(fn: () => PromiseLike<{ error: { message: string } | null }>, ok?: string) {
    setBusy(true)
    const { error: e } = await fn()
    setBusy(false)
    if (e) { toast.error(queueErrorMessage(e.message)); void load(); return }
    if (ok) toast.success(ok)
    void load()
  }
  const act = (id: string, action: string, ok?: string) => run(() => sb.rpc('queue_act', { p_ticket: id, p_action: action, p_staff: staffArg, p_reason: null }), ok)
  const callNext = () => run(() => sb.rpc('queue_call_next', { p_branch: linked?.branch_id ?? null, p_staff: staffArg }))
  const setStation = (id: string) => run(() => sb.rpc('my_set_station', { p_station: id || null, p_staff: picked }), id ? 'Chair saved for today' : undefined)

  // nothing to show yet: the message with a way to try again (it never sticks — the next good load clears it)
  if (!data && error) {
    return (
      <div className="mx-auto max-w-md space-y-3 p-6">
        <p role="alert" className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">{error}</p>
        <Button variant="outline" className="w-full" onClick={() => { setError(null); void load() }}>Try again</Button>
      </div>
    )
  }
  if (!data) return <PageLoader className="min-h-[50vh]" />

  if (!data.linked) {
    return (
      <div className="mx-auto max-w-md space-y-4 p-5">
        <h1 className="text-xl font-semibold text-gray-900">My queue</h1>
        {data.can_pick && data.staff ? (
          <>
            <p className="text-sm text-gray-600">Your login isn’t linked to a team member. Choose whose queue to run on this phone.</p>
            <select aria-label="Team member" defaultValue="" onChange={(e) => { const v = e.target.value; if (!v) return; try { localStorage.setItem(PICK_KEY, v) } catch { /* storage off */ } setPicked(v) }}
              className="h-11 w-full rounded-lg border border-input bg-white px-3 text-base">
              <option value="" disabled>Choose a team member</option>
              {data.staff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </>
        ) : (
          <p className="rounded-lg border border-gray-200 bg-white p-4 text-sm text-gray-700">Your login isn’t linked to a team member yet. Ask the owner to choose your name under <b>Staff profile</b> in Team → Users &amp; roles.</p>
        )}
      </div>
    )
  }

  const d = data
  const serving = d.mine.find((t) => t.status === 'in_service')
  const called = d.mine.find((t) => t.status === 'called')
  const next = d.next[0]
  const tf = d.time_format === '24h' ? '24h' : '12h'

  return (
    <div className="mx-auto max-w-md space-y-4 p-4 pb-16">
      <div className="flex items-center gap-3">
        <StaffAvatar name={d.me.name} photo={d.me.photo} size={44} />
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-lg font-semibold text-gray-900">{d.me.name}</h1>
          <p className="text-xs text-gray-500">{d.done_today} finished today · {d.waiting_total} waiting here</p>
        </div>
        {picked && <button className="text-xs text-[#3c3591] underline" onClick={() => { try { localStorage.removeItem(PICK_KEY) } catch { /* storage off */ } setPicked(null); setData(null) }}>Switch</button>}
      </div>

      {(d.branches.length > 1 || d.stations.length > 0) && (
        <div className="grid grid-cols-2 gap-2">
          {d.branches.length > 1 && (
            <select aria-label="Location" value={d.branch_id ?? ''} onChange={(e) => { setError(null); setBranch(e.target.value); try { localStorage.setItem(BRANCH_KEY, e.target.value) } catch { /* storage off */ } }}
              className="h-10 rounded-lg border border-input bg-white px-2 text-sm">
              {d.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          )}
          {d.stations.length > 0 && (
            <select aria-label="My chair today" value={d.me.station_id ?? ''} onChange={(e) => setStation(e.target.value)} disabled={busy}
              className="h-10 rounded-lg border border-input bg-white px-2 text-sm">
              <option value="">No chair</option>
              {d.stations.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          )}
        </div>
      )}

      {error && (
        <div role="alert" className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          <span className="flex-1">{error} Showing the last update.</span>
          <button className="font-medium underline" onClick={() => setError(null)}>Dismiss</button>
        </div>
      )}

      {serving ? (
        <section className="rounded-2xl bg-sky-600 p-5 text-white">
          <p className="text-sm text-white/80">Now serving</p>
          <p className="mt-1 text-2xl font-bold">#{serving.number} {serving.client_name}</p>
          <p className="mt-1 text-sm text-white/90">{serving.services}</p>
          <p className="mt-2 flex items-center gap-1.5 text-sm text-white/90"><Clock className="h-4 w-4" /> {minutesSince(serving.started_at)} of {serving.duration} min</p>
          {serving.notes && <p className="mt-2 rounded-lg bg-white/15 p-2 text-sm">{serving.notes}</p>}
          <button disabled={busy} onClick={() => act(serving.id, 'complete', `#${serving.number} finished — send them to reception to pay`)}
            className="mt-4 flex w-full items-center justify-center gap-2 rounded-xl bg-white py-4 text-lg font-semibold text-sky-700 disabled:opacity-60">
            <CheckCircle2 className="h-5 w-5" /> Finish
          </button>
        </section>
      ) : called ? (
        <section className="rounded-2xl bg-green-600 p-5 text-white">
          <p className="flex items-center gap-1.5 text-sm text-white/80"><BellRing className="h-4 w-4" /> Called {minutesSince(called.called_at)} min ago</p>
          <p className="mt-1 text-2xl font-bold">#{called.number} {called.client_name}</p>
          <p className="mt-1 text-sm text-white/90">{called.services} · {called.duration} min</p>
          {called.notes && <p className="mt-2 rounded-lg bg-white/15 p-2 text-sm">{called.notes}</p>}
          <button disabled={busy} onClick={() => act(called.id, 'start')}
            className="mt-4 flex w-full items-center justify-center gap-2 rounded-xl bg-white py-4 text-lg font-semibold text-green-700 disabled:opacity-60">
            <Play className="h-5 w-5" /> Start
          </button>
          <div className="mt-2 grid grid-cols-3 gap-2 text-sm">
            <button disabled={busy} onClick={() => act(called.id, 'recall', 'Called again')} className="rounded-lg bg-white/15 py-2.5 font-medium"><BellRing className="mx-auto mb-0.5 h-4 w-4" />Call again</button>
            <button disabled={busy} onClick={() => act(called.id, 'missed', `#${called.number} moved back`)} className="rounded-lg bg-white/15 py-2.5 font-medium"><UserX className="mx-auto mb-0.5 h-4 w-4" />Didn’t come</button>
            <button disabled={busy} onClick={() => act(called.id, 'uncall')} className="rounded-lg bg-white/15 py-2.5 font-medium"><RotateCcw className="mx-auto mb-0.5 h-4 w-4" />Not yet</button>
          </div>
        </section>
      ) : (
        <section className="rounded-2xl border border-gray-200 bg-white p-5">
          {next ? (
            <>
              <p className="text-sm text-gray-500">Next for you</p>
              <p className="mt-1 text-xl font-bold text-gray-900">#{next.number} {next.client_name}</p>
              <p className="text-sm text-gray-600">{next.services}{next.for_me ? ' · asked for you' : ''}</p>
            </>
          ) : <p className="text-center text-sm text-gray-500">Nobody is waiting for you right now.</p>}
          <button disabled={busy || !next} onClick={callNext}
            className="mt-4 flex w-full items-center justify-center gap-2 rounded-xl bg-[#3c3591] py-4 text-lg font-semibold text-white disabled:opacity-40">
            {busy ? <Loader2 className="h-5 w-5 animate-spin" /> : <BellRing className="h-5 w-5" />} Call next
          </button>
        </section>
      )}

      {d.next.length > (serving || called ? 0 : 1) && (
        <section>
          <h2 className="mb-2 text-sm font-semibold text-gray-900">Waiting</h2>
          <ul className="divide-y divide-gray-100 rounded-xl border border-gray-200 bg-white">
            {d.next.slice(serving || called ? 0 : 1).map((t) => (
              <li key={t.id} className="flex items-center gap-3 px-3.5 py-2.5">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#eef0ff] text-sm font-bold text-[#3c3591]">{t.number}</span>
                <span className="min-w-0 flex-1 text-sm">
                  <span className="block truncate font-medium text-gray-900">{t.client_name}{t.for_me && <span className="ml-1.5 rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-medium text-amber-800">for you</span>}</span>
                  <span className="block truncate text-xs text-gray-500">{t.services}</span>
                </span>
                <span className="shrink-0 text-right text-xs text-gray-500">
                  {t.planned_me && t.start != null ? formatWait(t.start - d.now) : `${minutesSince(t.joined_at)} min`}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {d.appointments.length > 0 && (
        <section>
          <h2 className="mb-2 flex items-center gap-1.5 text-sm font-semibold text-gray-900"><CalendarClock className="h-4 w-4" /> Your bookings today</h2>
          <ul className="divide-y divide-gray-100 rounded-xl border border-gray-200 bg-white">
            {d.appointments.map((a) => (
              <li key={a.id} className="flex items-center gap-3 px-3.5 py-2.5 text-sm">
                <span className="w-16 shrink-0 font-semibold tabular-nums text-gray-900">{minutesToTime(Number(a.time.slice(0, 2)) * 60 + Number(a.time.slice(3, 5)), tf)}</span>
                <span className="min-w-0 flex-1 truncate">{a.client_name}<span className="text-gray-500">{a.services ? ` · ${a.services}` : ''}</span></span>
                {a.status === 'arrived' && <span className="text-xs font-medium text-green-700">Here</span>}
              </li>
            ))}
          </ul>
        </section>
      )}
      {busy && <span className="sr-only">Working…</span>}
      <Button variant="ghost" size="sm" className="w-full text-gray-500" onClick={() => void load()}>Refresh</Button>
    </div>
  )
}
