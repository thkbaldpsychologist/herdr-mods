// Changed from Herdr's `picker` mod (0.1.21, Apache-2.0); see NOTICE.
// Go to a tab. Drops from the Terminals layout's space chip (popup, at: "top"). Spaces with
// something that needs you come first, quiet spaces (no agent running)
// fold into "earlier". Type to filter, ↑/↓ and Enter to go, ctrl+d to close
// a tab, Esc to leave. Last rows: new work (a tab here, a space on this
// computer or on each connected machine).
//
// With 2+ characters typed, a "Conversations" section follows: past agent conversations that
// match, from every memex machine (engine.js), streaming in machine by machine. Enter goes to the
// agent still running that conversation, or resumes it in a new tab on its machine. The last row
// hands what is typed to a new agent that looks after the others ("Ask AI", ⌘↩ from anywhere in
// the list; the continue-in mod's ask mode). The one before it opens memex's own TUI with the query (the history-search mod does the same without one, ⌘⇧F).

import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { agents, spaces, terminals, run, hc, theme, settings, props, closeOverlay, openOverlay, shared, setShared } from "herdr";
import { HistoryEngine } from "./engine.js";
import { SOURCES, groupConversations, snippetParts, relativeAge, folderName } from "./core.js";

// Conversations shown, and the hits asked of each machine (one per session) to fill them.
const SHOWN = 8;
const ASKED = 30;
const MIN_QUERY = 2;
const FIXED_ROWS = new Set(["head", "conv-head", "conv-note", "conv-why"]); // rows you can't land on
const pickableOf = (rows) => rows.filter((r) => !FIXED_ROWS.has(r.kind));

const MARK = { ansi6: "#22a99a", ansi3: "#e3814f", ansi4: "#5b8def", ansi5: "#8b7cf6", ansi2: "#3fae6a", ansi1: "#d9649a" };

// Space colors, kept by space id in shared "space.colors": a theme
// color name ("ansi6") or a picked #rrggbb. A space seen without one gets
// the theme color fewest spaces use, once; every mod does the same in the
// same order, so they agree, and adding or renaming spaces moves nothing.
const PROJECT_COLORS = ["ansi6", "ansi3", "ansi4", "ansi5", "ansi2", "ansi1"];
function spaceColors() {
  const ids = new Set(spaces().map((p) => p.id));
  const kept = Object.fromEntries(Object.entries(shared("space.colors") ?? {}).filter(([id]) => ids.has(id)));
  let changed = Object.keys(kept).length !== Object.keys(shared("space.colors") ?? {}).length;
  for (const p of spaces()) {
    if (kept[p.id] || p.name === "~") continue;
    const uses = (c) => Object.values(kept).filter((v) => v === c).length;
    kept[p.id] = PROJECT_COLORS.reduce((best, c) => (uses(c) < uses(best) ? c : best));
    changed = true;
  }
  if (changed) setShared("space.colors", kept);
  return kept;
}
function spaceColor(t, p) {
  if (p.name === "~") return t.dim;
  const c = spaceColors()[p.id] ?? PROJECT_COLORS[0];
  return c.startsWith("#") ? c : (MARK[c] ?? t[c]);
}

