// Work log (app.js, between the worklog-core markers): entries sync as a union
// per id, the newest edit wins, and a delete or its Undo sticks on every device.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
const core = src.slice(src.indexOf('// >>> worklog-core'), src.indexOf('// <<< worklog-core'));
const W = new Function(core + '; return { WORK_STATUSES, mergeWorkLog, workLogAhead, workLogEntries, normTag, workLogTags, workLogStatuses };')();

const e = (id, at, extra = {}) => ({ id, tag: 'D1', status: '', note: 'n', at, updatedAt: at, ...extra });

test('two devices adding notes end up with both', () => {
  const a = [e('a', 1)], b = [e('b', 2)];
  assert.deepEqual(W.mergeWorkLog(a, b).map(x => x.id).sort(), ['a', 'b']);
  assert.equal(W.workLogAhead(a, b), true);
});

test('the newer edit wins, and a delete sticks', () => {
  const old = [e('a', 1)];
  const edited = [e('a', 1, { note: 'changed', updatedAt: 5 })];
  assert.equal(W.mergeWorkLog(old, edited)[0].note, 'changed');
  assert.equal(W.mergeWorkLog(edited, old)[0].note, 'changed');
  const gone = [e('a', 1, { deleted: true, updatedAt: 6 })];
  assert.equal(W.workLogEntries(W.mergeWorkLog(edited, gone)).length, 0);
  const undone = [e('a', 1, { deleted: false, updatedAt: 7 })];
  assert.equal(W.workLogEntries(W.mergeWorkLog(gone, undone)).length, 1);
});

test('a cloud copy from an older app (no work log) is pushed back to', () => {
  assert.equal(W.workLogAhead([e('a', 1)], undefined), true);
  assert.deepEqual(W.mergeWorkLog([e('a', 1)], undefined).map(x => x.id), ['a']);
  assert.equal(W.workLogAhead([e('a', 1)], [e('a', 1)]), false);
});

test('briefs come newest first, statuses keep the spreadsheet order then extras', () => {
  const log = [e('a', 1, { tag: 'D184' }), e('b', 3, { tag: 'R12', status: 'On hold' }), e('c', 2, { tag: 'D184', status: 'in progress' })];
  assert.deepEqual(W.workLogTags(log), ['R12', 'D184']);
  const st = W.workLogStatuses(log);
  assert.equal(st.length, W.WORK_STATUSES.length + 1);
  assert.equal(st.at(-1), 'On hold');
  assert.equal(W.normTag('  d 184 '), 'D 184');
});
