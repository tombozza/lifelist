// Offline (2 Dec 2026): Tom adds and changes cards with no signal (a train, abroad). Every change
// stays on the phone and merges in when the signal is back, with nothing lost or doubled, and the
// service worker answers from its saved copy when the network is gone or crawling.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const src = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
const core = src.slice(src.indexOf('// >>> archive-core'), src.indexOf('// <<< archive-core'));
const helpers = `
function getWeekStart(d) { const x = new Date(d + 'T12:00:00Z'); const k = (x.getUTCDay() + 6) % 7; x.setUTCDate(x.getUTCDate() - k); return x.toISOString().slice(0, 10); }
function addDays(d, n) { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); }
`;
const A = new Function(helpers + core + '; return { mergeTombstones, applyTombstones };')();
const clone = o => JSON.parse(JSON.stringify(o));

// pullFromCloud()'s task merge, as pure steps (newest updatedAt wins per task, tombstones apply)
function merge(local, cloud, now) {
  const s = clone(local);
  s.deletedIds = A.mergeTombstones(s.deletedIds, cloud.deletedIds, now);
  const m = new Map(s.tasks.map(t => [t.id, t]));
  (cloud.tasks || []).forEach(rt => { const lt = m.get(rt.id); if (!lt || (rt.updatedAt || 0) > (lt.updatedAt || 0)) m.set(rt.id, rt); });
  const applied = A.applyTombstones([...m.values()], s.deletedIds);
  s.tasks = applied.tasks; s.deletedIds = applied.deletedIds;
  return s;
}
const NOW = Date.parse('2026-12-02T12:00:00Z');
const board = () => ({ tasks: [{ id: 't1', title: 'Ring the bank', updatedAt: 100 }, { id: 't2', title: 'Buy milk', updatedAt: 100 }], deletedIds: [] });

test('cards added and changed offline survive while the laptop edited too', () => {
  const cloud = board();
  const phone = clone(cloud);
  // On the train: a new card, and a rename
  phone.tasks.push({ id: 't3', title: 'Book the garage', updatedAt: 300 });
  phone.tasks[0] = { ...phone.tasks[0], title: 'Ring the bank about the card', updatedAt: 310 };
  // Meanwhile at home: the laptop ticks the other card
  cloud.tasks[1] = { ...cloud.tasks[1], status: 'complete', updatedAt: 305 };
  // Signal back: the phone pulls, merges and pushes
  const merged = merge(phone, cloud, NOW);
  assert.deepEqual(merged.tasks.map(t => t.id).sort(), ['t1', 't2', 't3']);
  assert.equal(merged.tasks.find(t => t.id === 't1').title, 'Ring the bank about the card');
  assert.equal(merged.tasks.find(t => t.id === 't2').status, 'complete');
  // And the laptop takes the pushed copy without doubling anything
  const laptop = merge(cloud, merged, NOW);
  assert.equal(laptop.tasks.length, 3);
  assert.equal(new Set(laptop.tasks.map(t => t.id)).size, 3);
});

test('a card deleted offline stays deleted, even though the laptop still has it', () => {
  const cloud = board();
  const phone = clone(cloud);
  phone.tasks = phone.tasks.filter(t => t.id !== 't1');
  phone.deletedIds.push({ id: 't1', ts: NOW - 1000 });
  const merged = merge(phone, cloud, NOW);
  assert.deepEqual(merged.tasks.map(t => t.id), ['t2']);
  assert.deepEqual(merge(cloud, merged, NOW).tasks.map(t => t.id), ['t2']);
});

test('a merge run twice adds nothing (the same offline change sent twice is one change)', () => {
  const phone = board();
  phone.tasks.push({ id: 't3', title: 'Book the garage', updatedAt: 300 });
  const once = merge(board(), phone, NOW);
  const twice = merge(once, phone, NOW);
  assert.deepEqual(twice, once);
});

