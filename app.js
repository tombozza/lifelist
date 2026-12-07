/* =============================================
   Life Kanban — App v2
   ============================================= */
(function () {
'use strict';

// ============ CONSTANTS ============

const STORAGE_KEY = 'life-kanban-v2';
// Sync now goes through Cloudflare Pages Functions (browser -> /api/sync/* -> D1),
// so no database key is ever shipped to the browser. SYNC_CODE namespaces this
// board's blob (and its "-inbox" sibling) in the kanban_sync table.
const SYNC_CODE = 'mpy31l1nrkp69mpy31l1nihblx';

const KANBAN_COLS = [
    // One backlog (4 Nov 2026). It used to be split into Day and Evening;
    // migrateColumns folds both old ids into this one.
    { id: 'backlog',         name: 'Backlog',     backlog: true },
    // Live replaced Next + In Progress (Nov 2026). Everything in it feeds the
    // Today view: planned onto a day, or sitting in Ready until it is.
    { id: 'live',            name: 'Live' },
    { id: 'waiting',         name: 'Waiting' },
    { id: 'blocked',         name: 'Blocked' },
    { id: 'ongoing',         name: 'Ongoing' },
    // Completing a task still parks it here, but the column is never drawn:
    // it was only ever in the way. Tasks leave via "Mark complete" and the
    // list checkbox, and the week's count sits above the board instead.
    { id: 'complete',        name: 'Complete',    offBoard: true },
];

// Where a task lands when it goes on the board. themeIds is no longer used
// (work used to go to a Day column, the rest to Evening) but callers still
// pass it, so the signature stays.

// A tick at the start of a row that opens on tap gets its own 44px tap square (RULES C2, controls.css label.check.zone).
function tickZone(check) {
    const zone = document.createElement('label');
    zone.className = 'check zone';
    zone.addEventListener('click', e => e.stopPropagation());
    zone.appendChild(check);
    return zone;
}

function defaultBacklogCol(themeIds) { return 'backlog'; }

function boardColumns() { return KANBAN_COLS.filter(c => !c.offBoard); }

const SIZE_POINTS = { xs:1, s:2, m:3, l:5, xl:8, xxl:13 };
const SIZE_ORDER   = { xs:0, s:1, m:2, l:3, xl:4, xxl:5 };
// Five levels, with urgent/minimal added either side of the original three so
// existing tasks keep the priority they already had. '' (none) sorts last.
const PRIORITY_ORDER = { urgent:0, high:1, medium:2, low:3, minimal:4, '':5 };
const PRIORITY_LEVELS = [
    { value:'',        label:'None' },
    { value:'minimal', label:'Minimal' },
    { value:'low',     label:'Low' },
    { value:'medium',  label:'Medium' },
    { value:'high',    label:'High' },
    { value:'urgent',  label:'Urgent' },
];

// Tags cut across themes: the same tag can sit on a Work task and a Life one.
// They're grouped into categories (People, When, a holiday, …) so the filter
// rows stay readable, and every category is editable in Admin > Tags.
// The People category is seeded from the old People theme on first run —
// see migratePeopleThemeToTags.
const DEFAULT_TAG_CATEGORIES = [
    { id:'people', name:'People', color:'#5856D6', tags:[] },
    { id:'when',   name:'When',   color:'#30B0C7', tags:[
        { id:'when-day', name:'Day' },
        { id:'when-evening', name:'Evening' },
        { id:'when-weekday', name:'Weekday' },
        { id:'when-weekend', name:'Weekend' },
    ] },
];

const DEFAULT_THEMES = [
    { id:'work',   name:'Work',   color:'#007AFF', subThemes:['Meetings','Proposals','Reports','Strategy','Calls'] },
    { id:'admin',  name:'Admin',  color:'#5856D6', subThemes:['Email','Finance','HR','Planning','Accounts'] },
    { id:'garden', name:'Garden', color:'#34C759', subThemes:['Lawn','Planting','Maintenance','Tools'] },
    { id:'diy',    name:'DIY',    color:'#FF9500', subThemes:['Painting','Building','Repairs','Electrics','Plumbing'] },
    { id:'harry',  name:'Harry',  color:'#FF2D55', subThemes:['School','Activities','Health','Shopping'] },
    { id:'house',  name:'House',  color:'#32ADE6', subThemes:['Cleaning','Organising','Maintenance','Decorating'] },
    { id:'shop',   name:'Shop',   color:'#FF9F0A', subThemes:['Groceries','Clothing','Home','Tech'] },
];

// ============ STATE ============

// Undo (Ctrl/⌘-Z, and the toast's Undo button). saveState() keeps a copy of
// the task list as it was before each change a person made — automatic saves
// (sync merges, rollover, recurring checks) move the baseline but are never
// recorded, so undo always steps back over something you actually did.
let undoStack = [];
let undoBaseline = null;
let userIntentAt = 0;
let undoing = false;
let inSyncMerge = false;

let state = loadState();
undoBaseline = JSON.stringify(state.tasks);
// Today is the front door: the stripped-back list of what's on today.
let currentView = 'today';
let currentThemeTab = 'all';
let currentSort = 'priority';
let currentFilters = { priority:'', size:'', status:'active', search:'', age:'' };
// Tag filters are shared by Lists and Board and deliberately NOT persisted —
// a filter that survives a reload is a filter you forget you switched on.
let activeTagFilter = [];
let tagFilterOpen = false;
let staleBannerDismissed = false;
let reopenReviewAfterTask = false;
let currentAdminTab = 'themes';
let bulkMode = false;
let selectedIds = new Set();
let editingTaskId = null;
let editingThemeId = null;
let ctxTaskId = null;
let ctxInvoker = null;   // the ⋯ button the menu is open under
let snoozedExpanded = new Set();
let snoozeTargetIds = null;
let snoozeFromBulk = false;
// Today view
let todayDay = todayStr();          // the day Today is showing (arrows step through days)
let todayAnchor = todayDay;         // the real date when todayDay was last in step with it
let todayOpenId = null;             // the row with its action strip open
let todayDoneOpen = false;
let todayBacklogOpen = false;
let modalPlanDay = null;            // a task added from Today lands on this day

// Modal field state
let modalThemeIds = [];      // a task can carry several themes
let modalArea = 'home';      // Work or Home, set before (or instead of) a theme
let modalSubTheme = '';
let modalTagIds = [];
let modalSubtasks = [];
// Which folded-away sections of the task modal are showing (renderTaskSections)
let modalOpenSections = new Set();
let modalTagCatsOpen = new Set();
let themeModalFromTask = false;  // theme modal opened over the task modal
let modalPriority = '';
let modalSize = 'xs';
// The column "+ Add task" was clicked in, so a new task lands there rather
// than in whichever backlog its theme would have chosen.
let modalKanbanCol = null;
let modalRecurType = 'daily';
let modalRecurDow = new Set();
let modalMonthlyMode = 'date';
let modalThemeFocus = 'home';

function defaultState() {
    return {
        tasks: [],
        themes: DEFAULT_THEMES.map(t => ({...t, subThemes:[...t.subThemes]})),
        archive: [],
        completionLog: {},
        settings: { theme: 'light' },
        deletedIds: [],
        bin: [],
        themesUpdatedAt: 0,
        tagCategories: DEFAULT_TAG_CATEGORIES.map(c => ({...c, tags: c.tags.map(t => ({...t}))})),
        tagsUpdatedAt: 0,
        smartNotes: [],
        smartNotesUpdatedAt: 0,
        workLog: [],
    };
}

// Legacy single "backlog" column was split into Day/Evening; map old tasks
// (and any arriving via sync from an un-updated device) onto the Day backlog.
// Also treat any task that predates the review feature as already reviewed so
// the review queue only surfaces genuinely new captures.
function migrateColumns(tasks) {
    (tasks || []).forEach(t => {
        // Day + Evening backlogs became one Backlog. An older device can still
        // write the old ids, so this runs after every sync merge too.
        if (t.kanbanColumn === 'backlog-day' || t.kanbanColumn === 'backlog-evening') t.kanbanColumn = 'backlog';
        if (t._prevKanban === 'backlog-day' || t._prevKanban === 'backlog-evening') t._prevKanban = 'backlog';
        // Next and In Progress were folded into Live. An older device can
        // still write the old ids, so this runs after every sync merge too.
        if (t.kanbanColumn === 'next' || t.kanbanColumn === 'in-progress') t.kanbanColumn = 'live';
        // A day only means something while the task is Live (or done, so the
        // day can show what got finished). Anywhere else it's stale.
        if (t.planDay && t.kanbanColumn !== 'live' && t.status !== 'complete') { t.planDay = null; t.carriedFrom = null; }
        if (t.reviewed === undefined) t.reviewed = true;
        // A completed task must never recur again — the live schedule lives on
        // its active successor. Stripping recurring from completed records
        // stops any device (even one on old cached code) from re-spawning them,
        // which is what kept duplicating recurring tasks.
        if (t.status === 'complete' && t.recurring) { t.recurring = null; t.recurringSpawned = true; }
        // Give live recurring tasks a stable chain id so occurrence ids are
        // deterministic across devices (prevents duplicate spawns)
        if (t.recurring && !t.recurRoot) t.recurRoot = t.id;
        // Keep themeIds and the legacy themeId mirror in step. A record last
        // written by an older device carries only themeId, so that wins —
        // otherwise a stale themeIds array would mask the newer choice.
        if (!Array.isArray(t.themeIds) || !t.themeIds.length) {
            t.themeIds = t.themeId ? [t.themeId] : [];
        } else if (t.themeId && !t.themeIds.includes(t.themeId)) {
            t.themeIds = [t.themeId];
        } else {
            t.themeIds = [...new Set(t.themeIds.filter(Boolean))];
            t.themeId = t.themeIds[0] || '';
        }
        if (!Array.isArray(t.tags)) t.tags = [];
        if (!Array.isArray(t.subtasks)) t.subtasks = [];
    });
}

// Classify themes into work/home focus; anything unclassified defaults to
// home, except a theme literally named "Work".
function migrateThemes(themes) {
    (themes || []).forEach(t => {
        if (t.focus === undefined) t.focus = (t.name === 'Work') ? 'work' : 'home';
    });
}

// The People theme becomes the People tag category: its sub-themes are the
// names, so they carry over as tags and every task filed under it keeps its
// person. Runs once (guarded by peopleTagsMigrated) and stashes the original
// theme in removedPeopleTheme so nothing is actually thrown away.
function migratePeopleThemeToTags(p) {
    if (p.peopleTagsMigrated) return false;
    // peopleTagsMigrated is per-device, but this edits SHARED data. A device
    // opening late (or after a storage wipe) would otherwise re-run the whole
    // migration against freshly-seeded defaults. If any task already carries a
    // tag, the migration has happened elsewhere and this device just needs the
    // real categories from the next sync pull.
    if ((p.tasks || []).some(t => Array.isArray(t.tags) && t.tags.length)) {
        p.peopleTagsMigrated = true;
        return true;
    }
    const theme = (p.themes || []).find(t => (t.name || '').trim().toLowerCase() === 'people');
    p.peopleTagsMigrated = true;
    if (!theme) return true;

    const cat = (p.tagCategories || []).find(c => c.id === 'people');
    if (!cat) return true;
    // Names already in the category win, so re-running can't duplicate them
    const byName = new Map(cat.tags.map(t => [t.name.toLowerCase(), t]));
    (theme.subThemes || []).forEach(name => {
        const key = String(name).trim().toLowerCase();
        if (!key || byName.has(key)) return;
        const tag = { id: newTagId('people'), name: String(name).trim() };
        cat.tags.push(tag);
        byName.set(key, tag);
    });

    // Move every task off the theme and onto the matching tag
    (p.tasks || []).forEach(t => {
        const ids = Array.isArray(t.themeIds) && t.themeIds.length
            ? t.themeIds : (t.themeId ? [t.themeId] : []);
        if (!ids.includes(theme.id)) return;
        const tag = byName.get(String(t.subTheme || '').trim().toLowerCase());
        if (tag) {
            if (!Array.isArray(t.tags)) t.tags = [];
            if (!t.tags.includes(tag.id)) t.tags.push(tag.id);
            t.subTheme = '';
        }
        t.themeIds = ids.filter(id => id !== theme.id);
        t.themeId = t.themeIds[0] || '';
        t.updatedAt = Date.now();
    });

    p.removedPeopleTheme = theme;   // keep a copy rather than destroying it
    p.themes = p.themes.filter(t => t.id !== theme.id);
    // Deliberately NOT stamped with Date.now(). Stamping made a just-seeded
    // set of defaults look like the newest edit in the world, so a late
    // migration beat — and wholesale replaced — every real category the user
    // had built. Leaving the timestamps alone lets the first pull win instead.
    return true;
}

function loadState() {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (raw) {
            const p = JSON.parse(raw);
            if (!p.themes || !p.themes.length) p.themes = DEFAULT_THEMES.map(t=>({...t,subThemes:[...t.subThemes]}));
            migrateThemes(p.themes);
            if (!p.archive) p.archive = [];
            if (!p.completionLog) p.completionLog = {};
            if (!p.settings) p.settings = { theme:'light' };
            if (!p.settings.mutedThemes) p.settings.mutedThemes = [];
            if (!p.settings.reminderTime) p.settings.reminderTime = '09:00';
            if (!p.deletedIds) p.deletedIds = [];
            if (!Array.isArray(p.bin)) p.bin = [];
            if (!p.themesUpdatedAt) p.themesUpdatedAt = 0;
            if (!Array.isArray(p.tagCategories)) {
                p.tagCategories = DEFAULT_TAG_CATEGORIES.map(c => ({...c, tags: c.tags.map(t => ({...t}))}));
            }
            if (!p.tagsUpdatedAt) p.tagsUpdatedAt = 0;
            if (!Array.isArray(p.smartNotes)) p.smartNotes = [];
            if (!p.smartNotesUpdatedAt) p.smartNotesUpdatedAt = 0;
            if (!Array.isArray(p.workLog)) p.workLog = [];
            migrateColumns(p.tasks);
            // One entry per archived task (compactArchive) is done further down, once the
            // archive constants exist: run here it hit them before they were defined, threw,
            // and every launch started from an empty board until the cloud pull filled it,
            // so with no signal the board stayed empty (found 2 Dec 2026).
            // Persist straight away: saveState() can't run yet (it writes the
            // `state` this function is still returning), and an unsaved
            // migration would re-run on every load. The bumped tagsUpdatedAt
            // makes the next sync pull push it out to the other devices.
            if (migratePeopleThemeToTags(p)) {
                try { localStorage.setItem(STORAGE_KEY, JSON.stringify(p)); } catch(e) {}
            }
            return p;
        }
    } catch(e) {
        // Never let a failed read be saved over: keep the unread copy aside first.
        console.error('Could not read the saved board:', e);
        try { const raw = localStorage.getItem(STORAGE_KEY); if (raw) localStorage.setItem(STORAGE_KEY + '-unread', raw); } catch(_) {}
    }
    return defaultState();
}

function saveState() {
    const tasksJson = JSON.stringify(state.tasks);
    if (undoBaseline !== null && tasksJson !== undoBaseline && !undoing && !inSyncMerge
        && Date.now() - userIntentAt < 1500) {
        undoStack.push(undoBaseline);
        if (undoStack.length > 30) undoStack.shift();
    }
    undoBaseline = tasksJson;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
}

// Put the task list back as it was before the last change. Only tasks that
// differ are touched, and each gets a fresh updatedAt so the restored version
// wins the next sync; a task the change created is deleted (tombstoned), and
// one it deleted comes back with its tombstone lifted.
function undoLast() {
    const prev = undoStack.pop();
    if (!prev) { showToast('Nothing to undo'); return; }
    const before = JSON.parse(prev);
    const now = Date.now();
    const cur = new Map(state.tasks.map(t => [t.id, t]));
    const prevIds = new Set(before.map(t => t.id));
    const changed = [];
    const restored = before.map(t => {
        const c = cur.get(t.id);
        if (c && JSON.stringify(c) === JSON.stringify(t)) return c;
        changed.push(t);
        return { ...t, updatedAt: now };
    });
    const removed = state.tasks.filter(t => !prevIds.has(t.id));
    // A task the change deleted comes back with a newer "restored" mark, which
    // beats its delete on every device (see RECENTLY DELETED).
    const back = new Set(before.filter(t => !cur.has(t.id)).map(t => t.id));
    state.deletedIds = (state.deletedIds || []).filter(x => !back.has(x.id));
    back.forEach(id => state.deletedIds.push({ id, ts: now, restored: true }));
    removed.forEach(t => state.deletedIds.push({ id: t.id, ts: now }));
    state.tasks = restored;
    undoing = true;
    try { saveState(); } finally { undoing = false; }
    render();
    const what = changed[0] || removed[0];
    showToast('Undone' + (what && what.title ? ': ' + what.title : ''));
}

// A small message at the bottom of the screen, optionally with an Undo
// button (the phone's way to undo, where there's no Ctrl-Z). The shared
// uiToast (vendor/chassis/ui.js, RULES K5); it goes inside an open sheet so
// Undo can still be tapped. opts.undo: true undoes the last change (undoLast),
// or a function to call instead; opts.bad: something failed.
function showToast(msg, opts) {
    opts = opts || {};
    const undo = opts.undo === true ? undoLast : (typeof opts.undo === 'function' ? opts.undo : null);
    return uiToast(msg, { bad: !!opts.bad, undo: undo || undefined });
}

// The colour picker in the theme and tag-category sheets: the shared
// .ui-swatches (a radiogroup of round buttons, colour in --c). <prefix>-color is
// a hidden input holding the value, so the save code just reads it. The last
// swatch is "Custom": a native colour input laid over it, so any colour can
// still be picked, and a colour that isn't in the palette (an older theme's)
// shows there, chosen. A tap updates aria-checked in place, so nothing moves.
const SWATCH_COLORS = [
    ['Blue', '#007AFF'], ['Indigo', '#5856D6'], ['Purple', '#AF52DE'], ['Pink', '#FF2D55'],
    ['Red', '#FF3B30'], ['Orange', '#FF9500'], ['Yellow', '#FFCC00'], ['Green', '#34C759'],
    ['Mint', '#00C7BE'], ['Teal', '#30B0C7'], ['Cyan', '#32ADE6'], ['Brown', '#A2845E'], ['Grey', '#8E8E93'],
];
const SWATCH_RAINBOW = 'conic-gradient(#ff3b30, #ffcc00, #34c759, #32ade6, #5856d6, #ff2d55, #ff3b30)';
function setSwatchColor(prefix, color) {
    document.getElementById(prefix + '-color').value = color;
    const group = document.getElementById(prefix + '-swatches');
    if (!group.childElementCount) {
        SWATCH_COLORS.forEach(([name, hex]) => {
            const b = document.createElement('button');
            b.type = 'button';
            b.setAttribute('role', 'radio');
            b.setAttribute('aria-label', name);
            b.dataset.color = hex;
            b.style.setProperty('--c', hex);
            b.addEventListener('click', () => setSwatchColor(prefix, hex));
            group.appendChild(b);
        });
        const custom = document.createElement('label');
        custom.className = 'swatch-custom';
        custom.setAttribute('role', 'radio');
        custom.title = 'Custom colour';
        const input = document.createElement('input');
        input.type = 'color';
        input.className = 'pick-over';
        input.setAttribute('aria-label', 'Custom colour');
        ['input', 'change'].forEach(ev => input.addEventListener(ev, () => setSwatchColor(prefix, input.value)));
        custom.appendChild(input);
        group.appendChild(custom);
    }
    const want = String(color || '').toLowerCase();
    let matched = false;
    group.querySelectorAll('[data-color]').forEach(b => {
        const on = b.dataset.color.toLowerCase() === want;
        if (on) matched = true;
        b.setAttribute('aria-checked', on ? 'true' : 'false');
    });
    const custom = group.querySelector('.swatch-custom');
    custom.setAttribute('aria-checked', matched ? 'false' : 'true');
    custom.style.setProperty('--c', matched ? SWATCH_RAINBOW : color);
    if (/^#[0-9a-f]{6}$/i.test(color)) custom.querySelector('input').value = color;
}

// Pop-ups are <dialog class="ui-sheet"> (vendor/chassis/components.css), opened with showModal().
function openSheet(id) { const d = document.getElementById(id); if (d && !d.open) d.showModal(); return d; }
function closeSheet(id) { const d = document.getElementById(id); if (d && d.open) d.close(); }
function sheetOpen(id) { const d = document.getElementById(id); return !!(d && d.open); }

// A shared chip or badge in a theme's or tag category's own colour: it takes
// that colour as its --accent, so aria-pressed / .accent paint with it.
function tintChip(el, color) {
    if (!color) return el;
    // a mid colour (Work's blue) reads under 4.5:1 with white and with black: fill it a little deeper (1 Dec 2026)
    const fill = bestContrast(color) < 4.5 ? deepenFor(color) : color;
    el.style.setProperty('--accent', fill);
    el.style.setProperty('--text-on-accent', contrastText(fill));
    return el;
}
function chipBtn(label, pressed) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'ui-chip';
    b.setAttribute('aria-pressed', pressed ? 'true' : 'false');
    b.textContent = label;
    return b;
}

// ============ HELPERS ============

function genId() { return Date.now().toString(36) + Math.random().toString(36).slice(2,7); }

function toDateStr(d) {
    return d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0');
}
function todayStr() { return toDateStr(new Date()); }

function formatDateShort(s) {
    if (!s) return '';
    return uiDate.day(s);
}
function formatDateFull(s) {
    if (!s) return '';
    return uiDate.day(s, { year: true });
}

function addDays(s, n) {
    const d = new Date(s + 'T00:00:00');
    d.setDate(d.getDate() + n);
    return toDateStr(d);
}

function getWeekStart(dateStr) {
    const d = new Date(dateStr + 'T00:00:00');
    const day = d.getDay();
    const diff = day === 0 ? -6 : 1 - day;
    d.setDate(d.getDate() + diff);
    return toDateStr(d);
}

function getWeekKey(dateStr) { return getWeekStart(dateStr || todayStr()); }

function getTheme(id) { return state.themes.find(t => t.id === id) || null; }

// A task can carry more than one theme (e.g. Work + Jim). `themeIds` is the
// source of truth; `themeId` mirrors themeIds[0] so a device still running
// older cached code — and every record already in the cloud — keeps working.
function taskThemeIds(t) {
    if (t && Array.isArray(t.themeIds) && t.themeIds.length) return t.themeIds;
    return (t && t.themeId) ? [t.themeId] : [];
}

function taskThemes(t) { return taskThemeIds(t).map(getTheme).filter(Boolean); }

// The theme a task is grouped under in Lists: its first still-existing one, so
// deleting a theme doesn't drop a two-theme task into "No Theme".
function primaryThemeId(t) {
    const first = taskThemes(t)[0];
    return first ? first.id : '';
}

// Normalise a theme selection onto a task payload: deduped, with the mirror.
function withThemeIds(data, ids) {
    const clean = [...new Set((ids || []).filter(Boolean))];
    return { ...data, themeIds: clean, themeId: clean[0] || '' };
}

// A tag chip, tinted with its category's colour so People and When read as
// different families at a glance.
function tagChipEl(tag) {
    const el = document.createElement('span');
    el.className = 'ui-badge accent chip-tag';
    el.style.setProperty('--accent', tag.category.color);
    el.textContent = tag.name;
    el.title = tag.category.name + ' · ' + tag.name;
    return el;
}

function progressChipEl(task) {
    const p = subtaskProgress(task);
    if (!p) return null;
    const el = document.createElement('span');
    el.className = 'ui-badge chip-progress' + (p.done === p.total ? ' good' : '');
    el.innerHTML = `<span class="chip-progress-bar"><span style="--pct:${p.pct}%"></span></span>${p.pct}%`;
    el.title = `${p.done} of ${p.total} sub-tasks done`;
    return el;
}

// ---- Link ----
// A task can carry one web link. Typed without a scheme ("amazon.co.uk/…")
// it gets https:// so it opens rather than being read as a relative path.
function normaliseUrl(raw) {
    const v = (raw || '').trim();
    if (!v) return '';
    return /^[a-z][a-z0-9+.-]*:/i.test(v) ? v : 'https://' + v;
}
// The modal's Open button follows whatever is in the box.
function syncUrlOpen() {
    const url = normaliseUrl(document.getElementById('task-url').value);
    const open = document.getElementById('task-url-open');
    open.style.display = url ? '' : 'none';
    if (url) open.href = url;
}
function urlHost(url) {
    try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url; }
}
const LINK_SVG = uiIcon('link', { cls: 'sm' });
// The chip is the link: a tap opens it in a new tab without opening the task.
function linkChipEl(task) {
    if (!task.url) return null;
    const a = document.createElement('a');
    a.className = 'ui-badge accent chip-link';
    a.href = task.url;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.innerHTML = LINK_SVG;
    a.appendChild(document.createTextNode(urlHost(task.url)));
    a.title = task.url;
    a.draggable = false;
    a.addEventListener('click', e => e.stopPropagation());
    a.addEventListener('mousedown', e => e.stopPropagation());
    return a;
}

// On a card split out of another task's checklist: a quiet pointer back to
// the task it belongs to.
function parentChipEl(task) {
    const parent = task.parentId && state.tasks.find(t => t.id === task.parentId);
    if (!parent) return null;
    const el = document.createElement('span');
    el.className = 'ui-badge chip-parent';
    el.textContent = '\u21B3 ' + parent.title;
    el.title = 'A step of: ' + parent.title;
    return el;
}

// ---- Sub-tasks ----

// A long-running task's checklist: the card shows how far through it is.
function subtaskProgress(t) {
    const list = Array.isArray(t && t.subtasks) ? t.subtasks : [];
    if (!list.length) return null;
    const done = list.filter(subtaskDone).length;
    return { done, total: list.length, pct: Math.round((done / list.length) * 100) };
}

// A step split out into its own board card (st.cardId) is done when that
// card is complete — the card is the source of truth, so a parent's % is right
// even if the two records synced from different devices. If the card has been
// deleted, the step falls back to its own tick.
function subtaskCard(st) {
    return st && st.cardId ? state.tasks.find(t => t.id === st.cardId && t.status !== 'scheduled') || null : null;
}
function subtaskDone(st) {
    const card = subtaskCard(st);
    return card ? card.status === 'complete' : !!st.done;
}

// Split one step of a task out onto the board as a card of its own. It keeps
// the parent's themes and tags, starts in the Backlog, and stays on the
// parent's checklist, linked, so finishing it moves the parent's %.
function splitSubtaskToCard(parentId, subtaskId, title) {
    const parent = state.tasks.find(t => t.id === parentId);
    if (!parent) return null;
    const st = (parent.subtasks || []).find(x => x.id === subtaskId);
    if (!st || subtaskCard(st)) return subtaskCard(st);
    const card = createTask(withThemeIds({
        title: (title || st.title || '').trim(),
        tags: [...taskTagIds(parent)],
        kanbanColumn: st.done ? 'complete' : 'backlog',
        status: st.done ? 'complete' : 'active',
        reviewed: true,
        parentId: parent.id,
    }, taskThemeIds(parent)));
    if (st.done) { card.completedDate = todayStr(); card._prevKanban = 'backlog'; }
    card.parentId = parent.id;
    state.tasks.push(card);
    st.cardId = card.id;
    parent.updatedAt = Date.now();
    saveState();
    render();
    return card;
}

// Keep the parent's own tick in step with its split-out card, for anything
// that reads st.done directly (and for older devices).
function syncParentStep(card) {
    if (!card.parentId) return;
    const parent = state.tasks.find(t => t.id === card.parentId);
    const st = parent && (parent.subtasks || []).find(x => x.cardId === card.id);
    if (!st) return;
    const done = card.status === 'complete';
    if (st.done !== done) { st.done = done; parent.updatedAt = Date.now(); }
}

// ---- Tags ----

function allTagCategories() { return state.tagCategories || []; }

function getTagCategory(id) { return allTagCategories().find(c => c.id === id) || null; }

function getTag(id) {
    for (const c of allTagCategories()) {
        const t = (c.tags || []).find(x => x.id === id);
        if (t) return { ...t, category: c };
    }
    return null;
}

function taskTagIds(t) { return Array.isArray(t && t.tags) ? t.tags : []; }

// Tag ids must survive being minted in a tight loop (a whole category pasted
// in at once), so keep genId()'s random suffix — truncating it to the
// timestamp alone hands every tag in the same millisecond an identical id.
function newTagId(catId) { return catId + '-' + genId(); }

// A tag id is "<categoryId>-<genId>", and genId never contains a dash, so the
// category it belonged to can always be read back off the id.
function categoryIdFromTagId(tagId) {
    const parts = String(tagId).split('-');
    return parts.length > 1 ? parts.slice(0, -1).join('-') : '';
}

// Category ids are "<slug>-<4 chars>"; turn one back into something readable.
// Theme and category ids are both "<slug>-<4 chars>", so the slug — and with
// it the name it was built from — survives in the id.
function idSlug(id) {
    const parts = String(id).split('-');
    if (parts.length > 1 && parts[parts.length - 1].length === 4) parts.pop();
    return parts.join('-');
}

function titleFromSlug(slug) {
    const words = slug.replace(/-/g, ' ').trim();
    return words ? words.charAt(0).toUpperCase() + words.slice(1) : 'Recovered';
}

function categoryNameFromId(catId) { return titleFromSlug(idSlug(catId)); }

// Self-heal: a tag id still sitting on a task but missing from every category
// means the category was lost rather than deleted — deleting one strips the id
// off the tasks, so an orphan can only come from a wholesale sync overwrite.
// Rebuild the category from the id and hand the tag back, so the loss shows up
// on screen instead of silently taking every chip with it. Names can't be
// recovered, so they come back as placeholders for renaming (which preserves
// the id, and so the tasks keep the tag).
// The same repair for themes, with one important difference: a stale theme id
// usually has a living namesake, because the theme was renamed or rebuilt and
// took a new id with it. Remapping the task onto that theme beats creating a
// duplicate called the same thing. Only when nothing matches is the theme
// rebuilt — and then only if a task that's still live needs it, since a
// dangling id on finished work just wants pointing at the right theme.
function recoverOrphanThemes() {
    const known = new Set(state.themes.map(t => t.id));
    const bySlug = new Map();
    state.themes.forEach(t => {
        const slug = idSlug(t.id);
        if (slug && !bySlug.has(slug)) bySlug.set(slug, t);
        const name = String(t.name || '').trim().toLowerCase();
        if (name && !bySlug.has(name)) bySlug.set(name, t);
    });

    const orphans = new Map();   // id -> { live }
    state.tasks.forEach(t => {
        const live = t.status !== 'complete' && t.status !== 'wont-do';
        taskThemeIds(t).forEach(id => {
            if (known.has(id)) return;
            const entry = orphans.get(id) || { live: false };
            if (live) entry.live = true;
            orphans.set(id, entry);
        });
    });
    if (!orphans.size) return 0;

    const remap = new Map();
    let created = 0;
    orphans.forEach((info, id) => {
        const slug = idSlug(id);
        const hit = bySlug.get(slug);
        if (hit) { remap.set(id, hit.id); return; }
        if (!info.live) return;
        const theme = { id, name: titleFromSlug(slug), color: '#8e8e93',
                        subThemes: [], focus: 'home', recovered: true };
        state.themes.push(theme);
        known.add(id);
        bySlug.set(slug, theme);
        created++;
    });

    let remapped = 0;
    if (remap.size) {
        state.tasks.forEach(t => {
            const ids = taskThemeIds(t);
            if (!ids.some(x => remap.has(x))) return;
            const next = [...new Set(ids.map(x => remap.get(x) || x))];
            t.themeIds = next;
            t.themeId = next[0] || '';
            t.updatedAt = Date.now();
            remapped++;
        });
    }
    // Only a rebuilt theme is a change to the shared themes list; a remap just
    // rewrites tasks, which carry their own updatedAt.
    if (created) state.themesUpdatedAt = Date.now();
    if (created || remapped) {
        console.info('[life-kanban] themes: rebuilt ' + created + ', remapped ' + remapped + ' task(s)');
    }
    return created + remapped;
}

// A silent repair is nearly as bad as a silent loss — say it happened.
function markTagRecovery() {
    state.settings.tagRecoveryNotice = true;
}

function recoveredTagCount() {
    return allTagCategories().reduce((sum, c) => sum + (c.tags || []).filter(t => t.recovered).length, 0);
}

function recoveredThemeCount() {
    return state.themes.filter(t => t.recovered).length;
}

function renderRecoveryNotice(container, kind) {
    if (!state.settings.tagRecoveryNotice) return;
    const n = kind === 'tags' ? recoveredTagCount() : recoveredThemeCount();
    if (!n) return;
    const note = document.createElement('div');
    note.className = 'ui-note warn tag-recovery-note';
    note.innerHTML = kind === 'tags'
        ? `<span><strong>${n} tag${n === 1 ? '' : 's'} recovered.</strong> Rename or delete ${n === 1 ? 'it' : 'them'}.</span>`
        : `<span><strong>${n} theme${n === 1 ? '' : 's'} rebuilt.</strong> Rename or recolour ${n === 1 ? 'it' : 'them'}.</span>`;
    const dismiss = document.createElement('button');
    dismiss.className = 'ui-btn small';
    dismiss.textContent = 'Dismiss';
    dismiss.addEventListener('click', () => {
        // One dismissal clears the lot, so it can't reappear on the other tab
        state.settings.tagRecoveryNotice = false;
        const hadTags = allTagCategories().some(c => c.recovered || (c.tags || []).some(t => t.recovered));
        const hadThemes = state.themes.some(t => t.recovered);
        allTagCategories().forEach(c => { delete c.recovered; (c.tags || []).forEach(t => delete t.recovered); });
        state.themes.forEach(t => { delete t.recovered; });
        // Dismissing is a real edit: stamp it, or the next pull (or another
        // device's push) brings the marks straight back (Health kept its
        // dashed border for weeks this way; 29 Nov 2026)
        if (hadTags) state.tagsUpdatedAt = Date.now();
        if (hadThemes) state.themesUpdatedAt = Date.now();
        saveState();
        renderAdmin();
    });
    note.appendChild(dismiss);
    container.appendChild(note);
}

function recoverOrphanTags() {
    const known = new Set();
    allTagCategories().forEach(c => (c.tags || []).forEach(t => known.add(t.id)));

    const orphans = new Map();   // tagId -> how many live tasks use it
    state.tasks.forEach(t => {
        if (t.status === 'complete' || t.status === 'wont-do') return;
        taskTagIds(t).forEach(id => {
            if (known.has(id)) return;
            orphans.set(id, (orphans.get(id) || 0) + 1);
        });
    });
    if (!orphans.size) return 0;

    // Busiest first, so the placeholder numbering tracks how much a tag is used
    const ordered = [...orphans.entries()].sort((a, b) => b[1] - a[1]).map(e => e[0]);
    let added = 0;
    ordered.forEach(id => {
        const catId = categoryIdFromTagId(id);
        if (!catId) return;
        // Match an existing category by id first, then by the name the id was
        // built from, so a category that was rebuilt under a new id doesn't end
        // up with a same-named twin.
        let cat = getTagCategory(catId);
        if (!cat) {
            const want = categoryNameFromId(catId).toLowerCase();
            cat = allTagCategories().find(c => String(c.name || '').trim().toLowerCase() === want) || null;
        }
        if (!cat) {
            cat = { id: catId, name: categoryNameFromId(catId), color: '#8e8e93', tags: [], recovered: true };
            state.tagCategories.push(cat);
        }
        if (!cat.tags) cat.tags = [];
        cat.tags.push({ id, name: 'Recovered ' + (cat.tags.filter(t => /^Recovered /.test(t.name)).length + 1), recovered: true });
        added++;
    });
    if (added) {
        state.tagsUpdatedAt = Date.now();
        console.info('[life-kanban] recovered ' + added + ' orphaned tag(s)');
    }
    return added;
}

function taskTags(t) { return taskTagIds(t).map(getTag).filter(Boolean); }

// Facet semantics: OR within a category, AND across them. Picking Barney and
// Harry shows either of them; adding Weekend narrows that to the weekend ones.
function taskMatchesTagFilter(t, tagIds) {
    if (!tagIds || !tagIds.length) return true;
    const own = new Set(taskTagIds(t));
    const byCat = new Map();
    tagIds.forEach(id => {
        const tag = getTag(id);
        const key = tag ? tag.category.id : '__gone__';
        if (!byCat.has(key)) byCat.set(key, []);
        byCat.get(key).push(id);
    });
    for (const ids of byCat.values()) {
        if (!ids.some(id => own.has(id))) return false;
    }
    return true;
}

// A task survives a theme filter as long as ONE of its themes is visible, so
// tagging something Work + Jim never makes it vanish from either view.
function themesPass(t, ...excluded) {
    const ids = taskThemeIds(t);
    if (!ids.length) return true;
    return ids.some(id => !excluded.some(set => set.has(id)));
}

function prioRank(t) {
    const v = PRIORITY_ORDER[t.priority];
    return v === undefined ? PRIORITY_ORDER[''] : v;
}

// Spotlighted tasks outrank everything, ahead of even High priority
function spotRank(t) { return t.spotlight ? 0 : 1; }

// Active list captures not yet triaged onto the board (or explicitly kept).
// Anything parked in Notes is deliberately untriaged, so it stays out.
function needsReview(t) {
    return t.status === 'active' && !t.kanbanColumn && !t.reviewed && !isSnoozed(t) && !t.inNotes;
}

