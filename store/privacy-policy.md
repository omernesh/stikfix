---
effective_date: 2026-12-23
contact: omernesher@gmail.com
applies_to:
  - stikfix Chrome extension (v1.0.0 and later)
  - stikfix Firefox extension (v1.0.0 and later)
  - stikfix companion host (npm: stikfix, v1.0.0 and later)
---

# Privacy Policy — stikfix

**Effective date:** 2026-12-23
**Contact:** omernesher@gmail.com

---

## Summary

stikfix collects no personal data and performs no analytics or telemetry. Everything a note contains (text, screenshots, page metadata) is written to your own disk over a local authenticated connection.

Three features use the network: stikfix checks GitHub for new versions, and, only if you turn them on, "Sync notes to git" sends your notes to your project's own git remote and "Fetch teammates' notes from git" gets new notes from it.

---

## What stikfix does with your data

### Data generated

When you drop a sticky note, stikfix captures:
- The text of your note
- The URL and title of the current page
- A timestamp
- Viewport dimensions
- A screenshot of the visible tab (or a cropped region you select)
- If you anchor to an element: the element's CSS selector, a subset of its computed styles, a portion of its outerHTML, its bounding box, data-* attributes, ARIA role and label, and a best-effort React component name

### Where data goes

All captured data is sent only to **your own localhost host** (the `stikfix` npm package running on your machine, bound to `127.0.0.1`). The connection is authenticated with a token that is exchanged through the operating system's Native Messaging API — the token is never transmitted over a network. The host writes note content as `.md` files and screenshots as `.png` files into the project folder you specified at setup (`npx stikfix init --root <folder>`).

### When stikfix uses the network

- **Update checks.** The host asks GitHub for the latest version when it starts and every 6 hours. The browser, or the extension itself, looks for a new extension version about every hour. These requests contain nothing about you or your notes, but like any web request they show GitHub your IP address. An update to the host is downloaded only when you click it in the tray menu.
- **Sync notes to git.** Off until you turn it on for a site. It then commits your notes, including screenshots and page addresses, to your project's git repository and pushes them to the remote you set up there. Anyone with access to that repository can read them.
- **Fetch teammates' notes from git.** Off until you turn it on for a project folder. While Review Mode is on, stikfix then asks that same remote for new notes about once a minute. It sends none of your notes.

stikfix has no server of its own.

### Data not collected

- No personal information (name, email, account credentials)
- No browsing history
- No analytics events or usage telemetry
- No crash reports or error logging to any external service
- No advertising identifiers

---

## Permissions — plain-language explanation

The extension requests the following browser permissions:

| Permission | Why it is needed |
|---|---|
| `activeTab` | Captures a screenshot of the current tab when you drop a note. Access is limited to the tab you are actively using and only while Review Mode is active. |
| `scripting` | Injects the Review Mode UI (toolbar, pins, notes panel) into the current page on demand. The UI is injected only when you click "Enter Review Mode" — never automatically on page load. |
| `storage` | Stores your per-origin folder preferences (which project folder maps to which website origin) and your pairing state locally in the browser. It also keeps a note you have not sent yet, until you send or discard it, or for 30 days. No data is synced to any cloud. |
| `tabs` | Detects URL changes in single-page apps so that pins update when you navigate within the same tab. |
| `nativeMessaging` | Communicates with the stikfix companion host running on your machine via the OS Native Messaging API. This is the only channel through which notes reach disk. |
| `http://127.0.0.1/*` and `http://localhost/*` | Allows the extension to make HTTP requests to the companion host running on your machine. Required for note writes, reads, and status updates. |
| `<all_urls>` (optional) | Allows the Review Mode content script to be injected into any page. This permission is **not** requested at install time — it is requested on demand the first time you click "Enter Review Mode" on a page. You can decline it; if declined, Review Mode will not function on that page. |

---

## Data retention and deletion

Notes and screenshots are stored as plain files on your disk in the folder you chose. You can view, edit, or delete them at any time using any file manager or text editor. Uninstalling the extension or the host does not delete any notes you have previously saved — they remain on disk until you delete them manually. Browser storage (folder preferences, pairing state, unsent notes) is cleared when you uninstall the extension.

---

## Third parties

stikfix gives your data to no third party, except to the git remote you choose if you turn on "Sync notes to git". Update checks go to GitHub, whose [privacy statement](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement) applies to them.

---

## Children

stikfix is a developer tool intended for adult software developers. It does not knowingly collect data from anyone.

---

## Changes to this policy

If this policy changes materially, the updated version will be committed to the repository at https://github.com/omernesh/stikfix with a new effective date. The extension store listings will be updated to reference the new version.

---

## Contact

Questions about this privacy policy:
**Email:** omernesher@gmail.com
**Repository:** https://github.com/omernesh/stikfix
