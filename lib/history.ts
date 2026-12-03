/**
 * Keeps the watch history (lib/history-logic.ts) in the database: every change
 * to an episode's watched state or position is recorded, new downloads pick up
 * what was recorded for them, and renaming a series moves its history along.
 */
import Storage from 'expo-sqlite/kv-store';

import { batch, db, getEpisode, listEpisodes, setWatchChangeHandler, type Episode } from './db';
import { entryFor, findEntry, hasProgress, renamedEntry, type HistoryEntry } from './history-logic';
import { showKey } from './library';

const SEEDED_KEY = 'history.seeded';

export function listHistory(): HistoryEntry[] {
  return db.getAllSync<HistoryEntry>('SELECT * FROM watch_history');
}

export function saveEntry(h: HistoryEntry) {
  db.runSync(
    `INSERT OR REPLACE INTO watch_history (key, showKey, show, title, number, pageUrl, watched, positionSec, lastPlayedAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    h.key,
    h.showKey,
    h.show,
    h.title,
    h.number,
    h.pageUrl,
    h.watched,
    h.positionSec,
    h.lastPlayedAt,
    h.updatedAt
  );
}

/** Records an episode's current watched state and position. */
export function recordWatch(e: Episode, at = Date.now()) {
  saveEntry(entryFor(e, at));
}

/** A new download gets the watched state and position recorded for it before (if any). */
export function applyHistory(id: number) {
  const e = getEpisode(id);
  if (!e || hasProgress(e)) return;
  const byPage = new Map<string, HistoryEntry>();
  if (e.pageUrl) {
    const row = db.getFirstSync<HistoryEntry>('SELECT * FROM watch_history WHERE pageUrl = ?', e.pageUrl);
    if (row) byPage.set(e.pageUrl, row);
  }
  const byKey = new Map(db.getAllSync<HistoryEntry>('SELECT * FROM watch_history WHERE showKey = ?', showKey(e.show)).map((h) => [h.key, h]));
  const h = findEntry(e, byPage, byKey);
  if (!h || !hasProgress(h)) return;
  // Silent on purpose: this isn't a new change, so it mustn't bump the entry's time.
  db.runSync('UPDATE episodes SET watched = ?, positionSec = ?, lastPlayedAt = ? WHERE id = ?', h.watched, h.positionSec, h.lastPlayedAt, id);
}

/** Moves the history of a show name to another (series rename or merge). */
export function renameHistory(fromShow: string, toShow: string) {
  const rows = db.getAllSync<HistoryEntry>('SELECT * FROM watch_history WHERE showKey = ?', showKey(fromShow));
  for (const h of rows) {
    db.runSync('DELETE FROM watch_history WHERE key = ?', h.key);
    saveEntry(renamedEntry(h, toShow));
  }
}

/** Once: the Library's existing progress becomes history. Afterwards every change is recorded as it happens. */
function seed() {
  try {
    if (Storage.getItemSync(SEEDED_KEY)) return;
    batch(() => {
      for (const e of listEpisodes()) if (hasProgress(e)) recordWatch(e, e.lastPlayedAt ?? e.createdAt);
    });
    Storage.setItemSync(SEEDED_KEY, '1');
  } catch {
    // Tried again next launch.
  }
}

const watchListeners = new Set<(e: Episode) => void>();

/** Called after an episode's watched state or position is recorded (often: positions update while playing). */
export function onWatchRecorded(listener: (e: Episode) => void) {
  watchListeners.add(listener);
  return () => {
    watchListeners.delete(listener);
  };
}

setWatchChangeHandler((id) => {
  const e = getEpisode(id);
  if (!e) return;
  recordWatch(e);
  watchListeners.forEach((l) => {
    try {
      l(e);
    } catch {
      // A listener's problem isn't the history's.
    }
  });
});
seed();
