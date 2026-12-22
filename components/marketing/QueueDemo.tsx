'use client'

import { useEffect, useState } from 'react'
import { BellRing, Check, Clock, QrCode, Share2, Tablet, Smartphone, Tv, Scissors } from 'lucide-react'
import { cn } from '@/lib/utils'

/**
 * The walk-in queue, step by step. Illustrative screens drawn from the real
 * check-in page, tracking link, TV screen and My queue; names are samples.
 */
const STEPS = [
  { icon: Tablet, title: 'Check in at the door', body: 'A tablet at reception or a QR code on the door. Customers pick a service and see the live wait for each team member.' },
  { icon: Smartphone, title: 'Wait anywhere', body: 'A private link shows their number, how many are ahead and the estimated wait — updated live, no app to install.' },
  { icon: Tv, title: 'Get called on the TV', body: 'Your waiting-area screen calls the next number and shows exactly which chair to go to. Never a phone number on screen.' },
  { icon: Scissors, title: 'Served from the chair', body: 'Stylists call, start and finish on their own phone. Finished customers go straight to “Ready to pay” at checkout.' },
] as const

const STEP_MS = 5200

export function QueueDemo() {
  const [step, setStep] = useState(0)
  const [paused, setPaused] = useState(false)
  const [auto, setAuto] = useState(true)

  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) setAuto(false)
  }, [])
  useEffect(() => {
    if (!auto || paused) return
    const t = setTimeout(() => setStep((s) => (s + 1) % STEPS.length), STEP_MS)
    return () => clearTimeout(t)
  }, [step, paused, auto])

  return (
    <div className="grid items-center gap-10 lg:grid-cols-[1fr_1.15fr] lg:gap-16" onMouseEnter={() => setPaused(true)} onMouseLeave={() => setPaused(false)}>
      <ol className="space-y-1.5" aria-label="How the walk-in queue works">
        {STEPS.map((s, i) => {
          const on = i === step
          return (
            <li key={s.title}>
              <button type="button" onClick={() => { setStep(i); setAuto(false) }} aria-current={on ? 'step' : undefined}
                className={cn('relative w-full overflow-hidden rounded-xl px-5 py-4 text-left transition-colors focus-visible:ring-2 focus-visible:ring-white/60 focus-visible:outline-none',
                  on ? 'bg-white/[0.08]' : 'hover:bg-white/[0.04]')}>
                <span className="flex items-center gap-3">
                  <span className={cn('flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition-colors', on ? 'bg-white text-sf-navy' : 'bg-white/[0.08] text-white/60')}><s.icon className="h-4 w-4" /></span>
                  <span className={cn('font-display text-[17px] font-semibold transition-colors', on ? 'text-white' : 'text-white/60')}>{s.title}</span>
                </span>
                <span className={cn('grid transition-[grid-template-rows,opacity] duration-300', on ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0')}>
                  <span className="overflow-hidden"><span className="block pt-2 pl-11 text-[15px] leading-6 text-white/65">{s.body}</span></span>
                </span>
                {on && auto && (
                  <span aria-hidden className="absolute bottom-0 left-5 right-5 h-px bg-white/10">
                    <span key={step} className="block h-px bg-white/70" style={{ animation: `sf-progress ${STEP_MS}ms linear forwards`, animationPlayState: paused ? 'paused' : 'running' }} />
                  </span>
                )}
              </button>
            </li>
          )
        })}
      </ol>

      <div className="relative flex min-h-[380px] items-center justify-center" aria-live="polite">
        <div aria-hidden className="absolute inset-6 rounded-[2rem] bg-[radial-gradient(closest-side,rgb(109_99_242/0.28),transparent)]" />
        <div key={step} className="relative w-full animate-[sf-swap_.45s_cubic-bezier(.2,.7,.2,1)] motion-reduce:animate-none">
          {step === 0 && <KioskScreen />}
          {step === 1 && <TrackScreen />}
          {step === 2 && <TvScreen />}
          {step === 3 && <MyQueueScreen />}
        </div>
      </div>
    </div>
  )
}

function Phone({ children }: { children: React.ReactNode }) {
  return (
    <div className="mx-auto w-[250px] rounded-[2.2rem] bg-[#0c0b22] p-2 shadow-[0_40px_80px_-30px_rgb(0_0_0/0.7)] ring-1 ring-white/15">
      <div className="overflow-hidden rounded-[1.75rem] bg-white text-sf-ink">
        <div className="flex justify-center pt-2"><span className="h-1.5 w-16 rounded-full bg-black/10" /></div>
        {children}
      </div>
    </div>
  )
}

function KioskScreen() {
  const team = [['Anyone', '10 min', true], ['Amira', '10 min', false], ['Jordan', '25 min', false], ['Sofia', '35 min', false]] as const
  return (
    <div role="img" aria-label="Check-in tablet" className="mx-auto max-w-[460px] rounded-[1.6rem] bg-[#0c0b22] p-3 shadow-[0_40px_80px_-30px_rgb(0_0_0/0.7)] ring-1 ring-white/15">
      <div className="rounded-[1.1rem] bg-white p-5 text-sf-ink">
        <p className="font-display text-lg font-bold">Join the queue</p>
        <p className="mt-4 text-xs font-semibold text-sf-muted">Service</p>
        <div className="mt-1.5 flex flex-wrap gap-1.5 text-xs">{['Haircut', 'Blow-dry', 'Beard trim', 'Manicure'].map((s, i) => <span key={s} className={cn('rounded-lg border px-2.5 py-1.5 font-medium', i === 0 ? 'border-sf-blue bg-sf-blue text-white' : 'border-sf-line')}>{s}</span>)}</div>
        <p className="mt-4 text-xs font-semibold text-sf-muted">Who would you like?</p>
        <div className="mt-1.5 grid grid-cols-2 gap-1.5 text-xs">
          {team.map(([n, w, on]) => (
            <span key={n} className={cn('flex items-center justify-between rounded-lg border px-3 py-2', on ? 'border-sf-blue bg-sf-blue-tint' : 'border-sf-line')}>
              <span className="font-semibold">{n}</span><span className="flex items-center gap-1 text-sf-muted"><Clock className="h-3 w-3" />{w}</span>
            </span>
          ))}
        </div>
        <div className="mt-4 flex gap-2 text-xs"><span className="flex-1 rounded-lg border border-sf-line px-3 py-2 text-sf-muted">Your first name</span><span className="flex-1 rounded-lg border border-sf-line px-3 py-2 text-sf-muted">Mobile number</span></div>
        <span className="mt-3 block rounded-lg bg-sf-navy py-2.5 text-center text-sm font-semibold text-white">Join queue</span>
      </div>
    </div>
  )
}

function TrackScreen() {
  const [mins, setMins] = useState(14)
  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) { setMins(10); return }
    const t = setInterval(() => setMins((m) => (m > 10 ? m - 1 : m)), 700)
    return () => clearInterval(t)
  }, [])
  return (
    <div role="img" aria-label="Customer tracking link on a phone"><Phone>
      <div className="px-5 pt-4 pb-6 text-center">
        <p className="text-xs font-semibold text-sf-muted">Glow Studio · Gulberg</p>
        <p className="mt-4 text-xs text-sf-muted">Your number</p>
        <p className="font-display text-6xl font-extrabold tracking-tight text-sf-navy">15</p>
        <div className="mt-4 grid grid-cols-2 gap-2 text-left text-xs">
          <div className="rounded-xl bg-sf-soft p-3"><p className="text-sf-muted">Ahead of you</p><p className="text-lg font-bold">{mins > 12 ? 2 : 1}</p></div>
          <div className="rounded-xl bg-sf-soft p-3"><p className="text-sf-muted">Estimated wait</p><p className="text-lg font-bold tabular-nums">{mins} min</p></div>
        </div>
        <p className="mt-3 rounded-xl bg-sf-green-tint px-3 py-2 text-xs font-semibold text-sf-green">Haircut with Amira · almost your turn</p>
        <div className="mt-4 flex gap-2 text-xs font-semibold"><span className="flex flex-1 items-center justify-center gap-1 rounded-lg border border-sf-line py-2"><Share2 className="h-3.5 w-3.5" />Share</span><span className="flex-1 rounded-lg border border-sf-line py-2 text-sf-muted">Leave queue</span></div>
      </div>
    </Phone></div>
  )
}

