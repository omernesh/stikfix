// Build the Stikfix Windows installer end-to-end.
// 1) build extension + host, 2) SEA host binary, 3) crx + update.xml,
// 4) assert artifacts, 5) compile installer with ISCC, 6) assert + report.
//
// The signed build (.github/workflows/windows-build.yml) needs it in steps:
//   --prepare-uninstaller  only write the uninstaller to dist/uninstaller, to be signed
//   --signed-uninstaller   use the signed uninstaller from there
//   --skip-build           use the extension and host that are already built
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '..');

const { values: options } = parseArgs({
  options: {
    'prepare-uninstaller': { type: 'boolean', default: false },
    'signed-uninstaller': { type: 'boolean', default: false },
    'skip-build': { type: 'boolean', default: false },
  },
});

function log(msg) {
  console.log(`[build-installer] ${msg}`);
}

function fail(msg) {
  console.error(`[build-installer] ERROR: ${msg}`);
  process.exit(1);
}

// Read version from package.json
const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'));
const version = pkg.version;
if (!version) fail('could not read version from package.json');
log(`stikfix version ${version}`);

const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';

function runNpm(script) {
  log(`running: npm run ${script}`);
  // shell:true is required on Windows/Node 20+ to spawn npm.cmd (a batch file).
  execFileSync(npmCmd, ['run', script], { cwd: repoRoot, stdio: 'inherit', shell: true });
}

// 2) Build steps in order, fail fast.
if (!options['skip-build']) {
  for (const script of ['build', 'build:sea', 'pack:crx', 'gen:update-xml']) {
    runNpm(script);
  }
}

// 3) Assert required artifacts exist and are non-empty.
const artifacts = [
  join(repoRoot, 'dist', 'sea', 'stikfix-host.exe'),
  join(repoRoot, '.output', 'chrome-mv3', 'manifest.json'),
  ...(options['skip-build']
    ? []
    : [join(repoRoot, 'dist', 'crx', 'stikfix.crx'), join(repoRoot, 'dist', 'crx', 'update.xml')]),
];
for (const a of artifacts) {
  if (!existsSync(a)) fail(`missing artifact: ${a}`);
  if (statSync(a).size === 0) fail(`empty artifact: ${a}`);
  log(`ok: ${a} (${statSync(a).size} bytes)`);
}

// 4) Locate ISCC.
function findISCC() {
  // Try on PATH first.
  try {
    execFileSync('ISCC', ['/?'], { stdio: 'ignore' });
    return 'ISCC';
  } catch {
    // not on PATH
  }
  const candidates = [
    'C:\\ProgramData\\chocolatey\\bin\\ISCC.exe',
    'C:\\Program Files (x86)\\Inno Setup 6\\ISCC.exe',
    'C:\\Program Files\\Inno Setup 6\\ISCC.exe',
    // Installed for the current user only.
    join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Inno Setup 6', 'ISCC.exe'),
  ];
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  fail('could not locate ISCC.exe (not on PATH and not in known install dirs)');
}

const iscc = findISCC();
log(`using ISCC: ${iscc}`);

const issPath = join(repoRoot, 'installer', 'stikfix.iss');
if (!existsSync(issPath)) fail(`missing installer script: ${issPath}`);

const extId = readFileSync(join(repoRoot, '.keys', 'extension-id.txt'), 'utf8').trim();
const defines = [`/DAppVersion=${version}`, `/DExtId=${extId}`];
const uninstallerDir = join(repoRoot, 'dist', 'uninstaller');
if (options['prepare-uninstaller']) {
  // Inno Setup writes the uninstaller here and then stops, because it isn't signed yet.
  rmSync(uninstallerDir, { recursive: true, force: true });
  mkdirSync(uninstallerDir, { recursive: true });
  try {
    execFileSync(iscc, [...defines, '/DSignedUninstaller', issPath], { cwd: repoRoot, stdio: 'inherit' });
  } catch {
    // Expected; the file is what counts.
  }
  const files = readdirSync(uninstallerDir);
  if (files.length !== 1) fail(`expected one uninstaller in ${uninstallerDir}, found: ${files.join(', ') || 'none'}`);
  log(`uninstaller to sign: ${join(uninstallerDir, files[0])}`);
  process.exit(0);
}
if (options['signed-uninstaller']) defines.push('/DSignedUninstaller');

log(`compiling: ${iscc} ${defines.join(' ')} ${issPath}`);
execFileSync(iscc, [...defines, issPath], { cwd: repoRoot, stdio: 'inherit' });

// 5) Assert the installer exe exists; report path + size.
const outExe = join(repoRoot, 'dist', 'installer', `stikfix-setup-${version}.exe`);
if (!existsSync(outExe)) fail(`installer not produced: ${outExe}`);
const sizeMb = (statSync(outExe).size / (1024 * 1024)).toFixed(2);

// 6) Generate the host auto-update manifest (latest.json) from the built installer.
//    Runs AFTER the installer exists so it hashes the exact shipped .exe.
runNpm('gen:latest-json');
const latestJson = join(repoRoot, 'dist', 'installer', 'latest.json');
if (!existsSync(latestJson)) fail(`latest.json not produced: ${latestJson}`);

log('');
log('SUCCESS');
log(`installer:   ${outExe}`);
log(`size:        ${sizeMb} MB`);
log(`latest.json: ${latestJson}`);
