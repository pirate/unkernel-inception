// SPDX-License-Identifier: MIT
const $ = id => document.getElementById(id);
const query = new URLSearchParams(location.search);
const bounded = (value, min, max, fallback) => Number.isFinite(+value) && value !== null ? Math.max(min, Math.min(max, Math.floor(+value))) : fallback;
const level = bounded(query.get('level'), 1, 32, 1);
let frame, startTime = 0, rows = [], running = false;
if (level > 1) {
  document.body.classList.add('nested');
  $('level').textContent = `LINUX LEVEL ${level - 1} / CHROMIUM`;
}
for (const [id, min, max, fallback] of [['depth', 1, 32, 3], ['memory', 256, 4096, 4096], ['ratio', 10, 100, 50], ['cpus', 1, 8, 2]]) {
  if (query.has(id)) $(id).value = bounded(query.get(id), min, max, fallback);
}
function allocation() {
  let memory = +$('memory').value;
  const plan = [];
  for (let i = level; i <= +$('depth').value; i++) {
    plan.push(memory);
    memory = Math.max(256, Math.floor(memory * +$('ratio').value / 100 / 64) * 64);
  }
  $('allocation').textContent = `${plan.slice(0, 5).join(' / ')}${plan.length > 5 ? ' / …' : ''} MiB`;
}
function render() {
  $('results').replaceChildren(...rows.map(row => {
    const card = document.createElement('article');
    const title = document.createElement('strong');
    title.textContent = `Linux ${row.level}`;
    const status = document.createElement('div');
    status.textContent = row.status;
    const detail = document.createElement('small');
    detail.textContent = `${row.memory} MiB${row.bootMs ? ` · boot ${(row.bootMs / 1000).toFixed(1)}s` : ''}${row.detail ? '\n' + row.detail : ''}`;
    card.append(title, status, detail);
    return card;
  }));
  $('deepest').textContent = Math.max(0, ...rows.filter(r => r.bootMs).map(r => r.level));
  if (level > 1) fetch('/status', { method: 'POST', body: JSON.stringify(rows), headers: { 'Content-Type': 'application/json' } }).catch(() => {});
}
function start() {
  if (running || !$('controls').reportValidity()) return;
  running = true;
  startTime = performance.now();
  rows = [];
  $('start').disabled = true;
  $('stop').disabled = false;
  for (const field of document.querySelectorAll('input, select')) field.disabled = true;
  const params = new URLSearchParams({ level, depth: $('depth').value, memory: $('memory').value, ratio: $('ratio').value, cpus: $('cpus').value,
    mem: $('memory').value, distro: 'debian', net: '0', routes: '0', data: '0', worker: '1', jit: '1', gl: '1', vk: '0', sound: '0', autosuspend: '0', askleave: '0' });
  frame = document.createElement('iframe');
  frame.title = `Unkernel Linux level ${level}`;
  frame.allow = 'cross-origin-isolated; fullscreen';
  frame.src = '/desktop.html?' + params;
  $('screen').replaceChildren(frame);
  $('status').textContent = `Booting Linux ${level}`;
  render();
}
$('controls').addEventListener('submit', event => { event.preventDefault(); start(); });
$('controls').addEventListener('input', allocation);
$('stop').addEventListener('click', () => {
  // Removing the root browsing context terminates its workers and the entire
  // emulated descendant tree even if a guest has stopped answering commands.
  frame?.remove();
  frame = null;
  running = false;
  $('status').textContent = 'Stopped';
  $('start').disabled = false;
  $('stop').disabled = true;
  for (const field of document.querySelectorAll('input, select')) field.disabled = false;
  const empty = document.createElement('div');
  empty.className = 'empty';
  empty.textContent = 'Stopped. Start again to boot a fresh image.';
  $('screen').replaceChildren(empty);
});
addEventListener('message', event => {
  if (event.origin !== location.origin || event.source !== frame?.contentWindow || event.data?.type !== 'unkernel-status') return;
  rows = event.data.rows;
  $('status').textContent = rows.at(-1)?.status ?? 'Running';
  render();
});
$('fullscreen').addEventListener('click', async () => {
  try { if (document.fullscreenElement) await document.exitFullscreen(); else await document.documentElement.requestFullscreen(); }
  catch (error) { $('status').textContent = error.message; }
});
$('download').addEventListener('click', () => {
  const url = URL.createObjectURL(new Blob([JSON.stringify({ date: new Date().toISOString(), userAgent: navigator.userAgent, elapsedMs: startTime ? performance.now() - startTime : 0, rows }, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a'); link.href = url; link.download = 'unkernel-results.json'; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});
setInterval(() => {
  if (!running) return;
  const seconds = Math.floor((performance.now() - startTime) / 1000);
  $('elapsed').textContent = `${Math.floor(seconds / 60).toString().padStart(2, '0')}:${(seconds % 60).toString().padStart(2, '0')}`;
}, 1000);
allocation();
if (query.get('autostart') === '1') start();
