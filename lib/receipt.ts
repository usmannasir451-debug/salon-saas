import { formatMoney } from '@/lib/region'
import { formatInvoiceNo } from '@/lib/checkout/sale'
import { taxLabel, taxName } from '@/lib/checkout/tax'

/** One receipt, as returned by receipt_data / public_receipt (20261211_orders_receipts.sql). */
export type Receipt = {
  id?: string
  kind: 'sale' | 'gift_card_sale' | 'package_sale' | 'refund' | 'wallet_topup'
  invoice_no: number
  created_at: string
  receipt_token?: string
  timezone: string
  currency: string
  salon: { name: string; logo_url: string | null; address: string | null; phone: string | null; email: string | null; branch: string | null }
  client: { name: string | null; phone: string | null }
  staff: string | null
  lines: { kind: 'service' | 'product' | 'deal' | 'wallet'; name: string; qty: number; unit: number | null; amount: number | null; options?: unknown[] | null }[]
  subtotal: number; discount: number; loyalty: number; tax: number; tax_pct: number; total: number; tip: number
  /** split and rates as charged on the day (21 Dec update); null on older sales */
  service_tax?: number | null; product_tax?: number | null; service_tax_rate?: number | null; product_tax_rate?: number | null
  /** true: the prices and total include the tax; false / missing: it was added on top (31 Dec update) */
  tax_inclusive?: boolean; tax_label?: string | null; tax_number?: string | null
  gift_card_used: number; gift_card_code: string | null
  cards_sold: { code: string; amount: number; tax: number; tax_included?: boolean; status: string }[]
  packages_sold?: { kind: 'package' | 'membership'; name: string; amount: number; tax: number; tax_included?: boolean; rate: number | null; expires: string | null }[] | null
  payments: { method: string; type: string; label: string; amount: number }[]
  amount: number
  tendered: number | null
  change: number
  change_to_wallet?: number
  wallet_balance?: number | null
  status: 'paid' | 'refunded' | 'refund'
  refund: { invoice_no: number; amount: number; at: string } | null
  refund_reason?: string | null
  notes?: string | null
  settings: Partial<ReceiptSettings>
}

export type Paper = '58' | '80' | 'a4'
export type ReceiptSettings = { paper: '58' | '80'; auto_print: boolean; copies: number; footer: string; show_logo: boolean }
export const DEFAULT_RECEIPT_SETTINGS: ReceiptSettings = { paper: '80', auto_print: false, copies: 1, footer: 'Thank you for visiting!', show_logo: true }

export function resolveReceiptSettings(raw: unknown): ReceiptSettings {
  const s = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  return {
    paper: s.paper === '58' ? '58' : '80',
    auto_print: s.auto_print === true,
    copies: typeof s.copies === 'number' && s.copies >= 1 && s.copies <= 3 ? Math.round(s.copies) : 1,
    footer: typeof s.footer === 'string' ? s.footer.slice(0, 200) : DEFAULT_RECEIPT_SETTINGS.footer,
    show_logo: s.show_logo !== false,
  }
}

const n = (x: unknown) => Number(x) || 0

export const money = (r: Pick<Receipt, 'currency'>, x: number) => formatMoney(n(x), r.currency)

export function receiptDate(r: Pick<Receipt, 'created_at' | 'timezone'>) {
  try {
    return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true, timeZone: r.timezone })
      .format(new Date(r.created_at))
  } catch {
    return new Date(r.created_at).toLocaleString()
  }
}

/** Tax lines of the sale itself, e.g. "VAT on services (20%)" or "Includes VAT on services (20%)". */
function saleTaxRows(r: Receipt) {
  const o = { name: r.tax_label, inclusive: !!r.tax_inclusive }
  const rows: { label: string; value: string }[] = []
  if (r.service_tax != null || r.product_tax != null) {
    if (n(r.service_tax) > 0) rows.push({ label: taxLabel('service', n(r.service_tax_rate), o), value: money(r, n(r.service_tax)) })
    if (n(r.product_tax) > 0) rows.push({ label: taxLabel('product', n(r.product_tax_rate), o), value: money(r, n(r.product_tax)) })
  } else if (n(r.tax) > 0) rows.push({ label: `${taxName(r.tax_label) ?? 'Tax'}${n(r.tax_pct) ? ` (${n(r.tax_pct)}%)` : ''}`, value: money(r, r.tax) })
  return rows
}

/** "VAT no. GB123456789", or null when the salon hasn't entered one. */
export const taxNumberLine = (r: Receipt) => (r.tax_number ? `${taxName(r.tax_label) ?? 'Tax'} no. ${r.tax_number}` : null)

/** Any tax on this receipt (sale, packages or gift cards). */
export const receiptHasTax = (r: Receipt) => n(r.tax) > 0 || r.cards_sold.some((c) => n(c.tax) > 0) || (r.packages_sold ?? []).some((k) => n(k.tax) > 0)

