/** The desktop's log: the console plus a file in the app's data folder (see main.ts setLogFile). */
import { appendFileSync, renameSync, statSync } from 'node:fs';

export type LogLevel = 'info' | 'warn' | 'error';
export type LogEntry = { t: number; level: LogLevel; area: string; msg: string };

const MAX_FILE_BYTES = 2e6;
let file: string | null = null;
const recent: LogEntry[] = [];

export function setLogFile(path: string) {
  file = path;
}

function text(parts: unknown[]) {
  return parts
    .map((p) => (p instanceof Error ? (p.stack ?? p.message) : typeof p === 'string' ? p : JSON.stringify(p)))
    .join(' ')
    .slice(0, 4000);
}

function write(level: LogLevel, area: string, parts: unknown[]) {
  const entry = { t: Date.now(), level, area, msg: text(parts) };
  recent.push(entry);
  if (recent.length > 600) recent.shift();
  const line = `${new Date(entry.t).toISOString()} ${level.toUpperCase()} [${area}] ${entry.msg}`;
  (level === 'error' ? console.error : level === 'warn' ? console.warn : console.log)(line);
  if (!file) return;
  try {
    if ((statSync(file, { throwIfNoEntry: false })?.size ?? 0) > MAX_FILE_BYTES) renameSync(file, `${file}.old`);
    appendFileSync(file, line + '\n');
  } catch {
    // The log must never break anything.
  }
}

export const logInfo = (area: string, ...parts: unknown[]) => write('info', area, parts);
export const logWarn = (area: string, ...parts: unknown[]) => write('warn', area, parts);
export const logError = (area: string, ...parts: unknown[]) => write('error', area, parts);

export function getLogEntries(): LogEntry[] {
  return [...recent];
}

export function clearLog() {
  recent.length = 0;
}

export { shortUrl } from '../../../lib/links';
