# HQ app (technical notes)

The app on your Mac or PC: every post you and Claude make, in one place to watch, approve and post. Runs at http://localhost:<port> (`hq.config.json`, bound to this computer only). Setup for a new person: `../../SETUP.md`.

| Screen | What it shows |
|---|---|
| **Home** | A billboard with the post that needs you most, then rows: Needs you, Pick up where you left off, Up next, one row per client, Live |
| **Pipeline** | Every post by step: idea, script, make, review, ready, scheduled, live |
| **Planner** | The month and week, open slots, film days, **Fix the week** when posts slipped |
| **Scripts** | Talking-video scripts, one a day, with Filmed it |
| **Inbox** | Instagram DMs and comments, with a 24-hour reply timer and quick replies (needs the Meta app: SETUP.md step 7) |
| **Trending** | Top posts in your niche, scored against each account's usual numbers (`data/swipe.db`, filled nightly by `scripts/swipe/`) |
| **Insights** | What worked, by account and format |
| **Spaces** | One page per client: calendar, week, brand and rules, onboarding, leads. **Present** shows a client their plan full screen |
| **Trim** | Cut, split, reorder and join clips, with undo |
| **Slide editor** | Change, move and resize the words on slides HQ drew |
| **Edit with Claude** | Say what to change in a video or slides, watch the preview, then apply it |
| **Review mode** | `#/review` (`hq review` or the Review button): the posts that need you, one after another, with Approve · next |
| **Post editor** | Media, one tab per platform with its caption, Write with Claude, pre-flight checks, Schedule, Post now, trial reel switch |

Off by default (switch on in `hq.config.json` → `features`, then `hq restart`): Edits, for people who have the Edits app.

## Where things come from
- **Settings:** `../../hq.config.json` (name, port, your own account, niche, content folder, screens). Read by `server/config.js`.
- **Your own posts:** `<contentRoot>/My Posts/<one folder per post>/` (images → carousel, video → reel, `caption.txt` → caption). Scanned every 5 minutes.
- **Client posts:** `<contentRoot>/Clients/<Client name>/01 Weekly/` and the captions in `clients/<slug>/weeks/*.md`. Scanned every 10 minutes.
- **Clients:** `clients/<slug>/profile.md`.
- **Instagram:** your own Meta app (Instagram API with Instagram login). The token lives in `.env` only.

## Rules built in
- **Nothing posts without you.** Posting only happens from the app (Post now, or Schedule). The `hq` command and Claude can't approve, schedule or post.
- **Scheduled posts go out only while this computer is awake** (the server runs in the background: a LaunchAgent on a Mac, `windows/serve.mjs` on a PC).
- **Media must be public for Instagram.** Each publish puts the files on a temporary Cloudflare Worker (`<appId>-media`, random folder); Instagram fetches them, and the files are removed right after.
- **Secrets** live only in `app/hq/.env` (git-ignored, mode 600).
- Removing a slide never deletes it: the file moves to a `_removed` folder.

## Developing
```bash
cd app/hq && npm install
npm run dev        # API on the HQ port (node --watch) + UI with hot reload on the port + 1000
npm run build      # rebuild the screens
npm run app        # rebuild + reinstall the Mac app, icon and LaunchAgent
hq restart         # after any change: builds what changed, restarts, reopens on the same page
npm test           # the quick tests
node test/everything.mjs   # photos, slides and every video edit, tried for real in an empty HQ (about 20 seconds on a Mac)
```
**Mac and PC.** One code base. `server/platform.js` holds what differs (paths, where programs are, Finder or Explorer, how to start Claude), `server/pictures.js` turns photos into JPEGs (sips on a Mac, ffmpeg on a PC), and everything else imports `path` from `platform.js`, never from `node:path`. The PC's own parts are in `windows/`:

| File | What it does | On a Mac |
|---|---|---|
| `install.mjs` (started by `../../install.ps1`) | Builds and installs: service, shortcuts, `hq` command | `macos/build-app.sh` |
| `serve.mjs` | Keeps the server running, no window; log in `data/server.log` | the LaunchAgent |
| `restart.mjs` | `hq restart` | `bin/restart.sh` |
| `nightly.mjs` | Turns the 4:30 refresh of Trending on or off | `scripts/swipe/install-nightly.sh` |
| `editing-tools.mjs` | Captions and Edit with Claude | `scripts/editing-tools.sh` |

Server: `server/` (Node 24, built-in SQLite at `data/hq.db`, no framework). UI: `src/` (React + Vite, lucide icons). Mac window: `macos/HQ.swift`. Design: `DESIGN.md`.
