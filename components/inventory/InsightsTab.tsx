'use client'

import { useEffect, useState } from 'react'
import { AlertTriangle, CalendarClock, Loader2, PackageX, TrendingDown, TrendingUp, Zap } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { Input } from '@/components/ui/input'
import { qtyText, stockError, stockText } from '@/lib/inventory'
import { selectCls, type BranchLite } from './shared'

type U = { id: string; name: string; unit: string; purchase_unit: string | null; per: number }
type Insights = {
  period: { from: string; to: string; days: number; today: string }
  overview: { items: number; stocked: number; value: number; low: number; out: number; expiring: number; expiring_value: number }
  cost: { bought: number; used_in_services: number; used_other: number; sold_cost: number; written_off: number; count_short: number; count_found: number; consumed: number; counted: boolean | null }
  retail: { revenue: number; cost: number; margin_pct: number | null }
  trend: { wk: string; services: number; sold: number; used: number; written_off: number; bought: number }[]
  top_cost: (U & { cost: number; qty: number; uses: number })[]
  most_used: (U & { uses: number; qty: number })[]
  alerts: {
    low: (U & { qty: number; reorder: number; cover_days: number | null })[]
    out: (U & { last_out: string | null })[]
    expiring: (U & { qty: number; first_date: string; value: number })[]
    overstock: (U & { qty: number; cover_days: number; value: number })[]
  }
  performance: {
    fast: (U & { qty: number; daily: number; cover_days: number | null })[]
    slow: (U & { qty: number; cover_days: number; value: number })[]
    dead: (U & { qty: number; value: number; last_out: string | null })[]
    dead_value: number
    rising: (U & { qty: number; prev_qty: number; change_pct: number })[]
    extra_use: (U & { used_qty: number; service_qty: number; cost: number; pct_of_service: number | null })[]
    write_offs: (U & { damaged: number; count_short: number; total: number })[]
  }
  services: { id: string; name: string; price: number; unit_cost: number; products: number; pct_of_price: number | null; times: number; period_cost: number; lines: { name: string; qty: number; unit: string; cost: number }[] }[]
  services_without_recipe: number
}
type Preset = 'month' | 'last_month' | '30' | '90' | 'custom'

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
function range(p: Preset): [string, string] {
  const t = new Date()
  if (p === 'month') return [iso(new Date(t.getFullYear(), t.getMonth(), 1)), iso(t)]
  if (p === 'last_month') return [iso(new Date(t.getFullYear(), t.getMonth() - 1, 1)), iso(new Date(t.getFullYear(), t.getMonth(), 0))]
  const f = new Date(t); f.setDate(f.getDate() - (p === '90' ? 89 : 29))
  return [iso(f), iso(t)]
}
const n = (v: unknown) => Number(v) || 0
const qty = (q: number, u: U) => stockText(n(q), { unit: u.unit, purchase_unit: u.purchase_unit, per_purchase: u.per })

/** Recorded = straight from what was entered; Estimate = worked out from recent usage or service recipes. */
function Tag({ kind }: { kind: 'recorded' | 'estimate' }) {
  return kind === 'recorded'
    ? <span title="Straight from purchases, sales, service use and adjustments recorded in SnipForce" className="rounded-full bg-[#eef6f1] px-2 py-0.5 text-[11px] font-medium text-[#14532f]">Recorded</span>
    : <span title="Worked out from the last 90 days’ use or from service recipes — a guide, not a count" className="rounded-full bg-[#f1f0f7] px-2 py-0.5 text-[11px] font-medium text-[#3c3591]">Estimate</span>
}

function Card({ title, tag, icon: I, children, empty }: { title: string; tag?: 'recorded' | 'estimate'; icon?: React.ElementType; children: React.ReactNode; empty?: string | false }) {
  return (
    <section className="rounded-2xl bg-card p-4 shadow-sf-card ring-1 ring-[#e6e5ef] dark:ring-white/8">
      <header className="mb-2.5 flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-sm font-semibold text-gray-900">{I && <I className="size-4 text-[#8a80d9]" />} {title}</h3>
        {tag && <Tag kind={tag} />}
      </header>
      {empty ? <p className="py-3 text-[13px] text-gray-500">{empty}</p> : children}
    </section>
  )
}

