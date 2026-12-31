/**
 * Checkout tax with separate rates for services and products. Pure — unit-tested.
 *
 * - Membership discounts come off services only (that's what they're for).
 * - Everything else that lowers the bill (manual discount, loyalty, prepaid balance, a gift card that
 *   was already taxed when sold) is spread over services and products in proportion to their value.
 * - Each part is taxed at its own rate; a rate of 0 (or switched off) means no tax on that part.
 * - Prices that already include tax (Settings → Tax): the same amounts are found inside the price instead of
 *   added on top, so the client pays exactly the listed price. The database repeats this check (tax_inside).
 */
export type TaxRates = { service: number; product: number }

const r2 = (n: number) => Math.round(n * 100) / 100
// rounds half cents up even when binary fractions land just under them (matches the database's exact decimals)
const cents = (n: number) => Math.round(n * 100 + 1e-7) / 100

/** Tax on one amount: inside it when prices include tax, on top of it otherwise. */
export function taxOn(amount: number, rate: number, inclusive = false) {
  if (!(rate > 0) || !(amount > 0)) return 0
  return inclusive ? cents(amount - cents(amount / (1 + rate / 100))) : cents((amount * rate) / 100)
}

/** The rates in force from salon settings (0 when that tax is off). Falls back to the old single rate. */
export function effectiveRates(p: {
  service_tax_enabled?: boolean | null; service_tax_rate?: number | string | null
  product_tax_enabled?: boolean | null; product_tax_rate?: number | string | null
  tax_percentage?: number | string | null
}): TaxRates {
  if (p.service_tax_enabled == null && p.product_tax_enabled == null) {
    const t = Number(p.tax_percentage) || 0
    return { service: t, product: t }
  }
  return {
    service: p.service_tax_enabled ? Number(p.service_tax_rate) || 0 : 0,
    product: p.product_tax_enabled ? Number(p.product_tax_rate) || 0 : 0,
  }
}

export function splitTax(i: {
  services: number; products: number
  /** membership discount (services only) */
  memberDiscount: number
  /** manual discount + loyalty + prepaid balance + pre-taxed gift card value */
  otherDeductions: number
  rates: TaxRates
  /** prices already include tax: work it out of the price */
  inclusive?: boolean
}) {
  const svc0 = Math.max(i.services - i.memberDiscount, 0)
  const prod0 = Math.max(i.products, 0)
  const base0 = svc0 + prod0
  const ded = Math.min(Math.max(i.otherDeductions, 0), base0)
  const serviceBase = base0 > 0 ? svc0 - (ded * svc0) / base0 : 0
  const productBase = base0 > 0 ? prod0 - (ded * prod0) / base0 : 0
  if (i.inclusive) {
    const s = r2(serviceBase), p = r2(r2(base0 - ded) - s)   // the two parts always add up to the bill
    const st = taxOn(s, i.rates.service, true), pt = taxOn(p, i.rates.product, true)
    return { serviceBase: r2(s - st), productBase: r2(p - pt), serviceTax: st, productTax: pt, tax: r2(st + pt) }
  }
  const serviceTax = i.rates.service > 0 ? r2((serviceBase * i.rates.service) / 100) : 0
  const productTax = i.rates.product > 0 ? r2((productBase * i.rates.product) / 100) : 0
  return { serviceBase: r2(serviceBase), productBase: r2(productBase), serviceTax, productTax, tax: r2(serviceTax + productTax) }
}

/** The salon's own name for its tax (VAT, GST…), or null when it never chose one. */
export const taxName = (label?: string | null) => {
  const t = (label ?? '').trim()
  return t && t.toLowerCase() !== 'tax' ? t : null
}

/** Receipt / summary label, e.g. "Service tax (15%)", "VAT on services (20%)", "Includes VAT on services (20%)". */
export const taxLabel = (kind: 'service' | 'product', rate: number, o: { name?: string | null; inclusive?: boolean } = {}) => {
  const name = taxName(o.name)
  const base = name ? `${name} on ${kind}s` : `${kind === 'service' ? 'Service' : 'Product'} tax`
  return `${o.inclusive ? `Includes ${name ? base : base.toLowerCase()}` : base}${rate ? ` (${Number(rate)}%)` : ''}`
}
