/**
 * Alert emails built from notification_events: inventory (low, out, expiring, expired),
 * sales (shift closed) and business alerts (refund, big discount, cash difference).
 * Several events of one topic become one email. Pure — unit-tested.
 */
import { emailLayout, escapeHtml } from '../email-layout'
import { footerLinks, money } from './report'

export type EventTopic = 'inventory' | 'sales' | 'alerts'
export type NotificationEvent = { id: number; topic: EventTopic; kind: string; payload: Record<string, unknown>; created_at: string }
export type AlertContext = { salonName: string; logo?: string | null; currency: string; locale?: string; appUrl: string; unsubscribeUrl?: string | null }

const n = (v: unknown) => Number(v) || 0
const s = (v: unknown) => (v == null ? '' : String(v))
const at = (b: unknown) => (b ? ` at ${escapeHtml(s(b))}` : '')
const li = (items: string[]) => `<ul style="margin:0 0 12px;padding-left:18px;font-size:14px;line-height:1.6;color:#3f3d63">${items.map((i) => `<li>${i}</li>`).join('')}</ul>`
const H = (t: string) => `<h2 style="margin:18px 0 6px;font-size:15px;color:#17163a">${escapeHtml(t)}</h2>`
const btn = (href: string, label: string) => `<p style="margin:20px 0 0"><a href="${escapeHtml(href)}" style="display:inline-block;background:#1f1d4f;color:#fff;text-decoration:none;font-weight:600;font-size:14px;padding:10px 18px;border-radius:10px">${escapeHtml(label)}</a></p>`
const qty = (p: Record<string, unknown>) => `${Number(n(p.quantity).toFixed(2))}${p.unit ? ' ' + escapeHtml(s(p.unit)) : ''}`

function daysText(d: number) {
  if (d < 0) return d === -1 ? 'expired yesterday' : `expired ${-d} days ago`
  if (d === 0) return 'expires today'
  return d === 1 ? 'expires tomorrow' : `expires in ${d} days`
}

