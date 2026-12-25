// Runs before `npm pack` and `npm publish`: the package has to contain the built extension in
// the version that is being published, and its bundled programs have to start.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const file = (path) => fileURLToPath(new URL(`../${path}`, import.meta.url));
const read = (path) => JSON.parse(readFileSync(file(path), 'utf8'));
const fail = (message) => {
  console.error(`${message} Run "npm run build" first.`);
  process.exitCode = 1;
};

const manifest = '.output/chrome-mv3/manifest.json';
const wanted = read('package.json').version;
const built = existsSync(file(manifest)) ? read(manifest).version : 'missing';
if (built !== wanted) fail(`The built extension is ${built}, but the package is ${wanted}.`);

const home = mkdtempSync(join(tmpdir(), 'sfx-package-'));
try {
  // Asking for help must not install or remove anything.
  const showsHelp = (command) => {
    const before = readdirSync(home, { recursive: true }).join();
    const help = spawnSync(process.execPath, [file('dist/host/stikfix-init.cjs'), command, '--help'], {
      env: { ...process.env, HOME: home, USERPROFILE: home },
      encoding: 'utf8',
      timeout: 10_000,
    });
    const ok = help.status === 0 && help.stdout.includes('Usage:') && readdirSync(home, { recursive: true }).join() === before;
    if (!ok) fail(`"${command} --help" does not only show the help: ${help.stderr}`);
    return ok;
  };
  // One guard serves both. If it is broken, stop before a real uninstall on this computer.
  if (showsHelp('init')) {
    const settings = join(home, '.config', 'stikfix');
    mkdirSync(settings, { recursive: true });
    writeFileSync(join(settings, 'config.json'), '{}');
    showsHelp('uninstall');
    rmSync(join(home, '.config'), { recursive: true });
  }

  // Without a config the pairing helper answers with an error; what counts is that it answers.
  const message = Buffer.from('{"type":"GET_TOKEN"}');
  const length = Buffer.alloc(4);
  length.writeUInt32LE(message.length);
  const native = spawnSync(process.execPath, [file('dist/host/stikfix-native.cjs')], {
    input: Buffer.concat([length, message]),
    env: { ...process.env, HOME: home, USERPROFILE: home },
    timeout: 10_000,
  });
  if (!native.stdout.includes('Config not found')) fail(`The pairing helper does not answer: ${native.stderr}`);

  const host = spawn(process.execPath, [file('dist/host/stikfix-host.cjs'), '--root', home], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const exited = new Promise((resolve) => host.once('exit', resolve));
  const timer = setTimeout(() => host.kill(), 10_000);
  const [line = ''] = await Promise.race([
    new Promise((resolve) => createInterface({ input: host.stdout }).once('line', (text) => resolve([text]))),
    exited.then(() => []),
  ]);
  const port = line.startsWith('{') ? JSON.parse(line).port : 0;
  const status = port ? await fetch(`http://127.0.0.1:${port}/status`).then((r) => r.json()) : {};
  if (status.version !== wanted) fail(`The host does not start, or is ${status.version}, not ${wanted}.`);
  clearTimeout(timer);
  host.kill('SIGKILL');
  await exited;
} finally {
  rmSync(home, { recursive: true, force: true, maxRetries: 5 });
}
