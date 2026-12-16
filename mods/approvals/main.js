// Approvals: everything an agent is stopped on, from Claude Code, Codex and Antigravity on every
// machine, in one dialog (⇧⌘A, or the toast). A question shows its choices and is answered right
// here. An action shows the exact command and a small model's opinion of it; approving is always one
// click by the person on one item (two for "danger").
//
// The same mod is also a 0 px block (props.worker) at the bottom of the "work" column in
// layouts/guarded.json: that copy is always mounted and does the watching and relaying (worker.js).
// In a layout without that block, the dialog does it itself while it is open. Never host it in an
// overlay window: a window on top takes the Esc that was meant for a menu.
import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, TextareaState, Textarea, InputState, Input } from "gpui-base";
import { agents, terminals, run, props, closeOverlay, openOverlay, theme, settings, checking } from "herdr";
import { store, changed, ask } from "./store.js";
import { Worker } from "./worker.js";
import { disagree, CODEX_MODEL } from "./advisor.js";
import { writeRule, KINDS } from "./rules.js";
import { titleOf } from "./names.js";
import { squeeze } from "./question.js";
import { age, bashRules, looksSecret, oneLine, splitCommand } from "./text.js";

const APPS = { "claude-code": "Claude Code", codex: "Codex", antigravity: "Antigravity" };
const VERDICT = { safe: ["Safe", "ansi2"], caution: ["Caution", "ansi3"], danger: ["Danger", "ansi1"] };
const RECOMMEND = { approve: "recommends approving", approve_once: "recommends approving once", deny: "recommends not running it" };

export default class Approvals extends View {
  init(_props, cx) {
    const p = props() ?? {};
    this.isWorker = p.worker === true;
    if (checking()) return;
    if (this.isWorker) {
      if (p.overlay) closeOverlay(p.overlay);   // the window older versions kept; closing it also forgets it
      else new Worker().start(cx);
      return;
    }
    this.overlay = p.overlay ?? null;
    this.handle = cx.focus_handle();
    this.handle.focus();
    this.opened = new Set();
    this.confirming = null;
    this.rule = null;
    this.order = [];           // cards keep their place while the dialog is open
    this.shape = "";           // what decides where cards sit, and when it last changed
    this.movedAt = 0;
    this.picked = new Map();   // question id -> ticked option numbers
    this.inputs = new Map();   // question id -> its free-answer box
    store.open++;
    // "Always allow…" is its own dialog over the list, because Esc closes whichever is on top.
    if (p.rule) { const item = store.items.get(p.rule); if (item) this.openRule(cx, item); else this.quit(); return; }
    this.sync();
    if (Date.now() - store.beat > 15000) new Worker().start(cx);
    cx.timer.every(30000, cx => cx.notify());
    cx.spawn(async cx => { for (;;) { await changed(); this.sync(); cx.notify(); } });
  }

  async close() { if (!this.isWorker && store.open > 0) store.open--; }

  // One place per agent for prompts and questions, one per blocked action.
  slot(item) { return item.kind === "denied" ? item.id : `at:${item.address}`; }

  sync() {
    const rank = { question: 0, prompt: 0, waiting: 1, denied: 2 };
    const all = [...store.items.values()].sort((a, b) => rank[a.kind] - rank[b.kind] || b.at - a.at);
    const slots = new Set(all.map(i => this.slot(i)));
    this.order = [...this.order.filter(s => slots.has(s)), ...[...slots].filter(s => !this.order.includes(s))];
    for (const item of all) {
      if (item.kind !== "question" || this.picked.has(item.id)) continue;
      this.picked.set(item.id, new Set(item.q.options.filter(o => o.checked && o.n !== item.q.other?.n).map(o => o.n)));
      if (item.q.other) {
        const input = InputState.new({ placeholder: item.q.multi ? "Something else (optional)" : "Type another answer" });
        input.on("submit", (_e, cx) => this.reply(cx, item));
        input.on("change", (_e, cx) => cx.notify());
        this.inputs.set(item.id, input);
      }
    }
    for (const id of this.picked.keys()) if (!store.items.has(id)) { this.inputs.get(id)?.release(); this.inputs.delete(id); this.picked.delete(id); }
    const shape = JSON.stringify(this.order.map(s => {
      const i = all.find(x => this.slot(x) === s), o = store.opinions.get(i.key) ?? {};
      return [i.id, Boolean(i.note), Boolean(i.answered), ...[o.claude, o.codex].map(x => x === "running" ? 1 : x?.result ? 2 : x ? 3 : 0)];
    }));
    if (shape !== this.shape) { this.shape = shape; this.movedAt = Date.now(); }
  }

