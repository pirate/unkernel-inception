// SPDX-License-Identifier: MIT
(() => {
  const query = new URLSearchParams(location.search);
  const level = Number(query.get('level')) || 1;
  const depth = Number(query.get('depth')) || 3;
  const memory = Number(query.get('mem')) || 4096;
  const row = { level, memory, status: 'Booting', bootMs: null, detail: '' };
  let descendants = [], vm, terminal, launched = false, terminalHidden = false;
  // Keep diagnostics in the guest for its parent to read, without adding any
  // wrapper UI or an iframe outside the actual Linux desktop.
  const publish = () => {
    window.unkernelStatus = [row, ...descendants];
    if (level === 1) return;
    return fetch('/status', { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify([row, ...descendants]),
    }).catch(() => {});
  };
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
    for (const key of ['depth', 'ratio', 'debug']) {
      if (query.has(key)) next.searchParams.set(key, query.get(key));
    }
    next.searchParams.set('level', String(level + 1));
    next.searchParams.set('mem', String(nextMemory));
    // Emulated SMP spins while competing for the same parent CPU. One CPU and
    // software compositing avoid multiplying that cost through nested GL bridges.
    next.searchParams.set('cpus', '1');
    next.searchParams.set('gl', '0');
    // This server serves /dev/wda directly; no copy of the image is put inside
    // itself. Loopback remains available with Unkernel's network device disabled.
    // Compile guest WebAssembly directly to optimized code: baseline code is
    // quick to compile, but its extra instructions are paid at every VM level.
    const script = [
      'sudo -n /usr/bin/python3 /opt/unkernel/server.py > /tmp/unkernel-http.log 2>&1 &',
      'exec dbus-run-session -- chromium --start-maximized --no-first-run --no-default-browser-check --disable-background-networking --disable-component-update --disable-sync --disable-background-timer-throttling --disable-renderer-backgrounding --js-flags=--no-liftoff --disable-dev-shm-usage --password-store=basic --disable-features=OptimizationGuideOnDeviceModel,MediaRouter --window-size=1100,800 ' + (level > 1 ? '--disable-gpu ' : '') + (query.get('debug') === '1' ? '--remote-debugging-port=9222 ' : '') + quote(next.href),
    ].join('\n');
    row.status = 'Starting Chromium'; publish();
    terminal = await window.KW.windows.open({ name: 'Chromium', file: '/bin/sh', args: ['-lc', script] });
    launched = true;
    // Poll sequentially: nested emulation can take minutes, and overlapping exec
    // requests would turn monitoring itself into a growing workload.
    while (launched) {
      await sleep(level > 1 ? 15000 : 5000);
      let state;
      try {
        state = await vm.exec('/bin/sh', ['-c', 'cat /tmp/unkernel-status.json 2>/dev/null || echo "[]"'], { timeout: 30000 });
        row.detail = '';
        if (query.get('debug') === '1') {
          const diagnostics = await vm.exec('/bin/sh', ['-c', 'ps -eo pid,stat,pcpu,rss,args | grep -E "chromium|python"; dmesg | tail -8'], { timeout: 30000 });
          row.processes = diagnostics.stdout;
          row.terminal = window.KW.windows.text(terminal.n).slice(-6000);
        }
      } catch (error) {
        // A slow telemetry request is not proof that the emulated browser died.
        // Keep retrying sequentially while the user can stop the outer context.
        row.detail = 'Waiting for guest response';
        publish();
        continue;
      }
      try { descendants = JSON.parse(state.stdout); } catch {}
      const windows = window.KW.wayland?.windows() ?? [];
      // Keep launch output available in the dock, but clear it from behind the
      // browser once there is a real Wayland window to interact with.
      if (windows.length && !terminalHidden) {
        window.KW.wm.minimize(terminal.window);
        for (const client of windows) {
          // Ask the compositor to resize the real client; clipping its canvas
          // alone leaves browser controls outside narrow host viewports.
          window.KW.wm.maximize(`wl-${client.key}`, true);
        }
        terminalHidden = true;
      }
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