function TvScreen() {
  return (
    <div role="img" aria-label="Waiting-area TV screen" className="mx-auto max-w-[520px]">
      <div className="rounded-2xl bg-[#08071a] p-2.5 shadow-[0_40px_80px_-30px_rgb(0_0_0/0.8)] ring-1 ring-white/15">
        <div className="rounded-xl bg-[#12112b] p-5 text-white">
          <div className="flex items-center justify-between text-xs"><span className="font-semibold">Glow Studio · Gulberg</span><span className="text-white/55">Scan to join <QrCode className="ml-1 inline h-4 w-4" /></span></div>
          <p className="mt-5 text-[11px] font-semibold tracking-wide text-white/50">Now calling</p>
          <div className="mt-2 flex items-center gap-4 rounded-xl bg-[#6d63f2] px-5 py-4">
            <span className="font-display text-5xl font-extrabold tabular-nums">15</span>
            <span><span className="block text-lg font-semibold">Sara M.</span><span className="flex items-center gap-1.5 text-sm text-white/85"><BellRing className="h-4 w-4" />Please go to Chair 1 · Amira</span></span>
          </div>
          <div className="mt-4 grid grid-cols-3 gap-2 text-xs">
            {[['16', 'Usman T.', 'Next'], ['17', 'Zoya A.', '~15 min'], ['18', 'Hamza R.', '~25 min']].map(([n, c, w]) => (
              <div key={n} className="rounded-lg bg-white/[0.07] px-3 py-2"><b className="text-sm">{n}</b> {c}<span className="block text-white/50">{w}</span></div>
            ))}
          </div>
        </div>
      </div>
      <div aria-hidden className="mx-auto h-6 w-24 bg-gradient-to-b from-[#1a1936] to-transparent" />
    </div>
  )
}

