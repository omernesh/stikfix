const { execFileSync } = require('node:child_process');
const ps = (label, env) => { const s = "$a=''; try { $a=(Get-FileHash -Algorithm SHA256 -LiteralPath $env:WINDIR\\notepad.exe).Hash } catch { $a='ERR ' + $_.Exception.Message }; $a; $PSVersionTable.PSVersion.ToString()"; try { console.log(label, '->', execFileSync('powershell.exe', ['-NoProfile', '-Command', s], { encoding: 'utf8', env }).trim().replace(/\r?\n/g, ' | ')); } catch (e) { console.log(label, 'failed', e.message); } };
console.log('PSModulePath', process.env.PSModulePath);
ps('as started from PowerShell 7', process.env);
const env = { ...process.env }; for (const k of Object.keys(env)) if (/^psmodulepath$/i.test(k)) delete env[k];
ps('without its module path', env);
