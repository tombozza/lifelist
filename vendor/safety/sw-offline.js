/* COPY of sites/_shared/safety/sw-offline.js — edit the source there and run node _shared/sync.mjs */
// The service worker half of offline (2 Dec 2026; the page half is offline.js). Opens the app from its saved
// copy with no signal, and after a few seconds on a crawling one, so the phone never sits on a blank screen.
// Network first, so a new version always comes through when there is signal. Never touches /api/: data is the
// app's own business (People behind a lock must not outlive it in a cache).
//
// In the app's sw.js:
//   importScripts('./vendor/safety/sw-offline.js');
//   offlineWorker({ cache: 'my-app-v12', assets: ['./', './index.html', './app.js', …] });
// Bump the cache name whenever an asset changes. Options:
//   wait      ms to wait for the network before answering from the saved copy (default 4000)
//   fallback  the page to show for any page that isn't saved (default './index.html')
//   images    a RegExp of other sites' pictures to keep too, e.g. the App Hub's tile icons (default none)
//   skip      a function(url) → true for requests to leave alone (default: /api/ on this site)
(function (g) {
  function offlineWorker(o) {
    const cacheName = o.cache;
    const wait = o.wait == null ? 4000 : o.wait;
    const fallback = o.fallback || './index.html';
    const skip = o.skip || ((u) => u.origin === g.location.origin && u.pathname.startsWith('/api/'));
    g.addEventListener('install', (e) => {
      e.waitUntil(g.caches.open(cacheName).then((c) => c.addAll(o.assets || [])));
      g.skipWaiting();
    });
    g.addEventListener('activate', (e) => {
      e.waitUntil(g.caches.keys()
        .then((keys) => Promise.all(keys.filter((k) => k !== cacheName).map((k) => g.caches.delete(k))))
        .then(() => g.clients.claim()));
    });
    g.addEventListener('fetch', (e) => {
      const r = respond(e.request, { cacheName, wait, fallback, skip, images: o.images });
      if (!r) return;
      e.respondWith(r.answer);
      if (e.waitUntil) e.waitUntil(r.done);
    });
  }
  // Exposed for tests: the answer to one request, or null to leave it to the browser.
  function respond(request, { cacheName, wait, fallback, skip, images }) {
    if (request.method !== 'GET') return null;
    const u = new URL(request.url);
    const own = u.origin === g.location.origin;
    if (skip(u)) return null;
    if (!own && !(images && images.test(u.pathname))) return null;
    const keep = (res) => {
      if (res && (res.status === 200 || (!own && res.type === 'opaque'))) {
        const copy = res.clone();
        g.caches.open(cacheName).then((c) => c.put(request, copy)).catch(() => {});
      }
      return res;
    };
    const net = g.fetch(request).then(keep);
    const saved = () => g.caches.match(request).then((hit) => hit || (own && request.mode === 'navigate' || own && u.pathname === '/'
      ? g.caches.match(fallback) : undefined)).then((hit) => hit || Response.error());
    // A crawling signal: after `wait`, a saved copy answers; with none saved, keep waiting for the network.
    const slow = new Promise((res) => setTimeout(res, wait))
      .then(() => g.caches.match(request))
      .then((hit) => hit || net);
    return { answer: Promise.race([net, slow]).catch(saved), done: net.catch(() => {}) };
  }
  g.offlineWorker = offlineWorker;
  g.offlineRespond = respond;
})(typeof self !== 'undefined' ? self : globalThis);
