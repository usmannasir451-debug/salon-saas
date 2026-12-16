'use client'

import type { Paper } from '@/lib/receipt'

/**
 * Print a receipt without leaving the page: loads the print page in a hidden frame, which opens the
 * system print dialog (or prints straight away when Chrome runs with --kiosk-printing). The frame is
 * removed after printing, or after a minute as a fallback.
 */
export function printReceipt(transactionId: string, opts: { paper?: Paper; copies?: number; duplicate?: boolean } = {}) {
  const q = new URLSearchParams({ auto: '1' })
  if (opts.duplicate) q.set('dup', '1')
  if (opts.paper) q.set('paper', opts.paper)
  if (opts.copies && opts.copies > 1) q.set('copies', String(opts.copies))
  const frame = document.createElement('iframe')
  frame.setAttribute('aria-hidden', 'true')
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden'
  frame.src = `/print/receipt/${transactionId}?${q.toString()}`
  let cleaned = false
  const cleanup = () => {
    if (cleaned) return
    cleaned = true
    window.removeEventListener('message', onMsg)
    setTimeout(() => frame.remove(), 500)
  }
  const onMsg = (e: MessageEvent) => { if (e.origin === window.location.origin && e.data?.type === 'sf-printed') cleanup() }
  window.addEventListener('message', onMsg)
  setTimeout(cleanup, 60_000)
  document.body.appendChild(frame)
}

/** Open the printable receipt in a new tab (for A4 invoices or saving as PDF). */
export function openReceipt(transactionId: string, paper: Paper = 'a4', duplicate = false) {
  window.open(`/print/receipt/${transactionId}?paper=${paper}${duplicate ? '&dup=1' : ''}`, '_blank', 'noopener')
}
