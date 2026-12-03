/**
 * The desktop library: one JSON file in the VidStash folder listing every
 * episode (waiting, downloading or done), next to the videos themselves, so
 * the folder can be moved or backed up as a whole. Settings live in the app's
 * own data folder.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export type Status = 'waiting' | 'finding' | 'queued' | 'downloading' | 'paused' | 'done' | 'error';

export type Item = {
  id: number;
  show: string;
  title: string;
  /** The episode's page on the site (where the video is found). */
  pageUrl: string | null;
  /** The video or stream link, once found. */
  sourceUrl: string | null;
  kind: 'hls' | 'file' | null;
  referer: string | null;
  maxHeight: number;
  status: Status;
  error: string | null;
  /** Video file, relative to the VidStash folder ("Renegade Immortal/Renegade Immortal - Episode 12.mp4"). */
  file: string | null;
  subtitles: string | null;
  bytes: number;
  durationSec: number | null;
  watched: boolean;
  positionSec: number;
  lastPlayedAt: number | null;
  createdAt: number;
};

export type Settings = { root: string; maxHeight: number };

type Saved = { version: 1; nextId: number; items: Item[] };

export class Store {
  private data: Saved = { version: 1, nextId: 1, items: [] };
  private timer: ReturnType<typeof setTimeout> | null = null;
  private listeners = new Set<() => void>();

  constructor(readonly root: string) {
    mkdirSync(root, { recursive: true });
    const file = this.file();
    if (existsSync(file)) {
      try {
        const parsed = JSON.parse(readFileSync(file, 'utf8')) as Saved;
        if (Array.isArray(parsed.items)) this.data = { version: 1, nextId: parsed.nextId || 1, items: parsed.items };
      } catch {
        // A broken file is kept aside rather than overwritten.
        renameSync(file, `${file}.broken-${Date.now()}`);
      }
    }
    // Anything mid-way when the app closed carries on from where it was.
    for (const i of this.data.items) {
      if (i.status === 'finding') i.status = 'waiting';
      if (i.status === 'downloading') i.status = 'queued';
    }
  }

  private file() {
    return join(this.root, 'library.json');
  }

  list(): Item[] {
    return this.data.items;
  }

  get(id: number): Item | undefined {
    return this.data.items.find((i) => i.id === id);
  }

  add(fields: Pick<Item, 'show' | 'title' | 'pageUrl' | 'maxHeight'> & Partial<Item>): Item {
    const item: Item = {
      sourceUrl: null,
      kind: null,
      referer: null,
      status: 'waiting',
      error: null,
      file: null,
      subtitles: null,
      bytes: 0,
      durationSec: null,
      watched: false,
      positionSec: 0,
      lastPlayedAt: null,
      createdAt: Date.now(),
      ...fields,
      id: this.data.nextId++,
    };
    this.data.items.push(item);
    this.changed();
    return item;
  }

  update(id: number, patch: Partial<Item>, { quiet = false } = {}) {
    const item = this.get(id);
    if (!item) return;
    Object.assign(item, patch);
    this.changed(quiet);
  }

  remove(id: number) {
    this.data.items = this.data.items.filter((i) => i.id !== id);
    this.changed();
  }

  /** Writes soon (batched); `quiet` skips telling the window (progress ticks are sent separately). */
  changed(quiet = false) {
    if (!this.timer) this.timer = setTimeout(() => this.flush(), 500);
    if (!quiet) this.listeners.forEach((l) => l());
  }

  flush() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const file = this.file();
    try {
      writeFileSync(`${file}.tmp`, JSON.stringify(this.data, null, 1));
      renameSync(`${file}.tmp`, file);
    } catch (e) {
      console.error('could not save the library', e);
    }
  }

  subscribe(l: () => void) {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }
}

export function loadSettings(file: string, defaults: Settings): Settings {
  try {
    const s = JSON.parse(readFileSync(file, 'utf8')) as Partial<Settings>;
    return {
      root: typeof s.root === 'string' && s.root ? s.root : defaults.root,
      maxHeight: [480, 720, 1080].includes(Number(s.maxHeight)) ? Number(s.maxHeight) : defaults.maxHeight,
    };
  } catch {
    return defaults;
  }
}

export function saveSettings(file: string, s: Settings) {
  writeFileSync(file, JSON.stringify(s, null, 1));
}

/** A name Windows accepts for a file or folder. */
export function safeName(name: string, max = 120): string {
  const cleaned = name
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, '');
  const short = cleaned.slice(0, max).trim() || 'Untitled';
  return /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(short) ? `${short}_` : short;
}
