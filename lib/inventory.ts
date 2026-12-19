/**
 * Inventory helpers shared by the Inventory page, its dialogs and checkout.
 * Stock lives per location in stock_levels; batches hold expiry dates. Pure — unit-tested.
 */

export type InvItem = {
  id: string; name: string; category: string; quantity: number; unit: string
  reorder_level: number; cost_price: number; supplier: string | null; supplier_id: string | null
  selling_price: number | null; sell_in_pos: boolean
  /** bought in a bigger unit (e.g. 'bottle') holding per_purchase of `unit` (e.g. 500 g); null = bought as counted */
  purchase_unit?: string | null; per_purchase?: number | null
}

// ── Units: bought in one unit, used in another ──────────────────────────────
/** the unit a product is bought (and sold at checkout) in */
export const buyUnit = (it: Pick<InvItem, 'unit' | 'purchase_unit'>) => it.purchase_unit || it.unit
/** how many counting units one bought unit holds (1 when bought as counted) */
export const perBuy = (it: Pick<InvItem, 'per_purchase' | 'purchase_unit'>) => (it.purchase_unit ? Math.max(Number(it.per_purchase) || 1, 1e-9) : 1)

/** "6985 g · 13.97 bottle" — counting units, plus bought units when they differ */
export function stockText(qty: number, it: Pick<InvItem, 'unit' | 'purchase_unit' | 'per_purchase'>) {
  const base = `${qtyText(qty)} ${it.unit}`
  if (!it.purchase_unit || perBuy(it) === 1) return base
  return `${base} · ${qtyText(Math.round((qty / perBuy(it)) * 100) / 100)} ${it.purchase_unit}`
}

/** Standard conversions: how many `to` one `from` is (kg→g 1000, L→ml 1000), or null. */
export function unitFactor(from: string, to: string): number | null {
  const a = from.toLowerCase(), b = to.toLowerCase()
  if (a === b) return 1
  const pairs: Record<string, number> = { 'kg>g': 1000, 'g>kg': 0.001, 'l>ml': 1000, 'ml>l': 0.001 }
  return pairs[`${a}>${b}`] ?? null
}

/**
 * Same rule as the database (set_item_units): how many new counting units one old counting unit becomes,
 * or null when it can't tell (then the change is only allowed while the product has no stock or history).
 */
export function changeFactor(old: { unit: string; purchase_unit?: string | null; per_purchase?: number | null }, next: { unit: string; purchase_unit: string | null; per_purchase: number }): number | null {
  const std = unitFactor(old.unit, next.unit)
  if (std !== null) return std
  if (next.purchase_unit && next.purchase_unit.toLowerCase() === old.unit.toLowerCase()) return next.per_purchase
  if (old.purchase_unit && old.purchase_unit.toLowerCase() === next.unit.toLowerCase()) return 1 / (Number(old.per_purchase) || 1)
  return null
}
export type StockLevel = { item_id: string; branch_id: string | null; quantity: number }
export type StockBatch = { id: string; item_id: string; branch_id: string | null; expiry_date: string | null; quantity_left: number }
export type Supplier = { id: string; name: string; contact_name: string | null; phone: string | null; email: string | null; address: string | null; notes: string | null; is_active: boolean }

/** 'all' = every location this user can see; otherwise one location id ('' = a salon with no locations) */
export type LocationKey = 'all' | string

export const EXPIRY_SOON_DAYS = 30

export function qtyText(n: number) {
  const v = Number(n)
  return Number.isInteger(v) ? String(v) : v.toFixed(2).replace(/0+$/, '').replace(/\.$/, '')
}

const matches = (branch: string | null, loc: LocationKey) => loc === 'all' || (branch ?? '') === loc

/** Quantity of an item at a location (or across all visible locations). */
export function qtyAt(levels: StockLevel[], itemId: string, loc: LocationKey): number {
  let t = 0
  for (const l of levels) if (l.item_id === itemId && matches(l.branch_id, loc)) t += Number(l.quantity)
  return Math.round(t * 1000) / 1000
}

/** Whether a location carries the item at all (it has had stock there). */
export function stockedAt(levels: StockLevel[], itemId: string, loc: LocationKey): boolean {
  return levels.some((l) => l.item_id === itemId && matches(l.branch_id, loc))
}

export type StockStatus = 'out' | 'low' | 'ok'
export function stockStatus(qty: number, reorderLevel: number): StockStatus {
  return qty <= 0 ? 'out' : qty <= reorderLevel ? 'low' : 'ok'
}

