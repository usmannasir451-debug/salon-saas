'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { createClient } from '@supabase/supabase-js'
import { BellRing, CheckCircle2, Clock, Loader2, Phone, Scissors, Users, XCircle } from 'lucide-react'
import { formatWait, PHASE_LABEL, queueErrorMessage, whereLabel, type TrackData } from '@/lib/queue'
import { TicketShare } from '@/components/queue/TicketShare'

const BRAND = '#3c3591'
const sb = () => createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { persistSession: false } })
const LIVE = new Set(['waiting', 'called', 'in_service'])

const tone: Record<string, { bg: string; fg: string }> = {
  waiting: { bg: '#eef0ff', fg: '#3c3591' },
  almost: { bg: '#fff7e6', fg: '#9a5b00' },
  next: { bg: '#fff1d6', fg: '#8a4b00' },
  called: { bg: '#dcfce7', fg: '#166534' },
  in_service: { bg: '#e0f2fe', fg: '#075985' },
  done: { bg: '#f3f4f6', fg: '#374151' },
  cancelled: { bg: '#f3f4f6', fg: '#6b7280' },
  no_show: { bg: '#fef2f2', fg: '#991b1b' },
}

function initials(name: string): string {
  const w = name.trim().split(/\s+/).filter(Boolean)
  return (w.length > 1 ? w[0][0] + w[1][0] : name.slice(0, 2)).toUpperCase()
}

