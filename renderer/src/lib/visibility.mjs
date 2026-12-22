// Start UI-only work on mount or resume. A hidden window needs no timers
// or file subscriptions, but its conversation stream must keep running.
export function whileVisible(start) {
  let stop;
  function sync() {
    if (document.hidden) {
      stop?.();
      stop = undefined;
    } else if (!stop) {
      stop = start();
    }
  }
  document.addEventListener("visibilitychange", sync);
  sync();
  return () => {
    document.removeEventListener("visibilitychange", sync);
    stop?.();
  };
}

export function pollWhileVisible(refresh, interval) {
  let due = 0;
  let pending = false;
  return whileVisible(() => {
    let timer;
    async function tick() {
      due = Date.now() + interval;
      timer = setTimeout(tick, interval);
      if (pending) return;
      pending = true;
      try {
        await refresh();
      } finally {
        pending = false;
      }
    }
    const remaining = due - Date.now();
    if (remaining > 0) timer = setTimeout(tick, remaining);
    else tick();
    return () => clearTimeout(timer);
  });
}
