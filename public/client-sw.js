// The client app's background script: shows notifications, and a short message when there's no connection.
// It never stores a page: visits and balances are private.
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()))
self.addEventListener('fetch', (e) => {
  if (e.request.mode !== 'navigate') return
  e.respondWith(fetch(e.request).catch(() => new Response(
    '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Offline</title><body style="margin:0;display:grid;place-items:center;min-height:100vh;background:#f4f4f6;font:16px system-ui;color:#16152b;text-align:center"><div style="padding:24px"><p style="font-size:19px;font-weight:600">You’re offline<br><span lang="ar" dir="rtl">لا يوجد اتصال بالإنترنت</span></p><button onclick="location.reload()" style="margin-top:8px;height:44px;padding:0 20px;border:0;border-radius:8px;background:#3c3591;color:#fff;font:600 15px system-ui">Try again · حاول مجددًا</button></div>',
    { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } })))
})
self.addEventListener('push', (e) => {
  let d = {}
  try { d = e.data.json() } catch {}
  e.waitUntil(self.registration.showNotification(d.title || 'Your salon', { body: d.body || '', icon: d.icon, badge: d.icon, tag: d.tag, dir: 'auto', data: { url: d.url || '/' } }))
})
self.addEventListener('notificationclick', (e) => {
  e.notification.close()
  const url = new URL(e.notification.data?.url || '/', self.location.origin)
  if (url.origin !== self.location.origin) return
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((all) => {
    const open = all.find((c) => new URL(c.url).pathname === url.pathname)
    return open ? open.focus() : self.clients.openWindow(url.href)
  }))
})