  // Cards move when something arrives or goes: a click just after that was meant for what was there.
  get settling() { return Date.now() - this.movedAt < 500; }

  // Sends the ticks and the typed text of one question.
  reply(cx, item) {
    if (item.busy || item.answered || this.settling) return;
    const text = oneLine(this.inputs.get(item.id)?.value() ?? "") || null;
    const picks = item.q.multi ? [...this.picked.get(item.id) ?? []].sort((a, b) => a - b) : [];
    if (!text && !picks.length) return;
    ask({ type: "answer", id: item.id, picks, text });
    cx.notify();
  }

  quit() {
    this.rule?.input.release();
    for (const input of this.inputs.values()) input.release();
    this.inputs.clear();
    closeOverlay(this.overlay);
  }

  // A "danger" opinion from either advisor: the first click only arms the button.
  click(cx, item, what, action) {
    if (this.settling) return;
    const opinions = store.opinions.get(item.key) ?? {};
    const risky = [opinions.claude, opinions.codex].some(o => o?.result?.verdict === "danger");
    const id = `${what}:${item.id}`;
    if (risky && this.confirming !== id) {
      this.confirming = id;
      cx.timer.after(6000, cx => { if (this.confirming === id) { this.confirming = null; cx.notify(); } });
      cx.notify();
      return;
    }
    this.confirming = null;
    action();
    cx.notify();
  }

  // ---- Always allow ---------------------------------------------------------------------------

  openRule(cx, item) {
    const kind = item.tool === "Bash" && bashRules(item.command) ? "bash" : "allow";
    this.rule = { item, input: TextareaState.new({ placeholder: "", rows: 6 }), error: null, busy: false, done: null };
    this.rule.input.set_soft_wrap(true);
    // No ⌘↩ here on purpose: writing a rule takes a click on the button.
    this.rule.input.on("change", (_e, cx) => { this.rule.error = null; cx.notify(); });
    this.setKind(cx, kind);
  }