// Notes is a parking list for things that aren't a priority at all but
// shouldn't be snoozed or hidden either — they just shouldn't clutter Lists.
function inNotes(t) { return !!t.inNotes; }

function isSnoozed(t) { return !!(t.snoozedUntil && t.snoozedUntil > todayStr()); }

const STALE_DAYS = 30;

function daysSince(dateStr) {
    if (!dateStr) return 0;
    const d = new Date(dateStr + 'T00:00:00');
    return Math.floor((Date.now() - d.getTime()) / 86400000);
}

// Whole days from today until a date (negative once it's in the past)
function daysUntil(dateStr) {
    if (!dateStr) return 0;
    const from = new Date(todayStr() + 'T00:00:00');
    const to = new Date(dateStr + 'T00:00:00');
    return Math.round((to.getTime() - from.getTime()) / 86400000);
}

// Opt-in countdown chip for a task's "do by" date. Returns null when the task
// hasn't asked for one (or has already been finished).
function countdownChip(task) {
    if (!task.countdown || !task.dueDate || task.status !== 'active') return null;
    const n = daysUntil(task.dueDate);
    const chip = document.createElement('span');
    chip.className = 'ui-badge chip-countdown ' + (n <= 2 ? 'bad' : 'warn');
    if (n < 0)       chip.textContent = Math.abs(n) + 'd overdue';
    else if (n === 0) chip.textContent = 'Due today';
    else if (n === 1) chip.textContent = 'Tomorrow';
    else if (n < 14)  chip.textContent = n + ' days left';
    else if (n < 60)  chip.textContent = Math.round(n / 7) + ' weeks left';
    else              chip.textContent = Math.round(n / 30) + ' months left';
    chip.title = 'Do by ' + formatDateFull(task.dueDate);
    return chip;
}

function isWeekend() {
    const day = new Date().getDay();
    return day === 0 || day === 6;
}

// Active list items (not on board, not snoozed, not done) that have been
// sitting around longer than the stale threshold — candidates for snoozing.
function isStale(t) {
    if (t.status !== 'active' || t.kanbanColumn || isSnoozed(t) || t.inNotes) return false;
    return daysSince(t.createdDate) >= STALE_DAYS;
}

// Themes hidden from the Board because it's the weekend and they're marked
// hide-on-weekend.
function weekendHiddenThemeIds() {
    if (!isWeekend()) return new Set();
    return new Set(state.themes.filter(t => t.hideWeekend).map(t => t.id));
}

function themeColor(id) { const t = getTheme(id); return t ? t.color : '#8e8e93'; }

// Pick black or white text for legibility on a given background colour: whichever has the
// higher WCAG contrast. (16 Nov 2026: the old "perceived brightness > 0.6" rule put white on
// Garden green and House blue, 2.2:1 and 2.5:1.)
function bestContrast(hex) {
    if (!hex || hex[0] !== '#' || hex.length < 7) return 21;
    const lin = i => { const v = parseInt(hex.substr(i, 2), 16) / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
    const L = 0.2126 * lin(1) + 0.7152 * lin(3) + 0.0722 * lin(5);
    return Math.max(1.05 / (L + 0.05), (L + 0.05) / (0.0137 + 0.05));
}
// the colour darkened just enough for white words to read 4.6:1
function deepenFor(hex) {
    for (let k = 0.95; k > 0.3; k -= 0.05) {
        const d = '#' + [1, 3, 5].map(i => Math.round(parseInt(hex.substr(i, 2), 16) * k).toString(16).padStart(2, '0')).join('');
        if (1.05 / (luminance(d) + 0.05) >= 4.6) return d;
    }
    return hex;
}
function luminance(hex) {
    const lin = i => { const v = parseInt(hex.substr(i, 2), 16) / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
    return 0.2126 * lin(1) + 0.7152 * lin(3) + 0.0722 * lin(5);
}
function contrastText(hex) {
    if (!hex || hex[0] !== '#' || hex.length < 7) return '#fff';
    const lin = i => { const v = parseInt(hex.substr(i, 2), 16) / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
    const L = 0.2126 * lin(1) + 0.7152 * lin(3) + 0.0722 * lin(5);
    const onWhite = 1.05 / (L + 0.05), onDark = (L + 0.05) / (0.0137 + 0.05);   // #1d1d1f is L ≈ 0.0137
    return onDark > onWhite ? '#1d1d1f' : '#fff';
}

function calcNextRecurring(recurring, fromDate) {
    const d = new Date(fromDate + 'T00:00:00');
    if (recurring.type === 'daily') {
        d.setDate(d.getDate() + (recurring.interval || 1));
    } else if (recurring.type === 'weekly') {
        const target = recurring.dayOfWeek !== undefined ? recurring.dayOfWeek : d.getDay();
        const interval = recurring.interval || 1;
        let diff = target - d.getDay();
        if (diff <= 0) diff += 7 * interval;
        d.setDate(d.getDate() + diff);
    } else if (recurring.type === 'monthly') {
        if (recurring.monthlyMode === 'date') {
            // Anchor to the 1st first, so adding months can't skip one via a
            // short-month overflow (31 Jan + 3 months would land in May)
            d.setDate(1);
            d.setMonth(d.getMonth() + (recurring.interval || 1));
            const lastDay = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
            d.setDate(Math.min(recurring.dayOfMonth || 1, lastDay));
        } else {
            d.setDate(1);
            d.setMonth(d.getMonth() + (recurring.interval || 1));
            const targetDow = recurring.dayOfWeek ?? 1;   // 0 is Sunday, so not `|| 1`
            const weekNum = recurring.weekOfMonth || 1;
            let count = 0;
            while (count < weekNum) {
                if (d.getDay() === targetDow) count++;
                if (count < weekNum) d.setDate(d.getDate() + 1);
            }
        }
    }
    return toDateStr(d);
}

// Does a given date land on a recurrence's pattern? (weekly/monthly only)
function matchesRecurrence(recurring, dateStr) {
    const d = new Date(dateStr + 'T00:00:00');
    if (recurring.type === 'weekly') {
        return d.getDay() === (recurring.dayOfWeek !== undefined ? recurring.dayOfWeek : 1);
    }
    if (recurring.type === 'monthly') {
        if (recurring.monthlyMode === 'date') return d.getDate() === (recurring.dayOfMonth || 1);
        if (d.getDay() !== (recurring.dayOfWeek ?? 1)) return false;
        const occ = Math.floor((d.getDate() - 1) / 7) + 1;
        return occ === (recurring.weekOfMonth || 1);
    }
    return false;
}

// First occurrence on or after a date — used to schedule a brand-new
// recurring task (so "monthly on the 7th" first lands on the coming 7th).
function nextOccurrenceOnOrAfter(recurring, fromDate) {
    if (recurring.type === 'daily') return fromDate;
    let d = fromDate;
    for (let i = 0; i < 400; i++) {
        if (matchesRecurrence(recurring, d)) return d;
        d = addDays(d, 1);
    }
    return calcNextRecurring(recurring, fromDate);
}

// Scheduled = a future recurrence occurrence, dormant until its date, then
// activated straight onto the board. Hidden from lists/board/counts meanwhile.
function isScheduled(t) { return t.status === 'scheduled'; }

// ============ RENDERING ============

// Nothing to capture into on the Admin screens
// Settings rows show their state as the sub line (RULES I10): how many of each
function renderSettingsCounts() {
    const plural = (n, one) => n + ' ' + one + (n === 1 ? '' : 's');
    const set = (id, text) => { const el = document.getElementById(id); if (el) el.textContent = text; };
    set('settings-themes-sub', plural(state.themes.length, 'theme'));
    const cats = allTagCategories();
    set('settings-tags-sub', plural(cats.length, 'group') + ' · ' + plural(cats.reduce((n, c) => n + (c.tags || []).length, 0), 'tag'));
    const archived = new Set();
    (state.archive || []).forEach(w => (w.tasks || []).forEach(t => archived.add(t.id)));
    set('settings-archive-sub', plural(archived.size, 'task'));
    const binned = binList(state, Date.now()).length;
    set('settings-bin-sub', binned ? plural(binned, 'task') : 'Empty');
}

function savedNoteOpen() {
    return currentView === 'notes' && !noteDraft && noteSel !== 'parked' && !!getSmartNote(noteSel);
}

function syncQuickAddVisibility() {
    // A saved note has its own add box (it files the item into the note), so the
    // app-wide one would be a second, identical box (Tom: yes, 30 Nov 2026)
    document.getElementById('quick-add').style.display = currentView === 'admin' || savedNoteOpen() || workLogOpen() ? 'none' : '';
    // + adds a task, which means nothing on Admin, and there it sat on top of
    // the tag boxes' Add buttons
    document.getElementById('fab').hidden = currentView === 'admin';
    // On Today it lines up with the centred list beneath it
    document.getElementById('quick-add').classList.toggle('quick-add-narrow', currentView === 'today');
    const target = quickAddPlanTarget();
    document.getElementById('quick-add-input').setAttribute('aria-label', target === undefined
        ? 'Quick add'
        : 'Add to ' + (target === todayStr() ? 'today' : longDay(target)));
}

// On Today, quick add plans straight onto today. undefined = not on Today,
// so it goes to Review as usual.
function quickAddPlanTarget() {
    if (currentView !== 'today') return undefined;
    return todayDay < todayStr() ? todayStr() : todayDay;   // nothing gets added to the past
}

function render() {
    // A redraw replaces the ⋯ buttons; a menu left hanging from a removed one
    // would lose its place, so close it
    if (ctxInvoker && !ctxInvoker.isConnected) hideContextMenu();
    if (currentView === 'lists') renderLists();
    else if (currentView === 'today') renderToday();
    else if (currentView === 'board') renderBoard();
    else if (currentView === 'notes') renderNotes();
    else if (currentView === 'admin') renderAdmin();
    if (sheetOpen('review-modal')) {
        if (reviewQueue().length) renderReviewList();
        else closeReviewModal();
    }
}

// ---- LISTS ----

function hiddenThemeIds() {
    if (state.settings.showHidden) return new Set();
    return new Set(state.themes.filter(t => t.hidden).map(t => t.id));
}

// Per-device "muted" themes — quick-toggled off on the Board
function mutedThemeIds() { return new Set(state.settings.mutedThemes || []); }

function toggleThemeMute(id) {
    const list = state.settings.mutedThemes || (state.settings.mutedThemes = []);
    const i = list.indexOf(id);
    if (i >= 0) list.splice(i, 1); else list.push(id);
    saveState();
    renderBoard();
}

function renderLists() {
    const cur = getTheme(currentThemeTab);
    if (currentThemeTab !== 'all' && (!cur || (cur.hidden && !state.settings.showHidden))) currentThemeTab = 'all';
    renderFilterStatus();
    updateFiltersButton();
    renderStaleBanner();
    renderThemeTabs();
    renderTagFilter('lists-tag-filter');
    renderListContent();
}

function filtersActive() {
    return !!(currentFilters.priority || currentFilters.size || currentFilters.age || currentFilters.search
        || (currentFilters.status && currentFilters.status !== 'active'));
}

function clearListFilters() {
    currentFilters.priority = ''; currentFilters.size = ''; currentFilters.age = '';
    currentFilters.search = ''; currentFilters.status = 'active';
    document.getElementById('list-search').value = '';
    staleBannerDismissed = false;
    renderLists();
}

function renderFilterStatus() {
    const bar = document.getElementById('filter-status');
    if (!filtersActive()) { bar.style.display = 'none'; return; }
    const parts = [];
    if (currentFilters.search) parts.push('“' + currentFilters.search + '”');
    if (currentFilters.priority) parts.push(currentFilters.priority[0].toUpperCase() + currentFilters.priority.slice(1) + ' priority');
    if (currentFilters.size) parts.push('Size ' + currentFilters.size.toUpperCase());
    if (currentFilters.status && currentFilters.status !== 'active') parts.push(currentFilters.status === 'complete' ? 'Completed' : 'Incl. done');
    if (currentFilters.age) {
        const m = { '7':'In list 1+ week', '14':'In list 2+ weeks', '30':'In list 1+ month', '90':'In list 3+ months' };
        parts.push(m[currentFilters.age] || ('In list ' + currentFilters.age + '+ days'));
    }
    bar.style.display = 'flex';
    bar.innerHTML = '';
    const label = document.createElement('span');
    label.className = 'ui-spacer';
    label.textContent = 'Filtered: ' + parts.join(' · ');
    bar.appendChild(label);
    const clear = document.createElement('button');
    clear.className = 'ui-btn small primary';
    clear.textContent = 'Clear';
    clear.addEventListener('click', clearListFilters);
    bar.appendChild(clear);
}

function activeFilterCount() {
    let n = 0;
    if (currentFilters.search) n++;
    if (currentFilters.priority) n++;
    if (currentFilters.size) n++;
    if (currentFilters.age) n++;
    if (currentFilters.status && currentFilters.status !== 'active') n++;
    if (currentSort !== 'priority') n++;
    return n;
}

// Lists' filters: one Filters button, chips in a sheet (Tom, 30 Nov 2026: "filters are chips behind one Filters
// button"; RULES I6). currentFilters / currentSort stay the source of truth; the sheet reads and writes them.
let listFilters = null;
const LIST_FILTER_GROUPS = () => [
    { key: 'show', label: 'Show', options: [{ value: 'all', label: 'Include done' }, { value: 'complete', label: 'Done only' }] },
    { key: 'priority', label: 'Priority', options: PRIORITY_LEVELS.filter(lv => lv.value).slice().reverse().map(lv => ({ value: lv.value, label: lv.label })) },
    { key: 'size', label: 'Size', options: ['xs', 's', 'm', 'l', 'xl', 'xxl'].map(v => ({ value: v, label: v.toUpperCase() })) },
    { key: 'age', label: 'In the list for', options: [{ value: '7', label: '1+ week' }, { value: '14', label: '2+ weeks' }, { value: '30', label: '1+ month' }, { value: '90', label: '3+ months' }] },
    { key: 'sort', label: 'Sort by', options: [{ value: 'size', label: 'Size' }, { value: 'date', label: 'Date added' }, { value: 'points', label: 'Points' }] },
];
function listFilterValue() {
    const v = {};
    if (currentFilters.status && currentFilters.status !== 'active') v.show = currentFilters.status;
    if (currentFilters.priority) v.priority = currentFilters.priority;
    if (currentFilters.size) v.size = currentFilters.size;
    if (currentFilters.age) v.age = String(currentFilters.age);
    if (currentSort !== 'priority') v.sort = currentSort;
    return v;
}
function setupListFilters() {
    listFilters = uiFilters(document.getElementById('open-filters'), {
        groups: LIST_FILTER_GROUPS,
        value: listFilterValue(),
        onChange: v => {
            currentFilters.status = v.show || 'active';
            currentFilters.priority = v.priority || '';
            currentFilters.size = v.size || '';
            currentFilters.age = v.age || '';
            currentSort = v.sort || 'priority';
            renderLists();
        },
    });
}

function updateFiltersButton() {
    if (listFilters) listFilters.set(listFilterValue(), true);
    document.getElementById('open-filters').classList.toggle('has-active', activeFilterCount() > 0);
}

function reviewQueue() {
    const hidden = hiddenThemeIds();
    return state.tasks.filter(t => themesPass(t, hidden) && needsReview(t));
}

// A small "Review" button with its count at the end of the board's toolbar
// (it used to be a full-width note that pushed the board down)
function renderReviewBanner() {
    const btn = document.getElementById('review-banner');
    const n = reviewQueue().length;
    btn.hidden = !n;
    btn.querySelector('.ui-badge').textContent = n || '';
    btn.title = n + ' to review';
    if (!btn.dataset.wired) { btn.dataset.wired = '1'; btn.addEventListener('click', openReviewModal); }
}

// Tom (20 Nov 2026): new items should pop up "whenever I open … otherwise I'll miss
// stuff". So the Review sheet opens by itself on launch, and when the app comes back after
// being away at least REVIEW_PROMPT_AWAY_MS (a phone keeps the PWA alive, so going back to it
// is "opening" it). Once per opening: closing it leaves it closed until the next one. Never
// over another sheet (or the password gate), and never with nothing to review.
const REVIEW_PROMPT_AWAY_MS = 10 * 60 * 1000;
function promptReviewOnOpen() {
    if (!reviewQueue().length || document.querySelector('dialog[open]')) return;
    openReviewModal();
}

function openReviewModal() {
    renderReviewList();
    openSheet('review-modal');
}

function closeReviewModal() {
    closeSheet('review-modal');
}

function renderReviewList() {
    const list = document.getElementById('review-list');
    list.innerHTML = '';
    const queue = reviewQueue();
    document.getElementById('review-title').textContent = queue.length
        ? `${queue.length} new item${queue.length > 1 ? 's' : ''} to review` : 'Review new items';
    if (!queue.length) {
        list.innerHTML = `<div class="ui-empty"><span class="icon">${uiIcon('circle-check')}</span><strong>All caught up</strong></div>`;
        return;
    }
    const box = listBox(list);
    sortKanbanFirst(queue).forEach(task => {
        box.appendChild(createListItem(task, { review: true }));
    });
}

function renderStaleBanner() {
    const banner = document.getElementById('stale-banner');
    const hidden = hiddenThemeIds();
    const stale = state.tasks.filter(t => themesPass(t, hidden) && isStale(t));
    const snoozedUntil = state.settings.staleSnoozeUntil;
    if (!stale.length || staleBannerDismissed || currentFilters.age
        || (snoozedUntil && todayStr() < snoozedUntil)) {
        banner.style.display = 'none';
        return;
    }
    banner.style.display = 'flex';
    banner.innerHTML = '';
    const txt = document.createElement('span');
    txt.className = 'ui-spacer';
    txt.innerHTML = `<strong>${stale.length}</strong> task${stale.length>1?'s':''} over ${STALE_DAYS} days old`;
    banner.appendChild(txt);
    const actions = document.createElement('div');
    actions.className = 'ui-actions';
    const review = document.createElement('button');
    review.className = 'ui-btn small';   // one filled button per screen: Add is the one (RULES K2)
    review.textContent = 'Review';
    review.addEventListener('click', () => {
        // Clear anything that could hide stale items, then filter to 30+ days
        // across every theme (the count is theme-wide, so the view must be too)
        currentThemeTab = 'all';
        currentFilters.priority = ''; currentFilters.size = ''; currentFilters.search = '';
        currentFilters.status = 'active'; currentFilters.age = String(STALE_DAYS);
        document.getElementById('list-search').value = '';
        if (!bulkMode) document.getElementById('bulk-select-btn').click();
        renderLists();
    });
    const dismiss = document.createElement('button');
    dismiss.className = 'ui-btn quiet icon small';
    dismiss.setAttribute('aria-label', 'Snooze until next week');
    dismiss.innerHTML = uiIcon('x');
    dismiss.title = 'Snooze until next week';
    // Closing snoozes the reminder until the start of next week, so it stops
    // nagging but comes back for the following weekly review.
    dismiss.addEventListener('click', () => {
        staleBannerDismissed = true;
        state.settings.staleSnoozeUntil = addDays(getWeekStart(todayStr()), 7);
        saveState();
        renderStaleBanner();
    });
    actions.appendChild(review);
    actions.appendChild(dismiss);
    banner.appendChild(actions);
}

// One collapsible tag-filter block, rendered into whichever view is showing.
// Collapsed by default so it costs a single line until it's wanted.
function renderTagFilter(hostId) {
    const host = document.getElementById(hostId);
    if (!host) return;
    host.innerHTML = '';
    const cats = allTagCategories().filter(c => (c.tags || []).length);
    if (!cats.length) return;

    const head = document.createElement('div');
    head.className = 'ui-chips tag-filter-head';
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'ui-chip';
    toggle.setAttribute('aria-expanded', tagFilterOpen ? 'true' : 'false');
    toggle.innerHTML = `Tags${uiIcon(tagFilterOpen ? 'chevron-down' : 'chevron-right')}`;
    toggle.addEventListener('click', () => { tagFilterOpen = !tagFilterOpen; render(); });
    head.appendChild(toggle);

    if (activeTagFilter.length) {
        const count = document.createElement('span');
        count.className = 'ui-badge accent';
        count.textContent = activeTagFilter.length + ' on';
        head.appendChild(count);
        // Name the active tags even when collapsed, so a filter can't hide
        activeTagFilter.map(getTag).filter(Boolean).forEach(tag => {
            const chip = tintChip(chipBtn(tag.name, true), tag.category.color);
            chip.title = tag.category.name + ' · ' + tag.name;
            chip.addEventListener('click', () => toggleTagFilter(tag.id));
            head.appendChild(chip);
        });
        const clear = document.createElement('button');
        clear.className = 'ui-btn quiet small';
        clear.textContent = 'Clear';
        clear.addEventListener('click', () => { activeTagFilter = []; render(); });
        head.appendChild(clear);
    }
    host.appendChild(head);

    if (!tagFilterOpen) return;
    const body = document.createElement('div');
    body.className = 'ui-card flat tag-filter-body';
    cats.forEach(cat => {
        const row = document.createElement('div');
        row.className = 'ui-chips tag-filter-row';
        const label = document.createElement('span');
        label.className = 'ui-label tag-cat-label';
        label.textContent = cat.name;
        row.appendChild(label);
        [...cat.tags].sort((a,b) => a.name.localeCompare(b.name)).forEach(tag => {
            const on = activeTagFilter.includes(tag.id);
            const btn = tintChip(chipBtn(tag.name, on), cat.color);
            btn.addEventListener('click', () => toggleTagFilter(tag.id));
            row.appendChild(btn);
        });
        body.appendChild(row);
    });
    host.appendChild(body);
}

function toggleTagFilter(id) {
    const i = activeTagFilter.indexOf(id);
    if (i === -1) activeTagFilter.push(id); else activeTagFilter.splice(i, 1);
    render();
}

function renderThemeTabs() {
    const container = document.getElementById('lists-theme-tabs');
    container.innerHTML = '';
    const allBtn = chipBtn('All', currentThemeTab === 'all');
    allBtn.addEventListener('click', () => { currentThemeTab = 'all'; renderLists(); });
    container.appendChild(allBtn);

    [...state.themes].filter(t => !t.hidden || state.settings.showHidden).sort((a,b) => a.name.localeCompare(b.name)).forEach(theme => {
        const btn = tintChip(chipBtn(theme.name, currentThemeTab === theme.id), theme.color);
        btn.addEventListener('click', () => { currentThemeTab = theme.id; renderLists(); });
        container.appendChild(btn);
    });
}

function getFilteredTasks() {
    const today = todayStr();
    const hidden = hiddenThemeIds();
    return state.tasks.filter(t => {
        if (t.status === 'scheduled') return false; // dormant recurrence
        if (t.inNotes) return false;               // parked over in Notes
        if (!themesPass(t, hidden)) return false;
        if (currentFilters.status === 'active' && (t.status === 'complete' || t.status === 'wont-do')) return false;
        if (currentFilters.status === 'complete' && t.status !== 'complete') return false;
        if (currentFilters.priority && t.priority !== currentFilters.priority) return false;
        if (currentFilters.size && t.size !== currentFilters.size) return false;
        if (currentFilters.age && daysSince(t.createdDate) < parseInt(currentFilters.age)) return false;
        if (!taskMatchesTagFilter(t, activeTagFilter)) return false;
        if (currentThemeTab !== 'all' && !taskThemeIds(t).includes(currentThemeTab)) return false;
        if (currentFilters.search) {
            if (!fuzzyMatch(currentFilters.search, t.title, t.subTheme || '', ...taskTags(t).map(x => x.name))) return false;
        }
        return true;
    });
}

// The chosen sort (default Priority) orders tasks within a group; the
// selected sort supersedes priority, with priority then title as tiebreaks.
function chosenSortCompare(a, b) {
    // When reviewing the aged-tasks filter, longest-in-list comes first
    // (oldest createdDate wins) regardless of the chosen sort.
    if (currentFilters.age) {
        const d = (a.createdDate || '').localeCompare(b.createdDate || '');
        if (d !== 0) return d;
    }
    if (currentSort === 'size') {
        const d = (SIZE_ORDER[b.size]||0) - (SIZE_ORDER[a.size]||0);
        if (d !== 0) return d;
    } else if (currentSort === 'points') {
        const d = (SIZE_POINTS[b.size]||0) - (SIZE_POINTS[a.size]||0);
        if (d !== 0) return d;
    } else if (currentSort === 'date') {
        const d = (b.createdDate||'').localeCompare(a.createdDate||'');
        if (d !== 0) return d;
    }
    const pd = prioRank(a) - prioRank(b);
    if (pd !== 0) return pd;
    return (a.title || '').localeCompare(b.title || '');
}

// Tier within a theme group: on-board first, then off-board, then plain list
function tierRank(t) {
    if (t.kanbanColumn) return 0;
    if (t.offKanban) return 1;
    return 2;
}

function sortKanbanFirst(tasks) {
    const colIndex = {};
    boardColumns().forEach((c, i) => colIndex[c.id] = i);
    return [...tasks].sort((a, b) => {
        // Spotlight floats to the very top of its theme group
        const sd = spotRank(a) - spotRank(b);
        if (sd !== 0) return sd;
        const td = tierRank(a) - tierRank(b);
        if (td !== 0) return td;
        // Within the on-board tier: high priority first, then position on the
        // board (Backlog → Complete), then title
        if (a.kanbanColumn && b.kanbanColumn) {
            const pd = prioRank(a) - prioRank(b);
            if (pd !== 0) return pd;
            const colDiff = (colIndex[a.kanbanColumn] ?? 99) - (colIndex[b.kanbanColumn] ?? 99);
            if (colDiff !== 0) return colDiff;
            return (a.title || '').localeCompare(b.title || '');
        }
        return chosenSortCompare(a, b);
    });
}

// Everything parked in Notes, grouped by theme like Lists and honouring the
// same tag filter — but without the priority/age machinery, which is the
// whole point of the list.
function notesTasks() {
    const hidden = hiddenThemeIds();
    return state.tasks.filter(t =>
        t.inNotes && t.status !== 'complete' && t.status !== 'wont-do'
        && themesPass(t, hidden) && taskMatchesTagFilter(t, activeTagFilter));
}

function renderNotes() {
    const y = window.scrollY;
    renderNoteBar();
    const worklog = !noteDraft && noteSel === 'worklog';
    const parked = !worklog && (noteSel === 'parked' || (noteSel !== 'new' && !getSmartNote(noteSel) && !noteDraft));
    const tf = document.getElementById('notes-tag-filter');
    tf.style.display = parked && !noteDraft ? '' : 'none';
    if (noteDraft) renderNoteBuilder();
    else if (worklog) renderWorkLog();
    else if (!parked) renderSmartNote(getSmartNote(noteSel));
    else renderParkedNotes();
    syncQuickAddVisibility();
    window.scrollTo(0, y);
}

// Task rows sit in a shared list on a card (.ui-card > .ui-list), one per group.
function listBox(container) {
    const card = document.createElement('div');
    card.className = 'ui-card flat list-box';
    const list = document.createElement('div');
    list.className = 'ui-list';
    card.appendChild(list);
    container.appendChild(card);
    return list;
}
function groupLabel(container, text) {
    const label = document.createElement('div');
    label.className = 'ui-label list-group-label';
    label.textContent = text;
    container.appendChild(label);
    return label;
}
function emptyState(title, hint) {
    const e = document.createElement('div');
    e.className = 'ui-empty';
    const s = document.createElement('strong');
    s.textContent = title;
    e.appendChild(s);
    if (hint) { const h = document.createElement('p'); h.className = 'ui-hint'; h.innerHTML = hint; e.appendChild(h); }
    return e;
}

function renderParkedNotes() {
    renderTagFilter('notes-tag-filter');
    const container = document.getElementById('notes-content');
    container.innerHTML = '';
    const all = notesTasks();
    if (!all.length) {
        container.appendChild(emptyState('Nothing parked here yet'));
        return;
    }
    const grouped = {};
    all.forEach(t => {
        const key = primaryThemeId(t) || '__none__';
        (grouped[key] = grouped[key] || []).push(t);
    });
    const order = [...state.themes].sort((a,b) => a.name.localeCompare(b.name)).map(th => th.id);
    order.unshift('__none__');
    order.forEach(tid => {
        if (!grouped[tid] || !grouped[tid].length) return;
        const theme = getTheme(tid);
        groupLabel(container, theme ? theme.name : 'No theme');
        const box = listBox(container);
        grouped[tid]
            .sort((a,b) => (a.title||'').localeCompare(b.title||''))
            .forEach(t => box.appendChild(createListItem(t)));
    });
}

// ---- Work log (2 Dec 2026) ----
// Tom: notes on his work briefs while he's on the stand-up call. Each entry is
// a brief tag from his brief log spreadsheet (D184, R12…), an optional status
// change (the spreadsheet's own status list) and a note. Notes only: nothing
// goes back to the spreadsheet. Lives in Notes › Work log.
//
// state.workLog = [{ id, tag, status, note, at, updatedAt, deleted? }]
// Synced as a union per entry, newest updatedAt wins, so there's no wholesale
// stamp to guard. A delete keeps the entry with deleted:true (an Undo is a newer
// edit that clears it), so a device that still has it can't bring it back.
// Brief tags and any extra statuses come from the entries themselves, so adding
// one is just using it.

// >>> worklog-core
const WORK_STATUSES = ['Future', 'Committed', 'To Triage', 'Brief Rewrite', 'Steering', 'Backlog', 'Paused',
    'Triaged', 'In Progress', 'Active', 'Designs Done', 'Complete', 'Cancelled', 'Replaced', 'Rejected'];

function mergeWorkLog(a, b) {
    const m = new Map();
    [...(Array.isArray(a) ? a : []), ...(Array.isArray(b) ? b : [])].forEach(e => {
        if (!e || !e.id) return;
        const have = m.get(e.id);
        if (!have || (e.updatedAt || 0) > (have.updatedAt || 0)) m.set(e.id, e);
    });
    return [...m.values()];
}
// Does `mine` hold anything `theirs` lacks or has older? (decides a push back)
function workLogAhead(mine, theirs) {
    const t = new Map((theirs || []).map(e => [e && e.id, e]));
    return (mine || []).some(e => { const r = t.get(e.id); return !r || (e.updatedAt || 0) > (r.updatedAt || 0); });
}
function workLogEntries(log) {
    return (log || []).filter(e => e && !e.deleted).sort((x, y) => (y.at || 0) - (x.at || 0));
}
function normTag(s) { return String(s || '').trim().replace(/\s+/g, ' ').toUpperCase(); }
// Brief tags used before, the most recent first
function workLogTags(log) {
    const seen = new Map();
    workLogEntries(log).forEach(e => { if (e.tag && !seen.has(e.tag)) seen.set(e.tag, e.at || 0); });
    return [...seen.keys()];
}
// The spreadsheet's statuses, then any Tom has added himself
function workLogStatuses(log) {
    const out = [...WORK_STATUSES];
    workLogEntries(log).forEach(e => { if (e.status && !out.some(s => s.toLowerCase() === e.status.toLowerCase())) out.push(e.status); });
    return out;
}
// <<< worklog-core

function addWorkEntry({ tag, status, note }) {
    const now = Date.now();
    if (!Array.isArray(state.workLog)) state.workLog = [];
    const e = { id: 'wl-' + genId(), tag: normTag(tag), status: status || '', note: (note || '').trim(), at: now, updatedAt: now };
    state.workLog.push(e);
    saveState();
    return e;
}
function updateWorkEntry(id, patch) {
    const e = (state.workLog || []).find(x => x.id === id);
    if (!e) return;
    Object.assign(e, patch, { updatedAt: Date.now() });
    if ('tag' in patch) e.tag = normTag(patch.tag);
    saveState();
}
function deleteWorkEntry(id) {
    const e = (state.workLog || []).find(x => x.id === id);
    if (!e) return;
    updateWorkEntry(id, { deleted: true });
    renderNotes();
    showToast('Deleted note' + (e.tag ? ' on ' + e.tag : ''), { undo: () => { updateWorkEntry(id, { deleted: false }); renderNotes(); } });
}

function workLogOpen() { return currentView === 'notes' && !noteDraft && noteSel === 'worklog'; }

async function pickWorkTag(current) {
    const r = await uiPick({
        title: 'Brief', label: 'Find or add a brief',
        items: workLogTags(state.workLog).map(t => ({ id: t, name: t })),
        current,
        extras: [{ id: '', name: 'No brief' }],
        add: async name => normTag(name),
    });
    return r ? r.id : null;
}
async function pickWorkStatus(current) {
    const r = await uiPick({
        title: 'Status change', label: 'Find or add a status',
        items: workLogStatuses(state.workLog).map(s => ({ id: s, name: s })),
        current,
        extras: [{ id: '', name: 'No change' }],
        add: async name => name.trim().replace(/\s+/g, ' '),
    });
    return r ? r.id : null;
}
// A pick field (looks like a text box, shows the choice); the value sits on data-v
function setPickField(btn, value, none) {
    btn.dataset.v = value || '';
    btn.innerHTML = value ? '<span></span>' : '<span class="none"></span>';
    btn.firstChild.textContent = value || none;
}

let workLogQuery = '';
function renderWorkLog() {
    const container = document.getElementById('notes-content');
    // The add box keeps what's half typed across a redraw (a sync landing mid-note)
    const old = container.querySelector('.worklog-add');
    const draft = old ? { tag: old.querySelector('[data-f="tag"]').dataset.v, status: old.querySelector('[data-f="status"]').dataset.v, note: old.querySelector('[data-f="note"]').value, focus: old.contains(document.activeElement) ? document.activeElement.dataset.f : '' } : null;
    container.innerHTML = '';

    const form = document.createElement('form');
    form.className = 'ui-card worklog-add';
    form.innerHTML = `
        <div class="worklog-picks">
            <div class="ui-field"><span id="wl-tag-l">Brief</span><button type="button" class="ui-input ui-pickfield" data-f="tag" aria-labelledby="wl-tag-l"></button></div>
            <div class="ui-field"><span id="wl-status-l">Status change</span><button type="button" class="ui-input ui-pickfield" data-f="status" aria-labelledby="wl-status-l"></button></div>
        </div>
        <label class="ui-field"><span>Note</span><textarea class="ui-input" data-f="note" rows="2"></textarea></label>
        <div class="ui-actions"><span class="ui-spacer"></span><button type="submit" class="ui-btn primary">Add note</button></div>`;
    const tagBtn = form.querySelector('[data-f="tag"]');
    const stBtn = form.querySelector('[data-f="status"]');
    const noteBox = form.querySelector('[data-f="note"]');
    setPickField(tagBtn, draft ? draft.tag : '', 'No brief');
    setPickField(stBtn, draft ? draft.status : '', 'No change');
    if (draft) noteBox.value = draft.note;
    tagBtn.addEventListener('click', async () => {
        const v = await pickWorkTag(tagBtn.dataset.v);
        if (v !== null) setPickField(tagBtn, v, 'No brief');
        (v !== null ? stBtn : tagBtn).focus({ preventScroll: true });
    });
    stBtn.addEventListener('click', async () => {
        const v = await pickWorkStatus(stBtn.dataset.v);
        if (v !== null) setPickField(stBtn, v, 'No change');
        (v !== null ? noteBox : stBtn).focus({ preventScroll: true });
    });
    // Enter adds (Shift-Enter for a new line), as in every add box
    noteBox.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit(); } });
    form.addEventListener('submit', e => {
        e.preventDefault();
        const tag = tagBtn.dataset.v, status = stBtn.dataset.v, note = noteBox.value.trim();
        if (!note && !status) { noteBox.focus({ preventScroll: true }); return; }
        addWorkEntry({ tag, status, note });
        setPickField(tagBtn, '', 'No brief');
        setPickField(stBtn, '', 'No change');
        noteBox.value = '';
        renderWorkLogList();
        tagBtn.focus({ preventScroll: true });
    });
    container.appendChild(form);

    const search = document.createElement('input');
    search.type = 'search';
    search.className = 'ui-input worklog-search';
    search.setAttribute('aria-label', 'Search');
    search.placeholder = 'Search';
    search.value = workLogQuery;
    search.addEventListener('input', () => { workLogQuery = search.value; renderWorkLogList(); });
    container.appendChild(search);

    const list = document.createElement('div');
    list.className = 'ui-stack worklog-list';
    container.appendChild(list);
    renderWorkLogList();
    search.hidden = !workLogEntries(state.workLog).length;

    if (draft && draft.focus) { const f = form.querySelector(`[data-f="${draft.focus}"]`); if (f) f.focus({ preventScroll: true }); }
}

function renderWorkLogList() {
    const list = document.querySelector('#notes-content .worklog-list');
    if (!list) return;
    const search = document.querySelector('#notes-content .worklog-search');
    list.innerHTML = '';
    const all = workLogEntries(state.workLog);
    if (search) search.hidden = !all.length;
    if (!all.length) { list.appendChild(emptyState('No notes yet')); return; }
    const q = workLogQuery.trim();
    const rows = q ? uiFuzzy.find(all, q, e => [e.tag, e.status, e.note]) : all;
    if (!rows.length) { list.appendChild(emptyState('No matches')); return; }
    const days = new Map();
    rows.forEach(e => { const d = toDateStr(new Date(e.at)); (days.get(d) || days.set(d, []).get(d)).push(e); });
    days.forEach((entries, d) => {
        const group = document.createElement('div');
        groupLabel(group, uiDate.label(d));
        const box = listBox(group);
        entries.forEach(e => box.appendChild(workLogRow(e)));
        list.appendChild(group);
    });
}

