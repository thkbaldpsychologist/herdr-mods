// Reply with a quote: select text in any terminal (an agent's answer, say), press ⌘R or the
// pane header's Reply, write a comment, and it goes back to that terminal's program as
//   > the selected text
//
//   your comment
// Send (⌘↩) pastes it and presses Enter through hc, which works for every agent and for
// terminals on other machines. Insert (⌘I) only pastes it into the prompt, so you can add more
// quotes before sending yourself. It goes to the terminal it was selected in unless the person picks
// another one ("To", ⌘K): any open agent here or on another machine, or a new agent (continue-in's "New
// task", which gets the quote and the comment through ~/.herdr-handoff/inbox). Opened by keys.json ("mod.open:reply-quote": the focused
// terminal) or by sheet-pane-guarded / menu-guarded with props { terminal }.

import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, TextareaState, Textarea, InputState, Input } from "gpui-base";
import { agents, panes, terminals, focused, terminalRows, run, exec, appHome, home, props, closeOverlay, openOverlay, notify, theme, settings } from "herdr";

// Herdr does not let mods read the clipboard directly; macOS pbpaste does it for us.
// Herdr runs it without a locale, and pbpaste then turns every non-ASCII character into "?": force UTF-8.
const clipboardText = () => exec("/usr/bin/env", ["LANG=en_US.UTF-8", "LC_ALL=en_US.UTF-8", "/usr/bin/pbpaste"], { timeout: 3000 }).then(r => (r?.stdout ?? "").replace(/\r\n?/g, "\n"), () => "");
import { readSelection, replyText, tidy, matches } from "./selection.js";
import { keyFor } from "./hints.js";

const CLIP = `${appHome()}/mods/reply-quote/bin/clip`;

// Says something to an agent as the person. `hc send` to another machine wraps the text in <hc from="…">, so
// there a slash command would be plain text and the agent would try to answer "the sender". Same result as exec.
async function say(address, text) {
  const call = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "terminal.send", params: { terminal: address, text } });
  const r = await exec("sh", ["-c", 'PATH="$PATH:$HOME/.local/bin"; unset HC_TERMINAL_ID; printf "%s\\n" "$1" | hc connect', "sh", call], { timeout: 90000 });
  let out = null;
  try { out = JSON.parse(r.stdout.split("\n")[0]); } catch { out = null; }
  const e = out?.error;
  return out?.result ? { code: 0, stdout: "", stderr: "" } : { code: 1, stdout: "", stderr: e ? [e.message, e.data?.hint].filter(Boolean).join(": ") : r.stderr.trim() || "It didn't go through." };
}

const PICK_KEY = "k", ROWS = 8, ROW = 34;
const machineOf = (address) => (address?.includes("/") ? address.split("/")[0] : null);
// Its tab's name; tabs that are only numbered go by what the agent says it is doing.
const tabOf = (a) => (a?.tab_name && !/^\d+$/.test(a.tab_name) ? a.tab_name : null);
const labelOf = (a) => a.pane_name || tabOf(a) || a.title?.replace(/^[^\p{L}\p{N}]+/u, "") || a.space_name || "untitled";
const programIcon = (p, size, color) => (!p?.icon ? svg("mods/workspace-chrome/terminal.svg").size(size).flex_none().text_color(color) : p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none());