  setKind(cx, kind) {
    const { item, input } = this.rule;
    const folder = item.cwd ?? "its folder";
    const text = {
      bash: (bashRules(item.command) ?? []).join("\n"),
      allow: `${item.tool === "Bash" ? `Running \`${oneLine(item.command)}\`` : `Using ${item.tool} (${oneLine(item.command).slice(0, 200)})`} in ${folder} is allowed: `,
      environment: "**Trusted internal domains**: ",
    }[kind];
    this.rule.kind = kind;
    this.rule.start = text;
    this.rule.error = null;
    input.set_value(text);
    input.focus();
    cx.notify();
  }

  entries() {
    const { kind, input } = this.rule;
    const text = input.value();
    return kind === "bash" ? text.split("\n").map(l => l.trim()).filter(Boolean) : [oneLine(text)].filter(Boolean);
  }

  ruleProblem() {
    const { kind, input, start } = this.rule;
    const list = this.entries();
    if (!list.length) return "Nothing to write yet.";
    if (list.some(looksSecret)) return "This looks like it holds a key or token. Take it out: settings.json isn't a safe place for it.";
    if (kind === "bash" && !list.every(l => /^Bash\(\S[\s\S]*\)$/.test(l))) return "Each line must look like Bash(the command).";
    if (kind === "bash" && list.some(l => /^Bash\(\s*\*\s*\)$/.test(l))) return "Bash(*) would allow every command.";
    if (kind === "allow" && squeeze(input.value()) === squeeze(start)) return "Finish the sentence: say why this is fine.";
    if (kind === "environment" && squeeze(input.value()) === squeeze(start)) return "Say which place you trust.";
    return null;
  }

  writeRule(cx) {
    const rule = this.rule;
    const problem = this.ruleProblem();
    if (problem) { rule.error = problem; cx.notify(); return; }
    this.click(cx, rule.item, "rule", () => {
      rule.busy = true;
      const entries = this.entries();
      cx.spawn(async cx => {
        let r;
        try { r = await writeRule(rule.item.machine, rule.kind, entries); } catch (e) { r = { ok: false, error: String(e?.message ?? e) }; }
        rule.busy = false;
        if (r.ok) rule.done = r; else rule.error = r.error;
        cx.notify();
      });
    });
  }

  // ---- drawing --------------------------------------------------------------------------------

  button(t, id, text, { primary = false, ink = null, off = false, tip = null } = {}, action) {
    return h_flex().id(id).h(28).px(11).gap(5).flex_none().items_center().rounded(7).border_1()
      .border_color(ink ? ink : primary ? t.solid : t.input).bg(ink ? `${ink}26` : primary ? t.solid : t.raised)
      .text_color(ink ?? (primary ? t.solid_foreground : t.foreground)).text_size(12).font_medium()
      .when(off, el => el.opacity(0.45)).when(!off, el => el.cursor_pointer().hover(s => s.opacity(0.85)).on_click((_e, cx) => action(cx)))
      .when(Boolean(tip), el => el.tooltip(tip)).child(text);
  }

  chip(text, ink) {
    return h_flex().flex_none().h(18).px(7).items_center().rounded(5).bg(`${ink}2b`).text_color(ink).text_size(11).font_semibold().child(text);
  }

  opinion(t, o, full) {
    const [word, color] = VERDICT[o.result.verdict];
    const r = o.result;
    const fact = (name, value) => h_flex().gap(6).items_start().child(div().w(96).flex_none().text_color(t.dim).child(name)).child(div().flex_1().min_w(0).child(value));
    return v_flex().gap(4).text_size(12).line_height("18px").text_color(t.foreground)
      .child(h_flex().gap(7).items_center().child(this.chip(word, t[color]))
        .child(div().text_color(t.muted).child(RECOMMEND[r.recommend]))
        .when(full, el => el.child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(`${o.model} · ${(o.ms / 1000).toFixed(1)} s`))))
      .child(div().child(r.does))
      .when(full, el => el.child(v_flex().pt(2).gap(3).text_color(t.muted)
        .child(fact("Why", r.why))
        .when(r.risks.length > 0, el => el.child(fact("Risks", v_flex().gap(2).children(r.risks.map(x => div().child(`• ${x}`))))))
        .child(fact("Can be undone", r.reversible === true ? "Yes" : r.reversible === false ? "No" : "Partly"))
        .child(fact("Outside effects", r.external_effects))));
  }

  link(t, id, text, action) {
    return div().id(id).flex_none().text_size(12).text_color(t.muted).cursor_pointer().hover(s => s.text_color(t.foreground)).on_click((_e, cx) => action(cx)).child(text);
  }

  advice(t, item, open) {
    const { claude, codex } = store.opinions.get(item.key) ?? {};
    const waiting = text => h_flex().gap(6).items_center().text_size(12).text_color(t.dim).child(svg("mods/workspace-chrome/spinner.svg").size(11).text_color(t.dim).spin(900)).child(text);
    const missing = (o, advisor) => h_flex().gap(8).items_center().text_size(12).text_color(t.dim)
      .child(div().min_w(0).truncate().child(`No assessment${open && o?.error ? ` (${o.error})` : ""}`))
      .child(div().id(`again-${advisor}-${item.id}`).flex_none().text_color(t.accent).cursor_pointer().on_click(() => ask({ type: "opinion", id: item.id, advisor })).child("Try again"));
    const show = (o, advisor) => o === "running" ? waiting(advisor === "codex" ? "Codex is assessing…" : "Assessing…") : o?.result ? this.opinion(t, o, open) : missing(o, advisor);
    return v_flex().gap(8).px(10).py(8).rounded(8).bg(t.background)
      .when(disagree(claude, codex), el => el.child(h_flex().gap(6).items_center().px(8).py(5).rounded(6).bg(`${t.ansi1}2b`).text_color(t.ansi1).text_size(12).font_semibold()
        .child("Advisors disagree. Read the command yourself before you decide.")))
      .child(show(claude, "claude"))
      .when(Boolean(codex), el => el.child(v_flex().pt(8).gap(5).border_t_1().border_color(t.border)
        .child(div().text_size(11).text_color(t.dim).child("Second opinion")).child(show(codex, "codex"))))
      .child(h_flex().gap(14)
        .child(this.link(t, `more-${item.id}`, open ? "Less" : "Why, risks and effects", cx => { if (open) this.opened.delete(item.id); else this.opened.add(item.id); this.movedAt = Date.now(); cx.notify(); }))
        .when(!codex, el => el.child(this.link(t, `second-${item.id}`, "Second opinion", () => ask({ type: "opinion", id: item.id, advisor: "codex" })).tooltip(`Asks Codex (${CODEX_MODEL}) the same question`))));
  }

  // One of the agent's own choices, as a full-width button.
  choice(t, id, { n, label, description = "", recommended = false, checked = null, ink = null, off = false, chosen = false }, action) {
    return h_flex().id(id).w_full().px(11).py(7).gap(9).items_start().rounded(8).border_1().border_color(ink ?? (checked || chosen ? t.accent : t.input)).bg(ink ? `${ink}26` : t.background)
      .when(off && !chosen, el => el.opacity(0.5)).when(!off, el => el.cursor_pointer().hover(s => s.bg(t.hover)).on_click((_e, cx) => action(cx)))
      .child(checked === null
        ? div().w(14).flex_none().text_size(12).line_height("18px").text_color(t.dim).child(n ? String(n) : "•")
        : h_flex().size(15).mt(1.5).flex_none().items_center().justify_center().rounded(4).border_1().border_color(checked ? t.accent : t.dim).when(checked, el => el.bg(t.accent).child(svg("mods/workspace-chrome/check.svg").size(11).text_color(t.accent_foreground))))
      .child(v_flex().flex_1().min_w(0).gap(1)
        .child(h_flex().gap(7).items_center().child(div().min_w(0).text_size(13).line_height("18px").font_medium().text_color(ink ?? t.foreground).child(label))
          .when(recommended, el => el.child(this.chip("Recommended", t.ansi2))))
        .when(Boolean(description), el => el.child(div().text_size(12).line_height("17px").text_color(t.muted).child(description))));
  }

  question(t, item) {
    const { q } = item;
    const ticks = this.picked.get(item.id) ?? new Set();
    const input = this.inputs.get(item.id);
    const off = Boolean(item.busy || item.answered);
    const typed = Boolean(oneLine(input?.value() ?? ""));
    // Codex's own "None of the above" can be chosen as it is; the others' last row is the text box.
    const options = q.options.filter(o => o.n !== q.other?.n || item.app === "codex");
    const step = q.total > 1 && !q.review ? (q.index ? `Question ${q.index} of ${q.total}` : `${q.total} questions`) : null;
    return v_flex().gap(9)
      .when(item.trail?.length > 0, el => el.child(v_flex().gap(2).text_size(12).text_color(t.muted)
        .children(item.trail.map((x, i) => h_flex().id(`trail-${item.id}-${i}`).gap(6).items_center().child(svg("mods/workspace-chrome/check.svg").size(11).flex_none().text_color(t.ansi2)).child(div().min_w(0).truncate().child(`${x.about}${/[?？]$/.test(x.about) ? "" : ":"} ${x.answer}`))))))
      .when(Boolean(q.header || step || q.review), el => el.child(h_flex().gap(8).items_center()
        .when(Boolean(q.header) && !q.review, el => el.child(this.chip(q.header, t.accent)))
        .when(Boolean(step) || q.review, el => el.child(div().text_size(11.5).text_color(t.dim).child(q.review ? "Check your answers, then submit them" : step)))))
      .child(v_flex().id(`q-${item.id}`).max_h(220).overflow_y_scrollbar().gap(6).text_size(13.5).line_height("20px").text_color(t.foreground)
        .children(q.question.split(q.review ? "\n" : /\n{2,}/).map((x, i) => div().id(`q-${item.id}-${i}`).child(x))))
      .child(v_flex().gap(6).children(options.map(o => this.choice(t, `pick-${item.id}-${o.n}`, {
        ...o, checked: q.multi ? ticks.has(o.n) : null, off, description: o.n === q.other?.n ? "" : o.description,
        chosen: !q.multi && item.answering === o.n,
      }, cx => {
        if (this.settling) return;
        if (q.multi) { if (ticks.has(o.n)) ticks.delete(o.n); else ticks.add(o.n); }
        else { item.answering = o.n; ask({ type: "answer", id: item.id, picks: [o.n], text: null }); }
        cx.notify();
      }))))
      .when(Boolean(input), el => el.child(h_flex().gap(7).items_center()
        .child(h_flex().flex_1().min_w(0).h(32).px(10).items_center().rounded(8).border_1().border_color(t.input).bg(t.background).child(Input.new(input).flex_1().h_full().text_size(13).text_color(t.foreground)))
        .when(!q.multi, el => el.child(this.button(t, `send-${item.id}`, "Send", { off: off || !typed }, cx => this.reply(cx, item))))))
      .when(q.multi, el => el.child(h_flex().child(this.button(t, `submit-${item.id}`, q.total > 1 ? "Next" : "Submit", { primary: true, off: off || (!typed && !ticks.size) }, cx => this.reply(cx, item)))));
  }

  explain(t, item) {
    const o = store.opinions.get(item.key)?.claude;
    if (!o) return null;
    const box = v_flex().gap(4).px(10).py(8).rounded(8).bg(t.background).text_size(12).line_height("18px");
    if (o === "running") return box.child(h_flex().gap(6).items_center().text_color(t.dim).child(svg("mods/workspace-chrome/spinner.svg").size(11).text_color(t.dim).spin(900)).child("Reading the question…"));
    if (!o.result?.means) return box.child(div().text_color(t.dim).child("No explanation this time."));
    return box.child(div().child(o.result.means))
      .child(div().text_color(t.muted).child(`${o.result.pick.length ? `It would pick “${o.result.pick.join("”, “")}”` : "It wouldn't pick any of these"}: ${o.result.why}`))
      .child(div().text_size(11).text_color(t.dim).child(`${o.model} · advice only, nothing is chosen for you`));
  }

  card(t, mono, item) {
    const open = this.opened.has(item.id);
    const a = agents().find(x => x.address === item.address);
    const term = terminals().find(x => x.address === item.address);
    const program = a?.program ?? term?.program;
    const machine = item.machine ? store.machines[item.machine]?.target ?? item.machine : null;
    const blue = t.ansi12 ?? t.accent;
    const sure = what => this.confirming === `${what}:${item.id}`;
    const danger = t.ansi1;
    const off = Boolean(item.busy || item.answered);
    const status = { denied: "Blocked by auto mode", prompt: "Wants your OK", question: "Asks you", waiting: "Waiting for you" }[item.kind];
    const bash = item.app === "claude-code" && item.tool === "Bash";
    const isAction = item.kind === "denied" || item.kind === "prompt";
    const buttons = [];
    if (item.kind === "denied") {
      buttons.push(this.button(t, `ok-${item.id}`, item.busy === "retry" ? "Approving…" : sure("retry") ? "Marked danger: click again to approve" : "Approve & retry",
        { ink: sure("retry") ? danger : null, off: off || !item.address || item.note?.ok, tip: item.address ? "Approves this one action in Claude Code's /permissions, then it tries again" : "It didn't run in a Herdr terminal" },
        cx => this.click(cx, item, "retry", () => ask({ type: "retry", id: item.id }))));
    }
    if (item.kind === "denied" || (item.kind === "prompt" && bash)) buttons.push(this.button(t, `always-${item.id}`, "Always allow…", { off }, () => { if (!this.settling) openOverlay({ mod: "approvals", kind: "dialog", width: 720, height: 560, props: { rule: item.id } }); }));
    if (item.kind === "denied") buttons.push(this.button(t, `hide-${item.id}`, "Dismiss", { off, tip: "Takes it off this list. It stays blocked." }, () => { if (!this.settling) ask({ type: "dismiss", id: item.id }); }));
    if (item.kind === "question" && !item.q.review && !store.opinions.get(item.key)?.claude)
      buttons.push(this.link(t, `explain-${item.id}`, "What does this mean?", () => ask({ type: "opinion", id: item.id, advisor: "claude" })));
    return v_flex().id(`item-${item.id}`).flex_none().gap(9).p(12).rounded(10).border_1().border_color(t.border).bg(t.raised)
      .child(h_flex().gap(7).items_center().text_size(13)
        .when(Boolean(program?.icon), el => el.child(program.tint ? svg(program.icon).size(15).flex_none().text_color(t.foreground) : image(program.icon).size(15).flex_none()))
        .child(div().min_w(0).truncate().font_semibold().child(term || a ? titleOf(item.address) : "An agent outside Herdr"))
        .when(Boolean(machine), el => el.child(h_flex().flex_none().h(17).px(5).gap(3).items_center().rounded(5).bg(`${blue}26`).text_color(blue).text_size(10.5).font_semibold()
          .child(svg("mods/workspace-chrome/server.svg").size(11)).child(machine)))
        .when(Boolean(a?.space_name) || isAction, el => el.child(div().flex_none().text_size(12).text_color(t.dim).child([a?.space_name, isAction && item.tool].filter(Boolean).join(" · "))))
        .child(div().flex_1())
        .child(div().flex_none().text_size(11.5).text_color(item.kind === "denied" ? t.muted : t.blocked).child(item.answered ? "Answered" : `${item.again ? "Blocked again" : status} · ${age(Date.now() - item.at)}`)))
      .when(item.kind === "question", el => el.child(this.question(t, item)))
      .when(item.kind === "waiting", el => el.child(div().text_size(13).line_height("19px").child(item.command || "It's waiting at a screen that can't be read from here.")))
      .when(isAction, el => el
        .when(item.kind === "prompt" && Boolean(item.question), el => el.child(div().text_size(13).child(item.question)))
        .child(v_flex().id(`cmd-${item.id}`).max_h(240).overflow_y_scrollbar().px(10).py(8).rounded(8).bg(t.background).border_1().border_color(t.border).font_family(mono).text_size(12).line_height("17px")
          .children(item.command.slice(0, 20000).split("\n").map((l, i) => div().id(`cmd-${item.id}-${i}`).child(l || " "))))
        .child(v_flex().gap(2).text_size(11.5).text_color(t.dim)
          .when(Boolean(item.reason), el => el.child(div().child(item.reason)))
          .when(Boolean(item.description), el => el.child(div().child(`The agent says: ${item.description}`)))
          .when(Boolean(item.cwd), el => el.child(div().child(`In ${item.cwd}`))))
        .child(this.advice(t, item, open)))
      .when(item.kind === "prompt", el => el.child(v_flex().gap(6).children(item.options.map((o, i) => {
        const refuses = /^(?:no|deny|reject|cancel|don['’]t)\b/i.test(o.label), what = `choose-${i}`;
        return this.choice(t, `${what}-${item.id}`, { n: o.n, label: sure(what) ? `Marked danger: click again for “${o.label}”` : o.label, ink: sure(what) ? danger : null, off, chosen: item.answering === i }, cx => {
          const go = () => { item.answering = i; ask({ type: "choose", id: item.id, index: i }); };
          if (!refuses) this.click(cx, item, what, go); else if (!this.settling) go();
        });
      }))))
      .when(item.kind === "question", el => { const box = this.explain(t, item); return box ? el.child(box) : el; })
      .when(Boolean(item.note), el => el.child(div().text_size(12).text_color(item.note.ok ? t.ansi2 : t.blocked).child(item.note.text)))
      .child(h_flex().gap(7).items_center()
        .when(Boolean(item.answered), el => el.child(svg("mods/workspace-chrome/check.svg").size(12).flex_none().text_color(t.ansi2)).child(div().min_w(0).truncate().text_size(12.5).text_color(t.ansi2).child(`Answered: ${item.answered}`)))
        .when(!item.answered && Boolean(item.busy) && item.kind !== "denied", el => el.child(div().text_size(12).text_color(t.dim).child("Answering…")))
        .when(!item.answered && !(item.busy && item.kind !== "denied"), el => el.children(buttons)).child(div().flex_1())
        .when(Boolean(term), el => el.child(this.link(t, `go-${item.id}`, "Open agent", () => { run(a ? "pane.focus" : "terminal.peek", { terminal: item.address }); this.quit(); }))));
  }

  rulePage(t, mono) {
    const { item, kind, input, error, busy, done } = this.rule;
    const machine = item.machine ? store.machines[item.machine]?.target ?? item.machine : "this Mac";
    const entries = this.entries();
    const parts = kind === "bash" ? splitCommand(item.command.trim())?.length ?? 0 : 0;
    const sure = this.confirming === `rule:${item.id}`;
    const tab = (id, off) => h_flex().id(`kind-${id}`).h(26).px(10).items_center().rounded(6).text_size(12).bg(kind === id ? t.selected : t.raised).text_color(kind === id ? t.foreground : t.muted)
      .when(off, el => el.opacity(0.4)).when(!off && !done, el => el.cursor_pointer().hover(s => s.bg(t.hover)).on_click((_e, cx) => this.setKind(cx, id))).child(KINDS[id].title);
    const note = text => div().text_size(12).line_height("18px").text_color(t.muted).child(text);
    return v_flex().flex_1().min_h(0).gap(10).pt(12)
      .child(note(`Writes to ~/.claude/settings.json on ${machine}, for every Claude Code session there. Nothing is removed, and the file is backed up first.`))
      .child(h_flex().gap(6).child(tab("bash", item.tool !== "Bash" || !bashRules(item.command))).child(tab("allow")).child(tab("environment")))
      .child(note({
        bash: parts > 1 ? "Claude Code checks each part of a joined command separately, so there's one rule per part. Each part will also be allowed on its own: remove lines you don't want." : "Runs without any check from now on, exactly as written. A * would match anything.",
        allow: "The auto mode classifier reads this as a sentence. It can still block the action.",
        environment: "Tells the classifier about a place you trust, such as a domain, repo or bucket.",
      }[kind]))
      .child(Textarea.new(input).h(130).px(10).py(8).rounded(9).border_1().border_color(t.input).bg(t.background).font_family(mono).text_size(12).text_color(t.foreground))
      .child(v_flex().gap(3).px(10).py(8).rounded(8).bg(t.raised).text_size(12)
        .child(div().text_color(t.dim).child(`Adds to ${KINDS[kind].path}:`))
        .children(entries.slice(0, 12).map((e, i) => div().id(`entry-${i}`).font_family(mono).child(JSON.stringify(e)))))
      .when(kind === "environment" || kind === "allow", el => el.child(note(`If ${KINDS[kind].path} doesn't exist yet, it starts with "$defaults" so the built-in entries stay.`)))
      .when(Boolean(error), el => el.child(div().text_size(12).text_color(t.blocked).child(error)))
      .when(Boolean(done), el => el.child(div().text_size(12).line_height("18px").text_color(t.ansi2).child(done?.added.length
        ? `Written on ${machine}.${done.backup ? ` Backup: ${done.backup}` : ""}${done.no_defaults ? ` Note: that list had no "$defaults" before this, and was left that way.` : ""}` : "It was already there, so nothing changed.")))
      .child(div().flex_1())
      .child(h_flex().gap(8).justify_end()
        .child(this.button(t, "rule-back", done ? "Back" : "Cancel", { off: busy }, () => this.quit()))
        .when(!done, el => el.child(this.button(t, "rule-write", busy ? "Writing…" : sure ? "Marked danger: click again to write" : "Write rule", { off: busy, primary: !sure, ink: sure ? t.ansi1 : null }, cx => this.writeRule(cx)))));
  }

