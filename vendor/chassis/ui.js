/* COPY of sites/_shared/chassis/ui.js — edit the source there and run node _shared/sync.mjs */
/* The small jobs every app does, done one way: toasts, questions, busy buttons, copy, share, download.

   Source: sites/_shared/chassis/ui.js (copied into each app with the chassis by node _shared/sync.mjs).
   From the behaviour audit of 21 Nov 2026 (briefs/same-job-audit.html): about 20 apps had written their own
   toast(), nine their own confirm sheet (askConfirm, confirmModal, dialog, ask, ConfirmModal, dlg…), and
   113 calls to the browser's own confirm()/alert()/prompt() were left, which a home-screen app can
   suppress and which read OK/Cancel when Cancel means something. Built from Life Kanban's showToast (works
   over an open sheet), Holiday Tracker's askConfirm (type the name for a big delete) and Food Planner's
   ask() (every choice a labelled button). The rules for when to use which are in _shared/README.md,
   "Same job, same way".

   Load as a plain script after icons.js (<script src="vendor/chassis/ui.js"></script>), or import it once
   for its side effect in a bundled app. Its look is all existing ui- classes; it adds no CSS.

     uiToast('Saved')                                       a quiet note, about 2.5s
     uiToast('Deleted Swim shorts', { undo: () => put(back) })   with Undo, about 6s
     uiToast("Couldn't save. Are you offline?", { bad: true })   red, read out, about 5s
     uiToast('Copied the list', { action: { label: 'Open', fn } })

     if (await uiConfirm({ title: 'Delete Harry?', body: 'This removes Harry and all 12 bookings…',
                           ok: 'Delete person', type: 'Harry' })) …   // type: they type the name first

     uiAsk({ title: 'Swim shorts', stack: true, buttons: [...] })   // a column of choices (a ⋯ menu as a sheet)
     const v = await uiAsk({ title: 'Leave without saving?', buttons: [
       { label: 'Keep editing', value: null }, { label: 'Throw away changes', value: 'drop', danger: true } ] });
     const name = await uiAsk({ title: 'Rename list', input: { label: 'Name', value: list.name },
       buttons: [{ label: 'Cancel', value: null }, { label: 'Save', value: true, primary: true }] });   // → the text

     await uiBusy(button, () => api.save(x), { doing: 'Saving…', done: 'Saved' })
     await uiCopy(text, { button })                          // the button says "Copied" for a moment
     await uiShare({ title, text, url, files })              // the share sheet, else download / copy
     uiDownload('house-book-backup-2026-11-21.json', data)   // an object becomes pretty JSON
     const keep = uiKeepScroll(); … keep.restore()           // Back to a list puts it where it was (hash routers)
     uiCloseOnRoute(dialog)                                  // this sheet closes if the page's hash changes
     uiDateChips(input)                                      // Today, Tomorrow, Next week above a date box (automatic)
     const guard = uiGuardClose(dialog)                      // closing it with changes asks Keep editing / Throw away
     const f = uiFilters(button, { groups, value, onChange }) // one Filters button, chips in a sheet, Clear filters
*/
(function (g) {
  'use strict';
  if (g.uiToast) return;
  const doc = g.document;
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const icon = (n) => (g.uiIcon ? g.uiIcon(n) : '');
  const topSheet = () => { const open = [...doc.querySelectorAll('dialog[open]')]; return open[open.length - 1] || null; };

  // ── Toast ────────────────────────────────────────────────────────────────────
  // One at a time. While a sheet is open it goes INSIDE the sheet as a manual popover, or it would sit
  // under the sheet and its Undo couldn't be tapped (components.css, "A toast while a sheet is open").
  let toastTimer = 0;
  function uiToast(msg, o) {
    o = o || {};
    doc.querySelectorAll('.ui-toast[data-ui-toast]').forEach((t) => t.remove());
    clearTimeout(toastTimer);
    const el = doc.createElement('div');
    el.className = 'ui-toast' + (o.bad ? ' bad' : '');
    el.dataset.uiToast = '';
    el.setAttribute('role', o.bad ? 'alert' : 'status');
    el.append(doc.createTextNode(msg));
    const action = o.undo ? { label: 'Undo', fn: o.undo } : o.action;
    if (action) {
      const b = doc.createElement('button');
      b.type = 'button'; b.textContent = action.label;
      b.addEventListener('click', () => { el.remove(); clearTimeout(toastTimer); action.fn(); });
      el.append(b);
    }
    const sheet = topSheet();
    let watch = null;
    if (sheet && el.showPopover) {
      el.popover = 'manual'; sheet.append(el); el.showPopover();
      // The sheet closes (or a React sheet is unmounted) while the toast is up: the toast moves to the page instead of
      // vanishing with it, so an Undo fired just before a sheet closes can still be tapped (Media Tracker, 29 Nov 2026).
      const rescue = () => {
        if (el.parentNode !== sheet || (sheet.isConnected && sheet.open)) return;
        if (watch) { watch.disconnect(); watch = null; }
        try { el.hidePopover(); } catch { /* already hidden */ }
        el.removeAttribute('popover'); doc.body.append(el);
      };
      sheet.addEventListener('close', rescue, { once: true });
      if (g.MutationObserver) { watch = new MutationObserver(rescue); watch.observe(doc.body, { childList: true, subtree: true }); }
    } else doc.body.append(el);
    toastTimer = setTimeout(() => { if (watch) watch.disconnect(); el.remove(); }, o.ms || (action ? 6000 : o.bad ? 5000 : 2500));
    return el;
  }

  // ── Questions ────────────────────────────────────────────────────────────────
  // A sheet of its own, on top of whatever is open, so closing it leaves the sheet underneath as it was.
  // Every answer is a button that says what it does. Esc, ✕ and the backdrop answer null.
  let seq = 0;
  function uiAsk(o) {
    o = o || {};
    const buttons = o.buttons || [{ label: 'OK', value: true, primary: true }];
    return new Promise((resolve) => {
      const id = 'ui-ask-' + ++seq;
      const d = doc.createElement('dialog');
      d.className = 'ui-sheet ui-ask';
      d.setAttribute('aria-labelledby', id + '-t');
      const choice = !!o.stack || buttons.some((b) => b.sub);   // stack: a column of choices, with or without a second line
      const btn = (b, i) => `<button type="button" class="ui-btn${choice ? ' choice' : ''}${b.primary ? ' primary' : ''}${b.danger ? ' danger' : ''}" data-i="${i}">${
        choice ? `<strong>${esc(b.label)}</strong>${b.sub ? `<small>${esc(b.sub)}</small>` : ''}` : esc(b.label)}</button>`;
      const inp = o.input;
      const typed = o.type ? `<label class="ui-field"><span>Type “${esc(o.type)}” to confirm</span><input class="ui-input" data-type autocomplete="off" autocapitalize="off" spellcheck="false"></label>` : '';
      d.innerHTML = `<header><h2 id="${id}-t">${esc(o.title || '')}</h2>
          <button class="ui-btn quiet icon small" type="button" data-x aria-label="Close">${icon('x') || '×'}</button></header>
        <div class="body">${o.body ? `<p>${esc(o.body)}</p>` : ''}
          ${inp ? `<label class="ui-field"><span>${esc(inp.label || 'Name')}</span><input class="ui-input" data-in value="${esc(inp.value || '')}" autocomplete="off"${inp.inputmode ? ` inputmode="${esc(inp.inputmode)}"` : ''}></label>` : ''}
          ${typed}${choice ? `<div class="ui-stack">${buttons.map(btn).join('')}</div>` : ''}</div>
        ${choice ? '' : `<footer class="ui-actions end">${buttons.map(btn).join('')}</footer>`}`;
      let done = false;
      const finish = (v) => { if (done) return; done = true; if (d.open) d.close(); d.remove(); resolve(v); };
      const field = d.querySelector('[data-in]'), check = d.querySelector('[data-type]');
      const answer = (b) => {
        if (b.value == null) return finish(null);
        if (field) { const t = field.value.trim(); return finish(t ? t : null); }
        finish(b.value);
      };
      d.addEventListener('cancel', (e) => { e.preventDefault(); finish(null); });
      d.addEventListener('click', (e) => {
        if (e.target === d || e.target.closest('[data-x]')) return finish(null);
        const b = e.target.closest('[data-i]'); if (b && !b.disabled) answer(buttons[+b.dataset.i]);
      });
      if (check) {
        const gated = [...d.querySelectorAll('[data-i]')].filter((b) => buttons[+b.dataset.i].value != null);
        const sync = () => gated.forEach((b) => { b.disabled = check.value.trim().toLowerCase() !== String(o.type).trim().toLowerCase(); });
        check.addEventListener('input', sync); sync();
      }
      (field || check)?.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        const i = buttons.findIndex((b) => b.primary || b.danger);
        const el = d.querySelector(`[data-i="${i}"]`);
        if (el && !el.disabled) answer(buttons[i]);
      });
      doc.body.append(d);
      d.showModal();
      if (field) { field.focus(); field.select(); }
      else if (check && g.matchMedia && g.matchMedia('(pointer: fine)').matches) check.focus();
      else d.querySelector('[data-x]').focus();
    });
  }

  // Yes or no, worded. Resolves true or false. ok defaults to "Delete" (danger); pass danger: false for a
  // question that isn't a delete. type: the word (a name) they must type first, for the biggest deletes.
  function uiConfirm(o) {
    o = o || {};
    const danger = o.danger != null ? o.danger : !o.ok || /delete|remove|clear|empty|replace|reset|throw away/i.test(o.ok);
    return uiAsk({
      title: o.title || 'Delete this?', body: o.body, type: o.type,
      buttons: [{ label: o.cancel || 'Cancel', value: null }, { label: o.ok || 'Delete', value: true, danger, primary: !danger }],
    }).then((v) => v === true);
  }

  // ── A button that starts a job ───────────────────────────────────────────────
  // Can't be tapped twice; says what it's doing; says it worked for a moment, or puts its words back and
  // passes the error on (the caller shows it, usually as a bad toast).
  async function uiBusy(button, job, o) {
    o = o || {};
    if (!button) return job();
    if (button.dataset.busy) return;
    const words = button.innerHTML;
    button.dataset.busy = ''; button.disabled = true; button.setAttribute('aria-busy', 'true');
    button.innerHTML = `<span class="ui-spinner" aria-hidden="true"></span><span>${esc(o.doing || 'Working…')}</span>`;
    const reset = () => { button.innerHTML = words; button.disabled = false; button.removeAttribute('aria-busy'); delete button.dataset.busy; };
    try {
      const r = await job();
      if (o.done && button.isConnected) {
        button.innerHTML = `${icon('check')}<span>${esc(o.done)}</span>`;
        setTimeout(reset, 1500);
      } else reset();
      return r;
    } catch (e) { reset(); throw e; }
  }

  // ── Copy, share, download ────────────────────────────────────────────────────
  function flash(button, text) {
    if (!button) return;
    if (button.dataset.flash) return;
    const words = button.innerHTML;
    button.dataset.flash = '';
    button.innerHTML = `${icon('check')}<span>${esc(text)}</span>`;
    setTimeout(() => { button.innerHTML = words; delete button.dataset.flash; }, 1500);
  }
  async function uiCopy(text, o) {
    o = o || {};
    let ok = false;
    try { await g.navigator.clipboard.writeText(text); ok = true; }
    catch {
      const t = doc.createElement('textarea');
      t.value = text; t.setAttribute('readonly', ''); t.style.position = 'fixed'; t.style.opacity = '0';
      (topSheet() || doc.body).append(t); t.select();
      try { ok = doc.execCommand('copy'); } catch { ok = false; }
      t.remove();
    }
    if (!ok) uiToast("Couldn't copy. Select the text and copy it by hand.", { bad: true });
    else if (o.button) flash(o.button, o.done || 'Copied');
    else if (o.toast !== false) uiToast(o.done || 'Copied');
    return ok;
  }
  function uiDownload(name, data, type) {
    const blob = data instanceof Blob ? data
      : new Blob([typeof data === 'string' ? data : JSON.stringify(data, null, 2)], { type: type || (typeof data === 'string' ? 'text/plain' : 'application/json') });
    const url = URL.createObjectURL(blob);
    const a = Object.assign(doc.createElement('a'), { href: url, download: name });
    a.style.display = 'none';
    doc.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
  // The phone's share sheet when it can take this; else files download and words or a link are copied.
  // Closing the share sheet without sharing is not an error. Resolves 'shared', 'downloaded', 'copied' or null.
  async function uiShare(o) {
    o = o || {};
    const data = {};
    if (o.title) data.title = o.title;
    if (o.text) data.text = o.text;
    if (o.url) data.url = o.url;
    if (o.files && o.files.length) data.files = o.files;
    const nav = g.navigator;
    if (nav.share && (!data.files || (nav.canShare && nav.canShare(data)))) {
      try { await nav.share(data); return 'shared'; }
      catch (e) { if (e && e.name === 'AbortError') return null; }
    }
    if (data.files) { data.files.forEach((f) => uiDownload(f.name, f)); uiToast(data.files.length > 1 ? `Saved ${data.files.length} files` : 'Saved the file'); return 'downloaded'; }
    const words = [o.text, o.url].filter(Boolean).join(' ');
    if (words && await uiCopy(words, { done: o.url ? 'Copied the link' : 'Copied' })) return 'copied';
    return null;
  }

  // ── Back keeps the list's place (hash-router apps) ───────────────────────────
  // A list redrawn on every hash change starts at the top again after Back from an item (ADHD Field Guide, 29 Nov 2026).
  // Call once, before the app's own hashchange listener; after drawing a route call keep.restore():
  //   const keep = uiKeepScroll();  addEventListener('hashchange', draw);  function draw() { …; keep.restore(); }
  // It remembers the scroll place of every hash you leave and puts it back when you come back to that hash.
  function uiKeepScroll() {
    const places = new Map();
    let here = g.location.hash;
    g.addEventListener('hashchange', () => { places.set(here, g.scrollY); here = g.location.hash; });
    return {
      restore() {
        const y = places.get(g.location.hash);
        if (y == null) return;
        g.requestAnimationFrame(() => g.scrollTo(0, y));
      },
      forget(hash) { places.delete(hash == null ? g.location.hash : hash); },
    };
  }

  // ── Sheets close when the page changes underneath ───────────────────────────
  // A sheet left open after a hash change sits over the wrong page (Lore, Content Hub, Food Planner, 29 Nov 2026).
  // uiCloseOnRoute(dialog) closes that one sheet on the next hash change; the shared sheets call it themselves.
  function uiCloseOnRoute(d) {
    if (!d) return d;
    const at = g.location.hash;
    const off = () => { g.removeEventListener('hashchange', shut); };
    const shut = () => { if (g.location.hash === at) return; off(); if (d.open) d.close(); };
    g.addEventListener('hashchange', shut);
    d.addEventListener('close', off, { once: true });
    return d;
  }

  // ── A file picker the keyboard can reach ─────────────────────────────────────
  // <label class="ui-btn">Add photos<input type="file" hidden></label> can't take focus: a hidden input is skipped and a
  // label isn't focusable (Emojsaic, 29 Nov 2026; Finance Centre, Harry's Gallery, Food Planner had the same). Every such
  // label becomes a focusable button that Enter or Space opens. New code should use a <button> that calls input.click().
  const fileInputOf = (l) => l.control && l.control.type === 'file' ? l.control : null;
  function reachFiles(root) {
    if (!root || !root.querySelectorAll) return;
    for (const l of root.querySelectorAll('label')) {
      const f = fileInputOf(l);
      if (!f || l.hasAttribute('tabindex') || l.dataset.uiFile != null) continue;
      if (!(f.hidden || g.getComputedStyle(f).display === 'none')) continue;
      l.dataset.uiFile = ''; l.tabIndex = 0; if (!l.getAttribute('role')) l.setAttribute('role', 'button');
    }
  }
  doc.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const l = e.target && e.target.closest && e.target.closest('label[data-ui-file]');
    const f = l && fileInputOf(l);
    if (!f || f.disabled || l.getAttribute('aria-disabled') === 'true') return;
    e.preventDefault(); f.click();
  });
  if (g.MutationObserver) {
    let queued = false;
    const later = () => { if (queued) return; queued = true; g.requestAnimationFrame(() => { queued = false; reachFiles(doc.body); }); };
    const begin = () => { reachFiles(doc.body); new MutationObserver(later).observe(doc.body, { childList: true, subtree: true }); };
    if (doc.body) begin(); else doc.addEventListener('DOMContentLoaded', begin);
  }

  // ── Quick dates ──────────────────────────────────────────────────────────────
  // Every date box gets Today, Tomorrow and Next week above it (Tom, 30 Nov 2026: "Should date boxes get quick choices
  // like Today and Tomorrow?" Yes; RULES C4). Automatic for every <input type="date">: a box whose max is today or
  // earlier, or data-chips="past", gets Today and Yesterday instead. data-nochips leaves one alone. A box sitting in
  // a row with other things (a toolbar) is skipped, since chips there would crush the row; the live check lists those.
  // Chips outside the box's min and max don't show. The chip for the box's date is shown pressed.
  const isoDay = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
  const plus = (n) => { const d = new Date(); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() + n); return d; };
  const nextMonday = () => { const d = plus(0); d.setDate(d.getDate() + ((8 - d.getDay()) % 7 || 7)); return d; };
  const inputSet = Object.getOwnPropertyDescriptor(g.HTMLInputElement.prototype, 'value').set;   // React tracks the native setter
  const dateRows = new Map();   // input → its chip row
  function uiDateChips(inp, o) {
    if (!inp || dateRows.has(inp)) return dateRows.get(inp);
    o = o || {};
    const today = isoDay(plus(0));
    const past = (o.past != null ? o.past : inp.dataset.chips === 'past') || (inp.max && inp.max <= today);
    const choices = past ? [['Today', plus(0)], ['Yesterday', plus(-1)]] : [['Today', plus(0)], ['Tomorrow', plus(1)], ['Next week', nextMonday()]];
    const row = doc.createElement('div');
    row.className = 'ui-chips ui-datechips';
    row.setAttribute('role', 'group');
    const name = (inp.labels && inp.labels[0] && inp.labels[0].textContent.trim()) || inp.getAttribute('aria-label') || 'Date';
    row.setAttribute('aria-label', 'Quick dates for ' + name);
    row.innerHTML = choices.map(([l, d]) => `<button type="button" class="ui-chip small" data-day="${isoDay(d)}" aria-pressed="false">${l}</button>`).join('');
    const paint = () => {
      row.hidden = inp.hidden || inp.disabled || inp.readOnly;
      for (const b of row.children) {
        const d = b.dataset.day;
        b.hidden = (inp.min && d < inp.min) || (inp.max && d > inp.max);
        b.setAttribute('aria-pressed', String(inp.value === d));
      }
    };
    row.addEventListener('click', (e) => {
      const b = e.target.closest('[data-day]'); if (!b) return;
      e.preventDefault();
      inputSet.call(inp, b.dataset.day);
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      inp.dispatchEvent(new Event('change', { bubbles: true }));
      paint();
    });
    inp.addEventListener('input', paint); inp.addEventListener('change', paint);
    // A label wrapping the box would otherwise label the first chip (a button comes first) and press Today when its
    // name is tapped: tie it to the box itself (Bozza HQ's Add an event, 30 Nov 2026).
    const wrapLabel = inp.closest('label');
    if (wrapLabel && !wrapLabel.htmlFor) { if (!inp.id) inp.id = 'ui-date-' + ++seq; wrapLabel.htmlFor = inp.id; }
    inp.before(row);
    paint();
    dateRows.set(inp, row);
    return row;
  }
  function scanDates(root) {
    for (const [inp, row] of dateRows) { if (!inp.isConnected) { row.remove(); dateRows.delete(inp); } else if (row.nextElementSibling !== inp) inp.before(row); else row.hidden = inp.hidden || inp.disabled || inp.readOnly; }
    if (!root || !root.querySelectorAll) return;
    for (const inp of root.querySelectorAll('input[type="date"]:not([data-nochips])')) {
      // a date box hidden inside a button (a "Pick day" that opens the phone's own calendar) gets none
      if (dateRows.has(inp) || inp.closest('[data-nochips], .ui-btn, button, [role=button]') || inp.hidden) continue;
      const p = inp.parentElement; if (!p) continue;
      const fits = p.matches('.ui-field, label') || !/flex|grid/.test(g.getComputedStyle(p).display) || g.getComputedStyle(p).flexDirection === 'column';
      if (fits) uiDateChips(inp);
    }
  }

  // ── Closing a changed form asks first ────────────────────────────────────────
  // Tom, 30 Nov 2026: "Should closing a changed form always ask 'Keep editing or throw away changes'?" Yes (RULES I6).
  // uiGuardClose(dialog) once, or give the <dialog> data-guard and it's automatic. Each time the sheet opens it notes
  // what its boxes hold; closing it with ✕, Esc, the backdrop or a Cancel button after a change asks Keep editing /
  // Throw away changes. Save closes it as usual (the app's own close isn't stopped). Options: root (the form, if not the
  // whole sheet), changed() (the app's own test), close() (for a sheet that isn't a <dialog>).
  const CLOSERS = '[data-close], [data-x], [data-cancel], [aria-label="Close"], [aria-label="Cancel"]';
  const guards = new WeakMap();
  function uiGuardClose(d, o) {
    if (!d) return null;
    if (guards.has(d)) return guards.get(d);
    o = o || {};
    const root = o.root || d;
    const read = () => JSON.stringify([...root.querySelectorAll('input, select, textarea')]
      .filter((el) => !/^(file|search|button|submit)$/.test(el.type) && !el.closest('[data-noguard], .ui-datechips'))
      .map((el) => (el.type === 'checkbox' || el.type === 'radio' ? el.checked : el.value)));
    let base = read(), off = false;
    const changed = () => !off && (o.changed ? !!o.changed() : read() !== base);
    const ask = async () => {
      if (!changed()) return true;
      const v = await uiAsk({ title: o.title || 'Throw away your changes?', buttons: [
        { label: 'Keep editing', value: null }, { label: 'Throw away changes', value: 'drop', danger: true }] });
      return v === 'drop';
    };
    const shut = async () => { if (!(await ask())) return; off = true; if (o.close) o.close(); else if (d.close) d.close(); };
    d.addEventListener('cancel', (e) => { if (!changed()) return; e.preventDefault(); shut(); });
    d.addEventListener('click', (e) => {
      const closer = e.target === d || (e.target.closest && e.target.closest(CLOSERS)) ||
        (e.target.closest && (() => { const b = e.target.closest('button'); return b && /^(cancel)$/i.test(b.textContent.trim()) ? b : null; })());
      if (!closer || !changed()) return;
      e.preventDefault(); e.stopPropagation(); shut();
    }, true);
    // A sheet used again for the next thing notes its boxes afresh each time it opens.
    if (g.MutationObserver && d.tagName === 'DIALOG') new MutationObserver(() => {
      if (d.open) { off = false; g.setTimeout(() => g.requestAnimationFrame(() => { base = read(); }), 0); }
    }).observe(d, { attributes: true, attributeFilter: ['open'] });
    const guard = { changed, ask, reset() { base = read(); off = false; }, done() { off = true; } };
    guards.set(d, guard);
    return guard;
  }

  // ── Filters: one button, chips in a sheet ─────────────────────────────────────
  // Tom, 30 Nov 2026: "Should filters be chips behind one Filters button, instead of drop-downs?" Yes (RULES I6).
  //   const f = uiFilters(button, {
  //     groups: [{ key: 'genre', label: 'Genre', options: [{ value: 'rock', label: 'Rock' }], multi: false }],
  //     value: { genre: 'rock' },                   // a multi group takes an array
  //     onChange: (value) => draw(value),           // every tap, so the list behind updates as you pick
  //   });
  //   f.value, f.set(value), f.open(), f.clear()
  // The button reads "Filters" with the number set. groups may be a function, for options that change with the data.
  // A single-choice group: tap the chosen chip again to drop it. The sheet ends with Clear filters and Done.
  function uiFilters(btn, o) {
    o = o || {};
    let value = {};
    const groups = () => (typeof o.groups === 'function' ? o.groups() : o.groups) || [];
    const copy = (v) => JSON.parse(JSON.stringify(v || {}));
    const n = () => Object.values(value).reduce((t, v) => t + (Array.isArray(v) ? v.length : v != null && v !== '' ? 1 : 0), 0);
    const paint = () => {
      if (!btn) return;
      const c = n();
      btn.innerHTML = `${icon('filter')}<span>Filters</span>${c ? `<span class="ui-badge">${c}</span>` : ''}`;
      btn.setAttribute('aria-label', c ? `Filters, ${c} on` : 'Filters');
      btn.setAttribute('aria-haspopup', 'dialog');
    };
    const set = (v, quiet) => { value = copy(v); paint(); if (!quiet && o.onChange) o.onChange(copy(value)); };
    const on = (gr, v) => { const cur = value[gr.key]; return gr.multi ? (cur || []).map(String).includes(String(v)) : cur != null && String(cur) === String(v); };
    function open() {
      const id = 'ui-filters-' + ++seq;
      const d = doc.createElement('dialog');
      d.className = 'ui-sheet ui-filters';
      d.setAttribute('aria-labelledby', id + '-t');
      const draw = () => {
        d.querySelector('.body').innerHTML = `<div class="ui-stack">${groups().map((gr, gi) => `<div class="ui-stack" role="group" aria-labelledby="${id}-g${gi}">
          <span class="ui-label" id="${id}-g${gi}">${esc(gr.label)}</span>
          <div class="ui-chips">${gr.options.map((op, oi) => `<button type="button" class="ui-chip" data-g="${gi}" data-o="${oi}" aria-pressed="${on(gr, op.value)}">${esc(op.label)}</button>`).join('')}</div></div>`).join('')}</div>`;
        d.querySelector('[data-clear]').disabled = !n();
      };
      d.innerHTML = `<header><h2 id="${id}-t">Filters</h2>
          <button class="ui-btn quiet icon small" type="button" data-x aria-label="Close">${icon('x') || '×'}</button></header>
        <div class="body"></div>
        <footer class="ui-actions end"><button type="button" class="ui-btn quiet" data-clear>Clear filters</button>
          <button type="button" class="ui-btn primary" data-done>Done</button></footer>`;
      const finish = () => { if (d.open) d.close(); d.remove(); if (btn && btn.isConnected) btn.focus({ preventScroll: true }); };
      d.addEventListener('cancel', (e) => { e.preventDefault(); finish(); });
      d.addEventListener('click', (e) => {
        if (e.target === d || e.target.closest('[data-x], [data-done]')) return finish();
        if (e.target.closest('[data-clear]')) { set({}); return draw(); }
        const c = e.target.closest('[data-g]'); if (!c) return;
        const gr = groups()[+c.dataset.g], op = gr.options[+c.dataset.o];
        const next = copy(value);
        if (gr.multi) { const l = (next[gr.key] || []).filter((x) => String(x) !== String(op.value)); if (!on(gr, op.value)) l.push(op.value); if (l.length) next[gr.key] = l; else delete next[gr.key]; }
        else if (on(gr, op.value)) delete next[gr.key]; else next[gr.key] = op.value;
        set(next);
        // update in place: the sheet doesn't jump
        d.querySelectorAll(`[data-g="${c.dataset.g}"]`).forEach((b) => b.setAttribute('aria-pressed', String(on(gr, gr.options[+b.dataset.o].value))));
        d.querySelector('[data-clear]').disabled = !n();
      });
      doc.body.append(d);
      draw();
      uiCloseOnRoute(d);
      d.showModal();
      d.querySelector('[data-done]').focus({ preventScroll: true });
    }
    if (btn) { btn.addEventListener('click', open); }
    set(o.value, true);
    return { get value() { return copy(value); }, set: (v) => set(v, true), open, clear: () => set({}), paint };
  }

  if (g.MutationObserver) {
    let queued = false;
    const later = () => { if (queued) return; queued = true; g.requestAnimationFrame(() => { queued = false; scanDates(doc.body); doc.querySelectorAll('dialog[data-guard]').forEach((d) => uiGuardClose(d)); }); };
    const begin = () => { later(); new MutationObserver(later).observe(doc.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'type', 'data-guard', 'disabled'] }); };
    if (doc.body) begin(); else doc.addEventListener('DOMContentLoaded', begin);
  }

  Object.assign(g, { uiDateChips, uiGuardClose, uiFilters, uiToast, uiAsk, uiConfirm, uiBusy, uiCopy, uiShare, uiDownload, uiKeepScroll, uiCloseOnRoute });
})(window);
