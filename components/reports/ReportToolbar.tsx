'use client'

// Date range + branch filter shared by Reports and Business Insights.
// The branch list only offers the branches this user may see; the database checks again on every request.
import { useEffect, useState } from 'react'
import { useUserContext } from '@/components/RoleContext'
import { rangeFor, useAllowedBranches, type Period } from '@/components/reports/ReportFilters'
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Building2, ChevronDown } from 'lucide-react'
import { periodLabel } from '@/lib/reports/format'
import { useBusinessToday } from '@/lib/business-day'

export type Filters = { period: Period; from: string; to: string; branches: string[] }

const PRESETS: { id: Period; label: string }[] = [
  { id: 'today', label: 'Today' }, { id: 'week', label: 'This week' }, { id: 'month', label: 'This month' },
  { id: 'last_month', label: 'Last month' }, { id: '30d', label: 'Last 30 days' }, { id: 'year', label: 'This year' }, { id: 'custom', label: 'Custom' },
]

export function defaultFilters(period: Period = 'month'): Filters {
  return { period, ...rangeFor(period, { from: '', to: '' }), branches: [] }
}

export function BranchPicker({ value, onChange }: { value: string[]; onChange: (ids: string[]) => void }) {
  const { branchIds } = useUserContext()
  const branches = useAllowedBranches()
  if (branches.length < 2) {
    // one branch (or a user limited to one): nothing to choose
    return branches.length === 1 && branchIds?.length ? (
      <span className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-xs text-gray-500"><Building2 className="size-3.5" />{branches[0].name}</span>
    ) : null
  }
  const limited = !!branchIds?.length
  const label = value.length === 0 ? (limited ? 'All my branches' : 'All branches')
    : value.length === 1 ? (branches.find((b) => b.id === value[0])?.name ?? '1 branch') : `${value.length} branches`
  // an empty list means every branch the user may see
  const current = value.length ? value : branches.map((b) => b.id)
  const toggle = (id: string, on: boolean) => {
    const next = on ? [...current.filter((x) => x !== id), id] : current.filter((x) => x !== id)
    if (next.length === 0) return            // at least one branch stays selected
    onChange(next.length === branches.length ? [] : next)
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-2.5 text-xs font-medium text-gray-700 hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30" aria-label="Branches">
        <Building2 className="size-3.5 text-gray-400" />{label}<ChevronDown className="size-3.5 text-gray-400" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-52">
        <DropdownMenuItem onClick={() => onChange([])}>{limited ? 'All my branches' : 'All branches'}</DropdownMenuItem>
        <DropdownMenuSeparator />
        {branches.map((b) => (
          <DropdownMenuCheckboxItem key={b.id} checked={current.includes(b.id)} closeOnClick={false}
            onCheckedChange={(on) => toggle(b.id, !!on)}>
            {b.name}
          </DropdownMenuCheckboxItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export function ReportToolbar({ value, onChange, showDates = true }: { value: Filters; onChange: (f: Filters) => void; showDates?: boolean }) {
  const [custom, setCustom] = useState({ from: value.from, to: value.to })
  // presets count from the salon's business day, so "Today" at 1 AM in a late-night salon is still the evening's day
  const today = useBusinessToday(value.branches.length === 1 ? value.branches[0] : null)
  const setPeriod = (p: Period) => onChange({ ...value, period: p, ...(p === 'custom' ? custom : rangeFor(p, custom, today)) })
  useEffect(() => {
    if (value.period === 'custom') return
    const r = rangeFor(value.period, custom, today)
    if (r.from !== value.from || r.to !== value.to) onChange({ ...value, ...r })
  }, [today]) // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-xl border border-gray-100 bg-gray-50 px-3 py-2">
      {showDates ? (
        <>
          <div className="flex flex-wrap gap-1" role="group" aria-label="Period">
            {PRESETS.map((p) => (
              <button key={p.id} type="button" onClick={() => setPeriod(p.id)} aria-pressed={value.period === p.id}
                className={`rounded-lg px-3 py-1 text-xs font-medium transition-colors ${value.period === p.id ? 'bg-primary text-white shadow-sm' : 'text-gray-600 hover:bg-gray-200'}`}>
                {p.label}
              </button>
            ))}
          </div>
          {value.period === 'custom' && (
            <div className="flex flex-wrap items-center gap-2">
              <Label className="text-xs text-gray-500" htmlFor="rf-from">From</Label>
              <Input id="rf-from" type="date" value={custom.from} max={custom.to || undefined} className="h-7 w-36 text-xs"
                onChange={(e) => { const c = { ...custom, from: e.target.value }; setCustom(c); if (c.from && c.to && c.from <= c.to) onChange({ ...value, ...c }) }} />
              <Label className="text-xs text-gray-500" htmlFor="rf-to">To</Label>
              <Input id="rf-to" type="date" value={custom.to} min={custom.from || undefined} className="h-7 w-36 text-xs"
                onChange={(e) => { const c = { ...custom, to: e.target.value }; setCustom(c); if (c.from && c.to && c.from <= c.to) onChange({ ...value, ...c }) }} />
            </div>
          )}
          <span className="text-xs text-gray-400">{periodLabel(value)}</span>
        </>
      ) : <span className="text-xs text-gray-500">Shows today’s figures</span>}
      <div className="ml-auto"><BranchPicker value={value.branches} onChange={(branches) => onChange({ ...value, branches })} /></div>
    </div>
  )
}
