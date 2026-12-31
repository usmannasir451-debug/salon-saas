'use client'

import { useEffect } from 'react'
import { FormReadout } from '@/components/forms/FormReadout'
import type { FormDetail } from '@/lib/forms'

export default function FormSheet({ d, auto }: { d: FormDetail; auto: boolean }) {
  useEffect(() => { if (auto) setTimeout(() => window.print(), 150) }, [auto])
  return (
    <div className="mx-auto max-w-[720px] bg-white p-6 print:p-0">
      <style>{'@page { size: A4; margin: 15mm; } html, body { background: #fff !important; }'}</style>
      <header className="mb-5 flex items-start justify-between gap-4 border-b border-gray-300 pb-4">
        <div>
          <h1 className="text-xl font-semibold text-gray-900">{d.name}</h1>
          <p className="mt-1 text-sm text-gray-600">{d.client_name}{d.client_phone ? ` · ${d.client_phone}` : ''}</p>
        </div>
        <div className="text-right text-sm text-gray-600"><p className="font-semibold text-gray-900">{d.business.name}</p>{d.business.address && <p>{d.business.address}</p>}{d.business.phone && <p>{d.business.phone}</p>}</div>
      </header>
      <FormReadout d={d} />
    </div>
  )
}
