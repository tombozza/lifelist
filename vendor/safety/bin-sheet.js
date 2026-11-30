/* COPY of sites/_shared/safety/bin-sheet.js — edit the source there and run node _shared/sync.mjs */
// The safety net's two sheets, the same in every app (Round 2 of the 18 Nov 2026 app review):
//   openBin()     — Recently deleted: what was deleted in the last 30 days, each with Restore.
//   openRestore() — Restore from backup: pick a backup file, see what it would ADD, add it. Never overwrites.
// Both are <dialog class="ui-sheet"> built from the shared ui- classes (chassis/components.css), with the
// shared icons when the app has them (uiIcon). They redraw only their own body, so the page behind never
// moves. An ES module; a classic-script app loads it with <script type="module"> and puts it on window.
//
//   import { openBin, openRestore } from './vendor/safety/bin-sheet.js';
//   const n = await openBin({
//     load: () => fetch('/api/bin').then(r => r.json()),                  // [{ id, kind, label, deleted_at }]
//     restore: (e) => fetch(`/api/bin/${e.id}/restore`, { method: 'POST' }).then(r => r.json()), // { ok } | { error }
//     forget: (e) => fetch(`/api/bin/${e.id}`, { method: 'DELETE' }).then(r => r.json()),       // optional
//     kinds: { round: 'Round' },                                           // optional nicer kind names
//   });
//   if (n) refresh();   // n = how many were restored
//
//   await openRestore({
//     read: async (file) => JSON.parse(await file.text()),                  // the backup, as the app wrote it
//     plan: async (backup) => restoreMissingAll(await current(), backup, { places: p => p.id }),
//     names: { places: ['place', 'places'] },
//     apply: async (plan) => post('/api/restore', { places: plan.places.add }),  // { ok } | { error }
//   });

import { binAge, countWords } from './bin.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const icon = (name) => (typeof window !== 'undefined' && typeof window.uiIcon === 'function' ? window.uiIcon(name) : '');
// A date in a label ("Prestbury, 12 Oct 2026") says no year when it's this year (RULES W: dates in words; Golf, 29 Nov 2026).
const thisYear = String(new Date().getFullYear());
const shown = (s) => String(s ?? '').replace(/\b(\d{1,2} [A-Z][a-z]{2,8}),? (\d{4})\b/g, (m, d, y) => (y === thisYear ? d : m));

// Its own yes/no sheet when the app hasn't loaded chassis ui.js: the browser's confirm() can be swallowed by a home-screen
// app, and "Delete for good" then did nothing at all (Content Hub, Holiday Tracker, Lore, Swipefy, Golf, 29 Nov 2026).
function askSure({ title, body, ok, cancel }) {
  if (typeof globalThis.uiConfirm === 'function') return globalThis.uiConfirm({ title, body, ok, cancel, danger: true });
  return new Promise((resolve) => {
    const d = document.createElement('dialog');
    d.className = 'ui-sheet ui-ask';
    d.setAttribute('aria-labelledby', 'bin-ask-t');
    d.innerHTML = `<header><h2 id="bin-ask-t">${esc(title)}</h2><button type="button" class="ui-btn quiet icon small" data-x aria-label="Close">${icon('x') || '✕'}</button></header>
      <div class="body"><p>${esc(body)}</p></div>
      <footer class="ui-actions end"><button type="button" class="ui-btn" data-no>${esc(cancel)}</button><button type="button" class="ui-btn danger" data-yes>${esc(ok)}</button></footer>`;
    let answered = false;
    const finish = (v) => { if (answered) return; answered = true; if (d.open) d.close(); d.remove(); resolve(v); };
    d.addEventListener('cancel', (e) => { e.preventDefault(); finish(false); });
    d.addEventListener('click', (e) => {
      if (e.target === d || e.target.closest('[data-x], [data-no]')) return finish(false);
      if (e.target.closest('[data-yes]')) finish(true);
    });
    document.body.append(d);
    d.showModal();
    d.querySelector('[data-no]').focus();
  });
}

const fail = (e) => (e && e.message && !/fetch|network|load failed/i.test(e.message) ? e.message : "Couldn't reach the app. Check your connection and try again.");

