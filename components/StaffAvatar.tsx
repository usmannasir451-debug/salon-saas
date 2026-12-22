'use client'

import { useState } from 'react'

const TONES = ['#ede9fe:#5b21b6', '#dbeafe:#1e40af', '#dcfce7:#166534', '#fef3c7:#92400e', '#fce7f3:#9d174d', '#e0f2fe:#075985', '#f3e8ff:#6b21a8']

function initials(name: string) {
  const w = (name || '?').trim().split(/\s+/).filter(Boolean)
  return (w.length > 1 ? w[0][0] + w[w.length - 1][0] : (w[0] ?? '?').slice(0, 2)).toUpperCase()
}

/** The team member's photo (the same picture everywhere), or a clean initials avatar. A broken link falls back too. */
export function StaffAvatar({ name, photo, size = 36, className = '', ring = false }: {
  name: string; photo?: string | null; size?: number; className?: string; ring?: boolean
}) {
  const [broken, setBroken] = useState(false)
  const tone = TONES[[...(name || '')].reduce((a, c) => a + c.charCodeAt(0), 0) % TONES.length].split(':')
  const style = { width: size, height: size, fontSize: Math.max(10, Math.round(size / 2.7)) }
  const cls = `inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full ${ring ? 'ring-2 ring-white' : ''} ${className}`
  if (photo && !broken) {
    return <img src={photo} alt="" width={size} height={size} onError={() => setBroken(true)} className={`${cls} object-cover`} style={style} />
  }
  return <span aria-hidden className={`${cls} font-semibold`} style={{ ...style, background: tone[0], color: tone[1] }}>{initials(name)}</span>
}
