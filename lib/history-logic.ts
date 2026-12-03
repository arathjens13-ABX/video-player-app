/**
 * Watch history that outlives the video files: what was watched and where you
 * stopped, per episode. Deleting an episode (or reinstalling the app and
 * restoring a backup) keeps it, so re-downloaded episodes come back marked and
 * automatic downloads know what you've already seen. Pure functions here.
 */
import { episodeNumber, showKey } from './library';

export type HistoryEntry = {
  /** showKey + episode number ("renegade immortal#12"), or + title when there's no number. */
  key: string;
  showKey: string;
  show: string;
  title: string;
  number: number | null;
  pageUrl: string | null;
  watched: number;
  positionSec: number;
  lastPlayedAt: number | null;
  /** When this entry last changed (ms): the newer of two copies wins. */
  updatedAt: number;
};

export type Watchable = { show: string; title: string; pageUrl: string | null; watched: number; positionSec: number; lastPlayedAt: number | null };

export function historyKey(show: string, title: string): string {
  const n = episodeNumber(title);
  return n !== null ? `${showKey(show)}#${n}` : `${showKey(show)}|${title.trim().replace(/\s+/g, ' ').toLowerCase()}`;
}

export function entryFor(e: Watchable, updatedAt: number): HistoryEntry {
  return {
    key: historyKey(e.show, e.title),
    showKey: showKey(e.show),
    show: e.show,
    title: e.title,
    number: episodeNumber(e.title),
    pageUrl: e.pageUrl,
    watched: e.watched ? 1 : 0,
    positionSec: Math.max(0, e.positionSec || 0),
    lastPlayedAt: e.lastPlayedAt ?? null,
    updatedAt,
  };
}

/** Whether an episode has anything worth remembering (watched, started or opened). */
export function hasProgress(e: Pick<Watchable, 'watched' | 'positionSec' | 'lastPlayedAt'>): boolean {
  return !!e.watched || e.positionSec > 0 || !!e.lastPlayedAt;
}

/** The history entry for an episode: by its page first (survives renamed titles), then by show and number. */
export function findEntry(
  e: Pick<Watchable, 'show' | 'title' | 'pageUrl'>,
  byPage: Map<string, HistoryEntry>,
  byKey: Map<string, HistoryEntry>
): HistoryEntry | undefined {
  return (e.pageUrl ? byPage.get(e.pageUrl) : undefined) ?? byKey.get(historyKey(e.show, e.title));
}

/** The entry an episode was renamed into: same episode, new show name. */
export function renamedEntry(entry: HistoryEntry, newShow: string): HistoryEntry {
  return { ...entry, show: newShow, showKey: showKey(newShow), key: historyKey(newShow, entry.title) };
}

/** Highest watched episode number per show (by showKey), for "keep the next ones ready". */
export function lastWatchedNumbers(entries: Pick<HistoryEntry, 'showKey' | 'number' | 'watched'>[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const e of entries) {
    if (!e.watched || e.number === null) continue;
    out.set(e.showKey, Math.max(out.get(e.showKey) ?? -Infinity, e.number));
  }
  return out;
}
