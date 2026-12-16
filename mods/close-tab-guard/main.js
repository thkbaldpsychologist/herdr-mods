// keys.json binds cmd-w to "mod.open:close-tab-guard", and sheet-tabs-guarded / menu-guarded
// open this overlay with { tab, space }. Pinned tabs cannot be closed until moved out of Pinned.
// Unpinned tabs with no agent, in any status, close without this dialog.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { agents, panes, terminals, spaces, focused, run, props, closeOverlay, theme } from "herdr";

function pinnedInTab(tabId) {
  if (!tabId) return [];
  const pinnedAgents = agents().filter((a) => a.tab === tabId && a.pinned);
  const seen = new Set(pinnedAgents.map((a) => a.address));
  const tabTerms = new Set(panes().filter((p) => p.tab === tabId && p.terminal).map((p) => p.terminal));
  const extra = terminals()
    .filter((t) => tabTerms.has(t.address) && Boolean(t.labels?.["herdr.pinned"]) && !seen.has(t.address))
    .map((t) => ({
      address: t.address,
      program: t.program,
      title: t.name || t.title || t.program?.name || t.address,
      status: t.status || null,
    }));
  return [...pinnedAgents, ...extra];
}

export default class CloseTabGuard extends View {
  init(_props, cx) {
    const p = props();
    this.overlay = p?.overlay ?? null;
    const f = this.overlay ? focused() : null;
    this.tab = p?.tab ?? f?.tab ?? null;
    this.space =
      p?.space ??
      (this.tab ? spaces().find((s) => s.tabs.some((t) => t.id === this.tab))?.id : null) ??
      f?.space ??
      null;
    this.handle = cx.focus_handle();
    if (this.pinned().length === 0 && this.held().length === 0) {
      if (this.overlay) closeOverlay(this.overlay);
      // Without `confirmed`, Herdr still asks before the last tab takes its space with it.
      if (this.tab) run("tab.close", { id: this.tab });
      return;
    }
    this.handle.focus();
  }

  pinned() {
    return pinnedInTab(this.tab);
  }

  held() {
    return this.tab ? agents().filter((a) => a.tab === this.tab) : [];
  }

  lastTabInSpace() {
    const space = spaces().find((s) => s.id === this.space);
    return space ? space.tabs.length === 1 : false;
  }

  yes() {
    if (this.pinned().length > 0) {
      closeOverlay(this.overlay);
      return;
    }
    closeOverlay(this.overlay);
    run("tab.close", { id: this.tab, confirmed: true });
  }

  render(_cx) {
    if (!this.tab) return div();
    const t = theme();
    const pinned = this.pinned();
    const button = (id, label, bg, fg, onClick) =>
      h_flex().id(id).h(32).px(14).items_center().rounded(8).border_1().border_color(id === "no" ? t.input : bg).bg(bg).text_color(fg).cursor_pointer().hover((s) => s.opacity(0.88)).on_click(onClick).child(label);

    if (pinned.length > 0) {
      return v_flex()
        .id("close-tab-guard")
        .track_focus(this.handle)
        .on_key_down((e, cx) => {
          if (e.key === "enter" || e.key === "escape") closeOverlay(this.overlay);
          else return;
          cx.stop_propagation();
        })
        .size_full()
        .min_h(0)
        .p(18)
        .gap(12)
        .bg(t.popover)
        .text_size(13)
        .child(
          h_flex()
            .items_center()
            .gap(8)
            .child(svg("mods/workspace-chrome/pin.svg").size(15).flex_none().text_color(t.accent))
            .child(div().flex_1().text_size(15).font_semibold().text_color(t.foreground).child("Pinned tab can't be closed"))
            .child(div().text_size(11).text_color(t.dim).child("Esc")),
        )
        .child(
          v_flex()
            .id("pinned-info")
            .flex_1()
            .min_h(0)
            .gap(6)
            .overflow_y_scrollbar()
            .child(div().text_color(t.foreground).child("To close this tab, move it out of Pinned first."))
            .children(
              pinned.map((a) =>
                div()
                  .text_color(t.muted)
                  .child(a.program?.name ? `${a.program.name}: ${(a.title && a.title.toLowerCase() !== a.program.key && a.title !== a.program.name) ? a.title : (a.tab_name || a.title)}` : (a.tab_name || a.title)),
              ),
            ),
        )
        .child(
          h_flex()
            .justify_end()
            .gap(8)
            .text_size(12)
            .child(button("ok", "OK", t.solid, t.solid_foreground, () => closeOverlay(this.overlay))),
        );
    }

    const held = this.held();
    const n = held.length;
    const title = n === 0 ? "Close tab?" : n === 1 ? "Close tab with 1 agent?" : `Close tab with ${n} agents?`;
    return v_flex()
      .id("close-tab-guard")
      .track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key === "enter") this.yes();
        else if (e.key === "escape") closeOverlay(this.overlay);
        else return;
        cx.stop_propagation();
      })
      .size_full()
      .min_h(0)
      .p(18)
      .gap(12)
      .bg(t.popover)
      .text_size(13)
      .child(h_flex().items_center().child(div().flex_1().text_size(15).font_semibold().text_color(t.foreground).child(title)).child(div().text_size(11).text_color(t.dim).child("Esc")))
      .child(
        v_flex()
          .id("agents")
          .flex_1()
          .min_h(0)
          .gap(4)
          .overflow_y_scrollbar()
          .text_color(t.muted)
          .children(held.map((a) => div().child(`${a.program.name}: ${a.title} (${a.status})`)))
          .when(this.lastTabInSpace(), (el) => el.child(div().text_color(t.foreground).child("This is the last tab, so its space closes too."))),
      )
      .child(
        h_flex()
          .justify_end()
          .gap(8)
          .text_size(12)
          .child(button("no", "Cancel", t.raised, t.foreground, () => closeOverlay(this.overlay)))
          .child(button("yes", "Close tab", t.solid, t.solid_foreground, () => this.yes())),
      );
  }
}
