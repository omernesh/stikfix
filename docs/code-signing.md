# Code signing on Windows

`stikfix-setup-<version>.exe` and `stikfix-host.exe` are not signed. The `.crx` of the browser extension is signed, but that signature is for the browser; Windows ignores it.

## What that means

**Smart App Control**, where it is on, blocks programs that Microsoft's service doesn't recognize as safe and that carry no signature from a trusted certificate authority. So it will probably block both of our programs. Microsoft's pages describe no way to allow a single program. Self-signed certificates don't count.

Until the programs are signed, those PCs can use the [developer path](../README.md#developer-path-macos-linux-or-from-source-on-windows). It runs on Node.js and uses neither program. It has not been tested with Smart App Control on.

## Options for signing

Looked up on 2026-12-23. Check prices and conditions again before choosing.

| Option | Cost | What it needs | Publisher users see |
|---|---|---|---|
| [SignPath Foundation](https://signpath.org/terms) | Free for open source | An application, which can be refused. An open source license for every part, builds made from the source in a verifiable way, two-factor sign-in for everyone on the project, a manual approval per release, and a "Code signing policy" section on the project page | SignPath Foundation |
| [Certum Open Source](https://shop.certum.eu/open-source-code-signing.html) | €69 for the set with card and reader; the page doesn't state how long it is valid | A private person, proof of identity, a utility bill and the project's public address. Signing happens with the card. Not for commercially distributed software | "Open Source Developer" and the person's name |
| [Azure Artifact Signing](https://learn.microsoft.com/en-us/azure/artifact-signing/quickstart) | About $10 a month | A paid Azure subscription and an identity check. Individuals must be in the US or Canada; organizations can be in more countries, and Microsoft's pages disagree on which | The verified person or organization |
| Standard (OV) certificate, for example [SSL.com](https://www.ssl.com/products/software-integrity/code-signing/ov/) | $129 a year at SSL.com, plus $379 for its optional hardware key; Microsoft gives $150–300 a year as typical | A company check, and the key on certified hardware or in a cloud signing service | The company |

An EV certificate costs $400 or more a year and, [according to Microsoft](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/code-signing-options), no longer avoids the SmartScreen warning from the first day.

**Choice:** SignPath Foundation. It is free and stikfix is MIT-licensed. The [Windows build](../.github/workflows/windows-build.yml) is ready for it; [releasing](releasing.md) describes the set-up and each release.

Two points to settle with SignPath:

- `stikfix-host.exe` is Node.js with our code added, and SignPath signs changed versions of other projects' programs only under conditions. It does sign similar programs, for example [HFS](https://github.com/rejetto/hfs). If they refuse ours, the installer can ship Node's own signed `node.exe` with our code beside it.
- Their terms ask for a product name check on every signed file. That fails for files made by Inno Setup, which pads the name with spaces, as [mStream found out](https://github.com/IrosTheBeggar/mStream/commit/512db43e57194d594f01965977fd9d262d81c303). We check those files in our own build instead.

Sources on Smart App Control: [overview](https://learn.microsoft.com/en-us/windows/apps/develop/smart-app-control/overview), [code signing](https://learn.microsoft.com/en-us/windows/apps/develop/smart-app-control/code-signing-for-smart-app-control).
