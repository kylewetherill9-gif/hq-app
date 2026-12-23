# HQ: your content command center

HQ is an app for your Mac or Windows PC that runs your social media in one place. Plan posts on a calendar, write scripts, trim videos, edit slides, answer comments, see what's trending in your niche, and approve every post before it goes out.

This is a blank copy. There are no accounts, posts or keys in it. Everything you add stays on your own computer.

![HQ's Home screen](docs/home.jpg)

## What's inside
- **Home:** what needs you today, what's next, and your week's goal.
- **Pipeline and Planner:** every post from idea to live, on a board and on a calendar.
- **Editing:** Trim for videos, a slide editor for carousels, and Edit with Claude for everything else. You see a preview before anything changes.
- **Scripts:** a shot list and a film mode for your phone.
- **Inbox:** comments and DMs from the accounts you connect.
- **Trending:** the posts doing best in your niche, and your own take on any of them.

## What you need
- A Mac on macOS 13 or newer, or a PC with Windows 10 or 11.
- The **Claude** app with a paid plan (Pro or Max): https://claude.ai/download
- **Google Chrome**, which HQ uses to draw slides. On a PC, Microsoft Edge works too, and that is already there.
- About 30 minutes for setup, and 2 GB of free space.

Optional, and each has its own cost: Cook (posts for you) and Treg (finds the trending posts, about $0.30 to $0.60 a night).

## How to install it (5 steps)

1. **Install the Claude app** from https://claude.ai/download and sign in.
2. **Make a folder** called `HQ`.
   - Mac: on your Desktop.
   - PC: in your own user folder (`C:\Users\<your name>`), not on the Desktop. OneDrive often copies the Desktop to the cloud, and that slows HQ down.
3. **Open the folder in Claude Code.** In the Claude app, click **Code** at the top, then pick the `HQ` folder.
4. **Paste this one sentence** and press Enter:

   > Install HQ from the windows branch of https://github.com/kylewetherill9-gif/hq-app into this folder (git clone -b windows), then follow SETUP.md step by step to set it up for me.

5. **Answer Claude's questions**, one at a time. When it asks you to do something (like click **Allow** or **Yes**, or type your Mac password), do it and type `done`.

When it's finished, a new icon with the first letter of your app's name shows up: in your Dock on a Mac, on your Desktop and in the Start menu on a PC. Click it.

Using Codex instead of Claude? Open the `HQ` folder in the Codex app and paste the same sentence. It reads `AGENTS.md`, which says the same thing.

## After setup
- **Open HQ:** click its icon. On a PC you can right-click it in the taskbar and pick **Pin to taskbar**.
- **Make content:** talk to Claude Code in the `HQ` folder ("make 3 carousel ideas for this week"). What it makes shows up in HQ for you to approve.
- **Nothing ever posts without you.** Only you approve or schedule, from the app.
- **Something looks wrong?** Tell Claude Code what you see. It can fix and restart HQ for you (`hq restart`).

## What's different on a PC
- HQ opens in a Chrome or Edge window of its own, and Ctrl takes the place of ⌘.
- **Noise removal** is simpler: steady hiss and hum go, but it does less against strong wind than on a Mac.
- **Open in Edits** is Mac only, because the Edits app is.
- To take HQ off the PC again, tell Claude Code: "Run uninstall.ps1". Your files stay.

## Credits
Built on [hq-starter](https://github.com/andrewdias-source/hq-starter) by Andrew Dias. The other projects HQ uses are listed in [NOTICE.md](app/hq/third-party/NOTICE.md).
