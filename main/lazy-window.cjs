// Keep the draft and renderer after first use. A second shortcut press while
// the first frame is loading cancels the pending reveal.
function createLazyWindow(create, show) {
  let window = null;
  let loading = false;
  let pendingShow = false;

  function hide() {
    pendingShow = false;
    if (window?.isVisible()) window.hide();
  }

  function toggle() {
    if (loading) {
      pendingShow = !pendingShow;
      return;
    }
    if (window) {
      if (window.isVisible()) hide();
      else show(window);
      return;
    }

    const next = create();
    window = next;
    loading = true;
    pendingShow = true;
    next.once("closed", () => {
      window = null;
      loading = false;
      pendingShow = false;
    });
    next.once("ready-to-show", () => {
      if (window !== next) return;
      loading = false;
      if (pendingShow) show(next);
      pendingShow = false;
    });
  }

  return { toggle, hide, current: () => window };
}

module.exports = { createLazyWindow };
