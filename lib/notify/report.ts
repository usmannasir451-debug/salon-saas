/**
 * Daily, weekly and monthly business report emails, built from report_data() (pnl_report,
 * insights_facts and stock figures for the period and the one before). Recommendations
 * come from the same insights engine the app uses. Pure — no database, no server imports.
 */
import { buildInsights, type Facts } from '../insights'
import { emailLayout, escapeHtml } from '../email-layout'
import { methodWords } from '../checkout/split'

export type ReportKind = 'daily' | 'weekly' | 'monthly'
export const REPORT_SECTIONS = ['sales', 'appointments', 'services', 'staff', 'products', 'expenses', 'clients', 'inventory', 'recommendations'] as const
export type ReportSection = (typeof REPORT_SECTIONS)[number]

type Num = number | string | null | undefined
type SalesPart = {
  total?: Num; sales?: Num; tips?: Num; discounts?: Num; refunds?: Num; refunded_amount?: Num; services?: Num; products?: Num
  by_method?: { method: string; amount: Num; n: Num }[]
  by_service?: { name: string; qty: Num; amount: Num }[]
  by_product?: { name: string; qty: Num; amount: Num }[]
}
type Pnl = {
  revenue?: Num; sales?: SalesPart; cogs?: { total?: Num }; gross_profit?: Num; expenses?: { category: string; amount: Num }[]
  expenses_total?: Num; payroll?: Num; net_profit?: Num
}
export type ReportData = {
  from: string; to: string; days: number
  current: Pnl; previous: Pnl | null
  facts: Facts; previous_facts?: Facts | null
  next_day_bookings?: Num
  expenses?: { category: string; amount: Num; description: string | null }[]
  stock?: { low: { item: string; unit: string | null; quantity: Num; branch: string | null }[]; out: { item: string; branch: string | null }[]; value: Num }
  expiring?: { item: string; unit: string | null; quantity: Num; expiry_date: string; branch: string | null }[]
  purchases?: Num
}
export type ReportContext = {
  salonName: string; logo?: string | null; currency: string; locale?: string; appUrl: string
  sections?: readonly string[]; unsubscribeUrl?: string | null; today?: string
}

const n = (v: Num) => Number(v) || 0
const r2 = (v: number) => Math.round(v * 100) / 100

export function money(v: number, currency: string, locale = 'en-US') {
  try { return new Intl.NumberFormat(locale, { style: 'currency', currency, currencyDisplay: 'narrowSymbol' }).format(v) }
  catch { return `${currency} ${v.toFixed(2)}` }
}

/** "+12% vs last week" style change; null when there's nothing to compare with. */
export function change(cur: number, prev: number | null | undefined): { pct: number; text: string; up: boolean } | null {
  if (prev == null || !Number.isFinite(prev) || prev === 0) return null
  const pct = Math.round(((cur - prev) / Math.abs(prev)) * 100)
  return { pct, up: pct >= 0, text: `${pct >= 0 ? '+' : ''}${pct}%` }
}

const PERIOD_WORD: Record<ReportKind, string> = { daily: 'the day before', weekly: 'last week', monthly: 'last month' }
const PREV_WORD: Record<ReportKind, string> = { daily: 'vs the day before', weekly: 'vs the week before', monthly: 'vs the month before' }

function fmtDate(d: string, locale: string, opts: Intl.DateTimeFormatOptions) {
  return new Date(d + 'T00:00:00Z').toLocaleDateString(locale, { timeZone: 'UTC', ...opts })
}

export function periodLabel(kind: ReportKind, from: string, to: string, locale = 'en-US') {
  if (kind === 'daily') return fmtDate(from, locale, { weekday: 'long', day: 'numeric', month: 'long' })
  if (kind === 'monthly') return fmtDate(from, locale, { month: 'long', year: 'numeric' })
  return `${fmtDate(from, locale, { day: 'numeric', month: 'short' })} – ${fmtDate(to, locale, { day: 'numeric', month: 'short', year: 'numeric' })}`
}

