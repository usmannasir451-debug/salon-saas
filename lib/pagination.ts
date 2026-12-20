/** Pagination helpers shared by every long list. Pure — unit-tested. */

export const PAGE_SIZES = [10, 20, 50] as const
export type PageSize = (typeof PAGE_SIZES)[number]
export const DEFAULT_PAGE_SIZE: PageSize = 20

export function clampPage(page: number, total: number, size: number): number {
  const last = Math.max(1, Math.ceil(total / size))
  return Math.min(Math.max(1, Math.floor(page) || 1), last)
}

/** The rows on one page of an already-loaded list. */
export function pageSlice<T>(items: T[], page: number, size: number): T[] {
  const p = clampPage(page, items.length, size)
  return items.slice((p - 1) * size, p * size)
}

/** "21–40 of 135" */
export function rangeLabel(page: number, size: number, total: number): string {
  if (total === 0) return '0 results'
  const p = clampPage(page, total, size)
  return `${(p - 1) * size + 1}–${Math.min(p * size, total)} of ${total.toLocaleString()}`
}

/**
 * Page numbers to show: always the first and last, the current one with a neighbour each side,
 * and '…' for gaps. e.g. (6 of 20) → [1, '…', 5, 6, 7, '…', 20]
 */
export function pageNumbers(page: number, pages: number): (number | '…')[] {
  if (pages <= 7) return Array.from({ length: pages }, (_, i) => i + 1)
  const p = Math.min(Math.max(1, page), pages)
  const set = new Set([1, pages, p - 1, p, p + 1].filter((n) => n >= 1 && n <= pages))
  if (p <= 3) [2, 3, 4].forEach((n) => set.add(n))
  if (p >= pages - 2) [pages - 3, pages - 2, pages - 1].forEach((n) => set.add(n))
  const sorted = [...set].sort((a, b) => a - b)
  const out: (number | '…')[] = []
  sorted.forEach((n, i) => {
    if (i > 0 && n - sorted[i - 1] > 1) out.push('…')
    out.push(n)
  })
  return out
}

export function readPageSize(key: string): PageSize {
  try {
    const v = Number(localStorage.getItem(`sf.pageSize.${key}`))
    return (PAGE_SIZES as readonly number[]).includes(v) ? (v as PageSize) : DEFAULT_PAGE_SIZE
  } catch {
    return DEFAULT_PAGE_SIZE
  }
}
export function savePageSize(key: string, size: PageSize) {
  try { localStorage.setItem(`sf.pageSize.${key}`, String(size)) } catch { /* private mode */ }
}
