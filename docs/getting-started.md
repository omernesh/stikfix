# Getting started with stikfix

**Stick a note on any web page. Your AI coding agent reads it and fixes it. That's the whole loop.**

![stikfix in action](media/01-hero.png)

## What you get

- **Drop a note on the exact thing** that's wrong — free-floating, or anchored to a DOM element — instead of screenshotting and typing a paragraph to describe it.
- **It lands on disk as a precise `.md` file** in your project's `notes/` folder, with selector, computed styles, `outerHTML`, and a screenshot already attached. Nothing to describe by hand.
- **Your agent reads it, fixes it, and replies** — right in the file. No fix gets lost three screens up a chat log.
- **The pin turns green ✓ on the page**, with the agent's one-line reply on hover. Anything ambiguous turns amber with a clarifying question instead of a guess.

Everything runs on `127.0.0.1`. No cloud, no accounts — your code and your notes never leave your machine.

## Install — Windows (the 2-minute path)

Download an installer and run it. On most home PCs you also load the extension by hand once, which takes a minute.

**Does Windows block the installer?** Our programs are not signed, so PCs with **Smart App Control** on will probably refuse them. Use the [`npx` path](#install--macos--linux--from-source-the-npx-path) instead, which runs on Node.js.

**"Windows protected your PC"?** That is the same reason. Click **More info**, then **Run anyway**. If your browser holds the file back, choose to keep it.

1. Grab the latest **`stikfix-setup-<version>.exe`** from the [releases page](https://github.com/omernesh/stikfix/releases/latest).
2. Run it. It asks for **administrator rights** — it needs them to write the browser policy that installs the extension for you. If someone else has to approve that with their account, use the [developer path](../README.md#developer-path-macos-linux-or-from-source-on-windows) instead: the installer would set stikfix up for them, not for you.
3. Choose a setup type:
   - **Complete** — host + extension in every Chromium browser it finds (Chrome/Edge/Brave) + run-on-login + desktop shortcut. No terminal needed.
   - **Custom** — pick components and tasks individually, and choose your **notes folder**.
4. The wizard also offers **"Install the review-notes skill for Claude Code"** — take it, and your agent already knows how to process notes the moment setup finishes.
5. It finishes with a **post-install health check**, verifying the host is bound, native messaging is registered, the browser policy is set, and the notes folder is writable.
6. Restart your browser. If the extension is there, you'll see **"Installed by your organization"** next to it. That's expected: it's how an extension installed by a policy always looks.
7. **Extension not there?** On most home PCs, Chrome and Edge refuse the automatic install; they only accept it on PCs managed by a company. Load it once by hand: open `chrome://extensions` (or `edge://extensions`), turn on **Developer mode** and leave it on, click **Load unpacked** and pick `C:\Program Files\Stikfix\extension`. It updates itself from then on.

The host starts automatically and shows up as a **system-tray icon** next to the clock — green means it's running. Windows usually hides it: click the arrow **^** there first. That same icon is where updates land later.

![Windows setup](media/07-tray-update.png)

Re-run `stikfix-host.exe doctor` anytime, or use the **"Stikfix Health Check"** Start menu shortcut. To remove everything, use Windows **Add or remove programs**. If you loaded the extension by hand, also remove it on the browser's extensions page.

## Install — macOS / Linux / from source (the `npx` path)

Same destination, by hand — this is the path for macOS, Linux, or building the extension from source on Windows.

**1. Install the host:**

```bash
npx --yes stikfix@latest init
```

Run it once per computer, from any folder; each site asks for its own notes folder on the first note. The command registers the native-messaging host for Chrome and Edge, creates a **"Stikfix Host" launcher**, puts the extension in `stikfix-extension` in your home folder, and auto-installs the **review-notes** skill (`--no-skill` to skip it).

**2. Start the host:** open **Stikfix Host**: on Windows on your Desktop, on Linux in the applications menu, on a Mac the file that the command names. On macOS and Linux it opens a window; keep that open while you use stikfix. Starting it again is safe — it won't spawn a duplicate. On Linux, the folder dialog for your first note needs `zenity` or `kdialog`; most desktops have one of them.

**3. Load the extension:**

1. Open `chrome://extensions` (or `edge://extensions`) and turn on **Developer mode**. Leave it on.
2. Click **Load unpacked** and pick the `stikfix-extension` folder in your home folder. From source, pick `.output/chrome-mv3/` in this repo instead.

The extension pairs with the running host by itself. If it didn't, the popup says why and what to do.

![The popup](media/06-popup.png)

## Your first note (the loop)

![The full stikfix loop](media/loop.gif)

1. Open your app, click **Enter Review Mode**.
2. Drop a **free note** anywhere, or click an element to anchor one — anchoring auto-captures the selector, styles, `outerHTML`, and a highlighted screenshot.
3. Tell your agent **"read my notes."**
4. Watch the pin turn **green ✓** with the agent's reply on hover — or **amber** if it needs you to clarify something.

![Element context](media/02-element-context.png)

Drop more notes, repeat. Pins update live as the agent works — no reload needed.

## The features, in pictures

**Element notes & context capture** — click any element and stikfix captures a robust CSS selector, computed styles, `outerHTML`, bounding box, and the React component name, plus an auto-highlighted screenshot showing exactly what you meant.

![Element context](media/02-element-context.png)

**Annotation drawing** — freeze the current view and draw an arrow, box, circle, line, or freehand mark right on the screenshot. It flattens into the image your agent sees — pixel for pixel.

![Draw on it](media/03-draw.png)

**On-page pins & two-way status** — pins stay put across reloads: yellow (unread), amber (flagged, agent has a question), green ✓ (resolved, agent's reply on hover).

![Pins](media/04-pins.png)

**Notes panel** — every note for the page (or the whole project) with status counts, filter chips, search, and click-to-jump.

![Notes panel](media/05-panel.png)

**Auto-update & system tray** — the extension updates itself; the host offers a SHA-256-verified one-click update from its tray icon.

![Auto-update](media/07-tray-update.png)

A few more worth knowing: **region/marquee capture** for a cropped screenshot of just the area you care about, **per-origin project routing** so every tab lands in the right project's `notes/` folder automatically, **git-sync mode** for working notes across two computers, and a **cross-browser host** that registers Chrome and Edge in one pass.

## Wire up your AI agent

The **review-notes** skill is the agent half of the loop. Both install paths above set it up automatically at `~/.claude/skills/review-notes/SKILL.md` — available in every Claude Code project, no manual copy.

Using Cursor, Codex, or another folder-reading agent instead? Point it at `skill/SKILL.md` in this repo — it's plain markdown, nothing Claude-specific.

Any of these kicks it off — including the **`/review-notes`** slash command in Claude Code:

- `/review-notes`
- "read my notes"
- "process review notes"
- "fix sticky notes"
- "what notes do I have"

Under the hood, it works through unread notes **oldest-first**, applies each fix, writes a `reply` into the note, and marks it **resolved** (or **flagged** if something's ambiguous). Re-running on a clean directory just says "no unread notes" — safe to fire any time.

## Staying current

- **Extension** — looks for a new release every hour and installs it by itself, never while a note is open. A copy you loaded by hand reloads itself once the files in its folder are newer, which the tray update takes care of on Windows.
- **Host** — checks GitHub every ~6 hours. When a new version lands, the tray icon offers **Update Stikfix (vX.Y.Z)** — one click downloads the installer, **verifies its SHA-256**, and applies it. Your notes folder and settings are preserved.

## Privacy

Everything runs on `127.0.0.1`. No cloud, no accounts, nothing to sign up for. Your notes stay on your machine unless you turn on "Sync notes to git". stikfix also checks GitHub for updates. See the [privacy policy](../store/privacy-policy.md).

Full details: [README.md](../README.md) · [LICENSE](../LICENSE)
