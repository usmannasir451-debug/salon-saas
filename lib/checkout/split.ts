/** A payment method's code as words, for the ones without a name of the salon's own */
export const methodWords = (v: string) => (v === 'prepaid_online' ? 'paid online' : v.replace(/_/g, ' '))

/** A sale paid with several methods (walk_ins.payment_method = 'split', walk_ins.payment_split = [{method, amount}]). */
export type SplitLine = { method: string; amount: number }

/**
 * Share `value` across a sale's payment methods, in proportion to what each method paid.
 * Sales paid with one method return that method with the whole value.
 */
export function shareByMethod(method: string | null | undefined, split: SplitLine[] | null | undefined, value: number): SplitLine[] {
  const lines = Array.isArray(split) ? split.filter((l) => Number(l.amount) > 0) : []
  const paid = lines.reduce((s, l) => s + Number(l.amount), 0)
  if (method !== 'split' || !lines.length || paid <= 0) return [{ method: method || 'cash', amount: value }]
  return lines.map((l) => ({ method: l.method, amount: (value * Number(l.amount)) / paid }))
}

/** Read the split of the sales made on the business days from–to (YYYY-MM-DD); empty if the database doesn't have split payments yet. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function loadSplits(sb: any, ownerId: string, from: string, to: string): Promise<Map<string, SplitLine[]>> {
  const { data, error } = await sb.from('walk_ins').select('id, payment_split').eq('user_id', ownerId).eq('payment_method', 'split')
    .gte('business_date', from).lte('business_date', to)
  const map = new Map<string, SplitLine[]>()
  if (error) return map
  for (const r of (data ?? []) as { id: string; payment_split: SplitLine[] | null }[]) if (Array.isArray(r.payment_split)) map.set(r.id, r.payment_split)
  return map
}
