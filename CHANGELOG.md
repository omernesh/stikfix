# Changelog

All notable changes to **stikfix** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed

- A second browser or browser profile on the same computer no longer asks for every folder again. The folder of each site, "Sync notes to git" and "Fetch teammates' notes" are now shared, so **switching sync on in one browser also applies to notes sent from the others**. A browser that already has its own folder for a site keeps it. Update both the host and the extension.

## [1.12.1] - 2026-12-26

### Updating
- As with 1.12.0: click the update in the tray icon, or run `npx --yes stikfix@latest init`. Your notes, folders and settings stay as they are.

### Fixed

- **Problems with "Update Stikfix" in the tray menu are now shown in a window** that says what to do. Until now they were only Windows notifications, which nobody sees while "Do not disturb" is on.
- The dot in the toolbar on the page was always green. It is now red while the host can't be reached, for example after stikfix was stopped or removed, and grey while the site has no folder. Point at the red dot to see why.

### Changed

- When a new version is out, the popup now says how to install it, and the link opens the download.
- On a site without a folder, such as on a second computer, the page now says that notes you already have appear once you choose their folder.
- For a project without a git repository, the popup now says what to do before notes can be synced.
- The Windows installer says beforehand that on most home PCs you load the extension yourself and can remove it like any other. The uninstaller says to restart the browser.

## [1.12.0] - 2026-12-26

### Updating
- As with 1.10.0: click the update in the tray icon, or run `npx --yes stikfix@latest init`. Your notes, folders and settings stay as they are.

### Fixed

- **"Sync notes to git" named a command that does not work.** For a new branch it said `git push -u`, which git refuses. It now names the whole command, for example `git push -u origin main`. Without a remote repository it says how to add one.
- **The page now tells you right away when a note does not reach the remote.** Until now the first failure was not shown until your next note, and a problem you had already solved was shown once more.
- **"Update Stikfix" in the tray menu did nothing** when stikfix had been started from PowerShell 7. The check of the downloaded installer could not run then. If this happens with your current version, start stikfix from its desktop icon, or run the new installer yourself.
- On Windows, `npx --yes stikfix@latest init` could seem to hang when a coding agent ran it to update a running host. The update was done, but the agent went on waiting.
- After uninstalling with the Windows installer, Chrome and Edge could still say "managed by your organization", because an empty policy was left behind.
- The popup showed a project as stopped although its notes were being saved.

### Changed

- The Windows installer: the last page now says how to get the extension. The page for the notes folder says that this is only the default, and that stikfix asks for each project's folder later.
- The website, the README and the guide now explain the Windows warnings for the unsigned installer, and where Windows hides the stikfix icon. The website also has steps for GitHub, a second computer and removing stikfix.

## [1.11.0] - 2026-12-25

### Updating
- As with 1.10.0: click the update in the tray icon, or run `npx --yes stikfix@latest init`. Your notes, folders and settings stay as they are. The new option needs both parts, so update the extension too.

### Working together

- New option "Fetch teammates' notes from git" in the popup, off by default and separate for each project folder. While Review Mode is on, notes that others pushed appear by themselves. It never brings in their code or overwrites your changes.

### Fixed

- A note that arrived in the first seconds of Review Mode was not shown until the next change.
- With "Sync notes to git" on, the popup now goes by what git says: the line that notes wait for your push stays until you have pushed, also after a restart of the host, and a message about a failed sync goes away once you have pushed the notes yourself. Notes that could not be sent, for example without internet, are also still named after a restart.

## [1.10.3] - 2026-12-25

### Updating
- As with 1.10.0: click the update in the tray icon, or run `npx --yes stikfix@latest init`. Your notes, folders and settings stay as they are.

### Fixed
- **A change to your code could get lost with "Sync notes to git" on.** The option is off by default. It happened when you sent a note while you had commits that were not pushed, then ran `git commit --amend`, and later `git pull --rebase`: the amended change was gone, without a warning. The reason was a merge commit that stikfix put on top of yours. It no longer does that. If you lost a change this way, `git reflog` still lists the commit that has it.

### Changed
- While you have commits that are not pushed, notes are saved and committed on your computer and go out with your next `git push`. The popup says so. Without such commits, notes are sent at once, as before.

## [1.10.2] - 2026-12-25

### Updating
- As with 1.10.0: click the update in the tray icon, or run `npx --yes stikfix@latest init`. Your notes, folders and settings stay as they are.
- If 1.10.1 does not start because OneDrive is not running, there is no tray icon. Then download the setup file from the releases page and run it. You don't have to uninstall first.

### Fixed
- **The host starts when OneDrive is not running.** With the project or notes folder in OneDrive or another cloud drive, it stopped with "Cannot read … .stikfix-port". stikfix now keeps its own files (port, access token, list of sent notes) in your home folder instead of in the project folder. Your browser stays connected. Notes that are only in the cloud can be read again once OneDrive runs; new notes are saved either way.
- `.stikfix-port`, `.stikfix-token` and `.stikfix-sent` in a project folder are no longer used. You can delete them once every computer that shares the folder has this version.
- Uninstalling on Windows left the script of the tray icon behind, and everywhere a few empty folders. They are removed now.
- The Windows uninstaller now tells you to remove a hand-loaded extension in your browser yourself.