// ─── small HTML pieces (inline styles: email clients ignore <style>) ────────
const H2 = (t: string) => `<h2 style="margin:26px 0 10px;font-size:15px;color:#17163a">${escapeHtml(t)}</h2>`
const P = (t: string) => `<p style="margin:0 0 8px;font-size:14px;line-height:1.5;color:#3f3d63">${t}</p>`
function tiles(items: { label: string; value: string; delta?: ReturnType<typeof change> }[]) {
  const cells = items.map((i) => `<td style="padding:12px 14px;background:#f6f5fb;border-radius:12px;vertical-align:top">
    <div style="font-size:12px;color:#6c6b86">${escapeHtml(i.label)}</div>
    <div style="font-size:20px;font-weight:700;color:#17163a;margin-top:2px">${escapeHtml(i.value)}</div>
    ${i.delta ? `<div style="font-size:12px;margin-top:2px;color:${i.delta.up ? '#157f5d' : '#b42318'}">${escapeHtml(i.delta.text)}</div>` : ''}</td>`)
  const rows: string[] = []
  for (let k = 0; k < cells.length; k += 2) rows.push(`<tr>${cells[k]}<td style="width:8px"></td>${cells[k + 1] ?? '<td></td>'}</tr><tr><td style="height:8px"></td></tr>`)
  return `<table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:separate">${rows.join('')}</table>`
}
function rowsTable(head: string[], rows: string[][], alignRightFrom = 1) {
  const th = head.map((h, i) => `<th style="text-align:${i >= alignRightFrom ? 'right' : 'left'};font-size:12px;color:#6c6b86;font-weight:600;padding:6px 0;border-bottom:1px solid #efeef5">${escapeHtml(h)}</th>`).join('')
  const tr = rows.map((r) => `<tr>${r.map((c, i) => `<td style="text-align:${i >= alignRightFrom ? 'right' : 'left'};font-size:14px;color:#17163a;padding:6px 0;border-bottom:1px solid #f4f3f9">${escapeHtml(c)}</td>`).join('')}</tr>`).join('')
  return `<table width="100%" cellpadding="0" cellspacing="0">${th ? `<tr>${th}</tr>` : ''}${tr}</table>`
}
const bullets = (items: string[]) => `<ul style="margin:0 0 8px;padding-left:18px;font-size:14px;line-height:1.55;color:#3f3d63">${items.map((i) => `<li style="margin:2px 0">${i}</li>`).join('')}</ul>`
const button = (href: string, label: string) => `<p style="margin:22px 0 0"><a href="${escapeHtml(href)}" style="display:inline-block;background:#1f1d4f;color:#fff;text-decoration:none;font-weight:600;font-size:14px;padding:10px 18px;border-radius:10px">${escapeHtml(label)}</a></p>`

export function footerLinks(ctx: Pick<ReportContext, 'appUrl' | 'unsubscribeUrl'>) {
  return `<p style="margin:24px 0 0;font-size:12px;color:#6c6b86">Choose which emails you get in <a href="${escapeHtml(ctx.appUrl)}/settings/notifications" style="color:#3c3591">Settings → Notifications</a>.${ctx.unsubscribeUrl ? ` <a href="${escapeHtml(ctx.unsubscribeUrl)}" style="color:#6c6b86">Stop these emails to this address</a>.` : ''}</p>`
}

