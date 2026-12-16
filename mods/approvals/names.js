// What to call an agent: the same thread title as the sidebar and the ⌘E list (tabTitle() in
// mods/picker-guarded/main.js), never "space / 2".
import { agents, spaces, terminals } from "herdr";

export function titleOf(address) {
  const a = agents().find(x => x.address === address);
  const t = terminals().find(x => x.address === address);
  const tab = a && spaces().flatMap(w => w.tabs).find(c => c.id === a.tab);
  if (tab?.named && !/^\d+$/.test(tab.name)) return tab.name;
  if (a?.pane_name) return a.pane_name;
  const program = a?.program ?? t?.program;
  const folder = (t?.foreground?.cwd ?? t?.cwd ?? "").split("/").filter(Boolean).at(-1);
  for (const title of [a?.title, t?.title]) {
    let live = (title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, "").replace(/^Action Required \| /, "").trim();
    if (folder && live.endsWith(` | ${folder}`)) live = live.slice(0, -folder.length - 3);   // Codex adds its folder
    if (live && !/^[~/]/.test(live) && live !== program?.name && live.toLowerCase() !== program?.key && !live.includes("@") && !/^\d+$/.test(live)) return live;
  }
  if (t?.name) return t.name;
  return [program?.name ?? "Agent", folder && `in ${folder}`].filter(Boolean).join(" ");
}
