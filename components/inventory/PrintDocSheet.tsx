'use client'

import { useEffect } from 'react'
import { PurchaseDocView } from './PurchaseDocView'
import type { PurchaseDoc } from '@/lib/purchase-orders'

/** A PO or GRN on its own A4 page, with a Print button (auto=1 opens the print dialog straight away). */
export function PrintDocSheet({ doc, auto = false, showStatus = true }: { doc: PurchaseDoc; auto?: boolean; showStatus?: boolean }) {
  useEffect(() => {
    if (!auto) return
    const imgs = Array.from(document.images)
    Promise.all(imgs.map((i) => (i.complete ? Promise.resolve() : new Promise((ok) => { i.onload = i.onerror = ok })))).then(() => setTimeout(() => window.print(), 50))
  }, [auto])
  return (
    <main className="min-h-screen bg-[#f4f4f6] px-3 py-8 print:bg-white print:p-0">
      <style>{'@page { size: A4; margin: 15mm; } @media print { html, body { background: #fff !important; } }'}</style>
      <div className="mx-auto max-w-[794px] rounded-xl shadow-sm ring-1 ring-[#e4e4ea] print:rounded-none print:shadow-none print:ring-0">
        <PurchaseDocView doc={doc} showStatus={showStatus} />
      </div>
      <div className="mt-5 flex justify-center print:hidden">
        <button type="button" onClick={() => window.print()} className="h-10 rounded-lg bg-[#3c3591] px-5 text-sm font-semibold text-white">Print or save as PDF</button>
      </div>
    </main>
  )
}
