/** Online deposits: what the browser may work out. The database decides (deposit_for in 20261231k_online_payments.sql). Pure — unit-tested. */

export type DepositInfo = { kind: 'percent' | 'fixed'; value: number; refund_hours: number; max: number; minimum: number; decimals: number }

/** What the client pays now for a booking of `total`. 0 = nothing to pay online. Keep in step with deposit_for(). */
export function depositFor(d: DepositInfo | null | undefined, total: number): number {
  if (!d || !(total >= d.minimum)) return 0
  const f = 10 ** d.decimals
  const want = d.kind === 'fixed' ? d.value : (total * Math.min(d.value, 100)) / 100
  const amount = Math.max(d.minimum, Math.round((Math.min(want, total, d.max) + Number.EPSILON) * f) / f)
  return amount > total || amount > d.max ? 0 : amount
}

/** What booking_payment() tells the client about their booking's payment. */
export type BookingPayment = {
  status: 'waiting' | 'paid' | 'expired' | 'refunded' | 'disputed' | 'lost'
  amount: number; currency: string; refunded: number; used: number; left: number
  pay_url: string | null; expires_at: string; refund_hours: number; refundable: boolean; test: boolean
}
