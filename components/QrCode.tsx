'use client'

import { useMemo } from 'react'
import qrcode from 'qrcode-generator'

/** A QR code drawn as crisp SVG squares (no network, no image upload). */
export function QrCode({ value, size = 180, className, label }: { value: string; size?: number; className?: string; label?: string }) {
  const { n, path } = useMemo(() => {
    const qr = qrcode(0, 'M')
    qr.addData(value)
    qr.make()
    const count = qr.getModuleCount()
    let d = ''
    for (let r = 0; r < count; r++) {
      for (let c = 0; c < count; c++) if (qr.isDark(r, c)) d += `M${c + 4} ${r + 4}h1v1h-1z`
    }
    return { n: count + 8, path: d }
  }, [value])
  return (
    <svg viewBox={`0 0 ${n} ${n}`} width={size} height={size} className={className} role="img" aria-label={label ?? 'QR code'} shapeRendering="crispEdges">
      <rect width={n} height={n} fill="#fff" />
      <path d={path} fill="#111" />
    </svg>
  )
}
