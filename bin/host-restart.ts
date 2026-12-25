/**
 * Replaces a host of another version that is still running for the same folder (#64).
 * Without this, `npx stikfix init` updates the files while the old host keeps working.
 *
 * It only ends a process when all of this is true: the port the host wrote into the folder
 * answers as stikfix for this folder, that process owns the port, and its command line is
 * exactly the one that our launchers use. Everything else is left alone and reported.
 *
 * A note the user is writing lives in the page, not in the host: it stays open, and can be
 * sent once the new host answers.
 */

import { execFileSync, spawn } from 'node:child_process';
import { readFileSync, readdirSync, readlinkSync } from 'node:fs';
import { resolve } from 'node:path';
import { PORT_RANGE_END, PORT_RANGE_START } from '../host/src/bind.js';
import { powershellEnv } from '../host/src/powershell-env.js';
import { findRunningHost, isSameFolder, probePort, type RunningHost } from '../host/src/probe.js';

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

export type HostKind = 'npx' | 'installer' | 'unknown';

/** What a command line says about the process, given the folder its /status names. */
export function hostKind(command: string, root: string, plat: NodeJS.Platform = process.platform): HostKind {
  const parts = /^(.*?)"?\s+(serve\s+)?--root\s+(.+?)(?:\s+--port\s+\d+)?\s*$/s.exec(command);
  if (!parts) return 'unknown';
  const [, program, serve, folder] = parts;
  if (!isSameFolder(folder.replace(/^"(.*)"$/s, '$1'), root, plat)) return 'unknown';
  if (serve) return /[\\/]stikfix-host\.exe$/i.test(program) ? 'installer' : 'unknown';
  return /[\\/](stikfix-host\.cjs|dist[\\/]host[\\/]src[\\/]index\.js)$/.test(program) ? 'npx' : 'unknown';
}

/** The port that a host was told to use. Without one it takes the first that is free. */
export function fixedPort(command: string): number | undefined {
  const found = /\s--port\s+(\d+)\s*$/.exec(command);
  return found ? Number(found[1]) : undefined;
}

/** The process that listens on 127.0.0.1:port, or null if the system does not tell. */
export function findListener(port: number): { pid: number; command: string } | null {
  const run = (file: string, args: string[]) =>
    execFileSync(file, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, timeout: 30_000 }).trim();
  try {
    if (process.platform === 'win32') {
      const script =
        `[Console]::OutputEncoding = [Text.Encoding]::UTF8; ` +
        `$c = Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort ${port} -State Listen | Select-Object -First 1; ` +
        `$p = Get-CimInstance Win32_Process -Filter "ProcessId=$($c.OwningProcess)"; ` +
        `"$($p.ProcessId) $($p.CommandLine)"`;
      return parseProcess(run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script]));
    }
    if (process.platform === 'linux') {
      const pid = linuxListener(port);
      if (pid === null) return null;
      const command = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').join(' ').trim();
      return { pid, command };
    }
    const pid = run('lsof', ['-nP', `-iTCP@127.0.0.1:${port}`, '-sTCP:LISTEN', '-t']).split('\n')[0];
    return parseProcess(`${pid} ${run('ps', ['-ww', '-o', 'command=', '-p', pid])}`);
  } catch {
    return null; // tool missing, or another user's process
  }
}

function parseProcess(line: string): { pid: number; command: string } | null {
  const found = /^(\d+)\s+(\S.*)$/s.exec(line);
  return found && Number(found[1]) > 0 ? { pid: Number(found[1]), command: found[2] } : null;
}

/** /proc instead of lsof or ss, which not every Linux has. */
function linuxListener(port: number): number | null {
  const local = `0100007F:${port.toString(16).toUpperCase().padStart(4, '0')}`;
  const row = readFileSync('/proc/net/tcp', 'utf8')
    .split('\n')
    .map((line) => line.trim().split(/\s+/))
    .find((column) => column[1] === local && column[3] === '0A');
  if (!row) return null;
  for (const pid of readdirSync('/proc').filter((name) => /^\d+$/.test(name))) {
    try {
      for (const fd of readdirSync(`/proc/${pid}/fd`)) {
        try {
          if (readlinkSync(`/proc/${pid}/fd/${fd}`) === `socket:[${row[9]}]`) return Number(pid);
        } catch {
          // closed meanwhile
        }
      }
    } catch {
      // ended meanwhile, or not ours
    }
  }
  return null;
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

async function until(check: () => boolean | Promise<boolean>, ms: number): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (await check()) return true;
  return false;
}

/**
 * Starts the host so that it outlives this command. Failures show in that it does not answer.
 *
 * On Windows a child gets every handle that may be inherited, `stdio: 'ignore'` or not. After
 * `2>&1` one of them is the output of the caller, who then waits for its end for as long as the
 * host runs: an AI agent, for example. Start-Process with a window style passes no handles on.
 */
function startDetached(program: string, args: string[]): void {
  if (process.platform === 'win32') {
    const quoted = args.map((arg) => `"${arg.replace(/\\+$/, '$&$&')}"`).join(' ');
    // PowerShell takes curly single quotes for straight ones.
    const text = (value: string) => `'${value.replace(/['\u2018-\u201b]/g, '$&$&')}'`;
    const script = `$ErrorActionPreference = 'Stop'; Start-Process -WindowStyle Hidden -FilePath ${text(program)} -ArgumentList ${text(quoted)}`;
    try {
      const encoded = Buffer.from(script, 'utf16le').toString('base64');
      execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
        stdio: 'ignore', windowsHide: true, timeout: 30_000, env: powershellEnv(),
      });
      return;
    } catch {
      // no PowerShell: start it directly
    }
  }
  const child = spawn(program, args, { detached: true, stdio: 'ignore', windowsHide: true });
  child.on('error', () => undefined);
  child.unref();
}

