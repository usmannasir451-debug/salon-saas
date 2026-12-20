/**
 * Supplier purchase orders (PO) and goods received notes (GRN).
 * Data comes from po_save / po_set_status / po_receive / po_document / grn_document
 * (supabase/migrations/20261223_po_staff_booking.sql). Pure — unit-tested.
 */

export type POStatus = 'draft' | 'sent' | 'partial' | 'completed' | 'cancelled'

export const PO_STATUS: Record<POStatus, { label: string; tint: string }> = {
  draft: { label: 'Draft', tint: 'bg-[#ecebf3] text-[#45445a]' },
  sent: { label: 'Sent', tint: 'bg-[#dfe7fb] text-[#23407a]' },
  partial: { label: 'Partly received', tint: 'bg-[#fbe9c8] text-[#7a4a05]' },
  completed: { label: 'Completed', tint: 'bg-[#d3eedb] text-[#14532f]' },
  cancelled: { label: 'Cancelled', tint: 'bg-[#fde2e2] text-[#9b1c1c]' },
}

export type DocParty = { id?: string; name: string; contact?: string | null; phone?: string | null; email?: string | null; address?: string | null }
export type DocSalon = { name: string; logo: string | null; address: string | null; phone: string | null; email: string | null; location: string | null; currency: string; locale: string }

export type POLine = { id?: string; item_id?: string | null; name: string; unit: string | null; quantity: number; unit_cost: number; received: number; total: number }
export type PODoc = {
  kind: 'po'; id?: string; number: string; status: POStatus; order_date: string; expected_on: string | null; notes: string | null
  total: number; share_token?: string; sent_at: string | null; close_reason: string | null
  salon: DocSalon; supplier: DocParty; lines: POLine[]
  receipts?: { id: string; number: string; date: string; total: number; reference: string | null }[]
}
export type GRNLine = { name: string; unit: string | null; quantity: number; unit_cost: number; expiry_date: string | null
  ordered: number | null; ordered_cost: number | null; received_total: number | null; total: number }
export type GRNDoc = {
  kind: 'grn'; id?: string; number: string; po_number: string | null; po_id?: string | null; date: string; reference: string | null
  notes: string | null; total: number; share_token?: string; salon: DocSalon; supplier: DocParty; lines: GRNLine[]
}
export type PurchaseDoc = PODoc | GRNDoc

/** A PO row as listed on the Inventory page. */
export type PORow = {
  id: string; number: number; status: POStatus; supplier_id: string; branch_id: string | null
  order_date: string; expected_on: string | null; total: number; sent_at: string | null; notes: string | null
  purchase_order_lines: { id: string; item_id: string | null; name: string; unit_label: string | null; quantity: number; unit_cost: number; received: number; sort: number }[]
}

export const poNumber = (n: number) => `PO-${String(n).padStart(4, '0')}`
export const grnNumber = (n: number | null | undefined) => (n ? `GRN-${String(n).padStart(4, '0')}` : null)

const num = (v: unknown) => Number(v) || 0
const r3 = (n: number) => Math.round(n * 1000) / 1000

/** How much of an order has arrived: per line and overall. */
export function receiveProgress(lines: { quantity: number; received: number }[]) {
  const ordered = lines.reduce((t, l) => t + num(l.quantity), 0)
  const received = lines.reduce((t, l) => t + Math.min(num(l.received), num(l.quantity)), 0)
  const outstanding = lines.reduce((t, l) => t + Math.max(num(l.quantity) - num(l.received), 0), 0)
  // each line counts equally (bottles and pieces can't be added up meaningfully)
  const pct = lines.length ? Math.round((lines.reduce((t, l) => t + (num(l.quantity) > 0 ? Math.min(num(l.received) / num(l.quantity), 1) : 1), 0) / lines.length) * 100) : 0
  return { ordered: r3(ordered), received: r3(received), outstanding: r3(outstanding), pct }
}

/** What's still to come on a line (never negative). */
export const remaining = (l: { quantity: number; received: number }) => r3(Math.max(num(l.quantity) - num(l.received), 0))

export type ReceiveDraft = { po_line_id: string; quantity: string; unit_cost: string; expiry_date: string }

/**
 * Check a delivery before sending it. Lines left at 0 are skipped (not delivered this time).
 * over = lines where more than ordered would have arrived in total (needs an explicit OK).
 */
export function validateReceipt(lines: ReceiveDraft[], order: { id: string; name: string; quantity: number; received: number }[]):
  { error: string } | { lines: { po_line_id: string; quantity: number; unit_cost: number; expiry_date: string | null }[]; over: string[]; total: number } {
  const byId = new Map(order.map((o) => [o.id, o]))
  const out: { po_line_id: string; quantity: number; unit_cost: number; expiry_date: string | null }[] = []
  const over: string[] = []
  let total = 0
  for (const l of lines) {
    const q = l.quantity.trim() === '' ? 0 : Number(l.quantity)
    if (!Number.isFinite(q) || q < 0) return { error: 'Quantities can’t be negative' }
    if (q === 0) continue
    const c = Number(l.unit_cost)
    if (l.unit_cost.trim() === '' || !Number.isFinite(c) || c < 0) return { error: 'Enter the cost for each product that arrived' }
    if (l.expiry_date && !/^\d{4}-\d{2}-\d{2}$/.test(l.expiry_date)) return { error: 'Check the expiry dates' }
    const o = byId.get(l.po_line_id)
    if (!o) return { error: 'This order changed. Close and open it again.' }
    if (num(o.received) + q > num(o.quantity) + 1e-9) over.push(o.name)
    out.push({ po_line_id: l.po_line_id, quantity: q, unit_cost: c, expiry_date: l.expiry_date || null })
    total += q * c
  }
  if (!out.length) return { error: 'Enter what arrived for at least one product' }
  return { lines: out, over, total: Math.round(total * 100) / 100 }
}

