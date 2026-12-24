'use client'

import { useEffect, useMemo, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { useUserContext } from '@/components/RoleContext'
import { Input } from '@/components/ui/input'
import { Building2, CalendarRange } from 'lucide-react'

export type Period = 'today' | 'week' | 'month' | 'last_month' | '30d' | 'year' | 'custom'
export type ReportRange = { from: string; to: string; branch: string | null }

const PERIODS: { k: Period; label: string }[] = [
  { k: 'today', label: 'Today' }, { k: 'week', label: 'This week' }, { k: 'month', label: 'This month' },
  { k: 'last_month', label: 'Last month' }, { k: '30d', label: 'Last 30 days' }, { k: 'year', label: 'This year' },
  { k: 'custom', label: 'Custom' },
]

const iso = (d: Date) => d.toLocaleDateString('en-CA')

/** Date range for a preset. `today` is the salon's business day (YYYY-MM-DD); without it, the device's date. */
export function rangeFor(p: Period, custom: { from: string; to: string }, today?: string): { from: string; to: string } {
  const now = today ? new Date(`${today}T12:00:00`) : new Date()
  const y = now.getFullYear(), m = now.getMonth()
  switch (p) {
    case 'today': return { from: iso(now), to: iso(now) }
    case 'week': { const d = new Date(now); const wd = (d.getDay() + 6) % 7; d.setDate(d.getDate() - wd); return { from: iso(d), to: iso(now) } }
    case 'month': return { from: iso(new Date(y, m, 1)), to: iso(new Date(y, m + 1, 0)) }
    case 'last_month': return { from: iso(new Date(y, m - 1, 1)), to: iso(new Date(y, m, 0)) }
    case '30d': { const d = new Date(now); d.setDate(d.getDate() - 29); return { from: iso(d), to: iso(now) } }
    case 'year': return { from: iso(new Date(y, 0, 1)), to: iso(new Date(y, 11, 31)) }
    default: return custom
  }
}

/** Locations the signed-in user may use (all of them for owners). */
export function useAllowedBranches() {
  const { ownerId, branchIds } = useUserContext()
  const [branches, setBranches] = useState<{ id: string; name: string }[]>([])
  useEffect(() => {
    if (!ownerId) return
    createClient().from('branches').select('id, name').eq('user_id', ownerId).order('name')
      .then(({ data }) => setBranches(((data ?? []) as { id: string; name: string }[]).filter((b) => !branchIds || branchIds.includes(b.id))))
  }, [ownerId, branchIds])
  return branches
}

export function ReportFilters({ value, onChange }: { value: ReportRange; onChange: (r: ReportRange) => void }) {
  const { branchIds } = useUserContext()
  const branches = useAllowedBranches()
  const [period, setPeriod] = useState<Period>('month')
  const [custom, setCustom] = useState({ from: value.from, to: value.to })
  const restricted = !!branchIds && branchIds.length > 0

  // users limited to one location always see that location
  useEffect(() => {
    if (restricted && branches.length === 1 && value.branch !== branches[0].id) onChange({ ...value, branch: branches[0].id })
  }, [restricted, branches]) // eslint-disable-line react-hooks/exhaustive-deps

  const label = useMemo(() => {
    const f = (s: string) => new Date(s + 'T00:00:00').toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
    return value.from === value.to ? f(value.from) : `${f(value.from)} – ${f(value.to)}`
  }, [value.from, value.to])

  const sel = 'h-9 rounded-[10px] border border-input bg-card px-2.5 text-sm shadow-[0_1px_2px_rgb(23_22_58/0.04)] outline-none focus-visible:ring-4 focus-visible:ring-[#6a5fc9]/15'
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="flex items-center gap-2">
        <CalendarRange className="size-4 text-gray-400" />
        <select className={sel} value={period} aria-label="Period" onChange={(e) => {
          const p = e.target.value as Period; setPeriod(p)
          if (p !== 'custom') onChange({ ...value, ...rangeFor(p, custom) })
        }}>
          {PERIODS.map((p) => <option key={p.k} value={p.k}>{p.label}</option>)}
        </select>
      </div>
      {period === 'custom' ? (
        <div className="flex items-center gap-1.5">
          <Input type="date" className="h-9 w-[150px]" value={custom.from} onChange={(e) => { const c = { ...custom, from: e.target.value }; setCustom(c); if (c.from && c.to && c.from <= c.to) onChange({ ...value, ...c }) }} aria-label="From" />
          <span className="text-gray-400">–</span>
          <Input type="date" className="h-9 w-[150px]" value={custom.to} onChange={(e) => { const c = { ...custom, to: e.target.value }; setCustom(c); if (c.from && c.to && c.from <= c.to) onChange({ ...value, ...c }) }} aria-label="To" />
        </div>
      ) : <span className="text-sm text-gray-500">{label}</span>}
      {branches.length > 1 && (
        <div className="flex items-center gap-2 sm:ml-2">
          <Building2 className="size-4 text-gray-400" />
          <select className={sel} value={value.branch ?? ''} aria-label="Location" onChange={(e) => onChange({ ...value, branch: e.target.value || null })}>
            {!restricted && <option value="">All locations</option>}
            {restricted && <option value="">All my locations</option>}
            {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        </div>
      )}
    </div>
  )
}
