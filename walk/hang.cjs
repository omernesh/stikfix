
const { spawn, execSync } = require('node:child_process'); const fs = require('node:fs'); const home = process.env.USERPROFILE;
const list = () => execSync(`powershell -c "Get-CimInstance Win32_Process | Where-Object { $_.Name -match 'node|cmd|wscript|powershell' } | ForEach-Object { '{0} <- {1} {2}' -f $_.ProcessId, $_.ParentProcessId, $_.CommandLine }"`, { encoding: 'utf8' });
const run = (v, how, stdin = 'ignore') => new Promise((done) => { const t = Date.now(); const s = () => ((Date.now() - t) / 1000).toFixed(1) + 's';
  const out = how === 'file' ? fs.openSync('out.txt', 'w') : 'pipe';
  const c = spawn('cmd.exe', ['/d', '/c', `npx --yes stikfix@${v} init`], { cwd: home, stdio: [stdin, out, out], windowsHide: true });
  if (stdin === 'pipe') c.stdin.end(); let text = ''; if (how === 'pipe') { c.stdout.on('data', (d) => { text += d; }); c.stderr.on('data', (d) => { text += d; }); }
  const poll = setInterval(() => { try { const x = execSync('curl -s -m 2 http://127.0.0.1:39240/status', { encoding: 'utf8' }); const m = /"version":"([\d.]+)"/.exec(x); if (m && m[1] !== last) { last = m[1]; console.log('   host is', last, 'at', s()); } } catch {} }, 1500); let last = '';
  const end = setTimeout(() => { console.log('   STILL WAITING at', s(), '\n--- output so far:\n' + text + '\n--- processes:\n' + list()); clearInterval(poll); execSync('taskkill /F /T /PID ' + c.pid + ' & exit 0', { stdio: 'ignore', shell: 'cmd.exe' }); c.stdout?.destroy(); c.stderr?.destroy(); done(); }, 120000);
  c.on('exit', (code) => console.log('   exit', code, 'at', s())); c.on('close', () => { console.log('   output closed at', s()); clearTimeout(end); clearInterval(poll); done(text); }); });
module.exports = run;
if (require.main === module) (async () => {
  const start = () => { execSync(`wscript //Nologo "${home}\\.local\\share\\stikfix\\stikfix-host.vbs" /startup`); return new Promise((r) => setTimeout(r, 6000)); };
  for (const [how, stdin] of [['pipe', 'pipe'], ['pipe', 'open'], ['pipe', 'sync']]) { console.log('## old version, then start its host'); await run('1.10.3', 'file'); execSync('taskkill /F /IM node.exe /FI "PID ne ' + process.pid + '" & exit 0', { shell: 'cmd.exe', stdio: 'ignore' }); await start(); console.log('## update, output to a', how, 'stdin', stdin); if (stdin === 'sync') { const t = Date.now(); try { execSync('npx --yes stikfix@latest init 2>&1', { cwd: home, encoding: 'utf8', stdio: 'pipe', timeout: 100000 }); } catch (e) { console.log(e.message.slice(0, 200), 'got:', String(e.stdout).slice(0, 3000), list()); } console.log('   took', Date.now() - t); continue; } console.log(await run('latest', how, stdin === 'open' ? 'overlapped' : stdin) ?? ''); if (how === 'file') console.log(fs.readFileSync('out.txt', 'utf8')); }
  process.exit(0);
})();
