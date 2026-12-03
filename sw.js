// Cache de l'app pour un lancement instantané (et hors ligne).
const CACHE = 'mesmots-v1.4.0';
const SHELL = ['./', 'index.html', 'style.css', 'app.js', 'config.js', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/apple-touch-icon.png'];
const SDK = 'https://www.gstatic.com/firebasejs/';

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.href.startsWith(SDK)) {
    // SDK Firebase versionné : cache d'abord
    e.respondWith(caches.match(req).then((hit) => hit || fetch(req).then((res) => {
      const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); return res;
    })));
    return;
  }
  if (url.origin !== location.origin) return;
  // fichiers de l'app : réseau d'abord (mises à jour), cache si hors ligne
  // (si le site renvoie une erreur, ex. 404 pendant un renommage, on garde la version en cache)
  const fromCache = () => caches.match(req, { ignoreSearch: true }).then((r) => r || caches.match('index.html'));
  e.respondWith(fetch(req, { cache: 'no-store' }).then((res) => {
    if (!res.ok) return fromCache().then((r) => r || res);
    const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); return res;
  }).catch(fromCache));
});
