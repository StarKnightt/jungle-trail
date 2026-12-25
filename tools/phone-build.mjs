/* Optional static edition. Read the SDK from the pinned Git objects, so
 * neither local edits nor an install step become part of the browser build. */
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';

const [sdk, three, out] = process.argv.slice(2);
if (!sdk || !out) throw new Error('Usage: node tools/phone-build.mjs SDK_CHECKOUT THREE_DIRECTORY NEW_DIRECTORY');
const revision = 'ae799eefe9eb24729b8b618383e7f55287abbe8f'; // v0.40.2
const git = (...args) => execFileSync('git', ['--no-replace-objects', '-C', sdk, ...args]);
if (git('rev-parse', 'HEAD').toString().trim() !== revision) {
  throw new Error('Expected Controller+ SDK v0.40.2 at ' + revision);
}

// Keep even the first visit local in this edition. These are the exact
// jsDelivr bytes for the import map's Three.js r170 and its MIT notice.
const files = {
  'three.module.js': 'ce1fa418de16a19495a9f72495580e3015d7745c296d3ce0485897f902ddedfb',
  LICENSE: '4c40a1ef62450b857c3b2aaf294936304cd552d965fbcd9d32d4c5bcf4ba4454',
};
mkdirSync(out);
mkdirSync(join(out, 'three'));
for (const [name, digest] of Object.entries(files)) {
  const bytes = readFileSync(join(three, name));
  if (createHash('sha256').update(bytes).digest('hex') !== digest) {
    throw new Error('Expected Three.js r170 ' + name);
  }
  writeFileSync(join(out, 'three', name), bytes);
}
cpSync('src', join(out, 'src'), { recursive: true });
cpSync('LICENSE', join(out, 'LICENSE'));
mkdirSync(join(out, 'sdk', 'src'), { recursive: true });
const modules = git('ls-tree', '-r', '--name-only', revision, 'src').toString().split('\n');
for (const path of ['LICENSE.md', ...modules.filter(f => /^src\/[\w-]+\.mjs$/.test(f))]) {
  writeFileSync(join(out, 'sdk', path), git('show', revision + ':' + path));
}
const html = readFileSync('index.html', 'utf8')
  .replace('https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.js', './three/three.module.js')
  .replace('</head>', '<link id="phone-controls" rel="stylesheet" href="./src/phone/panel.css">\n</head>');
writeFileSync(join(out, 'index.html'), html);
