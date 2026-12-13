import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { arch, env, platform } from 'node:process';
import { resolve, join } from 'node:path';
import { createHash } from 'node:crypto';

if (platform !== 'win32') throw new Error('Windows package requires a Windows build.');
const version = JSON.parse(readFileSync('package.json', 'utf8')).version;
const artifacts = resolve(env.CARGO_TARGET_DIR || 'src-tauri/target', 'release');
const name = 'GhostDisplay-' + version + '-windows-' + arch;
const out = resolve('release', name);
const zip = out + '.zip';
mkdirSync(out, { recursive: true });

const files = ['GhostDisplay.exe', 'README.md'];
copyFileSync(join(artifacts, 'datacard.exe'), join(out, files[0]));
copyFileSync('README.md', join(out, 'README.md'));
const loader = 'WebView2Loader.dll';
if (existsSync(join(artifacts, loader))) {
  copyFileSync(join(artifacts, loader), join(out, loader));
  files.push(loader);
} else if (execFileSync('rustc', ['-vV'], { encoding: 'utf8' }).includes('windows-gnu')) {
  throw new Error('Missing WebView2Loader.dll in ' + artifacts);
}
execFileSync('tar.exe', ['-a', '-cf', zip, '-C', out, ...files]);
const digest = createHash('sha256').update(readFileSync(zip)).digest('hex');
writeFileSync(zip + '.sha256', digest + '  ' + name + '.zip\n');
console.log('Windows ZIP', zip, '\nSHA-256', digest);