function workLogRow(e) {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'ui-row worklog-row';
    row.innerHTML = `<span class="main"><span class="worklog-top"></span><span class="worklog-note"></span></span><span class="worklog-time"></span>`;
    const top = row.querySelector('.worklog-top');
    if (e.tag) { const t = document.createElement('strong'); t.textContent = e.tag; top.appendChild(t); }
    if (e.status) { const b = document.createElement('span'); b.className = 'ui-badge'; b.textContent = e.status; top.appendChild(b); }
    if (!top.childNodes.length) top.remove();
    const note = row.querySelector('.worklog-note');
    if (e.note) note.textContent = e.note; else note.remove();
    row.querySelector('.worklog-time').textContent = uiDate.time(e.at);
    row.setAttribute('aria-label', [e.tag, e.status, e.note].filter(Boolean).join(', ') + ', ' + uiDate.time(e.at));
    row.addEventListener('click', () => openWorkEntry(e.id));
    return row;
}

let workEditId = null;
function openWorkEntry(id) {
    const e = (state.workLog || []).find(x => x.id === id);
    if (!e) return;
    workEditId = id;
    const tagBtn = document.getElementById('wl-edit-tag'), stBtn = document.getElementById('wl-edit-status');
    setPickField(tagBtn, e.tag, 'No brief');
    setPickField(stBtn, e.status, 'No change');
    document.getElementById('wl-edit-tag-v').value = e.tag || '';
    document.getElementById('wl-edit-status-v').value = e.status || '';
    document.getElementById('wl-edit-note').value = e.note || '';
    openSheet('worklog-modal');
}
function setupWorkLogSheet() {
    const tagBtn = document.getElementById('wl-edit-tag'), stBtn = document.getElementById('wl-edit-status');
    tagBtn.addEventListener('click', async () => {
        const v = await pickWorkTag(tagBtn.dataset.v);
        if (v !== null) { setPickField(tagBtn, v, 'No brief'); document.getElementById('wl-edit-tag-v').value = v; }
    });
    stBtn.addEventListener('click', async () => {
        const v = await pickWorkStatus(stBtn.dataset.v);
        if (v !== null) { setPickField(stBtn, v, 'No change'); document.getElementById('wl-edit-status-v').value = v; }
    });
    const d = document.getElementById('worklog-modal');
    // ✕ and the backdrop close it; with changes the shared guard (data-guard) asks first
    d.querySelector('[data-close]').addEventListener('click', () => closeSheet('worklog-modal'));
    d.addEventListener('click', e => { if (e.target === d) closeSheet('worklog-modal'); });
    const close = () => { uiGuardClose(d).done(); closeSheet('worklog-modal'); };
    document.getElementById('wl-edit-save').addEventListener('click', () => {
        if (!workEditId) return;
        updateWorkEntry(workEditId, { tag: tagBtn.dataset.v, status: stBtn.dataset.v, note: document.getElementById('wl-edit-note').value.trim() });
        close();
        renderNotes();
    });
    document.getElementById('wl-edit-delete').addEventListener('click', () => {
        const id = workEditId;
        close();
        if (id) deleteWorkEntry(id);
    });
}

// ---- Saved notes (smart lists) ----
// A saved note is a standing filter: "everything in Shop › Black Friday",
// "Shop but not Black Friday", "anything tagged Mum". It lists every active
// task that matches, wherever it lives (list, board, parked), so shopping and
// errands can sit off the board and still be one tap away.
//
// note = { id, name, inc: {themes, subs, tags}, exc: {themes, subs, tags} }
// subs are "themeId::Sub-theme name" — a sub-theme name alone is ambiguous
// (House and Garden both have Maintenance). Inside a group any one match will
// do; every group that has something in it must match; anything in exc rules
// the task out. Synced wholesale via smartNotesUpdatedAt, like tags.

let noteSel = (() => { try { return localStorage.getItem('lk-note-sel') || 'parked'; } catch { return 'parked'; } })();
let noteDraft = null;      // the filter being built or edited, or null

function getSmartNote(id) { return (state.smartNotes || []).find(n => n.id === id) || null; }
function setNoteSel(id) {
    noteSel = id;
    try { localStorage.setItem('lk-note-sel', id); } catch {}
}
function emptyRules() { return { themes: [], subs: [], tags: [] }; }
function subKey(themeId, name) { return themeId + '::' + name; }
function splitSubKey(k) { const i = k.indexOf('::'); return [k.slice(0, i), k.slice(i + 2)]; }
function hasRules(r) { return !!(r && (r.themes.length || r.subs.length || r.tags.length)); }

function rulesHit(t, r) {
    const ths = taskThemeIds(t);
    const tags = taskTagIds(t);
    return {
        themes: r.themes.some(id => ths.includes(id)),
        subs: r.subs.some(k => { const [tid, name] = splitSubKey(k); return ths.includes(tid) && (t.subTheme || '') === name; }),
        tags: r.tags.some(id => tags.includes(id)),
    };
}
function noteMatches(t, note) {
    if (t.status !== 'active') return false;
    if (!hasRules(note.inc)) return false;
    const hit = rulesHit(t, note.inc);
    for (const g of ['themes', 'subs', 'tags']) if (note.inc[g].length && !hit[g]) return false;
    const out = rulesHit(t, note.exc);
    return !(out.themes || out.subs || out.tags);
}
function noteTasks(note) {
    return state.tasks.filter(t => noteMatches(t, note))
        .sort((a, b) => (a.title || '').localeCompare(b.title || ''));
}

function saveSmartNotes() {
    state.smartNotesUpdatedAt = Date.now();
    saveState();
}

function renderNoteBar() {
    const bar = document.getElementById('notes-bar');
    bar.innerHTML = '';
    const pill = (label, id, active) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'ui-chip';
        b.setAttribute('aria-pressed', active ? 'true' : 'false');
        b.textContent = label;
        b.addEventListener('click', () => {
            noteDraft = null;
            setNoteSel(id);
            renderNotes();
        });
        bar.appendChild(b);
    };
    const onParked = !noteDraft && noteSel !== 'worklog' && (noteSel === 'parked' || !getSmartNote(noteSel));
    pill('Parked', 'parked', onParked);
    pill('Work log', 'worklog', !noteDraft && noteSel === 'worklog');
    (state.smartNotes || []).forEach(n => pill(n.name, n.id, !noteDraft && noteSel === n.id || (noteDraft && noteDraft.id === n.id)));
    const add = document.createElement('button');
    add.type = 'button';
    add.className = 'ui-chip';
    add.setAttribute('aria-pressed', noteDraft && !noteDraft.id ? 'true' : 'false');
    add.innerHTML = uiIcon('plus') + 'Filter';
    add.title = 'New note';
    add.addEventListener('click', () => {
        noteDraft = { id: null, name: '', inc: emptyRules(), exc: emptyRules() };
        renderNotes();
    });
    bar.appendChild(add);
}

function noteRows(container, tasks) {
    const box = listBox(container);
    tasks.forEach(t => box.appendChild(createListItem(t)));
}

function renderSmartNote(note) {
    const container = document.getElementById('notes-content');
    container.innerHTML = '';
    const tasks = noteTasks(note);

    const head = document.createElement('div');
    head.className = 'ui-head note-head';
    head.innerHTML = `<div class="ui-spacer"><h3 class="ui-h2 note-title"></h3><p class="ui-hint note-rules"></p></div>`;
    head.querySelector('.note-title').textContent = note.name;
    head.querySelector('.note-rules').textContent = describeRules(note) + ' · ' + tasks.length;
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.className = 'ui-btn small';
    edit.textContent = 'Edit';
    edit.addEventListener('click', () => {
        noteDraft = JSON.parse(JSON.stringify(note));
        renderNotes();
    });
    head.appendChild(edit);
    container.appendChild(head);

    // Adding here files the item straight into the note's theme / sub-theme /
    // tag and parks it, so it never lands on the board or clutters Lists.
    const form = document.createElement('form');
    form.className = 'note-add';
    form.innerHTML = '<input type="text" class="ui-input" autocomplete="off"><button type="submit" class="ui-btn primary">Add</button>';
    const input = form.querySelector('input');
    input.setAttribute('aria-label', 'Add to ' + note.name);
    form.addEventListener('submit', e => {
        e.preventDefault();
        const title = input.value.trim();
        if (!title) return;
        addTask(noteNewTaskData(note, title));
        const fresh = document.querySelector('#notes-content .note-add input');
        if (fresh) fresh.focus({ preventScroll: true });
    });
    container.appendChild(form);

    if (!tasks.length) {
        container.appendChild(emptyState('Nothing matches yet'));
        return;
    }
    noteRows(container, tasks);
}

function noteNewTaskData(note, title) {
    const inc = note.inc;
    let themeId = inc.themes[0] || '';
    let subTheme = '';
    if (inc.subs.length) {
        const [tid, name] = splitSubKey(inc.subs.find(k => !themeId || splitSubKey(k)[0] === themeId) || inc.subs[0]);
        themeId = tid; subTheme = name;
    }
    return withThemeIds({
        title, subTheme,
        tags: inc.tags.slice(0, 1),
        inNotes: true, reviewed: true,
    }, themeId ? [themeId] : []);
}

function ruleNames(r) {
    // "Shop › Black Friday" already says Shop, so don't say it twice
    const covered = new Set(r.subs.map(k => splitSubKey(k)[0]));
    return [
        ...r.themes.filter(id => !covered.has(id)).map(id => getTheme(id)?.name).filter(Boolean),
        ...r.subs.map(k => { const [tid, name] = splitSubKey(k); return (getTheme(tid)?.name || '?') + ' › ' + name; }),
        ...r.tags.map(id => getTag(id)?.name).filter(Boolean),
    ];
}
function describeRules(note) {
    const inc = ruleNames(note.inc), exc = ruleNames(note.exc);
    return (inc.join(' + ') || 'Nothing') + (exc.length ? ', not ' + exc.join(', ') : '');
}

// The builder is a live filter: tap a pill once to show what has it, again to
// leave it out, a third time to clear it. The results update underneath, and
// "Save as note" keeps the filter.
function renderNoteBuilder() {
    const d = noteDraft;
    const container = document.getElementById('notes-content');
    container.innerHTML = '';
    const box = document.createElement('div');
    box.className = 'ui-card flat note-builder';

    const stateOf = (g, v) => d.inc[g].includes(v) ? 'inc' : d.exc[g].includes(v) ? 'exc' : '';
    const cycle = (g, v) => {
        const st = stateOf(g, v);
        d.inc[g] = d.inc[g].filter(x => x !== v);
        d.exc[g] = d.exc[g].filter(x => x !== v);
        if (st === '') d.inc[g].push(v);
        else if (st === 'inc') d.exc[g].push(v);
        renderNotes();
    };
    const pill = (g, v, label, color) => {
        const st = stateOf(g, v);
        // Three states on one shared chip: pressed = show, .out = leave out
        const b = tintChip(chipBtn((st === 'exc' ? '\u2212 ' : '') + label, st === 'inc'), color);
        if (st === 'exc') b.classList.add('out');
        b.title = st === 'inc' ? 'Showing — tap to leave out' : st === 'exc' ? 'Left out — tap to clear' : 'Tap to show';
        b.addEventListener('click', () => cycle(g, v));
        return b;
    };
    const group = (label, pills) => {
        if (!pills.length) return;
        const g = document.createElement('div');
        g.className = 'ui-stack nf-group';
        const l = document.createElement('div');
        l.className = 'ui-label';
        l.textContent = label;
        g.appendChild(l);
        const row = document.createElement('div');
        row.className = 'ui-chips';
        pills.forEach(p => row.appendChild(p));
        g.appendChild(row);
        box.appendChild(g);
    };

    const themes = [...state.themes].sort((a, b) => a.name.localeCompare(b.name));
    group('Themes', themes.map(th => pill('themes', th.id, th.name, th.color)));
    // Sub-themes only for the themes picked — listing every theme's would
    // bury the tags, and a "Mum" sub-theme reads just like the Mum tag
    const picked = themes.filter(th => d.inc.themes.includes(th.id)
        || d.inc.subs.concat(d.exc.subs).some(k => splitSubKey(k)[0] === th.id));
    picked.forEach(th => {
        const subs = [...(th.subThemes || [])].sort((a, b) => a.localeCompare(b));
        group(th.name + ' sub-themes', subs.map(n => pill('subs', subKey(th.id, n), n, th.color)));
    });
    allTagCategories().filter(c => (c.tags || []).length).forEach(c =>
        group(c.name, c.tags.map(tag => pill('tags', tag.id, tag.name, c.color))));
    container.appendChild(box);

    // Save bar
    const save = document.createElement('div');
    save.className = 'note-save';
    const name = document.createElement('input');
    name.type = 'text';
    name.className = 'ui-input';
    name.setAttribute('aria-label', 'Name');
    name.value = d.name;
    name.addEventListener('input', () => { d.name = name.value; });
    const ok = document.createElement('button');
    ok.type = 'button';
    ok.className = 'ui-btn primary';
    ok.textContent = d.id ? 'Save' : 'Save as note';
    const commit = () => {
        const n = d.name.trim() || ruleNames(d.inc).join(' + ');
        if (!hasRules(d.inc) || !n) { name.focus(); return; }
        const rec = { id: d.id || genId(), name: n, inc: d.inc, exc: d.exc };
        state.smartNotes = d.id
            ? state.smartNotes.map(x => x.id === d.id ? rec : x)
            : [...(state.smartNotes || []), rec];
        saveSmartNotes();
        noteDraft = null;
        setNoteSel(rec.id);
        renderNotes();
    };
    ok.addEventListener('click', commit);
    name.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); commit(); } });
    save.appendChild(name);
    save.appendChild(ok);
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'ui-btn';
    cancel.textContent = 'Cancel';
    cancel.addEventListener('click', () => { noteDraft = null; renderNotes(); });
    save.appendChild(cancel);
    if (d.id) {
        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'ui-btn danger quiet note-del';
        del.textContent = 'Delete note';
        del.addEventListener('click', async () => {
            if (!await uiConfirm({ title: 'Delete the note "' + d.name + '"?', body: 'The tasks in it stay where they are.', ok: 'Delete note', cancel: 'Keep it' })) return;
            state.smartNotes = state.smartNotes.filter(x => x.id !== d.id);
            saveSmartNotes();
            noteDraft = null;
            setNoteSel('parked');
            renderNotes();
        });
        save.appendChild(del);
    }
    container.appendChild(save);

    if (!hasRules(d.inc)) return;
    const label = document.createElement('div');
    label.className = 'ui-label list-group-label';
    const tasks = noteTasks(d);
    label.textContent = describeRules(d) + ' · ' + tasks.length;
    container.appendChild(label);
    noteRows(container, tasks);
}

function renderListContent() {
    const container = document.getElementById('lists-content');
    container.innerHTML = '';
    const all = getFilteredTasks();

    if (!all.length) {
        container.appendChild(emptyState('No tasks here yet'));
        return;
    }

    const appendGroup = (groupKey, groupTasks) => {
        const active = groupTasks.filter(t => !isSnoozed(t));
        const snoozed = groupTasks.filter(isSnoozed);
        const box = listBox(container);
        sortKanbanFirst(active).forEach(t => box.appendChild(createListItem(t)));
        if (snoozed.length) {
            const open = snoozedExpanded.has(groupKey);
            const toggle = document.createElement('button');
            toggle.type = 'button';
            toggle.className = 'ui-row no-chevron snoozed-toggle';
            toggle.innerHTML = open
                ? 'Hide snoozed'
                : `${uiIcon('clock', { cls: 'sm' })}Show ${snoozed.length} snoozed`;
            toggle.addEventListener('click', () => {
                if (open) snoozedExpanded.delete(groupKey); else snoozedExpanded.add(groupKey);
                renderLists();
            });
            box.appendChild(toggle);
            if (open) sortKanbanFirst(snoozed).forEach(t => box.appendChild(createListItem(t)));
        }
    };

    // Aged-tasks review (30-day banner): one flat list of list-only cards,
    // longest-in-list first, so the oldest across every theme surface together.
    // On-board and snoozed items are excluded to match the banner's count.
    if (currentFilters.age) {
        const aged = all.filter(t => !t.kanbanColumn && !isSnoozed(t))
            .sort((a, b) => (a.createdDate || '').localeCompare(b.createdDate || ''));
        if (!aged.length) {
            container.appendChild(emptyState('Nothing sitting that long'));
            return;
        }
        const box = listBox(container);
        aged.forEach(t => box.appendChild(createListItem(t)));
        return;
    }

    // Group by theme if "all" tab
    if (currentThemeTab === 'all') {
        const grouped = {};
        all.forEach(t => {
            const key = primaryThemeId(t) || '__none__';
            if (!grouped[key]) grouped[key] = [];
            grouped[key].push(t);
        });
        const themeOrder = [...state.themes].sort((a,b) => a.name.localeCompare(b.name)).map(th => th.id);
        themeOrder.unshift('__none__');
        themeOrder.forEach(tid => {
            if (!grouped[tid] || !grouped[tid].length) return;
            const theme = getTheme(tid);
            groupLabel(container, theme ? theme.name : 'No theme');
            appendGroup(tid, grouped[tid]);
        });
    } else {
        appendGroup(currentThemeTab, all);
    }
}

function createListItem(task, opts = {}) {
    const row = document.createElement('div');
    row.className = 'ui-row list-item';
    if (opts.review) row.classList.add('review-item');
    if (task.priority) row.classList.add('priority-' + task.priority);
    if (task.spotlight) row.classList.add('spotlight');
    if (task.offKanban && !task.kanbanColumn) row.classList.add('off-kanban');
    if (task.status === 'complete') row.classList.add('completed');
    if (task.status === 'wont-do') row.classList.add('wont-do');
    row.dataset.taskId = task.id;

    // Bulk checkbox
    if (bulkMode) {
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.className = 'list-select-cb';
        cb.checked = selectedIds.has(task.id);
        cb.addEventListener('change', () => {
            if (cb.checked) selectedIds.add(task.id); else selectedIds.delete(task.id);
            document.getElementById('bulk-count').textContent = selectedIds.size + ' selected';
        });
        row.appendChild(cb);
    }

    // Complete checkbox
    const check = document.createElement('input');
    check.type = 'checkbox';
    check.className = 'list-check';
    check.checked = task.status === 'complete';
    check.setAttribute('aria-label', 'Done');
    check.addEventListener('click', e => e.stopPropagation());
    check.addEventListener('change', () => completeTask(task.id));
    row.appendChild(tickZone(check));

    // Body
    const body = document.createElement('div');
    body.className = 'list-item-body';
    body.addEventListener('click', () => {
        if (opts.review) { reopenReviewAfterTask = true; closeReviewModal(); }
        openTaskModal(task.id);
    });

    const title = document.createElement('span');
    title.className = 'list-item-title';
    if (task.spotlight) {
        const star = document.createElement('span');
        star.className = 'spotlight-star';
        star.innerHTML = uiIcon('star', { cls: 'sm' });
        title.appendChild(star);
    }
    title.appendChild(document.createTextNode(task.title));
    body.appendChild(title);

    const chips = document.createElement('div');
    chips.className = 'list-item-chips';

    if (needsReview(task)) {
        const nw = document.createElement('span');
        nw.className = 'ui-badge accent';
        nw.textContent = 'New';
        chips.appendChild(nw);
    }
    if (task.offKanban && !task.kanbanColumn) {
        const ok = document.createElement('span');
        ok.className = 'ui-badge';
        ok.textContent = 'Off board';
        chips.appendChild(ok);
    }

    // No theme chips on cards (Tom, 4 Nov 2026): the filters do the sorting, and
    // the solid colour pulled the eye away from the title. Tags stay.
    const listParent = parentChipEl(task);
    if (listParent) chips.appendChild(listParent);
    taskTags(task).forEach(tag => chips.appendChild(tagChipEl(tag)));
    const listProg = progressChipEl(task);
    if (listProg) chips.appendChild(listProg);
    const listLink = linkChipEl(task);
    if (listLink) chips.appendChild(listLink);
    if (task.subTheme) {
        const sc = document.createElement('span');
        sc.className = 'ui-badge';
        sc.textContent = task.subTheme;
        chips.appendChild(sc);
    }
    if (task.size) {
        const sz = document.createElement('span');
        sz.className = 'ui-badge';
        sz.textContent = task.size.toUpperCase();
        chips.appendChild(sz);
    }
    if (task.recurring) {
        const rc = document.createElement('span');
        rc.className = 'ui-badge';
        rc.innerHTML = uiIcon('repeat') + (task.runCount > 0 ? '#' + task.runCount : '');
        rc.title = 'Repeats';
        chips.appendChild(rc);
    }
    const today = todayStr();
    const cd = countdownChip(task);
    if (cd) {
        chips.appendChild(cd);
    } else if (task.dueDate) {
        const due = document.createElement('span');
        due.className = 'ui-badge ' + (task.dueDate < today ? 'bad' : 'warn');
        due.textContent = 'Due ' + formatDateShort(task.dueDate);
        chips.appendChild(due);
    }
    if (task.doDate && !task.kanbanColumn && task.status === 'active') {
        const dd = document.createElement('span');
        dd.className = 'ui-badge accent';
        dd.textContent = 'Do ' + formatDateShort(task.doDate);
        chips.appendChild(dd);
    }
    if (isSnoozed(task)) {
        row.classList.add('snoozed');
        const sn = document.createElement('span');
        sn.className = 'ui-badge';
        sn.textContent = 'Snoozed until ' + formatDateShort(task.snoozedUntil);
        chips.appendChild(sn);
    } else if (currentFilters.age && !opts.review && !task.kanbanColumn) {
        // Only surface "days in list" while reviewing the aged-tasks filter
        // (e.g. via the 30-day banner) — otherwise it's just clutter.
        const st = document.createElement('span');
        st.className = 'ui-badge warn';
        st.textContent = daysSince(task.createdDate) + 'd in list';
        chips.appendChild(st);
    }
    body.appendChild(chips);
    row.appendChild(body);

    // Right side group
    const right = document.createElement('div');
    right.className = 'list-item-right';

    if (task.kanbanColumn) {
        const kb = document.createElement('span');
        kb.className = 'ui-badge good';
        kb.textContent = (KANBAN_COLS.find(c=>c.id===task.kanbanColumn)||{name:task.kanbanColumn}).name;
        right.appendChild(kb);
    }

    // To kanban / remove from kanban button
    const kanbanBtn = document.createElement('button');
    kanbanBtn.type = 'button';
    kanbanBtn.className = 'ui-btn quiet icon small list-item-to-kanban' + (task.kanbanColumn ? ' on-kanban' : '');
    kanbanBtn.title = task.kanbanColumn ? 'Take off board' : 'Add to board';
    kanbanBtn.setAttribute('aria-label', kanbanBtn.title);
    if (task.kanbanColumn) {
        // Back to the list, not an ×: an × read as delete (Tom: yes, 30 Nov 2026)
        kanbanBtn.innerHTML = uiIcon('arrow-back-up');
    } else {
        kanbanBtn.innerHTML = uiIcon('arrow-right');
    }
    kanbanBtn.addEventListener('click', e => {
        e.stopPropagation();
        if (task.kanbanColumn) backToList(task.id);
        else moveToKanban(task.id);
    });
    right.appendChild(kanbanBtn);

    const dateEl = document.createElement('span');
    dateEl.className = 'list-item-date';
    dateEl.textContent = formatDateShort(task.createdDate);
    right.appendChild(dateEl);

    if (opts.review) {
        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'ui-btn quiet icon small danger list-item-delete';
        del.title = 'Delete';
        del.setAttribute('aria-label', 'Delete');
        del.innerHTML = uiIcon('trash');
        del.addEventListener('click', e => { e.stopPropagation(); binTask(task.id); });
        right.appendChild(del);
    } else {
        const menu = document.createElement('button');
        menu.type = 'button';
        menu.className = 'ui-btn quiet icon small list-item-menu';
        menu.setAttribute('aria-label', 'More');
        menu.innerHTML = uiIcon('dots');
        menuButtonFor(menu, task.id);
        right.appendChild(menu);
    }

    row.appendChild(right);
    return row;
}

// ---- BOARD ----

// Daily "review your Lists" reminder: shows on the Board from the configured
// time onward if the Lists page hasn't been opened yet today (per-device).
function reminderDue() {
    const s = state.settings;
    if (!s.reminderEnabled) return false;
    const today = todayStr();
    if (s.lastListVisit === today) return false;
    if (s.reminderSkipDate === today) return false;
    if (s.reminderSnoozeUntil && Date.now() < s.reminderSnoozeUntil) return false;
    const now = new Date();
    const hhmm = String(now.getHours()).padStart(2,'0') + ':' + String(now.getMinutes()).padStart(2,'0');
    return hhmm >= (s.reminderTime || '09:00');
}

function renderListReminder() {
    const banner = document.getElementById('list-reminder');
    banner.style.display = (currentView === 'board' && reminderDue()) ? 'flex' : 'none';
}

function markListsVisited() {
    state.settings.lastListVisit = todayStr();
    saveState();
    renderListReminder();
}

// Each theme is classified as a work- or home-focus theme (set in the theme
// editor); the board's focus control flips whole groups of chips at once.
function themeFocus(t) { return t.focus === 'work' ? 'work' : 'home'; }

// The focus indicator is derived from the chip states rather than stored:
// exactly the work set on = Work, exactly the home set on = Home, anything
// else (including everything on) = All. That way toggling any chip by hand
// moves the indicator correctly on its own.
function deriveBoardFocus(themes, muted) {
    const work = themes.filter(t => themeFocus(t) === 'work');
    const home = themes.filter(t => themeFocus(t) === 'home');
    if (!work.length || !home.length) return 'all';
    const workAllOn  = work.every(t => !muted.has(t.id));
    const workAllOff = work.every(t => muted.has(t.id));
    const homeAllOn  = home.every(t => !muted.has(t.id));
    const homeAllOff = home.every(t => muted.has(t.id));
    if (workAllOn && homeAllOff) return 'work';
    if (homeAllOn && workAllOff) return 'home';
    return 'all';
}

function setBoardFocus(mode) {
    if (mode === 'all') state.settings.mutedThemes = [];
    else if (mode === 'work') state.settings.mutedThemes = state.themes.filter(t => themeFocus(t) !== 'work').map(t => t.id);
    else state.settings.mutedThemes = state.themes.filter(t => themeFocus(t) === 'work').map(t => t.id);
    saveState();
    renderBoard();
}

function renderBoardFilter() {
    const container = document.getElementById('board-filter');
    container.innerHTML = '';
    const weekendHidden = weekendHiddenThemeIds();
    const visibleThemes = state.themes.filter(t => (!t.hidden || state.settings.showHidden) && !weekendHidden.has(t.id));
    const muted = mutedThemeIds();

    // Focus segmented control: All / Work / Home presets
    const seg = document.createElement('div');
    seg.className = 'ui-seg focus-seg';
    const currentFocus = deriveBoardFocus(visibleThemes, muted);
    [['all','All'], ['work','Work'], ['home','Home']].forEach(([mode, label]) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.setAttribute('aria-pressed', currentFocus === mode ? 'true' : 'false');
        b.textContent = label;
        b.addEventListener('click', () => setBoardFocus(mode));
        seg.appendChild(b);
    });
    container.appendChild(seg);

    // Every theme is an on/off chip: filled with its colour when on, dimmed
    // when off. Off chips simply hide that theme's cards.
    [...visibleThemes].sort((a,b) => a.name.localeCompare(b.name)).forEach(theme => {
        const isOn = !muted.has(theme.id);
        const btn = tintChip(chipBtn(theme.name, isOn), theme.color);
        btn.title = (isOn ? 'Hide ' : 'Show ') + theme.name + ' cards';
        btn.addEventListener('click', () => toggleThemeMute(theme.id));
        container.appendChild(btn);
    });
}

function renderBoard() {
    renderTagFilter('board-tag-filter');
    renderBoardWeekStat();
    renderReviewBanner();
    renderListReminder();
    renderBoardFilter();
    const container = document.getElementById('board-columns');
    container.innerHTML = '';
    const hidden = hiddenThemeIds();
    const weekendHidden = weekendHiddenThemeIds();
    const muted = mutedThemeIds();
    const boardF = boardFocusNow();

    const org = document.getElementById('board-organise');
    if (!org.dataset.wired) { org.dataset.wired = '1'; org.addEventListener('click', organiseBoard); }

    boardColumns().forEach(col => {
        const tasks = boardColumnTasks(col.id, { hidden, weekendHidden, muted, boardF });
        const colEl = document.createElement('div');
        colEl.className = 'board-col';
        colEl.dataset.col = col.id;

        const header = document.createElement('div');
        header.className = 'board-col-header';
        header.innerHTML = `<span class="ui-label board-col-name">${col.name}</span><span class="ui-badge">${tasks.length}</span>`;
        colEl.appendChild(header);

        const cards = document.createElement('div');
        cards.className = 'board-cards';
        cards.dataset.col = col.id;
        tasks.forEach(t => cards.appendChild(createBoardCard(t)));
        colEl.appendChild(cards);

        const addBtn = document.createElement('button');
        addBtn.type = 'button';
        addBtn.className = 'ui-btn quiet small board-col-add';
        addBtn.innerHTML = uiIcon('plus') + 'Add task';
        addBtn.addEventListener('click', () => openTaskModal(null, col.id));
        colEl.appendChild(addBtn);
        container.appendChild(colEl);
    });
}

// What a column shows, in the board's order (spotlight, then priority, then title), with the board's filters.
function boardColumnTasks(colId, f) {
    f = f || { hidden: hiddenThemeIds(), weekendHidden: weekendHiddenThemeIds(), muted: mutedThemeIds(), boardF: boardFocusNow() };
    return state.tasks.filter(t =>
        t.kanbanColumn === colId && t.status !== 'wont-do'
        && themesPass(t, f.hidden, f.weekendHidden, f.muted)
        // a task marked Work or Home follows the board's Work / Home control too
        && (f.boardF === 'all' || !t.area || t.area === f.boardF)
        && taskMatchesTagFilter(t, activeTagFilter))
        .sort((a, b) => spotRank(a) - spotRank(b) || prioRank(a) - prioRank(b) || (a.title || '').localeCompare(b.title || ''));
}

// Moving cards between columns is the shared organise sheet (uiManage, chassis manage.js; RULES I3/K5, 1 Dec 2026),
// in place of the board's own desktop drag: drag a card's handle to another column with a finger or a mouse, or
// ⋯ › Move to…, or Select several and move them together. It lists what the board shows; within a column the
// board keeps its own order.
function organiseBoard() {
    uiManage.sheet({
        title: 'Organise the board', noun: 'card', nouns: 'cards', groupNoun: 'column', groupNouns: 'columns', select: true,
        groups: () => boardColumns().map(col => ({
            id: col.id, name: col.name, fixed: true, noRename: true, noAdd: true,
            items: boardColumnTasks(col.id).map(t => ({ id: t.id, name: t.title || 'Untitled' })),
        })),
        move: (ids, toCol) => { ids.forEach(id => moveToColumn(id, toCol)); },
        onClose: render,
    });
}

// The Complete column used to carry this in its header. The column is off the
// board now, so the week's tally sits above it instead.
function renderBoardWeekStat() {
    const host = document.getElementById('board-stats');
    host.innerHTML = '';
    const w = getWeekStats();
    if (!w.count && !w.lastCount) return;
    const arrow = w.delta === null ? '' : w.delta > 0 ? `${uiIcon('arrow-up')}${Math.abs(w.delta)}%` : w.delta < 0 ? `${uiIcon('arrow-down')}${Math.abs(w.delta)}%` : '';
    const cls = w.delta === null ? '' : w.delta > 0 ? ' good' : w.delta < 0 ? ' bad' : '';
    const pill = document.createElement('div');
    pill.className = 'board-week-stat';
    pill.innerHTML = `<strong>${w.count}</strong> done this week${arrow ? `<span class="ui-badge${cls}">${arrow}</span>` : ''}`;
    host.appendChild(pill);
}

function createBoardCard(task) {
    const card = document.createElement('div');
    card.className = 'board-card';
    if (task.status === 'complete') card.classList.add('completed');
    if (task.spotlight) card.classList.add('spotlight');
    card.dataset.taskId = task.id;
    card.addEventListener('click', () => openTaskModal(task.id));
    // Right-click opens the same menu as ⋯ (which only shows on hover)
    card.addEventListener('contextmenu', e => { e.preventDefault(); card.querySelector('.board-card-menu').click(); });

    // Priority is the card's left edge, the same as a list row — a bar across
    // the top sat right where the eye starts reading the title
    if (task.priority && !task.spotlight) card.classList.add('priority-' + task.priority);
    // Top row: the title alone, with only the ⋯ menu in the corner, so a column
    // reads as a list of titles
    const head = document.createElement('div');
    head.className = 'board-card-head';
    const title = document.createElement('div');
    title.className = 'board-card-title';
    if (task.spotlight) {
        const star = document.createElement('span');
        star.className = 'spotlight-star';
        star.innerHTML = uiIcon('star', { cls: 'sm' });
        title.appendChild(star);
    }
    title.appendChild(document.createTextNode(task.title));
    head.appendChild(title);

    // The corner is the ⋯ menu's alone (on hover with a mouse, always on touch)
    const menuBtn = document.createElement('button');
    menuBtn.type = 'button';
    menuBtn.className = 'ui-btn quiet icon tiny board-card-menu';
    menuBtn.innerHTML = uiIcon('dots');
    menuBtn.setAttribute('aria-label', 'Card options');
    menuButtonFor(menuBtn, task.id);
    head.appendChild(menuBtn);
    card.appendChild(head);

    // Bottom row, right-aligned: tags and the rest, then the day mark and size
    // at the far right. No theme chips on cards (Tom, 4 Nov 2026): the filters do
    // the sorting, and the solid colour pulled the eye away from the title.
    const footer = document.createElement('div');
    footer.className = 'board-card-footer';
    const cardParent = parentChipEl(task);
    if (cardParent) footer.appendChild(cardParent);
    taskTags(task).forEach(tag => footer.appendChild(tagChipEl(tag)));
    const cardProg = progressChipEl(task);
    if (cardProg) footer.appendChild(cardProg);
    const cardLink = linkChipEl(task);
    if (cardLink) footer.appendChild(cardLink);
    if (task.recurring) {
        const rc = document.createElement('span');
        rc.className = 'ui-badge';
        rc.innerHTML = uiIcon('repeat') + (task.runCount > 0 ? '#' + task.runCount : '');
        rc.title = 'Repeats';
        footer.appendChild(rc);
    }
    const cd = countdownChip(task);
    if (cd) footer.appendChild(cd);
    // A Live task's day is a small calendar mark, not a chip that reads like a
    // tag: blue for today, grey with the day name for later. Ready shows nothing.
    if (task.kanbanColumn === 'live' && task.status === 'active' && task.planDay) {
        const isToday = task.planDay === todayStr();
        const day = document.createElement('span');
        day.className = 'card-day' + (isToday ? ' card-day-today' : '');
        day.title = 'Planned for ' + longDay(task.planDay);
        day.innerHTML = uiIcon('calendar', { cls: 'sm' });
        if (!isToday) day.appendChild(document.createTextNode(shortDay(task.planDay)));
        footer.appendChild(day);
    }
    if (task.size) {
        const sz = document.createElement('span');
        sz.className = 'ui-badge';
        sz.textContent = task.size.toUpperCase();
        footer.appendChild(sz);
    }
    if (footer.childNodes.length) card.appendChild(footer);
    return card;
}

function getWeekStats() {
    const thisWeek = getWeekStart(todayStr());
    const lastWeek = getWeekStart(addDays(thisWeek, -1));
    // Last week's work is in the archive now (autoArchive), so count both, once per task
    const done = new Map();
    state.tasks.forEach(t => { if (t.status === 'complete') done.set(t.id, t); });
    state.archive.forEach(w => w.tasks.forEach(t => { if (t.status === 'complete' && !done.has(t.id)) done.set(t.id, t); }));
    const inWeek = wk => [...done.values()].filter(t => t.completedDate && getWeekStart(t.completedDate) === wk);
    const thisCompleted = inWeek(thisWeek);
    const lastCompleted = inWeek(lastWeek);
    const countDelta = lastCompleted.length ? Math.round((thisCompleted.length - lastCompleted.length) / lastCompleted.length * 100) : null;
    return { count: thisCompleted.length, lastCount: lastCompleted.length, delta: countDelta };
}

// ---- TODAY ----
// The top tier, and deliberately nothing but today. Everything in the board's
// Live column is either planned onto a day (task.planDay) or sitting in Ready;
// Ready stays out of sight behind one button (the Ready sheet) so the screen
// is only ever about today. Order within the day is task.planOrder, moved with
// up/down — the to-do list's own priority, so the priority field stays off it.
// Anything not done by the end of its day rolls forward to today
// (rollOverPlan), so nothing is ever left behind.

function byPlanOrder(a, b) {
    return (a.planOrder || 0) - (b.planOrder || 0) || (a.title || '').localeCompare(b.title || '');
}
function isLiveActive(t) { return t.status === 'active' && t.kanbanColumn === 'live'; }
function planTasks(day) { return state.tasks.filter(t => isLiveActive(t) && t.planDay === day).sort(byPlanOrder); }
function readyTasks() { return state.tasks.filter(t => isLiveActive(t) && !t.planDay).sort(byPlanOrder); }
function doneOn(day) { return state.tasks.filter(t => t.status === 'complete' && t.planDay === day).sort(byPlanOrder); }
function boardBacklogTasks() {
    return state.tasks.filter(t => t.status === 'active' && t.kanbanColumn === 'backlog')
        .sort((a, b) => spotRank(a) - spotRank(b) || prioRank(a) - prioRank(b) || (a.title || '').localeCompare(b.title || ''));
}
function nextPlanOrder(list) { return list.reduce((m, t) => Math.max(m, t.planOrder || 0), 0) + 1; }

