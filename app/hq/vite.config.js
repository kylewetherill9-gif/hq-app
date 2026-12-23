import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { PORT } from './server/config.js';
import { check } from './scripts/check.mjs';

// Dev: `npm run dev` serves the UI on the HQ port + 1000 and proxies the API to the HQ server (hq.config.json port).
// Prod: `npm run build` writes dist/, which the HQ server serves on its port.
const api = `http://127.0.0.1:${PORT}`;
export default defineConfig({
  plugins: [react(), { name: 'hq-check', apply: 'build', buildStart() { // before anything is written, so the last good build stays
    const bad = check();
    if (bad.length) this.error(`\n  ${bad.join('\n  ')}\n`);
  } }],
  server: {
    port: PORT + 1000,
    proxy: { '/api': api, '/media': api, '/thumbs': api, '/auth': api },
  },
});
