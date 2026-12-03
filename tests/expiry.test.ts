/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { expiryState, profileExpiry, reminderTimes, timeLeft } from '../lib/expiry-logic';

// A provisioning profile: binary signature bytes around an XML plist.
const profile = (date: string) =>
  new Uint8Array([
    0x30, 0x82, 0xff, 0x00, 0x06, 0x09,
    ...Buffer.from(
      `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>AppIDName</key><string>VidStash</string>` +
        `<key>CreationDate</key><date>2026-12-01T10:00:00Z</date>\n\t<key>ExpirationDate</key>\n\t<date>${date}</date></dict></plist>`
    ),
    0x00, 0xa0, 0x82, 0xfe,
  ]);

test('reads the expiry date out of a provisioning profile', () => {
  assert.equal(profileExpiry(profile('2026-12-08T10:00:00Z'))?.toISOString(), '2026-12-08T10:00:00.000Z');
  assert.equal(profileExpiry(profile('not a date at all')), null);
  assert.equal(profileExpiry(new Uint8Array([1, 2, 3])), null);
  assert.equal(profileExpiry(new Uint8Array(0)), null);
  // Big profiles (lots of device and certificate data) are read in chunks.
  const big = new Uint8Array(300_000);
  big.set(profile('2026-12-08T10:00:00Z'), 250_000);
  assert.equal(profileExpiry(big)?.getTime(), Date.parse('2026-12-08T10:00:00Z'));
});

test('warns in the last two days; paid-account apps are left alone', () => {
  const expires = new Date('2026-12-08T10:00:00Z');
  const at = (iso: string) => expiryState(expires, Date.parse(iso)).kind;
  assert.equal(at('2026-12-03T10:00:00Z'), 'ok');
  assert.equal(at('2026-12-06T11:00:00Z'), 'soon');
  assert.equal(at('2026-12-08T10:00:01Z'), 'expired');
  assert.equal(expiryState(null, 0).kind, 'unknown');
  assert.equal(expiryState(new Date('2027-12-01T00:00:00Z'), Date.parse('2026-12-03T00:00:00Z')).kind, 'long-lived');
});

test('time left reads naturally', () => {
  assert.equal(timeLeft(5.5 * 86_400_000), 'in 5 days');
  assert.equal(timeLeft(20.9 * 3_600_000), 'in 20 hours');
  assert.equal(timeLeft(40 * 60_000), 'in 40 minutes');
  assert.equal(timeLeft(10_000), 'in 1 minute');
});

test('reminders a day and three hours before, only if still ahead', () => {
  const expires = new Date('2026-12-08T10:00:00Z');
  assert.deepEqual(reminderTimes(expires, Date.parse('2026-12-03T00:00:00Z')).map((d) => d.toISOString()), [
    '2026-12-07T10:00:00.000Z',
    '2026-12-08T07:00:00.000Z',
  ]);
  assert.deepEqual(reminderTimes(expires, Date.parse('2026-12-08T06:00:00Z')).map((d) => d.toISOString()), ['2026-12-08T07:00:00.000Z']);
  assert.deepEqual(reminderTimes(expires, Date.parse('2026-12-08T09:00:00Z')), []);
});
