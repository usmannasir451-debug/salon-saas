'use client'

// Reports: every report in one place, grouped by category. Figures come from the database
// (public.run_report), which also enforces who may see which branches.
import { Suspense, useCallback, useEffect, useMemo, useState } from 'react'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { toast } from 'sonner'
import { Download, FileSpreadsheet, FileText, FolderOpen, Loader2, RefreshCw } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { useUserContext } from '@/components/RoleContext'
import { Button } from '@/components/ui/button'
import { BrandLoader } from '@/components/brand/BrandLoader'
import { ReportToolbar, defaultFilters, type Filters } from '@/components/reports/ReportToolbar'
import { ReportView } from '@/components/reports/ReportView'
import { useAllowedBranches, type Period } from '@/components/reports/ReportFilters'
import { findReport, visibleCategories, type ReportDef } from '@/lib/reports/catalog'
import { reportError, type ReportResult } from '@/lib/reports/format'
import { useBusinessToday } from '@/lib/business-day'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'

const PERIODS: Period[] = ['today', 'week', 'month', 'last_month', '30d', 'year', 'custom']

function ReportsHub() {
  const { ownerId, role, enabledModules, features } = useUserContext()
  const router = useRouter(), pathname = usePathname(), params = useSearchParams()
  const modOn = useCallback((m: string) => !enabledModules || enabledModules.includes(m), [enabledModules])
  const branches = useAllowedBranches()
  const categories = useMemo(() => visibleCategories({ modOn, features, branchCount: branches.length }), [modOn, features, branches.length])

  // the selected report and filters live in the address, so a report can be bookmarked or shared with the team
  const key = params.get('r') ?? ''
  const found = findReport(key)
  const current: ReportDef | undefined = categories.flatMap((c) => c.reports).find((r) => r.key === key) ?? categories[0]?.reports[0]
  const category = categories.find((c) => c.reports.some((r) => r.key === current?.key)) ?? categories[0]

  const [filters, setFilters] = useState<Filters>(() => {
    const p = params.get('period') as Period | null
    if (p === 'custom' && params.get('from') && params.get('to')) return { period: 'custom', from: params.get('from')!, to: params.get('to')!, branches: params.get('b')?.split(',').filter(Boolean) ?? [] }
    const f = defaultFilters(p && PERIODS.includes(p) ? p : 'month')
    return { ...f, branches: params.get('b')?.split(',').filter(Boolean) ?? [] }
  })
  const [opts, setOpts] = useState<Record<string, string>>({})
  const bizToday = useBusinessToday(filters.branches.length === 1 ? filters.branches[0] : null)
  const [data, setData] = useState<ReportResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [exporting, setExporting] = useState<'xlsx' | 'pdf' | null>(null)
  const [salonName, setSalonName] = useState('')

  useEffect(() => {
    if (!ownerId) return
    const sb = createClient()
    void sb.from('profiles').select('salon_name, pnl_stock_basis').eq('id', ownerId).maybeSingle().then(async ({ data: p, error: e }) => {
      if (e) { const r = await sb.from('profiles').select('salon_name').eq('id', ownerId).maybeSingle(); setSalonName(r.data?.salon_name ?? ''); return }
      setSalonName(p?.salon_name ?? '')
      const b = p?.pnl_stock_basis === 'purchase' ? 'purchase' : 'usage'
      setOpts((o) => ({ 'pnl.basis': b, 'pnl_by_branch.basis': b, ...o }))
    })
  }, [ownerId])

  // keep the address in step with what is on screen
  useEffect(() => {
    if (!current) return
    const q = new URLSearchParams()
    q.set('r', current.key)
    q.set('period', filters.period)
    if (filters.period === 'custom') { q.set('from', filters.from); q.set('to', filters.to) }
    if (filters.branches.length) q.set('b', filters.branches.join(','))
    const next = `${pathname}?${q.toString()}`
    if (next !== `${pathname}?${params.toString()}`) router.replace(next, { scroll: false })
  }, [current, filters]) // eslint-disable-line react-hooks/exhaustive-deps

  // a branch that is no longer available (or not this user's) drops out of the filter
  useEffect(() => {
    if (!branches.length || !filters.branches.length) return
    const ok = filters.branches.filter((id) => branches.some((b) => b.id === id))
    if (ok.length !== filters.branches.length) setFilters((f) => ({ ...f, branches: ok }))
  }, [branches]) // eslint-disable-line react-hooks/exhaustive-deps

  const reportOpts = useMemo(() => {
    const o: Record<string, string> = {}
    for (const op of current?.options ?? []) {
      const v = opts[`${current!.key}.${op.key}`] ?? op.default ?? ''
      if (v) o[op.key] = v
    }
    return o
  }, [current, opts])

  const load = useCallback(async () => {
    if (!current || !ownerId) return
    setLoading(true); setError(null)
    // snapshot reports (stock today, clients to win back) ignore the period apart from the end date
    const range = current.snapshot ? { from: bizToday, to: bizToday } : filters
    const { data: res, error: err } = await createClient().rpc('run_report', {
      p_key: current.key, p_from: range.from, p_to: range.to,
      p_branches: filters.branches.length ? filters.branches : null, p_opts: reportOpts,
    })
    setLoading(false)
    if (err) { setData(null); setError(reportError(err.message)); return }
    setData(res as ReportResult)
  }, [current, ownerId, filters, reportOpts, bizToday])

  useEffect(() => { void load() }, [load])

  const filtersText = useMemo(() => (current?.options ?? []).map((op) => {
    const v = reportOpts[op.key] ?? ''
    const choice = op.choices.find((c) => c.value === v) ?? op.choices[0]
    return `${op.label}: ${choice?.label ?? v}`
  }), [current, reportOpts])

  async function exportAs(kind: 'xlsx' | 'pdf') {
    if (!data) return
    setExporting(kind)
    try {
      const m = await import('@/lib/reports/export')
      const meta = { salonName: salonName || 'Salon', locale: typeof navigator !== 'undefined' ? navigator.language : undefined, filtersText }
      if (kind === 'xlsx') await m.downloadXlsx(data, meta)
      else await m.downloadPdf(data, meta)
    } catch (e) {
      console.error(e)
      toast.error(kind === 'xlsx' ? 'Could not create the Excel file' : 'Could not create the PDF')
    }
    setExporting(null)
  }

  const select = (k: string) => router.replace(`${pathname}?${new URLSearchParams({ ...Object.fromEntries(params), r: k }).toString()}`, { scroll: false })

  if (!categories.length || !current || !category) {
    return <div className="flex items-center justify-center py-24"><BrandLoader /></div>
  }
  const stale = data && data.key !== current.key

  return (
    <div className="mx-auto max-w-6xl space-y-5 p-4 sm:p-6 lg:p-8">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold text-gray-900"><FolderOpen className="h-6 w-6 text-primary" />Reports</h1>
          <p className="mt-0.5 text-sm text-gray-500">Every report for your salon, ready to download as Excel or PDF.</p>
        </div>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" onClick={() => void load()} disabled={loading} className="h-8 gap-1.5"><RefreshCw className={`size-3.5 ${loading ? 'animate-spin' : ''}`} />Refresh</Button>
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button size="sm" className="h-8 gap-1.5" disabled={!data || !!stale || !!exporting} />}>
              {exporting ? <Loader2 className="size-3.5 animate-spin" /> : <Download className="size-3.5" />}Export
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={() => void exportAs('xlsx')}><FileSpreadsheet className="size-4" />Excel (.xlsx)</DropdownMenuItem>
              <DropdownMenuItem onClick={() => void exportAs('pdf')}><FileText className="size-4" />PDF</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      <ReportToolbar value={filters} onChange={setFilters} showDates={!current.snapshot} />

      <div className="grid gap-5 lg:grid-cols-[220px_minmax(0,1fr)]">
        {/* categories: a list on large screens, a scrolling row on phones */}
        <nav aria-label="Report categories" className="-mx-4 overflow-x-auto px-4 lg:mx-0 lg:overflow-visible lg:px-0">
          <ul className="flex w-max gap-1 rounded-xl bg-gray-100 p-1 lg:w-auto lg:flex-col lg:bg-transparent lg:p-0">
            {categories.map((c) => {
              const on = c.id === category.id
              return (
                <li key={c.id}>
                  <button type="button" onClick={() => select(c.reports[0].key)} aria-current={on ? 'page' : undefined}
                    className={`flex w-full items-center gap-2 whitespace-nowrap rounded-lg px-3 py-2 text-left text-xs font-medium transition-colors lg:text-sm ${on ? 'bg-white text-gray-900 shadow-sm lg:bg-primary/10 lg:text-primary lg:shadow-none' : 'text-gray-600 hover:bg-white/70 lg:hover:bg-gray-100'}`}>
                    <c.icon className="size-4 shrink-0" />{c.label}
                    <span className="ml-auto hidden text-[11px] font-normal text-gray-400 lg:inline">{c.reports.length}</span>
                  </button>
                </li>
              )
            })}
          </ul>
        </nav>

        <section className="min-w-0 space-y-4" aria-live="polite">
          <div className="flex flex-wrap gap-1.5" role="tablist" aria-label={`${category.label} reports`}>
            {category.reports.map((r) => (
              <button key={r.key} type="button" role="tab" aria-selected={r.key === current.key} onClick={() => select(r.key)}
                className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${r.key === current.key ? 'border-primary bg-primary text-white' : 'border-gray-200 bg-white text-gray-600 hover:border-gray-300 hover:text-gray-900'}`}>
                {r.title}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-gray-900">{data && !stale ? data.title : found?.report.title ?? current.title}</h2>
              <p className="text-sm text-gray-500">{current.description}</p>
            </div>
            {(current.options ?? []).map((op) => (
              <label key={op.key} className="flex items-center gap-2 text-xs text-gray-500">
                {op.label}
                <select className="h-8 rounded-lg border border-gray-200 bg-white px-2 text-xs text-gray-800"
                  value={opts[`${current.key}.${op.key}`] ?? op.default ?? ''}
                  onChange={(e) => {
                    const v = e.target.value
                    if (op.key === 'basis') {
                      setOpts((o) => ({ ...o, 'pnl.basis': v, 'pnl_by_branch.basis': v }))
                      // the owner's choice becomes the salon's default, as on the old Profit & loss page
                      if (role === 'owner' && ownerId) void createClient().from('profiles').update({ pnl_stock_basis: v }).eq('id', ownerId)
                        .then(({ error: e2 }) => { if (e2) toast.error(e2.message) })
                    } else setOpts((o) => ({ ...o, [`${current.key}.${op.key}`]: v }))
                  }}>
                  {op.choices.map((ch) => <option key={ch.value} value={ch.value}>{ch.label}</option>)}
                </select>
              </label>
            ))}
          </div>

          {error ? (
            <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">{error}</div>
          ) : loading && (!data || stale) ? (
            <div className="flex items-center justify-center py-16"><BrandLoader /></div>
          ) : data && !stale ? (
            <div className={loading ? 'pointer-events-none opacity-60 transition-opacity' : ''}>
              <ReportView r={data} locale={typeof navigator !== 'undefined' ? navigator.language : undefined} />
            </div>
          ) : null}
        </section>
      </div>
    </div>
  )
}

export default function ReportsPage() {
  return <Suspense fallback={<div className="flex items-center justify-center py-24"><BrandLoader /></div>}><ReportsHub /></Suspense>
}