// "Today", "Tomorrow", "Yesterday", else "Thu 6 Nov"
function dayLabel(day) {
    const today = todayStr();
    if (day === today) return 'Today';
    if (day === addDays(today, 1)) return 'Tomorrow';
    if (day === addDays(today, -1)) return 'Yesterday';
    return uiDate.day(day, { weekday: true });
}

// Unfinished work from a past day moves onto today, at the top (it's the
// overdue stuff). carriedFrom keeps the day it was first planned for, so a
// task that keeps slipping says so. Deterministic, so two devices rolling the
// same tasks over agree. Returns whether anything moved; the caller saves.
function rollOverPlan() {
    const today = todayStr();
    let all = state.tasks.filter(t => isLiveActive(t) && t.planDay && t.planDay < today);
    // A repeat set to "only that day" doesn't follow you: a missed one is
    // marked missed and the next occurrence is booked instead.
    const missed = all.filter(t => t.recurring && t.recurring.onToday && t.recurring.missed === 'skip');
    missed.forEach(missOccurrence);
    const late = all.filter(t => !missed.includes(t)).sort((a, b) =>
        a.planDay.localeCompare(b.planDay) || byPlanOrder(a, b));
    if (!late.length) return missed.length > 0;
    const top = planTasks(today).reduce((m, t) => Math.min(m, t.planOrder || 0), 1);
    late.forEach((t, i) => {
        if (!t.carriedFrom) t.carriedFrom = t.planDay;
        t.planDay = today;
        t.planOrder = top - late.length + i;
        // No updatedAt stamp: every device works this out for itself, and a
        // stamp let a tab that hadn't caught up (asleep in the background at
        // midnight) beat a tick made elsewhere and bring the task back.
    });
    return true;
}

// An "only that day" repeat that wasn't done: it's filed as won't-do (marked
// missed) and the next occurrence on or after today is scheduled. The next
// one's id is deterministic, so two devices doing this agree.
function missOccurrence(t) {
    const rec = t.recurring;
    let next = calcNextRecurring(rec, t.planDay);
    const today = todayStr();
    while (next < today) next = calcNextRecurring(rec, next);
    const child = scheduleOccurrence(t, next, (t.runCount || 0) + 1);
    t.spawnedChildId = child.id;
    t.status = 'wont-do';
    t.missed = true;
    t.kanbanColumn = null;
    t.missedOn = t.planDay;
    t.recurring = null;
    // No updatedAt stamp, for the same reason as rollOverPlan
}

// Put a task on a day (or back in Ready with day = null), at the bottom.
function planFor(id, day) {
    const task = state.tasks.find(t => t.id === id);
    if (!task) return;
    const list = day ? planTasks(day) : readyTasks();
    todayOpenId = null;
    updateTask(id, {
        kanbanColumn: 'live', planDay: day || null, planOrder: nextPlanOrder(list.filter(t => t.id !== id)),
        carriedFrom: null, reviewed: true, offKanban: false, inNotes: false, snoozedUntil: '',
    });
}

function sendToBacklog(id) {
    const task = state.tasks.find(t => t.id === id);
    if (!task) return;
    todayOpenId = null;
    updateTask(id, { kanbanColumn: defaultBacklogCol(taskThemeIds(task)) });
}

function markBlocked(id) { todayOpenId = null; updateTask(id, { kanbanColumn: 'blocked' }); }

// Put a task onto a day at a given position (the order sheet's move), renumbering the
// day so the order is exactly what was shown.
// index counts the rows on screen, which may be a Work/Home-filtered subset:
// the task goes just before the visible row it was dropped above (or just
// after the last visible one), so hidden tasks keep their places.
function dropIntoPlan(id, day, index, redraw = true) {
    const task = state.tasks.find(t => t.id === id);
    if (!task) return;
    const list = planTasks(day).filter(t => t.id !== id);
    const visible = list.filter(todayFocusPass);
    let at = list.length;
    if (index < visible.length) at = list.indexOf(visible[index]);
    else if (visible.length) at = list.indexOf(visible[visible.length - 1]) + 1;
    list.splice(at, 0, task);
    if (task.planDay !== day) task.carriedFrom = null;
    task.planDay = day;
    const now = Date.now();
    list.forEach((t, k) => { if (t.planOrder !== k || t === task) { t.planOrder = k; t.updatedAt = now; } });
    todayOpenId = null;
    saveState();
    if (redraw) render();
}

// Putting the day in order is the shared organise sheet (uiManage, chassis manage.js; RULES I3/K5, 1 Dec 2026),
// in place of the old up/down arrows and the desktop drag: drag a row's handle with a finger or a mouse, arrow
// keys on the handle, or ⋯ › Move up / Move down / Move to top. It lists what Today shows (perhaps only Work or
// Home); dropIntoPlan keeps the hidden tasks in their places.
function organiseDay(day) {
    todayOpenId = null;
    uiManage.sheet({
        title: 'Order ' + longDay(day), noun: 'task', nouns: 'tasks', order: true,
        items: () => planTasks(day).filter(todayFocusPass).map(t => ({ id: t.id, name: t.title || 'Untitled' })),
        move: (ids, _group, index) => { ids.forEach((id, k) => dropIntoPlan(id, day, index + k, false)); },
        onClose: render,
    });
}

// Today's own Work / Home switch (state.settings.todayFocus). Separate from
// the board's theme chips so muting a chip there never hides a task here.
// A task with no theme counts as home.
function todayFocus() { return state.settings.todayFocus || 'all'; }

// ---- Work / Home on a task (18 Nov 2026) ----
// Tom: "I'm not adding themes to home stuff that I want to add quickly because I
// can't think of what theme it is". So a task says Work or Home itself
// (task.area), and the theme is optional underneath. Picking a theme sets the
// area to the theme's focus. A task without an area (everything before this)
// still goes by its themes, and no theme still means home.
function taskArea(t) {
    if (t.area === 'work' || t.area === 'home') return t.area;
    return taskThemes(t).some(th => themeFocus(th) === 'work') ? 'work' : 'home';
}
// Does the task belong under a Work or Home filter? A task's own area decides;
// an old one with themes on both sides shows under both, as it always did.
function areaPass(t, f) {
    if (f === 'all') return true;
    if (t.area === 'work' || t.area === 'home') return t.area === f;
    const themes = taskThemes(t);
    if (!themes.length) return f === 'home';
    return themes.some(th => themeFocus(th) === f);
}
function todayFocusPass(t) { return areaPass(t, todayFocus()); }
// Adding while Today shows Work or Home: the new task is that side, or it
// would vanish the moment it was added.
function todayFocusArea() {
    return currentView === 'today' && todayFocus() !== 'all' ? todayFocus() : '';
}
function boardFocusNow() {
    const weekendHidden = weekendHiddenThemeIds();
    const visible = state.themes.filter(t => (!t.hidden || state.settings.showHidden) && !weekendHidden.has(t.id));
    return deriveBoardFocus(visible, mutedThemeIds());
}
// A new task starts on the side you're looking at, else the side you picked last
function defaultArea() {
    if (todayFocusArea()) return todayFocusArea();
    if (currentView === 'board') { const f = boardFocusNow(); if (f !== 'all') return f; }
    try { const v = localStorage.getItem('lk-last-area'); if (v === 'work' || v === 'home') return v; } catch {}
    return 'home';
}

function todoChip(text, cls) {
    const c = document.createElement('span');
    c.className = 'ui-badge ' + (cls || '');
    c.textContent = text;
    return c;
}

function todoBtn(label, cls, fn, title, icon) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = cls;
    b.textContent = label;
    if (icon) b.insertAdjacentHTML('afterbegin', uiIcon(icon));
    if (title) { b.title = title; b.setAttribute('aria-label', title); }
    b.addEventListener('click', e => { e.stopPropagation(); fn(); });
    return b;
}

function longDay(day) {
    const l = dayLabel(day);
    if (/^(Today|Tomorrow|Yesterday)$/.test(l)) return l.toLowerCase();
    return uiDate.day(day, { weekday: true });
}
function shortDay(day) { return dayLabel(day).replace(/ \d+ \w+$/, ''); }

// One to-do row. where: 'day' | 'ready' | 'backlog' | 'done'.
function todoRow(task, where, list) {
    const row = document.createElement('li');
    row.className = 'todo-row';
    row.dataset.taskId = task.id;
    const done = task.status === 'complete';
    if (done) row.classList.add('done');
    const open = todayOpenId === task.id && !done;
    if (open) row.classList.add('open');
    const today = todayStr();

    const main = document.createElement('div');
    main.className = 'ui-row todo-main';

    if (where === 'day' || where === 'done') {
        // The shared tick (vendor/chassis/controls.css), green like the Lists ticks
        const check = document.createElement('input');
        check.type = 'checkbox';
        check.className = 'list-check todo-check';
        check.checked = done;
        check.setAttribute('aria-label', done ? 'Mark not done' : 'Mark complete');
        check.addEventListener('click', e => e.stopPropagation());
        check.addEventListener('change', () => { todayOpenId = null; completeTask(task.id); });
        main.appendChild(tickZone(check));
    }

    const body = document.createElement('div');
    body.className = 'todo-body';
    const title = document.createElement('div');
    title.className = 'todo-title';
    title.textContent = task.title;
    body.appendChild(title);
    const meta = document.createElement('div');
    meta.className = 'todo-meta';
    // No theme chips on cards (Tom, 4 Nov 2026): the filters do the sorting, and
    // the solid colour pulled the eye away from the title. Tags stay.
    const parentChip = parentChipEl(task);
    if (parentChip) meta.appendChild(parentChip);
    taskTags(task).forEach(tag => meta.appendChild(tagChipEl(tag)));
    const prog = progressChipEl(task);
    if (prog) meta.appendChild(prog);
    const link = linkChipEl(task);
    if (link) meta.appendChild(link);
    // Carried over: no chip on the row (Tom, 18 Nov 2026: "repetitive and
    // distracting"); the opened row says since when, in its action panel.
    if (meta.childNodes.length) body.appendChild(meta);
    if (!done) body.addEventListener('click', () => { todayOpenId = open ? null : task.id; render(); });
    main.appendChild(body);

    if (!done) {
        const side = document.createElement('div');
        side.className = 'todo-side';
        if (where === 'ready' || where === 'backlog') {
            side.appendChild(todoBtn(shortDay(todayDay), 'ui-btn small primary', () => planFor(task.id, todayDay), 'Add to ' + longDay(todayDay), 'plus'));
        }
        if (side.childNodes.length) main.appendChild(side);
    }
    row.appendChild(main);

    if (open) {
        // Tom (18 Nov 2026): "we can do better than this". One panel joined to
        // the row: equal icon tiles on one line (ui-actions tiles), Edit last.
        const panel = document.createElement('div');
        panel.className = 'todo-panel';
        // Tom: the actions "need to be split": everything but Edit moves the
        // task somewhere, so a divider sets Edit apart (no label: "just the line").
        if (task.carriedFrom && !done) {
            const since = document.createElement('p');
            since.className = 'ui-hint todo-panel-head';
            since.textContent = 'On your list since ' + longDay(task.carriedFrom);
            panel.appendChild(since);
        }
        const strip = document.createElement('div');
        strip.className = 'ui-actions tiles todo-actions';
        const tile = (icon, label, fn, cls) => {
            const b = todoBtn('', 'ui-btn' + (cls ? ' ' + cls : ''), fn);
            b.innerHTML = uiIcon(icon) + '<span></span>';
            b.lastChild.textContent = label;
            strip.appendChild(b);
            return b;
        };
        const add = (label, fn, cls, icon) => tile(icon, label, fn, cls);
        if (where === 'day') add(todayDay === today ? 'Tomorrow' : 'Next day', () => planFor(task.id, addDays(todayDay, 1)), '', 'arrow-right');
        else {
            if (todayDay !== today) add('Today', () => planFor(task.id, today), '', 'sun');
            if (todayDay !== addDays(today, 1)) add('Tomorrow', () => planFor(task.id, addDays(today, 1)), '', 'arrow-right');
        }
        if (where !== 'ready') add('Ready', () => planFor(task.id, null), '', 'inbox').title = 'Off this day, into Ready';
        const pick = document.createElement('label');
        pick.className = 'ui-btn todo-pick';
        pick.innerHTML = uiIcon('calendar') + '<span>Pick day</span>';
        // Invisible over the pill: a tap lands on the input itself (which is
        // what opens the picker on iOS); elsewhere showPicker() does it.
        const date = document.createElement('input');
        date.type = 'date';
        date.min = today;
        date.className = 'pick-over';
        date.setAttribute('aria-label', 'Pick a day');
        date.dataset.nochips = '';   // it's hidden under the Pick day pill: no quick-date chips (Today/Tomorrow are its neighbours)
        date.addEventListener('click', e => { e.stopPropagation(); try { date.showPicker(); } catch (err) {} });
        date.addEventListener('change', () => { if (date.value) planFor(task.id, date.value); });
        pick.appendChild(date);
        strip.appendChild(pick);
        if (where !== 'backlog') {
            add('Blocked', () => markBlocked(task.id), 'danger', 'ban');
            add('Backlog', () => sendToBacklog(task.id), '', 'layout-columns');
        }
        strip.appendChild(document.createElement('hr'));
        add('Edit', () => { todayOpenId = null; openTaskModal(task.id); }, 'end', 'pencil');
        panel.appendChild(strip);
        row.appendChild(panel);
    }
    return row;
}

function todoEmpty(text) {
    const p = document.createElement('li');
    p.className = 'ui-empty todo-empty';
    p.textContent = text;
    return p;
}

// A to-do list: the shared list on a card, rows are <li class="todo-row">.
function todoList(host) {
    const card = document.createElement('div');
    card.className = 'ui-card flat list-box';
    const list = document.createElement('ul');
    list.className = 'ui-list todo-list';
    card.appendChild(list);
    host.appendChild(card);
    return list;
}

function todoSection(host, label, items, isOpen, toggle, where) {
    if (!items.length) return;
    const head = todoBtn(label, 'ui-btn quiet small todo-section-toggle', toggle, null, isOpen ? 'chevron-down' : 'chevron-right');
    const count = document.createElement('span');
    count.className = 'ui-badge';
    count.textContent = items.length;
    head.appendChild(count);
    host.appendChild(head);
    if (!isOpen) return;
    const list = todoList(host);
    items.forEach(t => list.appendChild(todoRow(t, where, items)));
}

function renderToday() {
    const host = document.getElementById('today-content');
    const y = window.scrollY;
    if (rollOverPlan()) saveState();
    host.innerHTML = '';
    const today = todayStr();
    // Left open past midnight: follow the date, unless they'd moved off today
    if (todayAnchor !== today) {
        if (todayDay === todayAnchor) todayDay = today;
        todayAnchor = today;
    }
    const day = todayDay;
    const goTo = d => { todayDay = d; todayOpenId = null; render(); };

    const top = document.createElement('div');
    top.className = 'today-top';
    const d = new Date(day + 'T00:00:00');
    const date = document.createElement('div');
    date.className = 'today-date';
    date.innerHTML = '<h2 class="ui-title today-date-big"></h2><p class="ui-sub today-date-small"></p>';
    date.firstChild.textContent = uiDate.long(d).split(' ')[0];
    const rel = dayLabel(day);
    date.lastChild.textContent = uiDate.day(d) +
        (/^(Today|Tomorrow|Yesterday)$/.test(rel) && rel !== 'Today' ? ' · ' + rel : '');
    if (day !== today) date.lastChild.appendChild(todoBtn('Back to today', 'ui-btn quiet small today-jump', () => goTo(today)));
    top.appendChild(date);
    const arrows = document.createElement('div');
    arrows.className = 'today-arrows';
    arrows.append(
        todoBtn('', 'ui-btn icon today-arrow', () => goTo(addDays(day, -1)), 'Previous day', 'chevron-left'),
        todoBtn('', 'ui-btn icon today-arrow', () => goTo(addDays(day, 1)), 'Next day', 'chevron-right'));
    const allTasks = planTasks(day);
    const tasks = allTasks.filter(todayFocusPass);
    if (tasks.length > 1 && day >= today) {
        const b = todoBtn('', 'ui-btn quiet icon todo-order-btn', () => organiseDay(day), 'Reorder');
        b.innerHTML = uiIcon('arrows-sort');
        top.appendChild(b);
    }
    top.appendChild(arrows);
    host.appendChild(top);

    // Work / Home — this list's own switch, remembered between visits
    const focusRow = document.createElement('div');
    focusRow.className = 'today-focus';
    const seg = document.createElement('div');
    seg.className = 'ui-seg focus-seg';
    [['all', 'All'], ['work', 'Work'], ['home', 'Home']].forEach(([mode, label]) => {
        const b = todoBtn(label, '', () => {
            state.settings.todayFocus = mode; todayOpenId = null; saveState(); render();
        });
        b.setAttribute('aria-pressed', todayFocus() === mode ? 'true' : 'false');
        seg.appendChild(b);
    });
    focusRow.appendChild(seg);
    const hiddenN = allTasks.length - tasks.length;
    if (hiddenN) {
        const note = document.createElement('span');
        note.className = 'ui-hint';
        note.textContent = hiddenN + ' ' + (todayFocus() === 'work' ? 'home' : 'work') + ' hidden';
        focusRow.appendChild(note);
    }
    host.appendChild(focusRow);

    const list = todoList(host);
    tasks.forEach(t => list.appendChild(todoRow(t, 'day', tasks)));
    if (!tasks.length) {
        list.appendChild(todoEmpty(day < today ? 'Nothing planned'
            : hiddenN ? 'Nothing ' + todayFocus() + ' planned.'
            : doneOn(day).length ? 'All done.' : 'Nothing planned'));
    }

    todoSection(host, 'Done', doneOn(day).filter(todayFocusPass), todayDoneOpen, () => { todayDoneOpen = !todayDoneOpen; render(); }, 'done');

    // Ready lives behind this one quiet button (nothing to add to a past day)
    if (day >= today) {
        const n = readyTasks().filter(todayFocusPass).length;
        host.appendChild(todoBtn(n ? 'Add from Ready · ' + n : 'Add from Ready', 'ui-btn quiet today-pull', openReadySheet));
    }

    if (sheetOpen('ready-modal')) renderReadySheet();
    syncQuickAddVisibility();   // its placeholder names the day being shown
    if (window.scrollY !== y) window.scrollTo(0, y);
}

// ---- The Ready sheet: Live but not on a day, plus the board backlog ----
function openReadySheet() {
    todayOpenId = null;
    openSheet('ready-modal');
    renderReadySheet();
}
function closeReadySheet() {
    todayOpenId = null;
    closeSheet('ready-modal');
    render();
}
function renderReadySheet() {
    const host = document.getElementById('ready-list');
    const y = host.scrollTop;
    host.innerHTML = '';
    document.getElementById('ready-title').textContent = 'Add to ' + longDay(todayDay);
    const ready = readyTasks().filter(todayFocusPass);   // follows Today's Work / Home switch
    const list = todoList(host);
    ready.forEach(t => list.appendChild(todoRow(t, 'ready', ready)));
    if (!ready.length) list.appendChild(todoEmpty('Nothing in Ready'));
    todoSection(host, 'From the board backlog', boardBacklogTasks().filter(todayFocusPass), todayBacklogOpen,
        () => { todayBacklogOpen = !todayBacklogOpen; renderReadySheet(); }, 'backlog');
    host.scrollTop = y;
}

// ---- ADMIN ----

function renderAdmin() {
    document.querySelectorAll('.admin-tab').forEach(t => t.setAttribute('aria-selected', t.dataset.admin === currentAdminTab ? 'true' : 'false'));
    const container = document.getElementById('admin-content');
    if (currentAdminTab === 'themes') renderAdminThemes(container);
    else if (currentAdminTab === 'tags') renderAdminTags(container);
    else if (currentAdminTab === 'archive') renderAdminArchive(container);
    else renderAdminData(container);
}

function renderAdminThemes(container) {
    container.innerHTML = '';
    const hdr = document.createElement('div');
    hdr.className = 'ui-head admin-section-header';
    hdr.innerHTML = '<h3 class="ui-h2">Themes & Sub-themes</h3>';
    const addBtn = document.createElement('button');
    addBtn.className = 'ui-btn primary small';
    addBtn.innerHTML = uiIcon('plus') + 'Add theme';
    addBtn.addEventListener('click', () => openThemeModal(null));
    hdr.appendChild(addBtn);
    container.appendChild(hdr);

    renderRecoveryNotice(container, 'themes');

    const list = listBox(container);
    [...state.themes].sort((a,b) => a.name.localeCompare(b.name)).forEach(theme => {
        const row = document.createElement('div');
        row.className = 'ui-row theme-row';
        if (theme.hidden) row.classList.add('theme-row-hidden');
        // The dashed mark only means something beside the note that explains it
        if (theme.recovered && state.settings.tagRecoveryNotice) row.classList.add('theme-row-recovered');
        const swatch = document.createElement('div');
        swatch.className = 'theme-swatch';
        swatch.style.background = theme.color;
        const info = document.createElement('div');
        info.className = 'main';
        info.innerHTML = `<div>${theme.name}${theme.hidden ? ' <span class="ui-badge">Hidden</span>' : ''}</div><div class="sub">${[...(theme.subThemes||[])].sort((a,b)=>a.localeCompare(b)).join(', ') || 'No sub-themes'}</div>`;
        const actions = document.createElement('div');
        actions.className = 'ui-actions';
        const hideBtn = document.createElement('button');
        hideBtn.className = 'ui-btn small';
        hideBtn.textContent = theme.hidden ? 'Show' : 'Hide';
        hideBtn.addEventListener('click', () => {
            theme.hidden = !theme.hidden;
            state.themesUpdatedAt = Date.now();
            saveState();
            renderAdmin();
        });
        actions.appendChild(hideBtn);
        const editBtn = document.createElement('button');
        editBtn.className = 'ui-btn small';
        editBtn.textContent = 'Edit';
        editBtn.addEventListener('click', () => openThemeModal(theme.id));
        actions.appendChild(editBtn);
        row.appendChild(swatch); row.appendChild(info); row.appendChild(actions);
        list.appendChild(row);
    });
}

// Admin > Tags: categories with their tags, both editable inline. Kept
// deliberately plain — it's a list of words, not a design surface.
function renderAdminTags(container) {
    container.innerHTML = '';
    const hdr = document.createElement('div');
    hdr.className = 'ui-head admin-section-header';
    hdr.innerHTML = '<h3 class="ui-h2">Tags</h3>';
    const addBtn = document.createElement('button');
    addBtn.className = 'ui-btn primary small';
    addBtn.innerHTML = uiIcon('plus') + 'Add category';
    addBtn.addEventListener('click', () => openTagCatModal(null));
    hdr.appendChild(addBtn);
    container.appendChild(hdr);

    renderRecoveryNotice(container, 'tags');

    const cats = allTagCategories();
    if (!cats.length) {
        container.appendChild(emptyState('No tag categories yet.'));
        return;
    }

    cats.forEach(cat => {
        const box = document.createElement('div');
        box.className = 'ui-card flat ui-stack tag-cat-box' + (cat.recovered ? ' warn' : '');

        const head = document.createElement('div');
        head.className = 'ui-head tag-cat-head';
        const swatch = document.createElement('span');
        swatch.className = 'theme-swatch tag-cat-swatch';
        swatch.style.background = cat.color;
        head.appendChild(swatch);
        const name = document.createElement('h3');
        name.className = 'ui-h2 tag-cat-name';
        name.textContent = cat.name;
        head.appendChild(name);
        const count = document.createElement('span');
        count.className = 'ui-hint';
        count.textContent = (cat.tags || []).length + ' tag' + ((cat.tags||[]).length === 1 ? '' : 's');
        head.appendChild(count);
        const edit = document.createElement('button');
        edit.className = 'ui-btn small';
        edit.textContent = 'Edit';
        edit.addEventListener('click', () => openTagCatModal(cat.id));
        head.appendChild(edit);
        box.appendChild(head);

        const tagWrap = document.createElement('div');
        tagWrap.className = 'ui-chips';
        [...(cat.tags || [])].sort((a,b) => a.name.localeCompare(b.name)).forEach(tag => {
            // The shared removable chip: <span class="ui-chip small">Name <button class="x">(x icon)</button></span>
            const chip = document.createElement('span');
            chip.className = 'ui-chip small' + (tag.recovered ? ' tag-admin-recovered' : '');
            chip.textContent = tag.name;
            const del = document.createElement('button');
            del.type = 'button';
            del.className = 'x';
            del.setAttribute('aria-label', 'Remove ' + tag.name);
            del.innerHTML = uiIcon('x', { cls: 'sm' });
            del.title = 'Delete "' + tag.name + '"';
            del.addEventListener('click', () => deleteTag(cat.id, tag.id));
            chip.appendChild(del);
            tagWrap.appendChild(chip);
        });
        box.appendChild(tagWrap);

        const needFixing = (cat.tags || []).filter(t => t.recovered);
        if (needFixing.length) box.appendChild(recoveredTagFixer(cat, needFixing));

        const add = document.createElement('div');
        add.className = 'tag-cat-add';
        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'ui-input';
        input.setAttribute('aria-label', 'Add a tag to ' + cat.name);
        input.dataset.tagAddFor = cat.id;
        // Adding redraws the whole page, so the box typed into is gone: put the
        // cursor in its replacement and hold the scroll, so Enter, name, Enter…
        // keeps going without reaching for the mouse
        const go = () => {
            const v = input.value.trim();
            if (!v) return;
            const y = window.scrollY;
            addTag(cat.id, v);
            const fresh = document.querySelector(`[data-tag-add-for="${cat.id}"]`) || input;
            fresh.value = '';
            fresh.focus({ preventScroll: true });
            if (window.scrollY !== y) window.scrollTo(0, y);
        };
        input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
        add.appendChild(input);
        const addTagBtn = document.createElement('button');
        addTagBtn.className = 'ui-btn';   // one primary per screen: Add category
        addTagBtn.textContent = 'Add';
        addTagBtn.addEventListener('click', go);
        add.appendChild(addTagBtn);
        box.appendChild(add);

        container.appendChild(box);
    });
}

// The tasks a tag is on, which is the only evidence of what a recovered tag
// used to be called.
function tasksWithTag(tagId) {
    return state.tasks.filter(t =>
        t.status !== 'complete' && t.status !== 'wont-do' && taskTagIds(t).includes(tagId));
}

function renameTag(catId, tagId, name) {
    const cat = getTagCategory(catId);
    const tag = cat && (cat.tags || []).find(t => t.id === tagId);
    if (!tag || !name.trim()) return;
    tag.name = name.trim();
    delete tag.recovered;                       // named, so no longer needs attention
    if (!(cat.tags || []).some(t => t.recovered)) delete cat.recovered;
    state.tagsUpdatedAt = Date.now();
    saveState();
    renderAdmin();
}

// Fold one tag into another: every task on `fromId` moves to `toId`, then the
// old tag goes. This is what a recovered tag usually needs — the name it was
// is often still sitting in the same category, unused.
function mergeTag(catId, fromId, toId) {
    const cat = getTagCategory(catId);
    if (!cat || fromId === toId) return;
    const to = (cat.tags || []).find(t => t.id === toId);
    if (!to) return;
    state.tasks.forEach(t => {
        const ids = taskTagIds(t);
        if (!ids.includes(fromId)) return;
        const next = ids.filter(x => x !== fromId);
        if (!next.includes(toId)) next.push(toId);
        t.tags = next;
        t.updatedAt = Date.now();
    });
    cat.tags = cat.tags.filter(t => t.id !== fromId);
    if (!cat.tags.some(t => t.recovered)) delete cat.recovered;
    activeTagFilter = activeTagFilter.filter(x => x !== fromId);
    state.tagsUpdatedAt = Date.now();
    saveState();
    renderAdmin();
}

// One row per recovered tag: the tasks carrying it, a box to name it, and a
// merge into whichever real tag it turns out to be.
function recoveredTagFixer(cat, tags) {
    const wrap = document.createElement('div');
    wrap.className = 'tag-fix';
    const head = document.createElement('div');
    head.className = 'ui-label';
    head.textContent = tags.length + ' to sort out';
    wrap.appendChild(head);

    const targets = (cat.tags || []).filter(t => !t.recovered);
    tags.forEach(tag => {
        const row = document.createElement('div');
        row.className = 'tag-fix-row';

        const titles = tasksWithTag(tag.id).map(t => t.title);
        // A few examples are enough to recognise a tag; sixteen is a wall
        const SHOWN = 6;
        const shown = titles.slice(0, SHOWN);
        const on = document.createElement('div');
        on.className = 'tag-fix-on';
        on.innerHTML = `<span class="ui-badge accent">${titles.length}</span> ` +
            (titles.length ? shown.map(() => '<span class="ui-badge tag-fix-task"></span>').join('') : '<em>no live tasks</em>') +
            (titles.length > SHOWN ? `<span class="ui-hint">+${titles.length - SHOWN} more</span>` : '');
        // set titles as text so nothing in a task name can be read as markup
        [...on.querySelectorAll('.tag-fix-task')].forEach((el, i) => { el.textContent = shown[i]; });
        if (titles.length) on.title = titles.join('\n');
        row.appendChild(on);

        const actions = document.createElement('div');
        actions.className = 'tag-fix-actions';

        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'ui-input';
        input.setAttribute('aria-label', 'Name');
        input.addEventListener('keydown', e => {
            if (e.key === 'Enter') { e.preventDefault(); renameTag(cat.id, tag.id, input.value); }
        });
        actions.appendChild(input);

        const save = document.createElement('button');
        save.className = 'ui-btn primary';
        save.textContent = 'Rename';
        save.addEventListener('click', () => renameTag(cat.id, tag.id, input.value));
        actions.appendChild(save);

        if (targets.length) {
            // The person's own tags: the shared search-and-pick sheet, not a drop-down (RULES C3).
            const merge = document.createElement('button');
            merge.type = 'button';
            merge.className = 'ui-btn';
            merge.textContent = 'Merge into\u2026';
            merge.addEventListener('click', async () => {
                const items = [...targets].sort((a,b) => a.name.localeCompare(b.name)).map(t => ({ id: t.id, name: t.name }));
                const picked = await uiPick({ title: 'Merge into', label: 'Find a tag', items });
                const to = picked && targets.find(t => t.id === picked.id);
                if (!to) return;
                if (await uiConfirm({ title: `Merge into "${to.name}"?`, body: `${titles.length} task${titles.length === 1 ? '' : 's'} move onto "${to.name}", and this tag goes.`, ok: 'Merge', danger: false })) {
                    mergeTag(cat.id, tag.id, to.id);
                }
            });
            actions.appendChild(merge);
        }

        row.appendChild(actions);
        wrap.appendChild(row);
    });
    return wrap;
}

function addTag(catId, name) {
    const cat = getTagCategory(catId);
    if (!cat) return;
    if (!cat.tags) cat.tags = [];
    if (cat.tags.some(t => t.name.toLowerCase() === name.toLowerCase())) return;
    cat.tags.push({ id: newTagId(catId), name });
    state.tagsUpdatedAt = Date.now();
    saveState();
    renderAdmin();
}

async function deleteTag(catId, tagId) {
    const cat = getTagCategory(catId);
    if (!cat) return;
    const tag = cat.tags.find(t => t.id === tagId);
    const used = state.tasks.filter(t => taskTagIds(t).includes(tagId)).length;
    if (used && !await uiConfirm({ title: `Delete the tag "${tag ? tag.name : ''}"?`, body: `It comes off the ${used} task${used === 1 ? '' : 's'} that have it. Recently deleted can't bring a tag back.`, ok: 'Delete tag' })) return;
    cat.tags = cat.tags.filter(t => t.id !== tagId);
    // Strip it off the tasks too — a dangling tag id is invisible but would
    // linger in every export and sync payload
    state.tasks.forEach(t => {
        if (taskTagIds(t).includes(tagId)) {
            t.tags = t.tags.filter(x => x !== tagId);
            t.updatedAt = Date.now();
        }
    });
    activeTagFilter = activeTagFilter.filter(x => x !== tagId);
    state.tagsUpdatedAt = Date.now();
    saveState();
    renderAdmin();
}

// ---- Tag category modal ----

let editingTagCatId = null;

function openTagCatModal(catId) {
    editingTagCatId = catId;
    const cat = catId ? getTagCategory(catId) : null;
    document.getElementById('tagcat-title').textContent = cat ? 'Edit category' : 'Add category';
    document.getElementById('tagcat-delete').style.display = cat ? '' : 'none';
    document.getElementById('tagcat-name').value = cat ? cat.name : '';
    const color = cat ? cat.color : '#5856D6';
    setSwatchColor('tagcat', color);
    document.getElementById('tagcat-tags').value = cat ? (cat.tags || []).map(t => t.name).join('\n') : '';
    openSheet('tagcat-modal');
    setTimeout(() => document.getElementById('tagcat-name').focus(), 50);
}

function closeTagCatModal() {
    closeSheet('tagcat-modal');
    editingTagCatId = null;
}

function stripTagsFromTasks(ids) {
    if (!ids.length) return;
    const gone = new Set(ids);
    state.tasks.forEach(t => {
        const kept = taskTagIds(t).filter(x => !gone.has(x));
        if (kept.length !== taskTagIds(t).length) { t.tags = kept; t.updatedAt = Date.now(); }
    });
    activeTagFilter = activeTagFilter.filter(x => !gone.has(x));
}

function saveTagCatModal() {
    const name = document.getElementById('tagcat-name').value.trim();
    if (!name) { document.getElementById('tagcat-name').focus(); return; }
    const color = document.getElementById('tagcat-color').value;
    const lines = document.getElementById('tagcat-tags').value
        .split('\n').map(x => x.trim()).filter(Boolean);

    let cat = editingTagCatId ? getTagCategory(editingTagCatId) : null;
    if (!cat) {
        cat = { id: name.toLowerCase().replace(/\s+/g,'-').replace(/[^a-z0-9-]/g,'') + '-' + genId().slice(0,4), name, color, tags: [] };
        state.tagCategories.push(cat);
    } else {
        cat.name = name;
        cat.color = color;
    }

    // Reconcile the lines against the existing tags. Names that still match
    // keep their id (and so stay on their tasks). Whatever is left over on
    // each side is paired up in order, which is what makes renaming a line
    // a rename rather than a delete-plus-add.
    const existing = [...(cat.tags || [])];
    const takenNames = new Map(existing.map(t => [t.name.toLowerCase(), t]));
    const resolved = new Array(lines.length).fill(null);
    const usedIds = new Set();
    lines.forEach((line, i) => {
        const hit = takenNames.get(line.toLowerCase());
        if (hit && !usedIds.has(hit.id)) { resolved[i] = hit; usedIds.add(hit.id); }
    });
    const leftoverOld = existing.filter(t => !usedIds.has(t.id));
    lines.forEach((line, i) => {
        if (resolved[i]) return;
        const reuse = leftoverOld.shift();
        if (reuse) { reuse.name = line; resolved[i] = reuse; }
        else resolved[i] = { id: newTagId(cat.id), name: line };
    });
    stripTagsFromTasks(leftoverOld.map(t => t.id));
    cat.tags = resolved;

    state.tagsUpdatedAt = Date.now();
    saveState();
    closeTagCatModal();
    render();
}

async function deleteTagCategory() {
    if (!editingTagCatId) return;
    const cat = getTagCategory(editingTagCatId);
    if (!cat) return;
    const ids = (cat.tags || []).map(t => t.id);
    const used = state.tasks.filter(t => taskTagIds(t).some(x => ids.includes(x))).length;
    if (!await uiConfirm({ title: `Delete the "${cat.name}" category?`, body: `Its ${ids.length} tag${ids.length === 1 ? '' : 's'} go too` + (used ? `, and come off ${used} task${used === 1 ? '' : 's'}` : '') + `. Recently deleted can't bring them back.`, ok: 'Delete category' })) return;
    stripTagsFromTasks(ids);
    state.tagCategories = state.tagCategories.filter(c => c.id !== editingTagCatId);
    state.tagsUpdatedAt = Date.now();
    saveState();
    closeTagCatModal();
    render();
}

