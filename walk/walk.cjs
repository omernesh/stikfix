const { chromium } = require('playwright-core');
const fs = require('fs'), path = require('path'), http = require('http'), { spawn, execFileSync, execSync } = require('child_process');
const setup = process.argv[2], out = path.resolve('shots'); fs.mkdirSync(out, { recursive: true });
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
async function step(name, fn) { log(`\n## ${name}`); const t = Date.now(); try { await Promise.race([fn(), sleep(90000).then(() => { throw Error('step took over 90 s'); })]); log('   took', Math.round((Date.now() - t) / 1000), 's'); } catch (e) { log('   PROBLEM', e.message.split('\n')[0]); await shot('problem').catch(() => {}); } }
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
async function closeChrome() { // like clicking the X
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

setTimeout(() => { log('OVERALL LIMIT'); process.exit(0); }, 9 * 60000);
(async () => {
  for (const d of ['myapp', 'shop']) fs.mkdirSync(`${DESK}\\${d}`, { recursive: true });
  serve(3000, 'My app', '#eef'); serve(4000, 'Shop', '#efe');
  await step('Install with the wizard, keeping every choice', async () => {
    spawn(setup, [], { detached: true, stdio: 'ignore' });
    let last = '';
    for (let i = 0; i < 90; i++) {
      await sleep(1000);
      const names = await ui('names', { win: '^Setup - |Setup$|^Select Setup' });
      if (names && names !== last && !/Extracting|Installing\n/.test(names)) { last = names; if (names.includes('Next steps')) await sleep(8000); await shot('setup'); log('   names:', names.replace(/\n/g, ' ; ').slice(0, 700)); }
      if (await ui('has', { win: 'Setup', name: 'Finish', role: 'Button', wait: 0.1 })) { await shot('setup-finish'); await ui('click', { win: 'Setup', name: 'Finish' }); break; }
      for (const b of ['Install', 'Next', 'Next >', 'OK', 'Yes']) if (await ui('has', { win: 'Setup', name: b, role: 'Button', wait: 0.1 })) { await ui('click', { win: 'Setup', name: b, role: 'Button' }).catch(() => {}); break; }
    }
    await sleep(2000); await shot('after-setup');
    log('   installed:', fs.existsSync(PF + '\\Stikfix\\stikfix-host.exe'));
  });
  if (!fs.existsSync(PF + '\\Stikfix\\stikfix-host.exe')) { log('NOT INSTALLED, stop'); process.exit(0); }
  await step('Restart the browser: is the extension there?', async () => {
    await openChrome(); await ctx.pages()[0].goto('chrome://extensions'); await sleep(5000); await shot('extensions-page');
  });
  await step('Load it by hand, as the last setup page says', async () => {
    const p = ctx.pages().find((x) => x.url().startsWith('chrome://extensions'));
    await p.locator('#devMode').click(); await sleep(1000); await p.locator('#loadUnpacked').click(); await sleep(3000); await shot('load-dialog');
    await ui('keys', { keys: PF.replace(/[()]/g, '{$&}') + '\\Stikfix\\extension' }); await sleep(800); await shot('load-dialog-typed');
    await ui('click', { name: 'Select Folder', role: 'Button' }); await sleep(5000); await shot('after-load');
    log('   tabs:', ctx.pages().map((x) => x.url()).join(' , '));
  });
  if (!ctx.pages().some((x) => x.url().startsWith('chrome-extension:')) && !(await ctx.pages()[0].locator('extensions-item').count())) { log('NO EXTENSION, stop'); process.exit(0); }
  let p1;
  await step('Open the app and the popup', async () => {
    p1 = await ctx.newPage(); await p1.goto('http://localhost:3000/'); await p1.bringToFront(); await sleep(1000);
    await openPopup(); await shot('popup');
    await review(p1, 'app');
  });
  if (!(await p1?.locator('#sfx-chip').count())) { log('NO TOOLBAR, stop'); process.exit(0); }
  await step('First note', async () => {
    await newNote(p1, 'The headline should be bigger'); await shot('writing');
    await p1.locator('#sfx-card-send').click(); await pickFolder('myapp'); await shot('first-note-saved');
    log('   says:', await toasts(p1)); log('   files:', notesIn(DESK + '\\myapp')); log('   toolbar:', await toolbarText(p1));
  });
  await step('Note on an element', async () => {
    await sleep(3000); await p1.getByLabel('Pick an element').click(); await sleep(500);
    await p1.locator('#buy').hover(); await sleep(400); await shot('picking'); const b = await p1.locator('#buy').boundingBox(); await p1.mouse.click(b.x + 20, b.y + 10); await sleep(1200); await p1.mouse.click(b.x + 20, b.y + 10); await sleep(1500);
    await p1.locator('#sfx-card-textarea').pressSequentially('Make this button green', { delay: 15 }); await shot('element-note');
    await p1.locator('#sfx-card-send').click(); await sleep(2500); await shot('element-saved'); log('   says:', await toasts(p1)); log('   files:', notesIn(DESK + '\\myapp'));
  });
  if (!notesIn(DESK + '\\myapp').length) { log('NO NOTE SAVED, stop'); process.exit(0); }
  let p2;
  await step('A second project on another site', async () => {
    p2 = await ctx.newPage(); await p2.goto('http://localhost:4000/'); await p2.bringToFront(); await sleep(1000);
    await openPopup(); await shot('popup-second'); await review(p2, 'second'); await newNote(p2, 'Second project note'); await p2.locator('#sfx-card-send').click(); await pickFolder('shop'); await shot('second-saved');
    log('   says:', await toasts(p2)); log('   shop:', notesIn(DESK + '\\shop'), ' myapp:', notesIn(DESK + '\\myapp'));
  });
  await step('Reload while writing', async () => {
    await p1.bringToFront(); await newNote(p1, 'Half a thought'); await sleep(700); await p1.reload(); await sleep(4000); await shot('reloaded');
    log('   text after reload:', await p1.locator('#sfx-card-textarea').inputValue({ timeout: 4000 }).catch(() => '(LOST)'));
  });
  await step('The host stops while a note is open', async () => {
    execSync('taskkill /F /IM stikfix-host.exe'); await sleep(6000); await shot('host-stopped-page');
    await p1.locator('#sfx-card-send').click(); await sleep(6000); await shot('host-stopped-send'); log('   says:', await toasts(p1)); log('   card open:', await p1.locator('#sfx-card').count());
    log('   files:', notesIn(DESK + '\\myapp')); await openPopup(); await shot('host-stopped-popup');
    log('   popup:', (await ui('names', { win: 'Chrome' })).split('\n').filter((x) => /stikfix|host|project|Start/i.test(x)).slice(0, 15).join(' ; '));
    await ui('click', { win: 'Chrome', name: 'myapp, stopped. Start it', role: 'Button' }).catch((e) => log('   no project button', e.message)); await sleep(9000); await shot('started-from-popup'); await ui('keys', { keys: '{ESC}' });
    const s = p1.locator('#sfx-card-send'); if (await s.count()) { await s.click(); await sleep(5000); } await shot('sent-after-popup'); log('   says:', await toasts(p1)); log('   files:', notesIn(DESK + '\\myapp'));
    execSync('taskkill /F /IM stikfix-host.exe'); await sleep(1500); await newNote(p1, 'Third thought'); await p1.locator('#sfx-card-send').click(); await sleep(5000); log('   says:', await toasts(p1));
  });
  await step('Start the host from the Start menu and send again', async () => {
    const lnk = execSync('dir /s /b "%ProgramData%\\Microsoft\\Windows\\Start Menu\\Programs\\Stikfix Host.lnk"').toString().trim().split('\r\n')[0]; log('   ', lnk);
    execSync(`start "" "${lnk}"`, { shell: 'cmd.exe' }); await sleep(5000); await shot('host-started');
    const s = p1.locator('#sfx-card-send'); if (await s.count()) { await s.click(); await sleep(6000); } await shot('sent-again'); log('   says:', await toasts(p1)); log('   files:', notesIn(DESK + '\\myapp'), 'shop', notesIn(DESK + '\\shop'));
  });
  await step('Restart the browser', async () => {
    await closeChrome(); await openChrome('http://localhost:3000/'); await sleep(3000); await shot('browser-restarted');
    p1 = ctx.pages().find((x) => x.url().includes(':3000')); log('   toolbar:', await toolbarText(p1)); log('   tabs:', ctx.pages().map((x) => x.url()).join(' , '));
    await openPopup(); await shot('popup-after-restart'); await review(p1, 'restarted'); log('   pins:', await p1.locator('.sfx-pin').count());
  });
  await step('A public site', async () => {
    const p = await ctx.newPage(); await p.goto('https://example.com/'); await p.bringToFront(); await openPopup(); await shot('popup-public'); await review(p, 'public');
  });
  await step('Uninstall', async () => {
    spawn(PF + '\\Stikfix\\unins000.exe', [], { detached: true, stdio: 'ignore' }); await sleep(3000); await shot('uninstall-ask'); await ui('click', { name: 'Yes', role: 'Button' }); await sleep(7000); await shot('uninstall-done');
    await ui('click', { name: 'OK', role: 'Button', wait: 5 }).catch(() => {}); await sleep(1000);
    log('   left in Program Files:', fs.existsSync(PF + '\\Stikfix') ? fs.readdirSync(PF + '\\Stikfix') : 'nothing'); log('   notes:', notesIn(DESK + '\\myapp'), notesIn(DESK + '\\shop'));
    await ui('front', { win: 'Google Chrome', max: true }); await openPopup(); await shot('popup-after-uninstall'); await ui('keys', { keys: '{ESC}' });
    await closeChrome(); await openChrome(); await ctx.pages()[0].goto('chrome://extensions'); await sleep(3000); await shot('extensions-after-uninstall');
  });
  try { await browser.close(); } catch {} ps.stdin.end(); process.exit(0);
})();