## [1.10.1] - 2026-12-25

### Updating
- As with 1.10.0: click the update in the tray icon, or run `npx --yes stikfix@latest init`. Your notes, folders and settings stay as they are.

### Fixed
- Windows installer: unticking the desktop icon in an update also removes the icon that is already there.
- If you choose "Allow" on a page where the browser permits no extensions, the popup opens and says so. Before, nothing happened.
- "Note saved, but git sync is failing" stays on the page until the next note is saved. Before, it already went away when you clicked "Send".
- Linux without `zenity` and `kdialog`: stikfix now says that it cannot show the folder dialog and what to install. It also says so when they cannot reach the screen. Before, it said that you chose no folder.
- `npx stikfix init --help` and `uninstall --help` show the help. Before, they installed or removed stikfix.

### Changed
- `init` says in plain words what to do next, and no longer lists internal details. On Linux it names the entry in the applications menu.
- `uninstall` gives the command that stops a host that is still running.
- A host that you start in a terminal window says that it is running and that the window must stay open. Before, it printed a technical line with its access token.

## [1.10.0] - 2026-12-25

### Updating
- As with 1.9.0: click the update in the tray icon, or run `npx --yes stikfix@latest init`. Your notes, folders and settings stay as they are.

### Added
- **Everything except drawing on a screenshot works with the keyboard alone.** Notes, the list and the popup can be reached with Tab. **Alt+Shift+K** goes to the toolbar in Review Mode; you can change it at `chrome://extensions/shortcuts`.
- Picking with the keyboard: the arrow keys go to the parent, the first child and the neighbours, Tab goes to the next link or button, Enter picks. For a screenshot, Enter takes everything you see.
- Screen readers get a name and the status for every note, and hear messages and the element you are about to pick.

### Changed
- Choosing a note in the list now also opens it.
- Esc closes a note from any of its buttons, not only from the text. With the keyboard, the focus then goes back to where you were; with the mouse, back to the page.
- Leftover test notes appear only once in the notes list: in the box that offers to delete them.
- **When git sync fails, stikfix says in one sentence what is wrong and what to do.** What git itself says is behind "Details". When GitHub finds a secret in a note, it names the file. Passwords and tokens in addresses are hidden.

### Fixed
- **Review Mode starts by itself after you choose "Allow".** Before, the first click on "Enter Review Mode" ended with the browser's question, and nothing happened after the answer.
- When the host is not running, a note says so in plain words and how to start it, instead of "Host unreachable: TypeError: Failed to fetch". The message goes away when you send the note again.
- Windows installer: one Stikfix icon on the desktop instead of two, and none if you don't want one. The Start menu folder is called "Stikfix" instead of "(Default)". No box covers the "Next steps" page any more.
- Sending a note again after its answer got lost no longer saves it twice, also when the host was restarted in between or the element's screenshot looks different now.
- An unsent note comes back after a reload even when the app had changed the address and you typed nothing since.
- Git sync leaves out unfinished files that an ended host left in the notes folder, and the host deletes them when it starts.
- `init` keeps the port of a host that was started with `--port`.
- Windows: a host is recognized when its folder is written in other upper and lower case.

## [1.9.0] - 2026-12-25

### Updating
- **Windows installer:** click the update in the tray icon. The extension follows by itself.
- **`npx`:** run `npx --yes stikfix@latest init`. It also replaces the host that is running. A folder is no longer needed.
- **From 1.7.1 or older:** also read "Upgrading" under 1.8.0 below. The extension got a new ID there.