/** The one command that ends the host, for the user to run. */
export function stopCommand(port: number, pid: number | undefined, plat: NodeJS.Platform = process.platform): string {
  if (plat === 'win32') {
    return pid !== undefined
      ? `taskkill /F /PID ${pid}`
      : `powershell -Command "Stop-Process -Force -Id (Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort ${port} -State Listen).OwningProcess"`;
  }
  if (pid !== undefined) return `kill ${pid}`;
  return plat === 'darwin' ? `kill $(lsof -t -iTCP:${port} -sTCP:LISTEN)` : `fuser -k ${port}/tcp`;
}

export type RestartResult =
  | { kind: 'none' } // no host is running for this folder
  | { kind: 'current'; version: string }
  | { kind: 'restarted'; from: string; port: number }
  | { kind: 'installer'; from: string }
  | { kind: 'not-stopped'; from: string; reason: string; command: string; fixedPort?: number }
  | { kind: 'not-started'; from: string; fixedPort?: number };

export async function restartHost(opts: {
  root: string;
  version: string;
  hostEntry: string;
  nodePath: string;
  port?: number;
}): Promise<RestartResult> {
  const { root, version } = opts;
  const old = await findRunningHost(root);
  if (!old) return { kind: 'none' };
  if (old.version === version) return { kind: 'current', version };
  const from = old.version ?? 'an older version';

  const owner = findListener(old.port);
  const port = opts.port ?? (owner ? fixedPort(owner.command) : undefined);
  const fixed = port === undefined ? {} : { fixedPort: port };
  const notStopped = (reason: string): RestartResult => ({
    kind: 'not-stopped', from, reason, ...fixed, command: stopCommand(old.port, owner?.pid),
  });
  if (!owner) return notStopped('its process could not be found');
  const kind = hostKind(owner.command, root);
  if (kind === 'installer') return { kind: 'installer', from };
  if (kind === 'unknown') return notStopped('it was started in another way than by stikfix itself');

  try {
    // Linux and macOS: the host answers what it is working on, then ends. Windows ends it at once;
    // no half note stays behind (safe-write.ts), and the page keeps the note until it is saved.
    process.kill(owner.pid);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ESRCH') return notStopped((err as Error).message);
  }
  // A dead process stays in the list while the program that started it is busy, for example an
  // AI agent that is waiting for this command. Then a port that no longer answers must do.
  const gone = await until(() => !isAlive(owner.pid), 3_000);
  if (!gone && !(await until(async () => (await findRunningHost(root)) === null, 5_000))) {
    return notStopped('it did not react');
  }

  const args = [opts.hostEntry, '--root', root, ...(port !== undefined ? ['--port', String(port)] : [])];
  startDetached(opts.nodePath, args);
  let started: RunningHost | null = null;
  await until(async () => (started = await findRunningHost(root)) !== null, 15_000);
  return started ? { kind: 'restarted', from, port: (started as RunningHost).port } : { kind: 'not-started', from, ...fixed };
}

const ALL_PORTS = Array.from({ length: PORT_RANGE_END - PORT_RANGE_START + 1 }, (_, i) => PORT_RANGE_START + i);

/** The folders of all other hosts that are running: each project can have its own. */
export async function otherRoots(root: string, ports = ALL_PORTS): Promise<string[]> {
  const hosts = await Promise.all(ports.map((port) => probePort(port)));
  const roots = new Set(hosts.flatMap((host) => (host && !isSameFolder(host.root, root) ? [resolve(host.root)] : [])));
  return [...roots].sort();
}

/** The commands that end every host that is running, except the one of the Windows installer. */
export async function stopCommands(ports = ALL_PORTS): Promise<string[]> {
  const hosts = await Promise.all(ports.map(async (port) => ({ port, host: await probePort(port) })));
  return hosts.flatMap(({ port, host }) => {
    if (!host) return [];
    const owner = findListener(port);
    if (owner && hostKind(owner.command, host.root) === 'installer') return [];
    return [stopCommand(port, owner?.pid)];
  });
}

/** What init tells the user about it; null when there is nothing to say. */
export function describeRestart(result: RestartResult, version: string, launcher: string): string[] | null {
  switch (result.kind) {
    case 'none':
      return null;
    case 'current':
      return [`The host is already running, version ${version}.`];
    case 'restarted':
      return [
        `The host was still running ${result.from}. It has been stopped, and ${version} is running now on port ${result.port}.`,
        'Notes you are writing stay open in the browser.',
      ];
    case 'installer':
      return [
        `The host from the Windows installer is still running ${result.from}. It was left alone.`,
        'Update it with its icon next to the clock, or uninstall it in Windows and run this command again.',
      ];
    case 'not-stopped':
      return [
        `The host is still running ${result.from} and could not be stopped: ${result.reason}.`,
        `Stop it with:  ${result.command}`,
        `Then start it again:  ${launcher}`,
      ];
    case 'not-started':
      return [`The old host (${result.from}) has been stopped, but ${version} did not start.`, `Start it:  ${launcher}`];
  }
}
