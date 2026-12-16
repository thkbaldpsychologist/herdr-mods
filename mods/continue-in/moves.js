// Moves in the background. The dialog only writes down what to do (a job: plain values in
// shared("continue-in.jobs")); the hidden worker in layouts/guarded.json (props.worker) does it, and the
// small card (card.js) shows it. Without that worker, as in another layout, the card does the work.
//
// A job's state: queued | running | asks (the new agent asks the person something) | done | failed |
// stopped | interrupted (Herdr closed or the mod reloaded half way). Its step: prepare | copy | changes |
// open | begin, or send for an agent that is already there. The old agent is never closed, and nothing is opened until everything is there.
import { agents, focused, notify, openOverlay, closeOverlay, readTextFile, run, settings, setShared, shared, terminals } from "herdr";
import * as L from "./logic.js";
import * as SH from "./shell.js";
import { CARRY, Stopped, wait } from "./carry.js";
import { appDo, errText, hcRun, say, sh, shl } from "./tools.js";

export const JOBS = "continue-in.jobs", HIDDEN = "continue-in.hidden";
const CARD = "continue-in-card", WIDTH = 380, KEPT = 6;
const MEMEX = { claude: "claude", codex: "codex", agy: "antigravity" };
export const BUSY = new Set(["queued", "running", "asks"]);

export const jobs = () => { const list = shared(JOBS); return Array.isArray(list) ? list : []; };
export const job = (id) => jobs().find((j) => j.id === id) ?? null;
export function change(id, fields) { if (job(id)) setShared(JOBS, jobs().map((j) => (j.id === id ? { ...j, ...fields } : j))); }
export const dismiss = (id) => setShared(JOBS, jobs().filter((j) => j.id !== id));
// Stops it: at once when it only waits, else at the worker's next look (about a second).
export function stop(id) { const j = job(id); if (j) change(id, j.state === "queued" ? { state: "stopped", ended: Date.now() } : { stop: true }); }
export function again(id) {
  const j = job(id);
  if (!j) return;
  setShared(JOBS, [...jobs().filter((x) => x.id !== id), { ...fresh(j.newer ? { ...j.spec, replace: true } : j.spec), id: newId(), ...(j.ready && (j.spec.bring || Date.now() - j.at < 30 * 60000) ? { ready: j.ready, step: "open" } : {}) }]);
}

const since = (sec) => { const s = Math.max(1, Date.now() / 1000 - sec); return s < 5400 ? `${Math.ceil(s / 60)} min` : s < 172800 ? `${Math.round(s / 3600)} h` : `${Math.round(s / 86400)} days`; };

const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const fresh = (spec) => ({ spec, state: "queued", step: spec.steps[0], at: Date.now(), by: null, text: "Starting…" });

// The dialog's way in. Returns why not, or null.
export function add(spec) {
  const same = jobs().find((j) => BUSY.has(j.state) && spec.mode === "continue" && j.spec.mode === "continue" && j.spec.src.address === spec.src.address && (j.spec.target ?? "") === (spec.target ?? "") && j.spec.kind === spec.kind);
  if (same) { showCard(); return "This one is already on its way; see the card at the top right."; }
  const old = jobs().filter((j) => !BUSY.has(j.state)), going = jobs().filter((j) => BUSY.has(j.state));
  setShared(JOBS, [...old.slice(-KEPT), ...going, { ...fresh(spec), id: newId() }]);
  showCard(spec.windowWidth);
  return null;
}

export function showCard(windowWidth) {
  setShared(HIDDEN, false);
  let w = windowWidth ?? 0;
  if (!w) try { w = globalThis.window.viewport_size().width; } catch { w = 0; }
  if (!w) w = [...jobs()].reverse().find((j) => j.spec.windowWidth)?.spec.windowWidth ?? 0;
  const z = settings().zoom || 1;
  openOverlay({ mod: "continue-in", kind: "window", key: CARD, frame: "none", width: WIDTH, props: { mode: "moves" },
    // Top right: terminals start at the left. `at` is in window pixels, width is scaled by the zoom.
    ...(w > 900 ? { at: { x: w - (WIDTH + 20) * z, y: 56 * z } } : {}) });
}
export function hideCard(overlay) { setShared(HIDDEN, true); if (overlay) closeOverlay(overlay); }

