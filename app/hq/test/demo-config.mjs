// Writes the settings of a made-up business, for a computer that only tries HQ out. It never replaces settings that are there.
import fs from 'node:fs';
import os from 'node:os';
import path, { WIN } from '../server/platform.js';

const root = path.join(import.meta.dirname, '../../..'), file = path.join(root, 'hq.config.json');
if (fs.existsSync(file)) { console.log('✗ This HQ has settings already: nothing changed'); process.exit(1); }
const c = JSON.parse(fs.readFileSync(path.join(root, 'hq.config.example.json'), 'utf8')), content = path.join(os.homedir(), 'HQ Content');
Object.assign(c, { appName: 'Demo HQ', appId: 'demohq', contentRoot: content, house: { ...c.house, slug: 'demo-painting-co', name: 'Demo Painting Co.', handle: 'demo' } });
fs.mkdirSync(path.join(content, 'My Posts'), { recursive: true });
// Notepad and Windows PowerShell put an invisible mark at the start of a file: HQ has to read past it.
fs.writeFileSync(file, (WIN ? '\ufeff' : '') + JSON.stringify(c, null, 2));
console.log(`✓ ${file}`);
