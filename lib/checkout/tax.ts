/**
 * Checkout tax with separate rates for services and products. Pure — unit-tested.
 *
 * - Membership discounts come off services only (that's what they're for).
 * - Everything else that lowers the bill (manual discount, loyalty, prepaid balance, a gift card that
 *   was already taxed when sold) is spread over services and products in proportion to their value.
 * - Each part is taxed at its own rate; a rate of 0 (or switched off) means no tax on that part.
 */
export type TaxRates = { service: number; product: number }

const r2 = (n: number) => Math.round(n * 100) / 100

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
}) {
  const svc0 = Math.max(i.services - i.memberDiscount, 0)
  const prod0 = Math.max(i.products, 0)
  const base0 = svc0 + prod0
  const ded = Math.min(Math.max(i.otherDeductions, 0), base0)
  const serviceBase = base0 > 0 ? svc0 - (ded * svc0) / base0 : 0
  const productBase = base0 > 0 ? prod0 - (ded * prod0) / base0 : 0
  const serviceTax = i.rates.service > 0 ? r2((serviceBase * i.rates.service) / 100) : 0
  const productTax = i.rates.product > 0 ? r2((productBase * i.rates.product) / 100) : 0
  return { serviceBase: r2(serviceBase), productBase: r2(productBase), serviceTax, productTax, tax: r2(serviceTax + productTax) }
}

/** Receipt / summary label, e.g. "Service tax (15%)". */
export const taxLabel = (kind: 'service' | 'product', rate: number) =>
  `${kind === 'service' ? 'Service' : 'Product'} tax${rate ? ` (${Number(rate)}%)` : ''}`
