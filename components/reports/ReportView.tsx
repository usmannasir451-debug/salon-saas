'use client'

// Draws any report returned by public.run_report: headline figures, a chart and the detailed table.
import { useMemo, useState } from 'react'
import {
  Bar, BarChart, CartesianGrid, Cell, Legend, Line, LineChart, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts'
import { ArrowDown, ArrowUp, Info } from 'lucide-react'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { isNumeric, makeFormatter, type ReportColumn, type ReportResult, type ReportRow } from '@/lib/reports/format'

export const CHART_COLORS = ['#5b50c4', '#cc4486', '#9a83e0', '#5f9bdc', '#f0a35e', '#3fb187', '#6f6e87', '#e5b94e']
const PAGE = 50

export function StatCard({ label, value, sub, hint }: { label: string; value: string; sub?: string; hint?: string | null }) {
  return (
    <div className="rounded-xl border border-gray-100 bg-white p-4" title={hint ?? undefined}>
      <p className="mb-1 flex items-center gap-1 text-xs text-gray-500">{label}{hint && <Info className="size-3 text-gray-300" aria-hidden />}</p>
      <p className="text-xl font-bold text-gray-900 tabular-nums">{value}</p>
      {sub && <p className="mt-0.5 text-xs text-gray-400">{sub}</p>}
      {hint && <span className="sr-only">{hint}</span>}
    </div>
  )
}

function ReportChart({ r, fmt }: { r: ReportResult; fmt: ReturnType<typeof makeFormatter> }) {
  const c = r.chart
  const xCol = r.columns.find((col) => col.key === c?.x)
  const data = useMemo(() => {
    if (!c || !xCol) return []
    let rows: Record<string, unknown>[] = r.rows.map((row) => ({ ...row, _x: fmt(row[c.x], xCol.type) }))
    if (c.type === 'hbar' || c.type === 'pie') {
      const key = c.series[0]?.key
      rows = rows.filter((row) => Number(row[key] ?? 0) > 0).sort((a, b) => Number(b[key]) - Number(a[key]))
      const limit = c.limit ?? (c.type === 'pie' ? 7 : 12)
      if (c.type === 'pie' && rows.length > limit + 1) {
        const rest = rows.slice(limit).reduce((s, row) => s + Number(row[key] ?? 0), 0)
        rows = [...rows.slice(0, limit), { _x: 'Other', [key]: rest }]
      } else rows = rows.slice(0, limit)
    }
    return rows
  }, [r, c, xCol, fmt])
  if (!c || !xCol || data.length === 0) return null
  const seriesType = (key: string) => r.columns.find((col) => col.key === key)?.type ?? 'num'
  const tip = (v: unknown, name: unknown) => {
    const s = c.series.find((x) => x.label === name || x.key === name)
    return [fmt(v, seriesType(s?.key ?? '')), String(name ?? '')]
  }
  const axisFmt = (v: number) => {
    const t = seriesType(c.series[0]?.key ?? '')
    if (t === 'pct') return `${v}%`
    return Math.abs(v) >= 1000000 ? `${Math.round(v / 100000) / 10}m` : Math.abs(v) >= 1000 ? `${Math.round(v / 100) / 10}k` : String(v)
  }
  const multi = c.series.length > 1
  const height = c.type === 'hbar' ? Math.max(160, data.length * 30 + 30) : 220
  return (
    <Card>
      <CardHeader className="pb-2"><CardTitle className="text-sm">{c.series.map((s) => s.label).join(', ')}{c.type !== 'pie' ? ` by ${xCol.label.toLowerCase()}` : ''}</CardTitle></CardHeader>
      <CardContent>
        <ResponsiveContainer width="100%" height={height}>
          {c.type === 'pie' ? (
            <PieChart>
              <Pie data={data} dataKey={c.series[0].key} nameKey="_x" innerRadius="45%" outerRadius="80%" paddingAngle={1} stroke="var(--card)" strokeWidth={2}>
                {data.map((_, i) => <Cell key={i} fill={CHART_COLORS[i % CHART_COLORS.length]} />)}
              </Pie>
              <Tooltip formatter={(v) => fmt(v, seriesType(c.series[0].key))} />
              <Legend wrapperStyle={{ fontSize: 11 }} />
            </PieChart>
          ) : c.type === 'line' ? (
            <LineChart data={data} margin={{ left: -6, right: 8 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#efeef5" vertical={false} />
              <XAxis dataKey="_x" tick={{ fontSize: 10 }} minTickGap={12} />
              <YAxis tick={{ fontSize: 10 }} tickFormatter={axisFmt} width={44} />
              <Tooltip formatter={tip} />
              {multi && <Legend wrapperStyle={{ fontSize: 11 }} />}
              {c.series.map((s, i) => <Line key={s.key} dataKey={s.key} name={s.label} stroke={i === 0 ? 'var(--primary)' : CHART_COLORS[i % CHART_COLORS.length]} strokeWidth={2} dot={false} />)}
            </LineChart>
          ) : c.type === 'hbar' ? (
            <BarChart data={data} layout="vertical" margin={{ left: 8, right: 16 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#efeef5" horizontal={false} />
              <XAxis type="number" tick={{ fontSize: 10 }} tickFormatter={axisFmt} />
              <YAxis type="category" dataKey="_x" tick={{ fontSize: 11 }} width={130} />
              <Tooltip formatter={tip} />
              {multi && <Legend wrapperStyle={{ fontSize: 11 }} />}
              {c.series.map((s, i) => <Bar key={s.key} dataKey={s.key} name={s.label} stackId={c.stacked ? 'a' : undefined} fill={i === 0 ? 'var(--primary)' : CHART_COLORS[i % CHART_COLORS.length]} radius={[0, 4, 4, 0]} maxBarSize={22} />)}
            </BarChart>
          ) : (
            <BarChart data={data} margin={{ left: -6, right: 8 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#efeef5" vertical={false} />
              <XAxis dataKey="_x" tick={{ fontSize: 10 }} minTickGap={8} />
              <YAxis tick={{ fontSize: 10 }} tickFormatter={axisFmt} width={44} />
              <Tooltip formatter={tip} />
              {multi && <Legend wrapperStyle={{ fontSize: 11 }} />}
              {c.series.map((s, i) => <Bar key={s.key} dataKey={s.key} name={s.label} stackId={c.stacked ? 'a' : undefined} fill={i === 0 ? 'var(--primary)' : CHART_COLORS[i % CHART_COLORS.length]} radius={c.stacked && i < c.series.length - 1 ? 0 : [4, 4, 0, 0]} maxBarSize={36} />)}
            </BarChart>
          )}
        </ResponsiveContainer>
      </CardContent>
    </Card>
  )
}

function sortValue(row: ReportRow, col: ReportColumn) {
  const v = row[col.key]
  if (v === null || v === undefined || v === '') return null
  return isNumeric(col.type) || col.type === 'hour' || col.type === 'weekday' || col.type === 'invoice' ? Number(v) : String(v).toLowerCase()
}

function ReportTable({ r, fmt }: { r: ReportResult; fmt: ReturnType<typeof makeFormatter> }) {
  const [sort, setSort] = useState<{ key: string; dir: 1 | -1 } | null>(null)
  const [page, setPage] = useState(0)
  // P&L-style statements keep their order
  const sortable = !r.rows.some((row) => '_strong' in row)
  const rows = useMemo(() => {
    if (!sort) return r.rows
    const col = r.columns.find((c) => c.key === sort.key)
    if (!col) return r.rows
    return [...r.rows].sort((a, b) => {
      const x = sortValue(a, col), y = sortValue(b, col)
      if (x === y) return 0
      if (x === null) return 1
      if (y === null) return -1
      return (x < y ? -1 : 1) * sort.dir
    })
  }, [r, sort])
  const pages = Math.ceil(rows.length / PAGE)
  const shown = rows.slice(page * PAGE, page * PAGE + PAGE)
  const clickSort = (key: string) => { setPage(0); setSort((s) => s?.key === key ? (s.dir === -1 ? { key, dir: 1 } : null) : { key, dir: -1 }) }

  return (
    <Card className="overflow-hidden">
      <CardContent className="p-0">
        <div className="max-h-[70vh] overflow-auto">
          <table className="w-full min-w-max text-sm">
            <thead className="sticky top-0 z-10 bg-gray-50 text-xs text-gray-500">
              <tr>
                {r.columns.map((c) => {
                  const num = isNumeric(c.type)
                  const active = sort?.key === c.key
                  return (
                    <th key={c.key} scope="col" className={`whitespace-nowrap px-3 py-2 font-medium ${num ? 'text-right' : 'text-left'}`}
                      aria-sort={active ? (sort!.dir === 1 ? 'ascending' : 'descending') : undefined}>
                      {sortable ? (
                        <button type="button" onClick={() => clickSort(c.key)} className={`inline-flex items-center gap-1 hover:text-gray-800 ${num ? 'flex-row-reverse' : ''}`}>
                          {c.label}{active && (sort!.dir === 1 ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" />)}
                        </button>
                      ) : c.label}
                    </th>
                  )
                })}
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-50">
              {shown.length === 0 ? (
                <tr><td colSpan={r.columns.length} className="px-3 py-10 text-center text-sm text-gray-400">No records for this period.</td></tr>
              ) : shown.map((row, i) => (
                <tr key={i} className={`hover:bg-gray-50/60 ${row._strong ? 'bg-gray-50/70 font-semibold text-gray-900' : 'text-gray-700'}`}>
                  {r.columns.map((c) => (
                    <td key={c.key} className={`whitespace-nowrap px-3 py-2 ${isNumeric(c.type) ? 'text-right tabular-nums' : ''} ${isNumeric(c.type) && Number(row[c.key]) < 0 ? 'text-red-600' : ''}`}>
                      {fmt(row[c.key], c.type)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {pages > 1 && (
          <div className="flex items-center justify-between gap-2 border-t border-gray-100 px-3 py-2 text-xs text-gray-500">
            <span>{page * PAGE + 1}–{Math.min(rows.length, page * PAGE + PAGE)} of {rows.length.toLocaleString()} rows</span>
            <div className="flex gap-1">
              <Button size="sm" variant="outline" className="h-7" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>Previous</Button>
              <Button size="sm" variant="outline" className="h-7" disabled={page >= pages - 1} onClick={() => setPage((p) => p + 1)}>Next</Button>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  )
}

export function ReportView({ r, locale }: { r: ReportResult; locale?: string }) {
  const fmt = useMemo(() => makeFormatter(r, locale), [r, locale])
  return (
    <div className="space-y-4">
      {r.summary.length > 0 && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {r.summary.map((k) => <StatCard key={k.label} label={k.label} value={fmt(k.value, k.type)} hint={k.hint} />)}
        </div>
      )}
      <ReportChart r={r} fmt={fmt} />
      <ReportTable key={`${r.key}-${r.from}-${r.to}-${r.generated_at}`} r={r} fmt={fmt} />
      {r.notes.length > 0 && (
        <ul className="space-y-1 text-xs text-gray-500">
          {r.notes.map((n) => <li key={n} className="flex gap-1.5"><Info className="mt-0.5 size-3 shrink-0 text-gray-400" />{n}</li>)}
        </ul>
      )}
    </div>
  )
}
