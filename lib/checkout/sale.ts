import type { SupabaseClient } from '@supabase/supabase-js'

/** Everything checkout sends to the database in one go (see complete_sale in 20261210_pos_foundations.sql). */
export type SalePayload = {
  client_name: string | null
  client_phone: string | null
  client_email?: string | null
  staff_id: string | null
  branch_id: string | null
  appointment_id: string | null
  deal_id: string | null
  notes: string | null
  subtotal: number
  service_total: number
  product_total: number
  discount_type: string | null
  discount_value: number
  discount_amount: number
  discount_reason: string | null
  loyalty_redeemed: number
  loyalty_earned: number
  tax_amount: number
  /** the tax split and the rates it was worked out at (checked by the database, 21 Dec update) */
  tax_split?: { service_tax: number; product_tax: number; service_rate: number; product_rate: number; inclusive?: boolean } | null
  /** the prices sent already include tax; refused if the salon's setting is different (31 Dec update) */
  tax_inclusive?: boolean
  total: number
  tip_amount: number
  services: { service_id: string; price: number | null; options: unknown[] | null }[]
  products: { item_id: string; name: string; quantity: number; unit_price: number }[]
  membership_redemptions: { membership_id: string; service_id: string; amount: number; service_name: string }[]
  package_redemptions: { client_package_id: string; service_id: string }[]
  balance_use: { membership_id: string; amount: number } | null
  gift_card: { code: string; amount: number } | null
  new_cards: { amount: number; tax: number; code: string; buyer_name: string; buyer_phone: string; recipient_name: string; expires: string; note?: string }[]
  /** packages / memberships bought in this order (22 Dec update): price and tax as shown, checked by the database */
  new_packages?: { kind: 'package' | 'membership'; id: string; price: number; tax: number }[]
  payments: { method: string; amount: number }[]
  tendered?: number | null
  change_to_wallet?: boolean
}

export type SaleResult = {
  transaction_id: string | null
  invoice_no: number | null
  walk_in_id: string | null
  payment_method: string
  client_name?: string | null
  client_phone?: string | null
  amount: number
  change: number
  change_to_wallet?: number
  wallet_balance?: number | null
  cards: { code: string; amount: number; tax: number }[]
  packages?: { kind: string; id: string; name: string; price: number; tax: number }[]
  created_at: string
}

/** Money the client already paid online for the booking (see 20261231k_online_payments.sql). */
export const PREPAID_METHOD = 'prepaid_online'

export const formatInvoiceNo = (n: number | null | undefined) => (n ? `INV-${String(n).padStart(6, '0')}` : '')

