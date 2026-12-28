// Offline-Unterstützung: erst Netz, bei fehlender Verbindung aus dem Zwischenspeicher
const CACHE = 'dienstplan-v4';
const FILES = ['./', 'index.html', 'css/tokens.css', 'css/app.css', 'js/app.js', 'js/data.js', 'js/rules.js', 'js/generator.js', 'js/demo.js', 'vendor/xlsx.bundle.js', 'manifest.webmanifest', 'icon.svg'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith('dienstplan-') && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(fetch(e.request).then((r) => { if (r.ok) { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); } return r; }).catch(() => caches.open(CACHE).then((c) => c.match(e.request, { ignoreSearch: true }))));
});