function renderAdminArchive(container) {
    container.innerHTML = '';
    const hdr = document.createElement('div');
    hdr.className = 'ui-head admin-section-header';
    hdr.innerHTML = '<h3 class="ui-h2">Archive</h3>';
    const archiveBtn = document.createElement('button');
    archiveBtn.className = 'ui-btn small';
    archiveBtn.textContent = 'Archive now';
    archiveBtn.addEventListener('click', () => { archiveCompleted(); renderAdmin(); });
    hdr.appendChild(archiveBtn);
    container.appendChild(hdr);

    // Size of the synced data, and Compact archive (11 Nov 2026). The whole
    // state is one D1 row, which tops out around 2 MB; the archive was ~90% of it.
    const sizeNote = document.createElement('div');
    const bytes = payloadBytes(syncPayload());
    const cloud = syncStatus.cloudBytes;
    sizeNote.className = 'ui-note' + (Math.max(bytes, cloud) > ARCHIVE_WARN_BYTES ? ' warn' : '');
    sizeNote.innerHTML = `<p><b>${formatBytes(bytes)}</b> of 2 MB</p>`;
    const compactBtn = document.createElement('button');
    compactBtn.className = 'ui-btn small';
    compactBtn.textContent = 'Compact archive';
    compactBtn.addEventListener('click', async () => {
        const before = Math.max(payloadBytes(syncPayload()), syncStatus.cloudBytes || 0);
        state.archive = compactArchive(state.archive, state.deletedIds);
        archiveDone(state, todayStr(), Date.now());
        _baseSave();
        const pushed = await pushToCloud();
        const after = payloadBytes(syncPayload());
        renderAdmin();
        showToast(`Archive compacted: ${formatBytes(before)} → ${formatBytes(after)}` + (pushed ? '' : ' (not synced yet)'));
    });
    sizeNote.appendChild(compactBtn);
    container.appendChild(sizeNote);
    container.appendChild(trimArchiveCard());

    if (!state.archive.length) {
        container.appendChild(emptyState('No archived tasks yet'));
        return;
    }
    [...state.archive].reverse().forEach(week => {
        const weekEl = document.createElement('div');
        weekEl.className = 'ui-card flat archive-week';
        const pts = week.tasks.reduce((s,t) => s+(SIZE_POINTS[t.size]||0),0);
        weekEl.innerHTML = `<div class="ui-head"><h3 class="ui-h2">Week of ${formatDateFull(week.weekStart)}</h3><span class="ui-hint">${week.tasks.length} tasks · ${pts} pts</span></div>`;
        const taskList = document.createElement('div');
        taskList.className = 'ui-list';
        week.tasks.forEach(t => {
            const ths = taskThemes(t);
            const tr = document.createElement('div');
            tr.className = 'ui-row archive-task-row';
            const badges = ths.map(th => `<span class="ui-badge accent" style="--accent:${th.color}">${th.name}</span>`).join('')
                + (t.size ? `<span class="ui-badge">${t.size.toUpperCase()}</span>` : '');
            tr.innerHTML = `<div class="main"><span>${t.title}</span>${badges ? `<span class="ui-chips">${badges}</span>` : ''}</div>`;
            // Reopen and Delete (19 Nov 2026): a task archived by mistake can come back
            const reopen = document.createElement('button');
            reopen.type = 'button';
            reopen.className = 'ui-btn small';
            reopen.textContent = 'Reopen';
            reopen.addEventListener('click', () => archiveRowAction(t.id, 'reopen'));
            const del = document.createElement('button');
            del.type = 'button';
            del.className = 'ui-btn small icon quiet danger';
            del.innerHTML = uiIcon('trash');
            del.title = 'Delete';
            del.setAttribute('aria-label', 'Delete ' + t.title);
            del.addEventListener('click', () => archiveRowAction(t.id, 'delete'));
            tr.append(reopen, del);
            taskList.appendChild(tr);
        });
        weekEl.appendChild(taskList);
        container.appendChild(weekEl);
    });
}

// Trim archive (see "Trim archive" in the ARCHIVE block). Never automatic: Tom
// picks the age, sees the count, and is offered a backup first.
let trimMonths = 12;
let trimBackedUp = false;
let trimAsking = false;   // the question stays open across a sync redraw
function trimArchiveCard() {
    const card = document.createElement('div');
    card.className = 'ui-card flat';
    card.id = 'trim-archive';
    card.innerHTML = `<div class="ui-stack">
        <h3 class="ui-h2">Trim archive</h3>
        <label class="ui-field"><span>Remove tasks finished more than</span>
            <select data-fixed class="ui-input" id="trim-months">
                <option value="12">12 months ago</option>
                <option value="6">6 months ago</option>
                <option value="3">3 months ago</option>
            </select></label>
        <p class="ui-hint" id="trim-count"></p>
        <div class="ui-actions">
            <button type="button" class="ui-btn small" id="trim-backup">Download backup</button>
            <button type="button" class="ui-btn small danger" id="trim-go">Trim</button>
        </div>
        <div class="ui-stack" id="trim-ask" hidden>
            <p class="ui-note warn trim-ask-text"></p>
            <div class="ui-actions">
                <button type="button" class="ui-btn small" id="trim-no">Cancel</button>
                <button type="button" class="ui-btn small danger primary" id="trim-yes">Remove</button>
            </div>
        </div>
    </div>`;
    const sel = card.querySelector('#trim-months');
    sel.value = String(trimMonths);
    const countEl = card.querySelector('#trim-count');
    const go = card.querySelector('#trim-go');
    const update = () => {
        const before = trimCutoff(todayStr(), trimMonths);
        const n = trimCount(state, before);
        countEl.textContent = n ? `${n} archived ${n === 1 ? 'task' : 'tasks'} finished before ${formatDateFull(before)}.` : `Nothing archived was finished before ${formatDateFull(before)}.`;
        go.textContent = n ? `Trim ${n}` : 'Trim';
        go.disabled = !n;
        return { before, n };
    };
    update();
    sel.addEventListener('change', () => { trimMonths = Number(sel.value) || 12; update(); });
    card.querySelector('#trim-backup').addEventListener('click', () => {
        exportData(); trimBackedUp = true;
        const t = card.querySelector('.trim-ask-text');
        t.textContent = t.textContent.replace(' Download a backup first to keep a copy.', '');
    });
    // Asked in the card, not the browser's own question box: the count, a backup first, then Remove.
    const ask = card.querySelector('#trim-ask');
    const hideAsk = () => { trimAsking = false; ask.hidden = true; go.hidden = false; sel.disabled = false; };
    const showAsk = () => {
        const { before, n } = update();
        if (!n) { hideAsk(); return; }
        trimAsking = true;
        ask.querySelector('.trim-ask-text').textContent = `Remove ${n} archived ${n === 1 ? 'task' : 'tasks'} finished before ${formatDateFull(before)} from every device?` + (trimBackedUp ? '' : ' Download a backup first to keep a copy.');
        ask.querySelector('#trim-yes').textContent = `Remove ${n}`;
        ask.hidden = false; go.hidden = true; sel.disabled = true;
    };
    go.addEventListener('click', showAsk);
    if (trimAsking) showAsk();
    card.querySelector('#trim-no').addEventListener('click', hideAsk);
    card.querySelector('#trim-yes').addEventListener('click', () => {
        const { before, n } = update();
        if (!n) { hideAsk(); return; }
        trimAsking = false;
        const y = window.scrollY;
        const done = trimArchive(state, before, Date.now());
        undoing = true;
        try { saveState(); } finally { undoing = false; }
        render();
        if (window.scrollY !== y) window.scrollTo(0, y);
        showToast(`Trimmed ${done} archived ${done === 1 ? 'task' : 'tasks'}`);
    });
    return card;
}

// Reopen or Delete one archived task (reopenArchived / deleteArchived in the
// ARCHIVE block). The page keeps its scroll position.
function archiveRowAction(id, kind) {
    const y = window.scrollY;
    const now = Date.now();
    let msg;
    if (kind === 'reopen') {
        const t = reopenArchived(state, id, now, boardColumns().map(c => c.id));
        if (!t) return;
        migrateColumns([t]);
        const col = KANBAN_COLS.find(c => c.id === t.kanbanColumn);
        msg = 'Reopened in ' + (col ? col.name : 'Backlog') + (t.recurring ? ', repeat back on' : '') + ': ' + t.title;
    } else {
        const copy = archivedCopy(state, id);
        if (!copy) return;
        deleteArchived(state, id, now);
        // into Recently deleted like any task; restoring files it in the archive again
        if (!Array.isArray(state.bin)) state.bin = [];
        const e = binTaskEntry(copy, now, genId());
        state.bin.push(e);
        undoing = true;
        try { saveState(); } finally { undoing = false; }
        render();
        if (window.scrollY !== y) window.scrollTo(0, y);
        showToast('Deleted ' + copy.title, { undo: () => restoreFromBin(e.id) });
        return;
    }
    // Not an undo step: Undo only knows the board, so undoing a reopen would
    // tombstone the task and it would be gone from the archive and the board.
    undoing = true;
    try { saveState(); } finally { undoing = false; }
    render();
    if (window.scrollY !== y) window.scrollTo(0, y);
    showToast(msg);
}

function renderAdminData(container) {
    container.innerHTML = '';
    const hdr = document.createElement('div');
    hdr.className = 'ui-head admin-section-header';
    hdr.innerHTML = '<h3 class="ui-h2">Import / Export</h3>';
    container.appendChild(hdr);

    const wrap = document.createElement('div');
    wrap.className = 'ui-stack data-actions';

    const exportBtn = document.createElement('button');
    exportBtn.className = 'ui-btn block';
    exportBtn.textContent = 'Download backup';
    exportBtn.addEventListener('click', exportData);

    const restoreBtn = document.createElement('button');
    restoreBtn.type = 'button';
    restoreBtn.className = 'ui-btn block';
    restoreBtn.textContent = 'Restore from a backup';
    restoreBtn.addEventListener('click', openRestoreBackup);

    const hint = document.createElement('p');
    hint.className = 'ui-hint';
    hint.textContent = "Restoring only adds what isn't here now. Nothing here is changed or deleted.";

    wrap.appendChild(exportBtn);
    wrap.appendChild(restoreBtn);
    wrap.appendChild(hint);
    container.appendChild(wrap);
}

// ============ ACTIONS ============

function createTask(data) {
    return {
        id: genId(),
        title: data.title || '',
        themeId: (data.themeIds && data.themeIds[0]) || data.themeId || '',
        themeIds: taskThemeIds(data),
        tags: [...taskTagIds(data)],
        subtasks: (data.subtasks || []).map(st => ({...st})),
        subTheme: data.subTheme || '',
        priority: data.priority || '',
        size: data.size || 'xs',
        kanbanColumn: data.kanbanColumn || null,
        status: data.status || 'active',
        dueDate: data.dueDate || '',
        countdown: data.countdown || false,
        doDate: data.doDate || '',
        notes: data.notes || '',
        url: data.url || '',
        area: data.area === 'work' || data.area === 'home' ? data.area : '',
        createdDate: data.createdDate || todayStr(),
        completedDate: null,
        recurring: data.recurring || null,
        recurRoot: data.recurRoot || null,
        scheduledFor: data.scheduledFor || null,
        runCount: data.runCount || 0,
        spotlight: data.spotlight || false,
        planDay: data.planDay || null,
        planOrder: data.planOrder || 0,
        // Items captured straight to the list start unreviewed; anything
        // created already on the board counts as triaged
        inNotes: !!data.inNotes,
        reviewed: data.reviewed || !!data.kanbanColumn,
        updatedAt: Date.now(),
    };
}

function addTask(data) {
    const task = createTask(data);
    state.tasks.push(task);
    saveState();
    render();
    return task;
}

// Capture-by-URL: opening ?add=Buy%20milk (e.g. from an Apple Siri Shortcut)
// drops the item into the list unreviewed, then strips the param so a refresh
// won't add it again. Multiple items can be separated by newlines.
function handleAddParam() {
    const params = new URLSearchParams(location.search);
    const raw = params.get('add');
    if (!raw) return;
    const titles = raw.split(/\r?\n/).map(t => t.trim()).filter(Boolean);
    titles.forEach(title => addTask({ title }));
    // Remove ?add= (and any other params) from the URL without reloading
    history.replaceState(null, '', location.pathname);
}

function updateTask(id, data) {
    const task = state.tasks.find(t => t.id === id);
    if (!task) return;
    Object.assign(task, data);
    // Leaving Live (to the backlog, Blocked, a list, a snooze) takes the
    // task off whichever day it was planned for.
    if (task.planDay && task.kanbanColumn !== 'live' && task.status !== 'complete') {
        // its "Do on" was that day, so it goes too
        if (task.doDate === task.planDay) task.doDate = '';
        task.planDay = null; task.carriedFrom = null;
    }
    task.updatedAt = Date.now();
    saveState();
    render();
}

// Housekeeping only (a dormant repeat that's no longer needed): gone, no bin.
function deleteTask(id) {
    state.tasks = state.tasks.filter(t => t.id !== id);
    state.deletedIds.push({ id, ts: Date.now() });
    saveState();
    render();
}

// Delete what Tom chose: at once, into Recently deleted, with Undo (RULES I5).
function binTask(id) {
    const task = state.tasks.find(t => t.id === id);
    if (!task) return;
    const e = binDelete(state, task, Date.now(), genId());
    saveState();
    render();
    showToast('Deleted ' + task.title, { undo: () => restoreFromBin(e.id) });
}

function restoreFromBin(entryId) {
    const y = window.scrollY;
    const t = binRestore(state, entryId, Date.now());
    if (!t) return null;
    migrateColumns([t]);
    autoArchive();   // a finished task from an earlier week goes back into the archive
    saveState();
    render();
    if (window.scrollY !== y) window.scrollTo(0, y);
    return t;
}

function openRecentlyDeleted() {
    if (!window.lkOpenBin) { showToast("Couldn't open Recently deleted. Reload the app and try again.", { bad: true }); return; }
    window.lkOpenBin({
        load: async () => binList(state, Date.now()).map(({ id, kind, label, deleted_at }) => ({ id, kind, label, deleted_at })),
        restore: async e => { const ok = restoreFromBin(e.id); renderSettingsCounts(); return ok ? { ok: true } : { error: 'That task is already back.' }; },
        forget: async e => {
            if (!binForget(state, e.id, Date.now())) return { error: 'That task has gone already.' };
            undoing = true;
            try { saveState(); } finally { undoing = false; }
            renderSettingsCounts();
            return { ok: true };
        },
        kinds: { task: 'Task' },
    });
}

function completeTask(id) {
    const task = state.tasks.find(t => t.id === id);
    if (!task) return;
    if (task.status === 'complete') {
        task.status = 'active';
        task.kanbanColumn = task._prevKanban || null;
        task.completedDate = null;
        delete task._prevKanban;
        // Reverse the scheduled next occurrence if it's still dormant,
        // taking the schedule back onto this task
        if (task.spawnedChildId) {
            const child = state.tasks.find(t => t.id === task.spawnedChildId);
            if (child && child.status === 'scheduled') {
                task.recurring = child.recurring || task.recurring;
                if (!task.recurRoot) task.recurRoot = child.recurRoot;
                deleteTask(child.id);
            }
            delete task.spawnedChildId;
        }
    } else {
        if (Date.now() - userIntentAt < 1500) setTimeout(() => showToast('Completed: ' + task.title, { undo: true }), 0);
        task._prevKanban = task.kanbanColumn;
        task.status = 'complete';
        task.kanbanColumn = 'complete';
        task.completedDate = todayStr();
        // Done counts on the day it was actually done, so Today's "Done" shows it
        if (task.planDay) task.planDay = task.completedDate;
        // Schedule the next occurrence for its recurrence date (it stays
        // dormant until then, then appears on the board), and clear the
        // schedule off this completed record
        if (task.recurring) {
            const nextDate = calcNextRecurring(task.recurring, todayStr());
            const child = scheduleOccurrence(task, nextDate, (task.runCount || 0) + 1);
            task.spawnedChildId = child.id;
            task.recurring = null;
        }
    }
    task.updatedAt = Date.now();
    syncParentStep(task);
    saveState();
    render();
}

// Create (or reuse) a dormant "scheduled" occurrence of a recurring task. Its
// id is deterministic (chain root + date) so two devices scheduling the same
// occurrence collapse into one on sync.
function scheduleOccurrence(source, dateStr, runCount) {
    const root = source.recurRoot || source.id;
    const occId = root + '__' + dateStr;
    const existing = state.tasks.find(t => t.id === occId);
    if (existing) return existing;
    // Deliberately (re)creating this occurrence — drop any old tombstone so a
    // prior delete (e.g. from un-completing) can't wipe it on the next sync
    if (state.deletedIds) state.deletedIds = state.deletedIds.filter(x => x.id !== occId);
    const occ = createTask({
        title: source.title,
        themeId: source.themeId,
        themeIds: taskThemeIds(source),
        tags: [...taskTagIds(source)],
        area: source.area || '',
        // A fresh occurrence starts with its checklist unticked
        subtasks: (source.subtasks || []).map(({ cardId, ...st }) => ({ ...st, id: genId(), done: false })),
        subTheme: source.subTheme,
        priority: source.priority,
        size: source.size,
        notes: source.notes,
        recurring: source.recurring,
        recurRoot: root,
        status: 'scheduled',
        scheduledFor: dateStr,
        createdDate: dateStr,
        runCount: runCount || 0,
        reviewed: true,
    });
    occ.id = occId;
    state.tasks.push(occ);
    return occ;
}

function moveToColumn(id, col) {
    const task = state.tasks.find(t => t.id === id);
    if (!task) return;
    const nowComplete = col === 'complete';
    const wasComplete = task.status === 'complete';
    // Dragging into Complete should complete the task (strikethrough,
    // completedDate, recurrence spawn) just like ticking it off.
    if (nowComplete && !wasComplete) { completeTask(id); return; }
    // Dragging a completed card back out un-completes it, then lands it in
    // the drop target column.
    if (!nowComplete && wasComplete) {
        completeTask(id); // flips status back to active
        updateTask(id, { kanbanColumn: col, reviewed: true, offKanban: false });
        return;
    }
    updateTask(id, { kanbanColumn: col, reviewed: true, offKanban: false });
}

function moveToKanban(id) {
    const task = state.tasks.find(t => t.id === id);
    updateTask(id, { kanbanColumn: defaultBacklogCol(taskThemeIds(task)), reviewed: true, offKanban: false, inNotes: false });
}

// Parked in Notes: off the board and out of Lists, but still right there.
// Marked reviewed so it can't come back through the review queue.
function moveToNotes(id) {
    updateTask(id, { inNotes: true, kanbanColumn: null, offKanban: false, reviewed: true });
}

function moveOutOfNotes(id) {
    updateTask(id, { inNotes: false });
}

// Taken off the board — lands in the "Off board" tier of its themed list
function backToList(id) {
    updateTask(id, { kanbanColumn: null, offKanban: true });
}

// Demote an off-board item all the way back into the normal themed list
function moveToThemedList(id) {
    updateTask(id, { kanbanColumn: null, offKanban: false });
}

function markWontDo(id) {
    updateTask(id, { status: 'wont-do', kanbanColumn: null, reviewed: true });
}

function toggleSpotlight(id) {
    const t = state.tasks.find(x => x.id === id);
    if (t) updateTask(id, { spotlight: !t.spotlight });
}

function markReviewed(id) {
    updateTask(id, { reviewed: true });
}

// ---- ARCHIVE (11 Nov 2026) ----
// The archive is the history of finished work: one copy of each completed task,
// filed under the week it was done. Archiving takes a task out of state.tasks,
// and that removal has to *stick* across devices. Before this fix it didn't:
// nothing told the merge the task had been archived, so the next pull put it
// straight back from the cloud and the next week archived it again. By Nov 2026
// the blob held 2,676 archive copies of 240 tasks (1.1 MB of a ~2 MB D1 row).
//
// Three things now make it stick, and the first is what older cached code obeys:
//  1. Archiving tombstones the task in deletedIds ({id, ts, archived:true}). Old
//     code drops tombstoned ids on merge, so it converges without an update.
//     Unlike a delete, an archive tombstone loses to an edit made after it
//     (applyTombstones), so re-opening a task on another device can't be lost.
//  2. archiveDone() runs after every merge and takes *any* task completed before
//     this week off the board, archived copy or not, so a task an old device
//     brings back is re-filed and de-duplicated. That self-heals even once a
//     tombstone has been pruned.
//  3. compactArchive(): one entry per task id, in the earliest week it was filed,
//     using its most recent copy. Runs on load and on every merge.
//
// Reopen and Delete on an archive row (19 Nov 2026). The archive merges as a
// union, so dropping an entry locally would come straight back from the cloud.
// Taking one out writes an "archive-out" mark into deletedIds,
// {id: 'archive-out:<taskId>', ts}: it never matches a task id, so every
// version of the code syncs it untouched, and compactArchive() drops any
// archived copy of that task last changed at or before ts. A task finished and
// archived again later has a newer copy, so it files normally.
//  - Reopen puts the copy back as an active task stamped now, which beats the
//    task's archive tombstone everywhere (applyTombstones lifts it).
//  - Delete also writes a plain {id, ts} tombstone, so the task is gone everywhere.
//  - A repeat: if the next occurrence is still dormant, the schedule comes back
//    onto the reopened task and the dormant one is deleted (as un-completing
//    does); otherwise the repeat has moved on and the reopened one is a one-off.
// Trim archive (19 Nov 2026, Round 5). Every finished task adds a copy, so the
// archive only grows toward the row's cap. Settings › Archive › Trim archive
// removes copies finished before a date (12, 6 or 3 months ago), only when Tom
// picks it. One mark in deletedIds, {id: 'archive-trim', ts, before}, makes it
// stick: compactArchive() drops any copy finished before `before` and last
// changed at or before ts, so a device that still holds them can't bring them
// back, and the list gains one entry however many go. A newer trim replaces it;
// it is never aged out. A restore stamps its copies now, so they survive it.
// Archive tombstones (one per finished task) are only needed while a device may
// still hold the task on its board, and archiveDone() re-files those anyway, so
// they now go after 90 days; plain deletes and archive-out marks keep two years.
// Pure functions of a state object between the markers, so
// scripts can run them against a downloaded blob.
// >>> archive-core
// D1 refuses a value over 2,000,000 bytes, and the whole state is one row.
const SYNC_CAP_BYTES = 2000000;
const ARCHIVE_WARN_BYTES = 0.75 * SYNC_CAP_BYTES;
// Tombstones are ~40 bytes each; two years keeps a long-unopened device from
// resurrecting a delete without the list ever getting big.
const TOMBSTONE_KEEP_MS = 730 * 24 * 3600 * 1000;
const ARCHIVE_TOMBSTONE_KEEP_MS = 90 * 24 * 3600 * 1000;
const ARCHIVE_TRIM = 'archive-trim';

const isDay = d => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d);
// The day an archived copy was finished: its completedDate, else its week.
function archiveFinishedDay(t, weekStart) {
    return t && isDay(t.completedDate) ? t.completedDate : weekStart;
}

// The day `months` months before `today` (YYYY-MM-DD), clamped to month end.
function trimCutoff(today, months) {
    const [y, m, d] = today.split('-').map(Number);
    const first = new Date(Date.UTC(y, m - 1 - months, 1));
    const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
    first.setUTCDate(Math.min(d, last));
    return first.toISOString().slice(0, 10);
}

function archiveTrimMark(deletedIds) {
    return (deletedIds || []).find(x => x && x.id === ARCHIVE_TRIM && isDay(x.before)) || null;
}

// Archived copies a trim before `before` would remove.
function trimCount(s, before) {
    let n = 0;
    (s.archive || []).forEach(w => (w && w.tasks || []).forEach(t => {
        if (t && archiveFinishedDay(t, w.weekStart || '') < before) n++;
    }));
    return n;
}

// Remove archived copies finished before `before`, on every device. Returns how many.
function trimArchive(s, before, now) {
    if (!isDay(before)) return 0;
    const n = trimCount(s, before);
    if (!s.deletedIds) s.deletedIds = [];
    s.deletedIds = s.deletedIds.filter(x => !(x && x.id === ARCHIVE_TRIM));
    s.deletedIds.push({ id: ARCHIVE_TRIM, ts: now, before });
    s.archive = compactArchive(s.archive, s.deletedIds);
    return n;
}

function archiveEntryCount(archive) {
    return (archive || []).reduce((n, w) => n + ((w && w.tasks) || []).length, 0);
}

const ARCHIVE_OUT = 'archive-out:';

// Archived copies taken out by Reopen or Delete (see above), id -> ts.
function archiveOutMarks(deletedIds) {
    const m = new Map();
    (deletedIds || []).forEach(x => {
        if (x && typeof x.id === 'string' && x.id.startsWith(ARCHIVE_OUT)) m.set(x.id.slice(ARCHIVE_OUT.length), x.ts || 0);
    });
    return m;
}

function compactArchive(archive, deletedIds) {
    const out_ = archiveOutMarks(deletedIds);
    const trim = archiveTrimMark(deletedIds);
    const isOut = (t, week) => (t && t.id && out_.has(t.id) && (t.updatedAt || 0) <= out_.get(t.id)) ||
        (trim && t && archiveFinishedDay(t, week) < trim.before && (t.updatedAt || 0) <= (trim.ts || 0));
    const weeks = [...(archive || [])].filter(w => w && w.weekStart).sort((a, b) => a.weekStart.localeCompare(b.weekStart));
    const best = new Map();          // id -> { week, copy, order }
    const loose = [];                // id-less entries stay where they were
    let order = 0;
    weeks.forEach(w => (w.tasks || []).forEach(t => {
        if (!t || isOut(t, w.weekStart)) return;
        if (!t.id) { loose.push({ week: w.weekStart, copy: t, order: order++ }); return; }
        const b = best.get(t.id);
        if (!b) { best.set(t.id, { week: w.weekStart, copy: t, order: order++ }); return; }
        // weeks are sorted, so b.week is already the earliest; keep the newest copy
        if ((t.updatedAt || 0) >= (b.copy.updatedAt || 0)) b.copy = t;
    }));
    const out = new Map();
    [...best.values(), ...loose].sort((a, b) => a.order - b.order).forEach(e => {
        if (!out.has(e.week)) out.set(e.week, { weekStart: e.week, tasks: [] });
        out.get(e.week).tasks.push(e.copy);
    });
    // a week without a date can't be placed; keep it as it was rather than lose it
    const odd = (archive || []).filter(w => w && !w.weekStart);
    return [...[...out.values()].sort((a, b) => a.weekStart.localeCompare(b.weekStart)), ...odd];
}

function addArchiveTombstone(s, id, now) {
    if (!s.deletedIds) s.deletedIds = [];
    const old = s.deletedIds.find(x => x.id === id);
    // A task reopened and finished again: refresh the old archive tombstone, or
    // the newer edit would lift it on the other devices. A delete stays a delete.
    if (old && old.restored) s.deletedIds = s.deletedIds.filter(x => x !== old);
    else if (old) { if (old.archived && (old.ts || 0) < now) old.ts = now; return; }
    s.deletedIds.push({ id, ts: now, archived: true });
}

function markArchiveOut(s, id, now) {
    if (!s.deletedIds) s.deletedIds = [];
    const key = ARCHIVE_OUT + id;
    s.deletedIds = s.deletedIds.filter(x => x.id !== key);
    s.deletedIds.push({ id: key, ts: now });
}

function archivedCopy(s, id) {
    let found = null;
    (s.archive || []).forEach(w => (w.tasks || []).forEach(t => {
        if (t && t.id === id && (!found || (t.updatedAt || 0) >= (found.updatedAt || 0))) found = t;
    }));
    return found;
}

// Reopen an archived task onto the board. cols: the board column ids; it goes
// back to the column it was finished from, else Backlog (Live comes back as
// Ready, with no day). Returns the task, or null if there was no such copy.
function reopenArchived(s, id, now, cols) {
    const copy = archivedCopy(s, id);
    if (!copy) return null;
    if (!s.deletedIds) s.deletedIds = [];
    markArchiveOut(s, id, now);
    let t = (s.tasks || []).find(x => x.id === id);
    if (!t) {
        t = { ...copy };
        s.tasks.push(t);
    }
    t.status = 'active';
    const prev = { 'next': 'live', 'in-progress': 'live', 'backlog-day': 'backlog', 'backlog-evening': 'backlog' }[t._prevKanban] || t._prevKanban;
    t.kanbanColumn = (cols || []).includes(prev) ? prev : 'backlog';
    delete t._prevKanban;
    t.completedDate = null;
    t.planDay = null; t.carriedFrom = null;
    delete t.missed; delete t.missedOn;
    if (t.spawnedChildId) {
        const child = s.tasks.find(x => x.id === t.spawnedChildId);
        if (child && child.status === 'scheduled') {
            t.recurring = child.recurring || null;
            if (!t.recurRoot) t.recurRoot = child.recurRoot || null;
            delete t.recurringSpawned;
            s.tasks = s.tasks.filter(x => x.id !== child.id);
            s.deletedIds = s.deletedIds.filter(x => x.id !== child.id);
            s.deletedIds.push({ id: child.id, ts: now });
        }
        delete t.spawnedChildId;
    }
    t.updatedAt = now;
    // its own archive tombstone loses to this edit anyway; drop it here too
    s.deletedIds = s.deletedIds.filter(x => !(x.id === id && x.archived));
    s.archive = compactArchive(s.archive, s.deletedIds);
    return t;
}

// Delete an archived task for good, on every device.
function deleteArchived(s, id, now) {
    if (!archivedCopy(s, id)) return false;
    if (!s.deletedIds) s.deletedIds = [];
    markArchiveOut(s, id, now);
    s.tasks = (s.tasks || []).filter(x => x.id !== id);
    s.deletedIds = s.deletedIds.filter(x => x.id !== id);
    s.deletedIds.push({ id, ts: now });
    s.archive = compactArchive(s.archive, s.deletedIds);
    return true;
}

// Move completed tasks into the archive, each under the week it was completed.
// opts.all archives everything completed (the button); otherwise only what was
// completed before this week, so this week's Done and tally stay on the board.
function archiveDone(s, today, now, opts) {
    const all = !!(opts && opts.all);
    const thisWeek = getWeekStart(today);
    const validDay = d => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d);
    const go = (s.tasks || []).filter(t => t.status === 'complete' &&
        (all || !validDay(t.completedDate) || t.completedDate < thisWeek));
    if (!go.length) return 0;
    const fallbackWeek = all ? thisWeek : getWeekStart(addDays(thisWeek, -1));
    if (!s.archive) s.archive = [];
    go.forEach(t => {
        const week = validDay(t.completedDate) ? getWeekStart(t.completedDate) : fallbackWeek;
        let w = s.archive.find(a => a.weekStart === week);
        if (!w) { w = { weekStart: week, tasks: [] }; s.archive.push(w); }
        w.tasks.push({ ...t });
        addArchiveTombstone(s, t.id, now);
    });
    const ids = new Set(go.map(t => t.id));
    s.tasks = s.tasks.filter(t => !ids.has(t.id));
    s.archive = compactArchive(s.archive, s.deletedIds);
    return go.length;
}

// Union two tombstone lists (newest ts per id), pruned by age: archive
// tombstones after 90 days, the rest after two years, the trim mark never.
function tombstoneKept(x, now) {
    if (x.id === ARCHIVE_TRIM) return true;
    return (x.ts || 0) > now - (x.archived ? ARCHIVE_TOMBSTONE_KEEP_MS : TOMBSTONE_KEEP_MS);
}
function mergeTombstones(a, b, now) {
    const m = new Map();
    [...(a || []), ...(b || [])].forEach(x => {
        if (!x || !x.id) return;
        const prev = m.get(x.id);
        if (!prev || (x.ts || 0) > (prev.ts || 0)) m.set(x.id, x);
    });
    return [...m.values()].filter(x => tombstoneKept(x, now));
}

// Drop tombstoned tasks. A delete always wins; an archive tombstone loses to an
// edit made after it (the task was re-opened somewhere), and is lifted.
function applyTombstones(tasks, deletedIds) {
    const del = new Map((deletedIds || []).map(x => [x.id, x]));
    const lifted = new Set();
    const kept = (tasks || []).filter(t => {
        const x = del.get(t.id);
        if (!x) return true;
        if (x.archived && (t.updatedAt || 0) > (x.ts || 0)) { lifted.add(t.id); return true; }
        if (x.restored) return true;   // brought back from Recently deleted: the mark stays, to travel
        return false;
    });
    return { tasks: kept, deletedIds: (deletedIds || []).filter(x => !lifted.has(x.id)) };
}

// ---- RECENTLY DELETED (25 Nov 2026, RULES I5) ----
// Deleting a task goes at once, with Undo, and keeps a copy in state.bin for
// 30 days: entries shaped like the shared bin's ({id, kind, label, deleted_at,
// data}, vendor/safety/bin.js), the sheet is the shared openBin. The bin syncs
// as a union of entries (each device adds its own), so it needs no *UpdatedAt.
// What makes a restore stick on every device is the tombstone, not the bin:
// a plain {id, ts} delete always wins, so restoring replaces it with a newer
// {id, ts, restored:true}. mergeTombstones keeps the newest mark per id, and
// applyTombstones keeps a task whose mark is `restored`. Deleting it again
// writes a newer plain tombstone, which wins again. Delete for good from the
// bin writes {id, ts, gone:true} (still a delete to every version of the code).
// An entry stops showing once its task has a newer restored/gone mark, and is
// dropped from the blob then too.
const BIN_KEEP_MS = 30 * 24 * 3600 * 1000;

function binTaskEntry(t, now, entryId) {
    return { id: entryId, kind: 'task', label: String(t.title || '').slice(0, 200), deleted_at: new Date(now).toISOString(), data: { ...t } };
}

// Take a task off the board (or out of the archive) into the bin. Returns its entry.
function binDelete(s, task, now, entryId) {
    if (!s.deletedIds) s.deletedIds = [];
    if (!Array.isArray(s.bin)) s.bin = [];
    s.tasks = (s.tasks || []).filter(x => x.id !== task.id);
    s.deletedIds = s.deletedIds.filter(x => x.id !== task.id);
    s.deletedIds.push({ id: task.id, ts: now });
    const e = binTaskEntry(task, now, entryId);
    s.bin.push(e);
    return e;
}

function binEntryLive(e, deletedIds, now) {
    if (!e || !e.data || !e.data.id) return false;
    const at = Date.parse(e.deleted_at);
    if (!(at >= now - BIN_KEEP_MS)) return false;
    const x = (deletedIds || []).find(d => d && d.id === e.data.id);
    return !(x && (x.restored || x.gone) && (x.ts || 0) >= at);
}

// Union two devices' bins (by entry id), drop what's past 30 days or already
// restored / deleted for good.
function mergeBin(a, b, deletedIds, now) {
    const m = new Map();
    [...(a || []), ...(b || [])].forEach(e => { if (e && e.id && !m.has(e.id)) m.set(e.id, e); });
    return [...m.values()].filter(e => binEntryLive(e, deletedIds, now));
}

// What the Recently deleted sheet lists: one row per task (its latest delete),
// newest first, and only while the task is still deleted.
function binList(s, now) {
    const here = new Set((s.tasks || []).map(t => t.id));
    const best = new Map();
    (s.bin || []).forEach(e => {
        if (!binEntryLive(e, s.deletedIds, now) || here.has(e.data.id)) return;
        const x = (s.deletedIds || []).find(d => d && d.id === e.data.id);
        if (!x || x.archived) return;
        const prev = best.get(e.data.id);
        if (!prev || e.deleted_at > prev.deleted_at) best.set(e.data.id, e);
    });
    return [...best.values()].sort((p, q) => String(q.deleted_at).localeCompare(String(p.deleted_at)));
}

// Put a deleted task back, on every device. Returns the task, or null.
function binRestore(s, entryId, now) {
    const e = (s.bin || []).find(x => x.id === entryId);
    if (!e || !e.data) return null;
    const t = { ...e.data, updatedAt: now };
    s.tasks = (s.tasks || []).filter(x => x.id !== t.id);
    s.tasks.push(t);
    s.deletedIds = (s.deletedIds || []).filter(x => x.id !== t.id);
    s.deletedIds.push({ id: t.id, ts: now, restored: true });
    s.bin = s.bin.filter(x => !(x.data && x.data.id === t.id));
    return t;
}

// Delete for good: the bin entry goes everywhere, the task stays deleted.
function binForget(s, entryId, now) {
    const e = (s.bin || []).find(x => x.id === entryId);
    if (!e || !e.data) return false;
    const id = e.data.id;
    s.deletedIds = (s.deletedIds || []).filter(x => x.id !== id);
    s.deletedIds.push({ id, ts: now, gone: true });
    s.bin = s.bin.filter(x => !(x.data && x.data.id === id));
    return true;
}

// <<< archive-core

// One entry per archived task, on load (see loadState): here, now the constants above exist.
// In memory only: the next save persists it, the next merge pushes it.
state.archive = compactArchive(state.archive, state.deletedIds);

// RESTORE FROM A BACKUP (19 Nov 2026, Round 2 of the app review). Import used to
// replace the whole state with the file, and the next pull merged the cloud's
// copy straight back over it: every task in an old file has an older updatedAt,
// so it always lost. Now a backup only ADDS what isn't here: tasks, archived
// tasks, themes, tags and saved notes whose id is missing. Nothing here is
// changed or deleted. What it adds is stamped now, so it wins the merge and is
// pushed to the cloud at once, on every device:
//  - a task gets updatedAt = now (beats an archive tombstone or archive-out mark);
//  - a task or archive copy whose id was deleted for good here (a plain
//    tombstone, which always wins) comes back under a new id, with parentId and
//    a step's cardId pointing at the new id;
//  - themes, tags and saved notes sync wholesale, so their *UpdatedAt is
//    stamped now (a restore is a real edit; the caller pulls first, so this
//    device is current before it stamps);
//  - a repeat whose series is still going here comes back as a one-off, and a
//    dormant occurrence of such a series is skipped, so there's never a second
//    live repeat.
// `missing` is restoreMissing from vendor/safety/bin.js; pure functions of a
// state object, tested by tests/restore.test.mjs.
// >>> restore-core
function restoreSeriesRoot(t) { return t.recurRoot || (t.recurring ? t.id : null); }

