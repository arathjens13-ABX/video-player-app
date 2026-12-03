/** The window's only way to reach the app: a fixed list of requests. */
import { contextBridge, ipcRenderer } from 'electron';

const CHANNELS = [
  'sites',
  'home',
  'ongoing',
  'search',
  'series',
  'add',
  'addLink',
  'items',
  'action',
  'position',
  'paused',
  'settings',
  'setQuality',
  'pickFolder',
  'openFolder',
  'openSite',
] as const;

contextBridge.exposeInMainWorld('vidstash', {
  call: (channel: string, ...args: unknown[]) => {
    if (!(CHANNELS as readonly string[]).includes(channel)) return Promise.reject(new Error(`Unknown request ${channel}`));
    return ipcRenderer.invoke(channel, ...args);
  },
  onChanged: (fn: () => void) => {
    ipcRenderer.on('changed', () => fn());
  },
});
