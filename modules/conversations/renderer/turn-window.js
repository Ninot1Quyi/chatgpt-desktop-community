import { createContext, useCallback, useLayoutEffect, useRef, useState } from "react";

export const RevealMessage = createContext(null);

// Track the first visible turn when replacing estimates above the viewport.
// The window can be thousands of rows long, so only inspect log(n) bounds.
function captureAnchor(root, slots) {
  const top = root.getBoundingClientRect().top;
  let low = 0;
  let high = slots.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (slots[mid].getBoundingClientRect().bottom <= top) low = mid + 1;
    else high = mid;
  }
  const slot = slots[low];
  return slot && { slot, top: slot.getBoundingClientRect().top, scroll: root.scrollTop };
}

export function useTurnWindow(viewport, content, turns, stickBottom, setStickBottom) {
  const enabled = turns.length > 12;
  const [mounted, setMounted] = useState(null);
  const heights = useRef(new Map());
  const jump = useRef(null);
  const anchor = useRef(null);
  const current = useRef(turns);
  useLayoutEffect(() => { current.current = turns; }, [turns]);
  const first = turns[0]?.id;
  const last = turns.at(-1)?.id;

  useLayoutEffect(() => {
    if (!enabled) {
      heights.current.clear();
      setMounted(null);
      return;
    }
    const root = viewport.current;
    const list = content.current;
    const doc = root.ownerDocument;
    const slots = list.querySelectorAll("[data-turn-slot]");
    const near = new Set();
    let deferred = false;
    let disposed = false;
    const update = () => {
      if (disposed) return;
      const selection = doc.getSelection();
      deferred = selection && !selection.isCollapsed
        && (list.contains(selection.anchorNode) || list.contains(selection.focusNode));
      // During a drag keep the whole selected range alive, including nodes
      // between the two endpoints. Release it as soon as selection clears.
      if (!jump.current) anchor.current = captureAnchor(root, slots);
      const keep = deferred;
      const next = new Set(near);
      const requested = jump.current?.id;
      if (requested) next.add(requested);
      setMounted((previous) => {
        if (keep) previous?.forEach((id) => next.add(id));
        return previous?.size === next.size && [...next].every((id) => previous.has(id)) ? previous : next;
      });
    };
    const onSelection = () => { if (deferred && doc.getSelection()?.isCollapsed) update(); };
    const observer = new IntersectionObserver((entries) => {
      for (const { target, isIntersecting, boundingClientRect } of entries) {
        const id = target.dataset.turnSlot;
        if (isIntersecting) near.add(id);
        else {
          near.delete(id);
          if (target.firstElementChild && boundingClientRect.height > 0) {
            heights.current.set(id, boundingClientRect.height);
          }
        }
      }
      update();
    }, { root, rootMargin: "100% 0%" });
    for (const slot of slots) observer.observe(slot);
    doc.addEventListener("selectionchange", onSelection);
    return () => {
      disposed = true;
      anchor.current = null;
      observer.disconnect();
      doc.removeEventListener("selectionchange", onSelection);
    };
  }, [enabled, first, last, turns.length, viewport, content]);

  // Search and the rail can target messages which have no DOM yet.
  const reveal = useCallback((itemId, visit) => {
    const rows = current.current;
    const index = rows.findIndex((entry) => entry.items?.some((item) => item.id === itemId));
    if (index < 0) return;
    setStickBottom(false);
    const id = String(rows[index].id);
    jump.current = { id, visit };
    setMounted((previous) => {
      const next = new Set(previous);
      for (const row of rows.slice(Math.max(0, index - 2), index + 3)) next.add(String(row.id));
      return next;
    });
    return () => { if (jump.current?.visit === visit) jump.current = null; };
  }, [setStickBottom]);

  useLayoutEffect(() => {
    const saved = anchor.current;
    anchor.current = null;
    if (!jump.current) {
      if (saved && !stickBottom && saved.slot.isConnected && viewport.current.scrollTop === saved.scroll) {
        viewport.current.scrollTop += saved.slot.getBoundingClientRect().top - saved.top;
      }
      return;
    }
    const { id, visit } = jump.current;
    jump.current = null;
    const slot = content.current.querySelector('[data-turn-slot="' + CSS.escape(id) + '"]');
    visit(enabled ? "instant" : "smooth", slot);
  }, [mounted, enabled, content, viewport, stickBottom]);

  return {
    reveal,
    heightFor(turn, index) {
      const id = String(turn.id);
      if (!enabled || mounted?.has(id) || ((stickBottom || !mounted) && index >= turns.length - 3)) return null;
      return heights.current.get(id) || 360;
    },
  };
}