// ---- the worker ------------------------------------------------------------------------------

export class Moves {
  constructor() { this.me = newId(); this.going = new Map(); }

  // patient: wait a little before taking a job, as the real worker should have it.
  start(cx, patient = false) {
    if (!patient) {
      for (const j of jobs()) {
        if (!BUSY.has(j.state) || j.state === "queued") continue;
        // Open already: only watch it begin.
        if (j.step === "begin" && j.terminal) { this.take(cx, j, (m, cx) => m.begin(cx)); continue; }
        cx.spawn(async () => {
          if (j.copy) await sh(SH.STREAM_END, [j.copy.group, j.copy.notes]).catch(() => null);
          await sweepUp(j.temps);
        });
        change(j.id, { state: "interrupted", ended: Date.now(), copy: null, temps: null, text: "", error: "Herdr closed or reloaded half way. Nothing was opened, and the old one is untouched." });
      }
    }
    let n = 0;
    cx.timer.every(200, (cx) => {
      if (++n % 10 === 0) sweep();
      if (n % 5 === 0) this.lookAfter();
      for (const j of jobs()) if (j.state === "queued" && (!patient || Date.now() - j.at > 4000)) this.take(cx, j, (m, cx) => m.go(cx));
    });
  }

  // A move whose task is gone can't say so itself (see PORTION in carry.js); this does, and makes Stop work then.
  lookAfter() {
    for (const [id, m] of this.going) {
      const j = job(id);
      if (!j || j.by !== this.me || !BUSY.has(j.state)) { this.going.delete(id); continue; }
      const quiet = m.holding ? 0 : Date.now() - m.alive;
      if (quiet < (j.stop ? 8000 : 45000)) continue;
      this.going.delete(id);
      if (!j.stop) console.error(`continue-in: ${id} went quiet at ${j.step}`);
      change(id, { ended: Date.now(), by: null, copy: null, ...(j.stop ? { state: "stopped" }
        : { state: "failed", text: "", error: j.terminal ? "Lost sight of it. Its tab is open; have a look there." : "It got stuck half way. Nothing was opened, and the old one is untouched." }) });
      if (j.copy) sh(SH.STREAM_END, [j.copy.group, j.copy.notes]).catch(() => null);
      sweepUp(j.temps);
      if (!j.stop && shared(HIDDEN)) showCard();
    }
  }

  take(cx, j, work) {
    change(j.id, { state: "running", by: this.me, stop: false, started: j.started ?? Date.now() });
    const m = new Move(j.id, this.me, j.spec);
    this.going.set(j.id, m);
    cx.spawn(async (cx) => {
      try { await work(m, cx); }
      catch (e) {
        if (!m.owned()) return;
        const stopped = e instanceof Stopped;
        if (!stopped) console.error(`continue-in: ${errText(e)}`);
        change(j.id, { state: stopped ? "stopped" : "failed", ended: Date.now(), copy: null, error: stopped ? null : errText(e), text: "" });
        if (stopped) cx.timer.after(4000, () => dismiss(j.id));
        else if (shared(HIDDEN)) showCard();   // where it was dropped last
      } finally { this.going.delete(j.id); await m.tidy().catch(() => null); }
    });
  }
}

const sweepUp = async (temps) => { for (const [machine, path] of temps ?? []) await sh(`rm -f "$1"`, [path], machine).catch(() => null); };

