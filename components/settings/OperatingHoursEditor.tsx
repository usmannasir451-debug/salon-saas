'use client'

import { useState } from 'react'
import { Moon } from 'lucide-react'
import { Switch } from '@/components/ui/switch'
import { DAY_NAMES, WEEK_ORDER, dayProblem, openLength, sameEveryDay, sessionsLabel, sessionsOf, toMin, type DayHours } from '@/lib/hours'

const inp = 'h-9 rounded-md border border-gray-300 bg-white px-2 text-sm outline-none focus:border-[var(--primary)] focus:ring-2 focus:ring-[var(--primary)]/20 disabled:bg-gray-50'
const short = (i: number) => DAY_NAMES[i].slice(0, 3)

function NextDay({ from, to }: { from: string; to: string }) {
  return from && to && toMin(to) <= toMin(from)
    ? <span className="inline-flex items-center gap-1 rounded-full bg-indigo-50 px-2 py-0.5 text-[11px] font-medium text-indigo-700"><Moon className="h-3 w-3" />next day</span>
    : null
}

function TimePair({ label, a, b, onA, onB, prefix }: { label: string; a: string; b: string; onA: (v: string) => void; onB: (v: string) => void; prefix: string }) {
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <span className="w-24 text-gray-600">{label}</span>
      <input type="time" aria-label={`${prefix} ${label} opens`} className={inp} value={a} onChange={(e) => onA(e.target.value)} />
      <span className="text-gray-400">to</span>
      <input type="time" aria-label={`${prefix} ${label} closes`} className={inp} value={b} onChange={(e) => onB(e.target.value)} />
      <NextDay from={a} to={b} />
    </div>
  )
}

/** Opening hours for one location: same hours every open day, or different hours per day. */
export function OperatingHoursEditor({ week, onChange, disabled }: { week: DayHours[]; onChange: (w: DayHours[]) => void; disabled?: boolean }) {
  const [perDay, setPerDay] = useState(() => !sameEveryDay(week))
  const firstOpen = week.find((d) => d.open) ?? week[1] ?? week[0]
  const set = (i: number, patch: Partial<DayHours>) => onChange(week.map((d) => (d.weekday === i ? { ...d, ...patch } : d)))
  // simple mode: one set of times for every day; switching a day on or off keeps it
  const setAll = (patch: Partial<DayHours>) => onChange(week.map((d) => ({ ...d, ...patch })))
  const toggleDay = (i: number) => {
    const d = week.find((x) => x.weekday === i)!
    set(i, d.open ? { open: false } : { open: true, opens: firstOpen.opens, closes: firstOpen.closes, split: firstOpen.split, opens2: firstOpen.opens2, closes2: firstOpen.closes2 })
  }
  const simpleProblem = dayProblem({ ...firstOpen, open: true })

  return (
    <div className={disabled ? 'pointer-events-none opacity-40' : ''}>
      {!perDay ? (
        <div className="space-y-4">
          <div>
            <p className="text-sm font-medium text-gray-800">Open on</p>
            <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label="Open days">
              {WEEK_ORDER.map((i) => {
                const on = week[i].open
                return (
                  <button key={i} type="button" aria-pressed={on} aria-label={DAY_NAMES[i]} onClick={() => toggleDay(i)}
                    className={`h-9 min-w-12 rounded-md border px-2.5 text-sm font-medium ${on ? 'border-[var(--primary)] bg-[var(--primary)] text-white' : 'border-gray-300 bg-white text-gray-500'}`}>{short(i)}</button>
                )
              })}
            </div>
          </div>
          <div className="space-y-2.5 rounded-lg border border-gray-200 bg-gray-50/60 p-3.5">
            <TimePair label={firstOpen.split ? 'First half' : 'Hours'} prefix="Every day" a={firstOpen.opens} b={firstOpen.closes} onA={(v) => setAll({ opens: v })} onB={(v) => setAll({ closes: v })} />
            {firstOpen.split && <TimePair label="Second half" prefix="Every day" a={firstOpen.opens2} b={firstOpen.closes2} onA={(v) => setAll({ opens2: v })} onB={(v) => setAll({ closes2: v })} />}
            <label className="flex items-center gap-2 pt-1 text-sm text-gray-700">
              <Switch checked={firstOpen.split} onCheckedChange={(v: boolean) => setAll({ split: v })} aria-label="Close for a break (two sessions)" />
              Close for a break (two sessions)
            </label>
            <p className={`text-xs ${simpleProblem ? 'text-red-700' : 'text-gray-500'}`}>
              {simpleProblem ?? `${sessionsLabel(sessionsOf({ ...firstOpen, open: true }))} · ${openLength(sessionsOf({ ...firstOpen, open: true }))}`}
            </p>
          </div>
          <button type="button" className="text-sm font-medium text-[var(--primary)] underline" onClick={() => setPerDay(true)}>Set different hours for some days</button>
        </div>
      ) : (
        <div>
          <div className="divide-y divide-gray-100">
            {WEEK_ORDER.map((i) => {
              const d = week[i]
              const problem = dayProblem(d)
              return (
                <div key={i} className="py-3">
                  <div className="flex flex-wrap items-start gap-3">
                    <label className="flex w-32 items-center gap-2 pt-1.5 text-sm font-medium text-gray-800">
                      <input type="checkbox" className="h-4 w-4 accent-[var(--primary)]" checked={d.open} onChange={(e) => set(i, { open: e.target.checked })} aria-label={`Open on ${DAY_NAMES[i]}`} /> {DAY_NAMES[i]}
                    </label>
                    {d.open ? (
                      <div className="min-w-0 flex-1 space-y-2">
                        <TimePair label={d.split ? 'First half' : 'Hours'} prefix={DAY_NAMES[i]} a={d.opens} b={d.closes} onA={(v) => set(i, { opens: v })} onB={(v) => set(i, { closes: v })} />
                        {d.split && <TimePair label="Second half" prefix={DAY_NAMES[i]} a={d.opens2} b={d.closes2} onA={(v) => set(i, { opens2: v })} onB={(v) => set(i, { closes2: v })} />}
                        <div className="flex flex-wrap items-center gap-3 text-xs">
                          <button type="button" className="font-medium text-[var(--primary)] underline" onClick={() => set(i, { split: !d.split })}>{d.split ? 'Remove the break' : 'Add a break (two sessions)'}</button>
                          <span className={problem ? 'text-red-700' : 'text-gray-500'}>{problem ?? openLength(sessionsOf(d))}</span>
                        </div>
                      </div>
                    ) : <span className="pt-1.5 text-sm text-gray-400">Closed</span>}
                  </div>
                </div>
              )
            })}
          </div>
          {sameEveryDay(week) && <button type="button" className="mt-2 text-sm font-medium text-[var(--primary)] underline" onClick={() => setPerDay(false)}>Use the same hours every day</button>}
        </div>
      )}
      <p className="mt-3 text-xs text-gray-500">Closing earlier than opening means you close after midnight — those hours count as part of the day you opened.</p>
    </div>
  )
}
