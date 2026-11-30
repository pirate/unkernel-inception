// SPDX-License-Identifier: MIT
(() => {
  const query = new URLSearchParams(location.search);
  const level = Number(query.get('level')) || 1;
  const depth = Number(query.get('depth')) || 3;
  const memory = Number(query.get('mem')) || 4096;
  const row = { level, memory, status: 'Booting', bootMs: null, detail: '' };
  let descendants = [], vm, terminal, launched = false;
  // Keep diagnostics in the guest for its parent to read, without adding any
  // wrapper UI or an iframe outside the actual Linux desktop.
  const publish = () => fetch('/status', { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify([row, ...descendants]),
  }).catch(() => {});
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const quote = value => "'" + String(value).replaceAll("'", "'\\''") + "'";
  async function main() {
    publish();
    while (!window.KW?.ready) {
      const fatal = window.KW?.errors?.find(error => error.fatal);
      if (fatal) throw Error(fatal.message);
      await sleep(250);
    }
    vm = await window.KW.ready();
    const ready = await vm.exec('/bin/sh', ['-c', 'test -x /usr/bin/chromium && test -r /opt/unkernel/server.py'], { timeout: 300000 });
    if (ready.exitCode !== 0) throw Error('The Debian image did not start with Chromium installed');
    row.bootMs = performance.now();
    row.memory = vm.memoryMiB;
    row.status = 'Linux booted';
    publish();
    if (level >= depth) { row.status = 'Depth reached'; publish(); return; }
    const nextMemory = Math.max(256, Math.floor(row.memory * Number(query.get('ratio') || 50) / 100 / 64) * 64);
    // The guest has IPv4 loopback but no IPv6 sockets. An explicit IPv4 URL
    // avoids Chromium trying ::1 and logging a failed socket for every asset.
    const next = new URL('http://127.0.0.1:8080/');
    for (const key of ['depth', 'ratio', 'cpus']) next.searchParams.set(key, query.get(key));
    next.searchParams.set('level', String(level + 1));
    next.searchParams.set('mem', String(nextMemory));
    // This server serves /dev/wda directly; no copy of the image is put inside
    // itself. Loopback remains available with Unkernel's network device disabled.
    const script = [
      'sudo -n /usr/bin/python3 /opt/unkernel/server.py > /tmp/unkernel-http.log 2>&1 &',
      'exec dbus-run-session -- chromium --start-maximized --no-first-run --no-default-browser-check --disable-background-networking --disable-component-update --disable-sync --disable-dev-shm-usage --password-store=basic --window-size=1100,800 ' + quote(next.href),
    ].join('\n');
    row.status = 'Starting Chromium'; publish();
    terminal = await window.KW.windows.open({ name: 'Chromium', file: '/bin/sh', args: ['-lc', script] });
    launched = true;
    // Poll sequentially: nested emulation can take minutes, and overlapping exec
    // requests would turn monitoring itself into a growing workload.
    while (launched) {
      await sleep(5000);
      let state;
      try {
        state = await vm.exec('/bin/sh', ['-c', 'cat /tmp/unkernel-status.json 2>/dev/null || echo "[]"'], { timeout: 30000 });
        row.detail = '';
      } catch (error) {
        // A slow telemetry request is not proof that the emulated browser died.
        // Keep retrying sequentially while the user can stop the outer context.
        row.detail = 'Waiting for guest response';
        publish();
        continue;
      }
      try { descendants = JSON.parse(state.stdout); } catch {}
      const windows = window.KW.wayland?.windows() ?? [];
      if (descendants.length) row.status = 'Chromium running';
      else if (windows.length) row.status = 'Chromium opened';
      const info = window.KW.windows.list().find(item => item.n === terminal.n);
      if (info?.state === 'ended' && !windows.length) {
        row.status = 'Chromium exited';
        row.detail = window.KW.windows.text(terminal.n).split('\n').filter(Boolean).slice(-4).join('\n');
        launched = false;
      }
      publish();
    }
  }
  main().catch(error => { row.status = 'Failed'; row.detail = error.message; publish(); });
})();
