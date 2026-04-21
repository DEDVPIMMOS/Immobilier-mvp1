// TOIT — Service Worker v2
const CACHE_NAME = 'toit-v2';
const HTML_PAGES = [
  '/upload.html', '/dashboard-frontend.html', '/login.html',
  '/job.html', '/actions.html', '/dossier-ab.html', '/404.html',
];
const STATIC = ['/img/logo-toit.png', '/manifest.json'];

// Install : pré-cache les assets statiques seulement
self.addEventListener('install', function(e) {
  e.waitUntil(
    caches.open(CACHE_NAME).then(function(cache) {
      return cache.addAll(STATIC).catch(function() {});
    })
  );
  self.skipWaiting();
});

// Activate : nettoie anciens caches
self.addEventListener('activate', function(e) {
  e.waitUntil(
    caches.keys().then(function(keys) {
      return Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k)));
    })
  );
  self.clients.claim();
});

self.addEventListener('fetch', function(e) {
  const url = new URL(e.request.url);

  // Ignore cross-origin, API, and non-GET
  if (e.request.method !== 'GET') return;
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/files/')) return;

  // Stratégie HTML : Network-first, fallback cache (toujours version fraîche)
  if (e.request.destination === 'document' || HTML_PAGES.includes(url.pathname)) {
    e.respondWith(
      fetch(e.request)
        .then(function(r) {
          if (r.ok) {
            const clone = r.clone();
            caches.open(CACHE_NAME).then(c => c.put(e.request, clone));
          }
          return r;
        })
        .catch(function() {
          return caches.match(e.request).then(function(cached) {
            return cached || caches.match('/404.html');
          });
        })
    );
    return;
  }

  // Stratégie assets (images, fonts) : Cache-first
  e.respondWith(
    caches.match(e.request).then(function(cached) {
      if (cached) return cached;
      return fetch(e.request).then(function(r) {
        if (r.ok) {
          const clone = r.clone();
          caches.open(CACHE_NAME).then(c => c.put(e.request, clone));
        }
        return r;
      });
    })
  );
});

// Notification click → ouvre/focus la fenêtre sur l'URL du CR
self.addEventListener('notificationclick', function(e) {
  e.notification.close();
  const url = e.notification.data?.url || '/dashboard-frontend.html';
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function(clients) {
      // Si une fenêtre TOIT est déjà ouverte → focus + navigate
      for (const client of clients) {
        if (client.url.includes(self.location.origin)) {
          client.focus();
          if ('navigate' in client) client.navigate(url);
          return;
        }
      }
      // Sinon ouvrir une nouvelle fenêtre
      self.clients.openWindow(url);
    })
  );
});
