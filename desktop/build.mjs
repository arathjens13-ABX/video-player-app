// Bundles the desktop app: the main process (with the phone app's download code
// from ../lib), the two preload scripts and the window's script.
import { build } from 'esbuild';
import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const lib = resolve(here, '../lib');

// The phone's log and user agent use React Native; the desktop has its own.
const shims = {
  name: 'desktop-shims',
  setup(b) {
    b.onResolve({ filter: /^\.\.?\/(\.\.\/)?(log|ua)$/ }, (args) => {
      const target = resolve(args.resolveDir, args.path);
      if (target === resolve(lib, 'log') || target === resolve(lib, 'ua')) {
        return { path: resolve(here, 'src/shims', `${target.endsWith('log') ? 'log' : 'ua'}.ts`) };
      }
      return undefined;
    });
    // Anything else from React Native or Expo would mean a phone-only file slipped in.
    b.onResolve({ filter: /^(react-native|expo|expo-.*|react)(\/.*)?$/ }, (args) => ({
      errors: [{ text: `${args.path} isn’t available on the desktop (imported by ${args.importer})` }],
    }));
  },
};

const common = { bundle: true, sourcemap: true, logLevel: 'warning', plugins: [shims], target: 'es2022' };

mkdirSync(resolve(here, 'dist'), { recursive: true });
mkdirSync(resolve(here, 'build'), { recursive: true });
await Promise.all([
  build({ ...common, entryPoints: ['src/main.ts'], outfile: 'dist/main.js', platform: 'node', format: 'cjs', external: ['electron'] }),
  build({ ...common, entryPoints: ['src/preload.ts'], outfile: 'dist/preload.js', platform: 'node', format: 'cjs', external: ['electron'] }),
  build({ ...common, entryPoints: ['src/finder-preload.ts'], outfile: 'dist/finder-preload.js', platform: 'node', format: 'cjs', external: ['electron'] }),
  build({ ...common, entryPoints: ['src/renderer/app.ts'], outfile: 'dist/app.js', platform: 'browser', format: 'iife' }),
]);
for (const f of ['index.html', 'style.css']) copyFileSync(resolve(here, 'src/renderer', f), resolve(here, 'dist', f));
copyFileSync(resolve(here, '../assets/images/icon.png'), resolve(here, 'build/icon.png'));
