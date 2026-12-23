/**
 * Business insights: plain-language findings computed only from the salon's own numbers
 * (sales_report / pnl_report for this period and the one before, plus insights_facts).
 * Every insight states the figures it is based on; a rule stays silent when there isn't enough data.
 * Pure — no database — so it is unit-tested.
 */

export type InsightKind = 'good' | 'attention' | 'money' | 'growth'

export type Insight = {
  id: string
  kind: InsightKind
  /** higher = more important; used to pick the top priorities */
  score: number
  title: string
  detail: string
  action?: { label: string; href: string }
}

type Pnl = {
  revenue: number
  sales: { sales: number; gross: number; discounts: number; refunds: number; refunded_amount: number; services: number; products: number; with_products?: number
    by_service?: { id: string; name: string; qty: number; amount: number }[]; by_product?: { name: string; qty: number; amount: number; cost: number }[] }
  cogs: { total: number }
  gross_profit: number
  expenses: { category: string; amount: number; n: number }[]
  expenses_total: number
  payroll: number
  net_profit: number
  writeoffs: number
  stock_purchases: number
  stock_purchase_expenses?: number
  pending_expenses: number
}

export type Facts = {
  appointments: { total: number; completed: number; cancelled: number; no_show: number; online: number }
  weekday_8w: { dow: number; n: number }[]
  open_weekdays: number[]
  clients: { unique: number; new: number; lapsed: number }
  staff: { id: string; name: string; revenue: number; sales: number; completed: number; lost: number }[]
  service_costs: { id: string; name: string; price: number; product_cost: number }[]
  inventory: { items: number; value: number; low: { name: string; quantity: number; reorder_level: number; unit: string | null }[]
    frequent: { name: string; receipts: number; spent: number }[]; idle: { name: string; value: number }[] }
  memberships_expiring: number
}

export type InsightInput = {
  current: Pnl
  previous: Pnl | null
  facts: Facts
  money: (n: number) => string
}

export type InsightReport = {
  enoughData: boolean
  insights: Insight[]
  priorities: Insight[]
  byKind: Record<InsightKind, Insight[]>
}

const DAY = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const pct = (a: number, b: number) => (b ? Math.round((a / b) * 100) : 0)
const n = (v: unknown) => Number(v) || 0
const plural = (k: number, w: string) => `${k} ${w}${k === 1 ? '' : 's'}`

const CATEGORY: Record<string, string> = {
  rent: 'Rent', utilities: 'Utilities', salon_materials: 'Salon supplies', marketing: 'Marketing', staff_refreshments: 'Staff refreshments',
  miscellaneous: 'Miscellaneous', maintenance: 'Repairs & maintenance', inventory: 'Stock purchases',
}

