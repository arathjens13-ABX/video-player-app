/**
 * Works through the library: finds each waiting episode's video (one page at
 * a time, in the hidden browser), then downloads it (two at a time) with the
 * phone app's stream downloader, into <VidStash folder>/<Show>/.
 */
import { createWriteStream, existsSync, mkdirSync, openSync, closeSync, readFileSync, readdirSync, renameSync, rmSync, statSync, statfsSync, writeFileSync, writeSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import { isExpiredLink } from '../../lib/autopilot-logic';
import type { Found } from '../../lib/batch';
import { formatBytes } from '../../lib/format';
import { MAX_PLAYLIST_CHARS } from '../../lib/hls';
import { assemble, downloadParts, loadSubtitles, partsSize, planFingerprint, planStream, type FetchBytes, type PartStore } from '../../lib/hls-download';
import { deadline, requestHeaders, TimeoutError, untilAborted } from '../../lib/http';
import { findMediafire } from '../../lib/mediafire-fallback';
import type { OutputSink } from '../../lib/mp4/flatten';
import { sniffVideo } from '../../lib/sniff';
import { subtitleFileName } from '../../lib/subtitles';
import { logInfo, logWarn, shortUrl } from './shims/log';
import { USER_AGENT } from './shims/ua';
import { safeName, type Item, type Store } from './store';

const MAX_DOWNLOADS = 2;
/** Downloads stop rather than take the disk below this. */
const KEEP_FREE_BYTES = 5e9;
const PIECE_TIMEOUT_MS = 60_000;
const MAX_PIECE_BYTES = 512e6;

export type Resolver = (pageUrl: string, show: string, signal: AbortSignal) => Promise<Found>;
export type Progress = { fraction: number | null; bytes: number; note: string };

class DirPartStore implements PartStore {
  constructor(readonly dir: string) {
    mkdirSync(dir, { recursive: true });
  }
  has(name: string) {
    return existsSync(join(this.dir, name));
  }
  write(name: string, bytes: Uint8Array) {
    writeFileSync(join(this.dir, `${name}.tmp`), bytes);
    renameSync(join(this.dir, `${name}.tmp`), join(this.dir, name));
  }
  read(name: string) {
    return new Uint8Array(readFileSync(join(this.dir, name)));
  }
  remove(name: string) {
    rmSync(join(this.dir, name), { force: true });
  }
  size(name: string) {
    return statSync(join(this.dir, name), { throwIfNoEntry: false })?.size ?? 0;
  }
  /** Keeps parts only if they belong to this exact stream. */
  prepare(fingerprint: string) {
    const marker = join(this.dir, 'plan.txt');
    if (existsSync(marker) && readFileSync(marker, 'utf8') === fingerprint) return;
    for (const f of readdirSync(this.dir)) rmSync(join(this.dir, f), { force: true, recursive: true });
    writeFileSync(marker, fingerprint);
  }
}

class FdSink implements OutputSink {
  private fd: number;
  position = 0;
  constructor(path: string) {
    mkdirSync(dirname(path), { recursive: true });
    this.fd = openSync(path, 'w+');
  }
  write(bytes: Uint8Array) {
    writeSync(this.fd, bytes, 0, bytes.length, this.position);
    this.position += bytes.length;
  }
  writeAt(offset: number, bytes: Uint8Array) {
    writeSync(this.fd, bytes, 0, bytes.length, offset);
  }
  close() {
    closeSync(this.fd);
  }
}

function tooLarge(res: Response, max: number, what: string) {
  const length = Number(res.headers.get('content-length'));
  if (Number.isFinite(length) && length > max) {
    res.body?.cancel().catch(() => {});
    throw new Error(`${what} is unexpectedly large (${Math.round(length / 1e6)} MB)`);
  }
}

const fetchBytes: FetchBytes = async (url, headers, signal) => {
  const limit = deadline(PIECE_TIMEOUT_MS, signal);
  try {
    return await untilAborted(
      (async () => {
        const res = await fetch(url, { headers, signal: limit.signal });
        if (!res.ok) throw new Error(`The server answered ${res.status}`);
        tooLarge(res, MAX_PIECE_BYTES, 'A piece of the stream');
        if (headers.Range && res.status !== 206) {
          res.body?.cancel().catch(() => {});
          throw new Error('The server doesn’t support partial downloads, which this stream needs');
        }
        return new Uint8Array(await res.arrayBuffer());
      })(),
      limit.signal
    );
  } catch (e) {
    throw limit.timedOut() ? new TimeoutError() : e;
  } finally {
    limit.done();
  }
};

function fetchText(headers: Record<string, string>, signal?: AbortSignal) {
  return (url: string) =>
    untilAborted(
      (async () => {
        const res = await fetch(url, { headers, signal });
        if (!res.ok) throw new Error(`The server answered ${res.status}`);
        tooLarge(res, MAX_PLAYLIST_CHARS, 'The playlist');
        return { text: await res.text(), url: res.url || url };
      })(),
      signal
    );
}

function freeSpace(dir: string): number | null {
  try {
    const s = statfsSync(dir);
    return s.bavail * s.bsize;
  } catch {
    return null;
  }
}

function explain(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  if (isExpiredLink(message)) return `${message}. The link has probably expired; use Find again.`;
  return message;
}

export class Downloader {
  private resolver: Resolver | null = null;
  private finding: { id: number; controller: AbortController } | null = null;
  private running = new Map<number, { controller: AbortController; pausing: boolean }>();
  private progress = new Map<number, Progress>();
  private paused = false;
  /** Episodes already re-found once this session after their link expired. */
  private refound = new Set<number>();

  constructor(
    private store: Store,
    private onProgress: () => void
  ) {}

  setResolver(r: Resolver) {
    this.resolver = r;
    this.tick();
  }

  getProgress(id: number) {
    return this.progress.get(id);
  }

  isPaused() {
    return this.paused;
  }

  setPaused(paused: boolean) {
    this.paused = paused;
    if (paused) this.finding?.controller.abort();
    this.tick();
  }

  partsDir(id: number) {
    return join(this.store.root, '.parts', String(id));
  }

  videoPath(item: Item) {
    return item.file ? join(this.store.root, item.file) : null;
  }

  /** Where an episode's video goes: <Show>/<Show> - <Title>.mp4, numbered if the name is taken. */
  private fileFor(item: Item): string {
    const folder = safeName(item.show);
    const base = safeName(`${item.show} - ${item.title}`, 150);
    const taken = new Set(this.store.list().filter((i) => i.id !== item.id && i.file).map((i) => i.file!.toLowerCase()));
    for (let n = 1; ; n++) {
      const rel = join(folder, `${base}${n > 1 ? ` (${n})` : ''}.mp4`);
      if (!taken.has(rel.toLowerCase()) && (n > 50 || !existsSync(join(this.store.root, rel)))) return rel;
    }
  }

  tick() {
    this.findNext();
    this.startDownloads();
  }

  private findNext() {
    if (this.finding || this.paused || !this.resolver) return;
    // Videos are found just before they download (links expire after a few hours).
    if (this.store.list().some((i) => i.status === 'queued')) return;
    const item = this.store.list().find((i) => i.status === 'waiting');
    if (!item?.pageUrl) return;
    const free = freeSpace(this.store.root);
    if (free !== null && free < KEEP_FREE_BYTES) {
      logWarn('batch', `waiting for space: ${formatBytes(free)} free`);
      return;
    }
    const controller = new AbortController();
    this.finding = { id: item.id, controller };
    this.store.update(item.id, { status: 'finding', error: null });
    logInfo('batch', `#${item.id} finding ${item.show} ${item.title}: ${shortUrl(item.pageUrl)}`);
    const pageUrl = item.pageUrl;
    (async () => {
      let found: Found;
      try {
        found = await this.resolver!(pageUrl, item.show, controller.signal);
      } catch (e) {
        if (controller.signal.aborted) throw e;
        const file = await findMediafire(pageUrl).catch(() => null);
        if (!file) throw new Error(`${e instanceof Error ? e.message : String(e)}. No English MediaFire download on the page either.`);
        logInfo('batch', `#${item.id} using the page's English MediaFire file`);
        found = file;
      }
      this.store.update(item.id, {
        status: 'queued',
        sourceUrl: found.candidate.url,
        kind: found.candidate.kind === 'hls' ? 'hls' : 'file',
        referer: found.candidate.frame,
        error: null,
      });
    })()
      .catch((e: unknown) => {
        if (!this.store.get(item.id)) return;
        if (controller.signal.aborted) this.store.update(item.id, { status: 'waiting' });
        else {
          logWarn('batch', `#${item.id} not found:`, e);
          this.store.update(item.id, { status: 'error', error: e instanceof Error ? e.message : String(e) });
        }
      })
      .finally(() => {
        this.finding = null;
        setTimeout(() => this.tick(), 0);
      });
  }

  private startDownloads() {
    for (const item of this.store.list()) {
      if (this.running.size >= MAX_DOWNLOADS) return;
      if (item.status !== 'queued' || this.running.has(item.id) || !item.sourceUrl) continue;
      this.start(item);
    }
  }

  private start(item: Item) {
    const controller = new AbortController();
    const job = { controller, pausing: false };
    this.running.set(item.id, job);
    if (!item.file) item.file = this.fileFor(item);
    this.store.update(item.id, { status: 'downloading', error: null, file: item.file });
    logInfo('download', `#${item.id} start ${item.kind} ${shortUrl(item.sourceUrl!)}`);
    const run = item.kind === 'hls' ? this.runStream(item, controller.signal) : this.runFile(item, controller.signal);
    run
      .then(() => {
        if (this.store.get(item.id) && !controller.signal.aborted) logInfo('download', `#${item.id} done`);
      })
      .catch((err: unknown) => {
        if (!this.store.get(item.id) || this.running.get(item.id) !== job) return;
        if (job.pausing) {
          this.store.update(item.id, { status: 'paused' });
          return;
        }
        const message = err instanceof Error ? err.message : String(err);
        logWarn('download', `#${item.id} failed:`, message);
        // An expired link: find the video on its page again, once.
        if (isExpiredLink(message) && item.pageUrl && !this.refound.has(item.id)) {
          this.refound.add(item.id);
          this.store.update(item.id, { status: 'waiting', error: null, sourceUrl: null });
          return;
        }
        this.store.update(item.id, { status: 'error', error: explain(err) });
      })
      .finally(() => {
        if (this.running.get(item.id) === job) this.running.delete(item.id);
        this.progress.delete(item.id);
        this.onProgress();
        setTimeout(() => this.tick(), 0);
      });
  }

  private report(id: number, p: Progress) {
    this.progress.set(id, p);
    this.onProgress();
  }

  private async runFile(item: Item, signal: AbortSignal) {
    const dest = join(this.store.root, item.file!);
    const part = `${dest}.part`;
    mkdirSync(dirname(dest), { recursive: true });
    const have = statSync(part, { throwIfNoEntry: false })?.size ?? 0;
    const headers = requestHeaders(item.referer, USER_AGENT);
    const res = await fetch(item.sourceUrl!, { headers: have ? { ...headers, Range: `bytes=${have}-` } : headers, signal });
    if (!res.ok || !res.body) throw new Error(`The server answered ${res.status}`);
    if (/text\/html|json|xml/i.test(res.headers.get('content-type') ?? '')) throw new Error('The link gives a web page, not a video');
    const resumed = have > 0 && res.status === 206;
    const total = Number(res.headers.get('content-range')?.match(/\/(\d+)$/)?.[1] ?? res.headers.get('content-length') ?? 0) || 0;
    let bytes = resumed ? have : 0;
    const free = freeSpace(this.store.root);
    if (free !== null && total && free - (total - bytes) < 1e9) throw new Error(`Not enough free space: this video needs ${formatBytes(total - bytes)}`);
    const out = createWriteStream(part, { flags: resumed ? 'a' : 'w' });
    let last = 0;
    const body = Readable.fromWeb(res.body as import('node:stream/web').ReadableStream<Uint8Array>);
    body.on('data', (chunk: Buffer) => {
      bytes += chunk.length;
      const now = Date.now();
      if (now - last > 250) {
        last = now;
        this.report(item.id, { fraction: total ? bytes / total : null, bytes, note: total ? `${formatBytes(bytes)} of ${formatBytes(total)}` : formatBytes(bytes) });
      }
    });
    await pipeline(body, out, { signal });
    const head = new Uint8Array(readFileSync(part).subarray(0, 65536));
    const check = sniffVideo(head);
    if (!check.ok) {
      rmSync(part, { force: true });
      throw new Error(check.reason);
    }
    rmSync(dest, { force: true });
    renameSync(part, dest);
    this.store.update(item.id, { status: 'done', bytes: statSync(dest).size });
  }

  private async runStream(item: Item, signal: AbortSignal) {
    const headers = requestHeaders(item.referer, USER_AGENT);
    const store = new DirPartStore(this.partsDir(item.id));
    const plan = await planStream(item.sourceUrl!, fetchText(headers, signal), item.maxHeight);
    logInfo('stream', `#${item.id} plan ${plan.format} ${plan.height ?? '?'}p ${Math.round(plan.duration)}s`);
    store.prepare(planFingerprint(plan));
    const free = freeSpace(this.store.root);
    const remaining = (plan.estimatedBytes ?? 0) - partsSize(plan, store);
    if (free !== null && remaining > 0 && free < remaining + 1e9) throw new Error(`Not enough free space: this video needs about ${formatBytes(remaining)} more`);
    await downloadParts(plan, store, fetchBytes, headers, {
      concurrency: 6,
      signal,
      onRetry: (part, attempt, err) => logWarn('stream', `#${item.id} ${part} attempt ${attempt} failed, retrying:`, err),
      onProgress: ({ done, total, bytes }) => this.report(item.id, { fraction: done / total, bytes, note: `${done} of ${total} pieces` }),
    });
    if (signal.aborted) throw new Error('Aborted');
    const dest = join(this.store.root, item.file!);
    const sink = new FdSink(`${dest}.part`);
    let duration: number;
    try {
      duration = await assemble(plan, store, sink, {
        signal,
        consumeParts: true,
        onProgress: (f) => this.report(item.id, { fraction: f, bytes: sink.position, note: 'Finishing…' }),
      });
    } finally {
      sink.close();
    }
    rmSync(dest, { force: true });
    renameSync(`${dest}.part`, dest);
    let subtitles: string | null = null;
    if (plan.subtitle) {
      try {
        const vtt = await loadSubtitles(plan.subtitle, fetchText(headers, AbortSignal.timeout(30_000)));
        subtitles = join(dirname(item.file!), subtitleFileName(item.file!.split(/[\\/]/).pop()!));
        writeFileSync(join(this.store.root, subtitles), vtt);
      } catch (e) {
        logWarn('stream', `#${item.id} couldn’t save subtitles:`, e);
      }
    }
    rmSync(this.partsDir(item.id), { recursive: true, force: true });
    this.store.update(item.id, { status: 'done', bytes: statSync(dest).size, durationSec: duration, subtitles });
  }

  pause(id: number) {
    const job = this.running.get(id);
    if (job) {
      job.pausing = true;
      job.controller.abort();
    } else if (this.store.get(id)?.status === 'queued') this.store.update(id, { status: 'paused' });
  }

  resume(id: number) {
    const item = this.store.get(id);
    if (item?.status === 'paused') this.store.update(id, { status: item.sourceUrl ? 'queued' : 'waiting' });
    this.tick();
  }

  retry(id: number) {
    const item = this.store.get(id);
    if (!item) return;
    this.store.update(id, { status: item.sourceUrl ? 'queued' : 'waiting', error: null });
    this.tick();
  }

  /** Finds the video on its page again (the link expired or stopped working). */
  findAgain(id: number) {
    const item = this.store.get(id);
    if (!item?.pageUrl) return;
    this.store.update(id, { status: 'waiting', error: null, sourceUrl: null });
    this.tick();
  }

  /** Removes an episode; with `deleteFiles`, its video and subtitles too. */
  remove(id: number, deleteFiles: boolean) {
    const item = this.store.get(id);
    if (!item) return;
    this.running.get(id)?.controller.abort();
    this.running.delete(id);
    if (this.finding?.id === id) this.finding.controller.abort();
    rmSync(this.partsDir(id), { recursive: true, force: true });
    if (item.file) rmSync(join(this.store.root, `${item.file}.part`), { force: true });
    if (deleteFiles && item.status === 'done') {
      for (const f of [item.file, item.subtitles]) if (f) rmSync(join(this.store.root, f), { force: true });
    }
    this.store.remove(id);
    this.tick();
  }
}