function sheet(title) {
  const d = document.createElement('dialog');
  d.className = 'ui-sheet';
  d.innerHTML = `<header><h2>${esc(title)}</h2><button type="button" class="ui-btn quiet icon small" data-x aria-label="Close">${icon('x') || '✕'}</button></header>
    <div class="body"></div>`;
  document.body.append(d);
  const opener = document.activeElement;
  const done = new Promise((resolve) => {
    d.addEventListener('close', () => {
      d.remove();
      if (opener && opener.focus && document.contains(opener)) opener.focus({ preventScroll: true });
      resolve();
    });
  });
  d.querySelector('[data-x]').addEventListener('click', () => d.close());
  d.addEventListener('click', (e) => { if (e.target === d) d.close(); });   // tap outside
  // the page changes underneath (a hash route): the sheet goes too, instead of sitting over the wrong page (29 Nov 2026)
  const at = location.hash;
  const onRoute = () => { if (location.hash !== at && d.open) d.close(); };
  addEventListener('hashchange', onRoute);
  d.addEventListener('close', () => removeEventListener('hashchange', onRoute), { once: true });
  d.showModal();
  return { d, body: d.querySelector('.body'), done };
}

/** Recently deleted. Resolves with how many things were restored. */
export async function openBin({ title = 'Recently deleted', load, restore, forget, kinds = {} }) {
  const { body, done } = sheet(title);
  const st = { list: null, error: '', busy: null, restored: 0, note: '' };
  const draw = () => {
    if (st.list === null && !st.error) { body.innerHTML = `<div class="ui-empty"><span class="ui-spinner" role="status" aria-label="Loading"></span></div>`; return; }
    const top = `${st.note ? `<p class="ui-note good">${esc(st.note)}</p>` : ''}${st.error ? `<p class="ui-note bad">${esc(st.error)}</p>` : ''}`;
    if (!st.list?.length) {
      body.innerHTML = `${top}<div class="ui-empty"><span class="icon">${icon('trash')}</span><strong>Nothing deleted lately</strong></div>`;
      return;
    }
    body.innerHTML = `${top}<ul class="ui-list">${st.list.map((e) => {
      const age = binAge(e);
      const kind = kinds[e.kind] ?? (e.kind ? e.kind[0].toUpperCase() + e.kind.slice(1) : '');
      const busy = st.busy === e.id;
      const name = shown(e.label || kind);
      // each button says which thing it acts on (RULES A1); a long name stops at two lines instead of a tall thin column
      return `<li class="ui-row"><span class="main"><span class="ui-bin-name">${esc(name)}</span>
        <span class="sub">${esc(kind)}${kind ? ' · ' : ''}deleted ${esc(age.ago)} · ${esc(age.left)}</span></span>
        ${forget ? `<button type="button" class="ui-btn quiet icon small" data-forget="${esc(e.id)}" aria-label="Delete ${esc(name)} for good" title="Delete for good" ${st.busy ? 'disabled' : ''}>${icon('trash') || '×'}</button>` : ''}
        <button type="button" class="ui-btn small" data-restore="${esc(e.id)}" aria-label="Restore ${esc(name)}" ${st.busy ? 'disabled' : ''}>${busy ? 'Restoring…' : 'Restore'}</button></li>`;
    }).join('')}</ul>`;
  };
  const refresh = async () => {
    try { st.list = await load(); st.error = ''; } catch (e) { st.list = st.list ?? []; st.error = fail(e); }
    draw();
  };
  body.addEventListener('click', async (ev) => {
    const r = ev.target.closest('[data-restore]'), f = ev.target.closest('[data-forget]');
    const id = r?.dataset.restore ?? f?.dataset.forget;
    if (!id || st.busy) return;
    const e = st.list.find((x) => String(x.id) === id);
    if (!e) return;
    if (f) {
      const name = shown(e.label || e.kind);
      const sure = await askSure({ title: `Delete "${name}" for good?`, body: 'It can\'t be brought back.', ok: 'Delete for good', cancel: 'Keep it' });
      if (!sure) return;
    }
    st.busy = id; st.error = ''; st.note = ''; draw();
    try {
      const res = await (r ? restore(e) : forget(e));
      if (res && res.error) throw new Error(res.error);
      st.list = st.list.filter((x) => x !== e);
      if (r) { st.restored++; st.note = `Restored: ${shown(e.label || e.kind)}.`; }
    } catch (err) { st.error = fail(err); }
    st.busy = null; draw();
  });
  draw();
  refresh();
  await done;
  return st.restored;
}