export default function TrackView({ token, initial }: { token: string; initial: TrackData }) {
  const [t, setT] = useState<TrackData>(initial)
  const [updated, setUpdated] = useState<Date | null>(null)
  const [stale, setStale] = useState(false)
  const [confirmCancel, setConfirmCancel] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [url, setUrl] = useState('')
  const busy = useRef(false)
  const live = LIVE.has(t.status)
  const brand = BRAND

  useEffect(() => { setUrl(window.location.href.split('?')[0]); setUpdated(new Date()) }, [])

  const refresh = useCallback(async () => {
    if (busy.current) return
    busy.current = true
    const { data, error: e } = await sb().rpc('queue_track', { p_token: token })
    busy.current = false
    if (e || !data) { setStale(true); return }
    setStale(false); setT(data as TrackData); setUpdated(new Date())
  }, [token])

  // live: every 10 seconds while the page is open, and straight away when it comes back to the front
  useEffect(() => {
    if (!live) return
    const id = setInterval(() => { if (document.visibilityState === 'visible') refresh() }, 10000)
    const onShow = () => { if (document.visibilityState === 'visible') refresh() }
    document.addEventListener('visibilitychange', onShow)
    return () => { clearInterval(id); document.removeEventListener('visibilitychange', onShow) }
  }, [live, refresh])

  // a little buzz when it's their turn (phones that allow it)
  const lastPhase = useRef(t.phase)
  useEffect(() => {
    if (t.phase === 'called' && lastPhase.current !== 'called') { try { navigator.vibrate?.([300, 150, 300]) } catch { /* not supported */ } }
    lastPhase.current = t.phase
  }, [t.phase])

  async function cancel() {
    setCancelling(true); setError(null)
    const { error: e } = await sb().rpc('queue_cancel_by_token', { p_token: token })
    setCancelling(false); setConfirmCancel(false)
    if (e) { setError(queueErrorMessage(e.message)); return }
    refresh()
  }

  const c = tone[t.phase] ?? tone.waiting
  const time = (d: Date) => new Intl.DateTimeFormat(t.business.locale, { hour: 'numeric', minute: '2-digit', hour12: t.business.time_format !== '24h' }).format(d)

  return (
    <div className="min-h-screen bg-[#f7f7fa]">
      <header className="bg-white">
        <div className="mx-auto flex max-w-md items-center gap-3 px-4 py-4">
          {t.business.logo
            ? <img src={t.business.logo} alt={t.business.name} className="h-10 max-w-[120px] rounded-lg object-contain" />
            : <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-gradient-to-br from-[#4a41b0] to-[#1f1d4f] text-xs font-bold text-white">{initials(t.business.name)}</div>}
          <div className="min-w-0">
            <p className="truncate font-semibold text-[#17163a]">{t.business.name}</p>
            {t.branch && <p className="truncate text-xs text-gray-500">{t.branch}</p>}
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-md px-4 pb-16 pt-5">
        <section className="overflow-hidden rounded-2xl bg-white text-center shadow-sm ring-1 ring-gray-200">
          <div className="px-5 pb-5 pt-6">
            <p className="text-sm text-gray-500">Hi {t.first_name}, your number is</p>
            <p className="mt-1 text-7xl font-bold tabular-nums tracking-tight" style={{ color: brand }}>{t.number}</p>
            <p aria-live="polite" className="mx-auto mt-3 inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-sm font-semibold" style={{ background: c.bg, color: c.fg }}>
              {t.phase === 'called' && <BellRing className="h-4 w-4" />}
              {t.phase === 'done' && <CheckCircle2 className="h-4 w-4" />}
              {(t.phase === 'cancelled' || t.phase === 'no_show') && <XCircle className="h-4 w-4" />}
              {PHASE_LABEL[t.phase]}
            </p>
          </div>

          {t.phase === 'called' && (
            <div className="bg-green-600 px-5 py-4 text-white">
              <p className="text-lg font-bold">Please come to {whereLabel(t.station, t.staff) || 'reception'} now</p>
              <p className="mt-0.5 text-sm text-white/90">We’ll hold your place for {t.business.grace_minutes} minutes.</p>
            </div>
          )}

          {t.status === 'waiting' && (
            <div className="grid grid-cols-2 border-t border-gray-100 text-left">
              <div className="p-4">
                <p className="flex items-center gap-1.5 text-xs text-gray-500"><Users className="h-3.5 w-3.5" /> Ahead of you</p>
                <p className="mt-0.5 text-2xl font-bold tabular-nums text-gray-900">{t.ahead ?? '—'}</p>
              </div>
              <div className="border-l border-gray-100 p-4">
                <p className="flex items-center gap-1.5 text-xs text-gray-500"><Clock className="h-3.5 w-3.5" /> Estimated wait</p>
                <p className="mt-0.5 text-lg font-bold text-gray-900">{formatWait(t.wait)}</p>
              </div>
            </div>
          )}

          <dl className="space-y-2 border-t border-gray-100 p-4 text-left text-sm">
            <div className="flex justify-between gap-4"><dt className="flex items-center gap-1.5 text-gray-500"><Scissors className="h-3.5 w-3.5" /> Services</dt><dd className="text-right font-medium text-gray-900">{t.services}</dd></div>
            <div className="flex justify-between gap-4"><dt className="text-gray-500">With</dt><dd className="flex items-center justify-end gap-2 text-right font-medium text-gray-900">{t.staff_photo && t.staff && <img src={t.staff_photo} alt="" className="h-6 w-6 rounded-full object-cover" />}{t.staff ? (t.status === 'waiting' && !t.preferred ? `${t.staff} (likely)` : t.staff) : 'First available'}{t.station && t.status !== 'waiting' ? ` · ${t.station}` : ''}</dd></div>
            {t.missed > 0 && t.status === 'waiting' && <p className="rounded-lg bg-amber-50 px-3 py-2 text-amber-800">You missed your turn, so you’ve been moved back a little. Please stay close.</p>}
          </dl>
          {t.status === 'waiting' && t.wait == null && (
            <p className="border-t border-gray-100 px-4 py-3 text-sm text-amber-800">We can’t give a time yet. Please check with reception.</p>
          )}
        </section>

        {t.phase === 'done' && <p className="mt-4 text-center text-sm text-gray-600">Thanks for visiting {t.business.name}! You can pay at reception.</p>}
        {t.phase === 'no_show' && <p className="mt-4 text-center text-sm text-gray-600">We called you but couldn’t find you, so this ticket has ended. Please ask at reception.</p>}

        {live && (
          <p className="mt-3 flex items-center justify-center gap-1.5 text-xs text-gray-400">
            {stale ? 'Can’t reach the salon — retrying…' : <>Updates automatically{updated ? ` · ${time(updated)}` : ''}</>}
            <button onClick={refresh} className="underline">Refresh</button>
          </p>
        )}

        {live && url && (
          <div className="mt-6">
            <p className="mb-2 text-center text-sm text-gray-600">Save or share this link to come back to it.</p>
            <TicketShare url={url} title={`My place at ${t.business.name}`} text={`I’m number ${t.number} in the queue at ${t.business.name}. Live updates:`} brand={brand} showQr={false} />
          </div>
        )}

        {error && <p role="alert" className="mt-4 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p>}
        {t.can_cancel && (
          <div className="mt-6 text-center">
            {!confirmCancel
              ? <button onClick={() => setConfirmCancel(true)} className="text-sm font-medium text-gray-500 underline hover:text-gray-800">Leave the queue</button>
              : (
                <div className="rounded-xl bg-white p-4 ring-1 ring-gray-200">
                  <p className="text-sm font-medium text-gray-900">Leave the queue? You’ll lose your place.</p>
                  <div className="mt-3 flex gap-2">
                    <button onClick={() => setConfirmCancel(false)} className="flex-1 rounded-lg border border-gray-300 py-2.5 text-sm font-semibold">Stay in the queue</button>
                    <button onClick={cancel} disabled={cancelling} className="flex flex-1 items-center justify-center gap-2 rounded-lg bg-red-600 py-2.5 text-sm font-semibold text-white disabled:opacity-60">
                      {cancelling && <Loader2 className="h-4 w-4 animate-spin" />} Leave
                    </button>
                  </div>
                </div>
              )}
          </div>
        )}
        {t.business.phone && <p className="mt-6 flex items-center justify-center gap-1.5 text-sm text-gray-500"><Phone className="h-4 w-4" /> <a className="underline" href={`tel:${t.business.phone}`}>{t.business.phone}</a></p>}
      </main>
    </div>
  )
}