/** Build one report email. Sections the salon turned off are left out; empty sections stay silent. */
export function buildReportEmail(kind: ReportKind, d: ReportData, ctx: ReportContext): { subject: string; html: string; text: string } {
  const locale = ctx.locale ?? 'en-US'
  const m = (v: number) => money(r2(v), ctx.currency, locale)
  const on = (s: ReportSection) => !ctx.sections || ctx.sections.includes(s)
  const c = d.current ?? {}, p = d.previous ?? null
  const cs = c.sales ?? {}, ps = p?.sales ?? null
  const revenue = n(c.revenue ?? cs.total), prevRevenue = p ? n(p.revenue ?? ps?.total) : null
  const nSales = n(cs.sales), prevSales = ps ? n(ps.sales) : null
  const avg = nSales ? revenue / nSales : 0
  const f = d.facts
  const appts = f?.appointments
  const label = periodLabel(kind, d.from, d.to, locale)
  const textLines: string[] = [`${ctx.salonName} — ${label}`]
  const parts: string[] = []

  // headline
  const head = revenue > 0
    ? `${escapeHtml(ctx.salonName)} took <strong>${escapeHtml(m(revenue))}</strong> from ${nSales} ${nSales === 1 ? 'sale' : 'sales'}${change(revenue, prevRevenue) ? ` (${escapeHtml(change(revenue, prevRevenue)!.text)} ${PREV_WORD[kind]})` : ''}.`
    : `No sales were recorded ${PERIOD_WORD[kind]}.`
  parts.push(P(head))
  textLines.push(head.replace(/<[^>]+>/g, ''))

  if (on('sales') && nSales === 0 && kind === 'daily') {
    parts.push(P(`${n(d.next_day_bookings)} ${n(d.next_day_bookings) === 1 ? 'appointment is' : 'appointments are'} booked for today.`))
  } else if (on('sales')) {
    const t = [
      { label: 'Revenue', value: m(revenue), delta: change(revenue, prevRevenue) },
      { label: 'Sales', value: String(nSales), delta: change(nSales, prevSales) },
      { label: 'Average sale', value: m(avg), delta: prevSales ? change(avg, prevRevenue! / prevSales) : null },
      { label: kind === 'daily' ? 'Booked for today' : 'Tips', value: kind === 'daily' ? String(n(d.next_day_bookings)) : m(n(cs.tips)) },
    ]
    parts.push(H2('Sales'), tiles(t))
    const extra: string[] = []
    if ((cs.by_method ?? []).length) extra.push('Paid by ' + (cs.by_method ?? []).map((x) => `${escapeHtml(methodWords(x.method))} ${escapeHtml(m(n(x.amount)))}`).join(' · '))
    if (n(cs.discounts) > 0) extra.push(`Discounts given ${escapeHtml(m(n(cs.discounts)))}`)
    if (n(cs.refunds) > 0) extra.push(`${n(cs.refunds)} ${n(cs.refunds) === 1 ? 'refund' : 'refunds'} (${escapeHtml(m(n(cs.refunded_amount)))})`)
    if (kind === 'daily' && n(cs.tips) > 0) extra.push(`Tips ${escapeHtml(m(n(cs.tips)))}`)
    if (extra.length) parts.push(P(extra.join('<br>')))
    textLines.push(`Revenue ${m(revenue)} · ${nSales} sales · average ${m(avg)}`)
  }

  if (on('appointments') && appts && appts.total > 0) {
    const pf = d.previous_facts?.appointments
    parts.push(H2('Appointments'), tiles([
      { label: 'Booked', value: String(appts.total), delta: pf ? change(appts.total, pf.total) : null },
      { label: 'Completed', value: String(appts.completed) },
      { label: 'Cancelled', value: String(appts.cancelled) },
      { label: 'No-shows', value: String(appts.no_show) },
    ]))
    if (appts.online > 0) parts.push(P(`${appts.online} booked online.`))
    textLines.push(`Appointments: ${appts.total} booked, ${appts.completed} completed, ${appts.cancelled} cancelled, ${appts.no_show} no-shows`)
  }

  const svc = (cs.by_service ?? []).filter((x) => n(x.amount) > 0).sort((a, b) => n(b.amount) - n(a.amount)).slice(0, 5)
  if (on('services') && svc.length) {
    parts.push(H2('Top services'), rowsTable(['Service', 'Done', 'Revenue'], svc.map((x) => [x.name, String(n(x.qty)), m(n(x.amount))])))
    textLines.push('Top services: ' + svc.map((x) => `${x.name} ${m(n(x.amount))}`).join(', '))
  }

  const staff = (f?.staff ?? []).filter((x) => n(x.revenue) > 0).sort((a, b) => n(b.revenue) - n(a.revenue)).slice(0, 5)
  if (on('staff') && staff.length) {
    parts.push(H2('Team'), rowsTable(['Staff', 'Sales', 'Revenue'], staff.map((x) => [x.name, String(n(x.sales)), m(n(x.revenue))])))
    textLines.push('Top staff: ' + staff.map((x) => `${x.name} ${m(n(x.revenue))}`).join(', '))
  }

  const prod = (cs.by_product ?? []).filter((x) => n(x.amount) > 0).sort((a, b) => n(b.amount) - n(a.amount)).slice(0, 5)
  if (on('products') && prod.length) {
    parts.push(H2('Products sold'), rowsTable(['Product', 'Sold', 'Revenue'], prod.map((x) => [x.name, String(n(x.qty)), m(n(x.amount))])))
    textLines.push(`Product sales ${m(n(cs.products))}`)
  }

  if (on('expenses')) {
    const expTotal = n(c.expenses_total)
    if (kind === 'monthly' || kind === 'weekly') {
      const gross = n(c.gross_profit), net = n(c.net_profit), margin = revenue ? Math.round((net / revenue) * 100) : 0
      if (revenue > 0 || expTotal > 0) {
        parts.push(H2('Profit'), tiles([
          { label: 'Gross profit', value: m(gross), delta: p ? change(gross, n(p.gross_profit)) : null },
          { label: 'Expenses', value: m(expTotal + n(c.payroll)), delta: p ? change(expTotal + n(c.payroll), n(p.expenses_total) + n(p.payroll)) : null },
          { label: 'Net profit', value: m(net), delta: p ? change(net, n(p.net_profit)) : null },
          { label: 'Net margin', value: `${margin}%` },
        ]))
        textLines.push(`Net profit ${m(net)} (${margin}% margin)`)
      }
    } else if ((d.expenses ?? []).length) {
      parts.push(H2('Expenses'), rowsTable(['Expense', 'Amount'], (d.expenses ?? []).slice(0, 5).map((e) => [e.description || e.category.replace(/_/g, ' '), m(n(e.amount))])))
      textLines.push(`Expenses ${m(expTotal)}`)
    }
  }

  if (on('clients') && kind !== 'daily' && f?.clients) {
    const pc = d.previous_facts?.clients
    parts.push(H2('Clients'), tiles([
      { label: 'Clients served', value: String(f.clients.unique), delta: pc ? change(f.clients.unique, pc.unique) : null },
      { label: 'New clients', value: String(f.clients.new), delta: pc ? change(f.clients.new, pc.new) : null },
    ]))
    if (f.clients.lapsed > 0) parts.push(P(`${f.clients.lapsed} regular ${f.clients.lapsed === 1 ? 'client hasn’t' : 'clients haven’t'} been back in a while — a quick message can bring them in.`))
    textLines.push(`Clients: ${f.clients.unique} served, ${f.clients.new} new`)
  }

  if (on('inventory')) {
    const low = d.stock?.low ?? [], out = d.stock?.out ?? [], exp = d.expiring ?? []
    const items: string[] = []
    if (out.length) items.push(`<strong>Out of stock:</strong> ${out.slice(0, 6).map((x) => escapeHtml(x.item + (x.branch ? ` (${x.branch})` : ''))).join(', ')}${out.length > 6 ? ` and ${out.length - 6} more` : ''}`)
    if (low.length) items.push(`<strong>Running low:</strong> ${low.slice(0, 6).map((x) => escapeHtml(`${x.item} ${n(x.quantity)}${x.unit ? ' ' + x.unit : ''}${x.branch ? ` (${x.branch})` : ''}`)).join(', ')}${low.length > 6 ? ` and ${low.length - 6} more` : ''}`)
    if (exp.length) items.push(`<strong>Expiring within 30 days:</strong> ${exp.slice(0, 5).map((x) => escapeHtml(`${x.item} (${x.expiry_date})`)).join(', ')}`)
    if (kind !== 'daily' && n(d.purchases) > 0) items.push(`Stock bought: ${escapeHtml(m(n(d.purchases)))}`)
    if (kind !== 'daily' && n(d.stock?.value) > 0) items.push(`Stock on hand: ${escapeHtml(m(n(d.stock?.value)))} at cost`)
    if (items.length) {
      parts.push(H2('Inventory'), bullets(items))
      textLines.push(`Inventory: ${out.length} out of stock, ${low.length} running low, ${exp.length} expiring soon`)
    }
  }

  if (on('recommendations') && f) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const rep = buildInsights({ current: c as any, previous: p as any, facts: f, money: m })
      const top = rep.enoughData ? rep.priorities.slice(0, 3) : []
      if (top.length) {
        parts.push(H2('What to look at'), bullets(top.map((i) => `<strong>${escapeHtml(i.title)}</strong> — ${escapeHtml(i.detail)}`)))
        textLines.push('What to look at: ' + top.map((i) => i.title).join('; '))
      }
    } catch { /* insights are a bonus: never block the report */ }
  }

  parts.push(button(`${ctx.appUrl}/dashboard`, 'Open your dashboard'))
  parts.push(footerLinks(ctx))

  const title = kind === 'daily' ? `Your day: ${label}` : kind === 'weekly' ? `Your week: ${label}` : `Your month: ${label}`
  const subject = `${ctx.salonName}: ${kind === 'daily' ? 'daily' : kind === 'weekly' ? 'weekly' : 'monthly'} report — ${revenue > 0 ? m(revenue) + ' · ' : ''}${label}`
  return { subject, html: emailLayout(title, parts.join(''), { name: ctx.salonName, logo: ctx.logo }), text: textLines.join('\n') }
}
