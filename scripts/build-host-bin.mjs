// Bundles the files the npm package runs, each into one file without dependencies:
// the command line tool, the native-messaging host and the HTTP host.
import { readFileSync } from 'node:fs';
import * as esbuild from 'esbuild';

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

const build = (entryPoints, define = {}) =>
  esbuild.build({
    entryPoints,
    outdir: 'dist/host',
    outExtension: { '.js': '.cjs' },
    platform: 'node',
    format: 'cjs',
    bundle: true,
    external: ['node:*'],
    loader: { '.md': 'text' },
    define: { __STIKFIX_VERSION__: JSON.stringify(version), ...define },
    logLevel: 'warning',
    logOverride: { 'empty-import-meta': 'silent' }, // only used where the defines are missing
  });

await build({ 'stikfix-init': 'bin/stikfix.ts', 'stikfix-native': 'host/src/native-host.ts' });
// The flag switches off the modules' own start when they are run directly: host-main.ts
// starts the host. The native host relies on it, so it must not be set there.
await build({ 'stikfix-host': 'host/src/host-main.ts' }, { __STIKFIX_BUNDLED__: 'true' });
