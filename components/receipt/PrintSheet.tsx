'use client'

import { useEffect } from 'react'
import { ReceiptView } from '@/components/receipt/ReceiptView'
import type { Paper, Receipt } from '@/lib/receipt'

/**
 * Print page body. Thermal rolls: page width = paper width, height follows the receipt (no blank paper after it).
 * auto: opens the print dialog straight away (or prints silently if Chrome runs with --kiosk-printing),
 * then tells the page that opened it that printing is done.
 */
export function PrintSheet({ receipt, paper, copies, auto, showLogo, duplicate = false }: { receipt: Receipt; paper: Paper; copies: number; auto: boolean; showLogo: boolean; duplicate?: boolean }) {
  useEffect(() => {
    if (!auto) return
    const done = () => { try { window.parent?.postMessage({ type: 'sf-printed' }, window.location.origin) } catch { /* standalone tab */ } }
    window.addEventListener('afterprint', done)
    // wait for the logo before printing
    const imgs = Array.from(document.images)
    Promise.all(imgs.map((i) => (i.complete ? Promise.resolve() : new Promise((ok) => { i.onload = i.onerror = ok })))).then(() => setTimeout(() => window.print(), 50))
    return () => window.removeEventListener('afterprint', done)
  }, [auto])
  const size = paper === 'a4' ? 'A4' : `${paper}mm auto`
  const margin = paper === 'a4' ? '15mm' : '2mm 0'
  return (
    <div className="bg-white">
      <style>{`@page { size: ${size}; margin: ${margin}; } html, body { background: #fff !important; } @media screen { body { padding: 16px 0; } }
        .sf-copy + .sf-copy { break-before: page; } .sf-receipt { break-inside: auto; }`}</style>
      {Array.from({ length: copies }, (_, i) => (
        <div key={i} className="sf-copy"><ReceiptView r={receipt} paper={paper} showLogo={showLogo} duplicate={duplicate} /></div>
      ))}
      {!auto && (
        <div className="mt-6 flex justify-center gap-2 print:hidden">
          <button type="button" onClick={() => window.print()} className="h-9 rounded-md bg-[#3c3591] px-4 text-sm font-medium text-white">Print</button>
        </div>
      )}
    </div>
  )
}