### Added
- **The extension follows a host update right away.** When the host is newer than the extension, the extension updates itself as soon as no note is open, instead of at the next hourly check. If that doesn't work, the popup says so and what to do.
- After the first installation, a page explains the first steps. The popup says in plain words when stikfix cannot work on a page, when a site has no folder yet, and when the host is not running ([#58](https://github.com/omernesh/stikfix/issues/58)).
- Every button on the page explains itself when you point at it, the toolbar shows the project's name instead of a cut-off path, and a first-time hint says where to start ([#57](https://github.com/omernesh/stikfix/issues/57)).

### Changed
- **`npx stikfix init` no longer needs a project folder.** Run it once, from anywhere, and it covers all your projects. Without `--root` it keeps the default folder you already have, or uses `stikfix-notes` in your home folder (in Documents on Windows). Before, it used the folder you ran it in.
- **Large projects are faster ([#45](https://github.com/omernesh/stikfix/issues/45)).** The host no longer reads every note again every four seconds, only those that changed.

### Fixed
- **After an update with `npx`, the old host no longer keeps running ([#64](https://github.com/omernesh/stikfix/issues/64)).** `init` stops it, starts the new one and says so, also for the hosts of your other projects. Notes you are writing stay open. It only stops hosts that stikfix itself started; for others it names the command that stops them.
- **The blue "Send" button in the toolbar no longer saves a junk note ([#55](https://github.com/omernesh/stikfix/issues/55)).** It was a leftover from development and saved "stikfix relay proof", which agents then worked on. It is now "Choose folder", shown only while a site has none. The notes panel lists such notes and deletes them if you want.
- **An unsent note is no longer lost ([#37](https://github.com/omernesh/stikfix/issues/37)).** Its text, screenshots and element come back after a reload, a click on a link, Esc, a click on another note, or closing the review tools. Only Send and Cancel end a note. Unsaved changes to an existing note are kept too. Two tabs on the same page each keep their own note. Very large screenshots are not kept, and nothing is kept from private windows.
- **A note you are writing stays open when a web app changes the address** without reloading the page.
- **A full disk or a crash no longer destroys the note you are editing ([#38](https://github.com/omernesh/stikfix/issues/38)).** The old note stays until the new text is completely on the disk. A new note appears in the folder only when it is complete, also when the host is ended in the middle.
- **Saving an edit no longer overwrites a change made elsewhere ([#39](https://github.com/omernesh/stikfix/issues/39)).** When an agent, another computer or another tab changed the note in the meantime, stikfix shows both texts and asks you to save again.
- One note that cannot be read, for example while OneDrive is not running, no longer hides all the others. stikfix shows the rest and says that one is missing ([#40](https://github.com/omernesh/stikfix/issues/40)).
- An element note can be sent without its screenshot when the browser refuses to take one ([#41](https://github.com/omernesh/stikfix/issues/41)).
- The Windows installer ends with what to do when the browser refuses the extension, which is normal on home PCs. The guide says so too ([#42](https://github.com/omernesh/stikfix/issues/42)).
- The Windows installer now warns when another account approved it. It would set stikfix up for that account and not for yours ([#43](https://github.com/omernesh/stikfix/issues/43)).
- After sending, the page says "Saved as note 0001 in myapp" instead of a broken path. The first note in a folder also says how to go on ([#56](https://github.com/omernesh/stikfix/issues/56)).
- Clicking a pin while writing a note no longer disables the + button.

## [1.8.0] - 2026-12-25

### Upgrading from 1.7.1 or older
**Run the Windows installer once** (or click the update in the tray icon, which does the same). The extension has a new ID, because the key that signed the old one was lost. Browsers treat it as a different extension, so the old one cannot update itself to it.

- **Your notes are safe.** They are files in your project folders, not in the browser.
- The installer removes the old extension and adds the new one. Restart the browser if it does not switch by itself. Finish any open note first.
- Pairing happens by itself.
- **Set these again:** "Sync notes to git" (it starts switched off), the folder for each site (you are asked at the first note), the hints setting, and the toolbar pin.
- **Loaded the extension by hand?** Remove the old one on the extensions page, then load the new folder. If you use `npx stikfix`, run `npx --yes stikfix@latest init --root <your project>` again so the new extension can pair.
- **Smart App Control will probably block the installer** and `stikfix-host.exe` on PCs where it is on, because our programs are not signed. On those PCs, use the [developer path](README.md#developer-path-macos-linux-or-from-source-on-windows), which runs on Node.js instead. **If stikfix was installed with the installer, first** stop the host in the tray icon and uninstall stikfix in Windows. After that, run `npx --yes stikfix@latest init`. The other way round, the uninstaller removes what `init` has just set up.

### Changed
- **Windows installer:** it now says what it changes on your PC before it starts. The host shows up in Windows as "Stikfix" instead of "Node.js".
- **Privacy policy:** it now covers update checks and "Sync notes to git", which it left out before.

### Added
- **`npx stikfix init` now brings the extension along.** It puts it in `stikfix-extension` in your home folder, ready to load. Before, the npm package didn't contain it, and `init` pointed to a folder that wasn't there. Running `init` again updates it.
- **The extension updates itself.** It looks for a new release when the browser starts and every hour, and installs it as soon as no note is open. A copy loaded by hand reloads itself when the files in its folder are newer. Pages in Review Mode carry on after an update.
- The popup shows the installed version, and says when a newer one is out.
- The Windows installer also puts the extension in `Stikfix\extension`, for PCs where the browser refuses the automatic install.

### Fixed
- **The tray icon no longer offers the Windows installer to people who set stikfix up with `npx` ([#25](https://github.com/omernesh/stikfix/issues/25)).** It would have installed a second copy. It now shows the command that updates stikfix and copies it.
- **Pairing on macOS and Linux finds Node.js when it came from nvm or Homebrew, and works in Edge ([#26](https://github.com/omernesh/stikfix/issues/26)).**
- **The project list on the page no longer shows stopped projects as running ([#27](https://github.com/omernesh/stikfix/issues/27)).** They are listed under "Recent", where picking one starts it.
- **Running `npx stikfix init` from a script or an AI agent no longer switches autostart off ([#24](https://github.com/omernesh/stikfix/issues/24)).** It leaves autostart as it is. `--startup` and `--no-startup` still change it.
- **stikfix set up with `npx` keeps working when npm's cache is cleared ([#23](https://github.com/omernesh/stikfix/issues/23)).** The launcher, autostart and pairing pointed into that cache. `init` now puts the host into a folder that stays.
- **The popup says what is actually wrong when it can't connect.** It said "Host found" when none was running, and "No projects yet" when one was running but could not be paired. Now it names the problem and shows the next step, with a button that starts the host.
- Stopped projects no longer have a green "connected" dot in the popup.
- **Uninstalling on Windows** now stops the running host. Before, the host kept running and its program file stayed behind.
- **Installed copies never received updates.** The extension did not name its update address, so browsers stayed on the version they first installed.
- **Notes no longer fail with a bare "unauthorized" ([#2](https://github.com/omernesh/stikfix/issues/2)).** When a project's host stopped and another project's host took over its port, the extension kept sending the first project's token to the second host, and its automatic re-pairing refreshed the default project's token instead of the one that was needed. The extension now finds the right running host, pairs with that one, and delivers the note. If the project's host is not running, the message says so and tells you what to do. A note is never delivered to a different project's folder, even if both folders have the same name; the second one is listed as, for example, `app (b)`.
- **The target label names the folder your notes go to.** It could show one project's name next to another project's path.
- **Several projects found at once are all paired.** Only the last one kept its token before.
- **Editing a note keeps all of it.** The editor was filled with only the first line, so saving a longer note deleted the rest, and saving an element note also deleted its element context.
- **One damaged note no longer hides every pin**, and notes saved with Windows line endings are shown and editable.
- Note numbers past 9999 work.
- **A note that is too large now says so** instead of "host unreachable", and a malformed edit request can no longer blank a note.
- **Git sync works for several computers or teammates in one project.** Notes used to stay on your computer once someone else had pushed first. They are now combined with the other person's, without touching your files. Edited, deleted and archived notes are synced too, with the next note.
- **Two notes with the same number are told apart.** Editing or deleting one could change the other.
- **A failing git sync is shown when you send a note**, and it can no longer hang waiting for a password. Notes for a folder you picked are synced in that folder's repository.
- **No more dialogs when Windows starts.** The sign-in launcher could show a script error, for example "The cloud file provider is not running" when the project is in OneDrive, and the host did not start. It now waits up to five minutes until OneDrive or a network drive is ready, stays quiet, and writes the result to `stikfix-launch.log`. Starting the host yourself now tells you if it did not start; it used to say "running" either way.
- **Security: your pairing token stays out of your git repo.** The host now lists `.stikfix-token` and `.stikfix-port` in the project's local `.git/info/exclude`, so `git add` skips them. If they are already committed, the popup and `stikfix doctor` tell you how to remove them; stikfix does not change your repo itself.
- **Security: web pages can no longer read your project's path and name from the host.** Only the browser extension and programs on your computer can.
- **No duplicate note when a reply gets lost.** Pressing Send again returns the note that was already saved.
- **Git sync pushes notes only.** It used to push your own unpushed commits along with them.
- **The git sync switch belongs to one project folder.** It used to belong to the host, which can write notes for several folders. A switch you had on stays on for that host's own project; turn it on again for other folders. The same goes for the host's `--git-sync` flag. An updated host syncs again once the extension is updated too.

## [1.7.1] - 2026-07-18

### Added

- **The `review-notes` agent skill now installs itself.** The Windows installer offers an "Install the review-notes skill for Claude Code" task, and `npx stikfix init` installs it automatically — both to the user-level `~/.claude/skills/review-notes/SKILL.md`, so every Claude Code project can run "read my notes" with no manual copy. Pass `npx stikfix init --no-skill` to skip; `npx stikfix uninstall` removes it.

## [1.7.0] - 2026-07-18

### Added

- **Host auto-update (notify + 1-click apply).** The host now checks GitHub for a newer release on startup and every 6 hours and advertises it on `GET /status` (`update.available` / `latestVersion`). The system-tray icon shows an "update available" balloon and an **Update Stikfix (vX.Y.Z)** menu item; clicking it downloads the new installer, verifies its SHA-256, and runs it (one Windows permission prompt) to replace and restart the host. The browser extension continues to auto-update via Chrome's extension policy.
- Each release now publishes a `latest.json` manifest (version, download URL, SHA-256) consumed by the host update checker.

### Changed

- The Windows installer now stops a running host before copying files, remembers the chosen notes folder across (re)installs, and starts the host after a silent update.

## [1.6.2] - 2026-07-18

### Fixed

- **Notes are writable on sites with keyboard shortcuts.** Typing a note on pages like GitHub no longer triggers the site's hotkeys (e.g. "s" focusing GitHub search). The review UI's shadow root now isolates keyboard events (`isolateEvents`) so keydown/keyup/keypress originating inside a note never bubble to the page.
- **System-tray icon shows the stikfix logo instead of a generic Windows icon.** The tray helper now loads `stikfix.ico` from the host executable's own directory (where the installer ships it), fixing the fallback-to-stock-icon on real installs.

## [1.6.1] - 2026-07-18

### Fixed
- **Installer now actually starts the host — auto-pair works on first launch.** On a fresh install the host never started, so the extension popup showed *"Auto-pair failed… Unexpected native host response"* and no tray icon appeared. Root cause: the hidden VBS launcher (and the Doctor health-check) built a `cmd /c "<exe>" … "<root>"` command line that both starts and ends with a quote, so `cmd.exe` strips the outer quotes and mangles the spaced `C:\Program Files\Stikfix\…` path — the `serve` process never ran. Fixes:
  - The exe launcher now runs the standalone `stikfix-host.exe` **directly** via `WScript.Shell.Run` (no `cmd /c`), which quotes the spaced path correctly.
  - The installer **starts the host automatically the moment setup finishes** (no manual step, no reboot), and gives the health-check page a moment to see it running.
  - The **Doctor health-check page is no longer blank** — the same `cmd /c` quoting bug left the memo empty; it now captures output correctly.
- **Auto-pair self-heals when the host isn't running.** The native-messaging host now **starts the HTTP host on demand** when a `GET_TOKEN` request arrives with no `.stikfix-token` on disk (fresh install or host stopped), polls briefly for readiness, and returns the token — so opening the extension popup "just works" without hunting for a start step.
- **The popup surfaces the real error.** A non-token native reply previously always showed the generic *"Unexpected native host response"*; it now shows the host's actual message (e.g. *"No .stikfix-token… "*, *"Config not found. Run: npx stikfix init"*), so failures are diagnosable instead of opaque.

## [1.6.0] - 2026-07-18

### Added
- **One-click Windows installer (`stikfix-setup-x.y.z.exe`).** A signed Inno Setup installer replaces the terminal-only `npx stikfix init` flow for non-developer machines. It offers a **Complete** install (host + every detected Chromium browser + run-on-startup + desktop icon, fully automatic) or a **Custom** install where you pick components (host, per-browser extension) and tasks (run-on-startup, desktop shortcut). The wizard finishes with a **post-install health check** (Doctor) showing a ✓/✗ verification of every part of the setup.
- **Standalone host binary (`stikfix-host.exe`, Node SEA).** The host now ships as a single self-contained executable that needs **no Node.js on the target machine** — resolving the most common fresh-install failure. It multiplexes every role by subcommand: `serve` (HTTP host), `native` (native-messaging, auto-detected when a browser launches it), `register` (non-interactive setup), `doctor` (health check, `--json` supported), and `uninstall` (idempotent teardown).
- **Automatic cross-browser extension install via signed CRX + policy.** The extension is packed into a CRX3 signed with the project key (stable ID `ccdfmbhd…`) and force-installed into Chrome/Edge/Brave via `ExtensionInstallForcelist`, pointed at a self-hosted update manifest on GitHub Releases. The policy writer is idempotent and never clobbers unrelated forcelist entries; uninstall removes only stikfix's entry.
- **Build tooling:** `npm run pack:crx`, `npm run gen:update-xml`, `npm run build:sea`, and `npm run build:installer` (orchestrates build → SEA → CRX → update manifest → ISCC into `dist/installer/`).

### Fixed
- **Desktop shortcut now lands on the real Desktop under OneDrive.** The launcher shortcut hardcoded `%USERPROFILE%\Desktop`, which does not exist when OneDrive "Known Folder Move" redirects the Desktop — so shortcut creation failed. It now resolves the actual Desktop via `[Environment]::GetFolderPath('Desktop')` (and the installer uses Inno's OneDrive-aware `{autodesktop}`).

## [1.5.1] - 2026-07-18

### Fixed
- **Fresh installs no longer crash the host on launch.** The published npm tarball omitted `dist/lib/pin-position.js` — the `files` allowlist shipped `dist/host/src` but not `dist/lib`, so the HTTP host (`dist/host/src/index.js` → `read-note.js`, which imports `../../lib/pin-position.js`) died with `ERR_MODULE_NOT_FOUND` on any machine that installed from npm. Added `dist/lib/pin-position.js` to the `files` allowlist; verified present via `npm pack --dry-run`.

## [1.5.0] - 2026-07-18

### Added
- **Git-sync mode (opt-in, per project).** A new **"Sync notes to git"** toggle in the extension popup — off by default — makes the host automatically `git add` / `git commit` / `git push` after writing each captured note (and its screenshots), pathspec-limited to `notes/` so it never touches the owner's code changes. A new `--git-sync` host CLI flag sets it as a machine-level default. This lets notes captured on one computer show up (via `git pull`) on another computer where the AI agent works — notes stay plain markdown files, read exactly as before. The host uses the machine's existing git auth (SSH/credential manager); stikfix stores no token.
- **`/status` reports git-sync state.** The host status endpoint now includes `gitRepo` (whether the project root is a git repository) and `gitSyncStatus` (whether git-sync is enabled and its last commit/push outcome), so the extension and other tooling can surface sync health.
- **`review-notes` skill updated for git-sync.** `skill/SKILL.md` now documents pulling before reading notes (so notes pushed from another machine are visible) and committing/pushing the skill's own frontmatter edits (`status: resolved`, `reply`, etc.) in git-sync projects, since the host only auto-commits new note captures, not the skill's later edits.

### Changed
- **Dark-theme polish across the on-page UI and popup.** The on-page chip, notes panel, note cards, and toasts now share a cohesive dark surface with lighter outlines so each box stands out against the page. The chip and notes panel each gained a **`||` drag grip** signalling they can be grabbed and dragged, and the **notes panel is now draggable** by its header (previously fixed in place). The popup is a clean edge-to-edge dark surface. Purely visual — all drag, routing, and capture behaviour is unchanged.

### Fixed
- **The "Sync notes to git" toggle now persists.** It previously reset to unchecked every time the popup reopened: prefs saved before the git-sync field existed had no `gitSync` key, and the storage fallback only fills a wholly-absent item (it never back-fills a new key), so both the read and the write threw and were silently swallowed. The popup read/write and the background send path now tolerate the missing key and initialise it on first write.

### Added
- **Annotation drawing toolbar.** A new **✎ Annotate** button on every note card opens a floating dark-pill toolbar for marking up a screenshot. Entering draw mode freezes the current page as a still image (stikfix's own UI is excluded from the capture, same as the region tool), then you can draw **arrows, lines, rectangles, circles/ellipses, and freehand marker** strokes — with a **color** picker and **stroke-thickness** control, a live drag-preview, select-move-delete, and `Ctrl+Z` undo. Clicking **Save** flattens the shapes into the captured PNG and attaches it as a normal screenshot, so it travels to disk with the note exactly like today's screenshots — no host, frontmatter, or file-format change. The on-screen preview matches the saved pixels exactly (the editor and the flattener share one draw routine).

### Changed
- **Chip and floating "+" button refreshed to a dark-pill look.** The on-page chip and FAB now use the same dark slate + blue-accent styling as the new drawing toolbar (rounded corners, softer shadow, hover/press feedback) for a cohesive on-page UI. Purely visual — all drag, routing, and button behavior is unchanged; the green/red host-connection dot keeps its meaning.
- **Simplified the popup to match an auto-connect workflow.** Removed the per-host token-entry list (token input · Apply · Clear · remove), the host-count summary, and the "+" add-host form — they were confusing and redundant now that hosts auto-connect. The popup is now just the header + Refresh, the Recent Projects quick-connect list (click to attach/launch and to switch projects), Enter Review Mode, and the routing line. Manual token entry is gone; connecting is handled by auto-connect and the native pairing button.
- **Auto-connect now also runs on Refresh / popup-open**, not only on Chrome startup. `REFRESH_HOSTS` now silently fetches each discovered host's token via native messaging, so starting a host *after* Chrome is already running connects it the moment you open the popup — no manual token entry.

### Fixed
- **Critical: every note Send failed with "Host unreachable: TypeError: Failed to fetch."** The service-worker relay had been refactored to take a URL *path* and build `http://127.0.0.1:<port><path>` in one place, but the five call sites (send / list / edit / delete / screenshot) still passed **full URLs** — producing a malformed double-prefixed URL that made `fetch` throw on every request, so no note could be captured. All call sites now pass paths. A dropped note is a regression; this restores reliable capture.
- **The relay now self-heals a stale host port.** On a network-level failure it re-runs host discovery, rematches the host (by name, else the sole live host), persists the corrected port to the registry, and retries once — so sends recover after the host restarts onto a different port (39240–39260) while Chrome stays open, instead of dead-ending. A host that is genuinely down still surfaces the visible "Host unreachable" toast (no silent drop).

## [1.3.2] - 2026-07-05

### Fixed
- **Critical: the package failed to install via `npm install` / `npx`.** The `postinstall` guard meant to skip `wxt prepare` for consumers was inverted — on a machine without `wxt` (every end-user install) it ran `wxt prepare` anyway, which errored with `'wxt' is not recognized`, aborting the install so no `stikfix` CLI bin was ever linked. This is why `npx stikfix init` could appear to do nothing. `postinstall` now runs `wxt prepare` only when `wxt` actually resolves and never fails the install. Affected 1.3.0–1.3.1 and earlier; **use 1.3.2+**.

## [1.3.1] - 2026-07-05

### Changed
- **`npx stikfix init` no longer requires `--root`.** When omitted, it defaults to the current working directory (prints `no --root given, using current directory: <cwd>`), so running it from inside your project folder just works. Pass `--root <dir>` to target a different folder.

### Fixed
- Startup de-registration (`--no-startup`, and `uninstall` when no autostart was set) no longer prints a spurious `ERROR: The system was unable to find the specified registry key or value.` — `reg DELETE` output is now suppressed since idempotent removal of an absent value is expected, not an error.

## [1.3.0] - 2026-07-04

### Added
- **Quick-connect recent projects.** The extension now remembers the last projects you used (a capped, most-recent-first list) and surfaces them in two places: a **"Recent projects"** section in the popup, and a **"Recent"** group in the on-page chip's project dropdown. Clicking one connects you in a single action — if that project's host is already running it just re-attaches; if it's stopped, the extension **launches the host for you** (via a new native `START_HOST` message that spawns the host detached — the native host still never listens on a socket itself) and connects once it comes up. Idempotent: a running project is never double-spawned.
- **Auto-connect on Chrome start.** On browser startup (and on extension install/update) the service worker now not only discovers running hosts but also silently fetches each one's token via native messaging, so your hosts are connected without opening the popup. Powered by an extended native `GET_TOKEN` that accepts an optional `root`, letting the extension fetch a token for *any* project it knows about (not just the one in `config.json`).
- **Run the host on Windows login.** `npx stikfix init` now asks *"Start stikfix host automatically on Windows login?"* (default **Yes**; `--startup` / `--no-startup` bypass the prompt, non-interactive shells skip it). When enabled it registers the existing hidden VBS launcher under `HKCU\…\CurrentVersion\Run`; `npx stikfix uninstall` removes it. `config.json` gains `hostEntry` / `nodePath` so the host can be relaunched cleanly — **existing installs should re-run `npx stikfix init` once** to pick these up and to see the startup prompt.
- **System-tray host indicator (Windows).** The running host now shows a tray icon whose presence means "host is running." It polls `/status` (green = running · tooltip shows the project + port; grey = not responding), self-exits when the host stops, and offers a right-click menu: **Open notes folder**, **Stop host**, **Quit tray**. Best-effort and Windows-only — it never affects the host on other platforms and can never crash it (a dropped note remains the one thing that must never happen).

### Changed
- **Chip shows the project name after you pick one.** Once you choose a folder or project in the chip dropdown, the chip collapses to the project's name instead of leaving the confusing "— select project —" placeholder, and re-opening the dropdown pre-selects the current project.

### Fixed
- Native `GET_TOKEN` with an explicit `root` no longer silently falls back to the default project when that root is invalid — it now returns a precise error instead of the wrong project's token.
- Quick-connect no longer leaves a row stuck spinning if the post-connect UI refresh fails, and every connect failure is now both surfaced to the user and logged.
- Quick-connect to an already-running host no longer risks spawning a duplicate host when an internal reconcile error occurs (that error now propagates instead of being swallowed).

## [1.2.0] - 2026-07-01

### Added
- **"Read / Archived" filter in the Notes panel + honest status counts.** The panel now has a `Read` chip listing archived notes (`*.read.md` / `status: read`), and the `All`/`Unread`/`Flagged`/`Resolved` chips count active work while `Read` counts the archive — so resolved/dismissed notes are no longer invisible and the counts reflect reality. This is panel-only: the page-pin layer and the live poller still exclude done notes (a `done=1` opt-in flows panel→SW→host `GET /annotations`), so read/resolved pins never reappear on the page (the v1.0.4 invariant holds).
- **"Browse folder…" in the chip dropdown.** Review Mode's project pull-down now has a `📁 Browse folder…` item at the top, so you can pick the project folder for the current site directly — no longer only via the first Send. Selecting it opens the OS folder dialog, persists the origin→folder mapping, and the chip self-updates to the `→ name · <folder>` routed label. The existing host-routing options and the Send→needs-folder flow are unchanged.
- **Firefox MV3 support (full port).** New `npm run build:firefox` WXT target emits a Firefox build with `browser_specific_settings.gecko.id` (`stikfix@stikfix.com`, `strict_min_version 109.0`). `npx stikfix init --root <dir> --browser firefox` registers a Firefox native-messaging host — `allowed_extensions` (gecko id) instead of `allowed_origins`, Mozilla manifest paths (macOS/Linux) and the `HKCU\Software\Mozilla\NativeMessagingHosts` registry key on Windows. The Chrome build is unchanged (same `key`, same derived extension ID).

### Changed
- **Renamed: stickyfix → stikfix.** The project, npm package (`stikfix`), CLI (`npx stikfix init`), native-messaging host id (`com.stikfix.host` + its OS registry keys), Firefox add-on id (`stikfix@stikfix.com`), env-var prefix (`STIKFIX_*`), and the on-disk `.stikfix-token` / `.stikfix-port` files are all renamed to **stikfix**. New home: `github.com/omernesh/stikfix` and `stikfix.com`. The Chrome extension's pinned ID is unchanged, so existing Chrome users keep the same extension; anyone who ran the old host must re-run `npx stikfix init` to re-register it under the new id.

### Fixed
- **Stale/orphaned pins are hidden instead of cluttering the page.** On SPAs, an element pin whose CSS selector no longer matches a live DOM node (the target re-rendered/disappeared) used to render greyed at its last-known rect — the declutter then fanned dozens of them into a corner cluster. Orphaned element pins are now hidden (`display:none`) and excluded from declutter; they reappear automatically if the anchor resolves again on scroll/DOM change. The note file and its Notes-panel entry are untouched (no data loss — the reliable-capture invariant holds). Free-floating pins are never affected.
- **Hermetic port-scan test (WR-06).** The test previously hardcoded the production port `39240` as its "occupied" blocker, so it failed with `EADDRINUSE` whenever a real stikfix host was already running on that port. It now occupies an OS-assigned ephemeral port and scans a range starting on it. `bindServer()` gained optional `startPort`/`endPort` params (defaulting to the existing `39240`–`39260` range) to support this — production behavior is unchanged.

## [1.1.1] - 2026-06-17

### Fixed
- **Free-note pins now restore where you dropped them.** A wire-key mismatch (the host serialized the field as `viewportCoords` while the extension read `note_position`) meant every free-floating pin fell back to the top-left corner instead of its saved position. The host descriptor field is now `note_position` end-to-end (matching the on-disk frontmatter key and the extension). Pre-existing since persistent pins shipped; surfaced by the v1.1.0 review.
- **All-pages live sync.** When the notes panel is in "All pages" mode, the live poller now polls project-wide, so a reply/status change to a note on another page updates the panel without a manual refresh (a scope switch itself no longer triggers a spurious pin re-render).

### Internal
- The service-worker `PinDescriptor` type now declares `reply`/`fixedIn` (type honesty; the fields were already forwarded structurally).

## [1.1.0] - 2026-06-17

### Added
- **Two-way review loop — AI replies on the page.** Notes now carry a `reply` (and optional `fixed_in`) field the AI writes when it processes them, surfaced on the pin and in the notes panel. New status model: `unread` (yellow) → `flagged` (amber pin, hover shows the AI's clarification question) → `resolved` (green ✓ pin, hover shows what was fixed — stays visible so you can verify) → `read` (hidden archive). The `review-notes` skill now sets `status: resolved` + `reply` on a fix instead of immediately archiving; `read`/`*.read.md` is reserved for the developer-triggered archive/dismiss step.
- **Notes panel.** A chip-toggled panel listing every note for the page: status counts, filter chips (all/unread/flagged/resolved), text search, and click-to-jump that scrolls to the pin. An "All pages" toggle lists notes across the whole project folder (`GET /annotations?scope=all`); clicking an off-page note navigates to it (http/https only).
- **Live disk→UI sync.** While Review Mode is active and the tab is visible, the page polls for note changes (~4s) and re-renders pins + panel when the AI writes a reply or changes a status — no manual refresh needed.
- **Pin decluttering.** Pins that would overlap now fan out deterministically so dense pages stay readable and every pin remains clickable.
- **Continuous integration.** GitHub Actions runs `npm run check` on push and PRs across Ubuntu and Windows (cross-platform build gate).

### Security
- The notes panel only navigates to `http`/`https` note URLs; a note file whose `url` is a `javascript:`/`data:` URL can no longer trigger navigation.

## [1.0.4] - 2026-06-17

### Fixed
- **Read notes no longer show a pin:** marking a note read (via the `review-notes` skill) now removes its pin from the page on the next refresh. The host's `listAnnotations` previously returned every note matching the page URL — including read ones — so a marked-read note's pin lingered (merely dimmed) until the file was deleted. The host now excludes notes the skill has marked done, by both signals it writes: the `*.read.md` filename rename (primary) and `status: read` in frontmatter (secondary). Unread notes are never affected — a freshly written note is always `status: unread` with a plain `.md` name, so the reliable-capture invariant holds.

## [1.0.3] - 2026-06-10

### Fixed
- **Stale pins after SPA navigation:** pins from a prior page no longer linger after an in-page (SPA) route change. Pins and the chip route are URL-scoped, but an in-page navigation does not reload the document, so the content script (and its pins) stayed bound to the old URL. The SW now detects in-page URL changes (`tabs.onUpdated` with `changeInfo.url`) on review-mode tabs and signals the live content script, which re-fetches pins (URL-filtered by the host) and refreshes the chip for the new URL. A mount-generation guard prevents overlapping refreshes from double-appending pins.

## [1.0.2] - 2026-06-10

### Fixed
- **Duplicate chip per tab:** entering Review Mode no longer leaves two chips in a tab. The idempotency guard now uses a synchronous isolated-world flag set before `createShadowRootUi` is awaited, closing a race where a second injection (SW re-inject on `tabs.onUpdated`, a repeated `complete` fire, or a fast re-enter) ran during the await window — before the shadow host was in the DOM — and the old `document.querySelector` guard missed it. The flag is released on chip close / exit / context invalidation so re-entering review mode still works.

## [1.0.1] - 2026-06-07

### Fixed
- **Folder picker error reporting:** when the native host is down or its token is missing, the chip/card now surfaces the real host error (e.g. _"stikfix host not found — run: npx stikfix init"_) instead of the misleading _"No folder chosen — note not saved. Drop again to pick one."_ toast. The "drop again" message is shown only when the OS dialog is actually dismissed by the user.
- **Folder picker no longer requires a token:** the native host reads `.stikfix-token` lazily (only for token pairing), so choosing a project folder works during onboarding even before the host token exists. Previously the native host exited early when the token file was absent and the OS dialog never opened.
- **Automatic recovery from token rotation:** every host request — loading pins, saving, editing, deleting notes, and fetching screenshots — now auto re-pairs with the native host and retries once on HTTP 401, so a host restart (which mints a new token) no longer dead-ends with an _"unauthorized"_ toast (e.g. _"Could not load pins — unauthorized"_).

## [1.0.0] - 2026-06-07

### Added
- Initial public release (npm: `stikfix`, MIT).
- Chrome MV3 extension (WXT) to pin free-floating or DOM-anchored sticky notes on any web page; review UI injected on demand inside a shadow root.
- Localhost native-messaging host (Node built-ins + `yaml`) that writes each note as a markdown file into the target project's `notes/` folder, auto-creating `notes/` if missing.
- Turnkey onboarding via `npx stikfix init --root <project>` — registers the native-messaging host and Desktop launcher.
- Zero-config origin→folder mapping (D-04): an unmapped origin opens an OS folder picker; the choice is remembered and reused silently.
- Security: host binds `127.0.0.1` only, token auth on `POST /annotation`, 12 MB body cap.
