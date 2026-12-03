/**
 * Reminds you to refresh VidStash in SideStore before its 7-day signature runs
 * out: a banner in the last two days, and notifications a day and three hours
 * before. Expired apps don't open until refreshed (downloads are kept).
 */
import { File, Paths } from 'expo-file-system';
import * as Notifications from 'expo-notifications';
import Storage from 'expo-sqlite/kv-store';
import { Platform } from 'react-native';

import { expiryState, profileExpiry, reminderTimes, type ExpiryState } from './expiry-logic';
import { askForNotifications } from './follow-runner';
import { logInfo, logWarn } from './log';

const SCHEDULED_KEY = 'expiry.reminders';

let cached: Date | null | undefined;

/** When this install stops opening, from the profile SideStore put in the app; null if there isn't one (development builds). */
export function appExpiry(): Date | null {
  if (cached !== undefined) return cached;
  cached = null;
  if (Platform.OS !== 'ios') return cached;
  try {
    const file = new File(Paths.bundle, 'embedded.mobileprovision');
    if (file.exists) cached = profileExpiry(file.bytesSync());
  } catch (e) {
    logWarn('expiry', 'couldn’t read the app’s profile:', e);
  }
  return cached;
}

export function currentExpiry(now = Date.now()): ExpiryState {
  return expiryState(appExpiry(), now);
}

/** Schedules the reminders for this install's expiry date (once per date; a refresh brings a new date). */
export async function scheduleExpiryReminders() {
  const state = currentExpiry();
  if (state.kind !== 'ok' && state.kind !== 'soon') return;
  const stamp = state.expires.toISOString();
  let previous: { stamp: string; ids: string[] } | null = null;
  try {
    previous = JSON.parse(Storage.getItemSync(SCHEDULED_KEY) ?? 'null');
  } catch {
    previous = null;
  }
  if (previous?.stamp === stamp) return;
  if (!(await askForNotifications())) return;
  for (const id of previous?.ids ?? []) await Notifications.cancelScheduledNotificationAsync(id).catch(() => {});
  const ids: string[] = [];
  for (const at of reminderTimes(state.expires, Date.now())) {
    ids.push(
      await Notifications.scheduleNotificationAsync({
        content: {
          title: 'Refresh VidStash in SideStore',
          body: `VidStash stops opening ${state.expires.getTime() - at.getTime() >= 86_400_000 ? 'tomorrow' : 'in 3 hours'}. Open SideStore and tap Refresh; your downloads are kept.`,
        },
        trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: at },
      })
    );
  }
  Storage.setItemSync(SCHEDULED_KEY, JSON.stringify({ stamp, ids }));
  logInfo('expiry', `app expires ${stamp}; ${ids.length} reminders set`);
}