/** The money summary under the items, in the order printed. */
export function receiptTotals(r: Receipt) {
  const rows: { label: string; value: string; strong?: boolean }[] = []
  // wallet top-up: the line above is the whole receipt
  if (r.kind === 'wallet_topup') { rows.push({ label: 'Total', value: money(r, r.amount), strong: true }); return rows }
  const isSale = r.lines.length > 0 || n(r.total) > 0
  if (isSale) {
    rows.push({ label: 'Subtotal', value: money(r, r.subtotal) })
    if (n(r.discount) > 0) rows.push({ label: 'Discount', value: `-${money(r, r.discount)}` })
    if (n(r.loyalty) > 0) rows.push({ label: 'Loyalty points', value: `-${money(r, r.loyalty)}` })
    // on top: before the total, which adds it; already in the price: after the total, as information
    if (!r.tax_inclusive) rows.push(...saleTaxRows(r))
    rows.push({ label: 'Total', value: money(r, r.total), strong: true })
    if (r.tax_inclusive) rows.push(...saleTaxRows(r))
  }
  for (const c of r.cards_sold) rows.push({ label: `Gift card ${c.code}`, value: money(r, c.amount) })
  const cardTax = r.cards_sold.reduce((t, c) => t + n(c.tax), 0)
  const name = taxName(r.tax_label) ?? 'Tax', inside = `Includes ${taxName(r.tax_label) ?? 'tax'}`
  if (cardTax > 0) rows.push({ label: `${r.cards_sold.some((c) => c.tax_included) ? inside : name} on gift cards`, value: money(r, cardTax) })
  // packages / memberships bought in this order: taxed once, here (services used from them later aren't taxed again)
  const pkgs = r.packages_sold ?? []
  for (const k of pkgs) rows.push({ label: `${k.kind === 'membership' ? 'Membership' : 'Package'}: ${k.name}${k.expires ? ` (valid to ${k.expires})` : ''}`, value: money(r, n(k.amount)) })
  const pkgTax = pkgs.reduce((t, k) => t + n(k.tax), 0)
  if (pkgTax > 0) {
    const rates = [...new Set(pkgs.filter((k) => n(k.tax) > 0).map((k) => n(k.rate)))]
    rows.push({ label: `${pkgs.some((k) => k.tax_included) ? inside : name} on packages${rates.length === 1 && rates[0] ? ` (${rates[0]}%)` : ''}`, value: money(r, pkgTax) })
  }
  if (!isSale && (r.cards_sold.length + pkgs.length) > 1) rows.push({ label: 'Total', value: money(r, n(r.amount)), strong: true })
  if (n(r.tip) > 0) rows.push({ label: 'Tip', value: money(r, r.tip) })
  return rows
}

/** Lines saying how it was paid (gift card first, then money), then cash handed over and change. */
export function receiptPayments(r: Receipt) {
  const rows: { label: string; value: string; strong?: boolean }[] = []
  const pays = [...r.payments].sort((a, b) => (a.type === 'gift_card' ? -1 : 0) - (b.type === 'gift_card' ? -1 : 0))
  for (const p of pays) {
    rows.push({ label: p.type === 'gift_card' && r.gift_card_code ? `Gift card ${r.gift_card_code}` : p.label, value: money(r, p.amount) })
  }
  if (r.tendered != null && n(r.tendered) > 0) {
    rows.push({ label: 'Cash received', value: money(r, n(r.tendered)) })
    rows.push({ label: 'Change', value: money(r, n(r.change)), strong: true })
  }
  if (n(r.change_to_wallet) > 0) rows.push({ label: 'Change added to wallet', value: money(r, n(r.change_to_wallet)) })
  if (r.wallet_balance != null) rows.push({ label: 'Wallet balance now', value: money(r, n(r.wallet_balance)) })
  return rows
}

/** Plain-text receipt for WhatsApp. */
export function receiptText(r: Receipt, link?: string) {
  const out: string[] = []
  out.push(`*${r.salon.name}*`)
  out.push(`Receipt ${formatInvoiceNo(r.invoice_no)} · ${receiptDate(r)}`)
  if (r.client.name) out.push(`Client: ${r.client.name}`)
  if (r.staff) out.push(`Served by: ${r.staff}`)
  out.push('')
  for (const l of r.lines) out.push(`${l.name}${l.qty > 1 ? ` ×${l.qty}` : ''}: ${l.amount == null ? 'included' : money(r, l.amount)}`)
  for (const t of receiptTotals(r)) out.push(`${t.strong ? '*' : ''}${t.label}: ${t.value}${t.strong ? '*' : ''}`)
  out.push('')
  out.push('Paid:')
  for (const p of receiptPayments(r)) out.push(`${p.label}: ${p.value}`)
  if (r.status === 'refunded') out.push('', 'This sale was refunded.')
  if (link) out.push('', `Full receipt: ${link}`)
  if (r.settings?.footer) out.push('', String(r.settings.footer))
  return out.join('\n')
}

/** Country dialling code from the salon's time zone, for local numbers like 0300 1234567. */
const TZ_DIAL: Record<string, string> = {
  'Asia/Karachi': '92', 'Asia/Dubai': '971', 'Asia/Riyadh': '966', 'Asia/Qatar': '974', 'Asia/Kuwait': '965', 'Asia/Bahrain': '973',
  'Asia/Muscat': '968', 'Asia/Kolkata': '91', 'Asia/Calcutta': '91', 'Asia/Dhaka': '880', 'Asia/Colombo': '94', 'Asia/Kathmandu': '977',
  'Europe/London': '44', 'Africa/Cairo': '20', 'Africa/Lagos': '234', 'Africa/Nairobi': '254', 'Asia/Kuala_Lumpur': '60', 'Asia/Singapore': '65',
  'Australia/Sydney': '61', 'Australia/Melbourne': '61',
}

/** Digits WhatsApp needs (country code + number), or null if the country can't be worked out. */
export function waNumber(phone: string | null | undefined, timezone?: string | null): string | null {
  if (!phone) return null
  const t = phone.trim()
  const d = t.replace(/\D/g, '')
  if (d.length < 7) return null
  if (t.startsWith('+')) return d
  if (t.startsWith('00')) return d.slice(2)
  if (timezone?.startsWith('America/') && d.length === 10) return '1' + d
  const cc = timezone ? TZ_DIAL[timezone] : undefined
  if (d.startsWith('0') && cc) return cc + d.replace(/^0+/, '')
  if (cc && d.startsWith(cc) && d.length >= 11) return d
  return null
}
