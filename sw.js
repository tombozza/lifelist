// Life Kanban's service worker: the shared offline worker (vendor/safety/sw-offline.js, 2 Dec 2026). Network
// first; with no signal, or after 4s on a crawling one, the saved copy opens the app. Never caches /api/.
// Bump CACHE_NAME on every asset change.
importScripts('./vendor/safety/sw-offline.js');
const CACHE_NAME = 'life-kanban-v128';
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
    './vendor/safety/sw-offline.js',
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

offlineWorker({ cache: CACHE_NAME, assets: ASSETS });
