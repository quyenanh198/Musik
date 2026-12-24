/** True in the build for Cloudflare (`npm run build:cloud`): play and browse only, everything that edits is left out. */
export const LISTEN_ONLY = import.meta.env.MODE === 'cloud';
