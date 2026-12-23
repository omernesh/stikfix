# Store submission

## Chrome Web Store

The steps marked **owner** need the owner's Google account. The rest is preparation.

### 1. Decide (owner)

- A developer account costs a one-time fee and needs the store's agreement to be accepted: <https://chrome.google.com/webstore/devconsole>
- Visibility: **Unlisted** is enough if only people with the link should install it.

### 2. Reserve the extension ID

The store gives the extension its own ID, different from the one our installer uses. The pairing helper only accepts IDs it knows, so the ID must be in a stikfix release **before** anyone installs from the store.

- [ ] Build the package: `npm run pack:store`. It writes `.output/stikfix-<version>-chrome-store.zip`, without our own ID and update address.
- [ ] **Owner:** click "Add new item", upload the zip, and save it as a draft. Don't submit it yet.
- [ ] **Owner:** copy the item ID. It is public, so it can go into an issue.
- [ ] Add that ID to the ones the pairing helper accepts, and release that version (GitHub and npm).
- [ ] Decide how people with the installer's copy move over. Both copies can be installed at the same time, and then each page gets two toolbars.

### 3. Fill in the listing (owner)

- [ ] Texts: `chrome-web-store/listing.md`. Category: Developer Tools.
- [ ] Pictures: `promo/promo-440x280.png` and up to five screenshots, 1280×800. **Make new screenshots first:** the ones in `chrome-web-store/screenshots/` are drawings of an old version, and in the first one the highlight misses the button.
- [ ] "Privacy practices" tab: `chrome-web-store/permission-justifications.md`. Privacy policy: <https://github.com/omernesh/stikfix/blob/main/store/privacy-policy.md>
- [ ] Notes for the reviewer: the end of `chrome-web-store/listing.md`.

### 4. Submit (owner)

- [ ] Upload the package of the version that knows the store ID, install it on a separate browser profile with `npx --yes stikfix@latest init`, and check that it pairs.
- [ ] Submit for review. `nativeMessaging` and access to all sites usually mean a closer look by a person.

For every later release: `npm run pack:store`, upload, submit. Updates reach people only after the review, so the host must keep working with the previous extension version.

---

## Firefox AMO Submission

### Account & setup

- [ ] Sign in to https://addons.mozilla.org/developers/
- [ ] Choose "Submit a New Add-on"
- [ ] Run `npm run build:firefox`, zip the contents of `.output/firefox-mv3/`, and upload it as `stikfix-<version>-firefox.zip`
- [ ] Make the source zip: `git archive HEAD --format=zip -o stikfix-<version>-source.zip`
- [ ] When prompted about source code: select "Yes, I have source code to submit" and upload `stikfix-<version>-source.zip`

### Listing fields (copy from `store/firefox-amo/listing.md`)

- [ ] **Name:** `stikfix`
- [ ] **Add-on ID:** `stikfix@stikfix.com` (must match `browser_specific_settings.gecko.id`)
- [ ] **Summary:** copy from listing.md
- [ ] **About this extension:** copy from listing.md → "About This Extension" section
- [ ] **Homepage:** `https://github.com/omernesh/stikfix`
- [ ] **Support email:** `omernesher@gmail.com`
- [ ] **Support site:** `https://github.com/omernesh/stikfix/issues`
- [ ] **License:** MIT
- [ ] **Tags:** developer-tools, AI, code-review, web-development, productivity

### Screenshots

- [ ] Upload at least 1 screenshot from `store/firefox-amo/screenshots/`

### Source code note

- [ ] AMO requires source code for minified/bundled extensions — upload `stikfix-<version>-source.zip`
- [ ] In the build instructions field, paste from `store/firefox-amo/listing.md` → Source Code Submission Note

### Reviewer notes

- [ ] Paste the "Reviewer Notes for AMO" block from `store/firefox-amo/listing.md` into the AMO reviewer notes field
- [ ] Note: Firefox native messaging uses `allowed_extensions` (add-on ID), not `allowed_origins`
- [ ] Note: companion host (`npx --yes stikfix@latest init`) must be installed before extension can be fully exercised

### Review process

- [ ] AMO review can take days to weeks for new submissions; automated validation is immediate
- [ ] Manual review is likely because of `nativeMessaging` permission
- [ ] Monitor AMO developer hub for reviewer messages

---

## Companion Host — npm Package

The extension is useless without the companion host. Before promoting either store listing, verify:

- [ ] `stikfix` npm package at https://www.npmjs.com/package/stikfix reflects the current version
- [ ] `npx --yes stikfix@latest init --root <path>` works on Windows, macOS, and Linux
- [ ] The npm README links to the CWS listing URL (update after CWS approval)

The extension listing and the npm package are tightly coupled — keep them in sync. If a host update changes the protocol or token format, bump both versions and update both store listings.

---

## Known Reviewer Caveats

1. **`nativeMessaging` permission** — Both stores may flag this for manual review. The justification is in `store/chrome-web-store/permission-justifications.md`. The host is open source, on npm, and the communication protocol is entirely local.

2. **`<all_urls>` optional permission** — CWS may ask why this is needed. Answer: the extension is a developer tool that must work on any URL the developer chooses to review; a fixed host-pattern list is not feasible. It is optional and requested only on demand.

3. **Companion host dependency** — Reviewers cannot fully exercise the note-capture flow without running `npx --yes stikfix@latest init`. The reviewer notes template in both listing files explains this. Offer to assist reviewers via the support email if needed.

4. **AMO source review** — AMO reviewers will examine the source zip. Ensure `npm run build:firefox` from the source zip produces the submitted artifact. Test this before submitting.
