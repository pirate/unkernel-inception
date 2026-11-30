// SPDX-License-Identifier: MIT
// Apply before Unkernel reads its configuration so the page itself is the VM,
// including inside Chromium. Explicit URL options still control each run.
(() => {
  const url = new URL(location.href);
  const defaults = { level: '1', depth: '3', ratio: '50', mem: '4096', cpus: '2',
    distro: 'debian', net: '0', routes: '0', data: '0', worker: '1', jit: '1',
    gl: '1', vk: '0', sound: '0', autosuspend: '0', askleave: '0' };
  for (const [key, value] of Object.entries(defaults)) {
    if (!url.searchParams.has(key)) url.searchParams.set(key, value);
  }
  history.replaceState(null, '', url);
})();
