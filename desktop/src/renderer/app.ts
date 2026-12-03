/** The VidStash window. Plain DOM; everything it needs comes from the main process via window.vidstash. */
import type { Card, Section } from '../../../lib/catalog/parse';
import type { Site } from '../../../lib/catalog/sites';
import type { Item } from '../store';

type Progress = { fraction: number | null; bytes: number; note: string };
type ViewItem = Item & { progress: Progress | null; videoUrl: string | null; subtitlesUrl: string | null; missing: boolean };
type Episode = { url: string; num: string; title: string; date: string; number: number | null; show: string; name: string; status: string | null };
type SeriesView = { url: string; title: string; poster: string | null; description: string; info: Record<string, string>; episodes: Episode[] };

declare global {
  interface Window {
    vidstash: { call: <T = unknown>(channel: string, ...args: unknown[]) => Promise<T>; onChanged: (fn: () => void) => void };
  }
}

const api = window.vidstash;
const main = document.getElementById('main')!;

type Attrs = Record<string, string | number | boolean | ((e: Event) => void) | undefined | null>;
function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...children: (Node | string | null | undefined | false)[]) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (typeof v === 'function') el.addEventListener(k.replace(/^on/, '').toLowerCase(), v);
    else if (k === 'class') el.className = String(v);
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, String(v));
  }
  for (const c of children) if (c !== null && c !== undefined && c !== false) el.append(c);
  return el;
}

