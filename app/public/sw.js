// HYBRID DJ PRO service worker: makes the installed app start and run offline.
//  - App shell, scripts, the engine (.wasm) and icons: cached on first use; navigations are
//    network-first (a new version is picked up when online) with the cached shell as fallback.
//  - Hashed build assets never change, so they are served cache-first.
//  - Music files never pass through here: they are read from disk / IndexedDB by the page.
//  - The stem service (another origin, localhost) is never cached.
const CACHE = 'hdj-v1';
const SHELL = ['./', './index.html', './manifest.webmanifest', './icons/icon.svg', './icons/icon-192.png', './engine/hdj-engine.wasm'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()),
  );
});

const put = async (req, res) => {
  if (res && (res.ok || res.type === 'opaque')) (await caches.open(CACHE)).put(req, res.clone());
  return res;
};

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const fonts = url.host === 'fonts.googleapis.com' || url.host === 'fonts.gstatic.com';
  if (url.origin !== self.location.origin && !fonts) return; // stem service etc.
  if (req.mode === 'navigate') {
    e.respondWith(fetch(req).then((r) => put('./index.html', r)).catch(async () => (await caches.match('./index.html')) ?? Response.error()));
    return;
  }
  if (url.pathname.includes('/assets/') || fonts) {
    // immutable (content-hashed) or third-party fonts: cache first
    e.respondWith(caches.match(req).then((hit) => hit ?? fetch(req).then((r) => put(req, r))));
    return;
  }
  // everything else (engine wasm, icons, manifest): network first, cache as offline fallback
  e.respondWith(fetch(req).then((r) => put(req, r)).catch(async () => (await caches.match(req)) ?? Response.error()));
});
