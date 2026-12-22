// Native modal dialogs disable their owner. Keep them part of the room.
export const roomUnfocused = room => !room.isFocused() && room.isEnabled();

// Keep only the latest intent. Requests from a superseded SSE owner cannot
// acknowledge a new owner's state, even when both windows look the same.
export function presenceSync(report) {
  let owner, desired='away', sent, running=false, retry, failures=0, restored=false;
  const delays=[1000,2000,5000,10000];
  async function flush() {
    if (!owner || running || sent===desired) return;
    running=true;
    const state=desired, composerId=owner;
    try {
      await report({composerId,state,restored});
      if (composerId===owner) {
        sent=state;
        failures=0;
        restored=false;
      }
    } catch {
      if (composerId===owner) {
        // A timed-out write may already have committed, so resend even
        // if the latest intent has returned to the last acknowledged state.
        sent=undefined;
        if (desired===state) retry=setTimeout(()=>{
          retry=undefined;
          void flush();
        },delays[Math.min(failures++,delays.length-1)]);
      }
    } finally {
      running=false;
      if (!retry && owner && desired!==sent) void flush();
    }
  }
  function reset() {
    clearTimeout(retry);
    retry=undefined;
    failures=0;
    void flush();
  }
  return {
    connect(id) {
      if (id===owner) return;
      if (owner) restored=sent===desired;
      owner=id;
      sent=undefined;
      reset();
    },
    set(state) {
      if (desired===state) return;
      desired=state;
      restored=false;
      reset();
    },
  };
}

export function desktopPresence(report, powerMonitor, petState) {
  let window, visible=false, locked=powerMonitor.getSystemIdleState(60)==='locked', asleep=false;
  const sync=presenceSync(report);
  const onScreen = () => window && !window.isDestroyed() && window.isVisible() && !window.isMinimized() && visible && !locked && !asleep;
  function updatePresence() {
    if (!window || window.isDestroyed() || locked || asleep) return sync.set('away');
    if (window.isVisible() && !window.isMinimized() && !roomUnfocused(window)) return sync.set('here');
    // Keep the previous state during the short room-to-pet handoff.
    const state=petState();
    if (state!=='starting') sync.set(state);
  }
  // A tray close shortens this absence's deadline, including when already minimized.
  let grace = 60_000;
  let hiddenAt, sleepTimer, lastMode;
  // Keep the hidden Chromium compositor responsive during the grace period
  // without drawing the room or changing page visibility. Never queue requests
  // behind a slow frame.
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
    const page = window.webContents, hidden = !onScreen(), now = Date.now();
    if (hidden) hiddenAt ??= now;
    const elapsed = now - (hiddenAt ?? now);
    const paused = hidden && (locked || asleep || elapsed >= grace);
    const mode = paused ? 'paused' : hidden ? 'background' : 'visible';
    if (mode !== lastMode) {
      lastMode = mode;
      clearInterval(frames);
      if (mode === 'background') frames = setInterval(present, 100);
      page.send('room:visibility', { mode, long: elapsed >= grace, awayMs: elapsed });
    }
    if (!hidden) { hiddenAt = undefined; grace = 60_000; }
    else if (!paused) sleepTimer = setTimeout(room, grace - elapsed);
  }

  function update() {
    room();
    updatePresence();
  }

  powerMonitor.on('lock-screen', () => { locked = true; update(); });
  powerMonitor.on('unlock-screen', () => { locked = false; update(); });
  powerMonitor.on('suspend', () => { asleep = true; update(); });
  powerMonitor.on('resume', () => { asleep = false; update(); });

  return {
    bind(next) {
      window = next;
      for (const name of ['minimize', 'restore', 'show', 'hide', 'focus', 'blur']) window.on(name, update);
      window.webContents.on('did-finish-load', () => { lastMode = undefined; update(); });
    },
    toTray() { grace = 10_000; update(); },
    /** The page's document.visibilityState, through the preload bridge. */
    visible(value) { visible = !!value; update(); },
    // A request started before the renderer covered the scene may still
    // contain the room. Submit the cover after that request finishes.
    async parked() {
      await pending;
      if (lastMode === 'paused') present();
    },
    updatePresence,
    connect:sync.connect,
    close() { sync.connect(undefined); clearTimeout(sleepTimer); clearInterval(frames); window = undefined; },
  };
}
