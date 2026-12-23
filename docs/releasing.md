# Releasing

## 1. Build the Windows files

1. Set the version in `package.json` and `package-lock.json`, finish `CHANGELOG.md`, and merge to `main`. Tag that commit `v<version>` and push the tag.
2. On GitHub, open **Actions → Windows build → Run workflow** and pick the tag under "Use workflow from".
3. The build then installs 1.7.1, upgrades it, uninstalls it, and checks each step. Download its result, `stikfix-<version>`, and unpack it.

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
2. Publish the same commit to npm: `npm publish`. It builds the package first.

`npm run build:installer` still builds everything on one Windows PC.