// Keep the whole leading emoji in the avatar (same rule in spaces and picker).
// Newer pictographs such as 🖥 may be drawn as emoji without VS16. A trailing
// selector, modifier or joiner can signal that we matched only part of a glyph.
const EMOJI = /^(?:[#*0-9]\uFE0F?\u20E3|\p{Regional_Indicator}{2}|(?:\p{Emoji_Presentation}|(?=[\u{1F000}-\u{1FFFF}])\p{Extended_Pictographic}|\p{Extended_Pictographic}(?=\uFE0F)|\p{Emoji_Modifier_Base}(?=\p{Emoji_Modifier}))\uFE0F?[\p{Emoji_Modifier}\u{E0020}-\u{E007F}]*(?:\u200D\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?)*)(?![\p{Grapheme_Extend}\p{Emoji_Modifier}\u200D])/u;
// A tab still called "1", "2"… (or never named) shows what its agent is working on instead,
// as the sidebar does: the terminal title the program set, minus its spinner glyph.
function tabTitle(ctx, mine) {
  if (ctx.named && !/^\d+$/.test(ctx.name)) return ctx.name;
  for (const a of mine) {
    if (a.pane_name) return a.pane_name;
    const live = (a.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, "").trim();
    if (live && !/^[~/]/.test(live) && live !== a.program?.name && live.toLowerCase() !== a.program?.key && !live.includes("@") && !/^\d+$/.test(live)) return live;
  }
  return ctx.name;
}

function spaceAvatar(name) {
  return EMOJI.exec(name)?.[0] ?? ([...name][0]?.toUpperCase() ?? "?");
}

export default class Picker extends View {
  init(_props, cx) {
    this.filter = "";
    this.sessionRows = new Map();
    this.input = InputState.new({ placeholder: "Go to a tab, an agent or a past conversation, or ask AI…" });
    this.input.on("change", (_e, cx) => {
      this.filter = this.input.value();
      this.searchConversations(cx);
      this.moved = false;
      const rows = pickableOf(this.rows());
      const tab = rows.findIndex((r) => r.kind === "ctx");
      this.at = !this.filter ? 0 : tab >= 0 ? tab : Math.max(0, rows.findIndex((r) => r.kind === "ask"));
      cx.notify();
    });
    this.input.on("submit", (e, cx) => (e?.secondary ? this.askAI(true) : this.go(pickableOf(this.rows())[this.at], cx)));
    this.engine = new HistoryEngine();
    this.searchSeq = 0;
    this.found = null; // { query, groups, machines, done }
    this.opening = null;
    this.openError = null;
    this.confirming = null; // a conversation that needs a second Enter
    this.input.focus();
    // Opened with props { query }: starts with it typed.
    const start = String(props()?.query ?? "");
    if (start) {
      this.input.set_value(start);
      this.filter = start;
      this.searchConversations(cx);
    }
    cx.timer.after(600, () => this.input.focus());
    this.at = null;
    this.scroll = 0;
    this.showEarlier = false;
    this.machines = [];
    this.handle = cx.focus_handle();
    cx.spawn(async (cx) => {
      try {
        const r = await hc(["machine", "ls", "--json"]);
        if (r.code === 0) this.machines = (JSON.parse(r.stdout).machines ?? []).filter((m) => m.state === "connected" && !m.temporary).map((m) => m.name);
      } catch {}
      cx.notify();
    });
  }

  close() {
    closeOverlay(props().overlay);
  }

  get query() {
    const q = this.filter.trim();
    return Array.from(q).length >= MIN_QUERY ? q : "";
  }

  // Asks memex once typing pauses for 300 ms. Results for an older query never show.
  searchConversations(cx) {
    const seq = ++this.searchSeq;
    const query = this.query;
    this.openError = this.confirming = null;
    this.found = query ? { query, groups: [], machines: [], done: false } : null;
    if (!query) return;
    cx.timer.after(300, (cx) => {
      if (seq !== this.searchSeq) return;
      cx.spawn(async (cx) => {
        const current = () => seq === this.searchSeq;
        // Titles and folders, looked up as each machine answers instead of after the slowest one,
        // and remembered so a later answer (or the next letter typed) doesn't blank them again.
        const annotate = async (groups) => {
          for (const c of groups) if (this.sessionRows.has(c.key)) c.row = this.sessionRows.get(c.key);
          const missing = groups.filter((c) => c.row === undefined);
          if (!missing.length) return;
          await this.engine.annotate(missing);
          for (const c of missing) {
            if (c.row) this.sessionRows.set(c.key, c.row);
            const shown = this.found?.groups.find((g) => g.key === c.key);
            if (shown && shown.row === undefined) shown.row = c.row;
          }
          if (current()) cx.notify();
        };
        await this.engine.search(query, { limit: ASKED, perSession: 1 }, (u) => {
          if (!current()) return;
          const groups = groupConversations(u.results);
          const machines = u.machines.map((m) => ({ ...m, count: groups.filter((c) => c.machine === m.id).length }));
          const shown = groups.slice(0, SHOWN);
          annotate(shown).catch(() => {});
          this.keepSelection(() => { this.found = { query, groups: shown, machines, done: u.done }; });
          cx.notify();
        });
      });
    });
  }

  // Results arriving can reorder the section: stay on the row the person is on.
  keepSelection(change) {
    const before = pickableOf(this.rows());
    const row = before[this.at];
    change();
    // No open tab matches and nothing was picked by hand: Enter goes to the best conversation, or to
    // "Ask AI" when there is none, not to "new tab".
    if (!this.moved && !before.some((r) => r.kind === "ctx")) {
      const now = pickableOf(this.rows());
      const first = now.findIndex((r) => r.kind === "conv");
      this.at = first >= 0 ? first : Math.max(0, now.findIndex((r) => r.kind === "ask"));
      return;
    }
    if (row?.kind !== "conv" && row?.kind !== "memex") return;
    const next = pickableOf(this.rows());
    const i = next.findIndex((r) => r.kind === row.kind && (r.kind === "memex" || r.c.key === row.c.key));
    if (i >= 0) this.at = i;
  }

  openConversation(c, cx) {
    if (this.opening) return;
    this.opening = c.key;
    this.openError = null;
    const i = pickableOf(this.rows()).findIndex((r) => r.kind === "conv" && r.c.key === c.key);
    if (i >= 0) this.at = i;   // "Enter again" is about the one that was clicked
    cx.notify();
    cx.spawn(async (cx) => {
      let plan;
      try { plan = await this.engine.open(c, this.confirming === c.key); } catch (e) { plan = { kind: "none", reason: String(e?.message ?? e) }; }
      if (plan.kind === "focus" || plan.kind === "resume") return this.close();
      this.opening = null;
      this.confirming = plan.kind === "confirm" ? c.key : null;
      this.openError = plan.reason;
      this.errorKey = c.key;
      cx.notify();
    });
  }

  rows() {
    const f = this.filter.toLowerCase();
    const all = agents();
    const live = terminals().filter((x) => x.state === "live");
    const teamOf = (addrs) => {
      let n = 0;
      const walk = (a) => live.filter((x) => x.parent === a).forEach((k) => (n++, walk(k.address)));
      addrs.forEach(walk);
      return n;
    };
    const groups = spaces().map((w) => {
      const ctxs = w.tabs
        .map((ctx) => {
          const mine = all.filter((a) => a.tab === ctx.id);
          return { w, ctx, mine, title: tabTitle(ctx, mine), team: teamOf(mine.map((a) => a.address)) };
        })
        .filter((c) => !f || [w.name, c.ctx.name, c.title, ...c.mine.map((a) => a.program?.name ?? "")].join(" ").toLowerCase().includes(f));
      return { w, ctxs };
    });
    const busy = groups.filter((p) => p.w.status && p.ctxs.length);
    const quiet = groups.filter((p) => !p.w.status && p.ctxs.length);
    busy.sort((a, b) => (b.w.status === "blocked") - (a.w.status === "blocked"));
    const out = [];
    const add = (p) => {
      out.push({ kind: "head", w: p.w });
      for (const c of p.ctxs) out.push({ kind: "ctx", ...c });
    };
    busy.forEach(add);
    if (quiet.length) {
      out.push({ kind: "earlier", count: quiet.length });
      if (this.showEarlier || f) quiet.forEach(add);
    }
    out.push({ kind: "new" });
    out.push({ kind: "space", machine: null });
    for (const m of this.machines) out.push({ kind: "space", machine: m });
    if (this.found) {
      out.push({ kind: "conv-head" });
      // Why one didn't open stands right under it: at the end of the list it was out of view.
      for (const c of this.found.groups) {
        out.push({ kind: "conv", c });
        if (this.openError && this.errorKey === c.key) out.push({ kind: "conv-why", text: this.openError });
      }
      if (this.found.done && !this.found.groups.length) out.push({ kind: "conv-note", text: "No conversation has these words" });
      out.push({ kind: "memex", query: this.found.query }); // drawn under the list, always in view
    }
    if (this.query) out.push({ kind: "ask", text: this.query }); // likewise
    return out;
  }

  go(r, cx) {
    if (!r) return;
    if (r.kind === "earlier") {
      this.at = pickableOf(this.rows()).findIndex(r => r.kind === "earlier");
      this.showEarlier = !this.showEarlier;
      this.input.focus();
      cx.notify();
      return;
    }
    if (r.kind === "conv") return this.openConversation(r.c, cx);
    if (r.kind === "memex") {
      this.engine.openMemex(r.query);
      return this.close();
    }
    if (r.kind === "ask") return this.askAI(false);
    this.close();
    if (r.kind === "ctx") run("tab.select", { id: r.ctx.id });
    else if (r.kind === "new") run("tab.new");
    else if (r.kind === "space") run("space.new", { machine: r.machine ?? "" });
  }

  // A new agent with what is typed: at once with the last agent and model (now), or after choosing them.
  askAI(now) {
    const ask = this.query;
    if (!ask) return;
    this.close();
    openOverlay({ mod: "continue-in", kind: "dialog", width: 700, height: 560, props: { ask, go: now } });
  }

  glyph(t, st) {
    if (st === "working") return svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900);
    return div().w(12).flex_none().text_color(t[st] ?? t.dim).child(st === "idle" ? "○" : st ? "●" : "·");
  }

  conversationsHead(t) {
    const state = (m) => {
      const on = h_flex().id(`pk-conv-${m.id}`).flex_none().gap(4).items_center().font_medium().child(m.label);
      if (m.status === "searching") return on.child(svg("mods/workspace-chrome/spinner.svg").size(10).text_color(t.dim).spin(900));
      if (m.status === "error") return on.text_color(t.blocked).tooltip(m.error || "memex couldn't search this machine").child("!");
      return on.child(String(m.count));
    };
    return h_flex().h(32).px(10).pt(10).pb(3).gap(10).items_center().text_size(11).font_semibold().text_color(t.dim)
      .child("Conversations").child(div().flex_1())
      .children(this.found.machines.map(state));
  }

  conversationRow(t, r, on) {
    const { c } = r;
    const source = SOURCES[c.source];
    const label = String(c.row?.label ?? "").replace(/\s+/g, " ").trim();
    const folder = folderName(c.row?.cwd) || c.project || "";
    const machine = c.machine === "local" ? null : this.found.machines.find((m) => m.id === c.machine)?.label ?? c.machine;
    const ink = t.ansi12 ?? t.accent;
    const hit = c.best;
    const s = snippetParts(hit);
    const opening = this.opening === c.key;
    return v_flex().id(`pk-conv-${c.key}`).mx(4).px(10).h(46).justify_center().gap(2).rounded(7).cursor_pointer()
      .when(on, (el) => el.bg(t.hover))
      .hover((st) => st.bg(t.hover))
      .tooltip([source?.name ?? c.source, machine ?? "This Mac", c.row?.cwd ?? c.project, String(hit.ts ?? "").slice(0, 10)].filter(Boolean).join(" · "))
      .on_click((_e, cx) => this.go(r, cx))
      .child(h_flex().gap(7).items_center()
        .child(source ? image(source.icon).size(13).flex_none() : div().w(13).flex_none().text_color(t.dim).child("●"))
        .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(label || folder || "Conversation"))
        .when(Boolean(machine), (el) => el.child(h_flex().flex_none().h(17).px(5).gap(3).items_center().rounded(5)
          .bg(ink + "26").text_color(ink).text_size(10.5).font_semibold()
          .child(svg("mods/workspace-chrome/server.svg").size(11)).child(machine)))
        .when(Boolean(folder), (el) => el.child(h_flex().flex_none().max_w(150).gap(3).items_center().text_size(11).text_color(t.muted)
          .child(svg("mods/workspace-chrome/folder.svg").size(10).flex_none()).child(div().min_w(0).truncate().child(folder))))
        .child(opening
          ? svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.accent).spin(900)
          : div().flex_none().text_size(11).text_color(t.dim).child(relativeAge(c.ts))))
      .child(h_flex().pl(20).min_w(0).items_center().text_size(11.5).text_color(t.dim).overflow_hidden()
        .child(div().flex_none().mr(6).text_color(t.muted).child(hit.role === "user" ? "You" : hit.role === "assistant" ? "AI" : "Tool"))
        .when(Boolean(s.before), (el) => el.child(div().flex_none().child(s.before)))
        .when(Boolean(s.match), (el) => el.child(div().flex_none().px(2).rounded(3).bg(t.accent + "33").text_color(t.foreground).child(s.match)))
        .child(div().flex_1().min_w(0).truncate().child(s.after)));
  }

  render() {
    const t = theme();
    const all = this.rows();
    const pickable = pickableOf(all);
    const rows = all.filter((r) => r.kind !== "memex" && r.kind !== "ask");
    const ask = all.find((r) => r.kind === "ask");
    const memex = all.find((r) => r.kind === "memex");
    // Opens on where you are.
    if (this.at === null) this.at = Math.max(0, pickable.findIndex((r) => r.kind === "ctx" && r.w.active && r.ctx.active));
    this.at = Math.min(this.at, pickable.length - 1);
    const sel = pickable[this.at];
    // One continuous strip: each row (and the group title before it) at a fixed
    // y. Scrolling moves the strip only as far as it takes to keep the selected
    // row in view, so the arrows can't run the selection off the list.
    const H = { head: 29, earlier: 35, new: 36, ctx: 32, space: 32, "conv-head": 32, conv: 48, "conv-note": 28, "conv-why": 38 };
    const tops = [];
    let y = 0;
    rows.forEach((r) => { tops.push(y); y += H[r.kind] ?? 32; });
    const total = y;
    const cap = this.found ? 520 : 320; // room for conversations; the picker alone stays as it was
    const height = Math.min(cap, this.listHeight ?? cap);
    const fixed = total > height;
    const maxScroll = Math.max(0, total - height);
    this.scroll = Math.max(0, Math.min(this.scroll, maxScroll));
    const si = rows.indexOf(sel);
    if (si >= 0) {
      if (tops[si] < this.scroll) this.scroll = tops[si];
      const end = tops[si] + (H[sel.kind] ?? 32) + (rows[si + 1]?.kind === "conv-why" ? H["conv-why"] : 0);
      if (end > this.scroll + height) this.scroll = end - height;
    }
    const place = (el, i) =>
      fixed
        ? el.absolute().left(0).right(0).top(tops[i] - this.scroll).bottom(height - (tops[i] + (H[rows[i].kind] ?? 32) - this.scroll))
        : el;
    const visible = (i) => !fixed || (tops[i] + (H[rows[i].kind] ?? 32) > this.scroll && tops[i] < this.scroll + height);

    const row = (r) => {
      if (r.kind === "head") {
        return h_flex()
          .px(10)
          .pt(10)
          .pb(3)
          .gap(8)
          .items_center()
          .text_size(11)
          .font_semibold()
          .text_color(t.dim)
          .child(h_flex().size(18).rounded(5).bg(spaceColor(t, r.w)).items_center().justify_center().text_size(10.5).font_bold().text_color("#ffffff").child(spaceAvatar(r.w.name)))
          .child(r.w.name);
      }
      if (r.kind === "earlier") {
        return h_flex()
          .id("pk-earlier")
          .mt(6)
          .px(10)
          .py(6)
          .border_t(1)
          .border_color(t.border)
          .text_size(12)
          .text_color(t.dim)
          .cursor_pointer()
          .when(r === sel, (el) => el.bg(t.hover).text_color(t.foreground))
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => this.go(r, cx))
          .child(`earlier: ${r.count} quiet space${r.count > 1 ? "s" : ""} ${this.showEarlier ? "▴" : "▾"}`);
      }
      const on = r === sel;
      if (r.kind === "conv-head") return this.conversationsHead(t);
      if (r.kind === "conv-note") return div().mx(14).h(28).truncate().text_size(12).text_color(t.dim).child(r.text);
      if (r.kind === "conv-why") return div().ml(34).mr(14).h(38).pt(2).overflow_hidden().text_size(11.5).line_height(1.35).text_color(t.blocked).child(r.text);
      if (r.kind === "conv") return this.conversationRow(t, r, on);
      if (r.kind === "memex") {
        return h_flex().id("pk-memex").flex_none().mx(4).px(10).h(32).gap(8).items_center().rounded(7).text_color(t.muted).cursor_pointer()
          .when(on, (el) => el.bg(t.hover))
          .hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => this.go(r, cx))
          .child(svg("mods/workspace-chrome/search.svg").size(13).flex_none().text_color(t.dim))
          .child(div().min_w(0).truncate().child(`Open memex for '${r.query}'…`));
      }
      if (r.kind === "ask") {
        return h_flex().id("pk-ask").flex_none().mx(4).px(10).h(36).gap(8).items_center().rounded(7).bg(t.accent + (on ? "33" : "1a")).cursor_pointer()
          .hover((s) => s.bg(t.accent + "33"))
          .tooltip("A new agent that can see, search and message all the others. Enter: choose agent and model first. ⌘↩: start now.")
          .on_click((_e, cx) => this.go(r, cx))
          .child(div().w(13).flex_none().text_center().text_color(t.accent).child("✦"))
          .child(div().flex_none().font_medium().text_color(t.foreground).child("Ask AI"))
          .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(r.text))
          .child(div().flex_none().text_size(11).text_color(t.accent).child("⌘↩"));
      }
      if (r.kind === "new" || r.kind === "space") {
        const label = r.kind === "new" ? "new tab" : r.machine ? `new space on ${r.machine}` : "new space";
        return h_flex()
          .id(r.kind === "new" ? "pk-new" : `pk-space-${r.machine ?? "here"}`)
          .mx(4)
          .when(r.kind === "new", (el) => el.mt(4))
          .px(10)
          .h(32)
          .items_center()
          .rounded(7)
          .gap(8)
          .text_color(t.muted)
          .cursor_pointer()
          .when(on, (el) => el.bg(t.hover))
          .hover((s) => s.bg(t.hover))
          .on_click(() => this.go(r))
          .child(div().w(12).child("+"))
          .child(label);
      }
      const who = r.mine.map((a) => a.program?.name ?? "agent").join(" · ");
      const here = r.w.active && r.ctx.active;
      return h_flex()
        .id(`pk-${r.ctx.id}`)
        .mx(4)
        .px(10)
