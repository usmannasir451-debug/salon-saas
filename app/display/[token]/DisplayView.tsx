'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { createClient } from '@supabase/supabase-js'
import { Maximize2, Volume2 } from 'lucide-react'
import { checkinUrl, formatWait, whereLabel, type DisplayData } from '@/lib/queue'
import { QrCode } from '@/components/QrCode'

function initials(name: string): string {
  const w = name.trim().split(/\s+/).filter(Boolean)
  return (w.length > 1 ? w[0][0] + w[1][0] : name.slice(0, 2)).toUpperCase()
}

const sb = () => createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { persistSession: false } })

// two soft tones, made in the browser (no sound files)
function chime(ctx: AudioContext) {
  const t0 = ctx.currentTime
  ;[[880, 0], [1175, 0.22]].forEach(([f, d]) => {
    const o = ctx.createOscillator(), g = ctx.createGain()
    o.type = 'sine'; o.frequency.value = f
    g.gain.setValueAtTime(0.0001, t0 + d); g.gain.exponentialRampToValueAtTime(0.35, t0 + d + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t0 + d + 0.6)
    o.connect(g).connect(ctx.destination); o.start(t0 + d); o.stop(t0 + d + 0.65)
  })
}

export default function DisplayView({ token, initial }: { token: string; initial: DisplayData }) {
  const [d, setD] = useState<DisplayData>(initial)
  const [offline, setOffline] = useState(false)
  const [clock, setClock] = useState<Date | null>(null)
  const [origin, setOrigin] = useState('')
  const [fresh, setFresh] = useState<Set<number>>(new Set())
  const [soundOn, setSoundOn] = useState(false) // browsers need one tap after every reload
  const audio = useRef<AudioContext | null>(null)
  const calledBefore = useRef<Set<number>>(new Set(initial.serving.filter((s) => s.status === 'called').map((s) => s.number)))
  const busy = useRef(false)
  const brand = d.business.color || '#6d63f2'

  useEffect(() => {
    setOrigin(window.location.origin); setClock(new Date())
    const t = setInterval(() => setClock(new Date()), 15000)
    return () => clearInterval(t)
  }, [])

  const refresh = useCallback(async () => {
    if (busy.current) return
    busy.current = true
    const { data, error } = await sb().rpc('queue_display', { p_token: token })
    busy.current = false
    if (error || !data) { setOffline(true); return }
    const next = data as DisplayData
    setOffline(false); setD(next)
    // newly called numbers: highlight and chime
    const nowCalled = new Set(next.serving.filter((s) => s.status === 'called').map((s) => s.number))
    const added = [...nowCalled].filter((n) => !calledBefore.current.has(n))
    calledBefore.current = nowCalled
    if (added.length) {
      setFresh(new Set(added))
      setTimeout(() => setFresh(new Set()), 12000)
      if (audio.current && audio.current.state === 'running') chime(audio.current)
    }
  }, [token])

  useEffect(() => {
    const id = setInterval(() => void refresh(), 4000)
    return () => clearInterval(id)
  }, [refresh])

  // browsers only allow sound after someone taps the screen once
  function enableSound() {
    try {
      const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
      audio.current = audio.current ?? new Ctx()
      void audio.current.resume().then(() => { if (audio.current) chime(audio.current) })
    } catch { /* no audio */ }
    setSoundOn(true)
  }

  const time = clock ? new Intl.DateTimeFormat(d.business.locale, { hour: 'numeric', minute: '2-digit', hour12: d.business.time_format !== '24h' }).format(clock) : ''
  const called = d.serving.filter((s) => s.status === 'called')
  const inService = d.serving.filter((s) => s.status === 'in_service')
  const joinUrl = d.join && origin ? checkinUrl(origin, d.join.slug, d.join.branch) : null

  return (
    <div className="flex min-h-screen flex-col bg-[#12112b] text-white" style={{ fontSize: 'clamp(14px, 1.15vw, 26px)' }}>
      <header className="flex items-center gap-4 px-[3vw] py-[2.2vh]">
        {d.business.logo
          ? <img src={d.business.logo} alt="" className="h-[6vh] max-w-[14vw] rounded-lg bg-white object-contain p-1" />
          : <span className="flex h-[6vh] w-[6vh] items-center justify-center rounded-lg font-bold" style={{ background: brand }}>{initials(d.business.name)}</span>}
        <div className="min-w-0 flex-1">
          <p className="truncate text-[1.6em] font-semibold leading-tight">{d.business.name}</p>
          {d.branch && <p className="truncate text-[0.95em] text-white/60">{d.branch}</p>}
        </div>
        {offline && <span className="rounded-full bg-amber-500/20 px-3 py-1 text-[0.8em] text-amber-200">Reconnecting…</span>}
        <span className="text-[1.8em] font-semibold tabular-nums">{time}</span>
        <button aria-label="Full screen" title="Full screen" onClick={() => document.documentElement.requestFullscreen?.().catch(() => {})} className="rounded-lg p-2 text-white/50 hover:bg-white/10 hover:text-white"><Maximize2 className="h-5 w-5" /></button>
      </header>

      <main className="grid flex-1 grid-cols-[1.75fr_1fr] gap-[2vw] px-[3vw] pb-[3vh]">
        <section className="flex flex-col">
          <h2 className="mb-[1.5vh] text-[1.1em] font-semibold uppercase tracking-wide text-white/60">Now calling</h2>
          {called.length === 0 && inService.length === 0 && <p className="mt-[6vh] text-center text-[1.6em] text-white/50">Welcome! We’ll call your number here.</p>}
          <div className="grid gap-[1.5vh]">
            {called.map((s) => (
              <div key={s.number} className={`flex items-center gap-[2vw] rounded-2xl px-[2vw] py-[2.2vh] ${fresh.has(s.number) ? 'animate-pulse' : ''}`} style={{ background: brand }}>
                <span className="min-w-[4ch] text-[4.2em] font-bold leading-none tabular-nums">{s.number}</span>
                {s.photo && <img src={s.photo} alt="" className="h-[9vh] w-[9vh] shrink-0 rounded-full object-cover ring-4 ring-white/30" />}
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[2em] font-semibold leading-tight">{s.name}</span>
                  <span className="block truncate text-[1.4em] text-white/90">Please go to {whereLabel(s.station, s.staff) || 'reception'}</span>
                </span>
              </div>
            ))}
          </div>
          {inService.length > 0 && (
            <>
              <h2 className="mb-[1.2vh] mt-[3vh] text-[1.1em] font-semibold uppercase tracking-wide text-white/60">Being served</h2>
              <div className="grid grid-cols-2 gap-[1.2vh]">
                {inService.map((s) => (
                  <div key={s.number} className="flex items-center gap-[1.2vw] rounded-xl bg-white/[0.07] px-[1.2vw] py-[1.4vh]">
                    <span className="text-[1.9em] font-bold tabular-nums">{s.number}</span>
                    <span className="min-w-0"><span className="block truncate text-[1.1em] font-medium">{s.name}</span>
                      <span className="block truncate text-[0.9em] text-white/60">{whereLabel(s.station, s.staff)}</span></span>
                  </div>
                ))}
              </div>
            </>
          )}
        </section>

        <aside className="flex flex-col rounded-2xl bg-white/[0.05] p-[1.6vw]">
          <h2 className="text-[1.1em] font-semibold uppercase tracking-wide text-white/60">Next</h2>
          <p className="text-[0.9em] text-white/50">{d.waiting === 0 ? 'Nobody waiting' : `${d.waiting} waiting`}</p>
          <ol className="mt-[1.4vh] flex-1 space-y-[1vh]">
            {d.next.map((n) => (
              <li key={n.number} className="flex items-center gap-[1vw] border-b border-white/10 pb-[1vh]">
                <span className="w-[3ch] text-[1.7em] font-bold tabular-nums">{n.number}</span>
                <span className="min-w-0 flex-1 truncate text-[1.1em]">{n.name}</span>
                <span className="text-[0.95em] text-white/60">{n.wait == null ? '' : formatWait(n.wait)}</span>
              </li>
            ))}
          </ol>
          {joinUrl && (
            <div className="mt-[2vh] flex items-center gap-[1vw] rounded-xl bg-white p-[1vw] text-gray-900">
              <QrCode value={joinUrl} size={120} className="h-[14vh] w-[14vh] shrink-0" label="Scan to join the queue" />
              <p className="text-[1em] font-semibold leading-snug">Scan to join the queue<span className="block text-[0.8em] font-normal text-gray-600">and follow your place on your phone</span></p>
            </div>
          )}
        </aside>
      </main>

      {!soundOn && (
        <button onClick={enableSound} className="fixed bottom-4 left-4 inline-flex items-center gap-2 rounded-full bg-white/10 px-4 py-2 text-sm text-white/80 hover:bg-white/20">
          <Volume2 className="h-4 w-4" /> Tap to turn on the call sound
        </button>
      )}
    </div>
  )
}