/** One email for a batch of events of the same topic, or null if nothing worth sending. */
export function buildAlertEmail(topic: EventTopic, events: NotificationEvent[], ctx: AlertContext): { subject: string; html: string; text: string } | null {
  if (!events.length) return null
  const m = (v: number) => money(Math.round(v * 100) / 100, ctx.currency, ctx.locale ?? 'en-US')
  const by = (k: string) => events.filter((e) => e.kind === k).map((e) => e.payload)
  const parts: string[] = []
  const text: string[] = []
  let subject = '', title = ''

  if (topic === 'inventory') {
    const out = by('out_of_stock'), low = by('low_stock'), expired = by('expired'), expiring = by('expiring')
    if (out.length) { parts.push(H('Out of stock'), li(out.map((p) => `<strong>${escapeHtml(s(p.item))}</strong>${at(p.branch)}`))); text.push('Out of stock: ' + out.map((p) => s(p.item)).join(', ')) }
    if (low.length) { parts.push(H('Running low'), li(low.map((p) => `<strong>${escapeHtml(s(p.item))}</strong>${at(p.branch)} — ${qty(p)} left (reorder at ${n(p.reorder_level)})`))); text.push('Running low: ' + low.map((p) => s(p.item)).join(', ')) }
    if (expired.length) { parts.push(H('Expired'), li(expired.map((p) => `<strong>${escapeHtml(s(p.item))}</strong>${at(p.branch)} — ${qty(p)} ${daysText(n(p.days_left))}. Write it off so it isn’t used.`))); text.push('Expired: ' + expired.map((p) => s(p.item)).join(', ')) }
    if (expiring.length) { parts.push(H('Expiring soon'), li(expiring.map((p) => `<strong>${escapeHtml(s(p.item))}</strong>${at(p.branch)} — ${qty(p)} ${daysText(n(p.days_left))} (${escapeHtml(s(p.expiry_date))})`))); text.push('Expiring soon: ' + expiring.map((p) => s(p.item)).join(', ')) }
    if (!parts.length) return null
    const first = [...out, ...low, ...expired, ...expiring][0]
    const count = out.length + low.length + expired.length + expiring.length
    title = 'Inventory needs attention'
    subject = count === 1
      ? `${ctx.salonName}: ${s(first.item)} ${out.length ? 'is out of stock' : low.length ? 'is running low' : expired.length ? 'has expired' : 'expires soon'}`
      : `${ctx.salonName}: ${count} inventory alerts`
    parts.push(btn(`${ctx.appUrl}/inventory`, 'Open inventory'))
  } else if (topic === 'sales') {
    const shifts = by('shift_closed')
    if (!shifts.length) return null
    title = shifts.length === 1 ? 'Shift closed' : `${shifts.length} shifts closed`
    for (const p of shifts) {
      const diff = n(p.difference)
      parts.push(H(`${s(p.branch) || 'Shift'}${p.closed_by ? ` · closed by ${s(p.closed_by)}` : ''}`), li([
        `Takings: <strong>${escapeHtml(m(n(p.takings)))}</strong> from ${n(p.sales)} ${n(p.sales) === 1 ? 'sale' : 'sales'}`,
        `Cash expected ${escapeHtml(m(n(p.expected_cash)))}, counted ${escapeHtml(m(n(p.counted_cash)))}${Math.abs(diff) >= 0.01 ? ` — <strong style="color:#b42318">${diff < 0 ? 'short' : 'over'} by ${escapeHtml(m(Math.abs(diff)))}</strong>` : ' — balanced'}`,
      ]))
      text.push(`${s(p.branch)}: takings ${m(n(p.takings))}, cash ${Math.abs(diff) >= 0.01 ? (diff < 0 ? 'short ' : 'over ') + m(Math.abs(diff)) : 'balanced'}`)
    }
    subject = shifts.length === 1 ? `${ctx.salonName}: shift closed — ${m(n(shifts[0].takings))} taken` : `${ctx.salonName}: ${shifts.length} shifts closed`
    parts.push(btn(`${ctx.appUrl}/shifts`, 'Open shifts'))
  } else {
    const refunds = by('refund'), discounts = by('big_discount'), cash = by('cash_difference')
    if (cash.length) { parts.push(H('Cash drawer difference'), li(cash.map((p) => `${escapeHtml(s(p.branch) || 'Drawer')}: ${n(p.difference) < 0 ? 'short' : 'over'} by <strong>${escapeHtml(m(Math.abs(n(p.difference))))}</strong>${p.closed_by ? ` — closed by ${escapeHtml(s(p.closed_by))}` : ''}${p.note ? ` (“${escapeHtml(s(p.note))}”)` : ''}`))); text.push(`Cash difference: ${cash.length}`) }
    if (refunds.length) { parts.push(H(refunds.length === 1 ? 'Refund given' : 'Refunds given'), li(refunds.map((p) => `<strong>${escapeHtml(m(n(p.amount)))}</strong>${p.client ? ` to ${escapeHtml(s(p.client))}` : ''}${p.invoice_no ? ` (invoice ${escapeHtml(s(p.invoice_no))})` : ''}${p.by ? ` by ${escapeHtml(s(p.by))}` : ''}${at(p.branch)}${p.reason ? ` — “${escapeHtml(s(p.reason))}”` : ''}`))); text.push(`Refunds: ${refunds.map((p) => m(n(p.amount))).join(', ')}`) }
    if (discounts.length) { parts.push(H('Large discounts'), li(discounts.map((p) => `<strong>${n(p.pct)}% off</strong> (${escapeHtml(m(n(p.amount)))} on ${escapeHtml(m(n(p.subtotal)))})${p.client ? ` for ${escapeHtml(s(p.client))}` : ''}${p.by ? ` by ${escapeHtml(s(p.by))}` : ''}${at(p.branch)}${p.reason ? ` — ${escapeHtml(s(p.reason).replace(/_/g, ' '))}` : ''}`))); text.push(`Large discounts: ${discounts.length}`) }
    if (!parts.length) return null
    title = 'Worth a look'
    const count = refunds.length + discounts.length + cash.length
    subject = count === 1
      ? `${ctx.salonName}: ${cash.length ? `cash drawer ${n(cash[0].difference) < 0 ? 'short' : 'over'} by ${m(Math.abs(n(cash[0].difference)))}` : refunds.length ? `refund of ${m(n(refunds[0].amount))}` : `${n(discounts[0].pct)}% discount given`}`
      : `${ctx.salonName}: ${count} things worth a look`
    parts.push(btn(`${ctx.appUrl}/orders`, 'Open orders'))
  }
  parts.push(footerLinks(ctx))
  return { subject, html: emailLayout(title, parts.join(''), { name: ctx.salonName, logo: ctx.logo }), text: [subject, ...text].join('\n') }
}
