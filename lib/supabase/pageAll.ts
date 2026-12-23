/**
 * Fetch every row of a query, a page at a time.
 *
 * Supabase/PostgREST caps any single request at a fixed number of rows
 * (1,000 by default) and does so silently — a busy salon with more than that
 * many sales in the period would otherwise have its revenue under-counted with
 * no error. This pages through the whole result so client-side totals are
 * complete at any volume.
 *
 * Pass a factory that builds the query fresh each call (a PostgREST builder is
 * single-use). Returns { data } so it drops in where a normal query result was.
 */
const PAGE = 1000

type Pageable<T> = PromiseLike<{ data: T[] | null; error: unknown }> & {
  range: (from: number, to: number) => Pageable<T>
}

export async function pageAll<T>(make: () => Pageable<T>): Promise<{ data: T[]; error: unknown }> {
  const out: T[] = []
  let from = 0
  for (;;) {
    const { data, error } = await make().range(from, from + PAGE - 1)
    if (error) return { data: out, error }
    const rows = data ?? []
    out.push(...rows)
    if (rows.length < PAGE) break
    from += PAGE
    if (from > 500_000) break // hard safety stop
  }
  return { data: out, error: null }
}
