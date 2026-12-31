'use client'

import { useEffect, useState, useSyncExternalStore } from 'react'
import { usePathname } from 'next/navigation'
import { Download, Share } from 'lucide-react'
import type { ClientText } from '@/lib/client-i18n'
import { ask, secondary } from './shared'

type InstallEvent = Event & { prompt: () => Promise<unknown> }
let waiting: InstallEvent | null = null
const listeners = new Set<() => void>()
const tell = () => listeners.forEach((f) => f())
if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); waiting = e as InstallEvent; tell() })
  window.addEventListener('appinstalled', () => { waiting = null; tell() })
}
const subscribe = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f) } }

type Kind = 'installed' | 'ready' | 'ios' | 'none'
function kindNow(): Kind {
  if (window.matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone) return 'installed'
  if (waiting) return 'ready'
  return /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1) ? 'ios' : 'none'
}
const useKind = () => useSyncExternalStore(subscribe, kindNow, () => 'none' as Kind)

/** Puts the app on the home screen. On an iPhone only the person can do that, so it says how. */
export function InstallCard({ L, always = false }: { L: ClientText; always?: boolean }) {
  const { t } = L
  const slug = usePathname().split('/')[2]
  const kind = useKind()
  const key = `sf.my.install.${slug}`
  const hidden = useSyncExternalStore(subscribe, () => { try { return localStorage.getItem(key) === '1' } catch { return false } }, () => true)
  useEffect(() => { if ('serviceWorker' in navigator) navigator.serviceWorker.register('/client-sw.js', { scope: `/my/${slug}` }).catch(() => {}) }, [slug])
  if (kind === 'installed' || kind === 'none' || (hidden && !always)) return null
  return (
    <section className="rounded-xl bg-white p-5 ring-1 ring-[#e4e4ea]">
      <p className="font-semibold">{t('Keep this on your home screen')}</p>
      {kind === 'ios'
        ? <p className="mt-1 text-sm text-[#5c5b73]">{t('In Safari, tap Share, then “Add to Home Screen”. It opens like an app.')} <Share className="inline size-4 align-text-bottom" aria-hidden /></p>
        : <p className="mt-1 text-sm text-[#5c5b73]">{t('It opens like an app and takes almost no space.')}</p>}
      <div className="mt-3 flex flex-wrap gap-2">
        {kind === 'ready' && <button type="button" onClick={async () => { const e = waiting; waiting = null; await e?.prompt(); tell() }} className={secondary}><Download className="size-4" aria-hidden />{t('Install')}</button>}
        {!always && <button type="button" onClick={() => { try { localStorage.setItem(key, '1') } catch { /* private mode */ } tell() }} className="h-11 px-3 text-sm font-medium text-[#5c5b73]">{t('Not now')}</button>}
      </div>
    </section>
  )
}

const bytes = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))
type PushState = 'checking' | 'on' | 'off' | 'blocked' | 'unsupported'

export function NotificationsRow({ slug, pushKey, L }: { slug: string; pushKey: string; L: ClientText }) {
  const { t } = L
  const kind = useKind()
  const [state, setState] = useState<PushState>('checking')
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    const set = (s: PushState) => { if (live) setState(s) }
    void (async () => {
      if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return set('unsupported')
      if (Notification.permission === 'denied') return set('blocked')
      const reg = await navigator.serviceWorker.getRegistration(`/my/${slug}`).catch(() => undefined)
      set(await reg?.pushManager.getSubscription().catch(() => null) ? 'on' : 'off')
    })()
    return () => { live = false }
  }, [slug])

  async function turn(on: boolean) {
    setError(null)
    try {
      const reg = await navigator.serviceWorker.register('/client-sw.js', { scope: `/my/${slug}` })
      if (!on) {
        await (await reg.pushManager.getSubscription())?.unsubscribe()
        setError(await ask(slug, { action: 'push_off' })); setState('off')
        return
      }
      if (await Notification.requestPermission() !== 'granted') { setState(Notification.permission === 'denied' ? 'blocked' : 'off'); return }
      setState('checking')
      if (!reg.active) await new Promise<void>((done) => { const w = reg.installing ?? reg.waiting; if (!w) return done(); w.addEventListener('statechange', () => { if (w.state === 'activated') done() }); setTimeout(done, 5000) })
      const sub = (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(pushKey) })).toJSON()
      const err = await ask(slug, { action: 'push_on', endpoint: sub.endpoint, p256dh: sub.keys?.p256dh, auth: sub.keys?.auth, lang: L.lang })
      setError(err); setState(err ? 'off' : 'on')
    } catch { setState('off'); setError('This browser couldn’t turn on notifications.') }
  }
  // an iPhone only allows notifications once the app is on the home screen
  if (state === 'unsupported' && kind !== 'ios') return null
  const hint = state === 'blocked' ? t('Notifications are blocked. Allow them for this site in your phone’s settings.')
    : state === 'unsupported' ? t('Add the app to your home screen first, then open it from there.') : t('We remind you before each appointment.')
  return (
    <label className="flex items-center gap-4 px-5 py-4">
      <span className="min-w-0 flex-1"><span className="block font-medium">{t('Appointment reminders on this phone')}</span><span className="block text-[13px] text-[#5c5b73]">{error ? t(error) : hint}</span></span>
      <input type="checkbox" className="size-5 accent-[#3c3591]" checked={state === 'on'} disabled={state !== 'on' && state !== 'off'} onChange={(e) => void turn(e.target.checked)} />
    </label>
  )
}
