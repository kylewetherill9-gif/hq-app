import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import { Safe } from './components/ui.jsx';
import { startAlerts } from './components/Alerts.jsx';
import { reach, saveCopy, copyOf, startNet } from './lib/net.js';
import './styles.css';

// A picture that won't load leaves its box empty instead of a broken-picture icon, and shows again if it loads later.
for (const [type, bad] of [['error', true], ['load', false]]) {
  document.addEventListener(type, (e) => { if (e.target?.tagName === 'IMG') e.target.toggleAttribute('data-bad', bad); }, true);
}

// The app's name, your own account and which screens are on come from hq.config.json (GET /api/config).
// They load once, before the first screen draws: window.HQ.
const start = (cfg) => {
  window.HQ = { appName: 'HQ', house: {}, owner: {}, clientsLabel: 'Clients', features: {}, ...(cfg || {}) };
  document.title = window.HQ.appName;
  createRoot(document.getElementById('root')).render(<Safe><App /></Safe>);
  startAlerts();
  startNet();
};
// With no connection to the Mac, the copy kept on this phone (lib/net.js).
(async () => {
  const old = await copyOf('/api/config');
  const now = (async () => {
    const r = await reach('/api/config', {}, old ? 6000 : 0), cfg = r.ok ? await r.json() : null;
    if (cfg) saveCopy('/api/config', cfg);
    return cfg;
  })().catch(() => null);
  // A kept copy opens HQ at once if the Mac takes its time (it changes about never; the next open has the new one).
  return (await (old ? Promise.race([now, new Promise((r) => { setTimeout(r, 600); })]) : now)) || old || null;
})().then(start);
