/**
 * Runs in every frame of the hidden finder window: gives the detector script
 * (the same one the phone injects) a way to report what the page plays.
 */
import { contextBridge, ipcRenderer, webFrame } from 'electron';

import { DETECTOR_JS } from '../../lib/detector';

contextBridge.exposeInMainWorld('ReactNativeWebView', {
  postMessage: (data: unknown) => {
    if (typeof data === 'string' && data.length < 100_000) ipcRenderer.send('finder:message', data);
  },
});
// Before the page's own scripts, so its requests are seen from the start.
webFrame.executeJavaScript(DETECTOR_JS).catch(() => {});