  render(_cx) {
    if (this.isWorker) return div();
    const t = theme();
    const mono = settings().font_family ?? settings().font ?? "JetBrains Mono";
    const all = [...store.items.values()];
    const list = (this.order ?? []).map(s => all.find(i => this.slot(i) === s)).filter(Boolean);
    const denied = list.filter(i => i.kind === "denied" && !i.busy);
    const failed = store.relay.filter(r => !r.ok).at(-1);
    const root = v_flex().id("approvals").size_full().min_h(0).p(16).bg(t.popover).text_color(t.foreground);
    if (checking()) return root.child("Approvals");
    root.track_focus(this.handle).on_key_down((e, cx) => {
      if (e.key !== "escape") return;
      this.quit();
      cx.stop_propagation();
    });
    const header = h_flex().gap(8).items_center()
      .child(div().text_size(15).font_semibold().child(this.rule ? "Always allow…" : "Approvals"))
      .when(!this.rule && list.length > 0, el => el.child(div().text_size(12.5).text_color(t.muted).child(String(list.length))))
      .child(div().flex_1())
      .when(!this.rule && denied.length > 1, el => el.child(div().id("dismiss-all").text_size(11.5).text_color(t.muted).cursor_pointer().hover(s => s.text_color(t.foreground))
        .on_click(() => { for (const i of denied) ask({ type: "dismiss", id: i.id }); }).child("Dismiss all blocked")))
      .child(div().text_size(11).text_color(t.dim).child("Esc"));
    if (this.rule) return root.child(header).child(this.rulePage(t, mono));
    return root.child(header)
      .when(!list.length, el => el.child(v_flex().flex_1().items_center().justify_center().gap(6)
        .child(div().text_size(13).text_color(t.muted).child("Nothing is waiting for you."))
        .child(div().text_size(12).text_color(t.dim).child("Questions and blocked actions from Claude Code, Codex and Antigravity show up here, from every machine."))))
      .when(list.length > 0, el => el.child(v_flex().id("approval-list").flex_1().min_h(0).mt(12).gap(10).overflow_y_scrollbar().children(list.map(i => this.card(t, mono, i)))))
      .when(Boolean(failed) && Date.now() - failed.at < 3600000, el => el.child(div().pt(8).text_size(11.5).text_color(t.blocked).child(`A message between agents wasn't delivered: ${failed.why}`)));
  }
}