test('no signal reads as offline, a server error does not', () => {
  const start = src.indexOf('function isNetworkError');
  const isNetworkError = new Function(src.slice(start, src.indexOf('\n', start)) + '; return isNetworkError;')();
  for (const m of ['TypeError: Failed to fetch', 'Load failed', 'timed out', 'NetworkError when attempting to fetch resource.']) assert.ok(isNetworkError(m), m);
  for (const m of ['GET /api/sync 500', 'conflict', 'too_full', '']) assert.ok(!isNetworkError(m), m);
  // The badge: offline is the quiet amber note, not the red failure
  const st = src.slice(src.indexOf('// >>> offline-state'), src.indexOf('// <<< offline-state'));
  assert.match(st, /kind: 'warn', text: 'Offline'/);
});

// The service worker, run with a fake network and cache
function loadSw({ net }) {
  const listeners = {};
  const store = new Map([['http://x/', 'cached page'], ['http://x/index.html', 'cached index']]);
  const cache = { put: (req, res) => { store.set(req.url, res.body); return Promise.resolve(); }, addAll: () => Promise.resolve() };
  const ctx = {
    location: { origin: 'http://x' }, Response: { error: () => ({ body: 'error' }) },
    importScripts: (p) => vm.runInContext(readFileSync(new URL('../' + p.replace('./', ''), import.meta.url), 'utf8'), ctx),
    addEventListener: (t, f) => { listeners[t] = f; }, skipWaiting() {}, clients: { claim: () => Promise.resolve() },
    caches: { open: () => Promise.resolve(cache), keys: () => Promise.resolve([]), delete: () => Promise.resolve(true),
      match: (r) => Promise.resolve(store.has(typeof r === 'string' ? 'http://x/' + r.replace('./', '') : r.url) ? { body: store.get(typeof r === 'string' ? 'http://x/' + r.replace('./', '') : r.url) } : undefined) },
    fetch: net, URL, setTimeout, Promise,
  };
  ctx.self = ctx;
  vm.createContext(ctx);
  vm.runInContext(readFileSync(new URL('../sw.js', import.meta.url), 'utf8'), ctx);
  return (url) => new Promise((resolve, reject) => {
    listeners.fetch({ request: { url, method: 'GET', mode: url.endsWith('/') || url.includes('somewhere') ? 'navigate' : 'no-cors' }, waitUntil() {}, respondWith: (p) => p.then(resolve, reject) });
  });
}

test('no network: the saved copy opens the app', async () => {
  const get = loadSw({ net: () => Promise.reject(new TypeError('Failed to fetch')) });
  assert.equal((await get('http://x/')).body, 'cached page');
  assert.equal((await get('http://x/somewhere')).body, 'cached index');
});

test('a crawling network: the saved copy answers after a few seconds instead of hanging', async () => {
  const get = loadSw({ net: () => new Promise(() => {}) });
  const t = Date.now();
  assert.equal((await get('http://x/')).body, 'cached page');
  assert.ok(Date.now() - t < 6000);
});

test('a good network: the fresh copy wins', async () => {
  const get = loadSw({ net: () => Promise.resolve({ status: 200, body: 'fresh', clone() { return this; } }) });
  assert.equal((await get('http://x/')).body, 'fresh');
});

test('opening the app reads the board saved on the device (it used to throw and start empty)', () => {
  // loadState() runs at the top of app.js, before the archive constants further down exist. Anything it
  // calls that reads them throws, and the catch quietly starts from an empty board: invisible online
  // (the cloud pull refills it), an empty board with no signal (2 Dec 2026).
  const body = src.slice(src.indexOf('function loadState()'), src.indexOf('function saveState()'));
  assert.ok(!/compactArchive\(|archiveOutMarks\(|archiveTrimMark\(/.test(body), 'loadState must not reach the archive constants');
  assert.match(src, /<<< archive-core\n[\s\S]{0,300}state\.archive = compactArchive\(state\.archive, state\.deletedIds\);/);
});
