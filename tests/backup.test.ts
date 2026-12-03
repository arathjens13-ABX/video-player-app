/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { backupFileName, BACKUP_FORMAT, isBackedUpSetting, parseBackup, planRestore, type Backup } from '../lib/backup-logic';
import { entryFor, findEntry, hasProgress, historyKey, lastWatchedNumbers, renamedEntry } from '../lib/history-logic';
import { showKey } from '../lib/library';

const ep = (show: string, title: string, extra: Partial<Parameters<typeof entryFor>[0]> = {}) =>
  entryFor({ show, title, pageUrl: null, watched: 0, positionSec: 0, lastPlayedAt: null, ...extra }, 1000);

test('history keys: per season show and episode number, else the title', () => {
  assert.equal(historyKey('Renegade  Immortal', 'Episode 12'), 'renegade immortal#12');
  assert.equal(historyKey('Soul Land Season 2', 'Ep 12'), 'soul land season 2#12');
  assert.equal(historyKey('Movies', 'The Special'), 'movies|the special');
  assert.notEqual(historyKey('Show Season 1', 'Episode 1'), historyKey('Show Season 2', 'Episode 1'));
});

test('history entries: matching, progress, renames and last watched', () => {
  const a = ep('Renegade Immortal', 'Episode 12', { watched: 1, pageUrl: 'https://a.test/ri-12/' });
  const b = ep('Renegade Immortal', 'Episode 14', { watched: 1 });
  const c = ep('Renegade Immortal', 'Episode 15', { positionSec: 300 });
  const byPage = new Map([[a.pageUrl!, a]]);
  const byKey = new Map([a, b, c].map((e) => [e.key, e]));
  // By page even when the title was renamed; by show and number otherwise.
  assert.equal(findEntry({ show: 'X', title: 'Renamed', pageUrl: 'https://a.test/ri-12/' }, byPage, byKey), a);
  assert.equal(findEntry({ show: 'renegade immortal', title: 'Ep 14', pageUrl: null }, byPage, byKey), b);
  assert.equal(findEntry({ show: 'Renegade Immortal', title: 'Episode 99', pageUrl: null }, byPage, byKey), undefined);
  assert.ok(hasProgress(c) && !hasProgress(ep('S', 'Episode 1')));
  const moved = renamedEntry(a, 'Xian Ni');
  assert.equal(moved.key, 'xian ni#12');
  assert.equal(moved.watched, 1);
  assert.deepEqual([...lastWatchedNumbers([a, b, c])], [['renegade immortal', 14]]);
});

const SAMPLE: Backup = {
  format: BACKUP_FORMAT,
  version: 1,
  createdAt: 5,
  app: '1.0 (abc)',
  history: [
    { ...ep('Renegade Immortal', 'Episode 12', { watched: 1 }), updatedAt: 2000 },
    { ...ep('Renegade Immortal', 'Episode 13', { positionSec: 30 }), updatedAt: 500 },
  ],
  follows: [
    {
      url: 'https://animexin.dev/anime/renegade-immortal/',
      site: 'animexin',
      title: 'Renegade Immortal',
      show: 'Renegade Immortal',
      cover: 'https://animexin.dev/c.jpg',
      maxHeight: 720,
      seen: ['https://animexin.dev/ri-12/'],
      autoDownload: true,
      createdAt: 1,
    },
  ],
  covers: [{ show: 'Renegade Immortal', url: 'https://animexin.dev/c.jpg' }],
  settings: { 'settings.streamQuality': '720', 'settings.introSkip.renegade immortal': '95' },
  library: [
    { show: 'Renegade Immortal', title: 'Episode 12', pageUrl: 'https://animexin.dev/ri-12/' },
    { show: 'Renegade Immortal', title: 'Episode 13', pageUrl: 'https://animexin.dev/ri-13/' },
    { show: 'Renegade Immortal', title: 'Episode 13 again', pageUrl: 'https://animexin.dev/ri-13/' },
  ],
};

test('a backup reads back the same', () => {
  assert.deepEqual(parseBackup(JSON.stringify(SAMPLE)), SAMPLE);
});

test('bad files are refused clearly; bad parts are dropped', () => {
  assert.throws(() => parseBackup('not json'), /isn’t a VidStash backup/);
  assert.throws(() => parseBackup('{"format":"other"}'), /isn’t a VidStash backup/);
  assert.throws(() => parseBackup('[]'), /isn’t a VidStash backup/);
  assert.throws(() => parseBackup(JSON.stringify({ ...SAMPLE, version: 99 })), /newer version/);
  const messy = parseBackup(
    JSON.stringify({
      ...SAMPLE,
      history: [SAMPLE.history[0], { key: 'x' }, null, 'junk', { ...SAMPLE.history[1], pageUrl: 'javascript:alert(1)' }],
      follows: [{ ...SAMPLE.follows[0], url: 'file:///etc/passwd' }, SAMPLE.follows[0], { title: 'no url' }],
      covers: [{ show: 'A', url: 'data:image/png;base64,AAAA' }, SAMPLE.covers[0]],
      settings: { ...SAMPLE.settings, 'batch.paused': '1', 'settings.x': 5 },
      library: [{ show: 'A', title: 'B', pageUrl: 'ftp://x' }, ...SAMPLE.library],
    })
  );
  assert.equal(messy.history.length, 2);
  assert.equal(messy.history[1].pageUrl, null); // a non-web link is dropped, the entry kept
  assert.deepEqual(messy.follows, SAMPLE.follows);
  assert.deepEqual(messy.covers, SAMPLE.covers);
  assert.deepEqual(messy.settings, SAMPLE.settings);
  assert.equal(messy.library.length, 3);
  assert.ok(isBackedUpSetting('settings.subtitles') && isBackedUpSetting('browser.recent') && !isBackedUpSetting('batch.paused'));
});

test('restoring only adds: newer history, new follows and posters, missing episodes once', () => {
  const plan = planRestore(
    SAMPLE,
    {
      history: new Map([
        [SAMPLE.history[0].key, { updatedAt: 1000 }], // older here: the backup's wins
        [SAMPLE.history[1].key, { updatedAt: 900 }], // newer here: kept
      ]),
      followedUrls: new Set(),
      coveredShows: new Set(['renegade immortal']),
      havePages: new Set(['https://animexin.dev/ri-12/']),
    },
    showKey
  );
  assert.deepEqual(plan.history.map((h) => h.title), ['Episode 12']);
  assert.equal(plan.follows.length, 1);
  assert.equal(plan.covers.length, 0);
  assert.deepEqual(plan.missing.map((e) => e.pageUrl), ['https://animexin.dev/ri-13/']);
  assert.deepEqual(plan.settings, SAMPLE.settings);
});

test('backup file names use the local date', () => {
  assert.equal(backupFileName(new Date(2026, 11, 3, 23, 59)), 'VidStash backup 2026-12-03.json');
});
