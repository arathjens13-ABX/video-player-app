/**
 * VidStash for Windows. Discover and show pages come from the same site
 * readers as the phone app; episodes are found by a hidden browser and
 * downloaded into Videos\VidStash\<Show>\ by the phone's stream downloader.
 */
import { app, BrowserWindow, dialog, ipcMain, net, session, shell } from 'electron';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { fetchPage, loadHome, loadOngoing, loadSeries, resolveSeriesUrl, search } from '../../lib/catalog/client';
import { siteById, SITES, siteForUrl } from '../../lib/catalog/sites';
import { guessNames } from '../../lib/links';
import { seasonEpisodes } from '../../lib/season';
import { Downloader } from './downloader';
import { Finder } from './finder';
import { logInfo, logWarn, setLogFile } from './shims/log';
import { USER_AGENT } from './shims/ua';
import { loadSettings, saveSettings, Store, type Settings } from './store';

app.userAgentFallback = USER_AGENT;

// Site pages go through Chromium's network stack (the same as the hidden browser, cookies and all),
// which sites behind Cloudflare accept; video hosts get Node's fetch, which sends any Referer.
const nodeFetch = globalThis.fetch.bind(globalThis);
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (app.isReady() && siteForUrl(url)) {
    const headers = new Headers(init?.headers);
    headers.delete('User-Agent');
    return net.fetch(url, { ...init, headers });
  }
  return nodeFetch(input, init);
}) as typeof fetch;

const settingsFile = () => join(app.getPath('userData'), 'settings.json');
let settings: Settings;
let store: Store;
let downloader: Downloader;
let finder: Finder;
let win: BrowserWindow | null = null;

let notifyTimer: ReturnType<typeof setTimeout> | null = null;
function notifyWindow() {
  if (notifyTimer) return;
  notifyTimer = setTimeout(() => {
    notifyTimer = null;
    win?.webContents.send('changed');
  }, 200);
}

function isWebUrl(v: unknown): v is string {
  return typeof v === 'string' && v.length < 4096 && /^https?:\/\//i.test(v);
}

function items() {
  return store.list().map((i) => {
    const path = downloader.videoPath(i);
    return {
      ...i,
      progress: downloader.getProgress(i.id) ?? null,
      videoUrl: i.status === 'done' && path ? pathToFileURL(path).href : null,
      subtitlesUrl: i.subtitles ? pathToFileURL(join(store.root, i.subtitles)).href : null,
      missing: i.status === 'done' && !!path && !existsSync(path),
    };
  });
}

function addEpisodes(list: unknown): number {
  if (!Array.isArray(list)) return 0;
  const have = new Set(store.list().filter((i) => i.status !== 'error').map((i) => i.pageUrl));
  let added = 0;
  for (const e of list.slice(0, 2000)) {
    const o = e as { show?: unknown; title?: unknown; pageUrl?: unknown };
    if (typeof o.show !== 'string' || typeof o.title !== 'string' || !isWebUrl(o.pageUrl) || have.has(o.pageUrl)) continue;
    have.add(o.pageUrl);
    store.add({ show: o.show.slice(0, 200), title: o.title.slice(0, 200), pageUrl: o.pageUrl, maxHeight: settings.maxHeight });
    added++;
  }
  if (added) logInfo('queue', `added ${added} episodes`);
  downloader.tick();
  return added;
}

