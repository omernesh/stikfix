const { chromium } = require('playwright-core');
const fs = require('fs'), path = require('path'), http = require('http'), { spawn, execFileSync, execSync } = require('child_process');
const mode = process.argv[2]; let setup = process.argv[3]; const out = path.resolve('shots'); fs.mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => { const s = a.join(' '); console.log(s); fs.appendFileSync(out + '/log.txt', s + '\n'); };
let ps, buf, waiting;
function startUi() {
  buf = ''; waiting = [];
  const me = ps = spawn('powershell', ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'ui.ps1')], { stdio: ['pipe', 'pipe', 'pipe'] });
  me.stderr.on('data', (d) => log('   ui error:', String(d).trim().slice(0, 300)));
  me.stdout.on('data', (d) => { if (me !== ps) return; buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); if (l.trim()) waiting.shift()?.(JSON.parse(l)); } });
}
startUi();
const ui = (op, o = {}) => new Promise((res, rej) => {
  const t0 = Date.now(), limit = 25000 + (o.wait ?? 8) * 1000;
  const timer = setTimeout(() => { log('   STUCK', op, JSON.stringify(o)); ps.kill(); startUi(); rej(Error('stuck: ' + op)); }, limit);
  waiting.push((m) => { clearTimeout(timer); const ms = Date.now() - t0; if (ms > 4000) log(`   slow ${op} ${o.name ?? o.match ?? ''} ${ms} ms`); m.ok ? res(m.r) : rej(Error(m.r)); });
  ps.stdin.write(JSON.stringify({ op, ...o }) + '\n');
});
let n = 0; const shot = async (name) => { const f = `${String(++n).padStart(2, '0')}-${name}.png`; await ui('shot', { path: path.join(out, f) }); log('   shot', f); };
async function step(name, fn) { log(`\n## ${name}`); const t = Date.now(); try { await Promise.race([fn(), sleep(200000).then(() => { throw Error('step took over 200 s'); })]); log('   took', Math.round((Date.now() - t) / 1000), 's'); } catch (e) { log('   PROBLEM', e.message.split('\n')[0]); await shot('problem').catch(() => {}); } }
const HOME = process.env.USERPROFILE, DESK = HOME + '\\Desktop', PF = process.env.ProgramFiles, UD = HOME + '\\walk-profile';
const page1 = (t, c) => `<!doctype html><title>${t}</title><style>body{font:18px sans-serif;margin:40px;background:${c}}nav a{margin-right:20px}.card{border:1px solid #bbb;padding:20px;margin:20px 0;width:420px;background:#fff}button{padding:10px 18px}</style><nav><a href="/">Home</a><a href="/about">About</a></nav><h1>${t}</h1><div class=card><h2>Blue mug</h2><p>12.50</p><button id=buy>Add to cart</button></div>`;
const serve = (p, t, c) => http.createServer((q, s) => { s.setHeader('content-type', 'text/html'); s.end(page1(t, c)); }).listen(p);
const notesIn = (d) => { try { return fs.readdirSync(d + '\\notes').filter((f) => f.endsWith('.md')); } catch { return []; } };
const chromeExe = [PF, process.env['ProgramFiles(x86)']].map((d) => d + '\\Google\\Chrome\\Application\\chrome.exe').find(fs.existsSync);
let browser, ctx, chromeProc;
async function openChrome(url) {
  chromeProc = spawn(chromeExe, ['--remote-debugging-port=9222', '--user-data-dir=' + UD, '--no-first-run', '--no-default-browser-check', '--force-renderer-accessibility', '--start-maximized', ...(url ? [url] : [])], { stdio: 'ignore', detached: true });
  for (let i = 0; i < 60; i++) { try { browser = await chromium.connectOverCDP('http://127.0.0.1:9222'); break; } catch { await sleep(500); } }
  ctx = browser.contexts()[0]; await sleep(2000);
}
async function closeChrome() { if (!browser) return; // like clicking the X
  await ui('front', { win: 'Google Chrome', max: true }).catch(() => {}); await ui('keys', { keys: '%{F4}' }); await sleep(3000);
  try { await browser.close(); } catch {} 
  log('   chrome still running:', execSync('tasklist /FI "IMAGENAME eq chrome.exe"').toString().includes('chrome.exe'));
}
const shadow = (p) => p.locator('sfx-review-ui');
const toolbarText = async (p) => (await p.locator('#sfx-chip').innerText({ timeout: 3000 }).catch(() => '(no toolbar)')).replace(/\s+/g, ' ');
const toasts = (p) => p.evaluate(() => { const r = document.querySelector('sfx-review-ui')?.shadowRoot; return r ? [...r.querySelectorAll('[id*=toast],[class*=toast]')].map((e) => e.textContent).filter(Boolean).join(' / ') : '(none)'; });
let settled = false;
async function openPopup() {
  if (!settled) { await sleep(12000); settled = true; } // Chrome's sign-in button shrinks and moves the icons
  await ui('front', { win: 'Google Chrome', max: true });
  const pinned = await ui('has', { win: 'Google Chrome', match: '^stikfix', role: 'Button', wait: 1 });
  if (pinned) await ui('click', { win: 'Google Chrome', match: '^stikfix', role: 'Button' });
  else { await ui('click', { win: 'Google Chrome', name: 'Extensions', role: 'Button' }); await sleep(1200); await ui('click', { match: '^stikfix', role: 'Button' }); }
  await sleep(2500);
}
async function pickFolder(name) { // Windows' own dialog
  await ui('has', { name: 'OK', role: 'Button', wait: 25 }); await sleep(1500); await shot('folder-dialog');
  await ui('front', { win: '^Browse For Folder$' }).catch(() => {});
  await ui('keys', { keys: '{DOWN}{DOWN}{DOWN}{RIGHT}' }); await sleep(1500); await ui('keys', { keys: name }); await sleep(800); await shot('folder-chosen');
  await ui('click', { name: 'OK', role: 'Button' }); await sleep(4000);
}
async function review(p, tag) { // Enter Review Mode, and Allow if the browser asks
  await ui('click', { name: 'Enter Review Mode', role: 'Button' }); await sleep(2000);
  if (await ui('has', { win: 'Chrome', name: 'Allow', role: 'Button', wait: 1.5 })) {
    log('   browser asks for permission'); await ui('click', { win: 'Chrome', name: 'Allow', role: 'Button' }); await sleep(3500); await shot(tag + '-after-allow');
    if (!(await p.locator('#sfx-chip').count())) { log('   STUCK: no toolbar after Allow'); await openPopup(); await shot(tag + '-popup-after-allow'); if (await ui('has', { name: 'Enter Review Mode', role: 'Button', wait: 1.5 })) { await ui('click', { name: 'Enter Review Mode', role: 'Button' }); await sleep(3000); } }
  }
  await shot(tag + '-review'); log('   toolbar:', await toolbarText(p));
}
async function newNote(p, text) { await p.locator('#sfx-fab').click(); await sleep(500); await p.locator('#sfx-card-textarea').pressSequentially(text, { delay: 15 }); }