class Move {
  constructor(id, by, spec) {
    Object.assign(this, { id, by, spec, mode: spec.mode, src: spec.src ?? null, transcript: spec.transcript ?? null, srcGit: spec.srcGit ?? null, targets: spec.targets ?? {}, home: spec.home, temps: [], alive: Date.now(), holding: 0 });
  }
  owned() { return job(this.id)?.by === this.by; }
  cancelled() { const j = job(this.id); return !j || j.by !== this.by || j.stop === true; }
  set(fields) { this.alive = Date.now(); if (this.owned()) change(this.id, fields); }
  at(step, text) { this.stopped(); this.set({ step, text, done: null, total: null, speed: null }); }
  stopped() { this.alive = Date.now(); if (this.cancelled()) throw new Stopped("Stopped."); }
  progress(text) { this.stopped(); this.set({ text }); }
  // Waits for something long, but not once the person presses Stop.
  async during(cx, work) {
    let over = false;
    const end = work.then(() => { over = true; }, () => { over = true; });
    while (!over) { this.stopped(); await Promise.race([end, wait(cx, 300)]); }
    this.stopped();
    return work;
  }
  // Something that may take long by itself, with its own timeout: not a sign that this is stuck.
  async held(work) {
    this.holding++;
    try { return await work; } finally { this.holding--; this.alive = Date.now(); }
  }
  copying(copy) { this.set({ copy }); }
  // Files only needed on the way, also written down in the job in case Herdr closes half way.
  temp(machine, path) { this.temps.push([machine ?? null, path]); this.set({ temps: this.temps }); }
  async tidy() { await sweepUp(this.temps); this.set({ temps: null }); }

  // Tells the card how far a copy is, with the speed over the last ten seconds.
  meter(what) {
    const seen = [];
    return (done, total) => {
      const now = Date.now();
      seen.push([now, done]);
      while (seen.length > 2 && now - seen[0][0] > 10000) seen.shift();
      const ms = now - seen[0][0], speed = ms > 1500 ? ((done - seen[0][1]) / ms) * 1000 : null;
      this.set({ text: what, done, total, speed, moved: now });
    };
  }

  async go(cx) {
    const s = this.spec;
    const before = job(this.id).ready;   // everything is there already; only opening it went wrong
    if (!before) for (const m of new Set([s.target ?? null, s.source ?? null])) sh(SH.TIDY, [], m, 60000).catch(() => null);
    const made = before ?? (s.mode === "continue" ? await this.thread(cx) : s.mode === "inbox" ? await this.task(cx) : { argv: s.argv, prompt: s.prompt });
    if (!made) return;
    this.set({ ready: made });
    await this.tidy();
    this.at("open", `Opening ${L.AGENTS[s.kind].name}…`);
    // Straight to it only when it took no time; after that the person is busy with something else.
    const focus = s.mode !== "continue" && Date.now() - job(this.id).started < 8000;
    const space = this.chooseSpace(s.target, s.folder);
    const argv = L.withPrompt(s.kind, made.argv, made.prompt);
    const opened = await this.held(space
      ? appDo("tab.new", { space, folder: s.folder, argv, focus })
      : appDo("space.new", { machine: s.target ?? "", folder: s.folder, argv, focus }));
    if (!opened.terminal) throw new Error("The new tab didn't report its terminal.");
    const terminal = s.target && !String(opened.terminal).includes("/") ? `${s.target}/${opened.terminal}` : opened.terminal;
    this.set({ terminal, notice: made.notice ?? null, focus, step: "begin", text: `${L.AGENTS[s.kind].name} is starting…`, done: null, total: null, speed: null });
    await this.begin(cx);
  }

  // ---- an agent's thread ----

