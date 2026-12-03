/**
 * The hidden browser that finds episode videos, like the phone's VideoFinder:
 * it opens the episode page, tries the servers best first (lib/finder.ts),
 * and hands back the first video that checks out. One page at a time.
 */
import { BrowserWindow, ipcMain } from 'electron';
import { join } from 'node:path';

import type { Found } from '../../lib/batch';
import { sameSite } from '../../lib/browser';
import { AUTOPLAY_JS, switchServerJs } from '../../lib/detector';
import { parseDetectorMessage } from '../../lib/detector-messages';
import { FinderSession } from '../../lib/finder';
import { probe, type Candidate, type ProbeResult } from '../../lib/probe';
import { uploadProblem } from '../../lib/upload-check';
import { logInfo, shortUrl } from './shims/log';
import { USER_AGENT } from './shims/ua';

const TIMEOUT_MS = 360_000;
const SERVERS_WAIT_MS = 8_000;

type Job = { pageUrl: string; server: string | null; signal: AbortSignal; resolve: (f: Found) => void; reject: (e: Error) => void };

function abortError() {
  const e = new Error('Aborted');
  e.name = 'AbortError';
  return e;
}

export class Finder {
  private win: BrowserWindow | null = null;
  private queue: Job[] = [];
  private current: { job: Job; session: FinderSession; started: number } | null = null;
  private probes = new Map<string, ProbeResult | 'pending'>();
  private timer: ReturnType<typeof setInterval>;

  constructor() {
    ipcMain.on('finder:message', (event, data: unknown) => {
      if (!this.win || event.sender !== this.win.webContents || !this.current || typeof data !== 'string') return;
      const msg = parseDetectorMessage(data);
      if (!msg) return;
      const session = this.current.session;
      if (msg.type === 'servers') {
        const to = session.onServers(msg.servers);
        if (to) this.switchServer(to);
      } else if (msg.type === 'media') {
        session.onMedia({ url: msg.url, kind: msg.kind, frame: msg.frame, via: msg.via });
      }
    });
    this.timer = setInterval(() => this.check(), 500);
  }

  find(pageUrl: string, server: string | null, signal: AbortSignal): Promise<Found> {
    return new Promise((resolve, reject) => {
      this.queue.push({ pageUrl, server, signal, resolve, reject });
      this.next();
    });
  }

  private window(): BrowserWindow {
    if (this.win && !this.win.isDestroyed()) return this.win;
    const win = new BrowserWindow({
      show: false,
      width: 960,
      height: 540,
      webPreferences: {
        preload: join(__dirname, 'finder-preload.js'),
        nodeIntegrationInSubFrames: true,
        contextIsolation: true,
        sandbox: true,
        backgroundThrottling: false,
        autoplayPolicy: 'no-user-gesture-required',
      },
    });
    win.webContents.setAudioMuted(true);
    win.webContents.setUserAgent(USER_AGENT);
    // Ads try to open windows and take over the page; this browser only ever needs the episode's site.
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (e, url) => {
      if (this.current && !sameSite(url, this.current.job.pageUrl)) e.preventDefault();
    });
    win.webContents.on('did-finish-load', () => {
      win.webContents.executeJavaScript(AUTOPLAY_JS).catch(() => {});
    });
    this.win = win;
    return win;
  }

  private switchServer(url: string) {
    const session = this.current?.session;
    this.win?.webContents.executeJavaScript(switchServerJs(url)).catch(() => {});
    uploadProblem(url).then((problem) => problem && session?.markGone(url, problem));
  }

  private next() {
    if (this.current) return;
    const job = this.queue.shift();
    if (!job) {
      this.win?.loadURL('about:blank').catch(() => {});
      return;
    }
    if (job.signal.aborted) {
      job.reject(abortError());
      this.next();
      return;
    }
    const started = Date.now();
    this.current = { job, session: new FinderSession(job.server, started), started };
    this.window()
      .loadURL(job.pageUrl)
      .catch(() => {
        // Pages often "fail" while their players keep loading; the time limit decides.
      });
  }

  private finish(result: Found | Error) {
    const current = this.current;
    if (!current) return;
    this.current = null;
    if (result instanceof Error) current.job.reject(result);
    else current.job.resolve(result);
    this.next();
  }

  private status = (url: string) => this.probes.get(url);

  private startProbe(c: Candidate) {
    if (this.probes.has(c.url)) return;
    this.probes.set(c.url, 'pending');
    probe(c, USER_AGENT).then((r) => {
      if (r.status === 'invalid') logInfo('probe', `rejected ${shortUrl(c.url)}: ${r.reason}`);
      this.probes.set(c.url, r);
    });
  }

  private check() {
    const current = this.current;
    if (!current) return;
    const now = Date.now();
    if (current.job.signal.aborted) return this.finish(abortError());
    const session = current.session;
    if (now - current.started > SERVERS_WAIT_MS) {
      const to = session.settleWithoutServers(now);
      if (to) this.switchServer(to);
    }
    for (const c of session.accepted) this.startProbe(c);
    const found = session.pick(this.status, now);
    if (found) {
      logInfo('batch', `found ${shortUrl(found.candidate.url)} on ${session.serverUsed ?? 'page default'}`);
      return this.finish({ ...found, server: session.serverUsed });
    }
    const next = session.moveOn(this.status, now);
    if (next === 'none') return this.finish(new Error(session.failure()));
    if (next) {
      logInfo('batch', `${session.tried[session.tried.length - 1]}; trying ${session.serverUsed}`);
      this.switchServer(next);
    }
    if (now - current.started > TIMEOUT_MS) this.finish(new Error(`${session.failure()} (gave up after ${TIMEOUT_MS / 60_000} min)`));
  }

  dispose() {
    clearInterval(this.timer);
    this.win?.destroy();
  }
}