export function buildInsights({ current: c, previous: p, facts: f, money }: InsightInput): InsightReport {
  const out: Insight[] = []
  const add = (i: Insight) => out.push(i)
  const sales = n(c.sales?.sales)
  const revenue = n(c.revenue)
  const avgTicket = sales > 0 ? revenue / sales : 0
  const appts = f.appointments ?? { total: 0, completed: 0, cancelled: 0, no_show: 0, online: 0 }
  const enoughData = sales >= 5 || n(appts.total) >= 5

  if (!enoughData) {
    const r: InsightReport = { enoughData, insights: [], priorities: [], byKind: { good: [], attention: [], money: [], growth: [] } }
    return r
  }

  // ── Revenue trend ────────────────────────────────────────────
  if (p && n(p.revenue) > 0) {
    const change = pct(revenue - n(p.revenue), n(p.revenue))
    if (change >= 10) add({ id: 'revenue-up', kind: 'good', score: 60 + Math.min(change, 40), title: `Revenue is up ${change}%`,
      detail: `${money(revenue)} this period vs ${money(n(p.revenue))} the period before.` })
    else if (change <= -10) add({ id: 'revenue-down', kind: 'attention', score: 70 + Math.min(-change, 20), title: `Revenue is down ${-change}%`,
      detail: `${money(revenue)} this period vs ${money(n(p.revenue))} the period before.${sales < n(p.sales?.sales) ? ` You made ${plural(n(p.sales?.sales) - sales, 'fewer sale')}.` : ' Sales count held up, so the average bill dropped.'}`,
      action: { label: 'See sales by service', href: '/reports?r=sales_by_service' } })
  }

  // ── Profit ───────────────────────────────────────────────────
  if (revenue > 0) {
    const margin = pct(n(c.net_profit), revenue)
    if (n(c.net_profit) < 0) add({ id: 'loss', kind: 'money', score: 95, title: `You made a loss of ${money(-n(c.net_profit))}`,
      detail: `Costs (products ${money(n(c.cogs?.total))}, expenses ${money(n(c.expenses_total))}, payroll ${money(n(c.payroll))}) were more than revenue of ${money(revenue)}.`,
      action: { label: 'Open profit & loss', href: '/reports?r=pnl' } })
    else if (margin >= 20) add({ id: 'margin-good', kind: 'good', score: 50 + Math.min(margin, 30), title: `Healthy ${margin}% profit margin`,
      detail: `You kept ${money(n(c.net_profit))} of ${money(revenue)} after product costs, expenses and payroll.` })
    else if (margin < 10) add({ id: 'margin-thin', kind: 'attention', score: 65, title: `Thin profit margin (${margin}%)`,
      detail: `Only ${money(n(c.net_profit))} left from ${money(revenue)} in revenue. Look at your biggest costs and your prices.`,
      action: { label: 'Open profit & loss', href: '/reports?r=pnl' } })
  }

  // ── Costs growing faster than revenue ────────────────────────
  if (p && n(p.revenue) > 0) {
    const costNow = n(c.expenses_total) + n(c.payroll), costBefore = n(p.expenses_total) + n(p.payroll)
    if (costBefore > 0) {
      const costChange = pct(costNow - costBefore, costBefore), revChange = pct(revenue - n(p.revenue), n(p.revenue))
      if (costChange >= 15 && costChange - revChange >= 10) add({ id: 'costs-rising', kind: 'money', score: 72, title: `Running costs up ${costChange}%`,
        detail: `Expenses and payroll went from ${money(costBefore)} to ${money(costNow)}, while revenue changed ${revChange >= 0 ? '+' : ''}${revChange}%.`,
        action: { label: 'Review expenses', href: '/expenses' } })
    }
  }

  // ── Biggest expense ──────────────────────────────────────────
  const topExp = [...(c.expenses ?? [])].sort((a, b) => n(b.amount) - n(a.amount))[0]
  if (topExp && revenue > 0 && pct(n(topExp.amount), revenue) >= 25 && topExp.category !== 'rent')
    add({ id: 'top-expense', kind: 'money', score: 55, title: `${CATEGORY[topExp.category] ?? topExp.category} takes ${pct(n(topExp.amount), revenue)}% of revenue`,
      detail: `${money(n(topExp.amount))} across ${plural(n(topExp.n), 'expense')} this period.`, action: { label: 'Review expenses', href: '/expenses' } })

  // ── Discounts ────────────────────────────────────────────────
  const gross = n(c.sales?.gross), disc = n(c.sales?.discounts)
  if (gross > 0 && pct(disc, gross) >= 10)
    add({ id: 'discounts', kind: 'money', score: 58, title: `Discounts gave away ${money(disc)}`,
      detail: `That's ${pct(disc, gross)}% of your sales before discounts. Check whether these discounts are bringing clients back.` })

  // ── Refunds ──────────────────────────────────────────────────
  if (n(c.sales?.refunds) >= 2 && revenue > 0 && pct(n(c.sales?.refunded_amount), revenue) >= 5)
    add({ id: 'refunds', kind: 'attention', score: 50, title: `${plural(n(c.sales?.refunds), 'refund')} (${money(n(c.sales?.refunded_amount))})`,
      detail: 'Refunds are above 5% of revenue — worth checking what caused them.', action: { label: 'See sales', href: '/reports?r=sales_by_service' } })

  // ── No-shows and cancellations ───────────────────────────────
  const lost = n(appts.cancelled) + n(appts.no_show)
  if (n(appts.total) >= 10 && pct(lost, n(appts.total)) >= 10) {
    const est = avgTicket > 0 ? ` At your average bill of ${money(avgTicket)}, that's roughly ${money(avgTicket * lost)} in missed sales.` : ''
    add({ id: 'no-shows', kind: 'money', score: 80, title: `${pct(lost, n(appts.total))}% of appointments were lost`,
      detail: `${plural(n(appts.no_show), 'no-show')} and ${plural(n(appts.cancelled), 'cancellation')} out of ${n(appts.total)} appointments.${est} Reminders and a booking deposit help.`,
      action: { label: 'Reminder & booking settings', href: '/settings/booking' } })
  }

  // ── Online booking share ─────────────────────────────────────
  if (n(appts.total) >= 10) {
    const share = pct(n(appts.online), n(appts.total))
    if (share < 20) add({ id: 'online-low', kind: 'growth', score: 45, title: `Only ${share}% of bookings came online`,
      detail: 'Clients who can book themselves at any hour book more often. Add your booking link to Instagram, Google and WhatsApp.',
      action: { label: 'Get your booking link', href: '/settings/booking' } })
    else if (share >= 40) add({ id: 'online-good', kind: 'good', score: 40, title: `${share}% of bookings came online`, detail: 'Clients are booking themselves — less time on the phone for your team.' })
  }

  // ── Clients: retention & win-back ────────────────────────────
  const cl = f.clients ?? { unique: 0, new: 0, lapsed: 0 }
  if (n(cl.unique) >= 10) {
    const returning = n(cl.unique) - n(cl.new)
    const retShare = pct(returning, n(cl.unique))
    if (retShare >= 60) add({ id: 'retention-good', kind: 'good', score: 55, title: `${retShare}% of clients were returning`, detail: `${returning} of ${n(cl.unique)} clients this period had visited before.` })
    else if (retShare < 40 && n(cl.new) > 0) add({ id: 'retention-low', kind: 'attention', score: 62, title: `Only ${retShare}% of clients came back`,
      detail: `${n(cl.new)} of ${n(cl.unique)} clients were new. Rebooking before clients leave and a loyalty reward keep them coming back.`,
      action: { label: 'Loyalty & memberships', href: '/memberships' } })
    if (n(cl.new) >= 5 && retShare >= 40) add({ id: 'new-clients', kind: 'good', score: 42, title: `${plural(n(cl.new), 'new client')}`, detail: `First visits this period, out of ${n(cl.unique)} clients in total.` })
  }
  if (n(cl.lapsed) >= 5) add({ id: 'lapsed', kind: 'growth', score: 68, title: `${plural(n(cl.lapsed), 'client')} haven't been back in 2–6 months`,
    detail: `${avgTicket > 0 ? `Each visit averages ${money(avgTicket)}. ` : ''}A short "we miss you" message with a small offer is the cheapest way to bring them back.`,
    action: { label: 'Find them in Clients', href: '/clients' } })

  // ── Staff ────────────────────────────────────────────────────
  const staff = (f.staff ?? []).filter((s) => n(s.revenue) > 0 || n(s.completed) > 0 || n(s.lost) > 0)
  const staffRev = staff.reduce((a, s) => a + n(s.revenue), 0)
  if (staff.length >= 2 && staffRev > 0) {
    const top = [...staff].sort((a, b) => n(b.revenue) - n(a.revenue))[0]
    add({ id: 'top-staff', kind: 'good', score: 38, title: `${top.name} brought in the most`, detail: `${money(n(top.revenue))} from ${plural(n(top.sales), 'sale')} — ${pct(n(top.revenue), staffRev)}% of team service revenue.`,
      action: { label: 'Team performance', href: '/staff/performance' } })
    if (staff.length >= 3 && pct(n(top.revenue), staffRev) >= 50) add({ id: 'staff-concentration', kind: 'attention', score: 48, title: `Half your revenue depends on ${top.name}`,
      detail: 'If they are away or leave, sales drop sharply. Help the rest of the team build their own regular clients.' })
  }
  for (const s of f.staff ?? []) {
    const total = n(s.completed) + n(s.lost)
    if (total >= 8 && pct(n(s.lost), total) >= 25) add({ id: `staff-lost-${s.id}`, kind: 'attention', score: 52, title: `${s.name}: ${pct(n(s.lost), total)}% of appointments lost`,
      detail: `${n(s.lost)} cancelled or no-show out of ${total} appointments.`, action: { label: 'Team performance', href: '/staff/performance' } })
  }

  // ── Services: product cost vs price ──────────────────────────
  for (const s of f.service_costs ?? []) {
    if (n(s.price) > 0 && n(s.product_cost) > 0 && pct(n(s.product_cost), n(s.price)) >= 30)
      add({ id: `svc-cost-${s.id}`, kind: 'money', score: 60, title: `${s.name}: products cost ${pct(n(s.product_cost), n(s.price))}% of the price`,
        detail: `${money(n(s.product_cost))} of products in a ${money(n(s.price))} service. Consider a price review or a cheaper product.`,
        action: { label: 'Edit service', href: '/services' } })
  }
  const bySvc = c.sales?.by_service ?? []
  const svcTotal = bySvc.reduce((a, s) => a + n(s.amount), 0)
  if (bySvc.length >= 2 && svcTotal > 0) {
    const top = bySvc[0]
    add({ id: 'top-service', kind: 'good', score: 35, title: `${top.name} is your best seller`, detail: `${money(n(top.amount))} from ${plural(n(top.qty), 'booking')} (${pct(n(top.amount), svcTotal)}% of service sales).` })
  }

  // ── Retail ───────────────────────────────────────────────────
  if (sales >= 20 && n(f.inventory?.items) > 0 && c.sales?.with_products !== undefined) {
    const attach = pct(n(c.sales.with_products), sales)
    if (attach < 15) add({ id: 'retail-low', kind: 'growth', score: 50, title: `Only ${attach}% of sales included a product`,
      detail: `${n(c.sales.with_products)} of ${sales} sales. Recommending the product used in the service is an easy add-on.`, action: { label: 'Inventory', href: '/inventory' } })
  }

  // ── Inventory ────────────────────────────────────────────────
  const inv = f.inventory
  if (inv) {
    if ((inv.low ?? []).length) add({ id: 'low-stock', kind: 'attention', score: 66, title: `${plural(inv.low.length, 'product')} at or below reorder level`,
      detail: inv.low.slice(0, 4).map((i) => `${i.name} (${n(i.quantity)}${i.unit ? ` ${i.unit}` : ''} left)`).join(', ') + (inv.low.length > 4 ? '…' : ''),
      action: { label: 'Reorder stock', href: '/inventory' } })
    const idleValue = (inv.idle ?? []).reduce((a, i) => a + n(i.value), 0)
    if (idleValue > 0 && (inv.idle ?? []).length) add({ id: 'idle-stock', kind: 'money', score: 46, title: `${money(idleValue)} of stock hasn't moved in 60 days`,
      detail: `${inv.idle.slice(0, 3).map((i) => i.name).join(', ')}${inv.idle.length > 3 ? ` and ${inv.idle.length - 3} more` : ''}. Sell it, use it, or stop reordering it.`,
      action: { label: 'Inventory', href: '/inventory' } })
    for (const fr of (inv.frequent ?? []).slice(0, 2)) add({ id: `frequent-${fr.name}`, kind: 'growth', score: 30, title: `${fr.name} was restocked ${fr.receipts} times in 60 days`,
      detail: `${money(n(fr.spent))} spent. Buying in larger amounts may get a better price from your supplier.` })
  }

  // ── Quiet weekdays ───────────────────────────────────────────
  const open = (f.open_weekdays ?? []).length ? f.open_weekdays : [1, 2, 3, 4, 5, 6]
  const counts = open.map((d) => ({ d, n: n((f.weekday_8w ?? []).find((w) => w.dow === d)?.n) }))
  const total8 = counts.reduce((a, x) => a + x.n, 0)
  if (total8 >= 30 && counts.length >= 3) {
    const avg = total8 / counts.length
    const quiet = counts.filter((x) => x.n < avg * 0.5).sort((a, b) => a.n - b.n)
    if (quiet.length) add({ id: 'quiet-days', kind: 'growth', score: 44, title: `${quiet.map((q) => DAY[q.d]).join(' and ')} ${quiet.length === 1 ? 'is' : 'are'} your quietest`,
      detail: `${quiet.map((q) => `${DAY[q.d]}: ${q.n}`).join(', ')} appointments over 8 weeks, vs about ${Math.round(avg)} on an average open day. A weekday offer can fill these chairs.` })
  }

  // ── Memberships ──────────────────────────────────────────────
  if (n(f.memberships_expiring) > 0) add({ id: 'memberships', kind: 'growth', score: 40, title: `${plural(n(f.memberships_expiring), 'membership')} expiring in the next 30 days`,
    detail: 'Remind these clients to renew before it lapses.', action: { label: 'Memberships', href: '/memberships' } })

  // ── Bookkeeping ──────────────────────────────────────────────
  if (n(c.pending_expenses) > 0) add({ id: 'pending-expenses', kind: 'attention', score: 34, title: `${plural(n(c.pending_expenses), 'expense')} waiting for approval`,
    detail: 'Unapproved expenses are left out of profit until approved.', action: { label: 'Review expenses', href: '/expenses' } })
  if (n(c.stock_purchase_expenses) > 0 && n(c.stock_purchases) === 0) add({ id: 'stock-not-received', kind: 'attention', score: 36,
    title: 'Stock bought, but not added to inventory', detail: `${money(n(c.stock_purchase_expenses))} recorded as stock purchases this period, but no stock was received in Inventory, so it isn't counted as cost yet.`,
    action: { label: 'Receive stock', href: '/inventory' } })

  out.sort((a, b) => b.score - a.score)
  const byKind: InsightReport['byKind'] = { good: [], attention: [], money: [], growth: [] }
  for (const i of out) byKind[i.kind].push(i)
  const priorities = out.filter((i) => i.kind !== 'good' && i.action).slice(0, 3)
  return { enoughData, insights: out, priorities, byKind }
}
