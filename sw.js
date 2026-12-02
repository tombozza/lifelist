const CACHE_NAME = 'life-kanban-v124';
const ASSETS = [
    './',
    './index.html',
    './styles.css',
    './app.js',
    './vendor/chassis/tokens.css',
    './vendor/chassis/controls.css',
    './vendor/chassis/components.css',
    './vendor/chassis/icons.js',
    './vendor/chassis/ui.js',
    './vendor/chassis/when.js',
    './vendor/chassis/picker.js',
    './vendor/chassis/pattern.js',
    './vendor/chassis/theme.js',
    './vendor/safety/recovery-sheet.js',
    './vendor/magic/magic.css',
    './vendor/magic/magic.js',
    './vendor/ai-protocol/updates-sheet.css',
    './vendor/ai-protocol/updates-sheet.js',
    './vendor/ai-protocol/protocol.js',
    './vendor/ai-protocol/validate.js',
    './vendor/safety/bin.js',
    './vendor/safety/bin-sheet.js',
    './vendor/chassis/fuzzy.js',
    './vendor/chassis/help.js',
    './vendor/chassis/manage.js',
    './help/help.js',
    './ai/updates.js',
    './ai/schema.js',
    './ai/logic.js',
    './manifest.json',
    './icons/icon-192.png',
    './icons/icon-512.png',
];

// Install — cache all assets, take over immediately
self.addEventListener('install', (e) => {
    e.waitUntil(
        caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS))
    );
    self.skipWaiting();
});

// Activate — clean old caches, claim all clients immediately
self.addEventListener('activate', (e) => {
    e.waitUntil(
        caches.keys().then((keys) =>
            Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
        ).then(() => self.clients.claim())
    );
});

// Fetch — network first, fall back to cache (so updates always come through)
self.addEventListener('fetch', (e) => {
    // Never cache the data API — it's per-request state and must hit the network.
    if (new URL(e.request.url).pathname.startsWith('/api/')) return;
    e.respondWith(
        fetch(e.request).then((response) => {
            if (response.status === 200) {
                const clone = response.clone();
                caches.open(CACHE_NAME).then((cache) => cache.put(e.request, clone));
            }
            return response;
        }).catch(() => caches.match(e.request).then((cached) => cached || caches.match('./index.html')))
    );
});