export type POLineDraft = { item_id: string; quantity: string; unit_cost: string }
export function validatePOLines(lines: POLineDraft[]): { error: string } | { lines: { item_id: string; quantity: number; unit_cost: number }[]; total: number } {
  const used = lines.filter((l) => l.item_id || l.quantity || l.unit_cost)
  if (!used.length) return { error: 'Add at least one product' }
  const seen = new Set<string>()
  const out: { item_id: string; quantity: number; unit_cost: number }[] = []
  let total = 0
  for (const l of used) {
    if (!l.item_id) return { error: 'Choose a product on every line' }
    if (seen.has(l.item_id)) return { error: 'Each product can only be on the order once — change the quantity instead' }
    seen.add(l.item_id)
    const q = Number(l.quantity)
    if (!(q > 0)) return { error: 'Enter a quantity above zero on every line' }
    const c = l.unit_cost.trim() === '' ? 0 : Number(l.unit_cost)
    if (!Number.isFinite(c) || c < 0) return { error: 'Prices can’t be negative' }
    out.push({ item_id: l.item_id, quantity: q, unit_cost: c })
    total += q * c
  }
  return { lines: out, total: Math.round(total * 100) / 100 }
}

/** Readable message for a PO/GRN database error. */
export function poError(message: string): string {
  if (message.includes('PO_LOCKED')) return 'Stock has already arrived on this order, so it can’t be edited or cancelled. Close it instead if the rest isn’t coming.'
  if (message.includes('PO_CLOSED')) return 'This order is already completed or cancelled.'
  if (message.includes('PO_NOT_FOUND')) return 'This order couldn’t be found. Refresh and try again.'
  if (message.includes('SUPPLIER_REQUIRED')) return 'Choose the supplier'
  if (message.includes('DUPLICATE_PRODUCT')) return 'Each product can only be on the order once'
  if (message.includes('OVER_RECEIPT')) return 'More than was ordered arrived. Confirm the extra to continue.'
  if (message.includes('NOTHING_RECEIVED')) return 'Enter what arrived for at least one product'
  if (message.includes('EMPTY_ORDER')) return 'Add at least one product'
  if (/po_save|po_receive|po_set_status|purchase_orders|function .* does not exist|could not find the function/i.test(message))
    return 'Purchase orders need the 23 Dec database update (20261223_po_staff_booking.sql).'
  if (message.includes('NOT_ALLOWED')) return 'You don’t have permission to manage stock orders'
  if (message.includes('BAD_QUANTITY')) return 'Check the quantities and prices'
  if (message.includes('PRODUCT_NOT_FOUND')) return 'A product on this order was deleted. Remove it from the order first.'
  if (message.includes('CHOOSE_LOCATION')) return 'Choose the location first'
  if (message.includes('BRANCH_NOT_ALLOWED')) return 'You don’t have access to that location'
  return message
}

const qty = (n: number) => (Number.isInteger(Number(n)) ? String(Number(n)) : String(Math.round(Number(n) * 1000) / 1000))

/** The message sent on WhatsApp or by email: readable on its own, plus the private link. */
export function docText(d: PurchaseDoc, money: (n: number) => string, link?: string): string {
  const lines: string[] = []
  if (d.kind === 'po') {
    lines.push(`Purchase order ${d.number} from ${d.salon.name}`)
    lines.push(`Date: ${d.order_date}${d.expected_on ? ` · Needed by ${d.expected_on}` : ''}`)
    if (d.salon.location) lines.push(`Deliver to: ${d.salon.location}${d.salon.address ? `, ${d.salon.address}` : ''}`)
    else if (d.salon.address) lines.push(`Deliver to: ${d.salon.address}`)
    lines.push('')
    for (const l of d.lines) lines.push(`• ${l.name} — ${qty(l.quantity)}${l.unit ? ` ${l.unit}` : ''} × ${money(l.unit_cost)} = ${money(l.total)}`)
    lines.push('', `Total: ${money(d.total)}`)
    if (d.notes) lines.push(`Note: ${d.notes}`)
  } else {
    lines.push(`Goods received note ${d.number} from ${d.salon.name}`)
    lines.push(`Received: ${d.date}${d.po_number ? ` · For order ${d.po_number}` : ''}${d.reference ? ` · Your ref ${d.reference}` : ''}`)
    lines.push('')
    for (const l of d.lines) {
      const ordered = l.ordered != null ? ` (ordered ${qty(l.ordered)})` : ''
      const price = l.ordered_cost != null && Math.abs(Number(l.ordered_cost) - Number(l.unit_cost)) > 0.00005 ? ` (ordered at ${money(Number(l.ordered_cost))})` : ''
      lines.push(`• ${l.name} — received ${qty(l.quantity)}${l.unit ? ` ${l.unit}` : ''}${ordered} × ${money(l.unit_cost)}${price}`)
    }
    lines.push('', `Total received: ${money(d.total)}`)
  }
  if (link) lines.push('', `View or print: ${link}`)
  return lines.join('\n')
}

/** Money in the document's own currency. */
export function docMoney(d: { salon: DocSalon }) {
  return (n: number) => {
    try {
      return new Intl.NumberFormat(d.salon.locale || 'en-US', { style: 'currency', currency: d.salon.currency || 'USD', currencyDisplay: 'narrowSymbol', minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(n) || 0)
    } catch {
      return `${d.salon.currency} ${(Number(n) || 0).toFixed(2)}`
    }
  }
}
