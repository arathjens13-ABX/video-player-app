/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { cleanupPlan, episodesAhead, isExpiredLink, overLimit, RECENTLY_PLAYED_MS } from '../lib/autopilot-logic';

const eps = [5, 1, 2, 3, 3, 4, null, 6].map((number, i) => ({ number, url: `u${i}` }));

test('keeps the next episodes after the last one watched', () => {
  assert.deepEqual(episodesAhead(eps, 2, 2).map((e) => e.number), [3, 4]);
  assert.deepEqual(episodesAhead(eps, 5, 3).map((e) => e.number), [6]);
  assert.deepEqual(episodesAhead(eps, 6, 3), []);
  assert.deepEqual(episodesAhead(eps, undefined, 3), [], 'a show not started yet gets nothing ahead');
  assert.deepEqual(episodesAhead(eps, 2, 0), [], 'off');
  assert.deepEqual(episodesAhead(eps, 2.5, 1).map((e) => e.number), [3]);
});

const DAY = 86_400_000;
const NOW = 100 * DAY;
const GB = 1e9;
const ep = (id: number, watched: number, daysAgo: number | null, bytes = GB, status = 'done') => ({
  id,
  status,
  watched,
  lastPlayedAt: daysAgo === null ? null : NOW - daysAgo * DAY,
  createdAt: NOW - 50 * DAY,
  bytes,
});

test('cleans watched episodes after some days, never unwatched or unfinished ones', () => {
  const list = [ep(1, 1, 10), ep(2, 1, 2), ep(3, 0, 30), ep(4, 1, 20, GB, 'error'), ep(5, 1, null)];
  assert.deepEqual(cleanupPlan(list, { afterDays: 7, limitBytes: 0, now: NOW }).ids, [5, 1]);
  assert.deepEqual(cleanupPlan(list, { afterDays: 0, limitBytes: 0, now: NOW }).ids, [], 'off');
});

test('the storage limit deletes the longest-ago watched first, only as many as needed', () => {
  const list = [ep(1, 1, 3, 2 * GB), ep(2, 1, 9, 2 * GB), ep(3, 0, 30, 5 * GB), ep(4, 1, 1, 2 * GB)];
  // 11 GB in all, limit 8: deleting #2 (watched longest ago) gets to 9, then #1 to 7.
  const plan = cleanupPlan(list, { afterDays: 0, limitBytes: 8 * GB, now: NOW });
  assert.deepEqual(plan.ids, [2, 1]);
  assert.equal(plan.bytes, 4 * GB);
  // Unwatched alone over the limit: nothing to delete.
  assert.deepEqual(cleanupPlan([ep(3, 0, 30, 9 * GB)], { afterDays: 0, limitBytes: 8 * GB, now: NOW }).ids, []);
});

test('an episode played in the last hour is left alone', () => {
  const justNow = { ...ep(1, 1, 0, 9 * GB), lastPlayedAt: NOW - RECENTLY_PLAYED_MS / 2 };
  assert.deepEqual(cleanupPlan([justNow], { afterDays: 0, limitBytes: GB, now: NOW }).ids, []);
});

test('limits and expired links', () => {
  assert.ok(overLimit(10 * GB, 10 * GB) && !overLimit(9 * GB, 10 * GB) && !overLimit(99 * GB, 0));
  assert.ok(isExpiredLink('HTTP 403 Forbidden') && isExpiredLink('Status 410') && !isExpiredLink('HTTP 500'));
});