export default class ReplyQuote extends View {
  init(_props, cx) {
    const p = props() ?? {};
    this.overlay = p.overlay ?? null;
    const f = focused();
    this.terminal = p.terminal ?? f?.terminal ?? null;
    const selection = p.terminal ? terminals().find(term => term.address === p.terminal)?.selection : f?.selection;
    this.to = this.terminal;      // where it goes
    this.picking = false;
    this.at = 0;
    this.top = 0;
    this.quote = this.terminal && selection
      ? readSelection((from, count) => terminalRows(this.terminal, from, count), selection)
      : null;
    // Programs that take the mouse (Claude Code's fullscreen view, for one) keep their own
    // selection, which Herdr can't see: quote what they copied to the clipboard instead.
    this.fromClipboard = false;
    // Codex holds a selection without copying it until ⌃C (its footer says so) unless its config has
    // copy_on_select = "always": the clipboard would then be some older text, so don't quote that.
    this.notCopied = !this.quote && this.selectionNotCopied();
    this.loadingClip = !this.quote && !this.notCopied;
    if (this.loadingClip) {
      clipboardText().then((clip) => {
        this.loadingClip = false;
        if (!this.quote && clip.trim()) { this.quote = tidy(clip.split("\n")); this.fromClipboard = true; cx.timer.after(50, () => this.input?.focus()); }
        cx.notify();
      });
    }
    this.sending = false;
    this.slow = false;
    this.error = null;
    this.handle = cx.focus_handle();
    this.inputFocused = true;
    this.input = TextareaState.new({ placeholder: "Your comment…", rows: 5 });
    this.input.set_soft_wrap(true);
    this.input.on("change", (_e, cx) => { if (this.error) { this.error = null; cx.notify(); } });
    // The textarea takes ⌘↩ itself and reports it as "submit"; a plain Enter stays a new line.
    this.input.on("submit", (e, cx) => { if (e?.secondary) this.submit(cx, true); });
    this.input.on("focus", (_e, cx) => { this.inputFocused = true; cx.notify(); });
    this.input.on("blur", (_e, cx) => { this.inputFocused = false; cx.notify(); });
    this.names = {};              // machine -> what the person calls it
    exec("hc", ["machine", "ls", "--json"], { timeout: 8000 }).then((x) => { for (const m of JSON.parse(x.stdout).machines ?? []) this.names[m.name] = m.target || m.name; cx.notify(); }).catch(() => null);
    this.find = InputState.new({ placeholder: "Find an agent…" });
    this.find.on("change", (_e, cx) => { this.at = 0; this.top = 0; cx.notify(); });
    this.find.on("submit", (_e, cx) => this.pick(this.choices()[this.at], cx));
    if (this.quote) {
      this.input.focus();
      cx.timer.after(400, () => this.input.focus());
    } else this.handle.focus();
  }

  selectionNotCopied() {
    const total = this.terminal ? terminalRows(this.terminal, 0, 1)?.total : null;
    const rows = total ? terminalRows(this.terminal, Math.max(0, total - 4), 4)?.rows ?? [] : [];
    return rows.some(row => /^\s*(?:[\^⌃]c|ctrl\+c) copy\b/i.test(row.cells.map(c => c.text || " ").join("")));
  }

  // An agent or terminal in words: its name, its tab, and its machine when it isn't this one.
  target(address) {
    const a = agents().find(x => x.address === address);
    const program = a?.program ?? panes().find(x => x.terminal === address)?.program;
    return { name: program?.name ?? "terminal", tab: a ? labelOf(a) : null, machine: machineOf(address), program, status: a?.status ?? null };
  }

  // What "To" offers: where the text came from, the other agents, a new one.
  choices() {
    const words = this.find.value().trim();
    const here = agents().find(a => a.address === this.terminal);
    const others = agents().filter(a => a.address !== this.terminal).sort((a, b) => (b.seq ?? 0) - (a.seq ?? 0));
    const rows = [
      { id: this.terminal, agent: here, own: true, text: `${here ? labelOf(here) : ""} ${this.target(this.terminal).name} back reply` },
      ...others.map(a => ({ id: a.address, agent: a, text: `${labelOf(a)} ${a.program?.name ?? a.app ?? ""} ${machineOf(a.address) ?? ""} ${this.names[machineOf(a.address)] ?? ""} ${a.space_name ?? ""} ${a.title ?? ""}` })),
    ].filter(x => matches(x.text, words));
    return [...rows, { id: "new", text: "" }];
  }

  openPicker(cx) {
    if (this.sending) return;
    this.picking = true;
    this.find.set_value("");
    this.at = Math.max(0, this.choices().findIndex(x => x.id === this.to));
    this.top = 0;
    this.error = null;
    cx.timer.after(30, () => this.find?.focus());
    cx.notify();
  }

  closePicker(cx) {
    this.picking = false;
    cx.timer.after(30, () => this.input?.focus());
    cx.notify();
  }

  pick(row, cx) {
    if (!row) return;
    if (row.id === "new") { this.newAgent(cx); return; }
    this.to = row.id;
    this.closePicker(cx);
  }

  // A new agent: the "New task" window asks which, where and with which model; it already has the words.
  newAgent(cx) {
    if (this.sending) return;
    this.sending = true;
    const from = this.target(this.terminal), comment = this.input.value();
    const dir = `${home()}/.herdr-handoff/inbox/${Date.now()}-reply`;
    cx.spawn(async (cx) => {
      const r = await exec("sh", ["-c", 'umask 077; mkdir -p "$1/files" && printf "%s" "$2" > "$1/text.txt" && printf "%s" "$3" > "$1/source.json"', "sh", dir, this.quote, JSON.stringify({ app: `${from.name}${from.tab ? ` ("${from.tab}")` : ""}` })], { timeout: 5000 }).catch(e => ({ code: 1, stderr: String(e) }));
      this.sending = false;
      if (r.code !== 0) { this.picking = false; this.error = `Couldn't set the text aside: ${r.stderr}`; cx.notify(); return; }
      openOverlay({ mod: "continue-in", kind: "dialog", width: 700, height: 680, props: { inbox: dir, prompt: comment } });
      this.close();
    });
  }