const MESSAGES: Record<string, string> = {
  PAYMENT_MISMATCH: 'The payments don’t add up to the amount due. Please check them and try again.',
  INVALID_PAYMENT: 'One of the payment methods isn’t valid, or is used twice',
  STAFF_REQUIRED: 'Please select a staff member',
  EMPTY_ORDER: 'Please add at least one service, product or gift card',
  LOYALTY_INSUFFICIENT: 'The client doesn’t have enough loyalty points for that',
  LOYALTY_OFF: 'Loyalty points are switched off in Settings',
  TIPS_OFF: 'Tips are switched off in Settings',
  BALANCE_INSUFFICIENT: 'The client’s prepaid balance is too low',
  MEMBERSHIP_USED_UP: 'That membership service has already been used up',
  PACKAGE_USED_UP: 'That package service has already been used up',
  PACKAGE_NEEDS_CLIENT: 'Add the client’s phone number — the package or membership is started for them',
  PACKAGE_NOT_FOUND: 'That package or membership isn’t available any more. Refresh and choose again.',
  PACKAGE_PRICE_CHANGED: 'The package price was changed. Remove it from the order and add it again.',
  PREPAID_PLAN_NOT_AT_CHECKOUT: 'Prepaid-credit memberships are sold from Memberships',
  PACKAGE_NOT_ACTIVE: 'That package is no longer active',
  PACKAGE_EXPIRED: 'That package has expired',
  PACKAGE_OTHER_CLIENT: 'That package belongs to another client',
  MEMBERSHIP_OTHER_CLIENT: 'That membership belongs to another client',
  MEMBERSHIP_NOT_FOUND: 'That membership is no longer active',
  INVALID_SERVICE: 'One of the services no longer exists. Refresh the page and try again.',
  INVALID_PRODUCT: 'One of the products no longer exists. Refresh the page and try again.',
  INVALID_REFERENCE: 'The staff member, branch or appointment is no longer available. Refresh the page.',
  INVALID_EMAIL: 'That email address doesn’t look right',
  TENDERED_TOO_LOW: 'The cash handed over is less than the part paid in cash',
  NOT_ALLOWED: 'You don’t have permission to do that',
  CARD_NOT_FOUND: 'Gift card not found',
  CARD_VOID: 'That gift card has been cancelled',
  CARD_EXPIRED: 'That gift card has expired',
  INSUFFICIENT_BALANCE: 'The gift card balance is too low',
  CODE_TAKEN: 'That gift card code is already in use',
  INVALID_CODE: 'Gift card codes use 4–24 letters, numbers or dashes',
  WALLET_INSUFFICIENT: 'The client’s wallet balance is too low for that',
  WALLET_NEEDS_CLIENT: 'Enter the client’s phone number to use their wallet',
  WALLET_OFF: 'The client wallet is switched off in Settings → Features',
  CLIENT_NOT_FOUND: 'Client not found',
  REASON_REQUIRED: 'Add a reason (at least 3 characters)',
  INVALID_AMOUNT: 'Enter an amount above zero',
  USE_WALLET: 'Prepaid credit plans are retired: top up the client’s wallet instead',
  CHOOSE_LOCATION: 'Choose the location first',
  BRANCH_NOT_ALLOWED: 'You don’t have access to that location',
  NO_OPEN_SHIFT: 'Open a shift first: payments need an open shift at this location (Shifts page)',
  SHIFT_ALREADY_OPEN: 'A shift is already open at this location',
  SHIFT_CLOSED: 'This shift is already closed',
  INVALID_KIND: 'Unknown cash movement',
  PRODUCT_NOT_FOUND: 'One of the products no longer exists. Refresh the page and try again.',
  INVALID_DISCOUNT: 'That discount is more than the bill. Lower it and try again.',
  TAX_SETTINGS_CHANGED: 'Tax settings were changed. Refresh the page and try again.',
  INVALID_TAX: 'The tax on this sale doesn’t add up. Refresh the page and try again.',
  APPOINTMENT_ALREADY_BILLED: 'This appointment has already been checked out. Open it from Orders to view or refund the sale.',
  APPOINTMENT_CANCELLED: 'This appointment was cancelled, so it can’t be checked out. Re-book it first.',
  LOYALTY_DIRECT_EDIT: 'Loyalty points can only change through checkout or a refund.',
  PREPAID_NOT_FOUND: 'The online payment for this booking changed. Refresh the page and try again.',
  ACCOUNT_INACTIVE: 'This account is paused, so new sales can’t be taken. Contact support to restore access.',
}

export const SPLIT_NEEDS_UPDATE = 'Split payments need the 12 Dec database update (20261212_split_payments_hold.sql). Take one payment method for now.'

/** A readable message for a database error raised by checkout. */
export function saleError(message: string) {
  const lim = message.match(/DISCOUNT_LIMIT:([\d.]+)/)
  if (lim) return Number(lim[1]) > 0 ? `Your role can give a discount of up to ${lim[1]}% on one sale. Ask a manager or the owner for more.` : 'Your role can’t give discounts. Ask a manager or the owner.'
  const code = Object.keys(MESSAGES).find((k) => message.includes(k))
  return code ? MESSAGES[code] : message
}

const missingFunction = (e: { code?: string; message: string }) =>
  e.code === 'PGRST202' || e.code === '42883' || /could not find the function|function .* does not exist/i.test(e.message)

/**
 * Save the whole checkout. Uses the single database function (all or nothing); if the database hasn't been
 * updated yet it falls back to the older step-by-step save so the till keeps working.
 */
