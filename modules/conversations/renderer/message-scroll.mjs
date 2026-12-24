// Observe geometry only. A new item may not change the height, and the
// composer can resize the viewport without changing any messages.
export function followMessageTail(viewport, content, pause) {
  const observer = new ResizeObserver(() => {
    const bottom = viewport.scrollHeight - viewport.clientHeight;
    if (bottom - viewport.scrollTop <= 1) return;

    // Leave the native selection and drag-to-scroll in control. Resume via
    // the existing scroll-to-bottom button or by scrolling back to the end.
    const selection = viewport.ownerDocument.getSelection();
    // The first resize can land between mouse-down and the first selected
    // character, when the selection is still a caret.
    if (selection && (content.contains(selection.anchorNode) || content.contains(selection.focusNode))
      && (!selection.isCollapsed || content.matches(":active"))) {
      pause();
      return;
    }
    viewport.scrollTop = bottom;
  });
  observer.observe(content);
  observer.observe(viewport);
  return () => observer.disconnect();
}
