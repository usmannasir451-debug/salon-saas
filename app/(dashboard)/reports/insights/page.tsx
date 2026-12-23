'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { createClient } from '@/lib/supabase/client'
import { useUserContext } from '@/components/RoleContext'
import { useCurrency } from '@/hooks/useCurrency'
import { ReportToolbar, defaultFilters, type Filters } from '@/components/reports/ReportToolbar'
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { fmtDate, fmtPeriod, type ReportResult } from '@/lib/reports/format'
import { loadInsights, previousRange } from '@/lib/insights-load'
import type { Insight, InsightKind, InsightReport } from '@/lib/insights'
import { formatMoney } from '@/lib/region'
import { Button } from '@/components/ui/button'
import { AlertTriangle, ArrowRight, CheckCircle2, Coins, Loader2, Rocket, Sparkles, TrendingDown, TrendingUp } from 'lucide-react'

const SECTIONS: { kind: InsightKind; title: string; hint: string; Icon: React.ElementType; tone: string }[] = [
  { kind: 'attention', title: 'Needs attention', hint: 'Things that are slipping', Icon: AlertTriangle, tone: 'text-amber-600 bg-amber-50 dark:bg-amber-500/10' },
  { kind: 'money', title: 'Where money is leaking', hint: 'Costs and lost sales', Icon: Coins, tone: 'text-red-600 bg-red-50 dark:bg-red-500/10' },
  { kind: 'growth', title: 'Growth opportunities', hint: 'Ways to earn more', Icon: Rocket, tone: 'text-indigo-600 bg-indigo-50 dark:bg-indigo-500/10' },
  { kind: 'good', title: 'Going well', hint: 'Keep doing this', Icon: CheckCircle2, tone: 'text-emerald-600 bg-emerald-50 dark:bg-emerald-500/10' },
]

type Num = Record<string, unknown>
const num = (o: Num | null | undefined, path: string) => Number(path.split('.').reduce<unknown>((a, k) => (a as Num | undefined)?.[k], o)) || 0

function InsightRow({ i }: { i: Insight }) {
  return (
    <li className="rounded-xl border border-[#ecebf3] p-3 dark:border-white/8">
      <p className="text-sm font-semibold text-gray-900">{i.title}</p>
      <p className="mt-0.5 text-[13px] leading-relaxed text-gray-600">{i.detail}</p>
      {i.action && <Link href={i.action.href} className="mt-1.5 inline-flex items-center gap-1 text-[12.5px] font-semibold text-primary hover:underline">{i.action.label} <ArrowRight className="size-3.5" /></Link>}
    </li>
  )
}