function restorePlan(s, backup, missing) {
    if (!backup || typeof backup !== 'object' || !Array.isArray(backup.tasks)) throw new Error("it isn't a Life Kanban backup");
    const archived = [];
    (s.archive || []).forEach(w => (w.tasks || []).forEach(t => { if (t && t.id) archived.push(t); }));
    const here = [...(s.tasks || []), ...archived];
    const roots = new Set((s.tasks || []).map(restoreSeriesRoot).filter(Boolean));
    const fromFile = backup.tasks.filter(t => t && t.id && !(t.status === 'scheduled' && roots.has(restoreSeriesRoot(t))));
    const tasks = missing(here, fromFile, t => t.id);
    const taken = new Set(tasks.add.map(t => t.id));
    const fileArchive = [];
    (backup.archive || []).forEach(w => (w && w.weekStart && w.tasks || []).forEach(t => {
        if (t && t.id && !taken.has(t.id)) fileArchive.push({ week: w.weekStart, task: t });
    }));
    const archive = missing(here.map(t => ({ task: t })), fileArchive, e => e.task.id);
    const themes = missing(s.themes || [], (backup.themes || []).filter(t => t && t.id), t => t.id);
    const tagsHere = [];
    (s.tagCategories || []).forEach(c => (c.tags || []).forEach(tag => tagsHere.push({ tag })));
    const tagsFile = [];
    (backup.tagCategories || []).forEach(c => c && c.id && (c.tags || []).forEach(tag => {
        if (tag && tag.id) tagsFile.push({ cat: { id: c.id, name: c.name, color: c.color }, tag });
    }));
    const tags = missing(tagsHere, tagsFile, e => e.tag.id);
    const notes = missing(s.smartNotes || [], (backup.smartNotes || []).filter(n => n && n.id), n => n.id);
    return { tasks, archive, themes, tags, notes };
}

function applyRestore(s, plan, now, newId) {
    if (!s.deletedIds) s.deletedIds = [];
    const gone = new Set(s.deletedIds.filter(x => x && !x.archived && !x.restored && !String(x.id).startsWith(ARCHIVE_OUT)).map(x => x.id));
    const idMap = new Map();
    const fresh = id => {
        if (!gone.has(id)) return id;
        if (!idMap.has(id)) idMap.set(id, newId());
        return idMap.get(id);
    };
    const roots = new Set((s.tasks || []).map(restoreSeriesRoot).filter(Boolean));
    const added = plan.tasks.add.map(t => {
        const c = JSON.parse(JSON.stringify(t));
        if (roots.has(restoreSeriesRoot(c))) {
            c.recurring = null; c.recurRoot = null;
            delete c.recurringSpawned; delete c.spawnedChildId;
        }
        c.id = fresh(c.id);
        c.updatedAt = now;
        return c;
    });
    added.forEach(c => {
        if (c.parentId && idMap.has(c.parentId)) c.parentId = idMap.get(c.parentId);
        (c.subtasks || []).forEach(st => { if (st && st.cardId && idMap.has(st.cardId)) st.cardId = idMap.get(st.cardId); });
        // its own archive tombstone loses to this stamp anyway; drop it here too
        s.deletedIds = s.deletedIds.filter(x => !(x.id === c.id && x.archived));
    });
    s.tasks = [...(s.tasks || []), ...added];
    if (plan.archive.add.length) {
        if (!s.archive) s.archive = [];
        plan.archive.add.forEach(e => {
            const c = { ...JSON.parse(JSON.stringify(e.task)), id: fresh(e.task.id), updatedAt: now };
            let w = s.archive.find(a => a.weekStart === e.week);
            if (!w) { w = { weekStart: e.week, tasks: [] }; s.archive.push(w); }
            w.tasks.push(c);
        });
        s.archive = compactArchive(s.archive, s.deletedIds);
    }
    if (plan.themes.add.length) {
        s.themes = [...(s.themes || []), ...plan.themes.add.map(t => JSON.parse(JSON.stringify(t)))];
        s.themesUpdatedAt = now;
    }
    if (plan.tags.add.length) {
        if (!s.tagCategories) s.tagCategories = [];
        plan.tags.add.forEach(e => {
            let c = s.tagCategories.find(x => x.id === e.cat.id);
            if (!c) { c = { ...e.cat, tags: [] }; s.tagCategories.push(c); }
            if (!c.tags) c.tags = [];
            c.tags.push({ ...e.tag });
        });
        s.tagsUpdatedAt = now;
    }
    if (plan.notes.add.length) {
        s.smartNotes = [...(s.smartNotes || []), ...plan.notes.add.map(n => JSON.parse(JSON.stringify(n)))];
        s.smartNotesUpdatedAt = now;
    }
    return added.length + plan.archive.add.length;
}
// <<< restore-core

function archiveCompleted() {
    if (!archiveDone(state, todayStr(), Date.now(), { all: true })) return;
    saveState();
    render();
}

// Weekly archive: no longer Monday-only. Runs after every sync merge (and the
// minute tick), archiving anything completed before the current week.
function autoArchive() {
    return archiveDone(state, todayStr(), Date.now()) > 0;
}

function payloadBytes(obj) {
    try { return new TextEncoder().encode(JSON.stringify(obj)).length; } catch (_) { return 0; }
}
function formatBytes(n) {
    // decimal units, so "of 2 MB" matches the 2,000,000-byte cap
    return n >= 1e6 ? (n / 1e6).toFixed(2) + ' MB' : Math.round(n / 1000) + ' KB';
}

// Activate any dormant recurrence whose date has arrived: it flips to an
// active task placed straight on the board backlog. Idempotent and safe to
// call repeatedly; deterministic occurrence ids stop cross-device duplicates.
function checkRecurring() {
    const today = todayStr();
    let changed = false;
    state.tasks.forEach(t => {
        if (t.status !== 'scheduled') return;
        if ((t.scheduledFor || '9999-99-99') <= today) {
            t.status = 'active';
            if (t.recurring && t.recurring.onToday) {
                // Straight onto Today for its own date, at the top. If the
                // app wasn't opened that day, rollOverPlan() carries or skips it.
                const day = t.scheduledFor || today;
                t.kanbanColumn = 'live';
                t.planDay = day;
                t.planOrder = planTasks(day).reduce((m, x) => Math.min(m, x.planOrder || 0), 1) - 1;
            } else {
                t.kanbanColumn = defaultBacklogCol(taskThemeIds(t));
            }
            t.createdDate = t.scheduledFor || today;
            t.scheduledFor = null;
            t.reviewed = true;
            t.autoKanbaned = true;
            t.updatedAt = Date.now();
            changed = true;
        }
    });
    if (changed) saveState();
}

function checkAutoKanban() {
    const today = todayStr();
    let changed = false;
    state.tasks.forEach(t => {
        if (t.status !== 'active' || t.kanbanColumn || t.autoKanbaned || isSnoozed(t)) return;
        const doDue = t.doDate && t.doDate <= today;
        const deadlineNear = t.dueDate && addDays(t.dueDate, -3) <= today;
        if (doDue) {
            // "Do on" means on Today that day (rollover brings a past one to today)
            t.kanbanColumn = 'live';
            t.planDay = t.doDate < today ? today : t.doDate;
            t.planOrder = 0;
            t.autoKanbaned = true;
            t.updatedAt = Date.now();
            changed = true;
        } else if (deadlineNear) {
            t.kanbanColumn = defaultBacklogCol(taskThemeIds(t));
            t.autoKanbaned = true;
            t.updatedAt = Date.now();
            changed = true;
        }
    });
    if (changed) { saveState(); render(); }
}

// ============ TASK MODAL ============

function openTaskModal(taskId, defaultKanbanCol) {
    editingTaskId = taskId;
    const modal = document.getElementById('task-modal');
    document.getElementById('task-modal-title').textContent = taskId ? 'Edit task' : 'New task';
    document.getElementById('task-modal-delete').style.display = taskId ? '' : 'none';

    // Multi-add is only available for brand-new tasks; always reset to single
    document.getElementById('task-multi-toggle').checked = false;
    document.getElementById('multi-add-row').style.display = taskId ? 'none' : '';
    document.getElementById('task-title-multi').value = '';
    document.getElementById('task-title-multi').style.display = 'none';
    document.getElementById('task-title').style.display = '';

    // Reset fields
    modalArea = defaultArea();
    modalThemeIds = [];
    modalSubTheme = '';
    modalTagIds = [];
    modalSubtasks = [];
    modalOpenSections = new Set();
    modalTagCatsOpen = new Set();
    modalPriority = '';
    modalSize = 'xs';
    modalKanbanCol = defaultKanbanCol || null;
    modalPlanDay = null;
    modalRecurType = 'daily';
    modalRecurDow = new Set();
    modalMonthlyMode = 'date';

    if (taskId) {
        const t = state.tasks.find(x => x.id === taskId);
        if (!t) return;
        document.getElementById('task-title').value = t.title;
        modalThemeIds = [...taskThemeIds(t)];
        modalArea = taskArea(t);
        modalSubTheme = t.subTheme || '';
        modalTagIds = [...taskTagIds(t)];
        modalSubtasks = (t.subtasks || []).map(st => ({...st, done: subtaskDone(st)}));
        modalPriority = t.priority || '';
        modalSize = t.size || 'xs';
        document.getElementById('task-due').value = t.dueDate || '';
        document.getElementById('task-countdown').checked = !!t.countdown;
        // A Live task's day IS its "Do on" (Tom, 11 Nov 2026), so show the day it's on
        document.getElementById('task-do').value = (t.kanbanColumn === 'live' && t.planDay) || t.doDate || '';
        document.getElementById('task-do').dataset.orig = document.getElementById('task-do').value;
        document.getElementById('task-notes').value = t.notes || '';
        document.getElementById('task-url').value = t.url || '';
        syncUrlOpen();
        setNotesOpen(!!t.notes);
        document.getElementById('task-add-to-kanban').checked = !!t.kanbanColumn;
        const ri = !!t.recurring;
        document.getElementById('task-recurring-toggle').checked = ri;
        document.getElementById('recurring-config').style.display = ri ? '' : 'none';
        if (t.recurring) {
            modalRecurType = t.recurring.type || 'daily';
            if (t.recurring.type === 'weekly' && t.recurring.dayOfWeek !== undefined) {
                modalRecurDow = new Set([t.recurring.dayOfWeek]);
            }
            modalMonthlyMode = t.recurring.monthlyMode || 'date';
            document.getElementById('recur-daily-interval').value = t.recurring.interval || 1;
            document.getElementById('recur-weekly-interval').value = t.recurring.interval || 1;
            if (t.recurring.type === 'monthly') document.getElementById('recur-monthly-interval').value = t.recurring.interval || 1;
            document.getElementById('recur-monthly-day').value = t.recurring.dayOfMonth || 1;
            document.getElementById('recur-monthly-week').value = t.recurring.weekOfMonth || 1;
            document.getElementById('recur-monthly-dow').value = t.recurring.dayOfWeek ?? 1;
            document.querySelectorAll('input[name="monthly-mode"]').forEach(r => { r.checked = r.value === modalMonthlyMode; });
        }
        setRecurTodayFields(t.recurring);
        const inList = document.getElementById('task-in-list');
        inList.textContent = `Added ${formatDateShort(t.createdDate)}`;
        inList.style.display = '';
    } else {
        document.getElementById('task-in-list').style.display = 'none';
        document.getElementById('task-title').value = '';
        document.getElementById('task-due').value = '';
        document.getElementById('task-countdown').checked = false;
        document.getElementById('task-do').value = '';
        document.getElementById('task-notes').value = '';
        document.getElementById('task-url').value = '';
        syncUrlOpen();
        setNotesOpen(false);
        document.getElementById('task-recurring-toggle').checked = false;
        document.getElementById('recurring-config').style.display = 'none';
        // A new repeat lands on Today on its day unless told otherwise
        setRecurTodayFields({ onToday: true, missed: 'carry' });
        document.getElementById('task-add-to-kanban').checked = !!defaultKanbanCol;
        document.getElementById('recur-daily-interval').value = 1;
        document.getElementById('recur-weekly-interval').value = 1;
        document.getElementById('recur-monthly-interval').value = 1;
    }

    // A section with something in it starts open; the rest stay folded away
    if (taskId) {
        const t = state.tasks.find(x => x.id === taskId);
        if (modalTagIds.length) modalOpenSections.add('tags');
        if (modalPriority || (modalSize && modalSize !== 'xs')) modalOpenSections.add('priority');
        if (t.dueDate || t.doDate) modalOpenSections.add('dates');
        if (t.recurring) modalOpenSections.add('repeat');
        if (modalSubtasks.length) modalOpenSections.add('subtasks');
        if (t.notes) modalOpenSections.add('notes');
        if (t.url) modalOpenSections.add('link');
    }
    renderTaskSections();
    updateCountdownRow();
    renderThemePicker();
    renderTagPicker();
    renderSubtaskEditor();
    renderPriorityPicker();
    renderSizePicker();
    renderRecurTypeBtns();
    renderRecurOpts();
    renderDowPicker();
    updateSubThemeSelect();

    applyTaskLayout();
    if (!modal.open) modal.showModal();
    setTimeout(() => document.getElementById('task-title').focus(), 50);
}

// ============ THE TASK WINDOW'S SECTIONS ============
// Tom (11 Nov 2026): "Can you not just have sections for themes, sub-themes,
// tags etc?", then "with the icons and collapsable sections from option A".
// Every part is its own section under an icon heading that folds it. This only
// REARRANGES the modal DOM (moving nodes keeps their listeners), so every field,
// the save path and sync are untouched. Four other trial layouts (A, B, C, D)
// and the old window were deleted on 25 Nov 2026 once Tom kept this one.

// The task window's section icons (the shared set; the sub-theme arrow is the nearest one there)
const LAY_ICONS = {
    tags: 'tag', theme: 'palette', sub: 'arrow-right', priority: 'flag', dates: 'calendar',
    repeat: 'repeat', subtasks: 'checklist', link: 'link', notes: 'note',
};
function layIcon(k) {
    return uiIcon(LAY_ICONS[k]);
}

let layOrig = null;        // the modal body's own children, in their own order
let layThemeOrig = null;   // the theme block's rows (theme, sub-theme, tags)
let layOpen = new Set();   // sections the person has opened in this layout

function layBody() { return document.querySelector('#task-modal > .body'); }
function layBlock(k) {
    return k === 'theme'
        ? document.querySelector('#task-modal [data-block="theme"]')
        : document.querySelector(`#task-modal [data-section="${k}"]`);
}
function layShow(el, on) {
    if (!el) return;
    if (on) { el.style.display = ''; el.classList.remove('lay-hide'); }
    else el.classList.add('lay-hide');
}

// What each section currently holds, in a few words
function laySummary(k) {
    if (k === 'theme') {
        const names = modalThemeIds.map(id => getTheme(id)?.name).filter(Boolean);
        const tags = modalTagIds.map(id => getTag(id)?.name).filter(Boolean);
        return [names.length ? names.join(', ') + (modalSubTheme ? ' \u203a ' + modalSubTheme : '') : '', ...tags].filter(Boolean).join(' \u00b7 ');
    }
    if (k === 'tags') return modalTagIds.map(id => getTag(id)?.name).filter(Boolean).join(', ');
    if (k === 'priority') {
        const p = PRIORITY_LEVELS.find(l => l.value === modalPriority);
        const bits = [];
        if (modalPriority) bits.push(p ? p.label : modalPriority);
        if (modalSize && modalSize !== 'xs') bits.push(modalSize.toUpperCase());
        return bits.join(' \u00b7 ');
    }
    if (k === 'dates') {
        const on = document.getElementById('task-do').value, by = document.getElementById('task-due').value;
        return [on && 'On ' + formatDateShort(on), by && 'By ' + formatDateShort(by)].filter(Boolean).join(' \u00b7 ');
    }
    if (k === 'repeat') {
        const r = getRecurringFromModal();
        if (!r) return '';
        const every = r.interval > 1 ? 'Every ' + r.interval + ' ' : '';
        const base = r.type === 'daily' ? (every ? every + 'days' : 'Daily')
            : r.type === 'weekly' ? (every ? every + 'weeks' : 'Weekly') + ' on ' + ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'][r.dayOfWeek ?? 1]
            : (every ? every + 'months' : 'Monthly');
        return base + (r.onToday ? ' \u00b7 on Today' : '');
    }
    if (k === 'subtasks') {
        if (!modalSubtasks.length) return '';
        return modalSubtasks.filter(st => st.done).length + '/' + modalSubtasks.length;
    }
    if (k === 'link') { const u = normaliseUrl(document.getElementById('task-url').value); return u ? urlHost(u) : ''; }
    if (k === 'notes') { const n = document.getElementById('task-notes').value.trim(); return n ? (n.length > 32 ? n.slice(0, 32) + '\u2026' : n) : ''; }
    return '';
}

// Layout E's sections: [key, heading, the node it folds]
function laySecParts() {
    return [
        ['theme', 'Theme', document.querySelector('#task-modal [data-block="theme"] > .field:first-child') || document.querySelector('#task-modal .lay-sec[data-key="theme"] > .lay-sec-body')],
        ['sub', 'Sub-theme', document.getElementById('subtheme-field')],
        ['tags', 'Tags', document.getElementById('tags-field')],
        ['priority', 'Priority', layBlock('priority')],
        ['dates', 'Dates', layBlock('dates')],
        ['repeat', 'Repeat', layBlock('repeat')],
        ['subtasks', 'Sub-tasks', layBlock('subtasks')],
        ['link', 'Link', layBlock('link')],
        ['notes', 'Notes', layBlock('notes')],
    ];
}
function laySecSummary(k) {
    if (k === 'theme') return modalThemeIds.map(id => getTheme(id)?.name).filter(Boolean).join(', ');
    if (k === 'sub') return modalSubTheme || '';
    return laySummary(k);
}

function layGen(tag, cls, html) {
    const el = document.createElement(tag);
    el.className = 'lay-gen ' + (cls || '');
    if (html != null) el.innerHTML = html;
    if (tag === 'button') el.type = 'button';
    return el;
}

// Themes you use most come first, so the usual one is one tap away
function layThemeOrder() {
    const count = {};
    const since = addDays(todayStr(), -90);
    state.tasks.forEach(t => {
        if ((t.createdDate || '') < since) return;
        taskThemeIds(t).forEach(id => { count[id] = (count[id] || 0) + 1; });
    });
    const picker = document.getElementById('theme-picker');
    const btns = [...picker.children];
    const add = btns.find(b => !b.dataset.themeId);
    btns.filter(b => b.dataset.themeId)
        .sort((a, b) => (modalThemeIds.includes(b.dataset.themeId) - modalThemeIds.includes(a.dataset.themeId))
            || ((count[b.dataset.themeId] || 0) - (count[a.dataset.themeId] || 0)))
        .forEach(b => picker.appendChild(b));
    if (add) picker.appendChild(add);
}

function restoreTaskLayout() {
    const modal = document.getElementById('task-modal');
    const body = layBody();
    if (!layOrig) layOrig = [...body.children];
    // E moves the rows out of the theme block too, so put those back first
    const themeBlock = modal.querySelector('[data-block="theme"]');
    if (!layThemeOrig) layThemeOrig = [...themeBlock.children];
    layThemeOrig.forEach(el => themeBlock.appendChild(el));
    layOrig.forEach(el => body.appendChild(el));
    modal.querySelectorAll('.lay-gen').forEach(el => el.remove());
    modal.querySelectorAll('.lay-hide').forEach(el => el.classList.remove('lay-hide'));
    modal.querySelectorAll('.lay-sec-body').forEach(el => el.classList.remove('lay-sec-body'));
    modal.classList.remove('lay-e');
}

function applyTaskLayout() {
    restoreTaskLayout();
    const modal = document.getElementById('task-modal');
    const title = layBody().firstElementChild;
    modal.classList.add('lay-e');
    layShow(document.getElementById('task-more'), false);
    layOpen = new Set();
    // A new task opens Theme and Sub-theme; tags start folded (Tom: "tags
    // collapsed by default"). An edited task opens whatever holds something.
    if (!editingTaskId) ['theme', 'sub'].forEach(k => layOpen.add(k));
    else {
        ['theme', 'sub', 'tags'].forEach(k => { if (laySecSummary(k)) layOpen.add(k); });
        ['priority', 'dates', 'repeat', 'subtasks', 'link', 'notes'].forEach(k => { if (laySummary(k)) layOpen.add(k); });
    }
    if (layOpen.has('notes')) setNotesOpen(true);
    let after = title;
    laySecParts().forEach(([k, label, el]) => {
        const sec = layGen('section', 'lay-sec');
        sec.dataset.key = k;
        if (k === 'sub') sec.classList.add('lay-sec-sub');
        const head = layGen('button', 'ui-row lay-prop lay-sec-h', `<span class="lay-ico">${layIcon(k)}</span><span class="main"><span>${label}</span><span class="sub"></span></span>`);
        head.setAttribute('aria-expanded', 'false');
        head.addEventListener('click', () => {
            if (layOpen.has(k)) layOpen.delete(k); else { layOpen.add(k); if (k === 'notes') setNotesOpen(true); }
            refreshTaskLayout();
        });
        sec.appendChild(head);
        el.classList.add('lay-sec-body');
        sec.appendChild(el);
        after.after(sec);
        after = sec;
    });
    refreshTaskLayout();
}

function refreshTaskLayout() {
    const modal = document.getElementById('task-modal');
    if (!modal.classList.contains('lay-e')) return;
    laySecParts().forEach(([k, , el]) => {
        const sec = el.closest('.lay-sec');
        if (!sec) return;
        const open = layOpen.has(k);
        const head = sec.querySelector('.lay-sec-h');
        head.querySelector('.sub').textContent = laySecSummary(k) || (['theme', 'sub', 'tags', 'priority'].includes(k) ? 'Choose' : 'Add');
        head.classList.toggle('open', open);
        head.setAttribute('aria-expanded', open ? 'true' : 'false');
        el.style.display = '';
        layShow(el, open);
    });
    // No theme yet means no sub-themes to show
    const sub = modal.querySelector('.lay-sec-sub');
    if (sub) layShow(sub, modalThemeIds.length > 0);
}


function closeTaskModal() {
    closeSheet('task-modal');
    editingTaskId = null;
    // If we came here from the review modal, return to it to keep triaging
    if (reopenReviewAfterTask) {
        reopenReviewAfterTask = false;
        if (reviewQueue().length) openReviewModal();
    }
}

const TASK_SECTIONS = [
    ['priority', 'Priority'], ['dates', 'Dates'],
    ['repeat', 'Repeat'], ['subtasks', 'Sub-tasks'], ['link', 'Link'], ['notes', 'Notes'],
];

// Progressive disclosure: the title and themes are always there; every other
// section waits behind a "+" pill until it's wanted (or already has a value).
function renderTaskSections() {
    document.querySelectorAll('#task-modal [data-section]').forEach(el => {
        el.style.display = modalOpenSections.has(el.dataset.section) ? '' : 'none';
    });
    const bar = document.getElementById('task-more');
    bar.innerHTML = '';
    TASK_SECTIONS.forEach(([key, label]) => {
        if (modalOpenSections.has(key)) return;
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'ui-chip';
        b.innerHTML = uiIcon('plus');
        b.append(label);
        b.addEventListener('click', () => openTaskSection(key));
        bar.appendChild(b);
    });
    bar.style.display = bar.childNodes.length ? '' : 'none';
}

function openTaskSection(key) {
    modalOpenSections.add(key);
    if (key === 'repeat') {
        document.getElementById('task-recurring-toggle').checked = true;
        document.getElementById('recurring-config').style.display = '';
    }
    if (key === 'notes') setNotesOpen(true);
    renderTaskSections();
    const focus = { notes: 'task-notes', subtasks: 'subtask-new-name', link: 'task-url' }[key];
    if (focus) document.getElementById(focus).focus({ preventScroll: true });
}

function renderTagPicker() {
    const container = document.getElementById('tag-picker');
    container.innerHTML = '';
    const cats = allTagCategories().filter(c => (c.tags || []).length);
    if (!cats.length) {
        container.innerHTML = '<p class="ui-hint">No tags yet</p>';
        return;
    }
    // Tom (11 Nov 2026): no folded menus — every category is one line that
    // scrolls sideways, with its name at the start. Usually it's one tag per
    // category, so a tap picks that tag and drops the category's other one;
    // tapping the chosen tag clears it.
    cats.forEach(cat => {
        const row = document.createElement('div');
        row.className = 'tag-pick-row';
        const name = document.createElement('span');
        name.className = 'tag-pick-name';
        name.textContent = cat.name;
        row.appendChild(name);
        const chips = document.createElement('div');
        chips.className = 'ui-chips scroll tag-pick-chips';
        const ids = new Set(cat.tags.map(t => t.id));
        // Chosen first, so it's visible without scrolling
        [...cat.tags].sort((a, b) => (modalTagIds.includes(b.id) - modalTagIds.includes(a.id)) || a.name.localeCompare(b.name))
            .forEach(tag => {
                const on = modalTagIds.includes(tag.id);
                const btn = tintChip(chipBtn(tag.name, on), cat.color);
                btn.addEventListener('click', () => {
                    const keep = modalTagIds.filter(id => !ids.has(id));
                    modalTagIds = on ? keep : [...keep, tag.id];
                    const x = chips.scrollLeft;
                    renderTagPicker();
                    const fresh = container.querySelectorAll('.tag-pick-chips')[[...cats].indexOf(cat)];
                    if (fresh && !on) fresh.scrollLeft = 0; else if (fresh) fresh.scrollLeft = x;
                });
                chips.appendChild(btn);
            });
        row.appendChild(chips);
        container.appendChild(row);
    });
}

// ---- Sub-task editor ----

const CARD_OUT_SVG = uiIcon('external-link', { cls: 'sm' });

function renderSubtaskEditor() {
    const list = document.getElementById('subtask-list');
    list.innerHTML = '';
    modalSubtasks.forEach((st, idx) => {
        const row = document.createElement('div');
        row.className = 'subtask-row' + (st.done ? ' done' : '');

        const check = document.createElement('input');
        check.type = 'checkbox';
        check.className = 'list-check subtask-check';
        check.checked = !!st.done;
        check.setAttribute('aria-label', 'Done');
        check.addEventListener('change', () => {
            modalSubtasks[idx].done = check.checked;
            renderSubtaskEditor();
        });
        row.appendChild(tickZone(check));

        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'ui-input subtask-input';
        input.setAttribute('data-no-clear', '');   // the row already has its own ×
        input.value = st.title;
        input.addEventListener('input', () => { modalSubtasks[idx].title = input.value; });
        // Enter moves on to a new step rather than saving the whole task
        input.addEventListener('keydown', e => {
            if (e.key === 'Enter') { e.preventDefault(); document.getElementById('subtask-new-name').focus(); }
        });
        row.appendChild(input);

        // Split this step out onto the board as its own card. Only on a task
        // that already exists — a new one has nothing to link the card back to.
        const card = subtaskCard(st);
        if (card || editingTaskId) {
            const out = document.createElement('button');
            out.type = 'button';
            out.className = 'ui-btn quiet icon small subtask-card' + (card ? ' linked' : '');
            out.innerHTML = CARD_OUT_SVG;
            if (card) {
                const col = KANBAN_COLS.find(c => c.id === card.kanbanColumn);
                out.title = 'On the board' + (col ? ' · ' + col.name : '');
                out.disabled = true;
            } else {
                out.title = 'To board';
                out.addEventListener('click', () => {
                    const t = modalSubtasks[idx];
                    if (!t.title.trim()) { input.focus(); return; }
                    const parent = state.tasks.find(x => x.id === editingTaskId);
                    if (!parent) return;
                    if (!(parent.subtasks || []).some(x => x.id === t.id)) {
                        parent.subtasks = [...(parent.subtasks || []), { id: t.id, title: t.title.trim(), done: !!t.done }];
                    }
                    const made = splitSubtaskToCard(parent.id, t.id, t.title);
                    if (made) t.cardId = made.id;
                    renderSubtaskEditor();
                });
            }
            row.appendChild(out);
        }

        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'ui-btn quiet icon small subtask-del';
        del.innerHTML = uiIcon('x');
        del.title = 'Remove';
        del.setAttribute('aria-label', 'Remove');
        del.addEventListener('click', () => { modalSubtasks.splice(idx, 1); renderSubtaskEditor(); });
        row.appendChild(del);

        list.appendChild(row);
    });

    const bar = document.getElementById('subtask-progress');
    if (modalSubtasks.length) {
        const done = modalSubtasks.filter(st => st.done).length;
        const pct = Math.round((done / modalSubtasks.length) * 100);
        bar.style.display = '';
        bar.innerHTML = `<span class="subtask-progress-bar"><span style="--pct:${pct}%"></span></span><span class="ui-hint">${done}/${modalSubtasks.length} &middot; ${pct}%</span>`;
    } else {
        bar.style.display = 'none';
    }
}

function addSubtaskFromInput() {
    const input = document.getElementById('subtask-new-name');
    const title = input.value.trim();
    if (!title) return;
    modalSubtasks.push({ id: genId(), title, done: false });
    input.value = '';
    renderSubtaskEditor();
    input.focus();
}

function renderThemePicker() {
    const container = document.getElementById('theme-picker');
    container.innerHTML = '';
    renderAreaPicker();
    // Only this side's themes (plus any already chosen), so the row is shorter
    [...state.themes].filter(th => themeFocus(th) === modalArea || modalThemeIds.includes(th.id))
        .sort((a,b) => a.name.localeCompare(b.name)).forEach(theme => {
        const btn = tintChip(chipBtn(theme.name, modalThemeIds.includes(theme.id)), theme.color);
        if (theme.hidden) { btn.insertAdjacentHTML('beforeend', uiIcon('eye-off', { label: 'Hidden' })); }
        btn.dataset.themeId = theme.id;
        btn.addEventListener('click', () => {
            // Each chip is an independent toggle, so Work + Jim is just two taps
            const i = modalThemeIds.indexOf(theme.id);
            if (i === -1) { modalThemeIds.push(theme.id); setModalArea(themeFocus(theme), true); }
            else modalThemeIds.splice(i, 1);
            renderThemePicker();
            updateSubThemeSelect();
        });
        container.appendChild(btn);
    });
    const add = document.createElement('button');
    add.type = 'button';
    add.className = 'ui-chip';
    add.innerHTML = uiIcon('plus') + 'New theme';
    add.title = 'New theme';
    add.addEventListener('click', () => openThemeModal(null, { fromTask: true }));
    container.appendChild(add);
    // One line, chosen first then the ones used most, so the usual theme is
    // in view without scrolling
    layThemeOrder();
}

function renderAreaPicker() {
    document.querySelectorAll('#area-picker [data-area]').forEach(b =>
        b.setAttribute('aria-pressed', b.dataset.area === modalArea ? 'true' : 'false'));
}
// keepThemes: a theme was just picked, so it already matches
function setModalArea(area, keepThemes) {
    modalArea = area;
    try { localStorage.setItem('lk-last-area', area); } catch {}
    if (!keepThemes) {
        // Flipping side drops the other side's themes, and their sub-theme
        const before = modalThemeIds.length;
        modalThemeIds = modalThemeIds.filter(id => { const th = getTheme(id); return th && themeFocus(th) === area; });
        if (modalThemeIds.length !== before) { renderThemePicker(); updateSubThemeSelect(); return; }
    }
    renderThemePicker();
}

function renderPriorityPicker() {
    const container = document.getElementById('priority-picker');
    container.innerHTML = '';
    PRIORITY_LEVELS.forEach(lv => {
        const btn = document.createElement('button');
        btn.type = 'button';
        // The level's own colour is its --accent (styles.css), so pressed paints in it
        btn.className = 'ui-chip' + (lv.value ? ' prio-' + lv.value : '');
        btn.setAttribute('aria-pressed', modalPriority === lv.value ? 'true' : 'false');
        btn.dataset.value = lv.value;
        btn.textContent = lv.label;
        btn.addEventListener('click', () => { modalPriority = lv.value; renderPriorityPicker(); });
        container.appendChild(btn);
    });
}

function renderSizePicker() {
    document.querySelectorAll('#size-picker .size-btn').forEach(btn => {
        btn.setAttribute('aria-pressed', btn.dataset.value === modalSize ? 'true' : 'false');
    });
}

// Notes start collapsed behind a button so the modal stays short; they open
// automatically when the task already has some.
function setNotesOpen(open) {
    document.getElementById('task-notes').style.display = open ? '' : 'none';
    document.getElementById('task-notes-add').style.display = open ? 'none' : '';
}

// The countdown option only makes sense once a "do by" date is set
function updateCountdownRow() {
    const has = !!document.getElementById('task-due').value;
    document.getElementById('countdown-row').style.display = has ? '' : 'none';
    if (!has) document.getElementById('task-countdown').checked = false;
}

function renderRecurTypeBtns() {
    document.querySelectorAll('.recur-btn').forEach(btn => {
        btn.setAttribute('aria-pressed', btn.dataset.type === modalRecurType ? 'true' : 'false');
    });
}

function renderRecurOpts() {
    document.getElementById('recur-daily').style.display  = modalRecurType === 'daily'   ? '' : 'none';
    document.getElementById('recur-weekly').style.display = modalRecurType === 'weekly'  ? '' : 'none';
    document.getElementById('recur-monthly').style.display= modalRecurType === 'monthly' ? '' : 'none';
}

function renderDowPicker() {
    document.querySelectorAll('.dow-btn').forEach(btn => {
        btn.setAttribute('aria-pressed', modalRecurDow.has(parseInt(btn.dataset.day)) ? 'true' : 'false');
    });
}

function updateSubThemeSelect() {
    const sel = document.getElementById('task-subtheme');
    const themes = modalThemeIds.map(getTheme).filter(Boolean);
    sel.innerHTML = '<option value="">None</option>';
    const addOpt = (host, name) => {
        const opt = document.createElement('option');
        opt.value = name; opt.textContent = name;
        host.appendChild(opt);
    };
    const withSubs = themes.filter(t => (t.subThemes || []).length);
    if (withSubs.length === 1) {
        [...withSubs[0].subThemes].sort((a,b) => a.localeCompare(b)).forEach(n => addOpt(sel, n));
    } else {
        // Several themes in play: label each theme's sub-themes so identical
        // names (two "Maintenance"es) stay tellable apart
        withSubs.forEach(t => {
            const g = document.createElement('optgroup');
            g.label = t.name;
            [...t.subThemes].sort((a,b) => a.localeCompare(b)).forEach(n => addOpt(g, n));
            sel.appendChild(g);
        });
    }
    // The row is worth its space as soon as there's a theme to hang one off
    document.getElementById('subtheme-field').style.display = themes.length ? '' : 'none';
    // Drop a selection whose theme has just been untoggled
    if (modalSubTheme && !withSubs.some(t => (t.subThemes||[]).includes(modalSubTheme))) modalSubTheme = '';
    sel.value = modalSubTheme;
    if (!themes.length) hideNewSubTheme();
    renderSubThemeChips(withSubs);
}

// Sub-themes as one row of chips instead of a dropdown: one tap to pick,
// tap again to clear. Several themes chosen: each chip says whose it is.
function renderSubThemeChips(withSubs) {
    const host = document.getElementById('subtheme-chips');
    host.innerHTML = '';
    const many = withSubs.length > 1;
    withSubs.forEach(t => {
        [...t.subThemes].sort((a, b) => (b === modalSubTheme) - (a === modalSubTheme) || a.localeCompare(b)).forEach(n => {
            const on = modalSubTheme === n;
            const btn = tintChip(chipBtn((many ? t.name + ' \u203a ' : '') + n, on), t.color);
            btn.addEventListener('click', () => {
                modalSubTheme = on ? '' : n;
                updateSubThemeSelect();
            });
            host.appendChild(btn);
        });
    });
    const add = document.createElement('button');
    add.type = 'button';
    add.className = 'ui-chip';
    add.innerHTML = uiIcon('plus') + 'New';
    add.addEventListener('click', showNewSubTheme);
    host.appendChild(add);
}

// Which theme a brand-new sub-theme should be filed under: unambiguous with
// one theme selected, otherwise the user picks.
function newSubThemeTargets() { return modalThemeIds.map(getTheme).filter(Boolean); }

function showNewSubTheme() {
    const targets = newSubThemeTargets();
    if (!targets.length) return;
    const picker = document.getElementById('subtheme-new-theme');
    picker.innerHTML = '';
    targets.forEach(t => {
        const opt = document.createElement('option');
        opt.value = t.id; opt.textContent = t.name;
        picker.appendChild(opt);
    });
    picker.style.display = targets.length > 1 ? '' : 'none';
    document.getElementById('subtheme-new').style.display = '';
    const input = document.getElementById('subtheme-new-name');
    input.value = '';
    input.focus();
}

function hideNewSubTheme() {
    document.getElementById('subtheme-new').style.display = 'none';
    document.getElementById('subtheme-new-name').value = '';
}

function saveNewSubTheme() {
    const name = document.getElementById('subtheme-new-name').value.trim();
    const targets = newSubThemeTargets();
    if (!name || !targets.length) return;
    const theme = targets.length > 1
        ? (getTheme(document.getElementById('subtheme-new-theme').value) || targets[0])
        : targets[0];
    if (!theme.subThemes) theme.subThemes = [];
    if (!theme.subThemes.some(s => s.toLowerCase() === name.toLowerCase())) theme.subThemes.push(name);
    state.themesUpdatedAt = Date.now();
    saveState();
    modalSubTheme = theme.subThemes.find(s => s.toLowerCase() === name.toLowerCase()) || name;
    hideNewSubTheme();
    updateSubThemeSelect();
    if (currentView === 'admin') renderAdmin();
}

