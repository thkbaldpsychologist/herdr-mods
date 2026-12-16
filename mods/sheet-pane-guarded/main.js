// Changed from Herdr's `sheet-pane` mod (0.1.21, Apache-2.0); see NOTICE.
import { View, div, svg, image } from "gpui-kit";
import { h_flex } from "gpui-base";
import { agents, terminals, panes, props, run, openOverlay, theme, home } from "herdr";
import { hintsOn, keyFor, keycap, hintBadge } from "./hints.js";

// The selection in this pane's terminal, or null.
function selectionOf(p) {
  if (!p.terminal) return null;
  return terminals().find((term) => term.address === p.terminal)?.selection ?? null;
}

function isPinnedPane(p) {
  if (agents().some((a) => a.pane === p.pane && a.pinned)) return true;
  return Boolean(p.terminal && terminals().some((term) => term.address === p.terminal && Boolean(term.labels?.["herdr.pinned"])));
}

function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

function folder(cwd) {
  if (!cwd) return "";
  const h = home();
  return cwd === h ? "~" : cwd.startsWith(h + "/") ? "~" + cwd.slice(h.length) : cwd;
}

function programInk(theme, background) {
  const rgb = [1, 3, 5].map(i => parseInt(background.slice(i, i + 2), 16));
  const linear = channel => {
    const srgb = channel / 255;
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  };
  const light = 0.2126 * linear(rgb[0]) + 0.7152 * linear(rgb[1]) + 0.0722 * linear(rgb[2]);
  const black = (light + 0.05) / 0.05;
  const white = 1.05 / (light + 0.05);
  const ink = black >= white ? 0 : 255;
  const mix = weight => "#" + rgb.map(channel =>
    Math.round(channel + (ink - channel) * weight).toString(16).padStart(2, "0")
  ).join("");
  const foreground = mix(1);
  return {
    ...theme, foreground, muted: foreground, dim: mix(0.78), hover: mix(0.12),
    accent: foreground, working: foreground, blocked: foreground, done: foreground,
  };
}

export default class Pane extends View {
  init() { this.hovered = false; }

  button(t, id, icon, command, args) {
    return div()
      .id(id)
      .p(3)
      .rounded(4)
      .text_color(t.dim)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        run(command, args);
      })
      .child(svg(`mods/pane/${icon}.svg`).size(14));
  }

  render() {
    const pane = props()?.pane;
    const all = panes();
    const p = all.find(p => p.pane === pane);
    if (!p) return div();
    const base = theme();
    const background = p.program_background;
    const t = background ? programInk(base, background) : base;
    // A program that sets no title leaves the terminal's address ("t16"): that isn't a name.
    const title = p.title && p.title !== p.terminal && !/^t\d+$/.test(p.title) ? p.title : null;
    const name = p.name || ((p.program?.agent || p.program?.shell) && p.program.name) || title || p.program?.name || "terminal";
    const pic = icon(p.program, 14, p.focused ? t.foreground : t.dim);
    const st = p.status;
    // Holding ⌘: this pane's place among the tab's panes, when there is more than one.
    const siblings = all.filter(o => o.tab === p.tab);
    const place = siblings.findIndex(o => o.pane === pane) + 1;
    const hint = hintsOn() && siblings.length > 1 && place <= 9 ? keyFor(`sheet-tabs-guarded.pane-${place}`) : null;
    // Text selected in this terminal: offer to quote it back to the program with a comment.
    const selection = selectionOf(p);
    const replyKey = selection ? keyFor("mod.open:reply-quote") : null;
    return h_flex()
      .id(`pane-head-${pane}`)
      .size_full()
      .px(14)
      .gap(8)
      .items_center()
      .when(!background, el => el.bg(t.background))
      .text_size(12.5)
      .on_hover((hovered, cx) => { this.hovered = hovered; cx.notify(); })
      .on_click(() => run("pane.focus", { pane }))
      .when(Boolean(hint), el => el.child(keycap(base, hint)))
      .when(Boolean(pic), (el) => el.child(div().flex_none().opacity(p.focused || background ? 1 : 0.6).child(pic)))
      .child(div().flex_none().truncate().max_w(260).font_medium().text_color(p.focused ? t.foreground : t.muted).child(name))
      .when(p.zoomed, el => el.child(h_flex().id(`ph-zoomed-${pane}`).relative().flex_none().h(20).px(7).gap(5).items_center().rounded(6)
        .bg(t.accent + "24").text_size(11).font_medium().text_color(t.accent).cursor_pointer()
        .hover(s => s.bg(t.accent + "38")).tooltip("Show all panes")
        .when(p.focused && Boolean(hintBadge(base, "pane.zoom")), el => el.child(hintBadge(base, "pane.zoom")))
        .on_click((_e, cx) => { cx.stop_propagation(); run("pane.zoom", { pane }); })
        .child(svg("mods/pane/unzoom.svg").size(12))
        .child(`Zoomed · ${all.filter(o => o.tab === p.tab).length} panes`)))
      .child(div().flex_1().truncate().text_color(t.dim).child(p.branch ? `${folder(p.cwd)} · ${p.branch}` : folder(p.cwd)))
      .when(Boolean(selection), el => el.child(h_flex().id(`ph-reply-${pane}`).flex_none().h(22).pl(7).pr(replyKey ? 3 : 8).gap(5).items_center().rounded(6)
        .bg(base.accent).text_color(base.accent_foreground).text_size(11.5).font_medium().cursor_pointer()
        .hover(s => s.opacity(0.88)).tooltip("Quote the selected text back with your comment")
        .on_click((_e, cx) => {
          cx.stop_propagation();
          openOverlay({ mod: "reply-quote", kind: "dialog", width: 640, height: 470, props: { terminal: p.terminal, pane } });
        })
        .child(svg("mods/reply-quote/message.svg").size(13))
        .child("Reply")
        .when(Boolean(replyKey), b => b.child(div().h(16).px(4).rounded(4).flex().items_center().bg(base.accent_foreground + "33").text_size(10.5).child(replyKey)))))
      .when(st === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
      .when(st === "blocked", el => el.child(div().flex_none().px(6).h(18).flex().items_center().rounded(5).bg(t.blocked + "26").text_size(10.5).font_semibold().text_color(t.blocked).child("Needs you")))
      .when(st === "done", el => el.child(div().size(7).flex_none().rounded(4).bg(t.done)))
      .when(this.hovered, el => el
        .child(this.button(t, `ph-r-${pane}`, "split-right", "pane.split", { direction: "right", pane }))
        .child(this.button(t, `ph-d-${pane}`, "split-down", "pane.split", { direction: "down", pane }))
        .child(this.button(t, `ph-z-${pane}`, p.zoomed ? "unzoom" : "zoom", "pane.zoom", { pane }))
        .child(div().id(`ph-x-${pane}`).relative().p(3).rounded(4)
          .when(p.focused && Boolean(hintBadge(base, "mod.open:close-pane-guard")), el => el.child(hintBadge(base, "mod.open:close-pane-guard"))).text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip(isPinnedPane(p) ? "Pinned — move out of Pinned to close" : "Close pane").on_click((_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "close-pane-guard", kind: "dialog", width: 440, height: 220, props: { pane, tab: p.tab } }); }).child(svg(isPinnedPane(p) ? "mods/workspace-chrome/pin.svg" : "mods/pane/close.svg").size(14))));
  }
}
