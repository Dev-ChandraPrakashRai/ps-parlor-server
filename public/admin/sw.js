/* NOVYX Admin service worker.
   - /api/ + socket.io: NEVER cached (live data always from network).
   - Hashed build assets (/assets/*) + fonts: cache-first (immutable names,
     a new deploy = new filenames).
   - Navigations (app shell): network-first, cache fallback offline.
   - Everything else same-origin: stale-while-revalidate.
   Push -> notification. */
const CACHE = 'novyx-admin-v2'
const SCOPE = self.registration.scope // e.g. https://host/admin/

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE)
      .then((c) => c.addAll([SCOPE, `${SCOPE}manifest.webmanifest`, `${SCOPE}icons/icon-192.png`]))
      .catch(() => {})
      .then(() => self.skipWaiting()),
  )
})

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  )
})

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url)
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return
  if (url.pathname.startsWith('/api/') || url.pathname.includes('/socket.io/')) return // never cache API

  if (e.request.mode === 'navigate') {
    e.respondWith(
      fetch(e.request)
        .then((res) => {
          const copy = res.clone()
          caches.open(CACHE).then((c) => c.put(SCOPE, copy)).catch(() => {})
          return res
        })
        .catch(() => caches.match(SCOPE)),
    )
    return
  }

  const immutable = url.pathname.includes('/assets/') || url.pathname.includes('/fonts/')
  if (immutable) {
    e.respondWith(
      caches.match(e.request).then((cached) => cached || fetch(e.request).then((res) => {
        if (res.ok) {
          const copy = res.clone()
          caches.open(CACHE).then((c) => c.put(e.request, copy)).catch(() => {})
        }
        return res
      })),
    )
    return
  }

  // Static assets: stale-while-revalidate
  e.respondWith(
    caches.match(e.request).then((cached) => {
      const network = fetch(e.request)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone()
            caches.open(CACHE).then((c) => c.put(e.request, copy)).catch(() => {})
          }
          return res
        })
        .catch(() => cached)
      return cached || network
    }),
  )
})

self.addEventListener('push', (e) => {
  let data = {}
  try { data = e.data ? e.data.json() : {} } catch { data = { body: e.data ? e.data.text() : '' } }
  const title = data.title || 'NOVYX Admin'
  const url = data.url || (data.bookingCode ? `${SCOPE}bookings/${data.bookingCode}` : `${SCOPE}bookings`)
  e.waitUntil(self.registration.showNotification(title, {
    body: data.body || data.message || 'Naya alert aaya hai',
    icon: `${SCOPE}icons/icon-192.png`,
    badge: `${SCOPE}icons/icon-192.png`,
    tag: data.id || data.bookingCode || 'novyx-alert',
    data: { url },
  }))
})

self.addEventListener('notificationclick', (e) => {
  e.notification.close()
  const target = (e.notification.data && e.notification.data.url) || `${SCOPE}bookings`
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if (client.url.startsWith(SCOPE) && 'focus' in client) {
          if ('navigate' in client) client.navigate(target).catch(() => {})
          return client.focus()
        }
      }
      return self.clients.openWindow(target)
    }),
  )
})
