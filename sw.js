// Offline shell: app files cached; network first so updates arrive quickly.
const CACHE = 'family-receipts-v4';
const SHELL = ['./', 'index.html', 'app.js', 'logic.js', 'config.js', 'manifest.webmanifest', 'icon-180.png', 'icon-192.png',
  'vendor/pdf.min.js', 'vendor/pdf.worker.min.js', 'vendor/supabase.js', 'vendor/jszip.min.js'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return; // never cache cloud data
  e.respondWith(fetch(e.request).then(r => { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); return r; }).catch(() => caches.match(e.request)));
});