function MyQueueScreen() {
  return (
    <div role="img" aria-label="Stylist's My queue on a phone"><Phone>
      <div className="px-4 pt-3 pb-5 text-xs">
        <div className="flex items-center justify-between"><p className="font-display text-base font-bold">My queue</p><span className="rounded-md bg-sf-soft px-2 py-1 font-semibold">Chair 1</span></div>
        <div className="mt-3 rounded-2xl bg-sf-navy p-4 text-white">
          <p className="text-white/60">Now serving</p>
          <p className="mt-1 text-xl font-bold">#15 Sara M.</p>
          <p className="text-white/70">Haircut · 45 min</p>
          <span className="mt-3 flex items-center justify-center gap-1.5 rounded-lg bg-white py-2.5 text-sm font-semibold text-sf-navy"><Check className="h-4 w-4" />Finish</span>
        </div>
        <p className="mt-4 font-semibold text-sf-muted">Up next for you</p>
        {[['16', 'Usman T.', 'Haircut'], ['19', 'Ayaan K.', 'Beard trim']].map(([n, c, s]) => (
          <div key={n} className="mt-2 flex items-center gap-2.5 rounded-xl border border-sf-line px-3 py-2">
            <span className="flex h-7 w-7 items-center justify-center rounded-md bg-sf-blue-tint font-bold text-sf-blue">{n}</span>
            <span className="flex-1"><b className="block">{c}</b><span className="text-sf-muted">{s}</span></span>
          </div>
        ))}
        <p className="mt-3 rounded-lg bg-sf-soft px-3 py-2 text-sf-muted">Finished customers go to <b className="text-sf-ink">Ready to pay</b></p>
      </div>
    </Phone></div>
  )
}