  async thread(cx) {
    const { kind: tk, target, source, tl, sl, folder, note, bring, askSummary, model, run0, probe, names } = this.spec;
    const sk = this.src.kind ?? "agent";
    const now = new Date(), st = L.stamp(now);
    const instructionFiles = probe.files ?? [];
    const placeText = (m, l) => (m ? `${names.target && m === target ? names.target : names.source} (${m})` : `the Mac running Herdr${l.host ? ` (${l.host})` : ""}`);
    const targetPlace = placeText(target, tl), sourcePlace = placeText(source, sl);
    const changes = async () => { if (!bring) return null; this.at("changes", "Bringing your uncommitted changes…"); return this.bringChanges(cx, st, source, sl, target, tl, probe); };

    let how = this.spec.method, notice = null;
    if (how === "import") try {
      this.at("prepare", "Indexing the session with memex…");
      const from = MEMEX[sk], last = this.condense(cx, true).catch(() => ({}));   // at the same time
      await this.during(cx, shl(`memex index --non-interactive --no-update-check --no-embeddings --only-source "$1" >/dev/null 2>&1; exit 0`, [from], source, 300000));
      this.at("copy", `Importing it into ${L.AGENTS[tk].name} with memex…`);
      const r = await this.during(cx, shl(`memex transfer "$1" --non-interactive --no-update-check --source "$2" --to "$3"`, [this.transcript.id, from, tk], source, 300000));
      const made = L.parseMemexId(`${r.stdout}\n${r.stderr}`, this.transcript.id, tk);
      if (r.code !== 0 || !made) throw new Error(`memex transfer failed: ${(r.stderr || r.stdout).trim().split("\n").slice(-2).join(" ") || "no new session id"}`);
      const conv = await this.during(cx, last);
      return { argv: L.launchArgv(tk, { run: run0, model, resumeId: made }), prompt: L.buildImportPrompt({ from: sk, transcriptPath: this.transcript.log || this.transcript.path, lastError: conv.lastError ?? null, note }) };
    } catch (e) {
      if (e instanceof Stopped) throw e;
      // memex can't import a session twice once it has grown, for one.
      how = "handoff";
      notice = `Used a handoff file instead: ${errText(e)}`;
    }

    if (how === "resume") {
      const t = this.transcript;
      this.at("prepare", "Packing the conversation…");
      this.warm(source, target);
      const dst = tk === "claude"
        ? `${tl.home}/.claude/projects/${L.claudeSlug(folder)}/${t.id}.jsonl`
        : `${tl.home}/.codex/sessions/${L.codexDatedDir(t.path) ?? st.slice(0, 4) + "/" + st.slice(4, 6) + "/" + st.slice(6, 8)}/${t.path.split("/").pop().replace(/\.zst$/, "")}`;
      // Moved there before and used since: that one knows more than this one.
      if (!this.spec.replace) {
        const [mine, theirs] = (await Promise.all([sh(SH.CHANGED, [t.path], source), sh(SH.CHANGED, [dst], target)])).map((r) => Number(r.stdout.split(" ")[0]) || 0);
        if (theirs > mine) {
          this.set({ newer: true });
          throw new Error(`${names.target} already has this conversation, and it went on there ${since(theirs)} ago. Replacing it starts again from this one; the one there is kept beside it as a .before file.`);
        }
      }
      const gz = `${sl.home}/${SH.HANDOFF_DIR}/.tmp/${st}-${this.id}-session.gz`;
      this.temp(source, gz);
      const prep = await this.during(cx, sh(SH.PREPARE_SESSION, [t.path, L.cwdRewriteExpr(this.src.cwd, folder), gz, SH.CUT_PY, tk, "2000000"], source, 600000));
      if (prep.code !== 0) throw new Error(`Couldn't prepare the session: ${prep.stderr.trim() || `exit ${prep.code}`}`);
      const [, left, headers, first] = prep.stdout.replace(/\n$/, "").split("\t");
      this.at("copy", "Copying");
      await this.copyFile(source, gz, target, tl.home, dst, { gz: true, keep: `teleport-${st}`, first: first ?? "", headers: Number(headers) || 0, cx, moved: this.meter("Copying"), placing: () => this.progress("Unpacking it there…") });
      // Last, so that stopping or a broken copy leaves the folder there as it was.
      const changesNote = await changes();
      const prompt = L.buildResumePrompt({ from: sk, sourcePlace, sourceCwd: this.src.cwd, targetCwd: folder, note, earlier: Number(left) > 0 ? t.path : null });
      return { argv: L.launchArgv(tk, { run: run0, model, resumeId: t.id }), prompt: changesNote ? `${prompt}\n\n${changesNote}` : prompt };
    }

    // Read before asking for a summary, so that request isn't taken for the person's last message.
    this.at("prepare", "Reading the conversation…");
    const conv = await this.condense(cx).catch((e) => { if (e instanceof Stopped) throw e; return { error: errText(e) }; });
    let summary = null;
    if (askSummary) {
      const path = `${sl.home}/${SH.HANDOFF_DIR}/${st}-summary-by-${sk}.md`;
      this.progress(`${this.src.name} is writing a summary first (5 minutes at most)…`);
      await sh(`mkdir -p "$1"`, [`${sl.home}/${SH.HANDOFF_DIR}`], source);
      await this.during(cx, hcRun(["send", "--wait", "--timeout", "300", this.src.address, L.buildSummaryRequest(path)], 330000));
      this.stopped();
      summary = await readTextFile(path, { on: source }).catch(() => null);
      if (!summary) notice = `${this.src.name} didn't write a summary in time; the handoff went without it.`;
    }
    const changesNote = await changes();
    const handoffPath = `${tl.home}/${SH.HANDOFF_DIR}/${L.handoffName(now, sk, tk)}`;
    const t = this.transcript, transcriptPath = t?.state === "found" ? (t.log || t.path) : null;
    const transcriptLocal = (source ?? null) === (target ?? null), transcriptPlace = transcriptLocal ? "this machine" : sourcePlace;
    const md = L.buildHandoff({
      from: sk, to: tk, tab: this.src.tab, sourcePlace, sourceCwd: this.src.cwd, branch: this.src.branch,
      targetCwd: folder, targetPlace, written: now.toString().replace(/ \(.*\)$/, ""),
      transcriptPath, transcriptPlace, note, lastUser: conv.lastUser ?? null, lastError: conv.lastError ?? null, summary,
      git: this.srcGit ?? { exists: false }, changes: changesNote, instructionFiles,
      conversation: conv.markdown ?? (conv.error ? `_The transcript couldn't be read: ${conv.error}_` : ""), omitted: conv.omitted ?? 0,
      model,
    });
    this.at("copy", `Writing the handoff on ${names.target}…`);
    await this.writeText(target, tl.home, handoffPath, md);
    return { argv: L.launchArgv(tk, { run: run0, model }), notice, prompt: L.buildPrompt({ from: sk, handoffPath, transcriptPath, transcriptLocal, transcriptPlace, instructionFiles, note }) };
  }

