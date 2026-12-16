// The "Code" page: work that exists on one computer only, copies (worktrees) that are finished and
// only take room, and checkouts that fell behind GitHub. Looked at when the page is opened, and kept
// while Herdr runs. Nothing is ever forced: git itself refuses to remove a copy that holds changes.
import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { closeOverlay, exec, machines, openOverlay } from "herdr";
import { OWNER, OWNERS } from "./projects.js";
import { openLink } from "./github.js";
import { REPOS } from "./scan.js";

const base = (path) => (path ?? "").split("/").filter(Boolean).at(-1) ?? "";
const gb = (kb) => (kb >= 1048576 ? `${Math.round(kb / 1048576)} GB` : `${Math.max(1, Math.round(kb / 1024))} MB`);
const ago = (s) => { const d = Math.round((Date.now() / 1000 - s) / 86400); return d < 1 ? "today" : d === 1 ? "yesterday" : d < 60 ? `${d} days ago` : `${Math.round(d / 30)} months ago`; };
const count = (n, word, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;
const finished = (x) => !x.main && x.merged && !x.dirty && !x.new && !x.locked && !x.busy && !x.fresh;

const FOUND = new Map();   // machine ("" = this Mac) -> { look, at, fetched, error, sizes }; survives closing the window

export class Code {
  constructor(view) {
    this.view = view; this.found = FOUND; this.busy = new Set(); this.open = null; this.all = new Set(); this.notes = new Map();
  }

  tick(cx, now = false) {
    for (const m of machines()) {
      if (m.layout !== "ready" && m.name !== null) continue;
      const machine = m.name ?? "", f = this.found.get(machine);
      if (now || !f || Date.now() - f.at > 15 * 60000) this.look(cx, machine);
    }
  }

  ask(args, machine, timeout) { return exec("python3", ["-I", "-c", REPOS, ...args], { on: machine || null, timeout }); }

  // What is there now, at once; then the same after asking GitHub, so "behind" and "merged" are true.
  look(cx, machine) {
    if (this.busy.has(machine)) return;
    this.busy.add(machine);
    cx.notify();
    cx.spawn(async (cx) => {
      for (const args of this.found.get(machine)?.fetched ? [["look", "fetch"]] : [["look"], ["look", "fetch"]]) {
        const old = this.found.get(machine);
        try {
          const r = await this.ask(args, machine, 240000);
          if (r.code !== 0) throw new Error(r.stderr.trim().split("\n").at(-1) || "The look failed");
          this.found.set(machine, { look: JSON.parse(r.stdout), at: Date.now(), fetched: args.length > 1 || old?.fetched, error: null, sizes: old?.sizes ?? {} });
        } catch (e) { this.found.set(machine, { ...(old ?? { sizes: {} }), at: Date.now(), error: String(e.message ?? e).slice(0, 160) }); break; }
        cx.notify();
      }
      this.busy.delete(machine);
      cx.notify();
      const f = this.found.get(machine), todo = this.done(machine).map((x) => x.path).filter((p) => !(p in (f?.sizes ?? {})));
      if (!todo.length) return;
      const r = await this.ask(["size", ...todo], machine, 600000).catch(() => null);
      if (r?.code === 0) { Object.assign(f.sizes, JSON.parse(r.stdout)); cx.notify(); }
    });
  }

  trees(machine) { return (this.found.get(machine)?.look?.repos ?? []).flatMap((r) => r.trees.map((x) => ({ ...x, repo: r, machine }))); }
  done(machine) { return this.trees(machine).filter(finished); }
  finished() { return [...this.found.keys()].sort().flatMap((m) => this.done(m)); }
  finder(path) { exec("open", [path]).catch(() => {}); }
  place(machine) { return machine ? this.view.running.names[machine] ?? machine : "this Mac"; }

  // One after the other; each is looked at again by git itself just before it goes.
  remove(cx, list) {
    const open = this.open;
    if (!open || open.busy) return;
    open.busy = true; open.error = null; open.n = 0;
    cx.notify();
    cx.spawn(async (cx) => {
      const left = [];
      for (const x of list) {
        let r;
        try { r = JSON.parse((await this.ask(["remove", x.repo.path, x.path], x.machine, 200000)).stdout); } catch (e) { r = { ok: false, why: String(e.message ?? e) }; }
        if (!r.ok) left.push(`${base(x.path)} (${/modified or untracked/.test(r.why) ? "something in it changed meanwhile" : r.why})`);
        else { const l = this.found.get(x.machine)?.look.repos.find((y) => y.path === x.repo.path); if (l) l.trees = l.trees.filter((y) => y.path !== x.path); }
        open.n++;
        cx.notify();
      }
      open.busy = false;
      if (left.length) { open.error = `Kept ${left.length}: ${left.slice(0, 3).join("  ·  ")}`; open.list = this.finished(); }
      else this.open = null;
      for (const m of new Set(list.map((x) => x.machine))) this.look(cx, m);
      cx.notify();
    });
  }

  update(cx, x) {
    const key = `${x.machine}:${x.path}`;
    if (this.notes.get(key)?.busy) return;
    this.notes.set(key, { busy: true });
    cx.notify();
    cx.spawn(async (cx) => {
      let r;
      try { r = JSON.parse((await this.ask(["update", x.path], x.machine, 200000)).stdout); } catch (e) { r = { ok: false, why: String(e.message ?? e) }; }
      this.notes.set(key, r.ok ? { ok: true } : { why: r.why });
      if (r.ok) this.look(cx, x.machine);
      cx.notify();
    });
  }

  askAbout(x, what) {
    closeOverlay(this.view.overlay);
    openOverlay({ mod: "continue-in", kind: "dialog", width: 700, height: 560, props: {
      ask: `On ${x.machine ? `the machine ${this.place(x.machine)}` : "this Mac"}, the git folder ${x.path} (${x.repo.name}${x.branch ? `, branch ${x.branch}` : ""}) has ${what}. Look at it without changing anything and tell me in plain words: what is it, is it already in the main branch some other way, and should I keep, push or drop it?`,
      go: false } });
  }

  // ---- drawing --------------------------------------------------------------------------------

  // Its name opens the folder (on this Mac, else the repository), the line beside it the repository on GitHub.
  row(t, key, ink, x, where, words, buttons, note) {
    const v = this.view, title = base(x.path), repo = x.repo.slug && `https://github.com/${x.repo.slug}`;
    const name = div().min_w(0).truncate().text_size(13).font_semibold().child(title);
    return v_flex().id(`code-${key}`).px(16).py(7).gap(2).border_b_1().border_color(t.border)
      .child(h_flex().gap(10).items_center()
        .child(div().size(8).flex_none().rounded_full().bg(ink))
        .child(v_flex().flex_1().min_w(0).gap(2)
          .child(h_flex().gap(7).items_center().child(x.machine ? v.web(t, name, `name-${key}`, repo) : v.press(t, name, `name-${key}`, () => this.finder(x.path), "Open in Finder")).child(v.web(t, div().flex_none().max_w(260).truncate().text_size(11.5).text_color(t.dim).child(where), `repo-${key}`, repo)))
          .child(div().min_w(0).truncate().text_size(11.5).text_color(t.muted).child(words)))
        .child(h_flex().gap(6).flex_none().children(buttons)))
      .when(Boolean(note), (el) => el.child(div().pl(18).text_size(11.5).line_height("16px").text_color(t.ansi1 ?? t.blocked).child(note ?? "")));
  }

  // The first few, and a link for the rest.
  some(t, key, rows, n) {
    if (rows.length <= n + 1 || this.all.has(key)) return rows;
    return [...rows.slice(0, n), h_flex().px(16).py(8).child(this.view.link(t, `more-${key}`, `Show ${rows.length - n} more`, (cx) => { this.all.add(key); cx.notify(); }))];
  }

  cleanup(t) {
    const list = this.open?.what === "remove" ? this.open.list : this.finished();
    if (!list.length) return null;
    const v = this.view, ink = t.ansi2 ?? t.accent, o = this.open, sizes = list.map((x) => this.found.get(x.machine)?.sizes[x.path]), known = sizes.filter((n) => n !== undefined);
    const room = known.length ? `${known.length < list.length ? "at least " : ""}${gb(known.reduce((a, b) => a + b, 0))}` : "measuring…";
    return v_flex().px(16).py(10).gap(6).border_b_1().border_color(t.border).bg(`${ink}12`)
      .child(h_flex().gap(10).items_center()
        .child(v_flex().flex_1().min_w(0).gap(2).child(div().text_size(13).font_semibold().child(`${count(list.length, "finished copy", "finished copies")} can go: ${room}`))
          .child(div().text_size(11.5).line_height("16px").text_color(t.muted).child("Worktrees whose work is all in the main branch, with nothing uncommitted, and not used for a day.")))
        .child(v.button(t, "code-clean", "Free the space…", (cx) => { this.open = o ? null : { what: "remove", list, busy: false }; cx.notify(); }, { on: Boolean(o), off: o?.busy })))
      .when(Boolean(o), (el) => el.child(v.panel(t, [
        v_flex().id("code-clean-list").max_h(210).overflow_y_scroll().gap(3).children(list.map((x) => h_flex().gap(8).child(h_flex().flex_1().min_w(0).child((x.machine ? (el) => el : (el) => v.press(t, el, `clean-${x.path}`, () => this.finder(x.path), "Open in Finder"))(div().min_w(0).truncate().child(`${base(x.path)}${x.branch && x.branch !== base(x.path) ? `  (${x.branch})` : ""}`))))
          .child(div().flex_none().text_color(t.dim).child([x.repo.name, this.place(x.machine), ago(x.at), this.found.get(x.machine)?.sizes[x.path] !== undefined ? gb(this.found.get(x.machine).sizes[x.path]) : null].filter(Boolean).join(" · "))))),
        div().text_color(t.muted).child("Their branches and commits stay. Builds and ignored files inside these folders (such as .env copies) go."),
        h_flex().gap(8).child(v.button(t, "code-clean-yes", o?.busy ? `Removing ${o.n ?? 0} of ${list.length}…` : `Remove ${list.length === 1 ? "it" : `all ${list.length}`}`, (cx) => this.remove(cx, list), { ink: t.ansi1 ?? t.blocked, off: o?.busy }))
          .child(v.button(t, "code-clean-no", "Cancel", (cx) => { this.open = null; cx.notify(); }, { off: o?.busy })),
      ], o?.error)));
  }

  render(t) {
    const v = this.view, yellow = t.ansi3 ?? t.accent, red = t.ansi1 ?? t.blocked, out = [], order = [...this.found.keys()].sort();
    const all = order.flatMap((m) => this.trees(m)), key = (x) => `${x.machine}:${x.path}`;
    const folder = (x) => (x.machine ? [] : [v.button(t, `folder-${key(x)}`, "Folder", () => this.finder(x.path), { tip: x.path })]);
    const about = (x, what) => v.button(t, `ask-${key(x)}`, "Ask AI…", () => this.askAbout(x, what));
    const where = (x) => [x.repo.name !== base(x.path) ? x.repo.name : null, x.branch, this.place(x.machine)].filter(Boolean).join(" · ");
    const clean = this.cleanup(t);
    if (clean) out.push(clean);

    // Commits that no server has: lost with the disk.
    const alone = all.filter((x) => x.alone > 0 && (!x.repo.slug || OWNERS.includes(x.repo.slug.split("/")[0]))).sort((a, b) => b.at - a.at);
    if (alone.length) out.push(v.heading(t, "Only on one computer", "commits that are on no server: a broken disk would lose them", red), ...this.some(t, "alone", alone.map((x) => {
      const what = x.repo.remote ? `${count(x.alone, "commit")} not pushed` : `${count(x.alone, "commit")}, no GitHub repository`;
      return this.row(t, `alone-${key(x)}`, red, x, where(x), `${what} · last one ${ago(x.at)}`, [...folder(x), about(x, what)]);
    }), 6));

    const open = all.filter((x) => x.dirty + x.new > 0 && (!x.repo.slug || OWNERS.includes(x.repo.slug.split("/")[0]))).sort((a, b) => b.dirty - a.dirty || b.new - a.new);
    if (open.length) out.push(v.heading(t, "Not committed", `changed files in ${count(open.length, "folder")}`), ...this.some(t, "open", open.map((x) => {
      const what = [x.dirty ? count(x.dirty, "changed file") : null, x.new ? count(x.new, "new file") : null].filter(Boolean).join(" and ");
      return this.row(t, `open-${key(x)}`, x.busy ? t.dim : yellow, x, where(x), `${what}${x.busy ? " · something is working there now" : ` · last commit ${ago(x.at)}`}`, [...folder(x), about(x, `${what} that are not committed`)]);
    }), 5));

    const late = all.filter((x) => x.main && Math.max(x.behind, x.late) > 0 && OWNERS.includes(x.repo.slug?.split("/")[0])).sort((a, b) => Math.max(b.behind, b.late) - Math.max(a.behind, a.late));
    if (late.length) out.push(v.heading(t, "Behind GitHub", "an agent that starts here reads old code"), ...this.some(t, "late", late.map((x) => {
      const n = this.notes.get(key(x)), trunk = x.repo.trunk?.replace(/^origin\//, "");
      return this.row(t, `late-${key(x)}`, yellow, x, where(x), x.behind ? `${count(x.behind, "commit")} behind` : `On branch ${x.branch ?? "(none)"}, which is ${count(x.late, "commit")} behind ${trunk}`,
        [x.behind ? v.button(t, `update-${key(x)}`, n?.busy ? "Updating…" : "Update", (cx) => this.update(cx, x), { off: n?.busy, tip: "Brings in the new commits. Stops if they would touch your changes." }) : about(x, `the branch ${x.branch} checked out, which is ${x.late} commits behind ${trunk}`)], n?.why);
    }), 5));

    const prs = [...new Set(all.map((x) => x.repo.slug).filter((s) => s?.startsWith(`${OWNER}/`)))];
    for (const m of order) {
      const f = this.found.get(m), l = f?.look;
      if (f?.error) out.push(v.heading(t, this.place(m), `Can't look right now: ${f.error}`, red));
      if (!l) continue;
      const trees = l.repos.reduce((n, r) => n + r.trees.length, 0), stashes = l.repos.reduce((n, r) => n + r.stashes, 0);
      out.push(v_flex().px(16).pt(12).gap(3).child(h_flex().gap(8).child(div().text_size(12).font_semibold().child(m ? this.place(m) : "This Mac"))
        .child(div().text_size(11.5).text_color(l.disk >= 90 ? red : t.dim).child(`disk ${l.disk}% full, ${gb(l.free)} free · ${count(l.repos.length, "repository", "repositories")}, ${count(trees, "copy", "copies")} · ${count(stashes, "stash", "stashes")}`)))
        .when(l.loose.length > 0, (el) => el.child(h_flex().flex_wrap().gap_x(8).text_size(11.5).line_height("16px").text_color(t.dim).child("Not in git, so no history and no copy anywhere:")
          .children(l.loose.map((x) => (m ? div().child(base(x.path)) : v.press(t, div().child(base(x.path)), `loose-${x.path}`, () => this.finder(x.path), "Open in Finder")))))));
    }
    if (prs.length) out.push(h_flex().px(16).py(12).child(v.link(t, "code-prs", "All open pull requests on GitHub", () => openLink(`https://github.com/pulls?q=is%3Aopen+is%3Apr+org%3A${OWNER}`))));
    if (!order.length || (this.busy.size && !all.length)) out.push(div().px(16).py(14).text_size(12).text_color(t.dim).child("Looking through your repositories…"));
    return out;
  }

  // For the window's header.
  age() {
    if (this.busy.size) return "Looking and asking GitHub…";
    const at = Math.min(...[...this.found.values()].map((f) => f.at));
    return Number.isFinite(at) ? `Checked ${Math.round((Date.now() - at) / 60000) || "under 1"} min ago` : "Looking…";
  }
}
