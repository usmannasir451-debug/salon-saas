'use client'

export function PrintButton({ label = 'Print or save as PDF' }: { label?: string }) {
  return <button type="button" onClick={() => window.print()} className="h-9 rounded-md border border-[#d6d6df] bg-white px-4 text-sm font-medium text-[#16152b] hover:bg-[#f6f6f9]">{label}</button>
}
