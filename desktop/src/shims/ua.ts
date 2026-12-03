/** Desktop Chrome's user agent (the version Electron ships), for the hidden browser and downloads alike. */
const chrome = (process.versions.chrome ?? '140.0.0.0').split('.')[0];
export const USER_AGENT = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chrome}.0.0.0 Safari/537.36`;