function formatBytes(n: number) {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)} GB`;
  if (n >= 1e6) return `${Math.round(n / 1e6)} MB`;
  return `${Math.round(n / 1e3)} KB`;
}

function message(e: unknown) {
  const text = e instanceof Error ? e.message : String(e);
  return text.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}

// ---------- navigation ----------

type View = { name: 'discover' } | { name: 'show'; url: string } | { name: 'library' } | { name: 'downloads' } | { name: 'settings' } | { name: 'player'; id: number };
let view: View = { name: 'discover' };
const history: View[] = [];

function go(next: View, push = true) {
  if (push && view.name !== next.name) history.push(view);
  if (push && view.name === 'show' && next.name === 'show') history.push(view);
  view = next;
  for (const b of document.querySelectorAll<HTMLButtonElement>('nav button')) {
    b.classList.toggle('active', b.dataset.view === next.name || (next.name === 'show' && b.dataset.view === 'discover') || (next.name === 'player' && b.dataset.view === 'library'));
  }
  render();
}

function back() {
  const prev = history.pop();
  go(prev ?? { name: 'discover' }, false);
}

for (const b of document.querySelectorAll<HTMLButtonElement>('nav button')) {
  b.addEventListener('click', () => go({ name: b.dataset.view as 'discover' }));
}

let items: ViewItem[] = [];
async function refreshItems() {
  items = await api.call<ViewItem[]>('items');
  const active = items.filter((i) => i.status !== 'done').length;
  document.getElementById('dl-count')!.textContent = active ? String(active) : '';
}

api.onChanged(async () => {
  await refreshItems();
  if (view.name === 'downloads') renderDownloads();
  if (view.name === 'library') renderLibrary();
});

function render() {
  main.replaceChildren();
  main.scrollTop = 0;
  if (view.name === 'discover') renderDiscover();
  else if (view.name === 'show') renderShow(view.url);
  else if (view.name === 'downloads') renderDownloads();
  else if (view.name === 'library') renderLibrary();
  else if (view.name === 'settings') renderSettings();
  else if (view.name === 'player') renderPlayer(view.id);
}

// ---------- Discover ----------

let sites: Site[] = [];
let siteId = localStorage.getItem('site') ?? 'animexin';
let lastQuery = '';

function cardEl(c: Card) {
  return h(
    'div',
    { class: 'card', onclick: () => go({ name: 'show', url: c.url }), title: c.title },
    c.poster ? h('img', { src: c.poster, loading: 'lazy', alt: '' }) : h('div', { class: 'poster-ph' }),
    h('div', { class: 't' }, c.title),
    h('div', { class: 'b' }, [c.badge, c.type].filter(Boolean).join(' · '))
  );
}

async function renderDiscover() {
  if (!sites.length) sites = await api.call<Site[]>('sites');
  const site = sites.find((s) => s.id === siteId) ?? sites[0];
  const body = h('div', {}, h('p', { class: 'muted' }, 'Loading…'));
  const search = h('input', { type: 'search', placeholder: `Search ${site.name}`, value: lastQuery, style: 'min-width: 280px' }) as HTMLInputElement;
  const link = h('input', { type: 'text', placeholder: 'Or paste a show or episode link', style: 'min-width: 320px' }) as HTMLInputElement;
  const linkNote = h('span', { class: 'muted' });

  search.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      lastQuery = search.value.trim();
      lastQuery ? showResults(body, site, lastQuery) : showHome(body, site);
    }
  });
  link.addEventListener('keydown', async (e) => {
    if (e.key !== 'Enter' || !link.value.trim()) return;
    linkNote.textContent = 'Opening…';
    const r = await api.call<{ series?: string; added?: number; error?: string }>('addLink', link.value.trim());
    if (r.series) go({ name: 'show', url: r.series });
    else if (r.error) linkNote.textContent = r.error;
    else linkNote.textContent = r.added ? 'Added to Downloads.' : 'Already in your library.';
    link.value = '';
  });

  main.replaceChildren(
    h('h1', {}, 'Discover'),
    h(
      'div',
      { class: 'chips' },
      ...sites.map((s) =>
        h('button', { class: `chip${s.id === site.id ? ' on' : ''}`, onclick: () => { siteId = s.id; localStorage.setItem('site', s.id); lastQuery = ''; render(); } }, s.name)
      ),
      h('button', { class: 'link', onclick: () => api.call('openSite', site.base), title: 'Opens the site in its own window (also clears “checking your browser” pages)' }, `Open ${site.name} ↗`)
    ),
    h('div', { class: 'row' }, search, link, linkNote),
    body
  );
  if (lastQuery) showResults(body, site, lastQuery);
  else showHome(body, site);
}

async function showHome(body: HTMLElement, site: Site) {
  try {
    const sections = await api.call<Section[]>('home', site.id);
    body.replaceChildren(...sections.flatMap((s) => [h('h2', {}, s.title), h('div', { class: 'grid' }, ...s.cards.map(cardEl))]));
    if (!sections.length) body.replaceChildren(h('p', { class: 'empty' }, 'Nothing to show from this site right now.'));
  } catch (e) {
    body.replaceChildren(h('p', { class: 'error' }, message(e)));
  }
}

async function showResults(body: HTMLElement, site: Site, q: string, page = 1, grid?: HTMLElement) {
  if (!grid) {
    grid = h('div', { class: 'grid' });
    body.replaceChildren(h('h2', {}, `Results for “${q}”`), grid);
  }
  try {
    const r = await api.call<{ cards: Card[]; hasMore: boolean }>('search', site.id, q, page);
    grid.append(...r.cards.map(cardEl));
    body.querySelector('.more')?.remove();
    if (r.hasMore) body.append(h('p', { class: 'more' }, h('button', { class: 'btn', onclick: () => showResults(body, site, q, page + 1, grid) }, 'More')));
    if (!grid.children.length) body.append(h('p', { class: 'empty' }, 'No shows found.'));
  } catch (e) {
    body.append(h('p', { class: 'error' }, message(e)));
  }
}

// ---------- show page ----------

async function renderShow(url: string) {
  main.replaceChildren(h('button', { class: 'link', onclick: back }, '← Back'), h('p', { class: 'muted' }, 'Loading…'));
  let s: SeriesView;
  try {
    s = await api.call<SeriesView>('series', url);
  } catch (e) {
    main.append(h('p', { class: 'error' }, message(e)));
    return;
  }
  if (view.name !== 'show' || view.url !== url) return;
  const picked = new Set<string>();
  const addBtn = h('button', { class: 'btn primary', disabled: true }, 'Download selected') as HTMLButtonElement;
  const note = h('span', { class: 'muted' });
  const update = () => {
    addBtn.disabled = picked.size === 0;
    addBtn.textContent = picked.size ? `Download ${picked.size} selected` : 'Download selected';
  };
  const add = async (list: Episode[]) => {
    const n = await api.call<number>('add', list.map((e) => ({ show: e.show, title: e.name, pageUrl: e.url })));
    note.textContent = n ? `${n} added to Downloads.` : 'Those are already in your library.';
    picked.clear();
    renderShow(url);
  };
  addBtn.addEventListener('click', () => add(s.episodes.filter((e) => picked.has(e.url))));
  const notHad = s.episodes.filter((e) => !e.status || e.status === 'error');

  const rows = s.episodes.map((e) => {
    const box = h('input', { type: 'checkbox', disabled: !!e.status && e.status !== 'error' }) as HTMLInputElement;
    box.addEventListener('change', () => {
      box.checked ? picked.add(e.url) : picked.delete(e.url);
      update();
    });
    const state = e.status === 'done' ? 'In library' : e.status && e.status !== 'error' ? 'Queued' : '';
    return h('tr', {}, h('td', { style: 'width: 32px' }, box), h('td', {}, e.name), h('td', { class: 'status' }, e.date), h('td', { class: 'status' }, state));
  });

  main.replaceChildren(
    h('button', { class: 'link', onclick: back }, '← Back'),
    h(
      'div',
      { class: 'show-head' },
      s.poster ? h('img', { src: s.poster, alt: '' }) : null,
      h(
        'div',
        {},
        h('h1', {}, s.title),
        h('p', { class: 'muted' }, Object.entries(s.info).slice(0, 6).map(([k, v]) => `${k}: ${v}`).join(' · ')),
        h('p', { class: 'desc' }, s.description),
        h(
          'div',
          { class: 'row' },
          h('button', { class: 'btn primary', disabled: !notHad.length, onclick: () => (notHad.length <= 20 || confirm(`Download all ${notHad.length} episodes? They're found and downloaded one after another.`)) && add(notHad) }, notHad.length ? `Download all ${notHad.length}` : 'All downloaded'),
          addBtn,
          h('button', { class: 'link', onclick: () => api.call('openSite', s.url) }, 'Open on the site ↗'),
          note
        )
      )
    ),
    s.episodes.length ? h('table', {}, h('tr', {}, h('th', {}), h('th', {}, 'Episode'), h('th', {}, 'Released'), h('th', {})), ...rows) : h('p', { class: 'empty' }, 'No episodes listed.')
  );
}