/** Restore from backup: adds only what's missing. Resolves true if anything was added. */
export async function openRestore({ title = 'Restore from a backup', read, plan, apply, names = {}, accept = '.json,application/json' }) {
  const { body, done } = sheet(title);
  const st = { step: 'pick', plan: null, error: '', busy: false, added: false };
  const total = () => Object.values(st.plan ?? {}).reduce((a, v) => a + v.add.length, 0);
  const already = () => Object.values(st.plan ?? {}).reduce((a, v) => a + v.already, 0);
  const draw = () => {
    const err = st.error ? `<p class="ui-note bad">${esc(st.error)}</p>` : '';
    if (st.step === 'pick') {
      // no explaining lines (RULES W2, found by the screen check's explore pass, 28 Nov 2026): the next step shows what
      // it would add before anything changes, and the app's Help says that a restore only ever adds
      body.innerHTML = `${err}<div class="ui-actions"><button type="button" class="ui-btn primary" data-pick>${icon('upload')}Choose backup file</button><input type="file" accept="${esc(accept)}" hidden data-file></div>`;
    } else if (st.step === 'plan') {
      const n = total();
      body.innerHTML = n
        ? `<p>This backup has <strong>${esc(countWords(st.plan, names))}</strong> that ${n === 1 ? "isn't" : "aren't"} here now.</p>
           <p class="ui-hint">${already()} already here ${already() === 1 ? 'is' : 'are'} left exactly as ${already() === 1 ? 'it is' : 'they are'}.</p>
           ${err}<div class="ui-actions"><button type="button" class="ui-btn primary" data-apply ${st.busy ? 'disabled' : ''}>${st.busy ? 'Adding…' : `Add ${n === 1 ? 'it' : `these ${n}`}`}</button>
           <button type="button" class="ui-btn" data-back ${st.busy ? 'disabled' : ''}>Pick another file</button></div>`
        : `<p class="ui-note good">Everything in this backup is already here. Nothing to add.</p>
           <div class="ui-actions"><button type="button" class="ui-btn" data-back>Pick another file</button></div>`;
    } else {
      body.innerHTML = `<p class="ui-note good">Added ${esc(countWords(st.plan, names))}.</p>
        <div class="ui-actions"><button type="button" class="ui-btn primary" data-close>Done</button></div>`;
    }
  };
  body.addEventListener('change', async (ev) => {
    const input = ev.target.closest('[data-file]');
    if (!input?.files?.[0]) return;
    st.error = '';
    try {
      const backup = await read(input.files[0]);
      st.plan = await plan(backup);
      st.step = 'plan';
    } catch (e) { st.error = e?.message ? `That file can't be used: ${e.message}` : "That file can't be used."; }
    draw();
  });
  body.addEventListener('click', async (ev) => {
    // a button, not a <label> round a hidden input: a label can't take keyboard focus (Emojsaic, 29 Nov 2026)
    if (ev.target.closest('[data-pick]')) { body.querySelector('[data-file]')?.click(); return; }
    if (ev.target.closest('[data-back]')) { st.step = 'pick'; st.plan = null; st.error = ''; draw(); return; }
    if (ev.target.closest('[data-close]')) { body.closest('dialog').close(); return; }
    if (!ev.target.closest('[data-apply]') || st.busy) return;
    st.busy = true; st.error = ''; draw();
    try {
      const res = await apply(st.plan);
      if (res && res.error) throw new Error(res.error);
      st.step = 'done'; st.added = true;
    } catch (e) { st.error = fail(e); }
    st.busy = false; draw();
  });
  draw();
  await done;
  return st.added;
}