  // ---- a new task from a Quick Action, with its files ----

  async task(cx) {
    const { inbox: ib, target, tl, existing, names } = this.spec;
    let files = ib.files.map((f) => f.path), textPath = ib.text ? `${ib.dir}/text.txt` : null;
    if (target) {
      const base = `${tl.home}/${SH.HANDOFF_DIR}/inbox/${ib.id}`, copied = [];
      for (const [i, f] of ib.files.entries()) {
        const what = ib.files.length > 1 ? `Copying ${f.name} (${i + 1} of ${ib.files.length})` : `Copying ${f.name}`;
        this.at("copy", what);
        await this.copyFile(null, f.path, target, tl.home, `${base}/files/${f.name}`, { cx, moved: this.meter(what) });
        copied.push(`${base}/files/${f.name}`);
      }
      files = copied;
      if (ib.text && L.utf8Encode(ib.text).length >= 4096) {
        this.at("copy", `Copying the text to ${names.target}…`);
        textPath = `${base}/text.txt`;
        await this.writeText(target, tl.home, textPath, ib.text);
      }
    }
    const message = L.buildInboxPrompt({ prompt: this.spec.prompt, app: ib.app, files, text: ib.text, textPath });
    if (!existing) return { argv: this.spec.argv, prompt: message };
    this.at("send", "Sending it (waits for an unfinished draft there)…");
    this.set({ terminal: existing });
    const r = await this.held(say(existing, message));
    if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim().split("\n").slice(-1)[0] || "The send didn't go through.");
    if (Date.now() - job(this.id).started < 8000) { run("pane.focus", { terminal: existing }); this.set({ focus: true }); }
    this.finish(cx, "Sent.");
    return null;
  }

  // ---- until it has begun ----

  // Its first message went along on its command line, so it starts by itself; this only watches.
  async begin(cx) {
    const s = this.spec, name = L.AGENTS[s.kind].name, { terminal } = job(this.id), since = Date.now();
    for (;;) {
      this.stopped();
      const g = await hcRun(["get", terminal, "--json"], 15000).catch(() => null);
      let info = null;
      try { info = JSON.parse(g?.stdout ?? ""); } catch { info = null; }
      const state = info?.status?.state ?? null, waited = Date.now() - since;
      if (g && g.code !== 0 && /no terminal|not.found/i.test(g.stderr + g.stdout)) throw new Error("Its tab was closed before it began.");
      if (info?.state === "finished" || quit(info)) throw new Error(`${name} closed before it began. Its tab may say why.${s.kind === "claude" ? " (When it asks whether to trust the folder, its first choice is No.)" : ""}`);
      if (state === "working" || (info?.turn ?? 0) > 0) break;
      // Codex and Antigravity don't always say that they ask something; saying nothing at all for long means it too.
      const asks = state === "blocked" || (!state && waited > 15000) || waited > 120000;
      const no = s.kind === "claude" ? " (its first choice is No)" : "";
      const text = state === "blocked" ? `${name} asks you something first, such as whether to trust the folder${no}. Answer it in its tab; then it begins by itself.`
        : asks && !state ? `${name} hasn't begun. It's probably asking you something in its tab, such as whether to trust the folder${no}.`
        : asks ? `${name} hasn't begun after 2 minutes. Have a look at its tab.` : `${name} is starting…`;
      const j = job(this.id);
      if (j && (j.text !== text || (j.state === "asks") !== asks)) {
        this.set({ state: asks ? "asks" : "running", text });
        if (asks && j.state !== "asks" && shared(HIDDEN) && focused()?.terminal !== terminal) notify({ title: s.title, body: text, level: "warning", timeout: 15000, action: { name: "pane.focus", args: { terminal } } });
      }
      await wait(cx, waited < 15000 ? 400 : 1200);
    }
    this.finish(cx);
  }

  finish(cx, text) {
    const s = this.spec, j = job(this.id);
    if (!j || !this.owned()) return;
    change(this.id, { state: "done", ended: Date.now(), ready: null, text: text ?? (s.mode === "continue" ? "Ready. It has picked up the thread." : "Started."), done: null, total: null, speed: null });
    if (j.focus) cx.timer.after(2500, () => dismiss(this.id));
    else if (shared(HIDDEN) && focused()?.terminal !== j.terminal) notify({ title: s.title, body: s.mode === "continue" ? "Ready. Click to go to it." : "Started. Click to go to it.", level: "success", timeout: 15000, action: { name: "pane.focus", args: { terminal: j.terminal } } });
  }
}
Object.assign(Move.prototype, CARRY);

// The agent is gone and only the shell that started it is left (Herdr runs: shell -lic 'agent; exec shell -li').
const quit = (info) => { const f = info?.foreground; return Boolean(f?.argv) && f.pid === info.pid && f.argv.length === 2 && f.argv[1] === "-li" && info.argv?.length > 2; };

// Finished ones leave by themselves once the person is on their tab, or when it is gone.
export function sweep() {
  const here = focused()?.terminal, open = new Set(terminals().map((t) => t.address));
  for (const j of jobs()) {
    if (j.state !== "done" || !j.terminal || Date.now() - j.ended < 3000) continue;
    if (j.terminal === here || (open.size && !open.has(j.terminal) && !agents().some((a) => a.address === j.terminal))) dismiss(j.id);
  }
}
