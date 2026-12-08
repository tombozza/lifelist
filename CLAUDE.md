# Life Kanban

Tom's personal life-admin board: Today, Board, Lists, Notes. Vanilla JS PWA, no build step, on Cloudflare Pages with
Pages Functions over D1 `life-kanban-db`. Live: https://life-kanban.pages.dev. Repo `tombozza/lifelist`.
History and status: `docs/HANDOVER.md`. How each feature works (themes, tags, notes, Today, the bin, undo, the task
window, the pattern lock): `docs/REFERENCE.md`, read only when the task touches it. `app.js` is very large: search it
for the function you need rather than reading it whole.

## Run, test, deploy

```bash
npx wrangler pages dev .                                  # local, with functions
node --test tests/*.test.mjs
npx wrangler d1 migrations apply life-kanban-db --local   # or --remote
./deploy.sh                                               # the only way to deploy
```

- Pushing to GitHub publishes nothing; `deploy.sh` is a direct upload that stages only the site files plus
  `functions/` (deploying the root would upload `.claude/`). A new top-level asset must be added to its `cp` lines.
- Bump `CACHE_NAME` in `sw.js` on every asset change.
- `AUTH_SECRET` is a Pages secret: it only takes effect on the next deploy.

## Sync rules (each one cost Tom data once)

- The whole state is one blob (`/api/sync/:code`). A save carries `x-base-version`; the server answers 409 if another
  device saved since, and `pushToCloud` pulls, merges and pushes again. Requests without the header get 409 (except
  the `-inbox` row).
- **A migration must never stamp `*UpdatedAt` with `Date.now()`.** Seeded defaults are not an edit.
- **A device that hasn't edited a wholesale-synced field never pushes its defaults:** the pull guard is
  `remote newer || !local stamp` (tags, themes, saved notes).
- **A per-device "already migrated" flag cannot guard shared data.**
- **Housekeeping never stamps `updatedAt`** (`rollOverPlan()`, `missOccurrence()`): every device works it out itself.
- `migrateColumns()`, `recoverOrphanTags()` and `recoverOrphanThemes()` run after every sync merge; keep them.

## Other rules that matter

- Read a task's themes and side through the accessors (`taskThemeIds`, `taskArea`, `areaPass`), never off the task.
- Tag ids come from `newTagId()`, never a truncated `genId()`.
- `loadState()` runs near the top of `app.js`: nothing it calls may read a `const` declared further down.
- Don't delete the hidden `complete` column; don't bring back a week view, theme chips on cards, or Ready on Today's
  main screen.
- No browser `confirm()`/`alert()`: use `uiConfirm`, `uiAsk`, `uiToast` from `vendor/chassis/ui.js`.
- The lock and the pattern stay off until Tom sets them himself. golf-tracker shares the auth files: fix both.
- When a screen changes, change its guide in `help/help.js`. `vendor/` is synced from `sites/_shared/`: edit there.
- AI Updates: change `ai/schema.js`, `ai/guide.md` and `ai/logic.js` together, per `sites/ai-updates/MAINTAINING.md`.

## Map

| File | What |
|---|---|
| `app.js` | All client logic (about 300 KB): state, sync, every view, the task window |
| `index.html`, `styles.css` | The page and its own styles |
| `sw.js` | Service worker (offline, `CACHE_NAME`) |
| `functions/_middleware.js` | Edge gate for `/api/*` |
| `functions/api/` | `_lib.js` helpers, `auth.js` sign-in, `settings.js` lock settings, `_pattern.js`, `sync/[code].js` the state sync |
| `ai/` | AI Updates: `schema.js` contract, `guide.md` for ChatGPT, `logic.js` pure logic, `updates.js` the sheet |
| `help/help.js` | Settings › Help guides |
| `tests/` | `node --test` suites: AI, archive, bin, lock, offline, pattern, restore, usability, work log |
| `migrations/d1/` | D1 schema; `scripts/seed-d1.mjs` seeds it |
| `vendor/` | Shared copies (chassis, magic, ai-protocol, safety) |
| `deploy.sh` | Stages and deploys |
