'use client'

import { useEffect, useMemo, useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { cn } from '@/lib/utils'
import { clampPage, pageNumbers, pageSlice, PAGE_SIZES, rangeLabel, readPageSize, savePageSize, type PageSize } from '@/lib/pagination'

/**
 * Page state for a list that's already loaded. The page goes back to 1 whenever `resetKey` changes
 * (search, filters, sort), and the chosen page size is remembered per list (`key`).
 */
export function usePaged<T>(items: T[], key: string, resetKey: unknown = null) {
  const [size, setSizeState] = useState<PageSize>(20)
  const [page, setPage] = useState(1)
  const reset = JSON.stringify(resetKey ?? null)
  useEffect(() => { setSizeState(readPageSize(key)) }, [key])
  useEffect(() => { setPage(1) }, [reset])
  const p = clampPage(page, items.length, size)
  const rows = useMemo(() => pageSlice(items, p, size), [items, p, size])
  const setSize = (s: PageSize) => { setSizeState(s); savePageSize(key, s); setPage(1) }
  return { rows, page: p, size, total: items.length, setPage, setSize }
}

/** Page size, "21–40 of 135", Previous / numbers / Next. Hidden while everything fits on one page of 10. */
export function Pagination({ page, size, total, onPage, onSize, label = 'results', one, className }: {
  page: number; size: PageSize; total: number; onPage: (p: number) => void; onSize: (s: PageSize) => void
  /** plural, e.g. "orders"; `one` is the singular when it isn't just without the final s */
  label?: string; one?: string; className?: string
}) {
  if (total <= PAGE_SIZES[0]) return total > 0 ? <p className={cn('px-1 py-2 text-[12.5px] text-gray-500', className)}>{total.toLocaleString()} {total === 1 ? (one ?? label.replace(/s$/, '')) : label}</p> : null
  const pages = Math.max(1, Math.ceil(total / size))
  const cur = clampPage(page, total, size)
  const go = (n: number) => onPage(clampPage(n, total, size))
  const btn = 'inline-flex h-8 min-w-8 items-center justify-center rounded-lg px-2 text-[13px] font-medium transition disabled:pointer-events-none disabled:opacity-40'
  return (
    <nav aria-label="Pages" className={cn('flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-1 py-2 text-[12.5px] text-gray-500', className)}>
      <div className="flex items-center gap-3">
        <span className="tabular-nums">{rangeLabel(cur, size, total)} {label}</span>
        <label className="flex items-center gap-1.5">
          <span className="hidden sm:inline">Show</span>
          <select value={size} onChange={(e) => onSize(Number(e.target.value) as PageSize)} aria-label="Rows per page"
            className="h-8 rounded-lg border border-input bg-card px-1.5 text-[13px] text-gray-800 outline-none focus-visible:ring-4 focus-visible:ring-[#6a5fc9]/15">
            {PAGE_SIZES.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </label>
      </div>
      {pages > 1 && (
        <div className="flex items-center gap-1">
          <button type="button" className={cn(btn, 'gap-0.5 text-gray-700 hover:bg-[#f1f0f7]')} onClick={() => go(cur - 1)} disabled={cur <= 1} aria-label="Previous page">
            <ChevronLeft className="size-4" /><span className="hidden sm:inline">Previous</span>
          </button>
          {pageNumbers(cur, pages).map((n, i) => n === '…'
            ? <span key={`g${i}`} className="px-1 text-gray-400">…</span>
            : <button key={n} type="button" onClick={() => go(n)} aria-current={n === cur ? 'page' : undefined} aria-label={`Page ${n}`}
                className={cn(btn, n === cur ? 'bg-[#1f1d4f] text-white dark:bg-white dark:text-[#1f1d4f]' : 'text-gray-700 hover:bg-[#f1f0f7]')}>{n}</button>)}
          <button type="button" className={cn(btn, 'gap-0.5 text-gray-700 hover:bg-[#f1f0f7]')} onClick={() => go(cur + 1)} disabled={cur >= pages} aria-label="Next page">
            <span className="hidden sm:inline">Next</span><ChevronRight className="size-4" />
          </button>
        </div>
      )}
    </nav>
  )
}
