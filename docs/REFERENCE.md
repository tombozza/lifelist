# Life Kanban: reference

Read only when the task touches the area. The short rules are in `CLAUDE.md`; history is in `docs/HANDOVER.md`.
Most names below are functions in `app.js`: search for them rather than reading the whole file.

## Themes on a task

`themeIds` is the source of truth; `themeId` mirrors `themeIds[0]` so older records still render. Read through the
accessors, never off the task: `taskThemeIds(t)` / `taskThemes(t)`, `primaryThemeId(t)` (first still-existing theme,
for Lists grouping), `withThemeIds(data, ids)` (writes both), `themesPass(t, ...sets)` (visible while one of its
themes is). `migrateColumns()` re-derives the pair on load and after every sync merge; if `themeId` isn't in
`themeIds`, an older device wrote last and `themeId` wins.

`recoverOrphanThemes()`: a stale theme id usually has a living namesake (renamed theme, new id), so it remaps the
task onto a theme matched by slug or name, and only rebuilds a theme when nothing matches and a live task needs it.
Only a rebuild stamps `themesUpdatedAt`.

## Tags

Tags cut across themes. They live in `state.tagCategories` (`{id, name, color, tags:[{id,name}]}`); a task holds
`tags: [tagId]`. Filtering: OR within a category, AND across them (`taskMatchesTagFilter`).

- Tag ids come from `newTagId()`; never truncate `genId()` (its first chars are the timestamp, so a pasted category
  got identical ids).
- `state.tagsUpdatedAt` drives sync, wholesale, like `themesUpdatedAt`.
- Deleting a tag or category strips it off every task (`stripTagsFromTasks`).
- Editing a category's tags via the textarea matches lines by name, then pairs leftovers in order, so renaming a line
  keeps its id.
- The old People theme became the People tag category (`migratePeopleThemeToTags`; original in
  `state.removedPeopleTheme`).

**The 8 Oct 2026 tag wipe.** A per-device migration flag guarded shared data and stamped `tagsUpdatedAt = Date.now()`,
so a late device pushed seeded defaults over everyone's categories. Hence the three sync rules in `CLAUDE.md`, and
the migration also bails if any task already carries a tag. `recoverOrphanTags()` runs after every sync merge: a tag
id on a task but absent from every category is rebuilt as `Recovered N` (category id `"<categoryId>-<genId>"`), and
sets `localContrib` itself. `recoveredTagFixer()` lists the tasks under each recovered tag with a name box and
**Merge into…** (`mergeTag()`). The pre-repair blob is in `.backups/`.

## Notes (the parking list), saved notes, work log

`task.inNotes` parks a task off the board and out of Lists (not `task.notes`, the free-text field). Parked tasks are
excluded from `getFilteredTasks()`, `needsReview()` and `isStale()`; `moveToKanban()` un-parks.

Saved notes are standing filters in `state.smartNotes`: `{id, name, inc:{themes,subs,tags}, exc:{...}}`, subs as
`"themeId::Sub-theme"`. `noteMatches()`: any match within a group, every non-empty `inc` group must match, anything
in `exc` rules out, active tasks only. `renderNoteBar` (pills), `renderNoteBuilder` (+ Filter, tri-state pills).
Quick add inside a note files into its theme / sub-theme / first tag and parks it. Synced wholesale by
`smartNotesUpdatedAt` with the same guard as tags. Selected note is per-device (`localStorage lk-note-sel`).

Work log (Notes › Work log, `renderWorkLog`): `state.workLog` is `[{id, tag, status, note, at, updatedAt, deleted?}]`,
merged as a union per entry id, newest `updatedAt` wins (`mergeWorkLog`, `workLogAhead`, inside the `worklog-core`
markers). Delete sets `deleted:true`; Undo clears it. `WORK_STATUSES` is the brief log's status list.

## Priority, sub-tasks, link

- Five levels in `PRIORITY_LEVELS` / `PRIORITY_ORDER` (urgent, high, medium, low, minimal, '' last). Add a level
  there only: the picker and the Lists chips are built from it.
- `task.subtasks = [{id, title, done}]`, shown as a % chip (`subtaskProgress`, `progressChipEl`). A step's ↗
  (`splitSubtaskToCard`) makes a Backlog card with `parentId`; the step keeps `cardId`, and the card is the source of
  truth (`subtaskDone`). `completeTask` mirrors onto the parent (`syncParentStep`), saving the parent mirrors onto the
  card (`applyStepsToCards`). Repeats copy the checklist unticked, without card links.
- `task.url`: one link, `normaliseUrl()` adds `https://`, shown as a chip (`linkChipEl`) that stops the click.

## Undo

Ctrl/⌘-Z plus an Undo toast after every completion. `saveState()` pushes a snapshot of `state.tasks` onto
`undoStack` (30 deep, memory only) only when a person caused the save (`userIntentAt` within 1.5s; sync merges set
`inSyncMerge`). `undoLast()` restores only differing tasks, re-stamping `updatedAt`. Ignored while typing or with a
modal open. Tasks only.

## Recently deleted (the bin)

`binTask` deletes at once with Undo and keeps a copy in `state.bin` for 30 days (`{id, kind, label, deleted_at,
data}`), listed by the shared `openBin` sheet. Pure part (`binDelete`, `binRestore`, `binForget`, `binList`,
`mergeBin`) is inside the archive-core markers, tested by `tests/bin.test.mjs`. The bin syncs as a union per id. A
plain `{id, ts}` tombstone always wins, so a restore writes a newer `{id, ts, restored:true}`; delete for good writes
`{id, ts, gone:true}`. Themes, tags, categories and saved notes aren't binned: they ask first (`uiConfirm`).

