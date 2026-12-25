const c = require('child_process'); const m = Buffer.from('{"type":"GET_TOKEN"}'); const h = Buffer.alloc(4); h.writeUInt32LE(m.length);
const p = process.argv[2], exe = /\.exe$/i.test(p), args = 'chrome-extension://nkphiaodpgdecafclafbimjhjidjflkk/ --parent-window=0';
const r = exe ? c.spawnSync(p, args.split(' '), { input: Buffer.concat([h, m]), timeout: 20000 })
  : c.spawnSync('cmd.exe', ['/d', '/s', '/c', `""${p}" ${args}"`], { input: Buffer.concat([h, m]), windowsVerbatimArguments: true, timeout: 20000 });
const o = r.stdout && r.stdout.length > 4 ? JSON.parse(r.stdout.subarray(4).toString()) : {}; console.log(`${o.type} ${o.port || o.error || r.error || r.stderr}`);
