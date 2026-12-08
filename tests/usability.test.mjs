// Hands-on pass, 7 Dec 2026: the Themes/Tags/Archive/Data page has a way back to Settings,
// the Board's + puts a new task on the board, and a long title in Lists wraps on a phone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = f => readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const html = read('index.html'), src = read('app.js'), css = read('styles.css');

test('the admin page starts with "‹ Settings"', () => {
  const admin = html.slice(html.indexOf('<section id="view-admin"'), html.indexOf('</section>', html.indexOf('<section id="view-admin"')));
  const back = admin.match(/<button[^>]*id="admin-back"[^>]*>([\s\S]*?)<\/button>/);
  assert.ok(back, 'no back button on the admin page');
  assert.match(back[1], /chevron-left/);
  assert.equal(back[1].replace(/<[^>]+>/g, '').trim(), 'Settings');
  assert.match(src, /getElementById\('admin-back'\)\.addEventListener\('click'/);
});

test('showView remembers the page before the admin page', () => {
  const start = src.indexOf('let viewBeforeAdmin');
  const end = src.indexOf('// ============ INIT', start);
  const el = () => ({ setAttribute() {}, classList: { add() {}, remove() {} }, dataset: {} });
  const doc = { querySelectorAll: () => [], getElementById: el };
  const f = new Function('document', 'window', 'markListsVisited', 'syncQuickAddVisibility', 'render',
    'let currentView = "today";' + src.slice(start, end) + '; return { showView, back: () => viewBeforeAdmin };');
  const m = f(doc, { scrollTo() {} }, () => {}, () => {}, () => {});
  m.showView('board'); m.showView('admin'); m.showView('admin');
  assert.equal(m.back(), 'board');
  m.showView('lists'); m.showView('admin');
  assert.equal(m.back(), 'lists');
});

test("the Board's + ticks Add to board", () => {
  const fab = src.slice(src.indexOf("getElementById('fab').addEventListener"), src.indexOf("getElementById('fab').addEventListener") + 600);
  assert.match(fab, /currentView === 'board'[^\n]*task-add-to-kanban'\)\.checked = true/);
});

test('a long Lists title wraps on a phone', () => {
  assert.match(css, /\.list-item-title \{ max-width:none; flex-shrink:1; min-width:0; white-space:normal;/);
});

test('the Data page has no hint line under the restore button', () => {
  const start = src.indexOf("restoreBtn.textContent = 'Restore from a backup'");
  const body = src.slice(start, src.indexOf('\n}\n', start));
  assert.doesNotMatch(body, /ui-hint/);
  assert.doesNotMatch(body, /Restoring only adds/);
});

test('a hidden theme fades only its swatch, so its sub-themes stay readable', () => {
  assert.doesNotMatch(css, /\.theme-row-hidden\s*\{[^}]*opacity/);
  assert.match(css, /\.theme-row-hidden \.theme-swatch\s*\{[^}]*opacity/);
});