export async function completeSale(sb: SupabaseClient, ownerId: string, p: SalePayload): Promise<SaleResult> {
  // complete_sale_v2 also stores the service / product tax split; before the 21 Dec update use complete_sale
  let { data, error } = await sb.rpc('complete_sale_v2', { p })
  if (error && missingFunction(error) && /complete_sale_v2/.test(error.message)) ({ data, error } = await sb.rpc('complete_sale', { p }))
  if (!error) return data as SaleResult
  if (p.new_packages?.length && /PAYMENT_MISMATCH|EMPTY_ORDER/.test(error.message)) {
    throw new Error('Selling packages at checkout needs the 22 Dec database update (20261222_limits_units_roles.sql).')
  }
  const split = p.payments.filter((x) => x.amount > 0).length > 1
  // a database without the 12 Dec update accepts one payment method only
  if (split && (missingFunction(error) || error.message.includes('INVALID_PAYMENT'))) throw new Error(SPLIT_NEEDS_UPDATE)
  if (!missingFunction(error)) throw new Error(saleError(error.message))
  return completeSaleLegacy(sb, ownerId, p)
}

/** Older save path, only used until 20261210_pos_foundations.sql has been run. */
async function completeSaleLegacy(sb: SupabaseClient, ownerId: string, p: SalePayload): Promise<SaleResult> {
  const method = p.payments[0]?.method ?? 'cash'
  const hasSale = p.services.length > 0 || p.products.length > 0 || !!p.deal_id
  const due = Math.round(((hasSale ? p.total - (p.gift_card?.amount ?? 0) + p.tip_amount : 0) + p.new_cards.reduce((t, c) => t + c.amount + c.tax, 0)) * 100) / 100
  const payMethod = hasSale && (p.gift_card?.amount ?? 0) > 0 && due <= 0 ? 'gift_card' : method
  const issue = async (walkInId: string | null) => {
    const out: SaleResult['cards'] = []
    for (const c of p.new_cards) {
      const { data, error } = await sb.rpc('gift_card_issue', {
        p_amount: c.amount, p_code: c.code || null, p_payment_method: method,
        p_purchaser_name: c.buyer_name || p.client_name, p_purchaser_phone: c.buyer_phone || p.client_phone,
        p_recipient_name: c.recipient_name || null, p_recipient_phone: null, p_note: c.note || null,
        p_expires_on: c.expires || null, p_branch_id: p.branch_id,
        ...(walkInId ? { p_walk_in_id: walkInId } : {}), ...(c.tax > 0 ? { p_sale_tax: c.tax } : {}),
      })
      if (error) throw new Error(saleError(error.message))
      const card = data as { code: string; initial_amount: number; sale_tax?: number }
      out.push({ code: card.code, amount: Number(card.initial_amount), tax: Number(card.sale_tax ?? c.tax) })
    }
    return out
  }
  if (!hasSale) {
    const cards = await issue(null)
    return { transaction_id: null, invoice_no: null, walk_in_id: null, payment_method: method, amount: due, change: 0, cards, created_at: new Date().toISOString() }
  }

  let giftTx: string | null = null
  if (p.gift_card && p.gift_card.amount > 0) {
    const { data, error } = await sb.rpc('gift_card_redeem', { p_code: p.gift_card.code, p_amount: p.gift_card.amount })
    if (error) throw new Error(saleError(error.message))
    giftTx = data as string
  }
  if (p.client_phone) {
    await sb.from('clients').upsert({ user_id: ownerId, phone: p.client_phone, name: p.client_name || p.client_phone, ...(p.client_email ? { email: p.client_email } : {}) },
      { onConflict: 'user_id,phone', ignoreDuplicates: true })
  }
  const { data: w, error } = await sb.from('walk_ins').insert({
    user_id: ownerId, client_name: p.client_name, client_phone: p.client_phone, service_id: p.services[0]?.service_id ?? null,
    staff_id: p.staff_id, branch_id: p.branch_id, payment_method: payMethod, subtotal: p.subtotal, service_total: p.service_total,
    product_total: p.product_total, discount_type: p.discount_type, discount_value: p.discount_value, discount_amount: p.discount_amount,
    discount_reason: p.discount_reason, loyalty_redeemed: p.loyalty_redeemed, deal_id: p.deal_id, tax_amount: p.tax_amount, total: p.total,
    payment_status: 'paid', notes: p.notes, appointment_id: p.appointment_id,
    ...(p.tip_amount > 0 ? { tip_amount: p.tip_amount } : {}), ...(p.gift_card?.amount ? { gift_card_amount: p.gift_card.amount } : {}),
  }).select('id, created_at').single()
  if (error || !w) {
    if (giftTx) await sb.rpc('gift_card_reverse', { p_tx: giftTx })
    throw new Error(saleError(error?.message ?? 'Sale not saved'))
  }
  const id = (w as { id: string }).id
  if (giftTx) await sb.rpc('gift_card_attach', { p_tx: giftTx, p_walk_in: id })
  const cards = await issue(id)
  if (p.tip_amount > 0 && p.staff_id) await sb.from('walk_in_tips').insert({ walk_in_id: id, owner_id: ownerId, staff_id: p.staff_id, amount: p.tip_amount })
  if (p.services.length) await sb.from('walk_in_services').insert(p.services.map((s) => ({ walk_in_id: id, service_id: s.service_id, user_id: ownerId, price: s.price, options: s.options })))
  if (p.products.length) await sb.from('walk_in_products').insert(p.products.map((x) => ({ user_id: ownerId, walk_in_id: id, item_id: x.item_id, name: x.name, quantity: x.quantity, unit_price: x.unit_price, total: Math.round(x.unit_price * x.quantity * 100) / 100 })))
  if (p.client_phone && (p.loyalty_redeemed > 0 || p.loyalty_earned > 0)) {
    const { data: c } = await sb.from('clients').select('id, loyalty_balance').eq('user_id', ownerId).eq('phone', p.client_phone).maybeSingle()
    if (c) await sb.from('clients').update({ loyalty_balance: Number(c.loyalty_balance ?? 0) - p.loyalty_redeemed + p.loyalty_earned }).eq('id', c.id)
    const rows = [
      ...(p.loyalty_redeemed > 0 ? [{ transaction_type: 'redeemed', amount: p.loyalty_redeemed }] : []),
      ...(p.loyalty_earned > 0 ? [{ transaction_type: 'earned', amount: p.loyalty_earned }] : []),
    ].map((r) => ({ ...r, user_id: ownerId, client_phone: p.client_phone, client_name: p.client_name, reference_id: id, reference_type: 'walk_in' }))
    if (rows.length) await sb.from('loyalty_transactions').insert(rows)
  }
  for (const r of p.membership_redemptions) {
    const { data: m } = await sb.from('client_memberships').select('services_remaining').eq('id', r.membership_id).single()
    const rem = { ...((m?.services_remaining ?? {}) as Record<string, number>) }
    rem[r.service_id] = Math.max((Number(rem[r.service_id]) || 0) - 1, 0)
    await sb.from('client_memberships').update({ services_remaining: rem, ...(Object.values(rem).every((v) => Number(v) === 0) ? { status: 'expired' } : {}) }).eq('id', r.membership_id)
    await sb.from('membership_transactions').insert({ owner_id: ownerId, membership_id: r.membership_id, type: 'service_redemption', amount: r.amount, description: `Service redeemed at walk-in: ${r.service_name}` })
  }
  for (const r of p.package_redemptions) {
    const { data: m } = await sb.from('client_packages').select('services_remaining').eq('id', r.client_package_id).single()
    const rem = { ...((m?.services_remaining ?? {}) as Record<string, number>) }
    rem[r.service_id] = Math.max((Number(rem[r.service_id]) || 0) - 1, 0)
    await sb.from('client_packages').update({ services_remaining: rem, ...(Object.values(rem).every((v) => Number(v) === 0) ? { status: 'used' } : {}) }).eq('id', r.client_package_id)
  }
  if (p.balance_use && p.balance_use.amount > 0) {
    const { data: m } = await sb.from('client_memberships').select('balance').eq('id', p.balance_use.membership_id).single()
    await sb.from('client_memberships').update({ balance: Math.max(Number(m?.balance ?? 0) - p.balance_use.amount, 0) }).eq('id', p.balance_use.membership_id)
    await sb.from('membership_transactions').insert({ owner_id: ownerId, membership_id: p.balance_use.membership_id, type: 'balance_credit', amount: p.balance_use.amount, description: 'Balance used for walk-in payment' })
  }
  if (p.appointment_id) await sb.from('appointments').update({ status: 'completed' }).eq('id', p.appointment_id)
  return { transaction_id: null, invoice_no: null, walk_in_id: id, payment_method: payMethod, amount: due, change: 0, cards, created_at: (w as { created_at: string }).created_at }
}