function getRecurringFromModal() {
    const rec = baseRecurringFromModal();
    if (!rec) return null;
    // Whether each occurrence lands on Today on its date (rather than in the
    // Backlog), and what happens if it isn't done that day
    rec.onToday = document.getElementById('recur-on-today').checked;
    if (rec.onToday) rec.missed = document.querySelector('input[name="recur-missed"]:checked')?.value === 'skip' ? 'skip' : 'carry';
    return rec;
}

function setRecurTodayFields(rec) {
    document.getElementById('recur-on-today').checked = !!(rec && rec.onToday);
    const skip = !!(rec && rec.missed === 'skip');
    document.querySelectorAll('input[name="recur-missed"]').forEach(r => { r.checked = r.value === (skip ? 'skip' : 'carry'); });
    syncRecurMissed();
}
function syncRecurMissed() {
    document.getElementById('recur-missed-row').style.display = document.getElementById('recur-on-today').checked ? '' : 'none';
}

function baseRecurringFromModal() {
    if (!document.getElementById('task-recurring-toggle').checked) return null;
    const type = modalRecurType;
    if (type === 'daily') {
        return { type:'daily', interval: parseInt(document.getElementById('recur-daily-interval').value)||1 };
    }
    if (type === 'weekly') {
        const dow = modalRecurDow.size ? [...modalRecurDow][0] : 1;
        return { type:'weekly', interval: parseInt(document.getElementById('recur-weekly-interval').value)||1, dayOfWeek: dow };
    }
    if (type === 'monthly') {
        const mode = document.querySelector('input[name="monthly-mode"]:checked')?.value || 'date';
        const interval = parseInt(document.getElementById('recur-monthly-interval').value) || 1;
        if (mode === 'date') {
            return { type:'monthly', interval, monthlyMode:'date', dayOfMonth: parseInt(document.getElementById('recur-monthly-day').value)||1 };
        } else {
            return { type:'monthly', interval, monthlyMode:'weekday', weekOfMonth: parseInt(document.getElementById('recur-monthly-week').value)||1, dayOfWeek: Number(document.getElementById('recur-monthly-dow').value || 1) };   // '0' is Sunday
        }
    }
    return null;
}

function saveTaskModal() {
    const multiMode = !editingTaskId && document.getElementById('task-multi-toggle').checked;
    const addToKanban = document.getElementById('task-add-to-kanban').checked;
    const shared = withThemeIds({
        tags: [...modalTagIds],
        subtasks: modalSubtasks.filter(st => st.title.trim()).map(st => ({...st, title: st.title.trim()})),
        subTheme: modalSubTheme,
        priority: modalPriority,
        size: modalSize,
        dueDate: document.getElementById('task-due').value,
        countdown: document.getElementById('task-countdown').checked,
        doDate: document.getElementById('task-do').value,
        notes: document.getElementById('task-notes').value.trim(),
        url: normaliseUrl(document.getElementById('task-url').value),
        area: modalArea,
        recurring: getRecurringFromModal(),
    }, modalThemeIds);

    if (multiMode) {
        const titles = document.getElementById('task-title-multi').value
            .split('\n').map(s => s.trim()).filter(Boolean);
        if (!titles.length) { document.getElementById('task-title-multi').focus(); return; }
        titles.forEach(title => addTask(withPlanDay({
            ...shared, title,
            kanbanColumn: addToKanban ? (modalKanbanCol || defaultBacklogCol(modalThemeIds)) : null,
        })));
        checkAutoKanban();
        closeTaskModal();
        return;
    }

    const title = document.getElementById('task-title').value.trim();
    if (!title) { document.getElementById('task-title').focus(); return; }
    const existingKanbanCol = editingTaskId
        ? (state.tasks.find(t => t.id === editingTaskId)?.kanbanColumn || null)
        : null;
    const data = {
        ...shared, title,
        // A task already on the board keeps the column it's in: editing one
        // (to add a theme, say) must not tip it back into the backlog.
        kanbanColumn: addToKanban
            ? (existingKanbanCol || modalKanbanCol || defaultBacklogCol(modalThemeIds))
            : (existingKanbanCol || null),
    };
    // Tom (11 Nov 2026): "I set a task to do on date and set tomorrow… it
    // isn't on tomorrow's list". "Do on" now plans the task onto that day of
    // Today (Live, planDay); clearing it on a Live task sends it back to Ready.
    const doOn = data.doDate;
    const before = editingTaskId ? state.tasks.find(t => t.id === editingTaskId) : null;
    // Only a changed date moves an existing task, so editing something that
    // was sent back to the backlog doesn't drag it onto Today again.
    const doChanged = !before || doOn !== (document.getElementById('task-do').dataset.orig || '');
    if (!data.recurring && doChanged && (!before || before.status === 'active')) {
        if (doOn) {
            const day = doOn < todayStr() ? todayStr() : doOn;
            data.kanbanColumn = 'live';
            if (!before || before.planDay !== day || before.kanbanColumn !== 'live') {
                data.planDay = day;
                data.planOrder = nextPlanOrder(planTasks(day).filter(t => t.id !== editingTaskId));
                data.carriedFrom = null;
            }
            data.autoKanbaned = true;
        } else if (before && before.kanbanColumn === 'live' && before.planDay) {
            data.planDay = null;
            data.carriedFrom = null;
        }
    }
    if (editingTaskId) {
        // Re-arm auto-kanban if the dates changed
        const existing = state.tasks.find(t=>t.id===editingTaskId);
        if (!doOn && existing && (existing.doDate !== data.doDate || existing.dueDate !== data.dueDate)) {
            data.autoKanbaned = false;
        }
        if (data.recurring && existing && !existing.recurRoot) data.recurRoot = editingTaskId;
        updateTask(editingTaskId, data);
        applyStepsToCards(data.subtasks);
    } else if (data.recurring) {
        // New recurring task: schedule its first occurrence so it appears on
        // the board on its recurrence date (e.g. the coming 7th), rather than
        // sitting in the list from now
        const root = genId();
        const first = addToKanban ? todayStr() : nextOccurrenceOnOrAfter(data.recurring, todayStr());
        scheduleOccurrence({ ...data, recurRoot: root }, first, 1);
        saveState();
    } else {
        addTask(withPlanDay(data));
    }
    checkAutoKanban();
    checkRecurring();
    render();
    closeTaskModal();
}

// Ticking or renaming a split-out step in the parent's checklist does the
// same to its card, so the two never disagree.
function applyStepsToCards(steps) {
    (steps || []).forEach(st => {
        const card = subtaskCard(st);
        if (!card) return;
        if (st.title && card.title !== st.title) { card.title = st.title; card.updatedAt = Date.now(); }
        if (!!st.done !== (card.status === 'complete')) completeTask(card.id);
    });
    saveState();
}

// A new task made from Today lands on the day that was showing (if it's Live)
function withPlanDay(data) {
    if (!modalPlanDay || data.kanbanColumn !== 'live' || data.planDay) return data;
    return { ...data, planDay: modalPlanDay, planOrder: nextPlanOrder(planTasks(modalPlanDay)) };
}

// ============ THEME MODAL ============

function openThemeModal(themeId, opts) {
    editingThemeId = themeId;
    themeModalFromTask = !!(opts && opts.fromTask);
    const modal = document.getElementById('theme-edit-modal');
    document.getElementById('theme-edit-title').textContent = themeId ? 'Edit theme' : 'Add theme';
    document.getElementById('theme-edit-delete').style.display = themeId ? '' : 'none';
    if (themeId) {
        const theme = getTheme(themeId);
        document.getElementById('theme-edit-name').value = theme.name;
        setSwatchColor('theme-edit', theme.color);
        document.getElementById('theme-edit-subthemes').value = (theme.subThemes||[]).join('\n');
        document.getElementById('theme-edit-hidden').checked = !!theme.hidden;
        document.getElementById('theme-edit-hide-weekend').checked = !!theme.hideWeekend;
        modalThemeFocus = themeFocus(theme);
    } else {
        document.getElementById('theme-edit-name').value = '';
        setSwatchColor('theme-edit', '#007AFF');
        document.getElementById('theme-edit-subthemes').value = '';
        document.getElementById('theme-edit-hidden').checked = false;
        document.getElementById('theme-edit-hide-weekend').checked = false;
        // Made from the task window: the side the task is on
        modalThemeFocus = themeModalFromTask ? modalArea : 'home';
    }
    renderThemeFocusPicker();
    if (!modal.open) modal.showModal();
}

function renderThemeFocusPicker() {
    document.querySelectorAll('#theme-focus-picker .group-btn').forEach(b => {
        b.setAttribute('aria-pressed', b.dataset.value === modalThemeFocus ? 'true' : 'false');
    });
}

function closeThemeModal() {
    closeSheet('theme-edit-modal');
    editingThemeId = null;
    themeModalFromTask = false;
}

function saveThemeModal() {
    const name = document.getElementById('theme-edit-name').value.trim();
    if (!name) return;
    const color = document.getElementById('theme-edit-color').value;
    const subThemes = document.getElementById('theme-edit-subthemes').value.split('\n').map(s=>s.trim()).filter(Boolean);
    const hidden = document.getElementById('theme-edit-hidden').checked;
    const hideWeekend = document.getElementById('theme-edit-hide-weekend').checked;
    let savedId = editingThemeId;
    if (editingThemeId) {
        const theme = getTheme(editingThemeId);
        if (theme) { theme.name = name; theme.color = color; theme.subThemes = subThemes; theme.hidden = hidden; theme.hideWeekend = hideWeekend; theme.focus = modalThemeFocus; delete theme.recovered; }   // saved by hand, so a rebuilt theme no longer needs its dashed mark
    } else {
        savedId = name.toLowerCase().replace(/\s+/g,'-').replace(/[^a-z0-9-]/g,'') + '-' + genId().slice(0,4);
        state.themes.push({ id: savedId, name, color, subThemes, hidden, hideWeekend, focus: modalThemeFocus });
    }
    state.themesUpdatedAt = Date.now();
    saveState();
    renderAdmin();
    // Opened from a task: hand the new theme straight back to it, selected,
    // rather than making the user find it again.
    const backToTask = themeModalFromTask;
    closeThemeModal();
    if (backToTask) {
        if (savedId && !modalThemeIds.includes(savedId)) modalThemeIds.push(savedId);
        if (savedId) { const th = getTheme(savedId); if (th) modalArea = themeFocus(th); }
        renderThemePicker();
        updateSubThemeSelect();
        return;
    }
    render();
}

async function deleteTheme() {
    if (!editingThemeId) return;
    const count = state.tasks.filter(t => taskThemeIds(t).includes(editingThemeId)).length;
    const th = state.themes.find(t => t.id === editingThemeId);
    if (count && !await uiConfirm({ title: `Delete the theme "${th ? th.name : ''}"?`, body: `${count} task${count === 1 ? '' : 's'} use it. They stay, with everything else on them. Recently deleted can't bring a theme back.`, ok: 'Delete theme' })) return;
    state.themes = state.themes.filter(t => t.id !== editingThemeId);
    state.themesUpdatedAt = Date.now();
    saveState();
    renderAdmin();
    closeThemeModal();
}

// ============ CONTEXT MENU ============

// The ⋯ menu is the shared .ui-menu popover (#context-menu, one for every
// task). Each ⋯ button is its popovertarget, so the browser opens it under that
// button, closes it on an outside tap or Escape, and never scrolls the page.
// The click listener runs before the browser toggles it: it picks the task and
// the rows, and closes the menu if it is open under another task's ⋯ so this
// tap reopens it here instead of just shutting it.
function menuButtonFor(btn, taskId) {
    btn.setAttribute('popovertarget', 'context-menu');
    btn.setAttribute('aria-haspopup', 'menu');
    btn.addEventListener('click', e => {
        e.stopPropagation();
        const menu = document.getElementById('context-menu');
        if (menu.matches(':popover-open') && ctxInvoker !== btn) menu.hidePopover();
        prepareContextMenu(btn, taskId);
    });
}

function prepareContextMenu(btn, taskId) {
    ctxTaskId = taskId;
    ctxInvoker = btn;
    const task = state.tasks.find(t => t.id === taskId);
    const menu = document.getElementById('context-menu');
    const show = (action, on) => { menu.querySelector(`[data-action="${action}"]`).hidden = !on; };
    const offBoard = !task.kanbanColumn && task.offKanban;
    show('to-kanban', !task.kanbanColumn);
    show('move-to', !!task.kanbanColumn);
    show('from-kanban', !!task.kanbanColumn);
    show('to-list', !task.kanbanColumn && offBoard);
    const parked = inNotes(task);
    show('to-notes', !parked);
    show('from-notes', parked);
    show('snooze', !isSnoozed(task));
    show('unsnooze', isSnoozed(task));
    show('plan-today', task.status === 'active' && !(task.kanbanColumn === 'live' && task.planDay === todayStr()));
    show('spotlight', !task.spotlight);
    show('unspotlight', !!task.spotlight);
}

function hideContextMenu() {
    const menu = document.getElementById('context-menu');
    if (menu.matches(':popover-open')) menu.hidePopover();
    ctxTaskId = null;
    ctxInvoker = null;
}

function snoozeTask(id, until) {
    updateTask(id, { snoozedUntil: until, kanbanColumn: null, reviewed: true });
}

function applySnooze(until) {
    (snoozeTargetIds || []).forEach(id => snoozeTask(id, until));
    // If this was a bulk snooze, exit bulk mode afterwards
    if (snoozeFromBulk) {
        bulkMode = false; selectedIds.clear();
        document.getElementById('bulk-select-btn').textContent = 'Select';
        document.getElementById('bulk-action-bar').style.display = 'none';
    }
    closeSnoozeModal();
    renderLists();
}

function closeSnoozeModal() {
    closeSheet('snooze-modal');
    snoozeTargetIds = null;
    snoozeFromBulk = false;
}

function openSnoozeModal(taskIds, fromBulk) {
    snoozeTargetIds = Array.isArray(taskIds) ? taskIds : [taskIds];
    snoozeFromBulk = !!fromBulk;
    if (!snoozeTargetIds.length) return;
    document.querySelector('#snooze-modal > header h2').textContent =
        snoozeTargetIds.length > 1 ? `Snooze ${snoozeTargetIds.length} tasks until…` : 'Snooze until…';
    const list = document.getElementById('snooze-options');
    list.innerHTML = '';
    const today = todayStr();
    [['Tomorrow', 1], ['3 days', 3], ['1 week', 7], ['2 weeks', 14], ['1 month', 30]].forEach(([label, days]) => {
        const until = addDays(today, days);
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'ui-row';
        btn.innerHTML = `<span class="main"><span>${label}</span></span><span class="ui-hint">${formatDateShort(until)}</span>`;
        btn.addEventListener('click', () => applySnooze(until));
        list.appendChild(btn);
    });
    document.getElementById('snooze-date').value = '';
    openSheet('snooze-modal');
}

function openMoveToModal(taskId) {
    const task = state.tasks.find(t => t.id === taskId);
    if (!task) return;
    const modal = document.getElementById('move-to-modal');
    const list = document.getElementById('move-to-list');
    list.innerHTML = '';
    boardColumns().forEach(col => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'ui-row';
        btn.innerHTML = '<span class="main"><span></span></span>';
        btn.querySelector('.main > span').textContent = col.name;
        if (task.kanbanColumn === col.id) {
            btn.disabled = true;
            btn.classList.add('no-chevron');
            btn.insertAdjacentHTML('beforeend', '<span class="ui-badge">Current</span>');
        }
        btn.addEventListener('click', () => {
            moveToColumn(taskId, col.id);
            modal.close();
            // On a phone the card leaves the column on screen, so say where it went
            showToast('Moved to ' + col.name);
        });
        list.appendChild(btn);
    });
    if (!modal.open) modal.showModal();
}

// ============ DATA ============

function exportData() {
    const blob = new Blob([JSON.stringify(state, null, 2)], {type:'application/json'});
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = 'life-kanban-' + todayStr() + '.json';
    a.click(); URL.revokeObjectURL(url);
}

// Restore from a backup: adds only what isn't here (see "RESTORE FROM A BACKUP").
// Pulls first so this device is current, then adds, saves and syncs straight away.
async function openRestoreBackup() {
    const [{ openRestore }, { restoreMissing }] = await Promise.all([
        import('./vendor/safety/bin-sheet.js'), import('./vendor/safety/bin.js')]);
    const y = window.scrollY;
    const added = await openRestore({
        read: async file => JSON.parse(await file.text()),
        plan: async backup => {
            if (syncEnabled) await pullFromCloud();
            return restorePlan(state, backup, restoreMissing);
        },
        names: { tasks: ['task', 'tasks'], archive: ['archived task', 'archived tasks'], themes: ['theme', 'themes'],
            tags: ['tag', 'tags'], notes: ['saved note', 'saved notes'] },
        apply: async plan => {
            applyRestore(state, plan, Date.now(), genId);
            migrateColumns(state.tasks);
            // Not an undo step: Undo only knows the board, and would tombstone what came back.
            undoing = true;
            try { saveState(); } finally { undoing = false; }
            clearTimeout(pushTimer);
            if (syncEnabled) { await pullFromCloud(); await pushToCloud(); }
            render();
            if (window.scrollY !== y) window.scrollTo(0, y);
            return { ok: true };
        },
    });
    return added;
}

// ============ SETTINGS ============

// Light/dark lives in the shared switch (vendor/chassis/theme.js), per device. Before 11 Nov 2026
// the app kept its own on/off in state.settings.theme; a device that had Dark on keeps it, once.
function applyTheme() {
    try {
        if (localStorage.getItem('lk-theme-moved')) return;
        localStorage.setItem('lk-theme-moved', '1');
        if (state.settings && state.settings.theme === 'dark' && window.theme && theme.get() === 'auto') theme.set('dark');
    } catch (e) {}
}

// Switch the main view. Admin has no tab (it opens from Settings), so on
// Admin no tab is highlighted.
// Themes, Tags, Archive and Data open from Settings as a page of their own; "‹ Settings"
// goes back to the page you were on with Settings open again (7 Dec 2026: there was no way back).
let viewBeforeAdmin = 'today';
function showView(view) {
    if (view === 'admin' && currentView !== 'admin') viewBeforeAdmin = currentView;
    currentView = view;
    document.querySelectorAll('.tab').forEach(t => t.setAttribute('aria-selected', t.dataset.view === view ? 'true' : 'false'));
    document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
    document.getElementById('view-' + view).classList.add('active');
    if (view === 'lists') markListsVisited();
    syncQuickAddVisibility();
    window.scrollTo(0, 0);   // a new page opens at the top
    render();
}

// ============ INIT ============

function init() {
    applyTheme();
    // autoArchive() runs after each sync merge and on the minute tick, not here:
    // before the first pull, local state may be stale.
    checkRecurring();
    checkAutoKanban();
    handleAddParam();

    document.getElementById('sync-status').addEventListener('click', syncNow);
    renderSyncStatus();

    // View tabs
    document.querySelectorAll('.tab').forEach(tab => {
        tab.addEventListener('click', () => showView(tab.dataset.view));
    });
    document.getElementById('admin-back').addEventListener('click', () => {
        showView(viewBeforeAdmin || 'today');
        document.getElementById('settings-btn').click();
    });
    // Admin has no tab of its own any more: it opens from Settings
    document.querySelectorAll('[data-admin-open]').forEach(btn => {
        btn.addEventListener('click', () => {
            currentAdminTab = btn.dataset.adminOpen;
            closeSheet('settings-modal');
            showView('admin');
        });
    });

    document.querySelectorAll('[data-trim-open]').forEach(btn => btn.addEventListener('click', openTrimArchive));

    // Admin tabs
    document.querySelectorAll('.admin-tab').forEach(tab => {
        tab.addEventListener('click', () => {
            currentAdminTab = tab.dataset.admin;
            renderAdmin();
        });
    });

    // FAB
    document.getElementById('fab').addEventListener('click', () => {
        // The Board's + puts the new task on the board (7 Dec 2026: it went to Lists, so
        // it seemed to vanish); Lists and Notes keep it off the board.
        if (currentView === 'board') { openTaskModal(null); document.getElementById('task-add-to-kanban').checked = true; return; }
        if (currentView !== 'today') return openTaskModal(null);
        openTaskModal(null, 'live');
        modalPlanDay = quickAddPlanTarget();
    });

    // Work / Home switch in the task window
    document.querySelectorAll('#area-picker [data-area]').forEach(b =>
        b.addEventListener('click', () => setModalArea(b.dataset.area)));

    document.getElementById('ready-close').addEventListener('click', closeReadySheet);
    document.getElementById('ready-modal').addEventListener('click', e => { if (e.target === e.currentTarget) closeReadySheet(); });

    // Quick add — a title and nothing else, left unreviewed so it surfaces in
    // the review queue rather than silently joining the list.
    const doQuickAdd = () => {
        const input = document.getElementById('quick-add-input');
        const title = input.value.trim();
        if (!title) { input.focus(); return; }
        const target = quickAddPlanTarget();
        if (target === undefined) {
            addTask({ title, reviewed: false, kanbanColumn: null });
        } else {
            addTask({ title, reviewed: true, kanbanColumn: 'live', planDay: target, area: todayFocusArea() || undefined,
                planOrder: nextPlanOrder(target ? planTasks(target) : readyTasks()) });
        }
        input.value = '';
        render();
        // A toast, not a note beside the button: the note squeezed the box to half
        // its width, and the new task is usually out of sight (bottom of the day,
        // or in Review), so say where it went (29 Nov 2026)
        showToast(target === undefined ? 'Added to Review' : 'Added to ' + longDay(target));
        input.focus();
    };
    document.getElementById('quick-add-btn').addEventListener('click', doQuickAdd);
    document.getElementById('quick-add-input').addEventListener('keydown', e => {
        if (e.key === 'Enter') { e.preventDefault(); doQuickAdd(); }
    });

    // Task modal
    document.getElementById('task-modal-save').addEventListener('click', saveTaskModal);
    document.getElementById('task-modal-cancel').addEventListener('click', closeTaskModal);
    document.getElementById('task-modal-close').addEventListener('click', closeTaskModal);
    document.getElementById('task-modal').addEventListener('click', e => { if(e.target===e.currentTarget) closeTaskModal(); });
    document.getElementById('task-modal-delete').addEventListener('click', () => {
        if (!editingTaskId) return;
        const id = editingTaskId;
        closeTaskModal();
        binTask(id);
    });
    document.getElementById('task-title').addEventListener('keydown', e => { if(e.key==='Enter') saveTaskModal(); });

    // Multi-add toggle: swap single title input for a multi-line textarea
    document.getElementById('task-multi-toggle').addEventListener('change', e => {
        const multi = e.target.checked;
        const single = document.getElementById('task-title');
        const area = document.getElementById('task-title-multi');
        document.getElementById('task-modal-title').textContent = multi ? 'New tasks' : 'New task';
        single.style.display = multi ? 'none' : '';
        area.style.display = multi ? '' : 'none';
        if (multi) { if (single.value.trim()) area.value = single.value.trim() + '\n'; area.focus(); }
        else { single.focus(); }
    });

    // Priority picker

    // Size picker
    document.querySelectorAll('#size-picker .size-btn').forEach(btn => {
        btn.addEventListener('click', () => { modalSize = btn.dataset.value; renderSizePicker(); });
    });

    // Recurring toggle
    document.getElementById('task-recurring-toggle').addEventListener('change', e => {
        document.getElementById('recurring-config').style.display = e.target.checked ? '' : 'none';
    });

    // "Do by" date drives whether the countdown option is offered
    document.getElementById('task-due').addEventListener('change', updateCountdownRow);
    document.getElementById('task-due').addEventListener('input', updateCountdownRow);

    document.getElementById('subtask-add-btn').addEventListener('click', addSubtaskFromInput);
    document.getElementById('task-url').addEventListener('input', syncUrlOpen);
    document.getElementById('recur-on-today').addEventListener('change', syncRecurMissed);
    document.getElementById('task-url').addEventListener('keydown', e => { if (e.key === 'Enter') e.preventDefault(); });
    document.getElementById('subtask-new-name').addEventListener('keydown', e => {
        if (e.key === 'Enter') { e.preventDefault(); addSubtaskFromInput(); }
    });

    // Sub-themes can be created here rather than over in Admin
    document.getElementById('subtheme-add-btn').addEventListener('click', showNewSubTheme);
    document.getElementById('subtheme-new-cancel').addEventListener('click', hideNewSubTheme);
    document.getElementById('subtheme-new-save').addEventListener('click', saveNewSubTheme);
    document.getElementById('subtheme-new-name').addEventListener('keydown', e => {
        if (e.key === 'Enter') { e.preventDefault(); saveNewSubTheme(); }
        if (e.key === 'Escape') { e.preventDefault(); hideNewSubTheme(); }
    });
    document.getElementById('task-subtheme').addEventListener('change', e => { modalSubTheme = e.target.value; });

    // Notes stay collapsed until asked for
    document.getElementById('task-notes-add').addEventListener('click', () => {
        setNotesOpen(true);
        document.getElementById('task-notes').focus();
    });

    // Recurring type
    document.querySelectorAll('.recur-btn').forEach(btn => {
        btn.addEventListener('click', () => { modalRecurType = btn.dataset.type; renderRecurTypeBtns(); renderRecurOpts(); });
    });

    // Day of week picker
    document.querySelectorAll('.dow-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            const day = parseInt(btn.dataset.day);
            if (modalRecurDow.has(day)) modalRecurDow.delete(day); else modalRecurDow.add(day);
            renderDowPicker();
        });
    });

    // Theme modal
    document.querySelectorAll('#theme-focus-picker .group-btn').forEach(btn => {
        btn.addEventListener('click', () => { modalThemeFocus = btn.dataset.value; renderThemeFocusPicker(); });
    });
    document.getElementById('theme-edit-save').addEventListener('click', saveThemeModal);
    document.getElementById('theme-edit-cancel').addEventListener('click', closeThemeModal);
    document.getElementById('theme-edit-close').addEventListener('click', closeThemeModal);
    document.getElementById('theme-edit-delete').addEventListener('click', deleteTheme);
    document.getElementById('theme-edit-modal').addEventListener('click', e => { if(e.target===e.currentTarget) closeThemeModal(); });

    // Tag category modal
    document.getElementById('tagcat-save').addEventListener('click', saveTagCatModal);
    document.getElementById('tagcat-cancel').addEventListener('click', closeTagCatModal);
    document.getElementById('tagcat-close').addEventListener('click', closeTagCatModal);
    document.getElementById('tagcat-delete').addEventListener('click', deleteTagCategory);
    document.getElementById('tagcat-modal').addEventListener('click', e => { if(e.target===e.currentTarget) closeTagCatModal(); });

    // Context menu
    document.getElementById('context-menu').addEventListener('click', e => {
        const item = e.target.closest('[data-action]');
        const id = ctxTaskId;
        if (!item || !id) return;
        const action = item.dataset.action;
        // Close first, so a sheet the action opens isn't fighting the popover
        hideContextMenu();
        if (action === 'edit') openTaskModal(id);
        else if (action === 'to-kanban') moveToKanban(id);
        else if (action === 'plan-today') planFor(id, todayStr());
        else if (action === 'move-to') { openMoveToModal(id); }
        else if (action === 'snooze') { openSnoozeModal(id); }
        else if (action === 'unsnooze') updateTask(id, { snoozedUntil: '' });
        else if (action === 'spotlight' || action === 'unspotlight') toggleSpotlight(id);
        else if (action === 'from-kanban') backToList(id);
        else if (action === 'to-list') moveToThemedList(id);
        else if (action === 'to-notes') moveToNotes(id);
        else if (action === 'from-notes') moveOutOfNotes(id);
        else if (action === 'complete') completeTask(id);
        else if (action === 'wont-do') markWontDo(id);
        else if (action === 'delete') binTask(id);
    });

    // Filters
    document.getElementById('list-search').addEventListener('input', e => { currentFilters.search = e.target.value; renderLists(); });
    setupListFilters();
    setupWorkLogSheet();

    // Bulk select
    document.getElementById('bulk-select-btn').addEventListener('click', () => {
        bulkMode = !bulkMode;
        selectedIds.clear();
        document.getElementById('bulk-select-btn').textContent = bulkMode ? 'Done' : 'Select';
        document.getElementById('bulk-action-bar').style.display = bulkMode ? 'flex' : 'none';
        renderLists();
    });
    document.getElementById('bulk-cancel').addEventListener('click', () => {
        bulkMode = false; selectedIds.clear();
        document.getElementById('bulk-select-btn').textContent = 'Select';
        document.getElementById('bulk-action-bar').style.display = 'none';
        renderLists();
    });
    document.getElementById('bulk-to-kanban').addEventListener('click', () => {
        selectedIds.forEach(id => moveToKanban(id));
        selectedIds.clear(); document.getElementById('bulk-count').textContent = '0 selected';
        renderLists();
    });
    document.getElementById('bulk-to-notes').addEventListener('click', () => {
        selectedIds.forEach(id => moveToNotes(id));
        selectedIds.clear(); document.getElementById('bulk-count').textContent = '0 selected';
        renderLists();
    });
    document.getElementById('bulk-from-kanban').addEventListener('click', () => {
        selectedIds.forEach(id => backToList(id));
        selectedIds.clear(); document.getElementById('bulk-count').textContent = '0 selected';
        renderLists();
    });
    // Delete the picked tasks into Recently deleted (Tom: yes, 30 Nov 2026). More
    // than one asks first (RULES I5: many at once), and Undo brings them all back.
    document.getElementById('bulk-delete').addEventListener('click', async () => {
        const tasks = [...selectedIds].map(id => state.tasks.find(t => t.id === id)).filter(Boolean);
        if (!tasks.length) return;
        if (tasks.length > 1 && !await uiConfirm({ title: `Delete ${tasks.length} tasks?`, body: 'They go to Recently deleted in Settings for 30 days.', ok: 'Delete ' + tasks.length })) return;
        const now = Date.now();
        const entries = tasks.map(t => binDelete(state, t, now, genId()));
        selectedIds.clear(); document.getElementById('bulk-count').textContent = '0 selected';
        saveState();
        render();
        showToast(tasks.length === 1 ? 'Deleted ' + tasks[0].title : `Deleted ${tasks.length} tasks`,
            { undo: () => entries.forEach(e => restoreFromBin(e.id)) });
    });
    document.getElementById('bulk-snooze').addEventListener('click', () => {
        if (!selectedIds.size) return;
        openSnoozeModal([...selectedIds], true);
    });

    // Settings
    document.getElementById('settings-btn').addEventListener('click', () => {
        document.getElementById('settings-show-hidden').checked = !!state.settings.showHidden;
        document.getElementById('settings-reminder').checked = !!state.settings.reminderEnabled;
        document.getElementById('settings-reminder-time').value = state.settings.reminderTime || '09:00';
        document.getElementById('reminder-time-row').style.display = state.settings.reminderEnabled ? '' : 'none';
        renderSettingsCounts();
        openSheet('settings-modal');
    });
    document.getElementById('settings-close').addEventListener('click', () => closeSheet('settings-modal'));
    document.getElementById('settings-modal').addEventListener('click', e => { if(e.target===e.currentTarget) e.currentTarget.close(); });
    // The trial layouts' per-device setting is gone (25 Nov 2026)
    try { localStorage.removeItem('lk-task-layout'); } catch {}
    // Anything done inside the task window updates the sections' summaries
    ['click', 'input', 'change'].forEach(ev =>
        document.getElementById('task-modal').addEventListener(ev, () => setTimeout(refreshTaskLayout, 0)));

    document.getElementById('settings-show-hidden').addEventListener('change', e => {
        state.settings.showHidden = e.target.checked; saveState(); render();
    });
    document.getElementById('settings-reminder').addEventListener('change', e => {
        state.settings.reminderEnabled = e.target.checked;
        document.getElementById('reminder-time-row').style.display = e.target.checked ? '' : 'none';
        saveState(); renderListReminder();
    });
    document.getElementById('settings-reminder-time').addEventListener('change', e => {
        if (e.target.value) { state.settings.reminderTime = e.target.value; saveState(); renderListReminder(); }
    });

    // --- Optional site password gate ---
    document.getElementById('settings-password').addEventListener('change', async e => {
        if (e.target.checked) {
            // Reveal the password entry; only enable once a password is saved.
            e.target.checked = false;
            document.getElementById('password-set-row').style.display = '';
            document.getElementById('settings-password-input').focus();
        } else {
            try {
                await apiUpdateSettings(false);
                refreshPasswordUI(false);
            } catch(err) { showToast("Couldn't turn the lock off: " + err.message, { bad: true }); e.target.checked = true; }
        }
    });
    document.getElementById('settings-password-save').addEventListener('click', async () => {
        const pw = document.getElementById('settings-password-input').value;
        if (!pw || pw.length < 4) { showToast('Choose a password of at least 4 characters.', { bad: true }); return; }
        try {
            const res = await apiUpdateSettings(true, pw);
            // Sign this device in with the new password, or the next sync locks it out.
            await fetch('/api/auth', { method:'POST', headers:{'content-type':'application/json'}, body: JSON.stringify({ password: pw }) });
            document.getElementById('settings-password-input').value = '';
            document.getElementById('password-set-row').style.display = 'none';
            // Shown once: the only time the recovery code is ever on screen.
            if (res && res.recovery_code) await showRecovery(res.recovery_code);
            refreshPasswordUI(true, !!(res && res.recovery_code), passwordHasPattern);
        } catch(err) { showToast("Couldn't turn the lock on: " + err.message, { bad: true }); }
    });
    // A new recovery code for a lock that's already on (the old one stops working).
    document.getElementById('recovery-btn').addEventListener('click', async () => {
        if (passwordHasCode && !await uiConfirm({ title: 'Make a new recovery code?', body: 'The old one stops working.', ok: 'Make a new code', danger: false })) return;
        try {
            const res = await fetch('/api/settings', {
                method:'PUT', headers:{'content-type':'application/json'}, body: JSON.stringify({ new_recovery_code: true }),
            });
            const b = await res.json().catch(() => ({}));
            if (!res.ok || !b.recovery_code) throw new Error((b.error && b.error.message) || `HTTP ${res.status}`);
            await showRecovery(b.recovery_code);
            refreshPasswordUI(true, true, passwordHasPattern);
        } catch(err) { showToast("Couldn't make a recovery code: " + err.message, { bad: true }); }
    });
    // Draw-a-pattern unlock (25 Nov 2026): on top of the password, which stays the way back in.
    document.getElementById('pattern-btn').addEventListener('click', async () => {
        const dots = await drawNewPattern();
        if (!dots) return;
        try {
            await putPattern(dots);
            refreshPasswordUI(true, passwordHasCode, true);
            showToast('Pattern set');
        } catch(err) { showToast("Couldn't set the pattern: " + err.message, { bad: true }); }
    });
    document.getElementById('pattern-remove').addEventListener('click', async () => {
        try {
            await putPattern(null);
            refreshPasswordUI(true, passwordHasCode, false);
            showToast('Pattern removed. The password still unlocks.');
        } catch(err) { showToast("Couldn't remove the pattern: " + err.message, { bad: true }); }
    });
    document.getElementById('settings-bin').addEventListener('click', openRecentlyDeleted);
    document.getElementById('settings-password-logout').addEventListener('click', async () => {
        try { await fetch('/api/auth', { method:'POST', headers:{'content-type':'application/json'}, body: JSON.stringify({ action:'logout' }) }); } catch(_) {}
        location.reload();
    });

    // Password gate (unlock screen)
    const gateSubmit = document.getElementById('gate-submit');
    if (gateSubmit) {
        gateSubmit.addEventListener('click', unlockSite);
        document.getElementById('gate-password').addEventListener('keydown', e => { if (e.key === 'Enter') unlockSite(); });
        document.getElementById('gate-continue').addEventListener('click', () => location.reload());
        document.getElementById('gate-forgot').addEventListener('click', () => showGateMode('password'));
    }

    // Reflect the current lock state when Settings opens.
    document.getElementById('settings-btn').addEventListener('click', loadPasswordSetting);

    // List review reminder banner (Board)
    document.getElementById('reminder-open').addEventListener('click', () => {
        [...document.querySelectorAll('.tab')].find(t => t.dataset.view === 'lists').click();
    });
    document.getElementById('reminder-snooze').addEventListener('click', () => {
        state.settings.reminderSnoozeUntil = Date.now() + 3600000;
        saveState(); renderListReminder();
    });
    document.getElementById('reminder-tomorrow').addEventListener('click', () => {
        state.settings.reminderSkipDate = todayStr();
        saveState(); renderListReminder();
    });
    // Surface the reminder while the app sits open on the Board (e.g. 9am
    // rolls around, or a snooze lapses), and activate any recurrence whose day
    // has arrived while the app was left open / backgrounded
    const periodicChecks = () => {
        checkRecurring(); checkAutoKanban(); renderListReminder();
        const archived = autoArchive();
        if (rollOverPlan() || archived) { saveState(); render(); }
        renderSyncStatus();
    };
    // Hidden: nothing (a change here saves to the cloud; the account's daily request allowance). Coming back catches up.
    setInterval(() => { if (!document.hidden) periodicChecks(); }, 60000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) { periodicChecks(); render(); } });

    // Move-to modal
    document.getElementById('move-to-close').addEventListener('click', () => closeSheet('move-to-modal'));
    document.getElementById('move-to-modal').addEventListener('click', e => { if(e.target===e.currentTarget) e.currentTarget.close(); });

    // Review modal
    // Keep remaining: everything still in the queue was reviewed, so mark it
    // reviewed (clearing the banner) and close. The X just closes.
    const keepRemaining = () => {
        reviewQueue().forEach(t => markReviewed(t.id));
        closeReviewModal();
    };
    document.getElementById('review-close').addEventListener('click', closeReviewModal);
    document.getElementById('review-done').addEventListener('click', keepRemaining);
    document.getElementById('review-modal').addEventListener('click', e => { if(e.target===e.currentTarget) closeReviewModal(); });


    // Snooze modal
    document.getElementById('snooze-close').addEventListener('click', closeSnoozeModal);
    document.getElementById('snooze-modal').addEventListener('click', e => { if(e.target===e.currentTarget) closeSnoozeModal(); });
    document.getElementById('snooze-date').addEventListener('change', e => {
        const v = e.target.value;
        if (v && v > todayStr() && snoozeTargetIds && snoozeTargetIds.length) applySnooze(v);
    });

    // Anything a person does marks the next save as theirs, so it can be undone
    ['pointerdown', 'keydown', 'drop', 'change'].forEach(ev =>
        document.addEventListener(ev, () => { userIntentAt = Date.now(); }, true));

    // Ctrl/⌘-Z undoes the last change — except while typing, where the box's
    // own undo is what you want, and while a modal holds unsaved edits.
    document.addEventListener('keydown', e => {
        if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'z') return;
        const tg = e.target;
        if (tg && (tg.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(tg.tagName))) return;
        if (document.querySelector('dialog[open]')) return;
        e.preventDefault();
        undoLast();
    });

    // The sheets are <dialog>s, whose Escape would close the top one behind
    // this handler's back (and skip closeTaskModal's return to Review). Leave
    // Escape to the handler below; the password gate can't be closed at all.
    document.querySelectorAll('dialog.ui-sheet').forEach(d => d.addEventListener('cancel', e => e.preventDefault()));

    // Escape key
    document.addEventListener('keydown', e => {
        if (e.key === 'Escape') {
            // The theme modal can sit on top of the task modal; step back one
            // layer at a time rather than closing both at once.
            if (sheetOpen('theme-edit-modal')) {
                closeThemeModal();
                return;
            }
            if (sheetOpen('tagcat-modal')) {
                closeTagCatModal();
                return;
            }
            closeTaskModal(); closeThemeModal(); hideContextMenu(); closeSnoozeModal(); closeReviewModal();
            closeSheet('settings-modal');
            closeSheet('theme-edit-modal');
            closeSheet('move-to-modal');
        }
    });

    // Quick-add via URL (?add=Task+title) — used by iOS Shortcuts / Siri
    const urlParams = new URLSearchParams(location.search);
    const quickAdd = urlParams.get('add');
    if (quickAdd && quickAdd.trim()) {
        addTask({ title: quickAdd.trim() });
        history.replaceState(null, '', location.pathname);
    }

    // Touch drag for kanban cards on mobile. A drag only begins after a
    // long press — otherwise every swipe would pick a card up instead of
    // scrolling the board sideways between columns.
    let touchDragId = null;
    let touchGhost = null;
    let touchStartX = 0, touchStartY = 0;
    let touchDragging = false;
    let touchArmed = false;      // long press completed: the card is grabbable
    let touchHoldTimer = null;
    const TOUCH_THRESHOLD = 10;
    const HOLD_MS = 350;

    // Holding a dragged card near either edge pages the board to the next
    // column, so you can reach a column that isn't on screen yet.
    let edgeTimer = null;
    let lastTouchX = 0, lastTouchY = 0;
    const EDGE_ZONE = 56;
    const EDGE_INTERVAL = 550;

    function dropZoneAt(x, y) {
        const el = document.elementFromPoint(x, y);
        return el && el.closest('.board-cards');
    }

    function highlightDropZone() {
        const zone = dropZoneAt(lastTouchX, lastTouchY);
        document.querySelectorAll('.board-cards').forEach(c => {
            c.classList.toggle('drag-over', c === zone);
        });
    }

    function cancelHold() {
        clearTimeout(touchHoldTimer);
        touchHoldTimer = null;
    }

    // scrollTo({behavior:'smooth'}) is unreliable here — mandatory snapping
    // cancels it outright — so the glide is animated by hand.
    let pageAnim = null;

    function pageBoard(dir) {
        const container = document.getElementById('board-columns');
        const col = container && container.querySelector('.board-col');
        if (!col) return;
        const gap = parseFloat(getComputedStyle(container).columnGap) || 0;
        const step = col.offsetWidth + gap;
        const max = container.scrollWidth - container.clientWidth;
        const from = container.scrollLeft;
        const to = Math.max(0, Math.min(max, from + dir * step));
        if (Math.abs(to - from) < 1) return;
        clearInterval(pageAnim);
        const t0 = Date.now();
        const DUR = 260;
        pageAnim = setInterval(() => {
            const p = Math.min(1, (Date.now() - t0) / DUR);
            const eased = 1 - Math.pow(1 - p, 3);
            container.scrollLeft = from + (to - from) * eased;
            if (p >= 1) { clearInterval(pageAnim); pageAnim = null; highlightDropZone(); }
        }, 16);
    }

    function startEdgeScroll() {
        if (edgeTimer) return;
        // Mandatory snapping cancels a programmatic smooth scroll outright,
        // so it has to come off while we're paging the board ourselves.
        const container = document.getElementById('board-columns');
        if (container) container.style.scrollSnapType = 'none';
        edgeTimer = setInterval(() => {
            const container = document.getElementById('board-columns');
            if (!container) return;
            const r = container.getBoundingClientRect();
            if (lastTouchX < r.left + EDGE_ZONE) pageBoard(-1);
            else if (lastTouchX > r.right - EDGE_ZONE) pageBoard(1);
        }, EDGE_INTERVAL);
    }

    function stopEdgeScroll() {
        clearInterval(edgeTimer);
        edgeTimer = null;
        clearInterval(pageAnim);
        pageAnim = null;
        const container = document.getElementById('board-columns');
        if (container) container.style.scrollSnapType = '';
    }

    document.addEventListener('touchstart', e => {
        const card = e.target.closest('.board-card');
        if (!card || !card.dataset.taskId) return;
        if (e.target.closest('.board-card-menu')) return;
        touchDragId = card.dataset.taskId;
        touchDragging = false;
        touchArmed = false;
        const touch = e.touches[0];
        touchStartX = touch.clientX;
        touchStartY = touch.clientY;
        cancelHold();
        touchHoldTimer = setTimeout(() => {
            touchArmed = true;
            card.classList.add('touch-armed');
            // Belt and braces for browsers that got a selection in first
            const sel = window.getSelection();
            if (sel && !sel.isCollapsed) sel.removeAllRanges();
            if (navigator.vibrate) navigator.vibrate(10);
        }, HOLD_MS);
    }, { passive: true });

    document.addEventListener('touchmove', e => {
        if (!touchDragId) return;
        const touch = e.touches[0];
        const dx = Math.abs(touch.clientX - touchStartX);
        const dy = Math.abs(touch.clientY - touchStartY);
        if (!touchArmed) {
            // Moved before the hold completed — treat it as a scroll/swipe
            // and let the browser have the gesture.
            if (dx >= TOUCH_THRESHOLD || dy >= TOUCH_THRESHOLD) {
                cancelHold();
                clearTouchDrag();
            }
            return;
        }
        if (!touchDragging) {
            if (dx < TOUCH_THRESHOLD && dy < TOUCH_THRESHOLD) { e.preventDefault(); return; }
            touchDragging = true;
            const origCard = document.querySelector(`.board-card[data-task-id="${touchDragId}"]`);
            if (!origCard) return;
            touchGhost = origCard.cloneNode(true);
            touchGhost.classList.add('touch-dragging');
            touchGhost.style.setProperty('--drag-width', origCard.offsetWidth + 'px');
            touchGhost.style.width = origCard.offsetWidth + 'px';
            document.body.appendChild(touchGhost);
            origCard.style.opacity = '0.3';
            startEdgeScroll();
        }
        e.preventDefault();
        lastTouchX = touch.clientX;
        lastTouchY = touch.clientY;
        if (touchGhost) {
            touchGhost.style.left = (touch.clientX - 30) + 'px';
            touchGhost.style.top = (touch.clientY - 20) + 'px';
        }
        highlightDropZone();
    }, { passive: false });

    function clearTouchDrag() {
        stopEdgeScroll();
        if (touchGhost) { touchGhost.remove(); touchGhost = null; }
        if (touchDragId) {
            const origCard = document.querySelector(`.board-card[data-task-id="${touchDragId}"]`);
            if (origCard) { origCard.style.opacity = ''; origCard.classList.remove('touch-armed'); }
        }
        document.querySelectorAll('.board-cards').forEach(c => c.classList.remove('drag-over'));
        touchDragId = null;
        touchDragging = false;
        touchArmed = false;
    }

    document.addEventListener('touchend', e => {
        cancelHold();
        if (!touchDragId) return;
        if (touchDragging) {
            const touch = e.changedTouches[0];
            if (touchGhost) { touchGhost.remove(); touchGhost = null; }
            const dropZone = dropZoneAt(touch.clientX, touch.clientY);
            if (dropZone && dropZone.dataset.col) {
                moveToColumn(touchDragId, dropZone.dataset.col);
            }
        }
        clearTouchDrag();
    });

    document.addEventListener('touchcancel', () => { cancelHold(); clearTouchDrag(); });

    syncQuickAddVisibility();
    render();
}

