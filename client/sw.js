// Vite injects the exact public shell and revision at build time.
const shell = __SHELL__
const cacheName = 'krikbuzz-shell-' + __REVISION__
self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(shell)).then(() => self.skipWaiting()))
})
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith('krikbuzz-shell-') && name !== cacheName) await caches.delete(name)
    }
    await self.clients.claim()
  })())
})
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url)
  if (url.origin !== self.location.origin || event.request.method !== 'GET') return
  const path = url.pathname === '/index.html' ? '/' : url.pathname
  if (!shell.includes(path)) return
  if (path === '/') {
    event.respondWith(
      fetch(event.request)
        .then(res => {
          if (res.ok) caches.open(cacheName).then(cache => cache.put('/', res.clone()))
          return res
        })
        .catch(() => caches.match('/'))
    )
    return
  }
  event.respondWith(caches.open(cacheName).then(async cache => (await cache.match(path)) || fetch(event.request)))
})

self.addEventListener('push', event => {
  let data = { title: 'WICKET!', body: 'A wicket just fell in the live match.', tag: 'wicket', url: '/' }
  try {
    if (event.data) data = { ...data, ...event.data.json() }
  } catch { /* Use default alert text. */ }
  event.waitUntil(
    self.registration.showNotification(data.title, {
      body: data.body,
      icon: '/icon.svg',
      badge: '/icon.svg',
      tag: data.tag,
      renotify: true,
      data: { url: data.url || '/' }
    })
  )
})

self.addEventListener('notificationclick', event => {
  event.notification.close()
  const targetUrl = event.notification.data?.url || '/'
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
      for (const client of list) {
        if ('focus' in client) return client.focus()
      }
      return self.clients.openWindow(targetUrl)
    })
  )
})