// ---------- Downloads ----------

const STATUS: Record<string, string> = {
  waiting: 'Waiting',
  finding: 'Finding the video…',
  queued: 'Ready to download',
  downloading: 'Downloading',
  paused: 'Paused',
  error: 'Failed',
};

async function renderDownloads() {
  if (view.name !== 'downloads') return;
  await refreshItems();
  const paused = await api.call<boolean>('paused');
  const list = items.filter((i) => i.status !== 'done');
  const action = (id: number, a: string) => () => api.call('action', id, a);
  main.replaceChildren(
    h(
      'div',
      { class: 'row' },
      h('h1', {}, 'Downloads'),
      h('div', { class: 'spacer' }),
      h('button', { class: 'btn', onclick: () => api.call('paused', !paused).then(renderDownloads) }, paused ? 'Resume finding' : 'Pause finding')
    ),
    paused ? h('p', { class: 'muted' }, 'Paused: no new videos are being looked for. Downloads already going carry on.') : '',
    list.length
      ? h(
          'div',
          { class: 'list' },
          ...list.map((i) => {
            const p = i.progress;
            return h(
              'div',
              { class: 'item' },
              h(
                'div',
                { class: 'row' },
                h('div', {}, h('strong', {}, `${i.show} — ${i.title}`), h('div', { class: i.status === 'error' ? 'status error' : 'status' }, i.status === 'error' ? (i.error ?? 'Failed') : (p?.note ?? STATUS[i.status] ?? i.status))),
                h('div', { class: 'spacer' }),
                i.status === 'downloading' || i.status === 'queued' ? h('button', { class: 'link', onclick: action(i.id, 'pause') }, 'Pause') : null,
                i.status === 'paused' ? h('button', { class: 'link', onclick: action(i.id, 'resume') }, 'Resume') : null,
                i.status === 'error' ? h('button', { class: 'link', onclick: action(i.id, 'retry') }, 'Retry') : null,
                i.status === 'error' && i.pageUrl ? h('button', { class: 'link', onclick: action(i.id, 'findAgain') }, 'Find again') : null,
                h('button', { class: 'link danger', onclick: action(i.id, 'remove') }, 'Remove')
              ),
              i.status === 'downloading' ? h('div', { class: 'bar' }, h('div', { style: `width: ${Math.round((p?.fraction ?? 0) * 100)}%` })) : null
            );
          })
        )
      : h('p', { class: 'empty' }, 'Nothing downloading. Pick episodes in Discover.')
  );
}

// ---------- Library ----------

let openShow: string | null = null;

function episodeOrder(a: ViewItem, b: ViewItem) {
  const n = (t: string) => Number(t.match(/\d+(?:\.\d+)?/)?.[0] ?? Infinity);
  return n(a.title) - n(b.title) || a.createdAt - b.createdAt;
}

