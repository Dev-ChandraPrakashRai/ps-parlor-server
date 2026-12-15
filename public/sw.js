/* NOVYX user service worker: hashed assets/fonts/game covers cache-first,
   navigations network-first (fresh shell), API never cached, admin untouched. */
const CACHE = 'novyx-user-v1'
self.addEventListener('install', (e) => { e.waitUntil(self.skipWaiting()) })
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== CACHE && k.startsWith('novyx-user-')).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()))
})
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url)
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/admin/') || url.pathname.includes('/socket.io/')) return
  if (e.request.mode === 'navigate') {
    e.respondWith(fetch(e.request)
      .then((res) => { const c = res.clone(); caches.open(CACHE).then((cache) => cache.put('/', c)).catch(() => {}); return res })
      .catch(() => caches.match('/')))
    return
  }
  const immutable = url.pathname.includes('/assets/') || url.pathname.includes('/fonts/')
    || url.pathname.includes('/games/') || url.pathname.includes('/branding/')
  if (!immutable) return
  e.respondWith(caches.match(e.request).then((cached) => cached || fetch(e.request).then((res) => {
    if (res.ok) { const c = res.clone(); caches.open(CACHE).then((cache) => cache.put(e.request, c)).catch(() => {}) }
    return res
  })))
})