  close() {
    this.input.release();
    this.find.release();
    this.input = this.find = null;
    closeOverlay(this.overlay);
  }

  // Sent to another agent: the person stays where they were reading, and can go there with a click.
  done(inserted = false) {
    const { to } = this, who = this.target(to);
    run("terminal.clear_selection", { terminal: this.terminal });
    run("pane.focus", { terminal: inserted ? to : this.terminal });
    if (to !== this.terminal && !inserted) notify({ title: `Sent to ${who.name}`, body: [who.tab, this.names[who.machine] ?? who.machine].filter(Boolean).join(" · ") || "Click to go there.", level: "success", timeout: 6000, action: { name: "pane.focus", args: { terminal: to } } });
    this.close();
  }

  submit(cx, send) {
    if (this.sending || !this.quote || this.picking) return;
    const who = this.target(this.to), away = this.to !== this.terminal;
    if (away && !agents().some(a => a.address === this.to)) { this.error = "That agent is closed now. Pick another one."; cx.notify(); return; }
    if (away && who.status === "blocked") { this.error = `${who.name} is waiting for your answer to something; this could be taken as that answer. Answer it there first.`; cx.notify(); return; }
    const comment = this.input.value().trim();
    if (send && !comment) {
      this.error = "Write a comment first, or use Insert to put just the quote in the prompt.";
      cx.notify();
      return;
    }
    const from = this.target(this.terminal);
    const text = replyText(this.quote, comment, away ? `From ${from.name}${from.tab ? `, "${from.tab}"` : ""}${from.machine !== who.machine ? ` on ${from.machine ? this.names[from.machine] ?? from.machine : "my Mac"}` : ""}:` : null);
    if (!send) {
      // Paste into the prompt without pressing Enter. Herdr can only paste the clipboard, so bin/clip
      // sets everything on it aside (images too) and puts it back once the paste is through.
      this.sending = true;
      cx.notify();
      // Not in the mod folder: a new file there reloads the mod halfway through.
      const kept = `${home()}/.herdr-handoff/clipboard/${Date.now()}`;
      const terminal = this.to;
      cx.spawn(async (cx) => {
        try {
          const swap = await exec(CLIP, ["swap", kept, text], { timeout: 5000 });
          if (swap.code !== 0) throw new Error("couldn't use the clipboard");
          run("pane.focus", { terminal });
          // Another tab takes a moment to come up, and the paste goes to whatever has the focus.
          for (let i = 0; away && i < 20 && focused()?.terminal !== terminal; i++) await cx.sleep(50);
          if (away && focused()?.terminal !== terminal) throw new Error("couldn't go to that tab");
          if (away) await cx.sleep(150);
          run("terminal.paste");
          await cx.sleep(700);
          await exec(CLIP, ["restore", kept], { timeout: 5000 });
          this.done(true);
        } catch (e) {
          exec(CLIP, ["restore", kept], { timeout: 5000 }).catch(() => {});
          this.sending = false;
          this.error = `Insert didn't go through: ${e?.message ?? e}`;
          cx.notify();
        }
      });
      return;
    }
    this.sending = true;
    this.slow = false;
    cx.notify();
    // hc holds a send while the person has an unfinished draft in that terminal: say so.
    cx.timer.after(1500, (cx) => { if (this.sending) { this.slow = true; cx.notify(); } });
    cx.spawn(async (cx) => {
      let result;
      try { result = await say(this.to, text); }
      catch (e) { result = { code: -1, stdout: "", stderr: String(e) }; }
      if (result.code === 0) { this.done(); return; }
      this.sending = false;
      const why = `${result.stderr || ""}\n${result.stdout || ""}`.trim().split("\n").filter(Boolean).slice(-2).join(" ");
      this.error = why || "The send didn't go through.";
      cx.notify();
    });
  }