/** Whole days from `today` (yyyy-mm-dd) to `date`; negative = in the past. */
export function daysUntil(date: string, today: string): number {
  return Math.round((Date.parse(date + 'T00:00:00Z') - Date.parse(today + 'T00:00:00Z')) / 86400000)
}

/** The soonest-expiring stock of an item at a location: date, days left and how much. */
export function nextExpiry(batches: StockBatch[], itemId: string, loc: LocationKey, today: string):
  { date: string; days: number; quantity: number } | null {
  let best: { date: string; quantity: number } | null = null
  for (const b of batches) {
    if (b.item_id !== itemId || !b.expiry_date || Number(b.quantity_left) <= 0 || !matches(b.branch_id, loc)) continue
    if (!best || b.expiry_date < best.date) best = { date: b.expiry_date, quantity: Number(b.quantity_left) }
    else if (b.expiry_date === best.date) best.quantity += Number(b.quantity_left)
  }
  return best ? { ...best, days: daysUntil(best.date, today) } : null
}

export function expiryLabel(days: number): string {
  if (days < 0) return days === -1 ? 'Expired yesterday' : `Expired ${-days} days ago`
  if (days === 0) return 'Expires today'
  if (days === 1) return 'Expires tomorrow'
  return `Expires in ${days} days`
}

/** Stock value at cost for a set of items at a location. */
export function stockValue(items: InvItem[], levels: StockLevel[], loc: LocationKey): number {
  return Math.round(items.reduce((t, i) => t + Math.max(0, qtyAt(levels, i.id, loc)) * Number(i.cost_price || 0), 0) * 100) / 100
}

export type PurchaseLineDraft = { item_id: string; quantity: string; unit_cost: string; expiry_date: string }

/** Checks a purchase/return form before it's sent; returns an error message or the clean lines. */
export function validatePurchaseLines(lines: PurchaseLineDraft[], kind: 'purchase' | 'return'):
  { error: string } | { lines: { item_id: string; quantity: number; unit_cost: number | null; expiry_date: string | null }[]; total: number } {
  const used = lines.filter((l) => l.item_id || l.quantity || l.unit_cost)
  if (!used.length) return { error: 'Add at least one product' }
  const out: { item_id: string; quantity: number; unit_cost: number | null; expiry_date: string | null }[] = []
  let total = 0
  for (const l of used) {
    if (!l.item_id) return { error: 'Choose a product on every line' }
    const q = Number(l.quantity)
    if (!(q > 0)) return { error: 'Enter a quantity above zero on every line' }
    const c = l.unit_cost === '' ? null : Number(l.unit_cost)
    if (c !== null && (!Number.isFinite(c) || c < 0)) return { error: 'Cost can’t be negative' }
    if (kind === 'purchase' && l.expiry_date && !/^\d{4}-\d{2}-\d{2}$/.test(l.expiry_date)) return { error: 'Check the expiry dates' }
    out.push({ item_id: l.item_id, quantity: q, unit_cost: c, expiry_date: kind === 'purchase' && l.expiry_date ? l.expiry_date : null })
    total += q * (c ?? 0)
  }
  return { lines: out, total: Math.round(total * 100) / 100 }
}

/** Readable message for an inventory database error. */
export function stockError(message: string): string {
  if (message.includes('NOT_ENOUGH_STOCK')) return 'There isn’t that much in stock at this location'
  if (message.includes('CHOOSE_LOCATION')) return 'Choose the location first'
  if (message.includes('BRANCH_NOT_ALLOWED')) return 'You don’t have access to that location'
  if (message.includes('NOT_ALLOWED')) return 'You don’t have permission to change stock'
  if (message.includes('SUPPLIER_REQUIRED')) return 'Choose the supplier you’re returning to'
  if (message.includes('BAD_TRANSFER')) return 'Choose two different locations'
  if (message.includes('PRODUCT_NOT_FOUND')) return 'One of the products no longer exists. Refresh and try again.'
  if (message.includes('BAD_QUANTITY')) return 'Enter a quantity above zero'
  if (message.includes('UNIT_CHANGE_UNCLEAR')) return 'The new unit can’t be worked out from the old one. Use “Bought as” with how much each one holds, or record the stock again.'
  if (message.includes('BAD_UNIT')) return 'Choose a unit'
  if (/set_item_units|per_purchase|purchase_unit/.test(message)) return 'Buying and using in different units needs the 22 Dec database update (20261222_limits_units_roles.sql).'
  if (/record_purchase|transfer_stock|stock_levels|function .* does not exist|could not find the function/i.test(message))
    return 'Run the 19 Dec database update (20261219_inventory_locations.sql) in Supabase first.'
  return message
}
