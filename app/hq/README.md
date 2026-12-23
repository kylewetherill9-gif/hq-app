# HQ app (technical notes)

The Mac app in the Dock: every post you and Claude make, in one place to watch, approve and post. Runs at http://localhost:<port> (`hq.config.json`, bound to this Mac only). Setup for a new person: `../../SETUP.md`.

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
- **Scheduled posts go out only while this Mac is awake** (the server runs as a LaunchAgent).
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
```
Server: `server/` (Node 24, built-in SQLite at `data/hq.db`, no framework). UI: `src/` (React + Vite, lucide icons). Mac window: `macos/HQ.swift`. Design: `DESIGN.md`.