.h(32)
        .rounded(7)
        .gap(10)
        .items_center()
        .cursor_pointer()
        .when(on, (el) => el.bg(t.hover))
        .hover((s) => s.bg(t.hover))
        .on_click(() => this.go(r))
        .child(this.glyph(t, r.ctx.status))
        .child(div().flex_1().truncate().text_color(t.foreground).when(here, (d) => d.font_semibold()).child(r.title ?? r.ctx.name))
        .when(r.ctx.status === "blocked", (el) => el.child(div().text_size(11).text_color(t.blocked).child("needs you")))
        .when(r.ctx.status === "done", (el) => el.child(div().text_size(11).text_color(t.done).child("finished")))
        .child(div().text_size(11).text_color(t.dim).child(who + (r.team ? `  +${r.team}` : "")));
    };

    return v_flex()
      .id("picker")
      .track_focus(this.handle)
      .w_full()
      .max_h_full()
      .min_h(0)
      .p(18)
      .gap(10)
      .bg(t.popover)
      .text_size(13)
      .on_key_down((e, cx) => {
        const k = e.key;
        if (k === "escape") return this.close();
        if (k === "down" || k === "up") this.moved = true;
        if (k === "down") this.at = (this.at + 1) % pickable.length;
        else if (k === "up") this.at = (this.at + pickable.length - 1) % pickable.length;
        else if (k === "d" && e.modifiers.control) {
          if (sel?.kind === "ctx") {
            this.close();
            run("tab.close", { id: sel.ctx.id });
          }
        } else return;
        cx.stop_propagation();
        cx.notify();
      })
      .child(h_flex().items_center().child(div().flex_1().text_size(15).font_semibold().text_color(t.foreground).child("Go to…")).child(div().id("picker-esc").px(6).py(2).rounded(5).text_size(11).text_color(t.dim).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click(() => this.close()).child("Esc")))
      .child(
        h_flex().h(36).flex_none().px(10).gap(8).items_center().rounded(9).border_1().border_color(t.accent).bg(t.background)
          .child(svg("mods/workspace-chrome/search.svg").size(15).text_color(t.dim))
          .child(Input.new(this.input).flex_1().h_full().text_size(12.8).text_color(t.foreground)),
      )
      .child(
        v_flex()
          .id("pk-list")
          .on_size_change((size, cx) => {
            this.listHeight = size.height / settings().zoom;
            cx.notify();
          })
          .h(Math.min(cap, total))
          .min_h(0)
          .mb(6)
          .when(fixed, (el) =>
            el.overflow_hidden().on_scroll_wheel((e, cx) => {
              this.scroll = Math.max(0, Math.min(this.scroll - e.delta.y, maxScroll));
              // The selection follows the wheel, so the next frame doesn't scroll back to it.
              while (this.at < pickable.length - 1 && tops[rows.indexOf(pickable[this.at])] < this.scroll) this.at++;
              while (this.at > 0 && tops[rows.indexOf(pickable[this.at])] + (H[pickable[this.at].kind] ?? 32) > this.scroll + height) this.at--;
              cx.notify();
            }))
          .children(rows.map((r, i) => (visible(i) ? place(row(r), i) : null)).filter(Boolean)),
      )
      .when(Boolean(memex), (el) => el.child(row(memex)))
      .when(Boolean(ask), (el) => el.child(row(ask)));
  }
}
