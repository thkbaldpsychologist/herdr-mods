// Deploys (⇧⌘R, the rocket in the top bar, or a toast): what is live, what is on its way and what
// failed, for every project in projects.js, and the buttons to ship. Also whether the sites answer,
// where the app stores are with each app, the machines, and the jobs that run by themselves. A button first opens what would
// go out; only the second click, on the filled button, starts anything. The 0 px block with
// props.worker in layouts/guarded.json does the watching (worker.js).
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, ScrollHandle } from "gpui-base";
import { checking, closeOverlay, openOverlay, props, setShared, shared, theme } from "herdr";
import { MACHINES, OWNER, PANEL, PROJECTS } from "./projects.js";
import { headSha, mergePr, openLink, repoUrl, runsOf, slug, startRun, workflowFile } from "./github.js";
import { Code } from "./code.js";
import { Running } from "./running.js";
import { parseWorkflowInputs } from "./workflow-inputs.js";
import { POKE, STATUS, Worker } from "./worker.js";

const BILLING = `https://github.com/organizations/${OWNER}/settings/billing`;
const PAGE = "deploys.page";   // the page shown last: "deploys", "running" or "code"
const SEEN = "deploys.seen";   // failed runs the person has looked at: the top bar stops showing them
const bad = (run) => run?.conclusion === "failure" || run?.conclusion === "timed_out";
const span = (ms) => { const m = Math.max(0, Math.round(ms / 60000)); return m < 1 ? "under a minute" : m < 60 ? `${m} min` : m < 2880 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} days`; };
const since = (when) => `${span(Date.now() - (typeof when === "number" ? when : Date.parse(when)))} ago`;
// An approved iOS version this window let out after the stores were last asked: it's on its way.
const released = (app) => app?.ios?.kind === "approved" && app.publish?.conclusion === "success" && Date.parse(app.publish.end) > (app.at ?? 0);
const seconds = (ms) => `${(ms / 1000).toFixed(1)} s`;
// What the stores call it -> what it means.
const STORE_WORDS = {
  PREPARE_FOR_SUBMISSION: "Not sent for review yet", READY_FOR_REVIEW: "Not sent for review yet", WAITING_FOR_REVIEW: "Waiting for review", IN_REVIEW: "In review",
  PENDING_DEVELOPER_RELEASE: "Passed review, waiting for you", PENDING_APPLE_RELEASE: "Passed review, Apple releases it", PROCESSING_FOR_DISTRIBUTION: "Going live", ACCEPTED: "Passed review",
  READY_FOR_DISTRIBUTION: "Live", READY_FOR_SALE: "Live", REJECTED: "Rejected", METADATA_REJECTED: "Rejected (store page)", INVALID_BINARY: "Rejected (build)", DEVELOPER_REJECTED: "Withdrawn", WAITING_FOR_EXPORT_COMPLIANCE: "Waiting for export compliance",
  APPROVED_NOT_PUBLISHED: "Passed review, waiting for you", READY_TO_PUBLISH: "Passed review, waiting for you", NOT_APPROVED: "Rejected", NOT_SENT_FOR_REVIEW: "Not sent for review yet", DRAFT: "Draft", PUBLISHED: "Live", AVAILABLE: "Live", COMPLETED: "Live",
};
const storeWords = (state) => STORE_WORDS[state] ?? `${state[0]}${state.slice(1).toLowerCase().replace(/_/g, " ")}`;
const count = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

export default class Deploys extends View {
  init(_props, cx) {
    const p = props() ?? {};
    this.isWorker = p.worker === true;
    if (checking()) return;
    if (this.isWorker) { new Worker().start(cx); return; }
    this.overlay = p.overlay;
    this.handle = cx.focus_handle();
    this.handle.focus();
    this.scroll = ScrollHandle.new();
    this.open = null;     // { id, what: "deploy" | "release" | "merge" | "publish" | "commits" | "prs", ... }
    this.sentStore = {};  // the same for the store buttons
    this.sent = {};       // project id -> { at, text } right after a click, until the run shows up
    setShared(POKE, Date.now());
    const failed = PROJECTS.map((x) => shared(STATUS)?.projects?.[x.id]?.run).filter(bad).map((r) => r.id);
    if (failed.length) setShared(SEEN, failed);
    this.page = ["running", "code"].includes(shared(PAGE)) ? shared(PAGE) : "deploys";
    this.running = new Running(this);
    this.code = new Code(this);
    this.running.tick(cx, true);   // once, so the tab can say how many were forgotten
    if (this.page === "code") this.code.tick(cx);
    cx.timer.every(5000, (cx) => { if (this.page === "running") this.running.tick(cx); cx.notify(); });
  }

  // ---- what the buttons do --------------------------------------------------------------------

  toggle(cx, id, what, more = {}) {
    for (const f of this.open?.fields ?? []) f.input?.release();
    const same = this.open?.id === id && this.open.what === what && this.open.mode === more.mode && this.open.pr?.number === more.pr?.number;
    this.open = same ? null : { id, what, error: null, busy: false, ...more };
    if (this.open) this.reveal(cx);
    cx.notify();
  }

  // Brings the opened project, with its confirm button, into view once it has been laid out.
  reveal(cx) {
    const at = PROJECTS.findIndex((p) => p.id === this.open?.id);
    if (at >= 0) cx.timer.after(60, (cx) => { this.scroll.scroll_to_item(at); cx.notify(); });
  }

  // The form comes from the workflow file itself, so a changed input shows up here by itself.
  release(cx, p, mode) {
    this.toggle(cx, p.id, "release", { mode, sha: shared(STATUS)?.repos?.[p.repo]?.head?.sha });
    const open = this.open;
    if (!open) return;
    cx.spawn(async (cx) => {
      try {
        const spec = parseWorkflowInputs(await workflowFile(p));
        const modes = spec.inputs.find((i) => i.name === "mode")?.options ?? [];
        if (!spec.dispatchable || !modes.includes(mode)) throw new Error(`${p.file} no longer has the mode “${mode}”.`);
        if (this.open !== open) return;
        open.fields = spec.inputs.filter((i) => i.name !== "mode" && !(p.hide?.[mode] ?? []).includes(i.name)).map((i) => {
          const field = { ...i, value: i.default };
          if (i.type !== "choice" && i.type !== "boolean") {
            field.input = InputState.new({ placeholder: i.default || (i.required ? "needed" : "optional") });
            field.input.on("change", (_e, cx) => { field.value = field.input.value().trim(); cx.notify(); });
          }
          return field;
        });
        this.reveal(cx);
      } catch (e) { open.error = String(e.message ?? e); }
      cx.notify();
    });
  }

  go(cx, p, text, act, file = p.file) {
    const open = this.open;
    if (!open || open.busy) return;
    open.busy = true; open.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const now = (await runsOf(p, file)).find((r) => r.branch === p.branch);
        if (now && now.status !== "completed") throw new Error("One is already running. Wait for it, then try again.");
        // What goes out has to be what the person was looking at.
        if (open.sha && await headSha(p) !== open.sha) { setShared(POKE, Date.now()); throw new Error(`${p.branch} has a newer commit now. The list is being refreshed; close this and look again.`); }
        await act();
        if (file === p.file) this.sent[p.id] = { at: Date.now(), text, was: now?.id ?? null };
        else this.sentStore[p.id] = { at: Date.now(), text, release: true };
        if (this.open === open) this.toggle(cx, open.id, open.what, open);
        for (const ms of [0, 6000, 15000]) cx.timer.after(ms + 1, () => setShared(POKE, Date.now() + ms));
      } catch (e) { open.busy = false; open.error = String(e.message ?? e); }
      cx.notify();
    });
  }

  // Asks the stores again through the project's "Store watch" workflow, which only looks.
  checkStores(cx, p) {
    if (Date.now() - (this.sentStore[p.id]?.at ?? 0) < 60000) return;
    this.sentStore[p.id] = { at: Date.now(), text: "Asking the stores…" };
    cx.notify();
    cx.spawn(async (cx) => {
      try { await startRun(p, p.watch, {}); for (const ms of [8000, 45000]) cx.timer.after(ms, () => setShared(POKE, Date.now() + ms)); }
      catch (e) { this.sentStore[p.id] = { at: Date.now(), text: String(e.message ?? e), bad: true }; }
      cx.notify();
    });
  }

  askWhy(run, name, repo, where) {
    closeOverlay(this.overlay);
    openOverlay({ mod: "continue-in", kind: "dialog", width: 700, height: 560, props: {
      ask: `The GitHub Actions run “${name}” of ${repo} failed${where ? ` at “${where}”` : ""}: ${run.url}\nRead its log (gh run view ${run.id} -R ${repo} --log-failed), tell me the cause in plain words and how to fix it. Don't deploy, re-run or merge anything.`,
      go: false } });
  }

  // ---- drawing --------------------------------------------------------------------------------

  button(t, id, text, action, { primary = false, ink = null, off = false, tip = null, on = false } = {}) {
    return h_flex().id(id).h(26).px(10).flex_none().items_center().rounded(7).border_1().text_size(12).font_medium()
      .border_color(ink ?? (primary ? t.solid : t.input)).bg(ink ? `${ink}26` : primary ? t.solid : on ? t.selected : t.raised).text_color(ink ?? (primary ? t.solid_foreground : t.foreground))
      .when(off, (el) => el.opacity(0.45)).when(!off, (el) => el.cursor_pointer().hover((s) => s.opacity(0.85)).on_click((_e, cx) => action(cx)))
      .when(Boolean(tip), (el) => el.tooltip(tip)).child(text);
  }

  link(t, id, text, action, ink = null) {
    return div().id(id).flex_none().text_size(11.5).text_color(ink ?? t.muted).cursor_pointer().hover((s) => s.text_color(t.foreground)).on_click((_e, cx) => action(cx)).child(text);
  }

  // Words that open a page in the browser; its address is the tooltip. They only ever open something.
  web(t, el, id, url, tip = null) {
    return !url ? el : this.press(t, el, id, () => openLink(url), tip ?? url.replace(/^https:\/\/|\/$/g, ""));
  }
  press(t, el, id, act, tip = null) {
    return el.id(id).cursor_pointer().when(Boolean(tip), (x) => x.tooltip(tip)).hover((h) => h.text_color(t.accent).underline()).on_click((_e, cx) => act(cx));
  }
  turn(cx, page) {
    this.page = page; setShared(PAGE, page);
    if (page === "running") this.running.tick(cx, true);
    if (page === "code") this.code.tick(cx);
    cx.notify();
  }

  // [colour, headline, detail]
  words(t, p, s) {
    const run = s?.run, green = t.ansi2 ?? t.accent, red = t.ansi1 ?? t.blocked;
    const sent = this.sent[p.id];
    if (sent && (Date.now() - sent.at > 90000 || (run && run.id !== sent.was))) delete this.sent[p.id];
    if (this.sent[p.id]) return [t.working ?? t.accent, sent.text, "Starting on GitHub…"];
    if (!s) return [t.dim, "Looking…", null];
    if (!run) return [t.dim, p.kind === "app" ? "No release from here yet" : "Never deployed", null];
    const verb = p.kind === "app" ? "Release" : "Deploy";
    if (run.status !== "completed") return [t.working ?? t.accent, `${p.kind === "app" ? "Releasing" : "Deploying"}, ${span(Date.now() - Date.parse(run.at))}${s.took ? ` of about ${span(s.took)}` : ""}`, s.where];
    if (bad(run)) return [red, `${verb} failed ${since(run.end)}`, s.where];
    if (run.conclusion !== "success") return [t.dim, `${verb} ${run.conclusion ?? "stopped"} ${since(run.end)}`, null];
    return [green, `${p.kind === "app" ? "Last release finished" : "Deployed"} ${since(run.end)}`, p.kind === "app" ? null : `${run.sha.slice(0, 7)} ${s.good?.sha === s.head?.sha ? s.head.title : run.title}`];
  }

  panel(t, children, error) {
    return v_flex().mt(8).p(11).gap(9).rounded(8).border_1().border_color(t.border).bg(t.raised).text_size(12).line_height("17px").children(children)
      .when(Boolean(error), (el) => el.child(div().text_color(t.ansi1 ?? t.blocked).child(error ?? "")));
  }

  confirmRow(t, id, text, act) {
    const busy = this.open.busy;
    return h_flex().gap(8).items_center()
      .child(this.button(t, `${id}-yes`, busy ? "Starting…" : text, act, { primary: true, off: busy }))
      .child(this.button(t, `${id}-no`, "Cancel", (cx) => this.toggle(cx, this.open.id, this.open.what, this.open), { off: busy }));
  }

  titles(t, p, s) {
    const list = s?.ahead?.titles ?? [], total = s?.ahead?.n ?? 0, shas = s?.ahead?.shas ?? [];
    return v_flex().gap(2).children(list.slice(0, 12).map((x, i) => h_flex().child(this.web(t, div().min_w(0).truncate().text_color(t.muted).child(`• ${x}`), `commit-${p.id}-${i}`, shas[i] && repoUrl(p.repo, `/commit/${shas[i]}`)))))
      .when(total > 12, (el) => el.child(h_flex().child(this.web(t, div().text_color(t.dim).child(`and ${total - 12} more`), `commits-${p.id}`, s.good && repoUrl(p.repo, `/compare/${s.good.sha}...${p.branch}`)))));
  }

  detail(t, p, s, repo) {
    const o = this.open, head = repo?.head, n = s?.ahead?.n ?? 0;
    if (o.what === "commits") return this.panel(t, [this.titles(t, p, s)]);
    if (o.what === "deploy") {
      const lead = n > 0 ? `${count(n, "commit")} on ${p.branch} will go to ${p.where}:` : `${p.branch} is already what's deployed. This builds and deploys the same code again to ${p.where}.`;
      return this.panel(t, [div().child(lead), ...(n > 0 ? [this.titles(t, p, s)] : []),
        ...(s?.took ? [div().text_color(t.dim).child(`Usually takes about ${span(s.took)}.`)] : []),
        this.confirmRow(t, `go-${p.id}`, "Deploy now", (cx) => this.go(cx, p, "Deploy started", () => startRun(p, p.file, {})))], o.error);
    }
    if (o.what === "publish") return this.panel(t, [
      div().child(`Releases ${p.name} ${o.version} to everyone on the App Store. It shows up there within minutes and can't be taken back.`),
      this.confirmRow(t, `pub-${p.id}`, `Release ${o.version} now`, (cx) => this.go(cx, p, `Releasing ${o.version}…`, () => startRun(p, p.publish, { platform: "ios" }), p.publish))], o.error);
    if (o.what === "merge") return this.panel(t, [
      div().child(`Merges #${o.pr.number} “${o.pr.title}” into ${p.branch}, which deploys it to ${p.where} by itself.`),
      div().text_color(o.pr.checks === "SUCCESS" ? t.dim : t.ansi3 ?? t.accent).child(o.pr.checks === "SUCCESS" ? "Its checks passed." : "No checks ran on it."),
      this.confirmRow(t, `merge-${p.id}`, "Merge and deploy", (cx) => this.go(cx, p, `Merged #${o.pr.number}`, () => mergePr(p, o.pr, repo.merge)))], o.error);
    // The list as it was when it was opened: a row must not move under the pointer.
    if (o.what === "prs") return this.panel(t, o.prs.map((pr) => {
      const stop = pr.checks === "FAILURE" || pr.checks === "ERROR" ? "Its checks failed" : pr.checks === "PENDING" || pr.checks === "EXPECTED" ? "Its checks are still running" : pr.mergeable === "CONFLICTING" ? "It conflicts with the branch" : null;
      return h_flex().gap(8).items_center().child(div().id(`pr-${pr.number}`).flex_1().min_w(0).truncate().cursor_pointer().tooltip("Open on GitHub").hover((h) => h.text_color(t.accent)).on_click(() => openLink(pr.url)).child(`#${pr.number} ${pr.title}`))
        .when(Boolean(stop), (el) => el.child(div().flex_none().text_color(t.dim).child(stop ?? "")))
        .when(p.kind === "live" && !stop, (el) => el.child(this.button(t, `pr-go-${pr.number}`, "Merge and deploy…", (cx) => this.toggle(cx, p.id, "merge", { pr, sha: head?.sha }))));
    }));
    // A release.
    const [label, about] = p.modes[o.mode];
    if (!o.fields) return this.panel(t, [div().text_color(t.dim).child(o.error ? "" : "Reading the workflow…")], o.error);
    const value = (name) => o.fields.find((f) => f.name === name)?.value;
    const stores = { both: "both stores", ios: "iOS only", android: "Android only" }[value("platforms")] ?? "";
    const dry = value("dry_run") === "true";
    const missing = o.fields.find((f) => f.required && !f.value);
    const field = (f) => h_flex().gap(10).items_start()
      .child(v_flex().w(190).flex_none().child(div().child(f.name.replace(/_/g, " "))).when(Boolean(f.description) && f.description.toLowerCase() !== f.name.replace(/_/g, " "), (el) => el.child(div().text_size(10.5).line_height("14px").text_color(t.dim).child(f.description))))
      .child(f.input ? h_flex().h(26).px(8).w(200).items_center().rounded(6).border_1().border_color(t.input).child(Input.new(f.input).h_full().flex_1().min_w(0).text_size(12))
        : h_flex().gap(5).children((f.type === "boolean" ? ["false", "true"] : f.options).map((v) => this.button(t, `f-${f.name}-${v}`, f.type === "boolean" ? (v === "true" ? "Yes" : "No") : v, (cx) => { f.value = v; cx.notify(); }, { on: f.value === v }).when(f.value === v, (el) => el.border_color(t.accent)))));
    return this.panel(t, [
      div().child(about), ...(n > 0 ? [div().text_color(t.dim).child(`${count(n, "commit")} on ${p.branch} since the last release from here. Newest: ${head?.title ?? ""}`)] : []),
      ...o.fields.map(field),
      this.confirmRow(t, `rel-${p.id}`, dry ? `Dry run: ${label.toLowerCase()}, ${stores}` : `Ship ${label.toLowerCase()}, ${stores}`, (cx) =>
        missing ? (o.error = `Fill in “${missing.name}” first.`, cx.notify()) : this.go(cx, p, dry ? "Dry run started" : `${label} started`, () => startRun(p, p.file, { mode: o.mode, ...Object.fromEntries(o.fields.filter((f) => f.value !== "").map((f) => [f.name, f.value])) })))], o.error);
  }

  project(t, p, status) {
    const s = status?.projects?.[p.id], repo = status?.repos?.[p.repo];
    const view = s ? { ...s, head: repo?.head } : null;
    const [ink, headline, detail] = this.words(t, p, view);
    const running = Boolean(this.sent[p.id]) || (s?.run && s.run.status !== "completed");
    const n = s?.ahead?.n ?? 0, prs = p.kind === "live" ? repo?.prs ?? [] : [];
    const on = (what, mode) => this.open?.id === p.id && this.open.what === what && this.open.mode === mode;
    const busyTip = "One is running. You can start another when it ends.";
    const site = status?.sites?.[p.id], app = status?.apps?.[p.id], red = t.ansi1 ?? t.blocked;
    const days = site?.cert ? Math.round((site.cert - Date.now()) / 86400000) : null;
    const links = h_flex().gap(12).items_center()
      .when(Boolean(site?.at), (el) => el.child(this.web(t, div().flex_none().text_size(11.5).text_color(site?.fails ? red : t.dim)
        .child(!site?.fails ? `Up, ${seconds(site?.ms ?? 0)}` : `Site ${site.code ? `gives error ${site.code}` : "doesn't answer"}, ${span(Date.now() - site.since)}`), `up-${p.id}`, p.site)))
      .when(days !== null && days < 21, (el) => el.child(div().flex_none().text_size(11.5).text_color(days < 10 ? red : t.ansi3 ?? t.accent).child(`certificate ends in ${days} days`)))
      .when(n > 0, (el) => el.child(this.link(t, `ahead-${p.id}`, `${count(n, "commit")} ${p.kind === "app" ? "since the last release" : "not deployed yet"}`, (cx) => this.toggle(cx, p.id, "commits"), p.kind === "live" && !running ? t.ansi3 ?? t.accent : null)))
      .when(prs.length > 0, (el) => el.child(this.link(t, `prs-${p.id}`, count(prs.length, "open pull request"), (cx) => this.toggle(cx, p.id, "prs", { prs }))))
      .when(Boolean(s?.run), (el) => el.child(this.link(t, `log-${p.id}`, "Log", () => openLink(s.run.url))))
      .when(bad(s?.run), (el) => el.child(this.link(t, `why-${p.id}`, "Ask AI why it failed", () => this.askWhy(s.run, p.file, slug(p), s.where), t.accent)));
    return v_flex().id(`project-${p.id}`).px(16).py(11).border_b_1().border_color(t.border)
      .child(h_flex().gap(10).items_start()
        .child(div().mt(5).size(8).flex_none().rounded_full().bg(ink))
        .child(v_flex().flex_1().min_w(0).gap(2)
          .child(h_flex().gap(7).items_center().child(this.web(t, div().flex_none().text_size(13).font_semibold().child(p.name), `name-${p.id}`, p.site ?? repoUrl(p.repo)))
            .children((p.stores ? [["App Store", p.stores.ios], ["Google Play", p.stores.android]] : [[p.where, p.site]]).map(([text, url]) => this.web(t, div().min_w(0).truncate().text_size(11.5).text_color(t.muted).child(text), `where-${p.id}-${text}`, url))))
          .child(h_flex().gap(7).text_size(12).child(this.web(t, div().flex_none().text_color(running || bad(s?.run) ? ink : t.muted).child(headline), `run-${p.id}`, s?.run?.url, "Open this run on GitHub"))
            .when(Boolean(detail), (el) => el.child(this.web(t, div().min_w(0).truncate().text_color(t.dim).child(detail ?? ""), `what-${p.id}`, s?.run && (s.run.conclusion === "success" ? repoUrl(p.repo, `/commit/${s.run.sha}`) : s.run.url), s?.run?.conclusion === "success" ? "Open this commit on GitHub" : "Open this run on GitHub"))))
          .child(links))
        .child(h_flex().gap(6).flex_none()
          .when(p.kind === "live", (el) => el.child(this.button(t, `deploy-${p.id}`, n > 0 ? "Deploy…" : "Deploy again…", (cx) => this.toggle(cx, p.id, "deploy", { sha: repo?.head?.sha }), { off: running || !repo?.head, tip: running ? busyTip : null, on: on("deploy"), primary: n > 0 && !running })))
          .when(p.kind === "app", (el) => el.children(Object.entries(p.modes).map(([mode, [label, about]]) =>
            this.button(t, `${mode}-${p.id}`, `${label}…`, (cx) => this.release(cx, p, mode), { off: running, tip: running ? busyTip : about, on: on("release", mode) }))))))
      .when(p.kind === "app", (el) => el.child(this.stores(t, p, app)))
      .when(this.open?.id === p.id, (el) => el.child(this.detail(t, p, s, repo)));
  }

  // Where each store is with the app, and the way to let an approved version out.
  stores(t, p, app) {
    const green = t.ansi2 ?? t.accent, red = t.ansi1 ?? t.blocked, yellow = t.ansi3 ?? t.accent;
    const pub = app?.publish;
    let note = this.sentStore[p.id];
    if (note && (Date.now() - note.at > 90000 || (note.release && pub && Date.parse(pub.at) > note.at - 5000))) { delete this.sentStore[p.id]; note = null; }
    // From the click until GitHub's run is seen, and while it runs: the button must not work twice.
    const going = Boolean(note?.release) || (pub && pub.status !== "completed");
    const row = (store, name) => {
      const v = app?.[store], live = store === "ios" ? app?.live : null, page = p.stores[store], consoleName = store === "ios" ? "App Store Connect" : "Play Console";
      const out = store === "ios" && released(app);
      const ink = !v ? t.dim : out || v.kind === "live" ? green : v.kind === "approved" ? green : v.kind === "rejected" ? red : yellow;
      return h_flex().h(v?.kind === "approved" ? 32 : 24).gap(8).items_center().text_size(12)
        .child(h_flex().w(76).flex_none().child(this.web(t, div().text_color(t.muted).child(name), `store-${store}-${p.id}`, page)))
        .child(this.web(t, div().flex_none().text_color(t.foreground).child(v?.version ?? "–"), `version-${store}-${p.id}`, page))
        .child(this.web(t, div().min_w(0).truncate().text_color(ink).child(!v ? "Not checked yet" : out ? "Released, going live" : storeWords(v.state)), `state-${store}-${p.id}`, p.consoles[store], consoleName))
        // Apple's public list is hours behind its own "live".
        .when(Boolean(live) && v?.kind !== "live" && live.version !== v?.version, (el) => el.child(this.web(t, div().flex_none().text_color(t.dim).child(`${live.version} is live`), `now-${store}-${p.id}`, page)))
        .when(Boolean(live?.rating), (el) => el.child(this.web(t, div().flex_none().text_color(t.dim).child(`★ ${live.rating.toFixed(1)} (${live.count})`), `stars-${store}-${p.id}`, page)))
        .child(div().flex_1())
        .when(store === "ios" && v?.kind === "approved" && !out, (el) => el.child(this.button(t, `publish-${p.id}`, going ? "Releasing…" : `Release ${v.version}…`, (cx) => this.toggle(cx, p.id, "publish", { version: v.version }), { primary: true, off: going })))
        .when(store === "android" && v?.kind === "approved", (el) => el.child(this.button(t, `play-${p.id}`, "Publish in Play Console", () => openLink(p.consoles.android), { primary: true, tip: "Google has no way to do this from outside: press “Publish changes” on the page that opens." })))
        .when(Boolean(v) && v.kind !== "approved", (el) => el.child(this.link(t, `console-${store}-${p.id}`, consoleName, () => openLink(p.consoles[store]), t.dim)));
    };
    return v_flex().mt(6).ml(18).pl(10).border_l_1().border_color(t.border).child(row("ios", "App Store")).child(row("android", "Google Play"))
      .child(h_flex().h(20).gap(10).text_size(11).text_color(t.dim)
        .child(div().min_w(0).truncate().when(Boolean(note?.bad), (el) => el.text_color(red)).child(note?.text ?? (app?.checking ? "Asking the stores…" : app?.at ? `Stores asked ${since(app.at)}` : "")))
        .when(!app?.checking && !note, (el) => el.child(this.link(t, `ask-${p.id}`, "Ask again", (cx) => this.checkStores(cx, p))))
        .when(pub?.conclusion === "failure", (el) => el.child(this.link(t, `pub-log-${p.id}`, "The last release attempt failed: log", () => openLink(pub.url), red))));
  }

  // Everything that wants the person, worst first, in a few words each.
  // [what, where a click on it goes]
  needs(status) {
    const out = [], web = (url) => () => openLink(url);
    for (const p of PROJECTS) {
      const s = status?.projects?.[p.id], site = status?.sites?.[p.id], app = status?.apps?.[p.id];
      if (site?.fails > 1) out.push([`${p.where} is down`, web(p.site)]);
      if (bad(s?.run)) out.push([`${p.name} ${p.kind === "app" ? "release" : "deploy"} failed`, web(s.run.url)]);
      for (const [k, name] of [["ios", "App Store"], ["android", "Google Play"]]) {
        if (app?.[k]?.kind === "approved" && !(k === "ios" && released(app))) out.push([`${p.name} ${app[k].version} can go out on ${name}`, web(p.consoles[k])]);
        if (app?.[k]?.kind === "rejected") out.push([`${p.name} was rejected by ${name}`, web(p.consoles[k])]);
      }
    }
    for (const m of MACHINES) {
      const v = status?.machines?.[m.host], go = this.machineGo(m);
      if (v?.error) out.push([`${m.name} can't be reached`, go]);
      else if (v?.at) {
        if (v.disk >= 90) out.push([`${m.name} disk ${v.disk}% full`, go]);
        if (v.mem >= 94) out.push([`${m.name} memory ${v.mem}% used`, go]);
        if (v.load / v.cores >= 2) out.push([`${m.name} CPU overloaded`, go]);
      }
    }
    for (const r of status?.runners ?? []) if (!r.online) out.push([`${r.name} is offline`, web(repoUrl(r.repo ?? PROJECTS[0].repo, "/settings/actions/runners"))]);
    if (status?.servers?.bad?.length) out.push([`${status.servers.bad.join(", ")} unhealthy`, web(PANEL.url)]);
    const other = (status?.jobs ?? []).filter((j) => !j.unpaid);
    if (status?.billing?.stuck) out.push([`GitHub billing: some ${PROJECTS.find((p) => p.repo === status.billing.stuck.repo)?.name ?? ""} jobs don't start`, web(BILLING)]);
    if (other.length) out.push([`${count(other.length, "scheduled job")} failing`, web(other[0].url)]);
    return out;
  }

  // A machine's own page: its control panel if it has one, else the Running page.
  machineGo(m) { return m.url ? () => openLink(m.url) : (cx) => this.turn(cx, "running"); }

  heading(t, text, note, ink = null) {
    return h_flex().px(16).pt(14).pb(4).gap(8).items_center().child(div().text_size(12).font_semibold().child(text)).child(div().min_w(0).truncate().text_size(11.5).text_color(ink ?? t.dim).child(note));
  }

  machines(t, status) {
    const red = t.ansi1 ?? t.blocked, yellow = t.ansi3 ?? t.accent, green = t.ansi2 ?? t.accent;
    const meter = (name, pct, text, warn, stop, tip) => h_flex().id(`meter-${tip}`).w(128).flex_none().gap(6).items_center().text_size(11).tooltip(tip)
      .child(div().flex_none().text_color(t.dim).child(name))
      .child(div().w(34).h(3).flex_none().rounded_full().overflow_hidden().bg(t.border).child(div().h_full().w(`${Math.max(4, Math.min(100, pct))}%`).rounded_full().bg(pct >= stop ? red : pct >= warn ? yellow : green)))
      .child(div().min_w(0).truncate().text_color(pct >= stop ? red : t.muted).child(text));
    const rows = MACHINES.map((m) => {
      const v = status?.machines?.[m.host];
      return v_flex().px(16).py(6).gap(3)
        .child(h_flex().gap(7).items_center().child(div().size(7).flex_none().rounded_full().bg(!v?.at ? t.dim : v.error || v.load / v.cores >= 2 || v.mem >= 94 || v.disk >= 90 ? red : green)).child(this.press(t, div().text_size(12.5).font_medium().child(m.name), `machine-${m.host}`, this.machineGo(m), m.url ? "Open its control panel" : "What runs there")).child(div().text_size(11.5).text_color(t.dim).child(m.about))
          .when(Boolean(v?.error), (el) => el.child(div().text_size(11.5).text_color(red).child("can't be reached"))))
        .when(Boolean(v?.at), (el) => el.child(h_flex().pl(14).gap(8)
          .child(meter("CPU", (v.load / v.cores) * 100, `${Math.round((v.load / v.cores) * 100)}%`, 100, 200, `${m.name}: ${v.load.toFixed(1)} programs want ${v.cores} cores (last 5 minutes). Over 100% means waiting.`))
          .child(meter("Memory", v.mem, `${v.mem}%`, 85, 94, `${m.name}: ${v.mem}% of ${v.memGb} GB memory in use`))
          .child(meter("Disk", v.disk, `${v.disk}%`, 80, 90, `${m.name}: disk ${v.disk}% full, ${v.freeGb} GB left`))
          .when(Boolean(v.gpu), (el) => el.child(meter("GPU", v.gpu.mem, `${v.gpu.mem}%`, 101, 102, `${m.name}: graphics card memory ${v.gpu.mem}% used, ${v.gpu.busy}% busy`)))));
    });
    const list = status?.runners ?? [];
    return v_flex().child(this.heading(t, "Machines", "")).children(rows)
      .when(list.length > 0, (el) => el.child(h_flex().px(16).pl(30).pb(6).gap(12).text_size(11.5).text_color(t.dim).child("Build machines:")
        .children(list.map((r) => this.web(t, div().text_color(r.online ? t.muted : red).child(`${r.name} ${!r.online ? "offline" : r.busy ? "building" : "ready"}`), `runner-${r.name}`, r.repo && repoUrl(r.repo, r.busy ? "/actions" : "/settings/actions/runners"))))));
  }

  jobs(t, status) {
    const jobs = status?.jobs ?? [], stuck = status?.billing?.stuck;
    const bill = !stuck ? null : v_flex().child(this.heading(t, "GitHub billing", "", null)).child(h_flex().px(16).pl(30).py(4).gap(8).items_center().text_size(12)
      .child(this.web(t, div().flex_1().min_w(0).text_color(t.ansi1 ?? t.blocked).child(`GitHub isn't starting jobs on its own machines: a payment failed, or the spending limit is used up. Last refused: ${stuck.name}, ${PROJECTS.find((p) => p.repo === stuck.repo)?.name ?? stuck.repo}, ${since(stuck.at)}. Deploys and releases use your own build machines, so they still work.`), "billing-run", stuck.url, "Open the refused run on GitHub"))
      .child(this.button(t, "billing", "Billing…", () => openLink(BILLING), { tip: "Opens GitHub's billing page in the browser" })));
    return v_flex().pb(10).when(Boolean(bill), (el) => el.child(bill)).child(this.heading(t, "Scheduled jobs", jobs.length ? `${jobs.length} failing` : "none failing", jobs.length ? t.ansi3 ?? t.accent : null))
      .children(jobs.map((j) => h_flex().id(`job-${j.id}`).px(16).pl(30).h(24).gap(8).items_center().text_size(12)
        .child(this.web(t, div().min_w(0).truncate().child(j.name), `job-name-${j.id}`, j.url, "Open this run on GitHub")).child(div().flex_none().text_size(11.5).text_color(t.dim).child(`${PROJECTS.find((p) => p.repo === j.repo)?.name ?? j.repo} · ${j.fails > 1 ? `failed ${j.fails} times in a row` : "failed"}, last ${since(j.at)}`))
        .child(div().flex_1())
        .child(this.link(t, `job-log-${j.id}`, "Log", () => openLink(j.url)))
        .when(!j.unpaid, (el) => el.child(this.link(t, `job-why-${j.id}`, "Ask AI why", () => this.askWhy(j, j.name, `${OWNER}/${j.repo}`, null), t.accent)))));
  }

  render() {
    if (this.isWorker || checking()) return div();
    const t = theme(), status = shared(STATUS), srv = status?.servers;
    const needs = this.needs(status);
    const old = status?.at && Date.now() - status.at > 180000;
    return v_flex().id("deploys").track_focus(this.handle).size_full().bg(t.popover).text_color(t.foreground)
      .child(h_flex().h(46).flex_none().px(16).gap(9).items_center().border_b_1().border_color(t.border)
        .child(svg("mods/deploys/deploy.svg").size(15).text_color(t.muted))
        .children([["deploys", "Deploys"], ["running", "Running"], ["code", "Code"]].map(([id, text]) => h_flex().id(`page-${id}`).h(26).px(9).items_center().rounded(7).text_size(13.5).font_semibold().cursor_pointer()
          .when(this.page === id, (el) => el.bg(t.selected)).text_color(this.page === id ? t.foreground : t.muted).hover((h) => h.text_color(t.foreground))
          .on_click((_e, cx) => this.turn(cx, id)).gap(6).child(text)
          .when(id === "running" && this.running.forgotten().length > 0, (el) => el.child(div().px(5).rounded_full().bg(`${t.ansi3 ?? t.accent}26`).text_size(10.5).text_color(t.ansi3 ?? t.accent).child(String(this.running.forgotten().length))))))
        .child(div().flex_1())
        .child(div().text_size(11).text_color(status?.error || old ? t.ansi1 ?? t.blocked : t.dim).child(this.page === "code" ? this.code.age() : status?.error ? `GitHub: ${status.error.slice(0, 70)}` : status?.at ? `Checked ${since(status.at)}` : "Looking…"))
        .child(this.link(t, "deploys-refresh", "Refresh", (cx) => (this.page === "deploys" ? setShared(POKE, Date.now()) : this[this.page].tick(cx, true, true)))))
      .when(needs.length > 0 && this.page === "deploys", (el) => el.child(h_flex().flex_none().px(16).py(8).gap(8).items_start().border_b_1().border_color(t.border).bg(`${t.ansi3 ?? t.accent}14`).text_size(12).line_height("17px")
        .child(div().flex_none().font_semibold().text_color(t.ansi3 ?? t.accent).child("Needs a look")).child(h_flex().flex_1().min_w(0).flex_wrap().gap_x(14).gap_y(2).children(needs.map(([text, go], i) => this.press(t, div().child(text), `need-${i}`, go))))))
      .child(v_flex().id("deploys-list").flex_1().min_h(0).overflow_y_scroll().track_scroll(this.scroll).children(this.page !== "deploys" ? this[this.page].render(t) : [...(PROJECTS.length ? [] : [div().px(16).py(14).text_size(12.5).line_height("19px").text_color(t.muted).child("No projects yet. List yours in mods/deploys/projects.js: there is an example in the file, or ask an agent to fill it in from your repositories. Running and Code work without it.")]), ...PROJECTS.map((p) => this.project(t, p, status)), this.machines(t, status), this.jobs(t, status)]))
      .child(h_flex().h(34).flex_none().px(16).gap(8).items_center().border_t_1().border_color(t.border).text_size(11.5).text_color(t.dim)
        .child(this.web(t, div().min_w(0).truncate().text_color(srv?.bad?.length ? t.ansi1 ?? t.blocked : t.dim)
          .child(!srv ? "" : srv.error ? `${PANEL.name} can't be reached` : srv.bad.length ? `${PANEL.name}: ${srv.bad.join(", ")} unhealthy` : `${PANEL.name}: ${count(srv.running, "service")} running, none unhealthy`), "coolify-state", srv && PANEL.url))
        .child(div().flex_1())
        .when(Boolean(PANEL), (el) => el.child(this.link(t, "coolify", `Open ${PANEL.name}`, () => openLink(PANEL.url)))));
  }
}