setTimeout(() => { log('OVERALL LIMIT'); process.exit(0); }, 22 * 60000);
const sh = (c, cwd) => { try { return execSync(c, { cwd, encoding: 'utf8', stdio: 'pipe', timeout: 60000 }).trim(); } catch (e) { return 'ERR ' + (e.stderr || e.message).trim(); } };
const DL = HOME + '\\Downloads';
const all = async (win) => (await ui('names', { win }).catch(() => '')) || '';
const popupSays = async (tag) => { await openPopup(); await sleep(1500); await shot(tag); const n = (await all('Chrome')).split('\n').filter((x) => /git|sync|fetch|push|note|host|Version|folder|project/i.test(x) && !/^TabItem|^Document|Buy|mug/.test(x)); log('   popup:', n.slice(0, 25).join(' ; ')); };
async function wizard() {
  let last = '';
  for (let i = 0; i < 100; i++) {
    await sleep(1000);
    const names = await all('^Setup - |Setup$|^Select Setup');
    if (names && names !== last && !/Extracting|Installing\n/.test(names)) { last = names; if (names.includes('Next')) await sleep(1500); await shot('setup'); log('   names:', names.replace(/\n/g, ' ; ').slice(0, 1600)); }
    if (await ui('has', { win: 'Setup', name: 'Finish', role: 'Button', wait: 0.1 })) { await sleep(1500); await shot('setup-finish'); await ui('click', { win: 'Setup', name: 'Finish' }); break; }
    for (const b of ['Install', 'Next', 'Next >', 'OK', 'Yes']) if (await ui('has', { win: 'Setup', name: b, role: 'Button', wait: 0.1 })) { await ui('click', { win: 'Setup', name: b, role: 'Button' }).catch(() => {}); break; }
  }
  await sleep(3000); await shot('after-setup'); log('   installed:', fs.existsSync(PF + '\\Stikfix\\stikfix-host.exe'));
}
async function loadExt() {
  await openChrome(); await ctx.pages()[0].goto('chrome://extensions'); await sleep(4000); await shot('extensions-page');
  const p = ctx.pages().find((x) => x.url().startsWith('chrome://extensions'));
  await p.locator('#devMode').click(); await sleep(1000); await p.locator('#loadUnpacked').click(); await ui('has', { name: 'Select Folder', role: 'Button', wait: 40 }); await sleep(1500); await shot('load-dialog');
  await ui('keys', { keys: PF.replace(/[()]/g, '{$&}') + '\\Stikfix\\extension' }); await sleep(800);
  await ui('click', { name: 'Select Folder', role: 'Button' }); await sleep(5000); await shot('after-load'); log('   tabs:', ctx.pages().map((x) => x.url()).join(' , '));
}
const send = async (p, text, tag, secs = 14) => { await p.bringToFront(); await newNote(p, text); await p.locator('#sfx-card-send').click(); const seen = []; for (let i = 0; i < secs; i++) { await sleep(1000); const t = await toasts(p); if (t && t.slice(0, 330) !== seen.at(-1)?.t) { seen.push({ i: i + 1, t: t.slice(0, 330) }); if (i) await shot(tag); } } log('   says:', seen.map((x) => x.i + 's ' + x.t).join('\n         ')); };

