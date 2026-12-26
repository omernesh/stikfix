/** host/src/tray.ts: the embedded PowerShell script. */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { powershellEnv } from '../src/powershell-env.js';
import { TRAY_PS1 } from '../src/tray.js';

/** The body of the update item's click handler. */
const click = /\$miUpdate\.Add_Click\(\{\n([\s\S]*?)\n\}\)/.exec(TRAY_PS1)![1]!;

describe('the update item in the tray menu', { skip: process.platform !== 'win32' }, () => {
  /** Runs the handler with everything that touches the PC replaced. */
  const run = (installed: boolean) => {
    const dir = mkdtempSync(join(tmpdir(), 'sfx-tray-'));
    try {
      const script = join(dir, 'click.ps1');
      const body = click
        .replace('[System.Windows.Forms.Clipboard]::SetText($command)', 'Write-Output "COPY $command"')
        .replace(/\[void\]\[System\.Windows\.Forms\.MessageBox\]::Show\((\$text), .*\)/, 'Write-Output "SHOW $1"')
        .replace(/try \{ \$notify\.ShowBalloonTip\(5000, 'Stikfix', ('[^']*').*/g, 'Write-Output "BALLOON" $1');
      writeFileSync(
        script,
        `$Root = 'C:\\my shop'\n$Installed = $${installed}\n$script:PendingUrl = ''\n& {\n${body}\n}\n`,
      );
      return execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script], {
        encoding: 'utf8',
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  test('shows an npx host the command, and only an installed host the installer', () => {
    const npx = run(false);
    assert.match(npx, /COPY npx --yes stikfix@latest init$/m);
    assert.match(npx, /SHOW To update, run this in a terminal \(it is already copied\):/);
    assert.doesNotMatch(npx, /BALLOON/);

    const installed = run(true);
    assert.match(installed, /BALLOON/);
    assert.doesNotMatch(installed, /npx/);
  });

  // GitHub runs this from PowerShell 7, where it failed.
  test('the check of the downloaded installer works, also when started from PowerShell 7', () => {
    const script = '(Get-FileHash -Algorithm SHA256 -LiteralPath $env:WINDIR\\notepad.exe).Hash';
    const hash = execFileSync('powershell.exe', ['-NoProfile', '-Command', script], { encoding: 'utf8', env: powershellEnv() });
    assert.match(hash.trim(), /^[0-9A-F]{64}$/);
  });

  test('the whole script is valid PowerShell', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sfx-tray-'));
    try {
      const script = join(dir, 'tray.ps1');
      writeFileSync(script, TRAY_PS1);
      const errors = execFileSync('powershell.exe', [
        '-NoProfile', '-Command',
        `$e = $null; [void][System.Management.Automation.Language.Parser]::ParseFile('${script}', [ref]$null, [ref]$e); $e.Count`,
      ], { encoding: 'utf8' });
      assert.equal(errors.trim(), '0');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

test('powershell.exe does not get the module folders of another version', () => {
  assert.deepEqual(powershellEnv({ PSModulePath: 'x', psmodulepath: 'y', PATH: 'z' }), { PATH: 'z' });
});
