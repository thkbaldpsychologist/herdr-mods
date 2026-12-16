// History search: opens memex's own TUI, searching every agent conversation on this Mac and on
// your other machines, in a tab named "memex" on this computer. ⌘⇧F opens it (`mod.open:history-search`);
// picker-guarded's "Open memex for '…'" row opens it with a query (props { query }).
// This view only starts the tab and closes itself. The search engine is in engine.js.

import { View, div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { props, closeOverlay, theme, checking } from "herdr";
import { HistoryEngine } from "./engine.js";

export default class HistorySearch extends View {
  init(_props, cx) {
    const p = props() ?? {};
    this.overlay = p.overlay ?? null;
    if (checking()) return;
    this.engine = new HistoryEngine();
    this.engine.openMemex(p.query ?? "");
    // Close once the tab has taken the keyboard, so focus stays on it.
    cx.timer.after(50, () => { if (this.overlay) closeOverlay(this.overlay); });
  }

  render() {
    const t = theme();
    return h_flex().id("history-search").size_full().px(18).gap(9).items_center().bg(t.popover)
      .child(svg("mods/workspace-chrome/search.svg").size(15).flex_none().text_color(t.accent))
      .child(div().text_size(13).text_color(t.foreground).child("Opening memex…"));
  }
}
