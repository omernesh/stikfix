/**
 * OS native folder-picker dialog for stikfix (D-04).
 * Spawns the OS dialog binary via execFile (NEVER exec, NEVER shell:true).
 * Arguments are a static array — no user-supplied strings interpolated into
 * shell command context (T-09-01 / RESEARCH Pattern 5).
 *
 * Node builtins only — no WXT, no Chrome imports.
 */

import { execFile } from 'node:child_process';

// ---------------------------------------------------------------------------
// buildPickerArgs — per-OS static argument array builder
// ---------------------------------------------------------------------------

export interface PickerArgs {
  cmd: string;
  args: string[];
}

/**
 * Build the command + argument array for the OS folder-picker dialog.
 *
 * Security contract (T-09-01):
 * - Uses execFile (not exec) — no shell spawned
 * - The `title` is the only variable input; it is escaped for safe use in
 *   the dialog command but never allows shell metacharacters to pass through
 * - No user-controlled input (origin, username, path) is interpolated into
 *   the command string beyond the developer-static dialog title
 *
 * @param plat - NodeJS.Platform override for testing
 * @param title - Static dialog title (developer-controlled)
 */
export function buildPickerArgs(
  plat: NodeJS.Platform = process.platform,
  title: string = 'Choose folder',
): PickerArgs {
  switch (plat) {
    case 'win32': {
      // PowerShell FolderBrowserDialog — fixed arg array, no shell interpolation.
      // Single-quote escape: replace ' with '' (PowerShell string literal escape).
      // Title is developer-controlled (static label) — not user/origin input.
      const safeTitle = title.replace(/'/g, "''");
      return {
        cmd: 'powershell.exe',
        args: [
          '-NoProfile',
          '-NonInteractive',
          '-OutputFormat',
          'Text',
          '-Command',
          `Add-Type -AssemblyName System.Windows.Forms;` +
            `$owner = New-Object System.Windows.Forms.Form;` +
            `$owner.TopMost = $true; $owner.ShowInTaskbar = $false;` +
            `$owner.Opacity = 0; $owner.Show(); $owner.Activate();` +
            `$d = New-Object System.Windows.Forms.FolderBrowserDialog;` +
            `$d.Description = '${safeTitle}';` +
            `$null = $d.ShowDialog($owner);` +
            `$owner.Dispose();` +
            `$d.SelectedPath`,
        ],
      };
    }

    case 'darwin': {
      // osascript choose folder — fixed arg array
      return {
        cmd: 'osascript',
        args: ['-e', `choose folder with prompt "Choose a project folder"`],
      };
    }

    case 'linux':
    default: {
      // zenity (GNOME primary), kdialog fallback handled at runtime in pickFolder
      return {
        cmd: 'zenity',
        args: ['--file-selection', '--directory', `--title=${title}`],
      };
    }
  }
}

// ---------------------------------------------------------------------------
// pickFolder — invoke the OS dialog and return the chosen path
// ---------------------------------------------------------------------------

/** Trying again cannot help here, so the message says what does. */
export class NoFolderDialogError extends Error {
  constructor(reason: 'missing' | 'no-screen') {
    super(
      reason === 'missing'
        ? 'stikfix cannot show a folder dialog, because zenity and kdialog are both missing. ' +
            'Install one of them, for example with: sudo apt install zenity. Then try again.'
        : 'stikfix cannot show a folder dialog, because it cannot reach your screen. ' +
            'Start the browser again from your desktop, then try again.',
    );
  }
}

/**
 * Open a native OS folder-picker dialog and return the chosen absolute path,
 * or null if the user cancels or the timeout (120 s) is exceeded. Throws
 * NoFolderDialogError on a Linux that cannot show one.
 *
 * Uses execFile (not exec) with a static argument array — T-09-01.
 * The returned path should be validated with isInsideDir before use.
 *
 * @param title - Dialog title (developer-static label, not user-controlled)
 * @param plat  - Platform override for testing
 */
export async function pickFolder(
  title: string = 'Choose a project folder',
  plat: NodeJS.Platform = process.platform,
): Promise<string | null> {
  if (plat === 'darwin') {
    // osascript returns an HFS+ alias path; convert to POSIX
    return new Promise((resolve) => {
      const { args } = buildPickerArgs('darwin', title);
      execFile('osascript', args, { timeout: 120_000 }, (err, stdout) => {
        if (err || !stdout.trim()) {
          resolve(null);
          return;
        }
        const raw = stdout.trim();
        // Convert alias to POSIX path via second osascript call
        execFile(
          'osascript',
          ['-e', `POSIX path of (${raw})`],
          {},
          (e2, out2) => {
            resolve(e2 ? null : out2.trim() || null);
          },
        );
      });
    });
  }

  if (plat === 'win32') {
    const { cmd, args } = buildPickerArgs('win32', title);
    return new Promise((resolve) => {
      execFile(cmd, args, { timeout: 120_000 }, (err, stdout) => {
        resolve(err ? null : stdout.trim() || null);
      });
    });
  }

  // Linux: try zenity first, then kdialog
  const zenityResult = await tryLinuxPicker('zenity', title);
  if (zenityResult !== undefined) return zenityResult;

  const kdialogResult = await tryLinuxPicker('kdialog', title);
  if (kdialogResult !== undefined) return kdialogResult;

  throw new NoFolderDialogError('missing');
}

/**
 * Try a Linux folder-picker tool.
 * Returns the path string if successful, null if user cancelled,
 * undefined if the tool is not found. Rejects if the tool cannot reach a screen.
 */
function tryLinuxPicker(tool: 'zenity' | 'kdialog', title: string): Promise<string | null | undefined> {
  return new Promise((resolve, reject) => {
    const args =
      tool === 'zenity'
        ? ['--file-selection', '--directory', `--title=${title}`]
        : ['--getexistingdirectory', '/home'];

    execFile(tool, args, { timeout: 120_000 }, (err, stdout, stderr) => {
      if (err) {
        // Distinguish "not found" (ENOENT) from "user cancelled" (non-zero exit)
        const e = err as NodeJS.ErrnoException;
        if (e.code === 'ENOENT') {
          resolve(undefined); // tool not installed — try next
        } else if (/(open|connect to) display/i.test(stderr)) {
          // zenity ends with 1 here, as for a cancel; only its message differs (GTK 3 and 4, Qt)
          reject(new NoFolderDialogError('no-screen'));
        } else {
          resolve(null); // user cancelled or dialog error
        }
        return;
      }
      resolve(stdout.trim() || null);
    });
  });
}