  key(e, cx) {
    if (e.key === "escape") { if (this.picking) this.closePicker(cx); else this.close(); cx.stop_propagation(); return; }
    if (e.modifiers.platform && e.key === PICK_KEY && this.quote) { if (this.picking) this.closePicker(cx); else this.openPicker(cx); cx.stop_propagation(); return; }
    if (this.picking) {
      const n = this.choices().length;
      if (e.key === "down") this.at = (this.at + 1) % n;
      else if (e.key === "up") this.at = (this.at + n - 1) % n;
      else return;
      this.top = Math.max(this.at - ROWS + 1, Math.min(this.top, this.at));
      cx.stop_propagation();
      cx.notify();
      return;
    }
    // ⇧⌘↩ is the window's own zoom key and never gets here, so Insert has ⌘I.
    if (e.modifiers.platform && (e.key === "enter" || e.key === "i")) {
      this.submit(cx, e.key === "enter");
      cx.stop_propagation();
    }
  }

  renderPicker(t, chip) {
    const all = this.choices();
    const top = Math.max(0, Math.min(this.top, all.length - ROWS));
    const list = v_flex().id("rq-list").h(Math.min(ROWS, all.length) * ROW).flex_none().overflow_hidden()
      .on_scroll_wheel((e, cx) => {
        this.wheel = (this.wheel ?? 0) - e.delta.y;
        const by = Math.trunc(this.wheel / ROW);
        if (!by) return;
        this.wheel -= by * ROW;
        this.top = Math.max(0, Math.min(top + by, all.length - ROWS));
        cx.notify();
      });
    all.slice(top, top + ROWS).forEach((x, k) => {
      const i = top + k, a = x.agent, machine = machineOf(x.id), on = i === this.at;
      const row = h_flex().id(`rq-to-${x.id}`).h(ROW).flex_none().px(10).gap(8).items_center().rounded(7).cursor_pointer()
        .when(on, el => el.bg(t.selected)).when(!on, el => el.hover(h => h.bg(t.hover)))
        .on_click((_e, cx) => this.pick(x, cx));
      if (x.id === "new") {
        list.child(row.child(svg("mods/workspace-chrome/plus.svg").size(14).flex_none().text_color(t.accent)).child(div().flex_none().text_size(12.8).child("New agent…"))
          .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child("choose which, where and the model")));
        return;
      }
      const ink = { working: t.working, blocked: t.blocked, done: t.done, idle: t.idle }[a?.status] ?? t.dim;
      list.child(row.child(programIcon(a?.program ?? this.target(x.id).program, 15, t.foreground))
        .child(div().flex_1().min_w(0).truncate().text_size(12.8).child(a ? labelOf(a) : this.target(x.id).name))
        .when(x.own, el => el.child(div().flex_none().text_size(11).text_color(t.dim).child("where it came from")))
        .when(Boolean(machine), el => el.child(chip(machine)))
        .when(Boolean(a), el => el.child(div().w(7).h(7).flex_none().rounded_full().bg(ink)).child(div().w(58).flex_none().text_size(11).text_color(a.status === "blocked" ? t.blocked : t.dim).child(a.status === "blocked" ? "needs you" : a.status))));
    });
    return v_flex().pt(14).gap(8)
      .child(h_flex().h(36).flex_none().px(10).gap(8).items_center().rounded(9).border_1().border_color(t.accent).bg(t.background)
        .child(svg("mods/workspace-chrome/search.svg").size(14).flex_none().text_color(t.dim))
        .child(Input.new(this.find).flex_1().h_full().text_size(12.8).text_color(t.foreground)))
      .child(list);
  }

  render(cx) {
    const t = theme();
    const who = this.target(this.to), own = this.target(this.terminal);
    const remoteInk = t.ansi12 ?? t.accent;
    const chip = (machine) => h_flex().flex_none().h(18).px(6).gap(4).items_center().rounded(5)
      .bg(remoteInk + "26").text_color(remoteInk).text_size(10.5).font_semibold()
      .child(svg("mods/workspace-chrome/server.svg").size(11)).child(this.names[machine] ?? machine);
    const mono = settings().font_family ?? settings().font ?? "JetBrains Mono";
    const button = (id, text, primary, action) => h_flex().id(id).h(32).px(14).gap(6).items_center().rounded(8)
      .border_1().border_color(primary ? t.solid : t.input).bg(primary ? t.solid : t.raised)
      .text_color(primary ? t.solid_foreground : t.foreground).text_size(12.5).font_medium().cursor_pointer()
      .when(this.sending, el => el.opacity(0.5)).hover(s => s.opacity(0.88))
      .on_click((_e, cx) => action(cx)).child(text);
    const label = (text, extra) => h_flex().pt(14).pb(6).gap(6).items_center().text_size(11.5).text_color(t.dim)
      .child(text).when(Boolean(extra), el => el.child(div().opacity(0.7).child(extra)));
    const away = this.to !== this.terminal;
    // The name is a button: it says who gets this, and changes it.
    const header = h_flex().gap(8).items_center()
      .child(svg("mods/reply-quote/message.svg").size(16).flex_none().text_color(t.accent))
      .child(div().flex_none().text_size(15).font_semibold().child(this.picking ? "Send to…" : away ? "Send to" : "Reply to"))
      .when(!this.picking, el => el.child(h_flex().id("rq-to").h(28).min_w(0).px(9).gap(7).items_center().rounded(8).border_1()
        .border_color(away ? t.accent : t.input).bg(t.raised).when(Boolean(this.quote), b => b.cursor_pointer().hover(h => h.bg(t.hover)).tooltip("Send it to another agent (⌘K)").on_click((_e, cx) => this.openPicker(cx)))
        .child(programIcon(who.program, 14, t.foreground))
        .child(div().flex_none().text_size(13).font_medium().child(who.name))
        .when(Boolean(who.tab), b => b.child(div().min_w(0).truncate().text_size(12.5).text_color(t.muted).child(who.tab)))
        .when(Boolean(who.machine), b => b.child(chip(who.machine)))
        .when(Boolean(this.quote), b => b.child(svg("mods/workspace-chrome/chevron-down.svg").size(12).flex_none().text_color(t.dim)))))
      .child(div().flex_1())
      .child(div().flex_none().text_size(11).text_color(t.dim).child("Esc"));
    const root = v_flex().id("reply-quote").track_focus(this.handle).on_key_down((e, cx) => this.key(e, cx))
      .size_full().min_h(0).p(18).bg(t.popover).text_color(t.foreground).child(header);
    if (!this.quote && this.loadingClip) return root.child(div().pt(18).text_size(12.8).text_color(t.muted).child("Reading your copied text…"));
    if (!this.quote) {
      return root
        .child(div().pt(18).text_size(12.8).text_color(t.muted).line_height("19px")
          .child(this.notCopied ? `${own.name} hasn't copied what you selected yet. Press Esc here, ⌃C in ${own.name} to copy it, then Reply again. New Codex sessions copy as soon as you select.` : "Select some text first. In programs that handle the mouse themselves (Claude Code's fullscreen view), hold Shift while you drag, or copy the text there and press Reply again."))
        .child(div().flex_1())
        .child(h_flex().justify_end().child(button("rq-close", "Close", false, () => this.close())));
    }
    if (this.picking) return root.child(this.renderPicker(t, chip));
    const lines = this.quote.split("\n");
    const replyKey = keyFor("mod.open:reply-quote");
    return root
      .child(label(this.fromClipboard ? "Quoted from your clipboard" : "Quoted from the terminal", `${lines.length} line${lines.length === 1 ? "" : "s"}`))
      .when(this.fromClipboard, el => el.child(div().pb(6).text_size(11).text_color(t.dim)
        .child("No Herdr selection here, so this is what you copied last. Shift-drag selects in Herdr even when the program takes the mouse.")))
      .child(v_flex().id("rq-quote").flex_none().h(Math.min(this.error ? 106 : 148, lines.length * 17 + 16)).overflow_y_scrollbar().py(8).pl(10).pr(8).rounded_r(8)
        .bg(t.background).border_l(3).border_color(t.accent).font_family(mono).text_size(12).line_height("17px").text_color(t.muted)
        .children(lines.slice(0, 400).map((line, i) => div().id(`rq-line-${i}`).child(line || " "))))
      .child(label("Your comment"))
      .child(Textarea.new(this.input).h(108).px(10).py(8).rounded(9).border_1()
        .border_color(this.inputFocused ? t.accent : t.input).bg(t.background).text_size(12.8).text_color(t.foreground))
      .when(Boolean(this.error), el => el.child(div().pt(8).text_size(11.5).text_color(t.blocked).child(this.error)))
      .child(div().flex_1())
      .child(h_flex().pt(14).gap(8).items_center()
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(this.sending
          ? (this.slow ? "Waiting for your unfinished draft in that terminal (up to 60 s)…" : "Sending…")
          : `⌘↩ send · ⌘I insert only · ⌘K another agent${replyKey ? ` · ${replyKey} opens this` : ""}`))
        .child(button("rq-cancel", "Cancel", false, () => this.close()))
        .child(button("rq-insert", "Insert ⌘I", false, (cx) => this.submit(cx, false)))
        .child(button("rq-send", "Send ⌘↩", true, (cx) => this.submit(cx, true))));
  }
}

