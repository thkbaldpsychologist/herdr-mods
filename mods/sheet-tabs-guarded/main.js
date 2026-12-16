// Changed from Herdr's `sheet-tabs` mod (0.1.21, Apache-2.0); see NOTICE.
import { View, div, svg, image, PathBuilder, Background } from "gpui-kit";
import { Button, h_flex, v_flex, ScrollHandle } from "gpui-base";
import { agents, terminals, spaces, panes, checking, run, openOverlay, closeOverlay, props, theme, window, shared, setShared, layout, settings, exec, appHome, nextCommand } from "herdr";
import { SIDEBAR, DEFAULT_SIDEBAR_WIDTH, expanded, findNode, railWidth, sidebarMode, sidebarWidthKey, resizeSidebar, rememberWidth, toggleSidebar, hideSidebar, showSidebar } from "./sidebar.js";
import { HINTS_KEY, hintsOn, keyFor, keycap, nextAttention } from "./hints.js";
import { notify } from "herdr";
import { awakeMode, awakeRunning, setAwakeMode, syncAwake } from "./awake.js";
import { hintBadge } from "./hints.js";

// The panes of the shown tab, in the order the pane hints number them.
function shownTabPanes() {
  const tab = spaces().find(s => s.active)?.tabs.find(c => c.active)?.id;
  return tab ? panes().filter(p => p.tab === tab) : [];
}


function pinnedTabIds(allPanes) {
  const ids = new Set(agents().filter(a => a.pinned).map(a => a.tab));
  const pinnedTerms = new Set(terminals().filter(term => Boolean(term.labels?.["herdr.pinned"])).map(term => term.address));
  for (const p of allPanes) if (p.terminal && pinnedTerms.has(p.terminal)) ids.add(p.tab);
  return ids;
}

// Same as the agents mod: drops a status glyph, keeps a leading bracket or quote.
const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "").replace(/^\[ [!.] \] /, "").trim();
const TAB_HEIGHT = 35;

