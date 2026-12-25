// Menu: a list that redraws only the rows that changed, so the focus, the
// scroll position and what is being clicked survive an update.

/** The `data-act` of the focused control inside `node`, or null. */
function focusedAct(node) {
  const el = document.activeElement;
  return el && el !== node && node.contains(el) ? el.dataset.act || '' : null;
}
/** Focuses the control with this `data-act` in `node`, or its first one. */
function focusAct(node, act) {
  const el = (act && node.querySelector(`[data-act="${act}"]`)) || node.querySelector('button, a, input');
  if (el) el.focus();
}

/**
 * Returns `show(items)`, which makes `box` show these rows in this order.
 * An item is plain data with a `key` of its own: a row is drawn again
 * (`draw(item)` gives its element) only when its item changed. When the
 * focused row goes away, the row that takes its place gets the focus.
 */
export function keyedList(box, draw) {
  let shown = new Map();
  return (items) => {
    const keys = new Set(items.map((i) => i.key));
    let lost = null;
    [...shown].forEach(([key, { node }], index) => {
      if (keys.has(key)) return;
      const act = focusedAct(node);
      if (act !== null) lost = { act, index };
      node.remove();
    });
    const next = new Map();
    let at = box.firstElementChild;
    for (const item of items) {
      const text = JSON.stringify(item);
      const old = shown.get(item.key);
      let node = old && old.node;
      if (!old || old.text !== text) {
        node = draw(item);
        if (old) {
          const act = focusedAct(old.node);
          if (at === old.node) at = node;
          old.node.replaceWith(node);
          if (act !== null) focusAct(node, act);
        }
      }
      next.set(item.key, { text, node });
      if (node === at) at = at.nextElementSibling;
      else box.insertBefore(node, at);
    }
    shown = next;
    if (lost && next.size) focusAct([...next.values()][Math.min(lost.index, next.size - 1)].node, lost.act);
  };
}

/** `draw`, run once for all the changes that come before the next frame. */
export function onceAFrame(draw) {
  let asked = false;
  return () => {
    if (asked) return;
    asked = true;
    requestAnimationFrame(() => {
      asked = false;
      draw();
    });
  };
}
