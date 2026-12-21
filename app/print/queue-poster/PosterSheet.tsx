'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { QrCode } from '@/components/QrCode'
import { checkinUrl, POSTER_SIZES, type PosterData, type PosterSize } from '@/lib/queue'

// paper sizes in mm and the type size that suits each
const PAPER: Record<PosterSize, { w: number; h: number; base: string; qr: string }> = {
  a4: { w: 210, h: 297, base: '15pt', qr: '105mm' },
  a5: { w: 148, h: 210, base: '10.5pt', qr: '74mm' },
  a6: { w: 105, h: 148, base: '7.5pt', qr: '52mm' },
}

export default function PosterSheet({ data, size, branchId }: { data: PosterData; size: PosterSize; branchId: string | null }) {
  const [origin, setOrigin] = useState('')
  useEffect(() => { setOrigin(window.location.origin) }, [])
  const p = PAPER[size]
  const brand = data.color || '#3c3591'
  const url = data.slug && origin ? checkinUrl(origin, data.slug, data.branch_slug) : null
  const shortUrl = url?.replace(/^https?:\/\//, '')
  const q = (s: PosterSize) => `/print/queue-poster?${new URLSearchParams({ ...(branchId ? { branch: branchId } : {}), size: s })}`

  return (
    <main className="min-h-screen bg-[#f4f4f6] px-3 py-6 print:bg-white print:p-0">
      <style>{`@page { size: ${size.toUpperCase()}; margin: 0; } @media print { html, body { background: #fff !important; } }`}</style>

      <div className="mx-auto mb-5 flex max-w-xl flex-wrap items-center justify-center gap-2 print:hidden">
        {POSTER_SIZES.map((s) => (
          <Link key={s.key} href={q(s.key)} className={`rounded-lg border px-3 py-2 text-sm ${s.key === size ? 'border-[#3c3591] bg-[#3c3591] text-white' : 'border-gray-300 bg-white text-gray-800'}`}>
            {s.label} <span className={s.key === size ? 'text-white/80' : 'text-gray-500'}>· {s.hint}</span>
          </Link>
        ))}
        <button type="button" onClick={() => window.print()} disabled={!url} className="h-10 rounded-lg bg-gray-900 px-5 text-sm font-semibold text-white disabled:opacity-40">Print or save as PDF</button>
      </div>

      {!data.slug && <p className="mx-auto mb-4 max-w-xl rounded-lg bg-amber-50 p-3 text-center text-sm text-amber-900 print:hidden">Your booking link is off, so there’s nothing to scan yet. Turn it on in Settings → Online booking.</p>}
      {data.slug && !data.checkin_enabled && <p className="mx-auto mb-4 max-w-xl rounded-lg bg-amber-50 p-3 text-center text-sm text-amber-900 print:hidden">Self check-in is off for this location — customers who scan will only see “Book for later”. Turn it on in Queue → Check-in settings.</p>}

      <article className="mx-auto flex flex-col items-center bg-white text-center text-gray-900 shadow-sm ring-1 ring-[#e4e4ea] print:shadow-none print:ring-0"
        style={{ width: `${p.w}mm`, height: `${p.h}mm`, fontSize: p.base, padding: '9% 8% 7%', boxSizing: 'border-box', breakInside: 'avoid', fontFamily: 'var(--font-sans, ui-sans-serif, system-ui)' }}>
        <div className="flex items-center gap-[0.6em]">
          {data.logo && <img src={data.logo} alt="" style={{ height: '2.6em', maxWidth: '8em', objectFit: 'contain' }} />}
          <div className="text-left">
            <p style={{ fontSize: '1.35em', fontWeight: 700, lineHeight: 1.15 }}>{data.name}</p>
            {data.branch && <p style={{ fontSize: '0.85em', color: '#555' }}>{data.branch.name}</p>}
          </div>
        </div>

        <h1 style={{ marginTop: '1.2em', fontSize: '2.7em', fontWeight: 800, lineHeight: 1.05, letterSpacing: '-0.02em', color: brand }}>Skip the wait</h1>
        <p style={{ marginTop: '0.3em', fontSize: '1.15em', color: '#333' }}>Scan to join the queue</p>

        <div style={{ marginTop: '1em', padding: '0.5em', border: `0.18em solid ${brand}`, borderRadius: '0.8em' }}>
          {url ? <QrCode value={url} size={400} label="Scan to join the queue" className="block" /> : <div style={{ width: p.qr, height: p.qr }} />}
        </div>
        <style>{`article svg[role="img"] { width: ${p.qr}; height: ${p.qr}; }`}</style>

        <ol className="text-left" style={{ marginTop: '1.3em', fontSize: '0.95em', lineHeight: 1.35, display: 'grid', gap: '0.45em', maxWidth: '22em' }}>
          {['Scan the code with your phone camera', 'Choose your service and who you’d like', 'Wait nearby — we’ll call your number'].map((s, i) => (
            <li key={s} className="flex items-start gap-[0.6em]">
              <span style={{ flex: 'none', width: '1.6em', height: '1.6em', borderRadius: '50%', background: brand, color: '#fff', fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '0.85em' }}>{i + 1}</span>
              <span>{s}</span>
            </li>
          ))}
        </ol>

        <p style={{ marginTop: 'auto', fontSize: '0.75em', color: '#666', wordBreak: 'break-all' }}>{shortUrl}</p>
      </article>
    </main>
  )
}
