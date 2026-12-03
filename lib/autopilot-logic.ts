/**
 * Autopilot (pure parts): which episodes to keep downloaded ahead of where you
 * are in a followed show, and which watched episodes to delete to stay inside
 * the storage limit. Only watched episodes are ever deleted.
 */

/** Settings choices. 0 = off. */
export const KEEP_AHEAD_OPTIONS = [0, 1, 2, 3, 5] as const;
export const CLEAN_AFTER_DAYS_OPTIONS = [0, 1, 3, 7, 14] as const;
export const STORAGE_LIMIT_GB_OPTIONS = [0, 10, 20, 50, 100] as const;

/** An episode played in the last hour is never deleted (it may be on screen). */
export const RECENTLY_PLAYED_MS = 60 * 60_000;
const DAY_MS = 24 * 60 * 60_000;

/**
 * The next `ahead` episodes after the last one watched, in order. Nothing when
 * nothing of the show has been watched yet (the show hasn't been started).
 */
export function episodesAhead<T extends { number: number | null }>(online: T[], lastWatched: number | undefined, ahead: number): T[] {
  if (ahead <= 0 || lastWatched === undefined) return [];
  return online
    .filter((e): e is T & { number: number } => e.number !== null && e.number > lastWatched)
    .sort((a, b) => a.number - b.number)
    .filter((e, i, list) => i === 0 || list[i - 1].number !== e.number)
    .slice(0, ahead);
}

export type CleanCandidate = { id: number; status: string; watched: number; lastPlayedAt: number | null; createdAt: number; bytes: number };

export type CleanRules = { afterDays: number; limitBytes: number; now: number };

/**
 * Watched episodes to delete: those watched more than `afterDays` ago, then,
 * while the Library is over `limitBytes`, the longest-ago watched ones. Never
 * an unwatched episode, an unfinished download, or one played in the last hour.
 */
export function cleanupPlan(episodes: CleanCandidate[], rules: CleanRules): { ids: number[]; bytes: number } {
  const done = episodes.filter((e) => e.status === 'done');
  const watchedAt = (e: CleanCandidate) => e.lastPlayedAt ?? e.createdAt;
  const deletable = done
    .filter((e) => e.watched && rules.now - watchedAt(e) > RECENTLY_PLAYED_MS)
    .sort((a, b) => watchedAt(a) - watchedAt(b));
  const chosen = new Set<number>();
  if (rules.afterDays > 0) {
    for (const e of deletable) if (rules.now - watchedAt(e) > rules.afterDays * DAY_MS) chosen.add(e.id);
  }
  if (rules.limitBytes > 0) {
    let total = done.filter((e) => !chosen.has(e.id)).reduce((n, e) => n + e.bytes, 0);
    for (const e of deletable) {
      if (total <= rules.limitBytes) break;
      if (chosen.has(e.id)) continue;
      chosen.add(e.id);
      total -= e.bytes;
    }
  }
  const ids = deletable.filter((e) => chosen.has(e.id)).map((e) => e.id);
  return { ids, bytes: done.filter((e) => chosen.has(e.id)).reduce((n, e) => n + e.bytes, 0) };
}

/** Whether a Library over its limit (after cleaning) should hold off downloading ahead. */
export function overLimit(totalBytes: number, limitBytes: number): boolean {
  return limitBytes > 0 && totalBytes >= limitBytes;
}

/** A download failed because its link expired (worth finding the video again from its page). */
export function isExpiredLink(message: string): boolean {
  return /\b(401|403|404|410)\b/.test(message);
}
