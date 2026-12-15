import { powerMonitor } from 'electron';

// Presence and rendering use the same window signals but different clocks.
// A state is reported once it has held for the debounce delay; closing
// the window and system sleep are reported at once, since nothing runs afterwards.
export function desktopPresence(report, delay = 5000) {
  let window, visible = false, locked = false, asleep = false, sent, timer;
  const current = () => window && !window.isDestroyed() && window.isVisible() && !window.isMinimized() && visible && !locked && !asleep ? 'here' : 'away';
  const grace = 60_000;
  let hiddenAt, sleepTimer, lastMode;
  // A hidden Chromium window can stop compositing even though WebGL still
  // draws. Request a swap without reading back the whole room or changing
  // page visibility. Never queue requests behind a slow frame.
  let frames, pending;
  function present() {
    // A reload hides the old document before the new page has a surface.
    if (!window || window.isDestroyed() || pending || window.webContents.isLoadingMainFrame()) return;
    pending = window.webContents.capturePage({ x: 0, y: 0, width: 1, height: 1 }, { stayHidden: true })
      .catch(error => { if (window && !window.isDestroyed()) console.warn('窗口合成失败', error.message); })
      .finally(() => { pending = undefined; });
  }
  function room() {
    clearTimeout(sleepTimer);
    if (!window || window.isDestroyed()) return;
    const page = window.webContents, hidden = current() === 'away', now = Date.now();
    if (hidden) hiddenAt ??= now;
    const elapsed = now - (hiddenAt ?? now);
    const paused = hidden && (locked || asleep || elapsed >= grace);
    const mode = paused ? 'paused' : hidden ? 'background' : 'visible';
    if (mode !== lastMode) {
      lastMode = mode;
      clearInterval(frames);
      if (mode === 'background') frames = setInterval(present, 1000 / 60);
      page.send('room:visibility', { mode, long: elapsed >= grace, awayMs: elapsed });
    }
    if (!hidden) hiddenAt = undefined;
    else if (!paused) sleepTimer = setTimeout(room, grace - elapsed);
  }

  function send(state, restored = false) {
    clearTimeout(timer);
    if (!restored && state === sent) return Promise.resolve();
    sent = state;
    return report(state, restored).catch(() => {
      // The backend may be restarting; try again with whatever holds then.
      sent = undefined;
      timer = setTimeout(update, delay);
    });
  }
  function update() {
    room();
    clearTimeout(timer);
    const state = current();
    if (state === sent) return;
    timer = setTimeout(() => { if (current() === state) void send(state); }, delay);
  }

  powerMonitor.on('lock-screen', () => { locked = true; update(); });
  powerMonitor.on('unlock-screen', () => { locked = false; update(); });
  powerMonitor.on('suspend', () => { asleep = true; room(); void send('away'); });
  powerMonitor.on('resume', () => { asleep = false; update(); });

  return {
    bind(next) {
      window = next;
      for (const name of ['minimize', 'restore', 'show', 'hide']) window.on(name, update);
      window.webContents.on('did-finish-load', () => { lastMode = undefined; update(); });
    },
    /** The page's document.visibilityState, through the preload bridge. */
    visible(value) { visible = !!value; update(); },
    // A request started before the renderer covered the scene may still
    // contain the room. Submit the cover after that request finishes.
    async parked() {
      await pending;
      if (lastMode === 'paused') present();
    },
    // A pending real change still has to pass the normal debounce.
    reconnect() { if (sent && current() === sent) void send(sent, true); },
    /** The window is closing: report away before the app quits. */
    async close() { clearTimeout(sleepTimer); clearInterval(frames); window = undefined; await send('away'); },
  };
}
