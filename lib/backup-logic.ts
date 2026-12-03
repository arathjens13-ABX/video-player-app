/**
 * The backup file: watch history, followed shows, posters, settings and the
 * list of downloaded episodes (so a reinstalled app can download them again).
 * Videos themselves are not in it. Pure functions: building, checking a file
 * someone picked, and working out what a restore changes.
 */
import type { HistoryEntry } from './history-logic';

export const BACKUP_FORMAT = 'vidstash-backup';
export const BACKUP_VERSION = 1;
/** Far above any real library; keeps a bad file from swamping the phone. */
const MAX_ITEMS = 100_000;
const MAX_TEXT = 2000;

export type BackupFollow = {
  url: string;
  site: string;
  title: string;
  show: string;
  cover: string | null;
  maxHeight: number;
  seen: string[];
  autoDownload: boolean;
  createdAt: number;
};

export type BackupEpisode = { show: string; title: string; pageUrl: string };

export type Backup = {
  format: typeof BACKUP_FORMAT;
  version: number;
  createdAt: number;
  app: string;
  history: HistoryEntry[];
  follows: BackupFollow[];
  covers: { show: string; url: string }[];
  settings: Record<string, string>;
  /** Downloaded episodes that have a page to download them from again. */
  library: BackupEpisode[];
};

/** Settings worth carrying over: preferences, intro lengths, recent sites. Not queue state or temporary flags. */
export function isBackedUpSetting(key: string): boolean {
  return key.startsWith('settings.') || key === 'browser.recent';
}

const text = (v: unknown, max = MAX_TEXT): string | null => (typeof v === 'string' && v.length <= max ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const httpUrl = (v: unknown): string | null => {
  const s = text(v);
  return s && /^https?:\/\//i.test(s) ? s : null;
};
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v.slice(0, MAX_ITEMS) : []);
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

function readHistory(v: unknown): HistoryEntry | null {
  const o = obj(v);
  if (!o) return null;
  const key = text(o.key);
  const show = text(o.show);
  const title = text(o.title);
  const showKey = text(o.showKey);
  const updatedAt = num(o.updatedAt);
  if (!key || !show || !title || !showKey || updatedAt === null) return null;
  return {
    key,
    showKey,
    show,
    title,
    number: num(o.number),
    pageUrl: httpUrl(o.pageUrl),
    watched: o.watched ? 1 : 0,
    positionSec: Math.max(0, num(o.positionSec) ?? 0),
    lastPlayedAt: num(o.lastPlayedAt),
    updatedAt,
  };
}

function readFollow(v: unknown): BackupFollow | null {
  const o = obj(v);
  if (!o) return null;
  const url = httpUrl(o.url);
  const title = text(o.title);
  const show = text(o.show);
  if (!url || !title || !show) return null;
  return {
    url,
    site: text(o.site) ?? '',
    title,
    show,
    cover: httpUrl(o.cover),
    maxHeight: num(o.maxHeight) ?? 720,
    seen: list(o.seen).map(httpUrl).filter((s): s is string => !!s),
    autoDownload: o.autoDownload !== false,
    createdAt: num(o.createdAt) ?? 0,
  };
}

/** Reads a backup file, keeping what's well-formed. Throws if it isn't a VidStash backup at all. */
export function parseBackup(json: string): Backup {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new Error('This file isn’t a VidStash backup (it isn’t readable).');
  }
  const o = obj(raw);
  if (!o || o.format !== BACKUP_FORMAT) throw new Error('This file isn’t a VidStash backup.');
  const version = num(o.version) ?? 0;
  if (version > BACKUP_VERSION) throw new Error('This backup was made by a newer version of VidStash. Update the app, then try again.');
  const settings: Record<string, string> = {};
  for (const [k, v] of Object.entries(obj(o.settings) ?? {}).slice(0, 1000)) {
    const value = text(v, 100_000);
    if (isBackedUpSetting(k) && value !== null) settings[k] = value;
  }
  return {
    format: BACKUP_FORMAT,
    version,
    createdAt: num(o.createdAt) ?? 0,
    app: text(o.app) ?? '',
    history: list(o.history).map(readHistory).filter((h): h is HistoryEntry => !!h),
    follows: list(o.follows).map(readFollow).filter((f): f is BackupFollow => !!f),
    covers: list(o.covers)
      .map((c) => ({ show: text(obj(c)?.show), url: httpUrl(obj(c)?.url) }))
      .filter((c): c is { show: string; url: string } => !!c.show && !!c.url),
    settings,
    library: list(o.library)
      .map((e) => ({ show: text(obj(e)?.show), title: text(obj(e)?.title), pageUrl: httpUrl(obj(e)?.pageUrl) }))
      .filter((e): e is BackupEpisode => !!e.show && !!e.title && !!e.pageUrl),
  };
}

export type CurrentState = {
  /** Current history, by key, with when each changed. */
  history: Map<string, Pick<HistoryEntry, 'updatedAt'>>;
  followedUrls: Set<string>;
  coveredShows: Set<string>;
  /** Pages already in the Library or the download queue. */
  havePages: Set<string>;
};

export type RestorePlan = {
  history: HistoryEntry[];
  follows: BackupFollow[];
  covers: { show: string; url: string }[];
  settings: Record<string, string>;
  /** Episodes from the backed-up Library that aren't here: offered for downloading again. */
  missing: BackupEpisode[];
};

/**
 * What restoring changes. Nothing here is deleted: history entries are taken
 * when newer than (or missing from) this phone's, follows and posters are
 * added, and settings are set to the backup's.
 */
export function planRestore(backup: Backup, current: CurrentState, showKey: (show: string) => string): RestorePlan {
  const seenPages = new Set(current.havePages);
  return {
    history: backup.history.filter((h) => {
      const mine = current.history.get(h.key);
      return !mine || mine.updatedAt < h.updatedAt;
    }),
    follows: backup.follows.filter((f) => !current.followedUrls.has(f.url)),
    covers: backup.covers.filter((c) => !current.coveredShows.has(showKey(c.show))),
    settings: backup.settings,
    missing: backup.library.filter((e) => !seenPages.has(e.pageUrl) && !!seenPages.add(e.pageUrl)),
  };
}

/** "VidStash backup 2026-12-03.json" in the phone's local time. */
export function backupFileName(at: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `VidStash backup ${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}.json`;
}
