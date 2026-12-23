# Releasing

## 1. Build the Windows files

1. Set the version in `package.json` and `package-lock.json`, finish `CHANGELOG.md`, and merge to `main`. Tag that commit `v<version>` and push the tag.
2. On GitHub, open **Actions → Windows build → Run workflow** and pick the tag under "Use workflow from". Choose `signpath`, or `unsigned` while SignPath isn't set up.
3. With `signpath`, approve two requests on signpath.io: first the programs, then the installer. Check that version and commit are the ones you want to release. The build waits up to two hours for each.
4. The build then installs 1.7.1, upgrades it, uninstalls it, and checks each step. Download its result, `stikfix-<version>-signpath` or `-unsigned`, and unpack it.

It contains `stikfix-setup-<version>.exe`, `latest.json` and the `extension` folder. Don't change the installer afterwards: `latest.json` holds its checksum.

## 2. Sign the extension

The key for the extension never goes to GitHub. On the PC that has it:

```bash
node scripts/pack-crx.mjs --src <unpacked folder>/extension --key <key file>
```

```bash
npm run gen:update-xml
```

This writes `stikfix.crx` and `update.xml` to `dist/crx`.

## 3. Publish

Do both on the same day. `npx stikfix` has to match the extension.

1. Create the GitHub release from the tag `v<version>`, with `stikfix-setup-<version>.exe`, `latest.json`, `stikfix.crx` and `update.xml`. Installed copies start updating as soon as it is the latest release.
2. Publish the same commit to npm: `npm run build`, then `npm publish`.

`npm run build:installer` still builds everything on one Windows PC, unsigned.

## Setting up SignPath (once)

After SignPath Foundation has accepted the project:

1. On signpath.io, create the project with the slug `stikfix` and this repository's address, and link the trusted build system "GitHub.com" to it.
2. Add two artifact configurations with the contents of [`.signpath/programs.xml`](../.signpath/programs.xml) and [`.signpath/installer.xml`](../.signpath/installer.xml). Their slugs are `programs` and `installer`.
3. Use the signing policy `release-signing` with manual approval, and make yourself the approver.
4. Create a CI user that may submit requests to that policy, and copy its API token.
5. In this repository, under **Settings → Secrets and variables → Actions**, add the secret `SIGNPATH_API_TOKEN` and the variable `SIGNPATH_ORGANIZATION_ID`.
6. In the README, change the first paragraph of "Code signing policy" to say that releases are signed, and remove the note about Smart App Control once a signed installer has been tried with it.