export default function InsightsPage() {
  const { ownerId } = useUserContext()
  const { formatAmount, currency } = useCurrency()
  const [filters, setFilters] = useState<Filters>(() => defaultFilters('month'))
  const range = useMemo(() => ({ from: filters.from, to: filters.to, branches: filters.branches }), [filters])
  const [trend, setTrend] = useState<ReportResult | null>(null)
  const [report, setReport] = useState<InsightReport | null>(null)
  const [cur, setCur] = useState<Num | null>(null)
  const [prev, setPrev] = useState<Num | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [aiOn, setAiOn] = useState(false)
  const [summary, setSummary] = useState<string | null>(null)
  const [writing, setWriting] = useState(false)

  const load = useCallback(async () => {
    if (!ownerId) return
    setLoading(true); setSummary(null)
    const sb = createClient()
    const [res, t] = await Promise.all([
      loadInsights(sb, range, (n) => formatMoney(n, currency, typeof navigator !== 'undefined' ? navigator.language : 'en-US')),
      sb.rpc('run_report', { p_key: 'sales_summary', p_from: range.from, p_to: range.to, p_branches: range.branches.length ? range.branches : null, p_opts: {} }),
    ])
    setTrend(t.error ? null : t.data as ReportResult)
    if ('error' in res) { setError(res.error); setReport(null) }
    else { setError(null); setReport(res.report); setCur(res.current); setPrev(res.previous) }
    setLoading(false)
  }, [ownerId, range, currency])

  useEffect(() => { void load() }, [load])
  useEffect(() => { fetch('/api/insights/summary').then((r) => r.json()).then((j) => setAiOn(!!j.enabled)).catch(() => {}) }, [])

  async function writeSummary() {
    setWriting(true)
    try {
      const r = await fetch('/api/insights/summary', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ from: range.from, to: range.to, branches: range.branches, currency }) })
      const j = await r.json()
      setSummary(j.summary ?? j.error ?? 'Not enough data for a summary yet.')
    } catch { setSummary('The summary service is unavailable right now.') }
    setWriting(false)
  }

  const p = previousRange(range)
  const change = (path: string) => {
    const a = num(cur, path), b = num(prev, path)
    return prev && b > 0 ? Math.round(((a - b) / b) * 100) : null
  }
  const sales = num(cur, 'sales.sales')
  const rev = num(cur, 'revenue')
  const prevAvg = prev && num(prev, 'sales.sales') > 0 ? num(prev, 'revenue') / num(prev, 'sales.sales') : 0
  // the same definitions as the dashboard and Reports: net revenue excludes tax and tips
  const kpis: { l: string; v: string; c: number | null; h: string; invert?: boolean }[] = cur ? [
    { l: 'Gross sales', v: formatAmount(num(cur, 'sales.gross')), c: change('sales.gross'), h: 'Before discounts. Excludes tax and tips.' },
    { l: 'Net revenue', v: formatAmount(rev), c: change('revenue'), h: 'Gross sales minus discounts. Excludes tax and tips.' },
    { l: 'Net profit', v: formatAmount(num(cur, 'net_profit')), c: change('net_profit'), h: 'Net revenue minus product costs, expenses and payroll.' },
    { l: 'Profit margin', v: rev > 0 ? `${Math.round((num(cur, 'net_profit') / rev) * 100)}%` : '—', c: null, h: 'Net profit as a share of net revenue.' },
    { l: 'Transactions', v: sales.toLocaleString(), c: change('sales.sales'), h: 'Checkouts plus paid appointments billed without a checkout.' },
    { l: 'Average transaction', v: sales ? formatAmount(rev / sales) : '—', c: prevAvg > 0 && sales > 0 ? Math.round(((rev / sales - prevAvg) / prevAvg) * 100) : null, h: 'Net revenue ÷ transactions.' },
    { l: 'Discounts given', v: formatAmount(num(cur, 'sales.discounts')), c: change('sales.discounts'), h: 'Manual, deal, loyalty and appointment discounts.', invert: true },
    { l: 'Tax collected', v: formatAmount(num(cur, 'sales.tax')), c: null, h: 'Held for the tax authority. Not revenue.' },
  ] : []
  const trendData = (trend?.rows ?? []).map((r) => ({ label: fmtPeriod(String(r.period), trend!.group), net: Number(r.net) || 0 }))

  return (
    <div className="mx-auto max-w-6xl space-y-6 p-4 md:p-6 lg:p-8">
      <div>
        <h1 className="flex items-center gap-2 text-2xl font-bold text-gray-900"><Sparkles className="h-5 w-5 text-primary" /> Business insights</h1>
        <p className="mt-1 max-w-2xl text-sm text-gray-500">What’s working, what needs attention and where to grow — worked out from your own sales, bookings, team and stock, compared with the period before ({fmtDate(p.from)} – {fmtDate(p.to)}).</p>
      </div>

      <ReportToolbar value={filters} onChange={setFilters} />

      {error && <div className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">{error}</div>}

      {loading && !report ? (
        <div className="grid gap-4 sm:grid-cols-4">{[0, 1, 2, 3].map((i) => <div key={i} className="sf-skeleton h-24" />)}</div>
      ) : report && !report.enoughData ? (
        <div className="rounded-2xl bg-card p-8 text-center shadow-sf-card ring-1 ring-[#e6e5ef] dark:ring-white/8">
          <Sparkles className="mx-auto size-8 text-primary" />
          <p className="mt-3 font-semibold text-gray-900">Not enough activity in this period yet</p>
          <p className="mx-auto mt-1 max-w-md text-sm text-gray-500">Insights appear once there are at least 5 sales or appointments. Try a longer period, or check back after a few days of checkouts and bookings.</p>
        </div>
      ) : report && (
        <>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {kpis.map((k) => {
              const good = k.c !== null && (k.invert ? k.c <= 0 : k.c >= 0)
              return (
                <div key={k.l} className="rounded-2xl bg-card p-4 shadow-sf-card ring-1 ring-[#e6e5ef] dark:ring-white/8" title={k.h}>
                  <p className="text-[12px] font-semibold text-gray-500">{k.l}</p>
                  <p className="mt-1 text-xl font-bold tabular-nums text-gray-900">{k.v}</p>
                  {k.c !== null && <p className={`mt-0.5 flex items-center gap-1 text-xs font-medium ${good ? 'text-emerald-600' : 'text-red-600'}`}>
                    {k.c >= 0 ? <TrendingUp className="size-3.5" /> : <TrendingDown className="size-3.5" />}{k.c >= 0 ? '+' : ''}{k.c}% vs period before</p>}
                </div>
              )
            })}
          </div>

          {trendData.length > 1 && (
            <section className="rounded-2xl bg-card p-4 shadow-sf-card ring-1 ring-[#e6e5ef] dark:ring-white/8">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-semibold text-gray-900">Net revenue trend</p>
                <Link href={`/reports?r=sales_summary&period=${filters.period}${filters.period === 'custom' ? `&from=${filters.from}&to=${filters.to}` : ''}${filters.branches.length ? `&b=${filters.branches.join(',')}` : ''}`}
                  className="inline-flex items-center gap-1 text-[12.5px] font-semibold text-primary hover:underline">Open the sales report <ArrowRight className="size-3.5" /></Link>
              </div>
              <ResponsiveContainer width="100%" height={200}>
                <BarChart data={trendData} margin={{ left: -6, right: 8 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#efeef5" vertical={false} />
                  <XAxis dataKey="label" tick={{ fontSize: 10 }} minTickGap={8} />
                  <YAxis tick={{ fontSize: 10 }} width={44} tickFormatter={(v: number) => (v >= 1000 ? `${Math.round(v / 100) / 10}k` : String(v))} />
                  <Tooltip formatter={(v: unknown) => [formatAmount(Number(v ?? 0)), 'Net revenue']} />
                  <Bar dataKey="net" fill="var(--primary)" radius={[4, 4, 0, 0]} maxBarSize={36} />
                </BarChart>
              </ResponsiveContainer>
            </section>
          )}

          {(report.priorities.length > 0 || aiOn) && (
            <div className="rounded-2xl bg-[#1f1d4f] p-5 text-white shadow-sf-card">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-semibold uppercase tracking-[0.06em] text-white/70">Your top priorities</p>
                {aiOn && <Button size="sm" variant="secondary" onClick={writeSummary} disabled={writing} className="gap-1.5">
                  {writing ? <Loader2 className="size-4 animate-spin" /> : <Sparkles className="size-4" />} Write a summary</Button>}
              </div>
              {summary && <p className="mt-3 whitespace-pre-line rounded-xl bg-white/10 p-3 text-sm leading-relaxed">{summary}</p>}
              {report.priorities.length ? (
                <ol className="mt-3 grid gap-3 md:grid-cols-3">
                  {report.priorities.map((i, n) => (
                    <li key={i.id} className="rounded-xl bg-white/10 p-3">
                      <p className="text-xs font-semibold text-white/60">{n + 1}</p>
                      <p className="text-sm font-semibold">{i.title}</p>
                      <p className="mt-0.5 text-[13px] text-white/75">{i.detail}</p>
                      {i.action && <Link href={i.action.href} className="mt-1.5 inline-flex items-center gap-1 text-[12.5px] font-semibold text-white hover:underline">{i.action.label} <ArrowRight className="size-3.5" /></Link>}
                    </li>
                  ))}
                </ol>
              ) : <p className="mt-2 text-sm text-white/75">Nothing urgent — see below for what’s going well.</p>}
            </div>
          )}

          <div className="grid gap-4 md:grid-cols-2">
            {SECTIONS.map((s) => (
              <section key={s.kind} className="rounded-2xl bg-card p-4 shadow-sf-card ring-1 ring-[#e6e5ef] dark:ring-white/8">
                <div className="mb-3 flex items-center gap-2">
                  <span className={`grid size-8 place-items-center rounded-lg ${s.tone}`}><s.Icon className="size-4" /></span>
                  <div><p className="text-sm font-semibold text-gray-900">{s.title}</p><p className="text-xs text-gray-500">{s.hint}</p></div>
                </div>
                {report.byKind[s.kind].length ? <ul className="space-y-2">{report.byKind[s.kind].map((i) => <InsightRow key={i.id} i={i} />)}</ul>
                  : <p className="text-sm text-gray-400">Nothing to flag here for this period.</p>}
              </section>
            ))}
          </div>
          <p className="text-xs text-gray-400">Every finding is calculated from your records. Some need a few weeks of data (e.g. returning clients, quiet days) before they appear.</p>
        </>
      )}
    </div>
  )
}