async function renderLibrary() {
  if (view.name !== 'library') return;
  await refreshItems();
  const done = items.filter((i) => i.status === 'done');
  const shows = new Map<string, ViewItem[]>();
  for (const i of done) shows.set(i.show, [...(shows.get(i.show) ?? []), i]);
  if (openShow && shows.has(openShow)) {
    const list = shows.get(openShow)!.sort(episodeOrder);
    main.replaceChildren(
      h('button', { class: 'link', onclick: () => { openShow = null; renderLibrary(); } }, '← All shows'),
      h('h1', {}, openShow),
      h(
        'table',
        {},
        ...list.map((i) =>
          h(
            'tr',
            {},
            h('td', {}, !i.watched ? h('span', { class: 'dot', title: 'Not watched yet' }) : null, i.title),
            h('td', { class: 'status' }, i.missing ? 'File missing' : formatBytes(i.bytes)),
            h('td', { class: 'status' }, i.watched ? 'Watched' : i.positionSec > 5 ? `Stopped at ${Math.floor(i.positionSec / 60)} min` : ''),
            h(
              'td',
              { style: 'text-align: right' },
              h('button', { class: 'link', disabled: i.missing, onclick: () => go({ name: 'player', id: i.id }) }, '▶ Play'),
              h('button', { class: 'link', onclick: () => api.call('action', i.id, i.watched ? 'unwatched' : 'watched') }, i.watched ? 'Mark unwatched' : 'Mark watched'),
              h('button', { class: 'link', onclick: () => api.call('action', i.id, 'reveal') }, 'Show file'),
              h('button', { class: 'link danger', onclick: () => confirm(`Delete “${i.title}” and its video file?`) && api.call('action', i.id, 'delete') }, 'Delete')
            )
          )
        )
      )
    );
    return;
  }
  openShow = null;
  const cards = [...shows.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([show, list]) => {
    const unwatched = list.filter((i) => !i.watched).length;
    return h(
      'div',
      { class: 'item', style: 'cursor: pointer', onclick: () => { openShow = show; renderLibrary(); } },
      h('strong', {}, show),
      h('div', { class: 'status' }, `${list.length} episode${list.length === 1 ? '' : 's'}${unwatched ? ` · ${unwatched} not watched` : ''} · ${formatBytes(list.reduce((n, i) => n + i.bytes, 0))}`)
    );
  });
  main.replaceChildren(
    h('div', { class: 'row' }, h('h1', {}, 'Library'), h('div', { class: 'spacer' }), h('button', { class: 'btn', onclick: () => api.call('openFolder') }, 'Open folder')),
    cards.length ? h('div', { class: 'list' }, ...cards) : h('p', { class: 'empty' }, 'No episodes yet. Find a show in Discover and download it.')
  );
}

// ---------- player ----------

function renderPlayer(id: number) {
  const item = items.find((i) => i.id === id);
  if (!item?.videoUrl) return back();
  const list = items.filter((i) => i.status === 'done' && i.show === item.show).sort(episodeOrder);
  const next = list[list.findIndex((i) => i.id === id) + 1];
  const video = h('video', { src: item.videoUrl, controls: true, autoplay: true }) as HTMLVideoElement;
  if (item.subtitlesUrl) video.append(h('track', { kind: 'subtitles', src: item.subtitlesUrl, srclang: 'en', label: 'English', default: true }));
  video.addEventListener('loadedmetadata', () => {
    if (!item.watched && item.positionSec > 5 && item.positionSec < video.duration - 10) video.currentTime = item.positionSec;
  });
  let lastSave = 0;
  const save = () => api.call('position', id, video.currentTime, video.duration || 0);
  video.addEventListener('timeupdate', () => {
    if (Date.now() - lastSave > 5000) {
      lastSave = Date.now();
      save();
    }
  });
  video.addEventListener('pause', save);
  video.addEventListener('ended', () => {
    save();
    if (next) go({ name: 'player', id: next.id }, false);
  });
  main.replaceChildren(
    h('div', { class: 'row' }, h('button', { class: 'link', onclick: () => { save(); openShow = item.show; back(); } }, '← Library'), h('strong', {}, `${item.show} — ${item.title}`), h('div', { class: 'spacer' }), next ? h('button', { class: 'btn', onclick: () => { save(); go({ name: 'player', id: next.id }, false); } }, `Next: ${next.title} →`) : null),
    h('div', { class: 'player', style: 'margin-top: 12px' }, video)
  );
}

// ---------- Settings ----------

async function renderSettings() {
  const s = await api.call<{ root: string; maxHeight: number }>('settings');
  const quality = h('select', {}, ...[1080, 720, 480].map((q) => h('option', { value: q, selected: q === s.maxHeight }, `${q}p${q === 1080 ? ' (best)' : q === 720 ? ' (about half the space)' : ''}`))) as HTMLSelectElement;
  quality.addEventListener('change', () => api.call('setQuality', Number(quality.value)));
  main.replaceChildren(
    h('h1', {}, 'Settings'),
    h('h2', {}, 'Where videos go'),
    h('div', { class: 'row' }, h('code', {}, s.root), h('button', { class: 'btn', onclick: () => api.call('openFolder') }, 'Open'), h('button', { class: 'btn', onclick: () => api.call('pickFolder') }, 'Change…')),
    h('p', { class: 'muted' }, 'Each show gets its own folder. Changing the folder restarts VidStash; videos already downloaded stay where they are.'),
    h('h2', {}, 'Stream quality'),
    quality,
    h('p', { class: 'muted' }, 'For streams that come in several qualities. Applies to episodes added from now on.')
  );
}

go({ name: 'discover' });
refreshItems();
