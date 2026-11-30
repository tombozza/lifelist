/* COPY of sites/_shared/chassis/clearx.js — edit the source there and run node _shared/sync.mjs */
/* Clear (×) button on every text and search box. No dependencies; load it as a plain script.
   Source: sites/_shared/chassis/clearx.js, copied into each app by node _shared/sync.mjs (piece "clearx").
   Until 30 Nov 2026 every app kept its own copy (16 of them, drifting); the usability tests of 29 Nov found the same
   three bugs in all of them, so it was folded in here and fixed once:
   - the × was a 20px text glyph, under the 24px tap floor (RULES A4): now a drawn icon on a 32px target;
   - it stayed showing after the page emptied or filled the box in code (Enter to add, a reset): it now follows the
     value however it changes (input, change, keyup, focus, blur, form reset, and the value setter itself);
   - a full-width box inside a padded parent was pinned at the width it had when first drawn (HD Checklist's search at
     75px): it now compares with the parent's content width, so only a box that really is narrower keeps its width.
   It skips the shared picker sheets' search box (.ui-pick lays out its own), number-like boxes, read-only and
   disabled boxes, and anything with data-no-clear. Clearing fires input + change so the page's handlers (React
   included) see it. v4. */
(function () {
  if (window.__clearX) return; window.__clearX = true;
  var SEL = 'input[type=text],input[type=search],input:not([type]),input[type=email],input[type=url],input[type=tel]';
  var X = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true" focusable="false"><path d="M7 7l10 10M17 7L7 17"/></svg>';
  var css = '.clearx-wrap{position:relative;display:inline-flex;align-items:center;width:100%;min-width:0}' +
    '.clearx-wrap>input{width:100%;padding-right:40px !important}' +
    '.clearx-wrap>input::-webkit-search-cancel-button{-webkit-appearance:none;display:none}' +
    '.clearx-btn{position:absolute;right:4px;top:50%;transform:translateY(-50%);width:32px;height:32px;min-width:0;min-height:0;margin:0;padding:0;border:0;border-radius:50%;' +
    'background:transparent;color:inherit;cursor:pointer;display:none;place-items:center;box-shadow:none;-webkit-tap-highlight-color:transparent}' +
    '.clearx-btn::before{content:"";position:absolute;inset:6px;border-radius:50%;background:color-mix(in srgb,currentColor 14%,transparent)}' +
    '.clearx-btn>svg{position:relative;opacity:.75}' +
    '.clearx-btn:hover::before{background:color-mix(in srgb,currentColor 22%,transparent)}' +
    '.clearx-wrap.has-text .clearx-btn{display:grid}';
  var proto = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
  function setNative(el, v) { proto && proto.set ? proto.set.call(el, v) : (el.value = v); }   // React tracks the native setter
  // Code that sets el.value fires no event: hook the box's own value setter so the × follows it. React keeps its own
  // tracker on the element; chain to it rather than replace it.
  function watchValue(el, sync) {
    try {
      var own = Object.getOwnPropertyDescriptor(el, 'value'), base = own || proto;
      if (!base || !base.set || (own && !own.configurable)) return;
      Object.defineProperty(el, 'value', {
        configurable: true, enumerable: base.enumerable,
        get: function () { return base.get.call(this); },
        set: function (v) { base.set.call(this, v); sync(); },
      });
    } catch (e) { /* events still keep it right */ }
  }
  function contentWidth(p) {
    if (!p) return 0;
    var cs = getComputedStyle(p);
    return p.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0);
  }
  function wrap(el) {
    if (el.dataset.clearx || el.inputMode === 'decimal' || el.inputMode === 'numeric' || el.readOnly || el.disabled || el.type === 'hidden' ||
        el.closest('.clearx-wrap') || el.closest('.ui-pick') || el.hasAttribute('data-no-clear')) return;
    el.dataset.clearx = '1';
    var box = document.createElement('span'); box.className = 'clearx-wrap';
    if (el.style.width) box.style.width = el.style.width;
    if (el.style.maxWidth) box.style.maxWidth = el.style.maxWidth;
    if (el.style.flex) box.style.flex = el.style.flex;
    // a box that really is narrower than its parent (an emoji picker, a short code) keeps its width: stretched to fill the
    // wrapper, its × would end up far off to the right. Compared with the parent's CONTENT width, so a full-width box in a
    // padded parent is never pinned (HD Checklist, 29 Nov 2026).
    var cs0 = getComputedStyle(el), vis = !!el.offsetParent, w0 = el.offsetWidth, pw = contentWidth(el.parentElement);
    if (cs0.maxWidth && cs0.maxWidth !== 'none') { box.style.maxWidth = cs0.maxWidth; el.style.maxWidth = 'none'; }   // e.g. max-width: 90px
    if (parseFloat(cs0.flexGrow) > 0) box.style.flex = cs0.flexGrow + ' ' + cs0.flexShrink + ' ' + cs0.flexBasis;
    else if (vis ? (w0 > 0 && pw > 0 && w0 < pw - 4) : (/px$/.test(cs0.width) && cs0.width !== '0px')) {
      box.style.width = vis ? w0 + 'px' : cs0.width; box.style.flex = '0 0 auto';
    }
    var focused = document.activeElement === el, s0 = el.selectionStart, s1 = el.selectionEnd; el.parentNode.insertBefore(box, el); box.appendChild(el);
    // the input's margin belongs to the wrapper, or the × centres on the margin rather than the box
    var cs = getComputedStyle(el); ['Top', 'Right', 'Bottom', 'Left'].forEach(function (k) { var m = cs['margin' + k]; if (m && m !== '0px') { box.style['margin' + k] = m; el.style['margin' + k] = '0'; } });
    if (focused) { el.focus(); try { el.setSelectionRange(s0, s1); } catch (e) {} }
    var x = document.createElement('button'); x.type = 'button'; x.className = 'clearx-btn'; x.tabIndex = -1;
    x.setAttribute('aria-label', 'Clear'); x.innerHTML = X; box.appendChild(x);
    var sync = function () { box.classList.toggle('has-text', !!(proto ? proto.get.call(el) : el.value)); };
    sync();
    ['input', 'change', 'keyup', 'focus', 'blur'].forEach(function (t) { el.addEventListener(t, sync); });
    if (el.form) el.form.addEventListener('reset', function () { setTimeout(sync, 0); });
    watchValue(el, sync);
    x.addEventListener('pointerdown', function (e) { e.preventDefault(); });
    x.addEventListener('click', function (e) {
      e.preventDefault(); e.stopPropagation();
      setNative(el, ''); sync();
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      el.focus();
    });
  }
  function scan(root) { if (root.querySelectorAll) root.querySelectorAll(SEL).forEach(wrap); }
  function start() {
    var s = document.createElement('style'); s.textContent = css; document.head.appendChild(s);
    scan(document);
    new MutationObserver(function (ms) { ms.forEach(function (m) { m.addedNodes.forEach(function (n) {
      if (n.nodeType === 1) { if (n.matches && n.matches(SEL)) wrap(n); scan(n); } }); }); })
      .observe(document.body, { childList: true, subtree: true });
  }
  document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', start) : start();
})();