async function journey() {
  const step0 = step; const stepX = (n, f) => (/website|with Edge/.test(n) ? null : step0(n, f));
  for (const d of ['myapp']) fs.mkdirSync(`${DESK}\\${d}`, { recursive: true });
  serve(3000, 'My app', '#eef'); serve(4000, 'My app', '#eef');
  await stepX('The website, then the download', async () => {
    await openChrome('https://stikfix.nesher.co/'); await sleep(4000); await shot('site');
    const p = ctx.pages().find((x) => x.url().includes('stikfix')); await p.locator('text=Download the latest installer').click(); await sleep(5000); await shot('release-page');
    const f = p.locator('a[href$=".exe"]').first(); await f.scrollIntoViewIfNeeded(); await sleep(500); await shot('release-files'); await f.click(); await sleep(15000); await shot('downloaded-chrome');
    log('   chrome says:', (await all('Chrome')).split('\n').filter((x) => /download|keep|danger|commonly|exe/i.test(x)).slice(0, 12).join(' ; ')); log('   Downloads:', fs.readdirSync(DL));
  });
  await stepX('Download with Edge', async () => {
    const edge = [PF, process.env['ProgramFiles(x86)']].map((d) => d + '\\Microsoft\\Edge\\Application\\msedge.exe').find(fs.existsSync);
    spawn(edge, ['--no-first-run', '--user-data-dir=' + HOME + '\\edge-walk', '--force-renderer-accessibility', '--start-maximized', 'https://github.com/omernesh/stikfix/releases/latest/download/stikfix-setup-1.11.0.exe'], { detached: true, stdio: 'ignore' });
    await sleep(20000); await shot('downloaded-edge'); log('   edge says:', (await all('Edge')).split('\n').filter((x) => /download|keep|danger|commonly|exe|trust/i.test(x)).slice(0, 14).join(' ; ')); execSync('taskkill /F /IM msedge.exe');
  });
  await closeChrome().catch(() => {});
  setup = [DL + '\\stikfix-setup-1.11.0.exe', setup].find(fs.existsSync); log('   setup file:', setup);
  await step('Open the file: the Windows warning', async () => {
    log('   mark of the web:', sh(`powershell -c "Get-Content -Stream Zone.Identifier '${setup}'"`).replace(/\r?\n/g, ' '));
    spawn('explorer.exe', [setup], { detached: true, stdio: 'ignore' }); await sleep(9000); await shot('open-file'); log('   windows:', await ui('wins')); const w = await all('SmartScreen|protected|Security Warning'); log('   says:', w.replace(/\n/g, ' ; ').slice(0, 900));
    if (await ui('has', { match: '^More info$', wait: 1 })) { await ui('click', { match: '^More info$' }); await sleep(1500); await shot('more-info'); await ui('click', { match: '^Run anyway$', role: 'Button' }); }
    else if (await ui('has', { match: '^&?Run$', role: 'Button', wait: 1 })) await ui('click', { match: '^&?Run$', role: 'Button' });
    await sleep(3000);
  });
  await step('The wizard', async () => { if (!(await all('Setup'))) { log('   not started by itself, start it directly'); spawn(setup, [], { detached: true, stdio: 'ignore' }); } await wizard(); });
  if (!fs.existsSync(PF + '\\Stikfix\\stikfix-host.exe')) { log('NOT INSTALLED, stop'); return; }
  await step('Load the extension', loadExt);
  let p1;
  await step('First note, folder is no git project', async () => {
    p1 = await ctx.newPage(); await p1.goto('http://localhost:3000/'); await p1.bringToFront(); await sleep(1000); await openPopup(); await shot('popup'); await review(p1, 'app');
    await newNote(p1, 'The headline should be bigger'); await p1.locator('#sfx-card-send').click(); await pickFolder('myapp'); await shot('first-note-saved'); log('   says:', await toasts(p1)); log('   files:', notesIn(DESK + '\\myapp'));
    await popupSays('popup-no-git'); await ui('keys', { keys: '{ESC}' });
  });
  const app = DESK + '\\myapp'; const tick = async (name) => { await openPopup(); await ui('click', { win: 'Chrome', match: name, role: 'CheckBox' }); await sleep(1200); await ui('keys', { keys: '{ESC}' }); };
  await step('git init, sync on, no name set and no remote', async () => {
    log('   identity:', sh('git config --global user.name', app), '| helper:', sh('git config credential.helper', app)); sh('git init -b main', app); fs.writeFileSync(app + '\\index.html', 'hi');
    await tick('Sync notes'); await send(p1, 'Second note', 'sync-no-identity'); await popupSays('popup-no-identity'); await ui('keys', { keys: '{ESC}' }); await send(p1, 'Third note', 'sync-no-identity-next');
  });
  await step('Name set, still no remote', async () => {
    sh('git config --global user.name "New User"'); sh('git config --global user.email new@example.com'); sh('git add index.html && git commit -m first', app);
    await send(p1, 'Fourth note', 'sync-no-remote'); await popupSays('popup-no-remote'); await ui('keys', { keys: '{ESC}' });
  });
  await step('A GitHub remote, not signed in, as after git clone', async () => {
    const c = HOME + '\\ghclone'; log('   ', sh(`git clone --depth 5 https://github.com/omernesh/stikfix.git "${c}"`)); fs.cpSync(c + '\\.git', app + '\\.git', { recursive: true, force: true }); 
    const t = Date.now(); await send(p1, 'Fifth note', 'sync-not-signed-in', 65); await sleep(8000); await shot('sign-in-window'); log('   windows:', await ui('wins')); log('   sign-in:', (await all('GitHub|Credential|Connect|sign')).replace(/\n/g, ' ; ').slice(0, 500)); await popupSays('popup-not-signed-in'); await ui('keys', { keys: '{ESC}' });
    sh('taskkill /F /IM git-credential-manager.exe'); await sleep(4000); await popupSays('popup-sign-in-closed'); await ui('keys', { keys: '{ESC}' });
  });
  const remote = HOME + '\\remote.git', two = DESK + '\\myapp-pc2';
  await step('A remote that works', async () => {
    fs.rmSync(app + '\\.git', { recursive: true, force: true }); sh(`git init --bare -b main "${remote}"`); sh('git init -b main && git add index.html && git commit -m first', app); sh(`git remote add origin "${remote}"`, app);
    await send(p1, 'Sixth note', 'sync-no-upstream'); await popupSays('popup-no-upstream'); await ui('keys', { keys: '{ESC}' }); log('   ', sh('git push -u origin main 2>&1', app));
    await send(p1, 'Seventh note', 'sync-ok'); await popupSays('popup-sync-ok'); await ui('keys', { keys: '{ESC}' }); log('   on the remote:', sh('git ls-tree -r --name-only main', remote).replace(/\n/g, ' '));
  });
  await step('Second computer: a clone, another copy of the app', async () => {
    log('   ', sh(`git clone "${remote}" "${two}"`)); const p2 = await ctx.newPage(); await p2.goto('http://localhost:4000/'); await p2.bringToFront(); await sleep(1000);
    await openPopup(); await review(p2, 'pc2'); log('   pins before choosing a folder:', await p2.locator('.sfx-pin').count()); await shot('pc2-no-notes'); await popupSays('pc2-popup'); await ui('keys', { keys: '{ESC}' });
    await newNote(p2, 'From the second computer'); await p2.locator('#sfx-card-send').click(); await pickFolder('myapp-pc2'); await shot('pc2-first-note'); log('   says:', await toasts(p2)); await sleep(5000); log('   pins:', await p2.locator('.sfx-pin').count());
    await tick('Fetch team'); await tick('Sync notes'); await send(p2, 'Second from pc2', 'pc2-synced'); await popupSays('pc2-popup-on'); await ui('keys', { keys: '{ESC}' });
    await send(p1, 'Eighth note, from pc1', 'pc1-again'); await p2.bringToFront(); await sleep(68000); await shot('pc2-fetched'); log('   files pc2:', notesIn(two).length, 'pc1:', notesIn(app).length); await popupSays('pc2-popup-end'); await ui('keys', { keys: '{ESC}' });
  });
  await uninstall(app);
}
const regs = (when) => { for (const k of ['Policies\\Google\\Chrome', 'Policies\\Microsoft\\Edge', 'Policies\\BraveSoftware', 'Stikfix', 'Policies\\Google']) log('   reg', when, k, ':', sh(`reg query "HKLM\\Software\\${k}" /s`).replace(/\s+/g, ' ').slice(0, 400)); };
async function chromeState(tag) { await openChrome(); await ctx.pages()[0].goto('chrome://policy').catch(() => {}); await sleep(3000); await shot(tag + '-policy'); await ctx.pages()[0].goto('chrome://extensions'); await sleep(2500); await shot(tag + '-extensions'); await closeChrome(); }
async function warning() {
  regs('before'); await step('Chrome before stikfix', () => chromeState('before'));
  await step('The Windows warning', async () => {
    const f = DL + '\\stikfix-setup-1.11.0.exe'; fs.copyFileSync(setup, f); fs.writeFileSync(f + ':Zone.Identifier', '[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=https://github.com/omernesh/stikfix/releases/download/v1.11.0/stikfix-setup-1.11.0.exe\r\n');
    spawn('explorer.exe', [f], { detached: true, stdio: 'ignore' }); await sleep(12000); await shot('warning'); log('   windows:', await ui('wins')); log('   names:', (await all('SmartScreen|protected|Security|Windows')).replace(/\n/g, ' ; ').slice(0, 900));
    if (await ui('has', { match: 'More info', wait: 2 })) { await ui('click', { match: 'More info' }); await sleep(1500); await shot('more-info'); await ui('click', { match: 'Run anyway' }); } else if (await ui('has', { match: '^&?Run$', role: 'Button', wait: 1 })) await ui('click', { match: '^&?Run$', role: 'Button' });
    await sleep(3000); if (!(await all('Setup'))) spawn(setup, [], { detached: true, stdio: 'ignore' }); await wizard();
  });
  regs('installed'); await step('Uninstall', async () => { spawn(PF + '\\Stikfix\\unins000.exe', ['/VERYSILENT'], { detached: true, stdio: 'ignore' }); await sleep(12000); });
  regs('after'); await step('Chrome after stikfix', () => chromeState('after'));
}
async function npx() {
  fs.mkdirSync(`${DESK}\\myapp`, { recursive: true }); serve(3000, 'My app', '#eef'); const env = { ...process.env }; const run = (v, c = 'init') => sh(`npx --yes stikfix@${v} ${c} 2>&1`, HOME);
  await step('The command, older version', async () => { log(run('1.10.3')); await shot('desktop'); });
  await step('The desktop icon', async () => { spawn('explorer.exe', [DESK + '\\Stikfix Host.lnk'], { detached: true, stdio: 'ignore' }); await sleep(8000); await shot('host-icon'); log('   windows:', await ui('wins'), sh('curl -s http://127.0.0.1:39240/status')); await ui('click', { name: 'OK', role: 'Button', wait: 1 }).catch(() => {}); });
  await step('Load the extension', async () => {
    await openChrome(); const p = ctx.pages()[0]; await p.goto('chrome://extensions'); await sleep(3000); await p.locator('#devMode').click(); await sleep(1000); await p.locator('#loadUnpacked').click(); await sleep(3000); await ui('keys', { keys: HOME + '\\stikfix-extension' }); await sleep(800); await ui('click', { name: 'Select Folder', role: 'Button' }); await sleep(5000); await shot('loaded');
  });
  let p; await step('First note', async () => { p = await ctx.newPage(); await p.goto('http://localhost:3000/'); await p.bringToFront(); await sleep(1000); await openPopup(); await shot('popup'); await review(p, 'npx'); await newNote(p, 'First'); await p.locator('#sfx-card-send').click(); await pickFolder('myapp'); log('   says:', await toasts(p)); await sleep(1000); await openPopup(); await shot('popup-old'); await ui('keys', { keys: '{ESC}' }); });
  await step('Update with the same command', async () => { log(sh('npx --yes stikfix@latest init > %TEMP%\\up.txt 2>&1 & type %TEMP%\\up.txt', HOME)); await sleep(15000); await p.bringToFront(); await shot('after-update'); await openPopup(); await sleep(1500); await shot('popup-new'); await ui('keys', { keys: '{ESC}' }); log(sh('curl -s http://127.0.0.1:39240/status')); });
  await step('Uninstall', async () => { log(run('latest', 'uninstall')); await shot('uninstalled'); log(sh('curl -s http://127.0.0.1:39240/status'), fs.readdirSync(HOME).join(' '), '|', fs.readdirSync(DESK).join(' ')); });
}
async function uninstall(app) {
  log('   chrome policy before:', sh('reg query HKLM\\SOFTWARE\\Policies\\Google /s'));
  await step('Uninstall from the Windows settings', async () => {
    spawn('explorer.exe', ['ms-settings:appsfeatures'], { detached: true, stdio: 'ignore' }); await sleep(8000); await shot('settings-apps'); log('   entry:', (await all('Settings')).split('\n').filter((x) => /stikfix/i.test(x)).join(' ; ')); sh('taskkill /F /IM SystemSettings.exe');
    spawn(PF + '\\Stikfix\\unins000.exe', [], { detached: true, stdio: 'ignore' }); await sleep(3000); await shot('uninstall-ask'); await ui('click', { name: 'Yes', role: 'Button' }); await sleep(8000); await shot('uninstall-done');
    await ui('click', { name: 'OK', role: 'Button', wait: 5 }).catch(() => {}); await sleep(1500);
    log('   chrome policy after:', sh('reg query HKLM\\SOFTWARE\\Policies\\Google /s')); log('   Program Files:', fs.existsSync(PF + '\\Stikfix') ? fs.readdirSync(PF + '\\Stikfix').join(' ') : 'gone'); log('   notes:', notesIn(app).length); log('   documents:', fs.readdirSync(HOME + '\\Documents').join(' ')); log('   skill:', fs.existsSync(HOME + '\\.claude\\skills\\review-notes\\SKILL.md')); log('   .local:', sh('dir /s /b "%USERPROFILE%\\.local\\share\\stikfix"')); log('   desktop:', fs.readdirSync(DESK).join(' '), '| public:', fs.readdirSync('C:\\Users\\Public\\Desktop').join(' '));
    await openPopup(); await shot('popup-after-uninstall'); await ui('keys', { keys: '{ESC}' }); await closeChrome(); await openChrome(); await ctx.pages()[0].goto('chrome://extensions'); await sleep(3000); await shot('extensions-after-uninstall');
  });
}
async function update() {
  fs.mkdirSync(`${DESK}\\myapp`, { recursive: true }); serve(3000, 'My app', '#eef');
  await step('Install the older version', async () => { spawn(setup, [], { detached: true, stdio: 'ignore' }); await wizard(); });
  await step('Load the extension', loadExt);
  let p;
  await step('A note with the older version', async () => { p = await ctx.newPage(); await p.goto('http://localhost:3000/'); await p.bringToFront(); await sleep(1000); await openPopup(); await review(p, 'old'); await newNote(p, 'Written with the older version'); await p.locator('#sfx-card-send').click(); await pickFolder('myapp'); log('   says:', await toasts(p)); await popupSays('popup-old'); await ui('keys', { keys: '{ESC}' }); });
  await step('The tray icon', async () => {
    await shot('tray'); await ui('click', { match: 'Show Hidden Icons|Notification Chevron', role: 'Button', wait: 4 }).catch((e) => log('   ', e.message)); await sleep(1500); await shot('tray-open'); log('   names:', (await all('overflow|Overflow|tray|Tray')).replace(/\n/g, ' ; ').slice(0, 500));
    await ui('xy', { x: 1661, y: 994, right: true }); await sleep(1500); await shot('tray-menu'); log('   menu:', (await all('')).split('\n').filter((x) => /^MenuItem/.test(x)).join(' ; ').slice(0, 600));
    await ui('xy', { x: 1522, y: 902 }); for (let i = 0; i < 8; i++) { await sleep(1500); log('   temp:', sh('dir /-c "%TEMP%\\stikfix-update-setup.exe" 2>&1').split('\n').filter((x) => /stikfix-update|not found/i.test(x)).join(' ').trim()); } await shot('updating');
    for (let i = 0; i < 40; i++) { await sleep(3000); const v = sh('curl -s http://127.0.0.1:39240/status'); if (/"version":"1\.11/.test(v)) { log('   host is new after', i * 3 + 12, 's'); break; } }
    await shot('updated'); log('   windows:', await ui('wins'));
  });
  await step('After the update', async () => { await sleep(8000); await p.bringToFront(); await shot('page-after-update'); await popupSays('popup-new'); await ui('keys', { keys: '{ESC}' }); log('   toolbar:', await toolbarText(p)); await p.reload(); await sleep(2000); await openPopup(); await review(p, 'new'); await send(p, 'Written with the new version', 'new-note'); log('   files:', notesIn(DESK + '\\myapp').length); });
  await uninstall(DESK + '\\myapp');
}
({ update, warning, npx }[mode] ?? journey)().catch((e) => log('STOP', e.message)).finally(() => process.exit(0));
