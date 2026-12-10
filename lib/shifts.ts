/** A shift as the database returns it (shift_summary). expected_cash is missing for cashiers while the shift is open. */
export type ShiftSummary = {
  id: string; status: 'open' | 'closed'; branch_id: string | null; branch: string | null
  opened_at: string; opened_by_name: string | null; opening_float: number; opening_note: string | null
  closed_at: string | null; closed_by_name: string | null; counted_cash: number | null; closing_note: string | null
  expected_cash?: number | null; difference: number | null
  cash_payments: number; cash_in: number; cash_out: number; tips_paid: number
  sales: { count: number; total: number }; refunds: { count: number; total: number }
  gift_cards_sold: number; wallet_topups: number; transactions: number
  by_method: { method: string; type: string; label: string; amount: number }[]
  tips: { staff_id: string; name: string; earned: number; paid: number }[]
  moves: { id: string; kind: 'cash_in' | 'cash_out' | 'tips_payout'; amount: number; reason: string | null; staff_name: string | null; by: string | null; at: string }[]
  salon: { name: string; logo_url: string | null }
  timezone: string; currency: string
}
export type ShiftCurrent = { enabled: boolean; shift: ShiftSummary | null; can_see_expected?: boolean }
export type ShiftRow = {
  id: string; status: 'open' | 'closed'; branch: string | null; opened_at: string; opened_by_name: string | null; closed_at: string | null; closed_by_name: string | null
  opening_float: number; expected_cash: number | null; counted_cash: number | null; difference: number | null; sales: number
}

export const MOVE_LABEL: Record<string, string> = { cash_in: 'Cash in', cash_out: 'Cash out', tips_payout: 'Tips paid' }

export const shiftMoney = (n: number | null | undefined, currency: string) =>
  new Intl.NumberFormat('en', { style: 'currency', currency, maximumFractionDigits: 2 }).format(Number(n) || 0)

export const shiftTime = (iso: string | null, tz: string) =>
  iso ? new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true, timeZone: tz }).format(new Date(iso)) : '—'

/** How the count came out, in words */
export function differenceText(d: number | null | undefined, currency: string) {
  const n = Number(d) || 0
  if (Math.abs(n) < 0.005) return 'Drawer balances'
  return n < 0 ? `${shiftMoney(-n, currency)} short` : `${shiftMoney(n, currency)} over`
}
