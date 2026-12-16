// "Hold ⌘ to see where each key jumps": shared by sheet-tabs-guarded, sheet-pane-guarded and
// sheet-side-guarded (each mod keeps its own copy; mods can't import from each other).
// sheet-tabs-guarded runs bin/cmdwatch and keeps shared("cmdhints.on") true while ⌘ is held.
import { div } from "gpui-kit";
import { agents, keys, shared, window } from "herdr";

export const HINTS_KEY = "cmdhints.on";

// True while the person holds ⌘ over this window.
export const hintsOn = () => shared(HINTS_KEY) === true && window()?.active !== false;

const SYMBOLS = { ctrl: "⌃", alt: "⌥", shift: "⇧", cmd: "⌘", fn: "fn" };
const NAMES = { enter: "↩", escape: "Esc", left: "←", right: "→", up: "↑", down: "↓", space: "Space", tab: "⇥", backspace: "⌫" };

// "cmd-alt-1" -> "⌥⌘1", in the order macOS menus use.
export function chord(keystroke) {
  if (!keystroke) return null;
  const parts = keystroke.trim().split(/\s+/)[0].split("-");
  let key = parts.pop();
  if (key === "" && parts.at(-1) === "") { parts.pop(); key = "-"; }
  const held = new Set(parts);
  const mods = ["fn", "ctrl", "alt", "shift", "cmd"].filter(m => held.has(m)).map(m => SYMBOLS[m]).join("");
  return mods + (NAMES[key] ?? (key.length === 1 ? key.toUpperCase() : key));
}

// The key bound to an action, as keys.json has it right now (the shown layout's section first).
export function keyFor(action) {
  const all = keys();
  const layoutSection = `layout:${shared("layout")}`;
  const hit = all.find(k => k.section === layoutSection && k.action === action)
    ?? all.find(k => k.section === "global" && k.action === action);
  return hit ? chord(hit.keys) : null;
}

// A small keycap: "⌘1".
export function keycap(t, text, id) {
  const cap = div().flex_none().h(18).px(5).rounded(5).flex().items_center().justify_center()
    .bg(t.accent).text_color(t.accent_foreground).text_size(11).font_semibold().child(text);
  return id ? cap.id(id) : cap;
}

// Agents waiting on the person: "Needs you" first, then ones that finished while nobody looked;
// within each, the one waiting longest first.
export function attentionQueue() {
  const rank = { blocked: 0, done: 1 };
  return agents().filter(a => a.status in rank)
    .sort((a, b) => rank[a.status] - rank[b.status] || (a.since ?? 0) - (b.since ?? 0));
}

// Where the attention key goes next: the queue's first agent, or the one after the shown one,
// so pressing it again walks through everything that needs you.
export function nextAttention() {
  const queue = attentionQueue();
  if (!queue.length) return null;
  const at = queue.findIndex(a => a.focused);
  return queue[(at + 1) % queue.length];
}

// While ⌘ is held: a keycap floating on a button's lower-right corner (the button needs .relative()),
// so the layout never moves. null when hints are off or the action has no key.
export function hintBadge(t, action) {
  if (!hintsOn()) return null;
  const k = keyFor(action);
  return k ? div().absolute().bottom(-5).right(-5).child(keycap(t, k)) : null;
}