/** A pasted link: a show page opens the show; an episode page is added as one download. */
async function addLink(url: unknown): Promise<{ series?: string; added?: number; error?: string }> {
  if (!isWebUrl(url)) return { error: 'That isn’t a web link.' };
  try {
    if (/\/(anime|series|donghua)\/[^/]+\/?$/i.test(new URL(url).pathname)) return { series: url };
    const html = await fetchPage(url);
    const title = html.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1]?.replace(/&#8211;|&amp;|&#\d+;/g, ' ').trim() ?? url;
    const names = guessNames(title.split(/ [-|–] /)[0] || url);
    return { added: addEpisodes([{ show: names.show, title: names.title, pageUrl: url }]) };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

function openSite(url: string) {
  const site = new BrowserWindow({ width: 1200, height: 800, autoHideMenuBar: true, webPreferences: { sandbox: true, contextIsolation: true } });
  site.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  site.loadURL(url).catch(() => {});
}

function registerIpc() {
  const handle = (channel: string, fn: (...args: any[]) => unknown) =>
    ipcMain.handle(channel, (event, ...args) => {
      if (event.sender !== win?.webContents) throw new Error('Not allowed');
      return fn(...args);
    });

  handle('sites', () => SITES);
  handle('home', (id: string) => loadHome(siteById(id)));
  handle('ongoing', (id: string, page: number) => loadOngoing(siteById(id), Number(page) || 1));
  handle('search', (id: string, q: string, page: number) => search(siteById(id), String(q).slice(0, 200), Number(page) || 1));
  handle('series', async (url: unknown) => {
    if (!isWebUrl(url)) throw new Error('Not a web link');
    // "Latest Release" cards link to episode pages, which link to their show.
    const series = await loadSeries(await resolveSeriesUrl(url));
    const have = new Map(store.list().map((i) => [i.pageUrl, i.status]));
    return { ...series, episodes: seasonEpisodes(series.episodes).map((e) => ({ ...e, status: have.get(e.url) ?? null })) };
  });
  handle('add', (list: unknown) => addEpisodes(list));
  handle('addLink', (url: unknown) => addLink(url));
  handle('items', () => items());
  handle('action', (id: number, action: string) => {
    if (action === 'pause') downloader.pause(id);
    else if (action === 'resume') downloader.resume(id);
    else if (action === 'retry') downloader.retry(id);
    else if (action === 'findAgain') downloader.findAgain(id);
    else if (action === 'remove') downloader.remove(id, false);
    else if (action === 'delete') downloader.remove(id, true);
    else if (action === 'watched') store.update(id, { watched: true });
    else if (action === 'unwatched') store.update(id, { watched: false, positionSec: 0 });
    else if (action === 'reveal') {
      const item = store.get(id);
      const path = item && downloader.videoPath(item);
      if (path && existsSync(path)) shell.showItemInFolder(path);
    }
  });
  handle('position', (id: number, sec: number, duration: number) => {
    const item = store.get(id);
    if (!item || !Number.isFinite(sec)) return;
    const watched = item.watched || (duration > 0 && sec / duration > 0.9);
    store.update(id, { positionSec: sec, watched, lastPlayedAt: Date.now(), durationSec: item.durationSec ?? (duration || null) }, { quiet: true });
  });
  handle('paused', (paused?: boolean) => {
    if (typeof paused === 'boolean') downloader.setPaused(paused);
    notifyWindow();
    return downloader.isPaused();
  });
  handle('settings', () => settings);
  handle('setQuality', (h: number) => {
    if (![480, 720, 1080].includes(h)) return settings;
    settings = { ...settings, maxHeight: h };
    saveSettings(settingsFile(), settings);
    return settings;
  });
  handle('pickFolder', async () => {
    const r = await dialog.showOpenDialog(win!, { title: 'Where should VidStash keep videos?', defaultPath: settings.root, properties: ['openDirectory', 'createDirectory'] });
    if (r.canceled || !r.filePaths[0] || r.filePaths[0] === settings.root) return false;
    settings = { ...settings, root: r.filePaths[0] };
    saveSettings(settingsFile(), settings);
    // The library file lives in the folder: start again from the new one.
    store.flush();
    app.relaunch();
    app.exit(0);
    return true;
  });
  handle('openFolder', () => shell.openPath(store.root));
  handle('openSite', (url: unknown) => isWebUrl(url) && openSite(url));
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 800,
    minHeight: 560,
    title: 'VidStash',
    autoHideMenuBar: true,
    backgroundColor: '#111114',
    webPreferences: { preload: join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true },
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isWebUrl(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.loadFile(join(__dirname, 'index.html'));
  win.on('closed', () => (win = null));
}

app.whenReady().then(() => {
  setLogFile(join(app.getPath('userData'), 'vidstash.log'));
  settings = loadSettings(settingsFile(), { root: join(app.getPath('videos'), 'VidStash'), maxHeight: 1080 });
  store = new Store(settings.root);
  downloader = new Downloader(store, notifyWindow);
  finder = new Finder();
  // The server that worked for a show is tried first for its next episodes.
  const learned = new Map<string, string>();
  downloader.setResolver(async (pageUrl, show, signal) => {
    const found = await finder.find(pageUrl, learned.get(show) ?? null, signal);
    if (found.server && !found.server.startsWith('Current player')) learned.set(show, found.server);
    return found;
  });
  store.subscribe(() => {
    notifyWindow();
    setTimeout(() => downloader.tick(), 0);
  });

  // Posters: sites refuse them without a Referer from their own site.
  session.defaultSession.webRequest.onBeforeSendHeaders({ urls: ['https://*/*', 'http://*/*'] }, (details, callback) => {
    const headers = details.requestHeaders;
    if (details.resourceType === 'image' && win && details.webContentsId === win.webContents.id && !headers.Referer) {
      try {
        headers.Referer = `${new URL(details.url).origin}/`;
      } catch {
        // Left as it was.
      }
    }
    callback({ requestHeaders: headers });
  });

  registerIpc();
  createWindow();
  logInfo('app', `VidStash desktop ${app.getVersion()} — videos in ${settings.root}`);
});

app.on('before-quit', () => {
  store?.flush();
  finder?.dispose();
});
app.on('window-all-closed', () => app.quit());
process.on('unhandledRejection', (e) => logWarn('app', 'unhandled:', e));
