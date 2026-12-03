/**
 * Backing up to a file the user keeps outside the app (Files, iCloud Drive,
 * AirDrop to a computer) and restoring from one. The app's own folder is
 * deleted with the app, so a backup only helps if it's saved elsewhere.
 */
import * as DocumentPicker from 'expo-document-picker';
import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import Storage from 'expo-sqlite/kv-store';

import { addBatch, listBatch } from './batch';
import {
  BACKUP_FORMAT,
  BACKUP_VERSION,
  backupFileName,
  isBackedUpSetting,
  parseBackup,
  planRestore,
  type Backup,
  type RestorePlan,
} from './backup-logic';
import { setShowCover } from './covers';
import { batch, db, listEpisodes, notify } from './db';
import { listFollows } from './follows';
import { applyHistory, listHistory, recordWatch, saveEntry } from './history';
import { hasProgress, historyKey } from './history-logic';
import { showKey } from './library';
import { logInfo } from './log';
import { BUILD } from './report';
import { getStreamQuality } from './settings';
import { URL } from './url';

/** A backup is a few MB at most; anything far bigger isn't one. */
const MAX_FILE_BYTES = 50e6;

export function buildBackup(): Backup {
  // Bring the history up to date with the Library first (cheap, and covers anything recorded before history existed).
  const recorded = new Set(listHistory().map((h) => h.key));
  const episodes = listEpisodes();
  batch(() => {
    for (const e of episodes) if (hasProgress(e) && !recorded.has(historyKey(e.show, e.title))) recordWatch(e, e.lastPlayedAt ?? e.createdAt);
  });
  const settings: Record<string, string> = {};
  for (const key of Storage.getAllKeysSync()) {
    if (!isBackedUpSetting(key)) continue;
    const value = Storage.getItemSync(key);
    if (value !== null) settings[key] = value;
  }
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    createdAt: Date.now(),
    app: BUILD,
    history: listHistory(),
    follows: listFollows().map((f) => ({
      url: f.url,
      site: f.site,
      title: f.title,
      show: f.show,
      cover: f.cover,
      maxHeight: f.maxHeight,
      seen: safeList(f.seen),
      autoDownload: !!f.autoDownload,
      createdAt: f.createdAt,
    })),
    covers: db.getAllSync<{ key: string; url: string }>('SELECT key, url FROM show_covers').map((c) => ({ show: c.key, url: c.url })),
    settings,
    library: episodes
      .filter((e) => e.status === 'done' && e.pageUrl)
      .map((e) => ({ show: e.show, title: e.title, pageUrl: e.pageUrl! })),
  };
}

function safeList(json: string): string[] {
  try {
    const v = JSON.parse(json) as unknown;
    return Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string') : [];
  } catch {
    return [];
  }
}

/** Writes a backup and opens the share sheet to save it (Save to Files, iCloud Drive, AirDrop…). */
export async function shareBackup(): Promise<{ episodes: number; follows: number }> {
  const backup = buildBackup();
  const file = new File(Paths.cache, backupFileName(new Date()));
  if (file.exists) file.delete();
  file.create();
  file.write(JSON.stringify(backup));
  logInfo('backup', `made ${file.name}: ${backup.history.length} history, ${backup.follows.length} follows, ${backup.library.length} episodes`);
  await Sharing.shareAsync(file.uri, { mimeType: 'application/json', UTI: 'public.json', dialogTitle: 'Save your VidStash backup' });
  return { episodes: backup.history.length, follows: backup.follows.length };
}

/** Asks for a backup file and works out what restoring it would change; null if the user cancelled. */
export async function pickBackup(): Promise<RestorePlan | null> {
  const picked = await DocumentPicker.getDocumentAsync({ type: ['application/json', 'public.json', '*/*'], copyToCacheDirectory: true });
  if (picked.canceled || !picked.assets?.[0]) return null;
  const file = new File(picked.assets[0].uri);
  if ((file.size ?? 0) > MAX_FILE_BYTES) throw new Error('This file is too big to be a VidStash backup.');
  const backup = parseBackup(file.textSync());
  const historyNow = new Map(listHistory().map((h) => [h.key, { updatedAt: h.updatedAt }]));
  const havePages = new Set<string>();
  for (const e of listEpisodes()) if (e.pageUrl) havePages.add(e.pageUrl);
  for (const b of listBatch()) havePages.add(b.pageUrl);
  return planRestore(
    backup,
    {
      history: historyNow,
      followedUrls: new Set(listFollows().map((f) => f.url)),
      coveredShows: new Set(db.getAllSync<{ key: string }>('SELECT key FROM show_covers').map((c) => c.key)),
      havePages,
    },
    showKey
  );
}

/** Applies a restore plan; with `redownload`, the missing episodes go into the download queue. */
export function applyRestore(plan: RestorePlan, { redownload }: { redownload: boolean }) {
  batch(() => {
    for (const h of plan.history) saveEntry(h);
    for (const f of plan.follows) {
      db.runSync(
        `INSERT OR IGNORE INTO follows (url, site, title, show, cover, server, maxHeight, seen, autoDownload, createdAt, checkedAt)
         VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, NULL)`,
        f.url,
        f.site,
        f.title,
        f.show,
        f.cover,
        f.maxHeight,
        JSON.stringify(f.seen),
        f.autoDownload ? 1 : 0,
        f.createdAt || Date.now()
      );
    }
    for (const [key, value] of Object.entries(plan.settings)) Storage.setItemSync(key, value);
  });
  // Episodes already here pick up the restored history (only those without progress of their own).
  for (const e of listEpisodes()) applyHistory(e.id);
  for (const c of plan.covers) setShowCover(c.show, c.url, originOf(c.url));
  if (redownload && plan.missing.length) {
    addBatch(plan.missing.map((e) => ({ show: e.show, title: e.title, pageUrl: e.pageUrl, server: null, maxHeight: getStreamQuality() })));
  }
  logInfo(
    'backup',
    `restored ${plan.history.length} history, ${plan.follows.length} follows, ${plan.covers.length} posters, ` +
      `${Object.keys(plan.settings).length} settings${redownload ? `, queued ${plan.missing.length} episodes` : ''}`
  );
  notify();
}

/** Posters are fetched with their own site as the Referer (AnimeXin's Cloudflare refuses them without one). */
function originOf(url: string): string | null {
  try {
    return `${new URL(url).origin}/`;
  } catch {
    return null;
  }
}
