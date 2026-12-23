import type { SupabaseClient } from '@supabase/supabase-js'
import { buildInsights, type Facts, type InsightReport } from '@/lib/insights'

/** `branches` (several, or empty for all the user may see) wins over the older single `branch`. */
export type InsightsRange = { from: string; to: string; branch?: string | null; branches?: string[] }

const iso = (d: Date) => d.toISOString().slice(0, 10)

/** The period of the same length that ends the day before `from`. */
export function previousRange(r: InsightsRange): InsightsRange {
  const from = new Date(r.from + 'T00:00:00Z'), to = new Date(r.to + 'T00:00:00Z')
  const days = Math.round((to.getTime() - from.getTime()) / 86400000) + 1
  const pTo = new Date(from); pTo.setUTCDate(pTo.getUTCDate() - 1)
  const pFrom = new Date(pTo); pFrom.setUTCDate(pFrom.getUTCDate() - (days - 1))
  return { from: iso(pFrom), to: iso(pTo), branch: r.branch, branches: r.branches }
}

/** Reads the salon's numbers (permissions are enforced by the database) and builds the insights. */
export async function loadInsights(supabase: SupabaseClient, range: InsightsRange, money: (n: number) => string):
  Promise<{ report: InsightReport; current: Record<string, unknown>; previous: Record<string, unknown> | null } | { error: string }> {
  const branches = range.branches?.length ? range.branches : range.branch ? [range.branch] : null
  // one call: the same revenue and profit definitions as Reports, for one or several branches
  const one = await supabase.rpc('insights_data', { p_from: range.from, p_to: range.to, p_branches: branches })
  if (!one.error && one.data) {
    const d = one.data as { current: Record<string, unknown>; previous: Record<string, unknown>; facts: Facts }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const report = buildInsights({ current: d.current as any, previous: d.previous as any, facts: d.facts, money })
    return { report, current: d.current, previous: d.previous }
  }
  if (one.error && /NOT_ALLOWED|BRANCH_NOT_ALLOWED|BAD_RANGE/.test(one.error.message)) {
    return { error: /BRANCH/.test(one.error.message) ? 'You can only see insights for your own branches.' : /BAD_RANGE/.test(one.error.message) ? 'Choose a period of up to two years.' : 'You don’t have access to business reports.' }
  }
  // before the 20261229a update: the older per-branch functions
  if (branches && branches.length > 1) return { error: 'Run the 20261229a database update in Supabase to see insights for several branches.' }
  const single = branches?.[0] ?? null
  const prev = previousRange(range)
  const [cur, before, facts] = await Promise.all([
    supabase.rpc('pnl_report', { p_from: range.from, p_to: range.to, p_branch: single }),
    supabase.rpc('pnl_report', { p_from: prev.from, p_to: prev.to, p_branch: single }),
    supabase.rpc('insights_facts', { p_from: range.from, p_to: range.to, p_branch: single }),
  ])
  const err = cur.error ?? facts.error
  if (err) {
    if (/insights_facts|pnl_report|function/.test(err.message)) return { error: 'Run the 20261130 database update in Supabase to turn on insights.' }
    if (/NOT_ALLOWED/.test(err.message)) return { error: 'You don’t have access to business reports.' }
    return { error: err.message }
  }
  const current = cur.data as Record<string, unknown>
  const previous = (before.error ? null : before.data) as Record<string, unknown> | null
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const report = buildInsights({ current: current as any, previous: previous as any, facts: facts.data as Facts, money })
  return { report, current, previous }
}
