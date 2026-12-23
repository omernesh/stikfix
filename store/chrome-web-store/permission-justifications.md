---
store: Chrome Web Store
last_updated: 2026-12-23
purpose: CWS review submission — permission justifications, single purpose, remote code statement
---

# Chrome Web Store — Permission Justifications

## Single Purpose Statement

stikfix has a single purpose: to allow a developer to pin contextual sticky notes onto any web page, save those notes as markdown files on the developer's local machine (via a companion localhost host), and display AI-agent replies back on the page as colour-coded status pins — enabling an iterative, file-based UI review loop between the developer and an AI coding agent.

---

## Remote Code Statement

**Does this extension execute remote code?**

No. All JavaScript is bundled at build time using WXT (Vite). The extension does not fetch, eval, or execute any code from a remote URL at runtime. There is no use of `eval()`, `new Function()`, `innerHTML` assignment of untrusted strings, or dynamic script injection from external sources. The companion host is a separately installed local process; the extension never downloads or executes code from it.

---

## Permission Justifications

### `activeTab`

Needed to capture a screenshot of the current tab when the user drops a sticky note. `chrome.tabs.captureVisibleTab` requires `activeTab`. Access is scoped to the tab the user is actively viewing and is only exercised when the user explicitly triggers a capture (dropping a note or using the region-capture tool). The permission is never used for passive observation or background tab access.

### `scripting`

Needed to inject the Review Mode UI — the toolbar, sticky note post-its, status pins, and notes panel — into the current page on demand when the user clicks "Enter Review Mode." The extension uses `chrome.scripting.executeScript` at that moment. No content script is statically declared in the manifest; injection is always triggered by an explicit user action, minimising footprint on pages the user does not review.

### `storage`

Needed to persist two pieces of local state: (1) the per-origin project-folder mapping (which local folder stores notes for a given website origin, so the user is not asked to pick a folder on every tab), and (2) the native-messaging pairing state (so the extension stays paired with the companion host across browser restarts). No data is synced to the cloud. No user-identifiable information is stored.

### `tabs`

Needed to detect URL changes inside single-page applications. When the user navigates within the same tab without a full page load, `chrome.tabs.onUpdated` fires with the new URL, and the extension re-fetches the pins for the new page URL so stale pins from the previous route are not shown. This is the minimum necessary to support SPA navigation correctly.

### `nativeMessaging`

Needed to communicate with the `com.stikfix.host` companion host, which is installed separately on the user's machine via `npx --yes stikfix@latest init`. The extension uses the Native Messaging API to exchange an authentication token with the host at pairing time (so the token never travels over a network) and to trigger folder-picker dialogs on the host. All note writes use the HTTP relay on 127.0.0.1; native messaging is used for the secure pairing channel and for OS-level interactions (folder picker).

### `alarms`

Needed to look for a new version of the extension once an hour. The alarm does nothing else.

### `host_permissions`: `http://127.0.0.1/*`

Required to make HTTP requests to the companion host's relay server, which listens on 127.0.0.1 in the port range 39240–39260. These requests create, read, update, and delete notes, and fetch the current pin list for a page. The permission is scoped to loopback only; no external hosts are contacted. The host enforces token authentication on every write request.

### `host_permissions`: `http://localhost/*`

Required for the same purpose as `http://127.0.0.1/*` — some host implementations resolve the relay address as `localhost` rather than the numeric loopback address. Both are declared to ensure compatibility across platforms and Node.js versions. Access is functionally identical: loopback only, token-authenticated.

### `optional_host_permissions`: `<all_urls>`

Needed to inject the Review Mode content script into any web page the user chooses to review. This permission is **not** requested at install time. It is requested on demand the first time the user clicks "Enter Review Mode" — Chrome shows a runtime permission prompt. The user can decline; if declined, Review Mode will not function on that page. No access to page content occurs without this permission being explicitly granted by the user. The permission is necessary because stikfix is a developer tool intended to work on any URL (the developer's own app, staging environments, etc.) — a fixed list of host patterns is not feasible.

---

## Data Use Disclosures

(For the "Privacy practices" tab)

Chrome's rules count data that is only stored on the user's own computer, so "collects nothing" would be wrong. See question 3 of the [user data FAQ](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq).

**What user data do you plan to collect?** Tick **Website content**: a note contains its text, a screenshot, the page's address and title, and details of the element it is pinned to. Tick nothing else.

**Where it goes:** to files in the user's own project folder, through a program on the same computer (127.0.0.1). Nothing goes to us. If the user turns on "Sync notes to git", their notes also go to their own git remote.

**The three certifications** (no sale of data, no use beyond the single purpose, no use for creditworthiness or lending) are all true. The account owner has to tick them.
