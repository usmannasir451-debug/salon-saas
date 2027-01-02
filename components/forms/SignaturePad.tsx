'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { useClientText } from '@/components/ClientWords'

const W = 600, H = 200

/** Sign with a finger, pen or mouse. Gives a small PNG (data URL), or null while empty. People who can't draw can use their typed name. */
export function SignaturePad({ typedName, onChange, invalid }: { typedName: string; onChange: (png: string | null) => void; invalid?: boolean }) {
  const { t } = useClientText()
  const ref = useRef<HTMLCanvasElement>(null)
  const last = useRef<{ x: number; y: number } | null>(null)
  const [empty, setEmpty] = useState(true)

  const ctx = useCallback(() => {
    const c = ref.current?.getContext('2d') ?? null
    if (c) { c.lineWidth = 3; c.lineCap = 'round'; c.lineJoin = 'round'; c.strokeStyle = '#16152b'; c.fillStyle = '#16152b' }
    return c
  }, [])
  useEffect(() => { ctx() }, [ctx])

  // the canvas is always 600×200 inside, whatever its size on screen
  const at = (e: React.PointerEvent) => {
    const r = ref.current!.getBoundingClientRect()
    return { x: ((e.clientX - r.left) / r.width) * W, y: ((e.clientY - r.top) / r.height) * H }
  }
  const down = (e: React.PointerEvent) => {
    if (e.button !== 0) return
    e.currentTarget.setPointerCapture(e.pointerId)
    const p = at(e), c = ctx()
    if (!c) return
    c.beginPath(); c.arc(p.x, p.y, 1.5, 0, Math.PI * 2); c.fill()
    last.current = p
  }
  const move = (e: React.PointerEvent) => {
    if (!last.current) return
    const c = ctx(), p = at(e)
    if (!c) return
    c.beginPath(); c.moveTo(last.current.x, last.current.y); c.lineTo(p.x, p.y); c.stroke()
    last.current = p
  }
  const up = () => {
    if (!last.current) return
    last.current = null
    setEmpty(false)
    onChange(ref.current!.toDataURL('image/png'))
  }
  const wipe = () => { ref.current?.getContext('2d')?.clearRect(0, 0, W, H) }
  const clear = () => { wipe(); setEmpty(true); onChange(null) }
  const typed = () => {
    const c = ctx(), name = typedName.trim()
    if (!c || !name) return
    wipe()
    let size = 64
    do { c.font = `italic ${size}px "Segoe Script", "Snell Roundhand", "Brush Script MT", cursive`; size -= 4 } while (c.measureText(name).width > W - 60 && size > 16)
    c.textBaseline = 'middle'; c.textAlign = 'center'
    c.fillText(name, W / 2, H / 2)
    setEmpty(false)
    onChange(ref.current!.toDataURL('image/png'))
  }

  return (
    <div>
      <div className={`relative overflow-hidden rounded-xl border bg-white ${invalid ? 'border-red-400' : 'border-gray-300'}`}>
        <canvas ref={ref} width={W} height={H} aria-label={t('Signature box')} role="img" className="block aspect-[3/1] w-full touch-none"
          onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} />
        {empty && <p className="pointer-events-none absolute inset-x-0 top-0 bottom-8 flex items-center justify-center px-6 pb-2 text-center text-sm text-gray-400">{t('Sign here with your finger or mouse')}</p>}
        <span className="pointer-events-none absolute inset-x-6 bottom-8 border-b border-dashed border-gray-300" />
      </div>
      <div className="mt-2 flex flex-wrap gap-x-5 text-sm">
        <button type="button" onClick={clear} disabled={empty} className="py-1 font-medium text-gray-700 underline disabled:text-gray-300 disabled:no-underline">{t('Clear')}</button>
        <button type="button" onClick={typed} disabled={!typedName.trim()} className="py-1 text-start font-medium text-gray-700 underline disabled:text-gray-300 disabled:no-underline">{t('Use my typed name as my signature')}</button>
      </div>
    </div>
  )
}
