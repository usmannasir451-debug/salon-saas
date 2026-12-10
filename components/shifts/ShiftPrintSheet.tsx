'use client'

import { useEffect } from 'react'
import { ShiftReportView } from '@/components/shifts/ShiftReportView'
import type { ShiftSummary } from '@/lib/shifts'

/** Shift report on its own page, sized for the printer; auto=true opens the print dialog (A4 → "Save as PDF" makes a PDF). */
export function ShiftPrintSheet({ s, paper, auto }: { s: ShiftSummary; paper: '80' | '58' | 'a4'; auto: boolean }) {
  useEffect(() => { if (auto) setTimeout(() => window.print(), 100) }, [auto])
  return (
    <div className="bg-white">
      <style>{`@page { size: ${paper === 'a4' ? 'A4' : `${paper}mm auto`}; margin: ${paper === 'a4' ? '15mm' : '2mm 0'}; } html, body { background: #fff !important; } @media screen { body { padding: 16px 0; } }`}</style>
      <ShiftReportView s={s} paper={paper} />
    </div>
  )
}