## Board

`KANBAN_COLS` holds every column; `boardColumns()` draws Backlog, Live, Waiting, Blocked, Ongoing. `migrateColumns()`
(on load and after every merge) maps old ids: Next + In Progress → Live; Day + Evening backlogs → Backlog. Work/home is
a filter, not columns. `complete` is `offBoard: true` and never drawn, but don't delete it (archive,
`clearCompleted()` and chips look up its name). "+ Add task" in a column lands there (`modalKanbanCol`).

The board's top is one toolbar (`.board-top`): Work/Home, theme chips, Tags, the week's tally and a small Review
button with its count (`#review-banner`). Review opens by itself after the first sync on launch and after 10+ minutes
away (`promptReviewOnOpen`, `REVIEW_PROMPT_AWAY_MS`), never over another dialog.

Cards (`createBoardCard`): no theme chips (only the Admin archive shows them); priority is a 3px left border; the
title has the top row; the top-right corner is the ⋯ menu alone; everything else is the bottom row, right-aligned; a
Live task's day is a small calendar icon (`.card-day`).

## Today

Tiers bottom to top: snoozed list items, Lists, off-board, Board, **Today** (default view); Notes to the side.

- The Live column feeds it. `task.planDay` puts a Live task on a day; Live with no day is Ready. `task.planOrder` is
  the list order. No priority on Today.
- `rollOverPlan()` moves unfinished Live tasks from past days to today, top, setting `carriedFrom` (shown only in the
  opened row). `updateTask()` / `migrateColumns()` clear `planDay` when a task leaves Live; completing re-stamps it.
- One day at a time with ‹ › (`todayDay`); no week view, Ready hidden in a sheet (`#ready-modal`,
  `renderReadySheet`). Don't bring either back unasked. Past days are read-only.
- A tapped row opens `.todo-panel`: icon tiles (Tomorrow, Ready, Pick day, Blocked, Backlog | Edit), labels one or two
  words so six fit at 375px.
- Desktop drag only where `canDragTodo()` sees a mouse (`makeTodoDropList`, `dropIntoPlan`).
- Work / Home switch (`state.settings.todayFocus`, `todayFocusPass`) is separate from the board's chip mutes.
  Reordering while filtered renumbers the whole day (`nudgePlanOrder`); adding on Work makes the task Work.
- "Do on" is the plan day: saving it makes the task Live with `planDay` (a past date means today); clearing sends a
  Live task back to Ready. Older Do on tasks land on Today on their day (`checkAutoKanban`).
- Quick add and + on Today plan straight onto today (`quickAddPlanTarget`, `modalPlanDay`).

## Work or Home on a task

`task.area` is `'work' | 'home' | ''`. Read via `taskArea(t)` / `areaPass(t, f)`: with no area, any work theme means
work, else home. The task window has a Work | Home switch (`#area-picker`, `modalArea`, `setModalArea`); picking a
theme sets the side, flipping drops the other side's themes. New tasks start on the side being looked at
(`defaultArea`, then `localStorage lk-last-area`). Repeats copy `area`. AI Updates' `add_task` / `update_task` take
`area` (`ai/logic.js` mirrors `taskArea`).

## Repeats on Today

`task.recurring.onToday`: `checkRecurring()` wakes the occurrence into Live with `planDay` = its date.
`missed: 'carry' | 'skip'`: carry is the normal rollover; skip hands a past one to `missOccurrence()` (filed as
`wont-do` with `missed`, next occurrence scheduled with a deterministic id).

## The task window

Every part is its own folding section under an icon heading (`laySecParts`, `TASK_SECTIONS`, `renderTaskSections`,
`openTaskSection`): Theme, Sub-theme, Tags, Priority, Dates, Repeat, Sub-tasks, Link, Notes. A new task opens Theme and
Sub-theme; an edited one opens whatever holds a value. Full-screen on a phone (`ui-sheet page`). Rows are sideways-
scrolling chips: themes ordered by use (`layThemeOrder`), sub-themes (`renderSubThemeChips`; the hidden `<select>`
holds the value), one row per tag category (`renderTagPicker`), one tag per category. `applyTaskLayout` /
`refreshTaskLayout` only rearrange the same DOM. New fields go in a section.

## Navigation

Tabs: Today, Board, Lists, Notes. Admin has no tab: Settings has Themes / Tags / Archive / Data buttons
(`data-admin-open`, `showView`). The floating + is hidden on Admin; `main` has ~90px bottom padding. Admin › Tags
re-focuses the new input after a redraw (`data-tag-add-for`).

## Offline

Every change is saved to `localStorage` first and merged by the next pull. `loadState()` runs near the top of
`app.js`: nothing it calls may read a `const` declared further down (it throws and the board opens empty). A failed
read copies the stored board to `life-kanban-v2-unread`. No signal is the amber Offline badge (`syncState`,
`isNetworkError`), never red; `syncFetch` gives up after 20s. `sw.js` uses the shared `vendor/safety/sw-offline.js`.
Tests: `tests/offline.test.mjs`.

## Auth and the pattern

The shared gate (root `CLAUDE.md`), same as golf-tracker bar the cookie `lk_session`. `PUT /api/settings` with the
lock on and no password keeps the current hash; turning the lock off clears hash and pattern. Pattern:
`functions/api/_pattern.js`, the browser sends only the dots, the server keeps a PBKDF2 hash in
`settings.pattern_hash` and signs the same cookie. Wrong tries share one count per IP in `auth_throttle`: 5, then 15
minutes (429). "Forgot pattern?" brings back the password box. golf-tracker mirrors `_pattern.js`, `auth.js`,
`settings.js`: fix a bug in one, fix it in both.
