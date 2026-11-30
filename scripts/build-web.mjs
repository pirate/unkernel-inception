// SPDX-License-Identifier: MIT
import { execFileSync } from 'node:child_process';
import { cp, mkdir, readFile, writeFile, access, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const source = path.join(root, 'build/unkernel');
const commit = '6234100fc940f67529166b380b25f4aa2c2ca3d4';
const release = 'v0.3.0-261129-61519ce';
const base = `https://github.com/pithings/unkernel/releases/download/${release}/`;
const run = (cmd, args, cwd = root) => execFileSync(cmd, args, { cwd, stdio: 'inherit' });
await mkdir(path.join(root, 'build'), { recursive: true });
try { await access(path.join(source, '.git')); } catch {
  run('git', ['clone', 'https://github.com/pithings/unkernel.git', source]);
  run('git', ['checkout', commit], source);
}
if (execFileSync('git', ['rev-parse', 'HEAD'], { cwd: source, encoding: 'utf8' }).trim() !== commit) throw Error('Unexpected Unkernel source revision');

// Keep the upstream desktop and compositor together. Only asset resolution changes:
// localhost inside each guest must load that guest's copy, never an external mirror.
let vite = execFileSync('git', ['show', 'HEAD:web/vite.config.ts'], { cwd: source, encoding: 'utf8' });
vite = vite.replace('`new URL(${JSON.stringify(u)})`', '`new URL(${JSON.stringify("./kernel/" + new URL(u).pathname.split("/").pop())}, globalThis.location.href)`');
vite = vite.replace('const distros = images.map(({ name, url, size, imageId }) => ({ name, url, size, ...(imageId ? { imageId } : {}) }));',
  'const distros = [{ name: "debian", url: "./debian.erofs", size: 0 }];');
vite = vite.replace('export default defineConfig({', 'export default defineConfig({ base: "./",');
await writeFile(path.join(source, 'web/vite.config.ts'), vite);
let desktop = execFileSync('git', ['show', 'HEAD:web/src/desktop.ts'], { cwd: source, encoding: 'utf8' });
desktop = desktop.replace('DEFAULT_PREFS: Prefs = { wallpaper: { kind: "random" }', 'DEFAULT_PREFS: Prefs = { wallpaper: { kind: "default" }')
  .replace('let wallpaper: Wallpaper = { kind: "random" };', 'let wallpaper: Wallpaper = { kind: "default" };');
await writeFile(path.join(source, 'web/src/desktop.ts'), desktop);
// Parsing the desktop bundle under emulation is much slower than on the host.
// Preserve host watchdogs while allowing nested browsers time to reach boot.
for (const [file, before, after] of [
  ['web/index.html', '}, 8000);', '}, Number(new URLSearchParams(location.search).get("level")) > 1 ? 600000 : 8000);'],
  ['web/src/main.tsx', '}, 20000);', '}, Number(new URLSearchParams(location.search).get("level")) > 1 ? 600000 : 20000);'],
]) {
  const original = execFileSync('git', ['show', `HEAD:${file}`], { cwd: source, encoding: 'utf8' });
  if (!original.includes(before)) throw Error(`Upstream watchdog changed: ${file}`);
  await writeFile(path.join(source, file), original.replace(before, after));
}
// A rebuilt EROFS image has no upstream distro header or prefetch hints.
// Stream it once: nested Chromium otherwise pays emulated HTTP overhead for
// hundreds of small random reads while loading its executable and libraries.
let block = execFileSync('git', ['show', 'HEAD:js/core/block.ts'], { cwd: source, encoding: 'utf8' });
const httpOptions = 'strict = false, prefetch, background, log }: HttpBaseOptions = {})';
if (!block.includes(httpOptions)) throw Error('Upstream HTTP disk options changed');
block = block.replace(httpOptions, 'strict = false, prefetch = Number.MAX_SAFE_INTEGER, background, log }: HttpBaseOptions = {})');
await writeFile(path.join(source, 'js/core/block.ts'), block);
// Keep the preview worker under the project path, and preserve the isolation worker.
let sw = execFileSync('git', ['show', 'HEAD:web/src/sw.ts'], { cwd: source, encoding: 'utf8' });
sw = sw.replace('const SW_URL = "/vm-sw.js";', 'const SW_URL = new URL("./vm-sw.js", location.href).href;')
  .replace('const SCOPE = "/vm/";', 'const SCOPE = new URL("./vm/", location.href).pathname;')
  .replace('if (old && new URL(old.scope).pathname === "/")', 'if (old && old.active?.scriptURL.endsWith("/vm-sw.js") && new URL(old.scope).pathname === "/")');
await writeFile(path.join(source, 'web/src/sw.ts'), sw);
try { await access(path.join(source, 'web/node_modules/vite')); } catch {
  run('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund'], path.join(source, 'web'));
}
execFileSync('npm', ['run', 'build'], { cwd: path.join(source, 'web'), stdio: 'inherit', env: { ...process.env, KW_KERNEL_RELEASE: release, KW_LOCAL: '0' } });
await mkdir(path.join(root, 'dist/kernel'), { recursive: true });
await cp(path.join(source, 'web/.output/public'), path.join(root, 'dist'), { recursive: true });
// Render Nitro's static template once so the guest needs only a tiny HTTP server.
const { default: render } = await import(path.join(source, 'web/.output/server/_chunks/renderer-template.mjs'));
const html = render({ req: new Request('http://localhost/') }).body
  .replace('<head>', '<head><script src="./coi-serviceworker.js"></script><script src="./defaults.js"></script>')
  .replaceAll('href="/', 'href="./')
  .replace('</head>', '<script src="./bridge.js" defer></script></head>');
await writeFile(path.join(root, 'dist/index.html'), html);
// Remove the previous wrapper assets from existing builds as well as new ones.
for (const file of ['desktop.html', 'app.js', 'style.css']) await rm(path.join(root, 'dist', file), { force: true });
await cp(path.join(root, 'public'), path.join(root, 'dist'), { recursive: true });
const manifest = await (await fetch(base + 'page.json')).json();
await writeFile(path.join(root, 'build/page.json'), JSON.stringify(manifest, null, 2));
for (const entry of [manifest.kernel.gz, manifest.kernelSmp.gz, ...manifest.gl, manifest.vk.gz]) {
  const dest = path.join(root, 'dist/kernel', entry.file);
  let bytes;
  try { bytes = await readFile(dest); } catch {}
  if (!bytes || createHash('sha256').update(bytes).digest('hex') !== entry.sha256) {
    const response = await fetch(base + entry.file);
    if (!response.ok) throw Error(`${entry.file}: HTTP ${response.status}`);
    bytes = Buffer.from(await response.arrayBuffer());
    if (createHash('sha256').update(bytes).digest('hex') !== entry.sha256) throw Error(`${entry.file}: SHA-256 mismatch`);
    await writeFile(dest, bytes);
  }
}
await writeFile(path.join(root, 'dist/build.json'), JSON.stringify({ commit, release }));
