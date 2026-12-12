import { powerMonitor } from 'electron';

// Whether the user is here, from the app's own signals only: the window is on screen (page
// visibility covers minimized and fully covered windows on Windows), and the system is
// unlocked and awake. A state is reported once it has held for the debounce delay; closing
// the window and system sleep are reported at once, since nothing runs afterwards.
export function desktopPresence(report, delay = 5000) {
  let window, visible = false, locked = false, asleep = false, sent, timer;
  const current = () => window && !window.isDestroyed() && !window.isMinimized() && visible && !locked && !asleep ? 'here' : 'away';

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
    clearTimeout(timer);
    const state = current();
    if (state === sent) return;
    timer = setTimeout(() => { if (current() === state) void send(state); }, delay);
  }

  powerMonitor.on('lock-screen', () => { locked = true; update(); });
  powerMonitor.on('unlock-screen', () => { locked = false; update(); });
  powerMonitor.on('suspend', () => { asleep = true; void send('away'); });
  powerMonitor.on('resume', () => { asleep = false; update(); });

  return {
    bind(next) {
      window = next;
      for (const name of ['minimize', 'restore', 'show', 'hide']) window.on(name, update);
    },
    /** The page's document.visibilityState, through the preload bridge. */
    visible(value) { visible = !!value; update(); },
    // A pending real change still has to pass the normal debounce.
    reconnect() { if (sent && current() === sent) void send(sent, true); },
    /** The window is closing: report away before the app quits. */
    async close() { window = undefined; await send('away'); },
  };
}
