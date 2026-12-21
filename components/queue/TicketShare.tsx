'use client'

import { useEffect, useState } from 'react'
import { Check, Copy, Share2 } from 'lucide-react'
import { QrCode } from '@/components/QrCode'

/** Copy link, the phone's own Share sheet (WhatsApp, SMS…), and a QR code to scan. Nothing is sent by us. */
export function TicketShare({ url, title, text, brand, showQr = true, big = false, actions = true }: {
  url: string; title: string; text: string; brand: string; showQr?: boolean; big?: boolean
  /** false on a shared screen (the salon tablet): copying there helps nobody */
  actions?: boolean
}) {
  const [copied, setCopied] = useState(false)
  const [canShare, setCanShare] = useState(false)
  useEffect(() => { setCanShare(typeof navigator !== 'undefined' && typeof navigator.share === 'function') }, [])

  async function copy() {
    try {
      await navigator.clipboard.writeText(url)
    } catch {
      // older browsers: select a hidden field
      const el = document.createElement('textarea')
      el.value = url; el.setAttribute('readonly', ''); el.style.position = 'fixed'; el.style.opacity = '0'
      document.body.appendChild(el); el.select()
      try { document.execCommand('copy') } catch { /* nothing else to try */ }
      el.remove()
    }
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }
  async function share() {
    try { await navigator.share({ title, text, url }) } catch { /* closed the share sheet */ }
  }

  const btn = `inline-flex flex-1 items-center justify-center gap-2 rounded-xl border bg-white font-semibold ${big ? 'px-5 py-4 text-lg' : 'px-4 py-3 text-sm'}`
  return (
    <div>
      {showQr && (
        <div className="flex flex-col items-center">
          <div className="rounded-2xl bg-white p-3 shadow-sm ring-1 ring-gray-200"><QrCode value={url} size={big ? 220 : 170} label="Scan to follow your place in the queue" /></div>
          <p className={`mt-2 text-center text-gray-500 ${big ? 'text-base' : 'text-xs'}`}>Scan with your phone camera to follow your place live</p>
        </div>
      )}
      {actions && <>
      <div className={`flex gap-2 ${showQr ? 'mt-4' : ''}`}>
        <button type="button" onClick={copy} className={btn} style={{ borderColor: '#e6e5ef', color: '#111827' }}>
          {copied ? <Check className="h-4 w-4 text-green-600" /> : <Copy className="h-4 w-4" />} {copied ? 'Link copied' : 'Copy link'}
        </button>
        {canShare && (
          <button type="button" onClick={share} className={btn} style={{ borderColor: brand, background: brand, color: 'white' }}>
            <Share2 className="h-4 w-4" /> Share
          </button>
        )}
      </div>
      <p className={`mt-2 break-all text-center text-gray-400 ${big ? 'text-sm' : 'text-xs'}`}>{url}</p>
      </>}
    </div>
  )
}
