const { chromium } = require('playwright-core');
const fs = require('fs'), path = require('path'), http = require('http'), { spawn, execFileSync, execSync } = require('child_process');
const setup = process.argv[2], which = process.argv[3], EDGE = which === 'edge', WIN = EDGE ? 'Edge' : 'Google Chrome', SCHEME = EDGE ? 'edge' : 'chrome';
const out = path.resolve('shots'); fs.mkdirSync(out, { recursive: true });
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
const chromeExe = [PF, process.env['ProgramFiles(x86)']].map((d) => d + (EDGE ? '\\Microsoft\\Edge\\Application\\msedge.exe' : '\\Google\\Chrome\\Application\\chrome.exe')).find(fs.existsSync);
let browser, ctx, chromeProc;
async function openChrome(url) {
  chromeProc = spawn(chromeExe, ['--remote-debugging-port=9222', '--user-data-dir=' + UD, '--no-first-run', '--no-default-browser-check', '--force-renderer-accessibility', '--start-maximized', ...(url ? [url] : [])], { stdio: 'ignore', detached: true });
  for (let i = 0; i < 60; i++) { try { browser = await chromium.connectOverCDP('http://127.0.0.1:9222'); break; } catch { await sleep(500); } }
  ctx = browser.contexts()[0]; await sleep(2000);
}
async function closeChrome() { // like clicking the X
  await ui('front', { win: WIN, max: true }).catch(() => {}); await ui('keys', { keys: '%{F4}' }); await sleep(3000);
  try { await browser.close(); } catch {} 
  log('   chrome still running:', execSync('tasklist /FI "IMAGENAME eq chrome.exe"').toString().includes('chrome.exe'));
}
const shadow = (p) => p.locator('sfx-review-ui');
const toolbarText = async (p) => (await p.locator('#sfx-chip').innerText({ timeout: 3000 }).catch(() => '(no toolbar)')).replace(/\s+/g, ' ');
const toasts = (p) => p.evaluate(() => { const r = document.querySelector('sfx-review-ui')?.shadowRoot; return r ? [...r.querySelectorAll('[id*=toast],[class*=toast]')].map((e) => e.textContent).filter(Boolean).join(' / ') : '(none)'; });
let settled = false;
async function openPopup() {
  if (!settled) { await sleep(12000); settled = true; } // Chrome's sign-in button shrinks and moves the icons
  await ui('front', { win: WIN, max: true });
  const pinned = await ui('has', { win: WIN, match: '^stikfix', role: 'Button', wait: 1 });
  if (pinned) await ui('click', { win: WIN, match: '^stikfix', role: 'Button' });
  else { await ui('click', { win: WIN, name: 'Extensions', role: 'Button' }); await sleep(1200); await ui('click', { match: '^stikfix', role: 'Button' }); }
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
  if (await ui('has', { win: WIN, name: 'Allow', role: 'Button', wait: 1.5 })) {
    log('   browser asks for permission'); await ui('click', { win: WIN, name: 'Allow', role: 'Button' }); await sleep(3500); await shot(tag + '-after-allow');
    if (!(await p.locator('#sfx-chip').count())) { log('   STUCK: no toolbar after Allow'); await openPopup(); await shot(tag + '-popup-after-allow'); if (await ui('has', { name: 'Enter Review Mode', role: 'Button', wait: 1.5 })) { await ui('click', { name: 'Enter Review Mode', role: 'Button' }); await sleep(3000); } }
  }
  await shot(tag + '-review'); log('   toolbar:', await toolbarText(p));
}
async function newNote(p, text) { await p.locator('#sfx-fab').click(); await sleep(500); await p.locator('#sfx-card-textarea').pressSequentially(text, { delay: 15 }); }


const chip = (p) => p.locator('#sfx-chip').count();
setTimeout(() => { log('OVERALL LIMIT'); process.exit(0); }, 6 * 60000);
(async () => {
  serve(3000, 'My app', '#eef');
  execFileSync(setup, ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART']); log('installed', fs.existsSync(PF + '\\Stikfix\\extension\\manifest.json'), which);
  let p;
  await step('Fresh profile, load the extension', async () => {
    await openChrome(); log('   version', browser.version()); const e = ctx.pages()[0]; await e.goto(SCHEME + '://extensions'); await sleep(4000); await shot('extensions');
    if (EDGE) await ui('xy', { x: 272, y: 906 });
    else await e.locator('#devMode').click();
    await sleep(1500); await shot('dev-mode');
    if (EDGE) await e.getByText('Load unpacked').first().click({ timeout: 5000 }).catch(async () => { log('    names:', (await ui('names', { win: WIN })).replace(/\n/g, ' ; ').slice(0, 1500)); await ui('click', { match: 'Load unpacked' }); }); else await e.locator('#loadUnpacked').click();
    await sleep(3000); await ui('keys', { keys: PF + '\\Stikfix\\extension' }); await sleep(800); await ui('click', { name: 'Select Folder', role: 'Button' }); await sleep(5000); await shot('loaded'); if (EDGE) log('    names:', (await ui('names', { win: WIN })).replace(/\n/g, ' ; ').slice(0, 1500));
    log('   tabs:', ctx.pages().map((x) => x.url()).join(' , '));
  });
  const ask = async () => { await openPopup(); await ui('click', { match: '^(Enter Review Mode|Grant page access)', role: 'Button' }); await sleep(2000); return ui('has', { win: WIN, name: 'Allow', role: 'Button', wait: 2 }); };
  await step('Deny', async () => {
    p = await ctx.newPage(); await p.goto('http://localhost:3000/'); await p.bringToFront(); await sleep(1500);
    log('   asked:', !!(await ask())); await shot('question'); await ui('click', { win: WIN, match: '^(Deny|Block|Cancel)$', role: 'Button' }); await sleep(3000); await shot('after-deny'); log('   toolbar after Deny:', await chip(p));
  });
  if (process.argv[4] === 'blocked') await step('Allow on a browser page', async () => {
    log('   asked:', !!(await ask())); await p.goto(SCHEME + '://version').catch((x) => log('   ', x.message)); await sleep(1500); await shot('browser-page');
    const there = await ui('has', { win: WIN, name: 'Allow', role: 'Button', wait: 2 }); log('   question still there:', !!there);
    if (there) { await ui('click', { win: WIN, name: 'Allow', role: 'Button' }); await sleep(4000); await shot('allow-on-browser-page'); log('   names:', (await ui('names', { win: WIN })).split('\n').filter((x) => /stikfix/i.test(x)).join(' ; ').slice(0, 500)); }
  });
  else await step('Allow', async () => {
    log('   asked:', !!(await ask())); await ui('click', { win: WIN, name: 'Allow', role: 'Button' }); await sleep(4000); await shot('after-allow');
    log(await chip(p) ? '   TOOLBAR APPEARS BY ITSELF' : '   NO TOOLBAR', await toolbarText(p));
    log('   granted:', await ctx.serviceWorkers().find((w) => w.url().includes('nkphiaod'))?.evaluate(() => chrome.permissions.getAll().then((x) => JSON.stringify(x.origins))).catch((x) => x.message));
  });
  try { await browser.close(); } catch {} ps.stdin.end(); process.exit(0);
})();
