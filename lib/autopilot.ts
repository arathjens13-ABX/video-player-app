/**
 * Autopilot: deletes watched episodes (after some days, or to stay under a
 * storage limit), remembers which server worked for each show, and keeps
 * track of what's been watched per show for "keep the next ones ready"
 * (lib/follows.ts). Every part is a Settings choice; deleting is off unless
 * switched on, and only ever touches watched episodes.
 */
import Storage from 'expo-sqlite/kv-store';
import { AppState } from 'react-native';

import { cleanupPlan } from './autopilot-logic';
import { db, listEpisodes, subscribe } from './db';
import { remove, videoFile } from './downloads';
import { formatBytes } from './format';
import { showKey } from './library';
import { logInfo, logWarn } from './log';
import { getAutopilot } from './settings';

const GB = 1e9;
const SERVER_PREFIX = 'server.learned.';
const LAST_CLEAN_KEY = 'autopilot.lastClean';

/** Highest episode number watched in a show (by Library name), from the watch history. */
export function lastWatched(show: string): number | undefined {
  const row = db.getFirstSync<{ n: number | null }>(
    'SELECT MAX(number) AS n FROM watch_history WHERE showKey = ? AND watched = 1',
    showKey(show)
  );
  return row?.n ?? undefined;
}

function fileBytes(e: { fileName: string }): number {
  try {
    return videoFile(e).size ?? 0;
  } catch {
    return 0;
  }
}

/** Space the Library's finished videos take. */
export function libraryBytes(): number {
  return listEpisodes()
    .filter((e) => e.status === 'done')
    .reduce((n, e) => n + fileBytes(e), 0);
}

export function storageLimitBytes(): number {
  return getAutopilot('storageLimitGB') * GB;
}

/** The server that last worked for a show ("Hardsub English Dailymotion AX"), tried first next time. */
export function learnedServer(show: string): string | null {
  try {
    return Storage.getItemSync(SERVER_PREFIX + showKey(show));
  } catch {
    return null;
  }
}

export function learnServer(show: string, label: string | null | undefined) {
  if (!label || label.startsWith('Current player')) return;
  try {
    if (Storage.getItemSync(SERVER_PREFIX + showKey(show)) === label) return;
    Storage.setItemSync(SERVER_PREFIX + showKey(show), label);
    logInfo('autopilot', `${show}: will try “${label}” first`);
  } catch {
    // Not remembered; every server is still tried.
  }
}

/** What the last automatic clean did, for Settings. */
export function lastClean(): { at: number; count: number; bytes: number } | null {
  try {
    const v = JSON.parse(Storage.getItemSync(LAST_CLEAN_KEY) ?? 'null') as { at: number; count: number; bytes: number } | null;
    return v && typeof v.at === 'number' ? v : null;
  } catch {
    return null;
  }
}

/** Deletes watched episodes the Settings rules say to. Returns how many. */
export function runCleanup(now = Date.now()): number {
  const afterDays = getAutopilot('cleanAfterDays');
  const limitBytes = storageLimitBytes();
  if (!afterDays && !limitBytes) return 0;
  const episodes = listEpisodes();
  const plan = cleanupPlan(
    episodes.map((e) => ({ ...e, bytes: e.status === 'done' ? fileBytes(e) : 0 })),
    { afterDays, limitBytes, now }
  );
  if (!plan.ids.length) return 0;
  const byId = new Map(episodes.map((e) => [e.id, e]));
  for (const id of plan.ids) {
    const e = byId.get(id);
    logInfo('autopilot', `deleting watched ${e?.show ?? ''} ${e?.title ?? id}`);
    try {
      remove(id);
    } catch (err) {
      logWarn('autopilot', `couldn’t delete #${id}:`, err);
    }
  }
  logInfo('autopilot', `cleaned ${plan.ids.length} watched episodes, ${formatBytes(plan.bytes)}`);
  try {
    Storage.setItemSync(LAST_CLEAN_KEY, JSON.stringify({ at: now, count: plan.ids.length, bytes: plan.bytes }));
  } catch {
    // Only for display.
  }
  return plan.ids.length;
}

let started = false;
let timer: ReturnType<typeof setTimeout> | null = null;

/** Cleans a minute after things settle (downloads finishing, episodes watched), at launch and on return to the app. */
function schedule(delayMs = 60_000) {
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    try {
      runCleanup();
    } catch (e) {
      logWarn('autopilot', 'clean failed:', e);
    }
  }, delayMs);
}

export function initAutopilot() {
  if (started) return;
  started = true;
  schedule(15_000);
  subscribe(() => schedule());
  AppState.addEventListener('change', (state) => {
    if (state === 'active') schedule(15_000);
  });
}
