import Storage from 'expo-sqlite/kv-store';
import { useEffect, useState } from 'react';

export type StreamQuality = 1080 | 720 | 480;
export const QUALITY_OPTIONS: { value: StreamQuality; label: string; hint: string }[] = [
  { value: 1080, label: 'Best', hint: 'Up to 1080p' },
  { value: 720, label: '720p', hint: 'About half the space of 1080p' },
  { value: 480, label: '480p', hint: 'Smallest; fine on a phone screen' },
];

const KEY = 'settings.streamQuality';
const listeners = new Set<() => void>();

export function getStreamQuality(): StreamQuality {
  try {
    const v = Number(Storage.getItemSync(KEY));
    return QUALITY_OPTIONS.some((o) => o.value === v) ? (v as StreamQuality) : 1080;
  } catch {
    return 1080;
  }
}

export function setStreamQuality(q: StreamQuality) {
  try {
    Storage.setItemSync(KEY, String(q));
  } catch {
    // Falls back to the default next time.
  }
  listeners.forEach((l) => l());
}

export function useStreamQuality() {
  const [q, setQ] = useState(getStreamQuality);
  useEffect(() => {
    const l = () => setQ(getStreamQuality());
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  }, []);
  return q;
}

const LANDSCAPE_KEY = 'settings.startLandscape';
const landscapeListeners = new Set<() => void>();

/** Whether the player turns the screen sideways when a video opens (works with rotation lock on). */
export function getStartLandscape(): boolean {
  try {
    return Storage.getItemSync(LANDSCAPE_KEY) !== '0';
  } catch {
    return true;
  }
}

export function setStartLandscape(on: boolean) {
  try {
    Storage.setItemSync(LANDSCAPE_KEY, on ? '1' : '0');
  } catch {
    // Falls back to the default next time.
  }
  landscapeListeners.forEach((l) => l());
}

export function useStartLandscape() {
  const [on, setOn] = useState(getStartLandscape);
  useEffect(() => {
    const l = () => setOn(getStartLandscape());
    landscapeListeners.add(l);
    return () => {
      landscapeListeners.delete(l);
    };
  }, []);
  return on;
}

const SORT_KEY = 'settings.librarySort';

/** How the Library lists shows; remembered between launches. */
export function getLibrarySort(): 'recent' | 'az' | 'added' {
  try {
    const v = Storage.getItemSync(SORT_KEY);
    return v === 'az' || v === 'added' ? v : 'recent';
  } catch {
    return 'recent';
  }
}

export function setLibrarySort(sort: 'recent' | 'az' | 'added') {
  try {
    Storage.setItemSync(SORT_KEY, sort);
  } catch {
    // Not remembered; the default comes back next launch.
  }
}

const INTRO_KEY = 'settings.introSkip.';

/** How far Skip intro jumps for a series (seconds); 90 unless changed with a long-press. */
export function getIntroSkip(seriesKey: string): number {
  try {
    const v = Number(Storage.getItemSync(INTRO_KEY + seriesKey));
    return v >= 10 && v <= 600 ? v : 90;
  } catch {
    return 90;
  }
}

export function setIntroSkip(seriesKey: string, seconds: number) {
  try {
    Storage.setItemSync(INTRO_KEY + seriesKey, String(seconds));
  } catch {
    // Back to the default next time.
  }
}

const SITE_KEY = 'settings.discoverSite';

/** The site Discover shows; remembered between launches. */
export function getDiscoverSite(): string | null {
  try {
    return Storage.getItemSync(SITE_KEY);
  } catch {
    return null;
  }
}

export function setDiscoverSite(id: string) {
  try {
    Storage.setItemSync(SITE_KEY, id);
  } catch {
    // Back to the first site next launch.
  }
}

const SUBTITLES_KEY = 'settings.subtitles';

/** Whether saved subtitles show in the player (on unless switched off with the CC button). */
export function getSubtitlesOn(): boolean {
  try {
    return Storage.getItemSync(SUBTITLES_KEY) !== 'off';
  } catch {
    return true;
  }
}

export function setSubtitlesOn(on: boolean) {
  try {
    Storage.setItemSync(SUBTITLES_KEY, on ? 'on' : 'off');
  } catch {
    // Back to on next time.
  }
}

// Autopilot (lib/autopilot.ts). Numbers; 0 = off.
const autopilotListeners = new Set<() => void>();
export type AutopilotSetting = 'keepAhead' | 'cleanAfterDays' | 'storageLimitGB';
const AUTOPILOT_DEFAULTS: Record<AutopilotSetting, number> = { keepAhead: 2, cleanAfterDays: 0, storageLimitGB: 0 };

export function getAutopilot(name: AutopilotSetting): number {
  try {
    const v = Number(Storage.getItemSync(`settings.${name}`));
    return Storage.getItemSync(`settings.${name}`) !== null && Number.isFinite(v) && v >= 0 ? v : AUTOPILOT_DEFAULTS[name];
  } catch {
    return AUTOPILOT_DEFAULTS[name];
  }
}

export function setAutopilot(name: AutopilotSetting, value: number) {
  try {
    Storage.setItemSync(`settings.${name}`, String(value));
  } catch {
    // Stays as it was.
  }
  autopilotListeners.forEach((l) => l());
}

export function useAutopilot(name: AutopilotSetting) {
  const [v, setV] = useState(() => getAutopilot(name));
  useEffect(() => {
    const l = () => setV(getAutopilot(name));
    autopilotListeners.add(l);
    return () => {
      autopilotListeners.delete(l);
    };
  }, [name]);
  return v;
}
