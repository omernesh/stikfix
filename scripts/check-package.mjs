// Runs before `npm pack` and `npm publish`: the package has to contain the built extension,
// in the version that is being published.
import { existsSync, readFileSync } from 'node:fs';

const read = (path) => JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), 'utf8'));
const manifest = '.output/chrome-mv3/manifest.json';
const wanted = read('package.json').version;
const built = existsSync(new URL(`../${manifest}`, import.meta.url)) ? read(manifest).version : 'missing';

if (built !== wanted) {
  console.error(`The built extension is ${built}, but the package is ${wanted}. Run "npm run build" first.`);
  process.exit(1);
}