function Rows({ rows }: { rows: { key: string; name: string; sub?: string; value: string; tone?: 'bad' | 'warn' }[] }) {
  return (
    <ul className="divide-y divide-[#f2f1f7] dark:divide-white/5">
      {rows.map((r) => (
        <li key={r.key} className="flex items-baseline justify-between gap-3 py-2 text-[13px]">
          <span className="min-w-0"><span className="font-medium text-gray-900">{r.name}</span>{r.sub && <span className="block text-[12px] text-gray-500">{r.sub}</span>}</span>
          <span className={`shrink-0 tabular-nums ${r.tone === 'bad' ? 'font-semibold text-[#b42318]' : r.tone === 'warn' ? 'text-[#9a4a12]' : 'text-gray-900'}`}>{r.value}</span>
        </li>
      ))}
    </ul>
  )
}

/** Weekly cost of stock used (services + sold + salon use), one bar per week, hover for the split. */
function TrendBars({ weeks, money }: { weeks: Insights['trend']; money: (v: number) => string }) {
  const [hover, setHover] = useState<number | null>(null)
  const vals = weeks.map((w) => n(w.services) + n(w.sold) + n(w.used))
  const max = Math.max(...vals, 1)
  if (!weeks.length || vals.every((v) => v === 0)) return <p className="py-6 text-center text-[13px] text-gray-500">No stock used in this period yet.</p>
  const h = hover !== null ? weeks[hover] : null
  return (
    <div>
      <div className="relative flex h-36 items-end gap-1.5 border-b border-[#e6e5ef] dark:border-white/10" role="img" aria-label={`Cost of stock used per week: ${weeks.map((w, i) => `week of ${w.wk} ${money(vals[i])}`).join(', ')}`}>
        {weeks.map((w, i) => (
          <button key={w.wk} type="button" className="group flex h-full flex-1 items-end focus-visible:outline-none" onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)} onFocus={() => setHover(i)} onBlur={() => setHover(null)}
            aria-label={`Week of ${w.wk}: ${money(vals[i])}`}>
            <span className={`w-full rounded-t-[4px] transition-colors ${hover === i ? 'bg-[#3c3591]' : 'bg-[#8a80d9]'}`} style={{ height: `${Math.max((vals[i] / max) * 100, vals[i] > 0 ? 2 : 0)}%` }} />
          </button>
        ))}
        {h && (
          <div className="pointer-events-none absolute -top-2 right-0 z-10 rounded-lg bg-[#1f1d4f] px-3 py-2 text-[12px] text-white shadow-lg">
            <p className="font-semibold">Week of {h.wk}</p>
            <p>Services {money(n(h.services))} · Sold {money(n(h.sold))}{n(h.used) ? ` · Salon use ${money(n(h.used))}` : ''}</p>
            {n(h.written_off) > 0 && <p>Written off {money(n(h.written_off))}</p>}
          </div>
        )}
      </div>
      <div className="mt-1 flex justify-between text-[11px] text-gray-400"><span>{weeks[0]?.wk}</span><span>{weeks[weeks.length - 1]?.wk}</span></div>
    </div>
  )
}

