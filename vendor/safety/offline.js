/* COPY of sites/_shared/safety/offline.js — edit the source there and run node _shared/sync.mjs */
// Offline (2 Dec 2026). Tom adds and changes things with no signal (a train, abroad): the change is kept on the
// phone and sent by itself when the signal is back. This is the page half; the service worker half, which opens
// the app from its saved copy, is sw-offline.js. A plain script (load it with <script src>, or import it for its
// side effect from a module); it sets globalThis.uiOffline, so tests and Node can use it too.
//
//   uiOffline.isNetworkError(err)        no signal, a dropped connection or a request that gave up: true
//   uiOffline.fetch(url, opts, ms)       fetch that gives up after ms (default 15000) on a crawling signal;
//                                        a network failure throws an Error whose .offline is true
//   const copy = uiOffline.copy('hub-notes')   the last good copy on this device: copy.read(), copy.write(v)
//   uiOffline.offline()                  true while the device says it has no signal
//   uiOffline.watch(fn)                  fn(offline) on every change, and once now; returns an unsubscribe
//   uiOffline.WORDS                      the words every app uses for the state: one way of saying it everywhere
//
// The rules that go with it (RULES I6, Saving): no signal is a quiet amber note, "Offline", never a red failure,
// and it says the change will send itself; a server that answers with an error is still a failure. A change
// waiting on the device is sent with the version it was made from, so the server can refuse a stale copy and
// the app merges instead of saving over another device's work. Nothing writes the database from outside the app.
(function (g) {
  const NET = /failed to fetch|load failed|networkerror|network connection|network request failed|timed out|timeout|aborted|offline|internet connection appears/i;
  const WORDS = {
    badge: 'Offline',
    waiting: 'Offline: saved on this device, sends when you’re back online.',
    nothing: 'Offline: showing the copy saved on this device.',
  };
  function isNetworkError(e) {
    if (!e) return false;
    if (e.offline === true) return true;
    if (typeof e.status === 'number' && e.status > 0) return false;   // the server answered
    return NET.test(String(e && (e.message || e.name || e)));
  }
  function offlineError(e) {
    const err = new Error(e && e.name === 'AbortError' ? 'timed out' : String((e && e.message) || e || 'offline'));
    err.offline = true;
    return err;
  }
  async function timedFetch(url, opts = {}, ms = 15000) {
    const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const t = ctl ? setTimeout(() => ctl.abort(), ms) : null;
    try {
      return await g.fetch(url, ctl ? { ...opts, signal: ctl.signal } : opts);
    } catch (e) {
      throw offlineError(e);
    } finally { if (t) clearTimeout(t); }
  }
  function copy(name, storage) {
    const key = 'offline:' + name;
    const store = () => storage || (typeof localStorage !== 'undefined' ? localStorage : null);
    return {
      read() { try { const raw = store() && store().getItem(key); return raw ? JSON.parse(raw) : null; } catch { return null; } },
      write(v) { try { store() && store().setItem(key, JSON.stringify(v)); return true; } catch { return false; } },
      clear() { try { store() && store().removeItem(key); } catch { /* blocked */ } },
    };
  }
  const offline = () => typeof navigator !== 'undefined' && navigator.onLine === false;
  function watch(fn) {
    if (typeof window === 'undefined') { fn(false); return () => {}; }
    const on = () => fn(offline());
    window.addEventListener('online', on);
    window.addEventListener('offline', on);
    on();
    return () => { window.removeEventListener('online', on); window.removeEventListener('offline', on); };
  }
  g.uiOffline = { isNetworkError, fetch: timedFetch, copy, offline, watch, WORDS };
})(typeof globalThis !== 'undefined' ? globalThis : self);
