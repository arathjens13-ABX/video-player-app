/**
 * When the app stops opening. Installed with a free Apple ID (SideStore), the
 * app is signed for 7 days; refreshing it in SideStore before then keeps it
 * (and its downloads) working. The date is in the provisioning profile iOS
 * keeps inside the app. Pure functions here.
 */

/** Profiles valid this long or longer aren't free-account ones: no reminders needed. */
const LONG_LIVED_MS = 60 * 86_400_000;

/**
 * The ExpirationDate of a provisioning profile. The profile is a signed
 * wrapper around a readable XML plist, so the date can be read from the bytes
 * as text without unpacking the signature.
 */
export function profileExpiry(bytes: Uint8Array): Date | null {
  // Latin-1 keeps every byte as one character; the plist part is plain ASCII.
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  const m = text.match(/<key>ExpirationDate<\/key>\s*<date>([^<]{10,40})<\/date>/);
  if (!m) return null;
  const date = new Date(m[1]);
  return Number.isNaN(date.getTime()) ? null : date;
}

export type ExpiryState =
  | { kind: 'unknown' | 'long-lived' }
  | { kind: 'ok' | 'soon' | 'expired'; expires: Date; msLeft: number };

/** "soon" in the last two days, when the reminder banner shows. */
export function expiryState(expires: Date | null, now: number, signedFor?: number): ExpiryState {
  if (!expires) return { kind: 'unknown' };
  const msLeft = expires.getTime() - now;
  if ((signedFor ?? msLeft) >= LONG_LIVED_MS) return { kind: 'long-lived' };
  if (msLeft <= 0) return { kind: 'expired', expires, msLeft };
  return { kind: msLeft <= 2 * 86_400_000 ? 'soon' : 'ok', expires, msLeft };
}

/** "in 5 days", "in 20 hours", "in 40 minutes". */
export function timeLeft(ms: number): string {
  const hours = ms / 3_600_000;
  if (hours >= 48) return `in ${Math.floor(hours / 24)} days`;
  if (hours >= 2) return `in ${Math.floor(hours)} hours`;
  const minutes = Math.max(1, Math.floor(ms / 60_000));
  return `in ${minutes} minute${minutes === 1 ? '' : 's'}`;
}

/** When to remind: a day before, and three hours before (whichever are still ahead). */
export function reminderTimes(expires: Date, now: number): Date[] {
  return [24, 3].map((h) => new Date(expires.getTime() - h * 3_600_000)).filter((d) => d.getTime() > now + 60_000);
}