// A tab Herdr named (unnamed, or after its program) follows its agent's live
// title, as the agents list does; a name the person gave stays.
function label(tab, lead) {
  const prog = lead?.program?.name;
  const base = tab.named ? tab.name : prog ?? "Terminal";
  if (!tab.named && lead?.name && panes().filter(p => p.tab === tab.id).length === 1) return lead.name;
  if (!lead?.program?.agent) return base;
  const live = clean(lead.title);
  // clean() would strip a path's leading ~ or /: test the title with only its status glyph gone.
  const path = /^[~/]|^[A-Za-z]:\\/.test((lead.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling = live && live !== lead.terminal && live !== prog && !path && !live.includes("@") && live.toLowerCase() !== lead.program.key;
  return (tab.name === prog || !tab.named) && telling ? live : base;
}

// Black or white text, whichever reads better on a program's background.
function inkOn(hex) {
  const lin = v => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  const [r, g, b] = [1, 3, 5].map(i => lin(parseInt(hex.slice(i, i + 2), 16)));
  const light = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return (light + 0.05) / 0.05 >= 1.05 / (light + 0.05) ? "#000000" : "#ffffff";
}

function mix(background, foreground, weight) {
  return "#" + [1, 3, 5].map(i => {
    const base = parseInt(background.slice(i, i + 2), 16);
    const ink = parseInt(foreground.slice(i, i + 2), 16);
    return Math.round(base + (ink - base) * weight).toString(16).padStart(2, "0");
  }).join("");
}

function shownPanel(panel, body) {
  return panel && !panel.hidden ? body?.active ?? null : null;
}

function savedPanels() {
  try {
    const panels = JSON.parse(localStorage.getItem("panels") ?? "{}");
    if (panels && typeof panels === "object" && !Array.isArray(panels)) return panels;
  } catch {}
  return {};
}

export default class Tabs extends View {
  init(_props, cx) {
    // Opened as the popup listing tabs scrolled out of view.
    if (props()?.hidden) {
      this.menu = { ids: props().hidden, at: 0, focus: cx.focus_handle(), scroll: ScrollHandle.new() };
      this.menu.focus.focus();
      return;
    }
    this.pressed = null;
    this.scroll = ScrollHandle.new();
    this.swipe = { acc: 0, steps: 0, at: 0, last: 0 };
    this.shown = [];
    this.widths = new Map();
    this.edges = { left: [], right: [] };
    if (checking()) return;
    this.watchCommandKey(cx);
    // keys.json: "cmd-ctrl-<n>": "sheet-tabs-guarded.pane-<n>" focuses the shown tab's nth pane;
    // "cmd-j": "sheet-tabs-guarded.attention" goes to the next agent that needs the person.
    // Keep-awake: match caffeinate to the mode now and every 5 s ("agents" follows working agents).
    const awake = cx => { syncAwake().then(() => { try { cx.notify(); } catch {} }, () => {}); };
    cx.timer.after(500, awake);
    cx.timer.every(5000, awake);
    cx.spawn(async (cx) => {
      for (;;) {
        const command = await nextCommand();
        if (command === "attention") this.jumpToAttention();
        if (command === "quit") this.confirmQuit();
        if (command === "awake-toggle") await setAwakeMode(awakeMode() === "on" ? "off" : "on").catch(() => {});
        const panelId = /^panel-(files|changes)$/.exec(command)?.[1];
        const ps = panelId ? this.panelKeys?.[panelId] : null;
        if (ps) this.choosePanel(ps.space, ps.on ? null : panelId, cx);
        // Opens it and never closes it: the sidebar's folder chip on an agent of another machine.
        const files = command === "show-files" ? this.panelKeys?.files : null;
        if (files && !files.on) this.choosePanel(files.space, "files", cx);
        const awakeTo = /^awake-(on|off|agents)$/.exec(command)?.[1];
        if (awakeTo) await setAwakeMode(awakeTo).catch(() => {});
        const n = /^pane-(\d+)$/.exec(command)?.[1];
        const pane = n ? shownTabPanes()[Number(n) - 1] : null;
        if (pane) run("pane.focus", { pane: pane.pane });
        cx.notify();
      }
    });
  }

  // Blocked agents first, then finished ones nobody has looked at, on any machine.
  // ⌘Q (keys.json "cmd-q": "sheet-tabs-guarded.quit"), as in Chrome: the first press only warns;
  // a second press within 1.5 s, or holding the keys (key repeat), quits.
  confirmQuit() {
    const now = Date.now();
    if (this.quitArmed && now - this.quitArmed < 1500) { this.quitArmed = 0; run("app.quit"); return; }
    this.quitArmed = now;
    const busy = agents().filter(a => a.status === "working").length;
    notify({ title: busy ? `Press ⌘Q again to quit Herdr (${busy} agent${busy > 1 ? "s" : ""} still working)` : "Press ⌘Q again to quit Herdr", level: busy ? "warning" : "info", timeout: 1500 });
  }

  jumpToAttention() {
    const agent = nextAttention();
    if (!agent) {
      notify({ title: "Nothing needs you right now", level: "info", timeout: 2500 });
      return;
    }
    if (panes().some(p => p.pane === agent.pane)) run("pane.focus", { pane: agent.pane });
    else run("terminal.peek", { terminal: agent.address });
  }

  // Holding ⌘ shows each tab's, pane's, space's and agent's jump key (hints.js). GPUI only
  // reports modifier changes on the keyboard focus path, which is the terminal's, so a tiny
  // helper reads the system's modifier state and answers each time the hint state flips.
  watchCommandKey(cx) {
    setShared(HINTS_KEY, false);
    const helper = `${appHome()}/mods/sheet-tabs-guarded/bin/cmdwatch`;
    cx.spawn(async (cx) => {
      let held = false, failures = 0;
      for (;;) {
        let result;
        try { result = await exec(helper, [held ? "1" : "0", "350"], { timeout: 300000 }); }
        catch (e) { result = { code: -1, stderr: String(e) }; }
        if (result.code !== 0) {
          // Missing or broken helper: try a few times, then leave the hints off.
          if (++failures > 3) { console.log(`cmdwatch stopped: ${result.stderr}`); return; }
          await new Promise(resolve => cx.timer.after(2000, () => resolve()));
          continue;
        }
        failures = 0;
        const next = result.stdout.trim() === "1";
        if (next === held) continue;
        held = next;
        cx.notify(); // throws once this build is reloaded, ending the old loop first
        setShared(HINTS_KEY, held && window()?.active !== false);
      }
    });
  }

  // The scroll position only settles after layout: look once things have moved.
  measure(cx) {
    if (!this.shown.length || this.measuring) return;
    this.measuring = cx.timer.after(30, cx => {
      this.measuring = null;
      // Size observers schedule a fresh measurement when the strip gets space.
      const next = this.hidden(), key = e => `${e.left}|${e.right}`;
      if (key(next) !== key(this.edges)) { this.edges = next; cx.notify(); }
    });
  }

  // Tabs at least partly scrolled out of view on each side, nearest first.
  hidden() {
    const off = this.scroll.offset().x, view = this.scroll.viewport_size().width;
    const left = [], right = [];
    if (view <= 0) return { left, right };
    let x = 0;
    for (const { id } of this.shown) {
      const w = this.widths.get(id);
      if (w === undefined) return this.edges;
      if (x < off - 1) left.unshift(id);
      else if (x + w > off + view + 1) right.push(id);
      x += w;
    }
    return { left, right };
  }

  savePanel(space, value) {
    const panels = savedPanels();
    if (checking() || panels[space] === value) return;
    localStorage.setItem("panels", JSON.stringify({ ...panels, [space]: value }));
  }

  showPanel(value, cx) {
    const pending = { want: value };
    this.pending = pending;
    // The commands and a reset can both land before the next paint.
    cx.timer.after(1000, cx => {
      if (this.pending !== pending) return;
      this.pending = null;
      cx.notify();
    });
    if (value) {
      run("layout.select", { stack: "panel-body", child: value });
      run("layout.show", { id: "panel" });
    } else {
      run("layout.hide", { id: "panel" });
    }
  }

  choosePanel(space, value, cx) {
    if (space) this.savePanel(space.id, value);
    this.showPanel(value, cx);
  }

  syncSidebar(sidebar) {
    const previous = this.sidebarMode;
    const mode = this.sidebarMode = sidebarMode();
    if (!sidebar) return;

    const width = sidebar.size?.px ?? DEFAULT_SIDEBAR_WIDTH;
    // Only on a switch from rail, or while hidden: a visible sidebar being dragged narrow is the user's.
    if (mode === "hide" && !expanded(width) && (previous === "rail" || sidebar.hidden)) {
      if (previous === "rail" && !sidebar.hidden) hideSidebar();
      const remembered = shared(sidebarWidthKey());
      resizeSidebar(expanded(remembered) ? remembered : DEFAULT_SIDEBAR_WIDTH);
    } else if (mode === "rail" && previous === "hide" && sidebar.hidden) {
      if (expanded(width)) setShared(sidebarWidthKey(), width);
      resizeSidebar(railWidth());
      showSidebar();
    }
  }

  // One tab per wheel notch. A touchpad or smooth-scrolling mouse sends many
  // small events per gesture: a short swipe or one smoothed notch (about
  // 25 px) switches one tab, a longer swipe keeps going a tab per 60 px, at
  // most one every 100 ms so each shows.
  wheel(e) {
    if (e.delta_lines) {
      if (e.delta_lines.y) run(e.delta_lines.y > 0 ? "tab.prev" : "tab.next");
      return;
    }
    const s = this.swipe, now = Date.now();
    // Phases often arrive only as moves (a macOS touchpad included): a pause
    // or a turn starts a new gesture.
    if (e.touch_phase === "started" || now - s.at > 250 || e.delta.y * s.acc < 0) Object.assign(s, { acc: 0, steps: 0 });
    s.at = now;
    s.acc += e.delta.y;
    const need = s.steps ? 60 : 20;
    if (Math.abs(s.acc) < need || now - s.last < 100) return;
    s.acc -= Math.sign(s.acc) * need;
    s.steps++;
    s.last = now;
    run(e.delta.y > 0 ? "tab.prev" : "tab.next");
  }

  // The first space follows the saved layout clicks. Only a space switch
  // restores a panel from the tab row's own store.
  syncPanel(space, panel, body, enabled, cx) {
    if (!space || !panel) return;
    const now = shownPanel(panel, body);
    const stored = savedPanels()[space.id];
    if (space.id !== this.space) {
      const switching = this.space !== undefined;
      this.space = space.id;
      this.pending = null;
      const want = enabled.includes(stored) ? stored : null;
      if (switching && want !== now) {
        this.showPanel(want, cx);
        return;
      }
    }
    if (this.pending && this.pending.want !== now) return;
    this.pending = null;
    // Keep choices for panels available in a different composition.
    if (now !== null || typeof stored !== "string" || enabled.includes(stored)) {
      this.savePanel(space.id, now);
    }
  }

  renderMenu(t) {
    const close = () => closeOverlay(props().overlay);
    const allPanes = panes();
    const pinnedTabs = pinnedTabIds(allPanes);
    const tabs = (spaces().find(s => s.active)?.tabs ?? []).filter(tab => this.menu.ids.includes(tab.id));
    const pick = tab => { close(); run("tab.select", { id: tab.id }); };
    return v_flex().id("hidden-tabs").track_focus(this.menu.focus).w_full().min_h(0).p(5).bg(t.popover).text_size(12.8)
      .when(tabs.length > 9, el => el.h(300).overflow_y_scrollbar().mode("hover").track_scroll(this.menu.scroll))
      .on_key_down((e, cx) => {
        if (e.key === "escape") close();
        else if ((e.key === "up" || e.key === "down") && tabs.length) {
          this.menu.at = (this.menu.at + (e.key === "down" ? 1 : tabs.length - 1)) % tabs.length;
          if (tabs.length > 9) this.menu.scroll.scroll_to_item(this.menu.at);
        }
        else if (e.key === "enter") { if (tabs[this.menu.at]) pick(tabs[this.menu.at]); }
        else return;
        cx.stop_propagation();
        cx.notify();
      })
      .children(tabs.map((tab, i) => {
        const lead = allPanes.find(p => p.tab === tab.id && p.program?.agent) ?? allPanes.find(p => p.tab === tab.id);
        const program = lead?.program;
        return h_flex().id(`hidden-tab-${tab.id}`).h(31).px(8).gap(9).rounded(7).items_center().flex_none()
          .text_color(t.foreground).when(i === this.menu.at, el => el.bg(t.selected)).hover(s => s.bg(t.hover)).cursor_pointer()
          .on_click(() => pick(tab))
          .child(div().size(14).flex_none().when(Boolean(program?.icon), el => el.child(program.tint ? svg(program.icon).size(14).text_color(t.muted) : image(program.icon).size(14))))
          .child(div().flex_1().min_w(0).truncate().child(label(tab, lead)))
          .when(pinnedTabs.has(tab.id), el => el.child(svg("mods/workspace-chrome/pin.svg").size(11).flex_none().text_color(t.dim)))
          .when(tab.status === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
          .when(tab.status === "blocked" || tab.status === "done", el => el.child(div().size(6).rounded(3).flex_none().bg(t[tab.status])));
      }));
  }

  render(cx) {
    const t = theme();
    if (this.menu) return this.renderMenu(t);
    const space = spaces().find(p => p.active);
    const shown = space?.tabs ?? [];
    const active = shown.findIndex(tab => tab.active);
    const selected = shown[active]?.id;
    const allPanes = panes();
    const pinnedTabs = pinnedTabIds(allPanes);
    const root = layout(), sidebar = findNode(root, SIDEBAR.id), w = window();
    rememberWidth(root, sidebar);
    this.syncSidebar(sidebar);
    // With the sidebar gone the sheet would touch the window's edge: give it the same margin as on the right.
    const leftMargin = findNode(root, "sheet-left-margin");
    if (leftMargin && Boolean(leftMargin.hidden) === Boolean(sidebar?.hidden))
      run(sidebar?.hidden ? "layout.show" : "layout.hide", { id: "sheet-left-margin" });
    // Old saved rails and a dragged-narrow sidebar can be smaller than the window buttons.
    const lightsPadding = w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && root?.traffic_lights
      ? Math.max(0, (root.traffic_lights[0] + 64) / settings().zoom - (sidebar?.hidden ? 0 : sidebar?.size?.px ?? 0))
      : 0;
    if (selected !== this.selected || active !== this.selectedIndex) {
      this.selected = selected;
      this.selectedIndex = active;
      if (active >= 0) this.scroll.scroll_to_item(active);
    }
    const enabled = shared("workspace.panels") ?? ["files", "changes"];
    const windows = w?.platform === "windows";
    const rowWidth = (this.rowWidth ?? Infinity) / settings().zoom;
    const captions = w?.buttons ? 3 * (windows ? 28 : 22) + 2 * 8 + 16 : 0;
    const restore = sidebar?.hidden ? 28 : 0;
    const compact = rowWidth - Math.max(11, lightsPadding) - 12 - captions - restore - 28 < 90;
    const left = Math.max(compact ? 4 : 11, lightsPadding);
    const right = compact ? 4 : 12;
    const captionWidth = w?.buttons && compact ? 3 * 20 + 2 * 4 : captions;
    const tabRoom = rowWidth - left - right - restore - captionWidth - 28;
    // Keep room for the active tab before giving any of it to the panels.
    const panelWidths = (enabled.includes("files") ? 64 : 0) + (enabled.includes("changes") ? 86 : 0);
    const iconWidths = enabled.filter(panel => panel === "files" || panel === "changes").length * 32;
    const panelLabels = tabRoom >= 110 + panelWidths;
    const panelIcons = panelLabels || tabRoom >= 110 + iconWidths;
    const tabWidth = tabRoom - (panelLabels ? panelWidths : panelIcons ? iconWidths : 0);
    const narrowTab = tabWidth < 145;

    const stop = (_e, cx) => cx.stop_propagation();
    const badge = (el, keyAction) => { const b = keyAction ? hintBadge(t, keyAction) : null; return b ? el.child(b) : el; };
    const button = (id, icon, label, action, round = false, size = round ? 22 : 28, keyAction = null) => badge(div().id(id).relative().size(size).flex_none().flex().items_center().justify_center()
      .rounded(round ? size / 2 : 6).when(round, el => el.bg(t.raised)).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
      .accessibility_label(label).tooltip(label).on_mouse_down("left", stop).on_click(action).child(icon), keyAction);
    // A full-screen program that paints its own background (black, say) fills the sheet under the
    // active tab: the tab takes that color too, so it still reads as part of the sheet.
    const onSheet = allPanes.filter(p => p.tab === selected);
    const sheetColor = (onSheet.find(p => p.zoomed) ?? (onSheet.length === 1 ? onSheet[0] : null))?.program_background ?? null;
    const sheetInk = sheetColor && inkOn(sheetColor);
    const closeInk = sheetColor && mix(sheetColor, sheetInk, 0.78);
    const foot = side => svg(`mods/sheet-tabs-guarded/foot-${side}.svg`).size(9).absolute().bottom(0).text_color(sheetColor ?? t.background);
    const hints = hintsOn();
    const item = (c, i) => {
      const lead = allPanes.find(p => p.tab === c.id && p.program?.agent) ?? allPanes.find(p => p.tab === c.id);
      const program = lead?.program;
      const name = label(c, lead);
      const hint = hints ? keyFor(`tab.select:${c.index}`) : null;
      const programSheet = c.active && sheetColor;
      const ink = c.active ? sheetInk ?? t.foreground : t.muted;
      const squeeze = c.active && narrowTab;
      const tab = h_flex().id(`tab-${c.id}`).h(TAB_HEIGHT).px(squeeze ? 4 : 13).gap(squeeze ? 4 : 7).rounded_t(9).items_center().flex_none().text_size(12.5)
        .when(c.active, el => el.bg(sheetColor ?? t.background).font_medium()
          .when(Number.isFinite(tabWidth), tab => tab.max_w(Math.max(0, tabWidth - (compact ? 0 : 18))).tooltip(name)))
        .when(!programSheet, el => el.hover(s => s.bg(t.hover)))
        .text_color(ink)
        .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.pressed = c.id; if (e.click_count === 2) run("tab.rename", { id: c.id }); })
        .on_mouse_up("left", () => {
          const from = this.pressed; this.pressed = null;
          if (from && from !== c.id && shown.some(tab => tab.id === from)) run("tab.move", { id: from, index: i + 1 });
          else run("tab.select", { id: c.id });
        })
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "menu-guarded", kind: "popup", width: 200, props: { tab: "tab", target: { id: c.id, space: space.id } } }); })
        .when(Boolean(hint), el => el.child(keycap(t, hint)))
        .when(Boolean(program?.icon), el => el.child(div().flex_none().opacity(c.active ? 1 : 0.6)
          .child(program.tint ? svg(program.icon).size(14).text_color(ink) : image(program.icon).size(14))))
        .child(div().min_w(0).max_w(170).truncate().child(name))
        .when(!squeeze && Boolean(c.zoomed), el => el.child(svg("mods/pane/unzoom.svg").size(12).flex_none().text_color(t.accent)))
        .when(!squeeze && c.status === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
        .when(!squeeze && (c.status === "blocked" || c.status === "done"), el => el.child(div().size(6).rounded(3).bg(t[c.status])))
        .when(!squeeze && pinnedTabs.has(c.id) && !c.active, el => el.child(svg("mods/workspace-chrome/pin.svg").size(11).flex_none().text_color(t.dim)))
        .when(c.active && !squeeze, el => pinnedTabs.has(c.id)
          ? el.child(div().id(`pinned-${c.id}`).flex_none().text_color(closeInk ?? t.dim).hover(s => s.text_color(ink))
            .accessibility_label("Pinned tab").tooltip("Pinned — move out of Pinned to close")
            .on_mouse_down("left", stop).on_click((_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "close-tab-guard", kind: "dialog", width: 440, height: 220, props: { tab: c.id, space: space.id } }); }).child(svg("mods/workspace-chrome/pin.svg").size(12)))
          : el.child(div().id(`close-${c.id}`).flex_none().text_color(closeInk ?? t.dim).hover(s => s.text_color(ink))
            .accessibility_label("Close tab").tooltip("Close tab")
            .on_mouse_down("left", stop).on_click((_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "close-tab-guard", kind: "dialog", width: 440, height: 220, props: { tab: c.id, space: space.id } }); }).child(svg("mods/pane/close.svg").size(12))
            .when(c.active, el => badge(el.relative(), "mod.open:close-tab-guard"))));
      return h_flex().id(`tab-slot-${c.id}`).relative().h(TAB_HEIGHT).items_start().flex_none()
        .when(c.active && !compact, el => el.px(9))
        // A rename or status dot on this or an earlier tab can push the active one out.
        .on_size_change((size, cx) => {
          this.widths.set(c.id, size.width / settings().zoom);
          if (i <= active) { this.scroll.scroll_to_item(active); cx.notify(); }
          this.measure(cx);
        })
        .child(tab)
        .when(c.active && !compact, el => el.child(foot("left").left(0)))
        .when(c.active && !compact, el => el.child(foot("right").right(0)));
    };
    this.shown = shown;
    const ids = new Set(shown.map(tab => tab.id));
    for (const id of this.widths.keys()) if (!ids.has(id)) this.widths.delete(id);
    if (!shown.length) {
      this.measuring?.cancel();
      this.measuring = null;
      this.edges = { left: [], right: [] };
    }
    const shape = `${[...ids]}|${selected}|${this.rowWidth}`;
    if (shape !== this.shape) { this.shape = shape; this.measure(cx); }
    const hiddenLeft = this.edges.left.filter(id => ids.has(id)), hiddenRight = this.edges.right.filter(id => ids.has(id));
    // How many tabs are off that side; a click lists them.
    const more = (side, hidden) => div().h(TAB_HEIGHT).self_end().flex_none().flex().items_center().when(side === "left", el => el.mr(4)).when(side === "right", el => el.ml(4).mr(6))
      .child(h_flex().id(`more-${side}`).h(22).px(7).items_center().rounded(11).text_size(11.5).font_medium()
        .bg(t.raised).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
        .accessibility_label(`${hidden.length} more tabs`).tooltip(`${hidden.length} more`)
        .on_mouse_down("left", stop).on_click(() => openOverlay({ mod: "sheet-tabs-guarded", kind: "popup", width: 220,
          height: Math.min(310, hidden.length * 31 + 10), props: { hidden } }))
        .child(side === "left" ? `‹ ${hidden.length}` : `${hidden.length} ›`));
    const rect = PathBuilder.fill().move_to("0%", "0%").line_to("100%", "0%").line_to("100%", "100%").line_to("0%", "100%").close().build();
    const fade = side => div().absolute().top(0).h_full().w(36).when(side === "left", el => el.left(0)).when(side === "right", el => el.right(0))
      .child(globalThis.window.paint_path(rect, Background.linear_gradient(side === "left" ? 270 : 90, `${t.chrome}00`, t.chrome)).absolute().top(0).left(0).size_full());
    const panel = findNode(root, "panel"), body = findNode(root, "panel-body");
    this.syncPanel(space, panel, body, enabled, cx);
    const panelButton = (id, label, icon) => {
      const on = panel && !panel.hidden && body?.active === id;
      this.panelKeys = { ...(this.panelKeys ?? {}), [id]: { space, on: Boolean(on) } };
      return badge(h_flex().id(`panel-${id}`).relative().h(28).px(9).gap(6).flex_none().items_center().rounded(7)
        .accessibility_label(label).when(!panelLabels, el => el.tooltip(label))
        .text_size(12.5).when(on, el => el.bg(t.selected)).text_color(on ? t.foreground : t.muted)
        .hover(s => s.bg(t.hover)).on_mouse_down("left", stop)
        .on_click((_e, cx) => this.choosePanel(space, on ? null : id, cx)).child(svg(icon).size(14)).when(panelLabels, el => el.child(label)), `sheet-tabs-guarded.panel-${id}`);
    };
    // Keep-awake cup: click toggles on/off; right-click sets "only while agents are working".
    const awakeButton = () => {
      const mode = awakeMode(), running = awakeRunning();
      const tip = mode === "on" ? "Keeping this Mac awake. Click to allow sleep."
        : mode === "agents" ? `Awake while agents work${running ? " (awake now)" : " (none working)"}. Click to keep awake always, right-click to turn off.`
        : "Let this Mac sleep as usual. Click to keep it awake; right-click: only while agents work.";
      return badge(h_flex().id("keep-awake").relative().h(28).px(8).gap(5).flex_none().items_center().rounded(7)
        .accessibility_label("Keep awake").tooltip(tip).text_size(12)
        .when(mode !== "off", el => el.bg(running ? t.selected : "transparent"))
        .text_color(mode === "off" ? t.muted : running ? (t.ansi3 ?? t.accent) : t.accent)
        .hover(s => s.bg(t.hover)).on_mouse_down("left", stop)
        .on_click((_e, cx) => { setAwakeMode(mode === "on" ? "off" : "on").then(() => cx.notify(), () => {}); })
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); setAwakeMode(mode === "agents" ? "off" : "agents").then(() => cx.notify(), () => {}); })
        .child(svg("mods/sheet-tabs-guarded/awake.svg").size(15))
        .when(mode === "agents", el => el.child(div().text_size(11).child("agents"))), "sheet-tabs-guarded.awake-toggle");
    };
    // Deploys (the deploys mod's shared status): quiet when all is well, busy while something goes out,
    // red after a failure of the last day until the window has been opened.
    const deployButton = () => {
      const all = Object.values(shared("deploys.status")?.projects ?? {}).map(p => p.run).filter(Boolean);
      const going = all.filter(r => r.status !== "completed"), seen = shared("deploys.seen") ?? [];
      const failed = all.filter(r => (r.conclusion === "failure" || r.conclusion === "timed_out") && !seen.includes(r.id) && Date.now() - Date.parse(r.end) < 86400000);
      const st = shared("deploys.status"), down = Object.values(st?.sites ?? {}).filter(x => x.fails > 1).length;
      const ready = Object.values(st?.apps ?? {}).flatMap(a => [a.ios?.kind === "approved" && !(a.publish?.conclusion === "success" && Date.parse(a.publish.end) > (a.at ?? 0)), a.android?.kind === "approved"]).filter(Boolean).length;
      const ink = down || failed.length ? t.ansi1 ?? t.blocked : going.length ? t.working ?? t.accent : ready ? t.ansi2 ?? t.accent : t.muted;
      const text = down ? "site down" : failed.length ? "failed" : going.length ? `${Math.max(1, Math.round((Date.now() - Math.min(...going.map(r => Date.parse(r.at)))) / 60000))}m` : ready ? "release" : "";
      return badge(h_flex().id("deploys-button").relative().mr(8).h(28).px(8).gap(5).flex_none().items_center().rounded(7)
        .accessibility_label("Deploys").tooltip(down ? `${down} of your sites ${down > 1 ? "don't" : "doesn't"} answer. Click to see which.` : failed.length ? "A deploy failed. Click to see where." : going.length ? `${going.length} deploy${going.length > 1 ? "s" : ""} running` : ready ? "An app passed review and waits for your release" : "Deploys, stores and everything running")
        .text_size(12).text_color(ink).hover(s => s.bg(t.hover)).on_mouse_down("left", stop)
        .on_click(() => run("mod.open", { name: "deploys" }))
        .child(svg("mods/deploys/deploy.svg").size(15))
        .when(Boolean(text), el => el.child(div().text_size(11).child(text))), "mod.open:deploys");
    };
    // Threads being moved in the background (mods/continue-in/moves.js), while their card is hidden.
    const movesButton = () => {
      const list = shared("continue-in.hidden") ? shared("continue-in.jobs") ?? [] : [];
      if (!list.length) return null;
      const asks = list.some(j => j.state === "asks"), bad = list.some(j => j.state === "failed" || j.state === "interrupted"), going = list.filter(j => ["queued", "running"].includes(j.state));
      const j = going.find(x => x.total) ?? going[0];
      const text = asks ? "asks you" : bad ? "failed" : j ? (j.total ? `${Math.round(j.done / j.total * 100)}%` : "moving") : "ready";
      return h_flex().id("moves-button").mr(8).h(28).px(8).gap(5).flex_none().items_center().rounded(7)
        .accessibility_label("Moving threads").tooltip("Threads moving to another agent or machine. Click to see how far they are.")
        .text_size(12).text_color(asks || bad ? t.ansi1 ?? t.blocked : j ? t.working ?? t.accent : t.ansi2 ?? t.accent).hover(s => s.bg(t.hover)).on_mouse_down("left", stop)
        .on_click(() => { setShared("continue-in.hidden", false);
          const z = settings().zoom || 1; let w = 0;
          try { w = globalThis.window.viewport_size().width; } catch { /* it opens in the middle then */ }
          openOverlay({ mod: "continue-in", kind: "window", key: "continue-in-card", frame: "none", width: 380, props: { mode: "moves" }, ...(w > 900 ? { at: { x: w - 400 * z, y: 56 * z } } : {}) });
        })
        .child(svg("mods/continue-in/handoff.svg").size(15)).child(div().text_size(11).child(text));
    };
    const windowIcon = name => svg(`mods/tabs/win-${name}.svg`).size(windows && !compact ? 16 : 14);
    const captionSize = compact ? 20 : windows ? 28 : 22;
    return h_flex().id("sheet-tab-row").relative().size_full().min_w(0).pl(left).pr(right)
      .on_size_change(({ width }, cx) => {
        if (width === this.rowWidth) return;
        this.rowWidth = width;
        cx.notify();
      })
      .on_window_mouse_move(e => { if (e.pressed_button !== "left") this.pressed = null; })
      .on_mouse_up("left", () => { this.pressed = null; })
      .on_scroll_wheel((e, cx) => { this.wheel(e); this.measure(cx); })
      .when(Boolean(sidebar?.hidden), el => el.child(h_flex().h(TAB_HEIGHT).self_end().flex_none().items_center()
        .child(Button.new("restore-sidebar").size(28).flex_none().flex().items_center().justify_center().rounded(6)
          .text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)).focus(s => s.bg(t.selected))
          .accessibility_label("Show sidebar").tooltip("Show sidebar").on_mouse_down("left", stop)
          .on_click(toggleSidebar).child(svg("mods/workspace-chrome/sidebar.svg").size(15)).relative()
          .when(Boolean(hintBadge(t, "layout.toggle:sidebar")), el => el.child(hintBadge(t, "layout.toggle:sidebar"))))))
      .when(hiddenLeft.length > 0, el => el.child(more("left", hiddenLeft)))
      .child(div().relative().flex_initial().min_w(0).h_full()
        .child(h_flex().id("tab-scroll").h_full().items_end().overflow_x_scroll().track_scroll(this.scroll)
          .on_size_change((_size, cx) => { if (active >= 0) { this.scroll.scroll_to_item(active); cx.notify(); } this.measure(cx); })
          .children(shown.map(item)))
        .when(hiddenLeft.length > 0, el => el.child(fade("left")))
        .when(hiddenRight.length > 0, el => el.child(fade("right"))))
      .when(hiddenRight.length > 0, el => el.child(more("right", hiddenRight)))
      .child(div().h(TAB_HEIGHT).self_end().flex_none().flex().items_center()
        .child(button("tab-new", svg("mods/workspace-chrome/plus.svg").size(15), "New tab", () => openOverlay({ mod: "new-menu", kind: "popup", width: 250, height: 512 }), false, 28, "tab.new")))
      .child(div().flex_1())
      .child(h_flex().h(TAB_HEIGHT).self_end().flex_none().items_center()
        .when(Boolean(movesButton()), el => el.child(movesButton()))
        .child(deployButton())
        .child(awakeButton())
        .when(panelIcons && enabled.includes("files"), el => el.child(panelButton("files", "Files", "mods/files/file.svg")))
        .when(panelIcons && enabled.includes("changes"), el => el.child(panelButton("changes", "Changes", "mods/changes/changes.svg")))
        .when(w?.buttons, el => el.child(h_flex().ml(compact ? 0 : 16).gap(compact ? 4 : 8).flex_none()
          .child(button("minimize", windowIcon("min"), "Minimize", () => run("window.minimize"), !windows, captionSize, "window.minimize"))
          .child(button("maximize", windowIcon(w.maximized ? "restore" : "max"), w.maximized ? "Restore" : "Maximize", () => run("window.maximize"), !windows, captionSize))
          .child(button("close-window", windowIcon("close"), "Close window", () => run("window.close"), !windows, captionSize)))));
  }
}
