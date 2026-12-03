# VidStash for Windows

The same downloader as the phone app, on your PC: browse the sites in **Discover**, open a show,
tick episodes (or **Download all**), and they're found and downloaded one after another into
`Videos\VidStash\<Show>\`. Watch them in the **Library** (with subtitles when a stream has real
English ones), or open the folder and use any player.

## Install

1. Open the repo's **Releases → Latest build** and download **VidStash-Setup.exe** (installs, adds a
   Start menu entry) or **VidStash-Portable.exe** (runs from anywhere, nothing installed).
2. Windows shows "Windows protected your PC" because the app isn't signed: **More info → Run anyway**.

## How it works

- `src/main.ts`: window, requests from the window, and wiring.
- `src/finder.ts`: a hidden, muted browser window that opens episode pages and tries the servers
  best first, using the phone's `lib/finder.ts`, `lib/detector.ts` and `lib/probe.ts`. Pop-ups and
  navigations to other sites are blocked.
- `src/downloader.ts`: the phone's `lib/hls-download.ts` (streams → one MP4) and plain file
  downloads with resume, on Node's file system. Finds a video again once if its link expires.
- `src/store.ts`: `library.json` in the VidStash folder, next to the videos.
- `src/renderer/`: the window (plain DOM, no Node access; it can only make the requests listed in
  `src/preload.ts`).

Site pages are fetched through Chromium's network stack (sites behind Cloudflare accept it, and
cookies are shared with **Open site**), video hosts through Node's fetch.

## Develop

```bash
npm ci            # at the repo root first: the shared code's libraries
cd desktop
npm ci
npm start         # build and run
npm run typecheck
npm run dist      # Windows installer + portable .exe into release/ (on Windows, or CI)
```