/** Inventory → Dashboard: where stock money goes, what needs attention, and product cost per service. */
export default function InsightsTab({ branchId, branches, formatAmount }: {
  branchId: string | null; branches: BranchLite[]; formatAmount: (n: number) => string
}) {
  const [preset, setPreset] = useState<Preset>('30')
  const [custom, setCustom] = useState<[string, string]>(() => range('30'))
  const [from, to] = preset === 'custom' ? custom : range(preset)
  const [data, setData] = useState<Insights | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const money = (v: number) => formatAmount(Math.round(n(v) * 100) / 100)

  useEffect(() => {
    if (!from || !to || to < from) return
    let live = true
    setLoading(true)
    createClient().rpc('inventory_insights', { p_from: from, p_to: to, p_branch: branchId || null }).then(({ data: d, error: e }) => {
      if (!live) return
      setLoading(false)
      if (e) {
        setError(/inventory_insights|could not find the function/i.test(e.message) ? 'The inventory dashboard needs the 22 Dec database update (20261222_limits_units_roles.sql).' : stockError(e.message))
        setData(null); return
      }
      setError(''); setData(d as Insights)
    })
    return () => { live = false }
  }, [from, to, branchId])

  const where = branchId ? branches.find((b) => b.id === branchId)?.name ?? '' : branches.length > 1 ? 'All locations' : ''

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <select value={preset} onChange={(e) => setPreset(e.target.value as Preset)} aria-label="Period" className={`${selectCls.replace('w-full ', '')} w-auto min-w-[150px]`}>
          <option value="30">Last 30 days</option><option value="90">Last 90 days</option><option value="month">This month</option><option value="last_month">Last month</option><option value="custom">Choose dates…</option>
        </select>
        {preset === 'custom' && (
          <>
            <Input type="date" value={custom[0]} max={custom[1]} onChange={(e) => setCustom([e.target.value, custom[1]])} className="w-auto" aria-label="From" />
            <Input type="date" value={custom[1]} min={custom[0]} onChange={(e) => setCustom([custom[0], e.target.value])} className="w-auto" aria-label="To" />
          </>
        )}
        <span className="text-sm text-gray-500">{from} to {to}{where ? ` · ${where}` : ''}</span>
        <span className="ml-auto flex items-center gap-1.5 text-[12px] text-gray-500"><Tag kind="recorded" /> from your records · <Tag kind="estimate" /> worked out</span>
      </div>

      {error ? <p className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">{error}</p>
        : loading && !data ? <div className="flex justify-center py-16"><Loader2 className="size-5 animate-spin text-gray-400" /></div>
        : data && (() => {
          const c = data.cost, p = data.performance, a = data.alerts
          const writeOffs = n(c.written_off) + n(c.count_short)
          return (
            <>
              {/* 2. where the money went */}
              <Card title="Where your stock money went" tag="recorded">
                <div className="grid gap-4 lg:grid-cols-[1fr_1.3fr]">
                  <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-[13px]">
                    <div><dt className="text-gray-500">Bought</dt><dd className="text-lg font-bold tabular-nums text-gray-900">{money(c.bought)}</dd></div>
                    <div><dt className="text-gray-500">Used in services</dt><dd className="text-lg font-bold tabular-nums text-gray-900">{money(c.used_in_services)}</dd></div>
                    <div><dt className="text-gray-500">Sold to clients (cost)</dt><dd className="text-lg font-bold tabular-nums text-gray-900">{money(c.sold_cost)}</dd>
                      {n(data.retail.revenue) > 0 && <dd className="text-[12px] text-gray-500">Sales {money(data.retail.revenue)} · margin {data.retail.margin_pct ?? 0}%</dd>}</div>
                    <div><dt className="text-gray-500">Used in salon (by hand)</dt><dd className="text-lg font-bold tabular-nums text-gray-900">{money(c.used_other)}</dd></div>
                    <div className="col-span-2 rounded-xl bg-[#fff6f6] p-2.5 dark:bg-white/5">
                      <dt className="text-gray-500">Written off</dt>
                      <dd className="text-lg font-bold tabular-nums text-[#b42318]">{money(writeOffs)}</dd>
                      <dd className="text-[12px] text-gray-500">{money(c.written_off)} damaged or expired{c.counted ? ` · ${money(c.count_short)} short in stock counts${n(c.count_found) ? `, ${money(c.count_found)} found` : ''}` : ' · no stock counts recorded in this period, so missing stock isn’t known'}</dd>
                    </div>
                  </dl>
                  <div>
                    <p className="mb-2 text-[12px] font-medium text-gray-500">Cost of stock used, per week</p>
                    <TrendBars weeks={data.trend} money={money} />
                  </div>
                </div>
              </Card>

              <div className="grid gap-4 lg:grid-cols-2">
                <Card title="Highest-cost products" tag="recorded" icon={TrendingUp} empty={!data.top_cost.length && 'No stock used in this period.'}>
                  <Rows rows={data.top_cost.map((r) => ({ key: r.id, name: r.name, sub: `${qty(r.qty, r)} used · ${r.uses} ${r.uses === 1 ? 'time' : 'times'}`, value: money(r.cost) }))} />
                </Card>
                <Card title="Used most often" tag="recorded" icon={Zap} empty={!data.most_used.length && 'Nothing used in this period.'}>
                  <Rows rows={data.most_used.map((r) => ({ key: r.id, name: r.name, sub: `${qty(r.qty, r)} in total`, value: `${r.uses}×` }))} />
                </Card>
              </div>

              {/* 3. needs attention */}
              <div className="grid gap-4 lg:grid-cols-2">
                <Card title="Reorder soon" tag="recorded" icon={AlertTriangle} empty={!a.low.length && !a.out.length && 'Everything is above its reorder level.'}>
                  <Rows rows={[
                    ...a.out.map((r) => ({ key: 'o' + r.id, name: r.name, sub: r.last_out ? `Last used ${r.last_out}` : undefined, value: 'Out of stock', tone: 'bad' as const })),
                    ...a.low.map((r) => ({ key: 'l' + r.id, name: r.name, sub: `Reorder at ${qty(r.reorder, r)}${r.cover_days != null ? ` · lasts about ${r.cover_days} days (estimate)` : ''}`, value: qty(r.qty, r), tone: 'warn' as const })),
                  ]} />
                </Card>
                <Card title="Expiring within 30 days" tag="recorded" icon={CalendarClock} empty={!a.expiring.length && 'No stock with an expiry date in the next 30 days.'}>
                  <Rows rows={a.expiring.map((r) => ({ key: r.id, name: r.name, sub: `${qty(r.qty, r)} · ${r.first_date < data.period.today ? 'expired' : 'expires'} ${r.first_date}`, value: money(r.value), tone: r.first_date < data.period.today ? 'bad' as const : 'warn' as const }))} />
                </Card>
              </div>

              {/* 4. how stock is moving */}
              <div className="grid gap-4 lg:grid-cols-3">
                <Card title="Fast-moving" tag="estimate" icon={TrendingUp} empty={!p.fast.length && 'Not enough use in the last 90 days to tell.'}>
                  <Rows rows={p.fast.map((r) => ({ key: r.id, name: r.name, sub: `${qty(r.qty, r)} left`, value: r.cover_days != null ? `~${r.cover_days} days` : '—', tone: r.cover_days != null && r.cover_days < 14 ? 'warn' as const : undefined }))} />
                </Card>
                <Card title="Slow-moving" tag="estimate" icon={TrendingDown} empty={!p.slow.length && 'No product has more than 3 months of stock at its current rate of use.'}>
                  <Rows rows={p.slow.map((r) => ({ key: r.id, name: r.name, sub: `Lasts ~${r.cover_days} days at the current rate`, value: money(r.value) }))} />
                </Card>
                <Card title="Dead stock" tag="recorded" icon={PackageX} empty={!p.dead.length && 'Everything in stock was used or sold in the last 90 days.'}>
                  {p.dead.length > 0 && <p className="-mt-1 mb-1 text-[12px] text-gray-500">In stock, not used or sold for 90 days · {money(p.dead_value)} tied up</p>}
                  <Rows rows={p.dead.map((r) => ({ key: r.id, name: r.name, sub: `${qty(r.qty, r)}${r.last_out ? ` · last used ${r.last_out}` : ' · never used'}`, value: money(r.value) }))} />
                </Card>
              </div>

              <div className="grid gap-4 lg:grid-cols-3">
                <Card title="Write-offs & count differences" tag="recorded" empty={!p.write_offs.length && 'Nothing written off in this period.'}>
                  <Rows rows={p.write_offs.map((r) => ({ key: r.id, name: r.name, sub: [n(r.damaged) && `${money(r.damaged)} damaged/expired`, n(r.count_short) && `${money(r.count_short)} short in counts`].filter(Boolean).join(' · '), value: money(r.total), tone: 'bad' as const }))} />
                </Card>
                <Card title="Extra use entered by hand" tag="recorded" empty={!p.extra_use.length && 'No unusual hand-entered use.'}>
                  <p className="-mt-1 mb-1 text-[12px] text-gray-500">On top of what services use automatically — check it isn’t wastage.</p>
                  <Rows rows={p.extra_use.map((r) => ({ key: r.id, name: r.name, sub: `${qty(r.used_qty, r)} by hand${n(r.service_qty) ? ` · ${qty(r.service_qty, r)} in services (${r.pct_of_service}%)` : ''}`, value: money(r.cost), tone: 'warn' as const }))} />
                </Card>
                <Card title="Use going up" tag="estimate" empty={!p.rising.length && 'No product is being used much faster than the period before.'}>
                  <p className="-mt-1 mb-1 text-[12px] text-gray-500">Used 50%+ more than the same length of time before — more clients, or overuse.</p>
                  <Rows rows={p.rising.map((r) => ({ key: r.id, name: r.name, sub: `${qty(r.qty, r)} vs ${qty(r.prev_qty, r)}`, value: `+${r.change_pct}%`, tone: 'warn' as const }))} />
                </Card>
              </div>

              {a.overstock.length > 0 && (
                <Card title="Possibly overstocked" tag="estimate">
                  <p className="-mt-1 mb-1 text-[12px] text-gray-500">More than 6 months of stock at the current rate of use — money you could keep in the bank.</p>
                  <Rows rows={a.overstock.map((r) => ({ key: r.id, name: r.name, sub: `${qty(r.qty, r)} · lasts ~${r.cover_days} days`, value: money(r.value) }))} />
                </Card>
              )}

              {/* 5. per service */}
              <Card title="Product cost per service" tag="estimate" empty={!data.services.length && 'Link products to services (Products → Edit → Used in services) to see what each service costs in products.'}>
                <p className="-mt-1 mb-2 text-[12px] text-gray-500">From each service’s recipe at today’s cost. “In this period” = recipe cost × times the service was done.</p>
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[560px] text-[13px]">
                    <thead className="text-left text-[12px] text-gray-500"><tr>
                      <th className="py-1.5 pr-3 font-medium">Service</th><th className="py-1.5 pr-3 text-right font-medium">Price</th><th className="py-1.5 pr-3 text-right font-medium">Products per service</th>
                      <th className="py-1.5 pr-3 text-right font-medium">% of price</th><th className="py-1.5 pr-3 text-right font-medium">Times</th><th className="py-1.5 text-right font-medium">In this period</th>
                    </tr></thead>
                    <tbody className="divide-y divide-[#f2f1f7] dark:divide-white/5">
                      {data.services.map((s) => (
                        <tr key={s.id} className="align-top">
                          <td className="py-2 pr-3"><span className="font-medium text-gray-900">{s.name}</span>
                            <span className="block text-[12px] text-gray-500">{s.lines.slice(0, 3).map((l) => `${qtyText(n(l.qty))} ${l.unit} ${l.name}`).join(' · ')}{s.lines.length > 3 ? ` +${s.lines.length - 3}` : ''}</span></td>
                          <td className="py-2 pr-3 text-right tabular-nums text-gray-600">{money(s.price)}</td>
                          <td className="py-2 pr-3 text-right font-medium tabular-nums text-gray-900">{money(s.unit_cost)}</td>
                          <td className={`py-2 pr-3 text-right tabular-nums ${n(s.pct_of_price) >= 25 ? 'font-semibold text-[#9a4a12]' : 'text-gray-600'}`}>{s.pct_of_price != null ? `${s.pct_of_price}%` : '—'}</td>
                          <td className="py-2 pr-3 text-right tabular-nums text-gray-600">{s.times}</td>
                          <td className="py-2 text-right tabular-nums text-gray-900">{money(s.period_cost)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {data.services_without_recipe > 0 && <p className="mt-2 text-[12px] text-gray-500">{data.services_without_recipe} {data.services_without_recipe === 1 ? 'service has' : 'services have'} no products linked, so {data.services_without_recipe === 1 ? 'it isn’t' : 'they aren’t'} counted here.</p>}
              </Card>
            </>
          )
        })()}
    </div>
  )
}
