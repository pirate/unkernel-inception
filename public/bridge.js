// SPDX-License-Identifier: MIT
(() => {
  const query = new URLSearchParams(location.search);
  const level = Number(query.get('level')) || 1;
  const depth = Number(query.get('depth')) || 3;
  const row = { level, memory: Number(query.get('mem')) || 4096, status: 'Booting', bootMs: null, detail: '' };
  let descendants = [], vm;
  const mapped = new Set();
  // Diagnostics stay in the guest for its parent to read. The page itself is
  // the Linux desktop, including at the outermost level.
  const publish = () => {
    window.unkernelStatus = [row, ...descendants];
    if (level === 1) return;
    return fetch('/status', { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(window.unkernelStatus),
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
    // The guest has IPv4 loopback but no IPv6 sockets. Use IPv4 explicitly so
    // every asset request avoids a failed connection to ::1.
    const next = new URL('http://127.0.0.1:8080/');
    for (const key of ['depth', 'ratio', 'debug']) {
      if (query.has(key)) next.searchParams.set(key, query.get(key));
    }
    next.searchParams.set('level', String(level + 1));
    next.searchParams.set('mem', String(nextMemory));
    // Avoid multiplying CPU synchronization and graphics translation through
    // each emulation layer. The outer browser still uses guest GL.
    next.searchParams.set('cpus', '1');
    next.searchParams.set('gl', '0');
    const flags = [
      '--start-maximized', '--no-first-run', '--no-default-browser-check',
      '--disable-background-networking', '--disable-component-update', '--disable-sync',
      '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
      '--disable-dev-shm-usage', '--password-store=basic',
      '--disable-features=OptimizationGuideOnDeviceModel,MediaRouter', '--window-size=1100,800',
    ];
    // Chromium's children kill themselves if their browser connection takes
    // more than 15 seconds. Nested emulation exceeds that during healthy startup;
    // allow ten minutes and prevent the GPU watchdog from killing slow draws.
    // Keep the normal process model and avoid another layer of GL translation.
    if (level > 1) flags.push('--disable-gpu', '--ipc-connection-timeout=600', '--disable-gpu-watchdog');
    if (query.get('debug') === '1') flags.push('--remote-debugging-port=9222');
    // The terminal UI's 10-second OPEN handshake expires under nested emulation.
    // Use the command API's explicit timeout and detach the long-lived processes
    // so closing the command channel leaves Chromium and the HTTP server running.
    // Serving /dev/wda avoids putting a copy of the disk inside itself.
    const script = [
      'rm -f /tmp/unkernel-status.json',
      'sudo -n setsid /usr/bin/python3 /opt/unkernel/server.py </dev/null >/tmp/unkernel-http.log 2>&1 &',
      `setsid dbus-run-session -- chromium ${flags.join(' ')} ${quote(next.href)} </dev/null >/tmp/unkernel-chromium.log 2>&1 &`,
      'echo $! >/tmp/unkernel-chromium.pid',
    ].join('\n');
    row.status = 'Starting Chromium'; publish();
    const started = await vm.exec('/bin/sh', ['-lc', script], { timeout: 300000 });
    if (started.exitCode !== 0) throw Error(started.stderr || 'Chromium launch failed');
    // Sequential monitoring keeps slow guests from accumulating more work than
    // they can finish. Check the actual process and its next-level page separately.
    while (true) {
      await sleep(level > 1 ? 15000 : 5000);
      const windows = window.KW.wayland?.windows() ?? [];
      for (const client of windows) {
        if (mapped.has(client.key)) continue;
        // Resize the real Wayland client; clipping its canvas leaves controls
        // outside narrow viewports such as the in-app browser panel.
        window.KW.wm.maximize(`wl-${client.key}`, true);
        mapped.add(client.key);
      }
      let state;
      try {
        state = await vm.exec('/bin/sh', ['-c', 'cat /tmp/unkernel-status.json 2>/dev/null || echo "[]"; kill -0 "$(cat /tmp/unkernel-chromium.pid)" 2>/dev/null'], { timeout: 30000 });
        row.detail = '';
      } catch {
        row.detail = 'Waiting for guest response'; publish(); continue;
      }
      try { descendants = JSON.parse(state.stdout); } catch {}
      if (state.exitCode !== 0) {
        row.status = 'Chromium exited';
        const log = await vm.exec('/usr/bin/tail', ['-n', '8', '/tmp/unkernel-chromium.log'], { timeout: 30000 });
        row.detail = log.stdout; publish(); return;
      }
      if (descendants.length) row.status = 'Chromium running';
      else if (windows.length) row.status = 'Chromium opened';
      publish();
    }
  }
  main().catch(error => { row.status = 'Failed'; row.detail = error.message; publish(); });
})();