// ============ CLOUDFLARE SYNC ============
// Sync goes through Pages Functions (browser -> /api/sync/:code -> D1). The
// merge logic below is unchanged from the Supabase version — only the transport
// (fetch instead of the Supabase client) is different. A 401 means the site's
// optional password gate is on and this device isn't authorised yet.

let syncEnabled = false;   // becomes true once the initial pull succeeds
let syncPaused = false;
let pushTimer = null;
const _baseSave = saveState;

// No signal makes fetch throw a TypeError ("Failed to fetch", "Load failed" on iPhone); a weak one
// can hang for minutes, so each sync request gives up after 20s and counts as offline.
const SYNC_TIMEOUT_MS = 20000;
function isNetworkError(msg) { return /failed to fetch|load failed|networkerror|network connection|timed out|aborted|offline/i.test(String(msg || '')); }
function syncFetch(url, opts = {}) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), SYNC_TIMEOUT_MS);
    return fetch(url, { ...opts, signal: ctl.signal })
        .catch(e => { throw new Error(e && e.name === 'AbortError' ? 'timed out' : String(e && e.message || e)); })
        .finally(() => clearTimeout(t));
}

async function apiGet(code) {
    const res = await syncFetch(`/api/sync/${encodeURIComponent(code)}`, { headers: { 'accept': 'application/json' } });
    if (res.status === 401) { showPasswordGate(); throw new Error('locked'); }
    if (!res.ok) throw new Error(`GET /api/sync ${res.status}`);
    const body = await res.json();
    if (code === SYNC_CODE && 'version' in body) cloudVersion = body.version || 'none';
    return body.data; // parsed blob or null
}

// The cloud row's version as last read or written (20 Nov 2026). A save sends it,
// and the server refuses (409) if another device has saved since, so a device that
// hasn't caught up can no longer wipe newer work. Unknown (undefined) only before
// the first pull, and no save happens before that.
let cloudVersion;
const CONFLICT = 'conflict';

async function apiPut(code, payload) {
    const headers = { 'content-type': 'application/json' };
    const main = code === SYNC_CODE;
    if (main && cloudVersion !== undefined) headers['x-base-version'] = cloudVersion;
    const res = await syncFetch(`/api/sync/${encodeURIComponent(code)}`, {
        method: 'PUT', headers, body: JSON.stringify(payload),
    });
    if (res.status === 401) { showPasswordGate(); throw new Error('locked'); }
    if (res.status === 413) throw new Error(TOO_FULL);
    if (res.status === 409) throw new Error(CONFLICT);
    if (!res.ok) throw new Error(`PUT /api/sync ${res.status}`);
    const body = await res.json();
    if (main && body.version) cloudVersion = body.version;
    return body;
}

// --- Password gate helpers ---
// The shared recovery code pieces (sites/_shared/safety), loaded only when needed.
const recoverySheet = () => import('./vendor/safety/recovery-sheet.js');
async function showRecovery(code) {
    const { showRecoveryCode } = await recoverySheet();
    await showRecoveryCode(code, { app: 'Life Kanban' });
}
function showPasswordGate() {
    const gate = document.getElementById('password-gate');
    if (!gate || gate.open) return;
    gate.showModal();
    recoverySheet().then(m => { const h = document.getElementById('gate-hint'); if (h) h.textContent = m.RECOVERY_HINT; }).catch(() => {});
    // With a pattern set, the grid comes first and the password sits behind "Forgot pattern?".
    fetch('/api/settings', { headers:{'accept':'application/json'} }).then(r => r.json())
        .then(b => { if (b.has_pattern && window.patternGrid) showGateMode('pattern'); })
        .catch(() => {});
}
function showGateMode(mode) {
    const pattern = mode === 'pattern';
    document.getElementById('gate-pattern').hidden = !pattern;
    document.getElementById('gate-field').hidden = pattern;
    document.getElementById('gate-hint').hidden = pattern;
    document.getElementById('gate-submit').hidden = pattern;
    if (!pattern) { document.getElementById('gate-password').focus(); return; }
    const say = document.getElementById('gate-say');
    say.textContent = 'Draw your pattern';
    const g = window.patternGrid(document.getElementById('gate-grid'), { size: 260, onDone: async dots => {
        if (dots.length < 4) { say.textContent = 'Join at least 4 dots'; g.bad(); return; }
        try {
            const res = await fetch('/api/auth', { method:'POST', headers:{'content-type':'application/json'}, body: JSON.stringify({ dots }) });
            if (res.ok) { location.reload(); return; }
            const b = await res.json().catch(() => ({}));
            say.textContent = (b.error && b.error.message) || 'That pattern isn’t right.';
        } catch(_) { say.textContent = 'Could not reach the server.'; }
        g.bad();
    } });
}
// Draw a new pattern twice, in a sheet. Resolves the dots, or null if closed.
function drawNewPattern() {
    return new Promise(resolve => {
        const dlg = document.createElement('dialog');
        dlg.className = 'ui-sheet';
        dlg.setAttribute('aria-labelledby', 'pattern-sheet-title');
        dlg.innerHTML = `<header><h2 id="pattern-sheet-title">Draw a pattern</h2>
            <button type="button" class="ui-btn quiet icon small" aria-label="Close" data-x>${uiIcon('x')}</button></header>
            <div class="body ui-stack"><div id="pattern-new-grid"></div></div>`;
        document.body.appendChild(dlg);
        let settled = false;
        const close = dots => { if (settled) return; settled = true; dlg.close(); dlg.remove(); resolve(dots); };
        dlg.querySelector('[data-x]').onclick = () => close(null);
        dlg.addEventListener('cancel', e => { e.preventDefault(); close(null); });
        window.patternTwice(dlg.querySelector('#pattern-new-grid'), { size: 240, onReady: dots => { if (dots) close(dots); } });
        dlg.showModal();
    });
}
async function putPattern(dots) {
    const res = await fetch('/api/settings', {
        method:'PUT', headers:{'content-type':'application/json'}, body: JSON.stringify({ pattern: dots }),
    });
    const b = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error((b.error && b.error.message) || `HTTP ${res.status}`);
    return b;
}
async function unlockSite() {
    const input = document.getElementById('gate-password');
    const errEl = document.getElementById('gate-error');
    const pw = input ? input.value : '';
    try {
        const res = await fetch('/api/auth', { method:'POST', headers:{'content-type':'application/json'}, body: JSON.stringify({ password: pw }) });
        if (!res.ok) {
            const b = await res.json().catch(() => ({}));
            if (errEl) { errEl.textContent = (b.error && b.error.message) || 'Incorrect password.'; errEl.style.display = ''; errEl.parentElement.classList.add('error'); }
            return;
        }
        const body = await res.json().catch(() => ({}));
        if (body.recovered) {
            // Say so before going in: the person should choose a new password.
            const { RECOVERED_NOTE } = await recoverySheet();
            document.getElementById('gate-field').hidden = true;
            document.getElementById('gate-hint').hidden = true;
            document.getElementById('gate-submit').hidden = true;
            document.getElementById('gate-pattern').hidden = true;
            const note = document.getElementById('gate-recovered');
            note.textContent = RECOVERED_NOTE; note.hidden = false;
            const cont = document.getElementById('gate-continue');
            cont.hidden = false; cont.focus();
            return;
        }
        // Cookie set — reload so the gated data endpoints work and sync re-runs.
        location.reload();
    } catch(e) {
        if (errEl) { errEl.textContent = 'Could not reach the server.'; errEl.style.display = ''; errEl.parentElement.classList.add('error'); }
    }
}
async function apiUpdateSettings(enabled, password) {
    const res = await fetch('/api/settings', {
        method:'PUT', headers:{'content-type':'application/json'},
        body: JSON.stringify({ password_enabled: enabled, password }),
    });
    if (!res.ok) { const b = await res.json().catch(()=>({})); throw new Error((b.error && b.error.message) || `HTTP ${res.status}`); }
    return res.json();
}
async function loadPasswordSetting() {
    try {
        const res = await fetch('/api/settings', { headers:{'accept':'application/json'} });
        const body = await res.json();
        refreshPasswordUI(!!body.password_enabled, !!body.has_recovery_code, !!body.has_pattern);
    } catch(_) { refreshPasswordUI(false); }
}
let passwordHasCode = false;
let passwordHasPattern = false;
function refreshPasswordUI(enabled, hasCode = false, hasPattern = false) {
    passwordHasCode = enabled && hasCode;
    passwordHasPattern = enabled && hasPattern;
    const pat = document.getElementById('pattern-row');
    if (pat) {
        const on = enabled && hasPattern;
        pat.hidden = !enabled;
        document.getElementById('pattern-sub').textContent = on ? 'Set' : 'None yet';
        document.getElementById('pattern-btn').textContent = on ? 'Change' : 'Set one';
        document.getElementById('pattern-remove').hidden = !on;
    }
    const rec = document.getElementById('recovery-row');
    if (rec) {
        rec.hidden = !enabled;
        document.getElementById('recovery-sub').textContent = passwordHasCode
            ? 'Made'
            : 'None yet';
        document.getElementById('recovery-btn').textContent = passwordHasCode ? 'New code' : 'Make one';
    }
    const toggle = document.getElementById('settings-password');
    if (toggle) toggle.checked = enabled;
    document.getElementById('password-set-row').style.display = 'none';
    const status = document.getElementById('password-status');
    if (status) {
        status.textContent = enabled ? 'Locked' : '';
        status.style.display = enabled ? '' : 'none';
    }
    document.getElementById('password-logout-row').style.display = enabled ? '' : 'none';
}

saveState = function() {
    _baseSave();
    if (syncEnabled && !syncPaused) {
        clearTimeout(pushTimer);
        pushTimer = setTimeout(pushToCloud, 600);
    }
};

function syncPayload() {
    return { tasks: state.tasks, themes: state.themes, archive: state.archive, completionLog: state.completionLog, deletedIds: state.deletedIds, themesUpdatedAt: state.themesUpdatedAt, tagCategories: state.tagCategories, tagsUpdatedAt: state.tagsUpdatedAt, smartNotes: state.smartNotes, smartNotesUpdatedAt: state.smartNotesUpdatedAt, bin: state.bin || [], workLog: state.workLog || [] };
}

let conflictRetries = 0;
async function pushToCloud() {
    if (!syncEnabled || syncPaused) return false;
    try {
        const payload = syncPayload();
        syncStatus.bytes = payloadBytes(payload);
        // Over the cap the save would only fail: say so, and keep it on this device
        if (syncStatus.bytes > SYNC_CAP_BYTES) throw new Error(TOO_FULL);
        await apiPut(SYNC_CODE, payload);
        syncStatus.pushError = '';
        syncStatus.cloudBytes = syncStatus.bytes;
        syncStatus.lastOkAt = Date.now();
        conflictRetries = 0;
        return true;
    } catch(e) {
        // Another device saved first: take its changes in, then save again (the
        // pull pushes when this device still has something the cloud lacks).
        if (String(e.message || e) === CONFLICT && conflictRetries < 3) {
            conflictRetries++;
            pullFromCloud();
            return false;
        }
        if (String(e).indexOf('locked') === -1) {
            console.error('Sync push failed:', e);
            const full = String(e.message || e) === TOO_FULL;
            if (full && syncStatus.pushError !== TOO_FULL) showToast('Too full to sync: changes stay on this device. Trim the archive in Settings › Archive.', { bad: true });
            syncStatus.pushError = String(e.message || e);
        }
        return false;
    } finally { renderSyncStatus(); }
}

// Size warning (19 Nov 2026, Round 5): past 75% of the cap a note on the Board
// and in Settings says how full it is and opens Trim archive; when a save is
// refused for size it says so plainly. Updated in place with the sync badge.
const TOO_FULL = 'too_full';
function sizeWarning() {
    const bytes = Math.max(syncStatus.bytes || 0, syncStatus.cloudBytes || 0);
    const pct = Math.round(bytes / SYNC_CAP_BYTES * 100);
    if (syncStatus.pushError === TOO_FULL) return { full: true, text: `Too full to sync (${formatBytes(bytes)} of 2 MB). Changes stay on this device until the archive is trimmed.` };
    if (bytes > ARCHIVE_WARN_BYTES) return { full: false, text: `Sync storage is ${pct}% full (${formatBytes(bytes)} of 2 MB). Trim the archive to make room.` };
    return null;
}
function openTrimArchive() {
    currentAdminTab = 'archive';
    closeSheet('settings-modal');
    showView('admin');
    const el = document.getElementById('trim-archive');
    // clear of the sticky top bar
    const bar = document.getElementById('app-header');
    if (el) window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - (bar ? bar.offsetHeight : 0) - 12);
}
function renderSizeNotes() {
    const w = sizeWarning();
    ['size-note-board', 'size-note-settings'].forEach(id => {
        const el = document.getElementById(id);
        if (!el) return;
        el.hidden = !w;
        if (!w) return;
        el.classList.toggle('bad', w.full);
        el.classList.toggle('warn', !w.full);
        const txt = el.querySelector('.size-note-text');
        if (txt.textContent !== w.text) txt.textContent = w.text;
    });
}

// ---- Sync status (11 Nov 2026) ----
// Sync failures used to go only to console.error, so a device could stop
// syncing silently. A badge in the top bar shows it: a green dot while all is
// well, "Not synced since HH:MM" when the last good sync is stale, "Sync failed"
// on an error, and the data size once the blob nears D1's ~2 MB row limit.
// Tapping it syncs now (pull, then push only if the pull worked).
const SYNC_STALE_MS = 3 * 60 * 1000;
const syncStatus = { lastOkAt: 0, pullError: '', pushError: '', bytes: 0, cloudBytes: 0, busy: false, visibleSince: Date.now() };
// Polling stops while the app is in the background, so "stale" only counts time spent on screen
document.addEventListener('visibilitychange', () => { if (!document.hidden) syncStatus.visibleSince = Date.now(); });

function hhmm(ts) { return uiDate.time(ts); }

function syncState() {
    const big = Math.max(syncStatus.bytes, syncStatus.cloudBytes) > ARCHIVE_WARN_BYTES;
    const since = syncStatus.lastOkAt ? 'Not synced since ' + hhmm(syncStatus.lastOkAt) : 'Not synced yet';
    if (syncStatus.pushError === TOO_FULL) return { kind: 'bad', text: 'Too full to sync', tip: 'Too full to sync: changes stay on this device. Trim the archive in Settings › Archive.' };
    // >>> offline-state
    // Offline (2 Dec 2026, Tom wants to add and change things on the train): every change is
    // already kept on this device and merged in when the signal comes back, so no signal is a
    // quiet amber "Offline", never a red failure. A server that answers with an error is still red.
    if (syncStatus.pushError || syncStatus.pullError || navigator.onLine === false) {
        const offline = navigator.onLine === false || isNetworkError(syncStatus.pushError || syncStatus.pullError);
        if (offline) return { kind: 'warn', text: 'Offline', tip: 'Offline: changes stay on this device and send when you’re back online.', detail: '' };
        return { kind: 'bad', text: 'Sync failed', tip: since + ': can’t reach the server. Changes stay on this device and sync once it’s back.', detail: syncStatus.pushError || syncStatus.pullError };
    }
    // <<< offline-state
    if (!syncStatus.lastOkAt) return { kind: '', text: 'Syncing…', tip: 'Connecting to sync' };
    if (Date.now() - Math.max(syncStatus.lastOkAt, syncStatus.visibleSince) > SYNC_STALE_MS) return { kind: 'warn', text: since, tip: since + '. Tap to sync now.' };
    if (big) return { kind: 'warn', text: formatBytes(Math.max(syncStatus.bytes, syncStatus.cloudBytes)), tip: 'Nearly full' };
    return { kind: 'good', text: '', tip: 'Synced at ' + hhmm(syncStatus.lastOkAt) + (syncStatus.bytes || syncStatus.cloudBytes ? ' · ' + formatBytes(syncStatus.bytes || syncStatus.cloudBytes) : '') };
}

// Updates the badge in place; never redraws the page.
function renderSyncStatus() {
    renderSizeNotes();
    const btn = document.getElementById('sync-status');
    if (!btn) return;
    const st = syncState();
    const badge = btn.querySelector('.ui-badge');
    // All well (or still connecting): just a dot. On a phone the bar has no room
    // for words, so it's always a dot there, coloured by state; tap for the detail.
    const narrow = window.matchMedia && window.matchMedia('(max-width: 640px)').matches;
    const dotOnly = st.kind === 'good' || st.kind === '' || (narrow && st.text !== 'Offline');
    badge.className = 'ui-badge' + (st.kind ? ' ' + st.kind : '');
    if (dotOnly) badge.innerHTML = uiIcon('circle', { cls: 'sm' }); else badge.textContent = st.text;
    btn.title = st.tip + (st.detail ? ' (' + st.detail + ')' : '');
    btn.setAttribute('aria-label', st.kind === 'good' ? st.tip : st.text + '. ' + st.tip);
}

async function syncNow() {
    if (syncStatus.busy) return;
    syncStatus.busy = true;
    try {
        const pulled = await pullFromCloud();
        if (pulled) await pushToCloud();
    } finally { syncStatus.busy = false; }
    const st = syncState();
    showToast(st.tip, { bad: st.kind === 'bad' });
}

async function pullFromCloud() {
    if (!syncEnabled) return false;
    try {
        const d = await apiGet(SYNC_CODE);
        syncStatus.pullError = '';
        if (!d) { syncStatus.lastOkAt = Date.now(); renderSyncStatus(); return true; }
        syncStatus.cloudBytes = payloadBytes(d);
        syncPaused = true;

        // --- Merge deletions (union, pruned after two years: TOMBSTONE_KEEP_MS) ---
        // Archive tombstones ({archived:true}) are in here too; see "ARCHIVE".
        state.deletedIds = mergeTombstones(state.deletedIds, d.deletedIds, Date.now());
        const delSet = new Set(state.deletedIds.filter(x => !x.restored).map(x => x.id));

        // --- Detect whether local has anything the cloud lacks (decides if we push back) ---
        const remoteTasks = new Map((d.tasks||[]).map(t => [t.id, t]));
        let localContrib = false;
        (state.tasks||[]).forEach(t => {
            if (delSet.has(t.id)) return;
            const rt = remoteTasks.get(t.id);
            if (!rt || (t.updatedAt||0) > (rt.updatedAt||0)) localContrib = true;
        });
        (state.deletedIds||[]).forEach(x => {
            const r = (d.deletedIds||[]).find(r => r.id === x.id);
            if (!r || (x.ts||0) > (r.ts||0)) localContrib = true;
        });
        // --- Recently deleted: a union of both bins ---
        const cloudBin = new Set((d.bin||[]).map(e => e && e.id));
        state.bin = mergeBin(state.bin, d.bin, state.deletedIds, Date.now());
        if (state.bin.some(e => !cloudBin.has(e.id))) localContrib = true;
        if ((state.themesUpdatedAt||0) > (d.themesUpdatedAt||0)) localContrib = true;
        if ((state.tagsUpdatedAt||0) > (d.tagsUpdatedAt||0)) localContrib = true;
        if ((state.smartNotesUpdatedAt||0) > (d.smartNotesUpdatedAt||0)) localContrib = true;
        // --- Work log: a union per entry, newest edit wins ---
        if (workLogAhead(state.workLog, d.workLog)) localContrib = true;
        state.workLog = mergeWorkLog(state.workLog, d.workLog);

        // --- Merge tasks: newest updatedAt wins per task ---
        const merged = new Map();
        (state.tasks||[]).forEach(t => merged.set(t.id, t));
        (d.tasks||[]).forEach(rt => {
            const lt = merged.get(rt.id);
            if (!lt || (rt.updatedAt||0) > (lt.updatedAt||0)) merged.set(rt.id, rt);
        });
        const applied = applyTombstones([...merged.values()], state.deletedIds);
        state.tasks = applied.tasks;
        state.deletedIds = applied.deletedIds;
        migrateColumns(state.tasks);

        // --- Themes: newest wholesale ---
        if ((d.themesUpdatedAt||0) > (state.themesUpdatedAt||0) && d.themes) {
            state.themes = d.themes;
            state.themesUpdatedAt = d.themesUpdatedAt;
            migrateThemes(state.themes);
        }

        // --- Tag categories: wholesale, newest wins — but seeded defaults
        // are not an edit. A device that has never touched its tags must take
        // whatever the cloud has, or it would push its defaults back over the
        // real thing the moment anything else got saved. ---
        // --- Saved notes: wholesale, same rule as tags — a device that has
        // never edited its notes takes the cloud's copy ---
        if (Array.isArray(d.smartNotes) && ((d.smartNotesUpdatedAt||0) > (state.smartNotesUpdatedAt||0) || !state.smartNotesUpdatedAt)) {
            state.smartNotes = d.smartNotes;
            state.smartNotesUpdatedAt = d.smartNotesUpdatedAt || 0;
        }

        if (d.tagCategories && ((d.tagsUpdatedAt||0) > (state.tagsUpdatedAt||0) || !state.tagsUpdatedAt)) {
            state.tagCategories = d.tagCategories;
            state.tagsUpdatedAt = d.tagsUpdatedAt || 0;
        }

        // --- Archive: union both copies, then one entry per task (compactArchive),
        // then take anything completed before this week off the board. Push back
        // if the cloud's archive isn't already exactly this (e.g. an older device
        // pushed its bloated copy), so the cloud row shrinks too. ---
        state.archive = compactArchive([...(state.archive||[]), ...(d.archive||[])], state.deletedIds);
        if (autoArchive()) localContrib = true;
        if (archiveEntryCount(state.archive) !== archiveEntryCount(d.archive)) localContrib = true;

        if (d.completionLog) state.completionLog = Object.assign({}, d.completionLog, state.completionLog);

        // localContrib was worked out before the merge, so a recovery has to
        // flag itself or the repaired categories would never leave this device
        if (recoverOrphanTags() + recoverOrphanThemes()) { markTagRecovery(); localContrib = true; }
        if (rollOverPlan()) localContrib = true;
        inSyncMerge = true;
        try { _baseSave(); } finally { inSyncMerge = false; }
        render();
        syncPaused = false;

        // Push merged state back only if local contributed something the cloud didn't have
        // A push that failed earlier is retried on every pull until it lands
        if (syncStatus.pushError) localContrib = true;
        syncStatus.lastOkAt = Date.now();
        if (localContrib) pushToCloud();

        checkAutoKanban();
        renderSyncStatus();
        return true;
    } catch(e) {
        syncPaused = false;
        if (String(e).indexOf('locked') === -1) { console.error('Sync pull:', e); syncStatus.pullError = String(e.message || e); }
        renderSyncStatus();
        return false;
    }
}

// Inbox: external tools (e.g. an iOS Shortcuts automation bridging Apple
// Reminders) write pending task titles to a sibling sync row; we import
// them as tasks and clear the row.
async function checkInbox() {
    if (!syncEnabled) return;
    try {
        const inboxCode = SYNC_CODE + '-inbox';
        const d = await apiGet(inboxCode);
        if (!d) return;
        const pending = d.pending;
        let titles = [];
        if (Array.isArray(pending)) titles = pending;
        else if (typeof pending === 'string') titles = pending.split('\n');
        titles = titles.map(s => String(s).trim()).filter(Boolean);
        if (!titles.length) return;
        // Clear the inbox first so another device opening simultaneously
        // doesn't import the same batch
        await apiPut(inboxCode, { pending: '' });
        titles.forEach(title => addTask({ title }));
    } catch(e) { if (String(e).indexOf('locked') === -1) console.error('Inbox:', e); }
}

// Cloudflare has no Supabase-style realtime channel, so we poll instead: an
// interval plus the existing foreground/focus/online re-pulls keep devices fresh.
const SYNC_POLL_MS = 20000;
// Settles once the first cloud pull has merged (or failed): AI Updates shares the board with
// the App Hub after it (ai/updates.js).
let firstSync = Promise.resolve();

(function initSync() {
    // The first pull enables sync; if the site is locked it throws and the
    // password gate is shown — auth (unlockSite) re-runs this.
    syncEnabled = true;
    firstSync = pullFromCloud().then(() => {
        setInterval(() => { if (!document.hidden) { pullFromCloud(); checkInbox(); } }, SYNC_POLL_MS);
        return checkInbox();
    }).catch(() => {});
    // Opening the app with new items waiting pops the Review sheet (below)
    firstSync.then(promptReviewOnOpen);
    let hiddenAt = 0;
    document.addEventListener('visibilitychange', () => {
        if (document.hidden) { hiddenAt = Date.now(); return; }
        const reopened = hiddenAt && Date.now() - hiddenAt >= REVIEW_PROMPT_AWAY_MS;
        Promise.all([pullFromCloud(), checkInbox()]).catch(() => {}).then(() => { if (reopened) promptReviewOnOpen(); });
    });
    window.addEventListener('focus', () => pullFromCloud());
    window.addEventListener('online', () => pullFromCloud());
    window.addEventListener('offline', renderSyncStatus);
})();

// The lock screen's pattern view and the Draw a pattern sheet, for the saved screen checks
// (_shared/qa/screens/life-kanban.json): the live lock is off, so nothing else shows them.
window.lifeListLock = {
    previewGate: () => { const g = document.getElementById('password-gate'); if (!g.open) g.showModal(); showGateMode('pattern'); },
    drawNewPattern: () => drawNewPattern(),
};

// ---- AI UPDATES (12 Nov 2026) ----
// Settings › AI Updates (ai/updates.js, a module loaded after this file) applies a
// ChatGPT block through these: the same functions the UI uses, so ids, updatedAt,
// tombstones, recurrence, undo and sync behave exactly as for a tap. Read-only access
// to state; nothing here creates themes, tags or notes, or deletes. Called late
// (arrow functions), so they always reach the current bindings (saveState is wrapped
// by the sync code above).
window.lifeListApp = {
    get state() { return state; },
    env: () => ({
        today: todayStr(),
        genId: () => genId(),
        normaliseUrl: s => normaliseUrl(s),
        nextPlanOrder: day => nextPlanOrder(day ? planTasks(day) : readyTasks()),
        nextOccurrenceOnOrAfter: (rec, from) => nextOccurrenceOnOrAfter(rec, from),
    }),
    addTask: d => addTask(d),
    updateTask: (id, d) => updateTask(id, d),
    completeTask: id => completeTask(id),
    markWontDo: id => markWontDo(id),
    planFor: (id, day) => planFor(id, day),
    moveToColumn: (id, col) => moveToColumn(id, col),
    moveToKanban: id => moveToKanban(id),
    moveToNotes: id => moveToNotes(id),
    moveToThemedList: id => moveToThemedList(id),
    backToList: id => backToList(id),
    snoozeTask: (id, until) => snoozeTask(id, until),
    scheduleOccurrence: (src, day, n) => scheduleOccurrence(src, day, n),
    checkAutoKanban: () => checkAutoKanban(),
    checkRecurring: () => checkRecurring(),
    saveState: () => saveState(),
    render: () => render(),
    closeSettings: () => closeSheet('settings-modal'),
    firstSync: () => firstSync,
};

init();
})();

if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').then(reg => {
        // When a new SW takes over, reload the page to get fresh files
        navigator.serviceWorker.addEventListener('controllerchange', () => {
            window.location.reload();
        });
        // Check for updates every time the page loads
        reg.update();
    }).catch(() => {});
}

// The repeat counts are the shared stepper (RULES C4): − and + nudge the number in the box, within its data-min and
// data-max, and the box still takes a typed number.
document.addEventListener('click', (e) => {
    const b = e.target.closest && e.target.closest('.ui-stepper > button[data-step]');
    const input = b && b.parentElement.querySelector('input');
    if (!input) return;
    const min = Number(input.dataset.min || 1), max = Number(input.dataset.max || 999);
    input.value = String(Math.min(max, Math.max(min, (parseInt(input.value, 10) || min) + Number(b.dataset.step))));
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
});
// A number typed past the limits snaps back into range when the box is left.
document.addEventListener('change', (e) => {
    const input = e.target;
    if (!(input instanceof HTMLInputElement) || !input.parentElement || !input.parentElement.matches('.ui-stepper') || !input.dataset.max) return;
    const min = Number(input.dataset.min || 1), max = Number(input.dataset.max);
    const n = parseInt(input.value, 10);
    const fixed = String(Math.min(max, Math.max(min, Number.isFinite(n) ? n : min)));
    if (fixed !== input.value) { input.value = fixed; input.dispatchEvent(new Event('input', { bubbles: true })); }
});
