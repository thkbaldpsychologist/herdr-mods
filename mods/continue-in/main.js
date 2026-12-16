// Continue in…: carry an agent's thread into another agent (Claude Code, Codex, Antigravity CLI),
// here or on another machine, or start a new task from what a macOS Quick Action collected.
//
// The dialog only decides; moves.js does the work in the background and card.js shows it.
//
// Opened by menu-guarded's "Continue in…" (props { terminal }), by `mod.open` (falls back to the
// focused terminal, then to ~/.herdr-handoff/inbox/pending), or with props { inbox, target? }.
// Three ways to carry a thread: a native import with memex (same machine, into Claude Code or
// Codex), moving the session file to another machine and resuming it (same agent), or a
// condensed handoff file the new agent reads first. The source agent is never closed; it is only
// messaged when the person ticks "Ask … to write the summary first".
//
// Pure logic is in logic.js (tested with node); shell snippets in shell.js.

import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextareaState, Textarea } from "gpui-base";
import {
  agents, panes, terminals, focused, exec, props, closeOverlay,
  theme, settings, home, knownAgents, readTextFile, shared, setShared, checking,
} from "herdr";
import { leftOf, leftText, usedUp } from "./left.js";
import * as L from "./logic.js";
import * as SH from "./shell.js";
import { errText, fmtSize, hcRun, key, sameKey, sh, shl } from "./tools.js";
import { Moves, add } from "./moves.js";
import { initCard, renderCard } from "./card.js";

const DIALOG = { width: 700, height: 680 };
const cap = (place) => (place === "this computer" ? "This computer" : place);   // a machine keeps its name as it is
const MODELS_KEY = "continue-in.models";
const AGY_MODELS_KEY = "continue-in.agyModels";
const ASK_KEY = "continue-in.askAgent";

const ago = (sec) => {
  const s = Math.max(0, Math.round(Date.now() / 1000 - sec));
  return s < 90 ? "just now" : s < 5400 ? `${Math.round(s / 60)} min ago` : s < 172800 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} days ago`;
};
const programIcon = (p, size, color) => (!p?.icon ? div().w(size).h(size).flex_none() : p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none());

export default class ContinueIn extends View {
  init(_props, cx) {
    const p = props() ?? {};
    if (p.worker) { this.mode = "worker"; if (!checking()) new Moves().start(cx); return; }
    this.overlay = p.overlay ?? null;
    this.handle = cx.focus_handle();
    if (p.mode !== "moves") this.handle.focus();
    this.errorMsg = null;
    this.step = "";
    if (p.mode === "moves") return initCard(this, cx);

    this.loc = {};
    this.machines = [{ machine: null, label: "This computer", sub: "", ok: true }];
    this.agentChoice = null;
    this.machine = undefined;
    this.folderEdited = false;
    this.methodChoice = null;
    this.bring = false;
    this.askSummary = false;
    this.modelOpen = false;
    this.probe = null;
    this.probeSeq = 0;
    this.folder = InputState.new({ placeholder: "Folder on that machine" });
    this.folder.on("change", (_e, cx) => { this.folderEdited = true; this.scheduleProbe(cx); });
    this.folder.on("submit", (_e, cx) => this.start(cx));
    this.note = TextareaState.new({ placeholder: "Optional: anything the new agent should know or do first", rows: 2 });
    this.note.set_soft_wrap(true);
    this.noteFocused = false;
    this.note.on("focus", (_e, cx) => { this.noteFocused = true; cx.notify(); });
    this.note.on("blur", (_e, cx) => { this.noteFocused = false; cx.notify(); });
    this.note.on("submit", (e, cx) => { if (e?.secondary) this.start(cx); });

    if (typeof p.ask === "string") return this.initAsk(p, cx);
    if (p.inbox) return this.initInbox(p.inbox, p.target, cx, p.prompt);
    if (p.terminal) return this.initContinue(p.terminal, cx);
    this.mode = "loading";
    if (checking()) { this.mode = "none"; return; }
    cx.spawn(async (cx) => {
      // The Quick Action's fallback when mod.open drops props: a fresh ~/.herdr-handoff/inbox/pending.
      const pending = `${home()}/${SH.HANDOFF_DIR}/inbox/pending`;
      const age = await sh(SH.AGE, [pending]).catch(() => null);
      if (age && age.stdout.trim() !== "" && Number(age.stdout.trim()) < 30) {
        const r = await exec("cat", [pending]).catch(() => null);
        const dir = r?.stdout.split("\n")[0].trim();
        if (dir) {
          await exec("rm", ["-f", pending]).catch(() => null);
          this.initInbox(dir, null, cx);
          cx.notify();
          return;
        }
      }
      const t = focused()?.terminal;
      if (t) this.initContinue(t, cx);
      else this.mode = "none";
      cx.notify();
    });
  }

  // ------------------------------------------------------------------ shared loading

  loadMachines(cx) {
    cx.spawn(async (cx) => {
      const r = await hcRun(["machine", "ls", "--json"]).catch(() => null);
      let list = [];
      try { list = JSON.parse(r?.stdout ?? "{}").machines ?? []; } catch { list = []; }
      this.machines = [this.machines[0], ...list.filter((m) => !m.temporary).map((m) => ({
        machine: m.name, label: m.target || m.name, sub: m.target && m.target !== m.name ? m.name : "", ok: m.state === "connected", state: m.state,
      }))];
      for (const m of this.machines) if (m.ok) this.loadLocation(m.machine, cx);
      cx.notify();
    });
  }

  // Home, host and which agents (and memex) are on a machine.
  loadLocation(machine, cx) {
    const k = key(machine);
    if (this.loc[k]) return;
    const l = (this.loc[k] = { home: null, host: "", has: null, known: {}, memex: false, codexModels: null, agyModels: shared(AGY_MODELS_KEY)?.[k] ?? null });
    cx.spawn(async (cx) => {
      const who = await sh(SH.WHOAMI, [], machine).catch(() => null);
      if (who?.code === 0) { const [h, host] = who.stdout.split("\n"); l.home = h.trim(); l.host = (host ?? "").trim(); }
      else l.error = "unreachable";
      if (!machine) this.machines[0].sub = l.host;
      this.onLocationReady(machine, cx);
      cx.notify();
      const has = await shl(SH.HAS_COMMANDS, ["claude", "codex", "agy", "memex"], machine).catch(() => null);
      l.has = {};
      for (const line of (has?.stdout ?? "").split("\n")) { const [c, path] = line.split("\t"); if (c && path) l.has[c] = path; }
      l.memex = Boolean(l.has.memex);
      cx.notify();
      const known = await knownAgents({ on: machine }).catch(() => []);
      for (const a of known) { const kind = L.agentKind(a.key); if (kind && (kind !== "agy" || a.key === "antigravity")) l.known[kind] = a; }
      l.knownReady = true;
      cx.notify();
    });
  }

  onLocationReady(machine, cx) {
    if (this.mode === "continue" && sameKey(machine, this.machine)) { this.applyDefaultFolder(); this.scheduleProbe(cx, 0); }
    if (this.mode === "ask" && machine && sameKey(machine, this.machine) && !this.folder.value()) this.useAskFolder(cx);
    if (this.mode === "inbox" && sameKey(machine, this.machine) && !this.folderEdited && !this.folder.value()) {
      this.folder.set_value(this.inboxDefaultFolder ?? this.loc[key(machine)]?.home ?? "");
      this.folderEdited = false;
      this.scheduleProbe(cx, 0);
    }
  }

  placeName(machine) { return machine ? (this.machines.find((m) => m.machine === machine)?.label ?? machine) : "this computer"; }

  isAvailable(kind, machine) {
    const l = this.loc[key(machine)];
    if (!l?.has) return null;
    return Boolean(l.has[L.AGENTS[kind].cmd]) || Boolean(l.known[kind]?.installed);
  }

  // The folder as typed, with a leading ~ turned into that machine's home.
  folderPath() {
    const typed = this.folder.value().trim();
    const h = this.loc[key(this.machine)]?.home;
    const full = h && /^~(\/|$)/.test(typed) ? h + typed.slice(1) : typed;
    return full.length > 1 ? full.replace(/\/+$/, "") : full;
  }

  // Not there under that path: where else that machine keeps the same project.
  async findRepos(probe, cx) {
    const g = this.srcGit;
    const name = (g?.top || this.src?.cwd || this.folderPath()).split("/").pop();
    const r = await sh(SH.REPOS, [], probe.machine, 15000).catch(() => null);
    probe.repos = r?.code === 0 ? L.matchRepos(r.stdout, { origin: g?.origin, name, branch: g?.branch }) : [];
    if (probe === this.probe) cx.notify();
  }

  scheduleProbe(cx, delay = 450) {
    const seq = ++this.probeSeq;
    const run = (cx) => {
      if (seq !== this.probeSeq) return;
      const folder = this.folderPath();
      const machine = this.machine;
      if (!folder) { this.probe = null; cx.notify(); return; }
      this.probe = { folder, machine, state: "checking" };
      cx.notify();
      cx.spawn(async (cx) => {
        const r = await sh(SH.PROBE, [folder], machine).catch((e) => ({ code: -1, stdout: "", stderr: String(e) }));
        if (seq !== this.probeSeq) return;
        this.probe = { folder, machine, state: r.code === 0 ? "done" : "error", info: r.code === 0 ? L.gitSummary(r.stdout) : null, error: r.stderr };
        cx.notify();
        if (this.probe.state === "done" && !this.probe.info?.exists && this.mode === "continue") await this.findRepos(this.probe, cx);
      });
    };
    if (delay) cx.timer.after(delay, run); else run(cx);
  }

  // Models for an agent on the chosen machine; Codex and Antigravity list theirs there.
  models(kind, cx) {
    if (kind === "claude") return L.CLAUDE_MODELS;
    const l = this.loc[key(this.machine)];
    if (!l?.home) return [];
    if (kind === "codex") {
      if (l.codexModels === null) {
        l.codexModels = [];
        cx.spawn(async (cx) => {
          const text = await readTextFile(`${l.home}/.codex/models_cache.json`, { on: this.machine ?? null }).catch(() => null);
          l.codexModels = text ? L.parseCodexModels(text) : [];
          cx.notify();
        });
      }
      return l.codexModels;
    }
    if (kind === "agy") {
      if (!l.agyLoading && (l.agyModels === null || !l.agyFresh)) {
        l.agyLoading = true;
        cx.spawn(async (cx) => {
          const r = await shl("agy models 2>/dev/null", [], this.machine, 25000).catch(() => null);
          const list = L.parseAgyModels(r?.stdout);
          // The model it starts with when none is named.
          const own = await readTextFile(`${l.home}/.gemini/antigravity-cli/settings.json`, { on: this.machine ?? null }).catch(() => null);
          try { l.agyDefault = JSON.parse(own).model ?? null; } catch {}
          if (list.length) { l.agyModels = list; setShared(AGY_MODELS_KEY, { ...(shared(AGY_MODELS_KEY) ?? {}), [key(this.machine)]: list }); }
          l.agyFresh = true;
          l.agyLoading = false;
          cx.notify();
        });
      }
      // The plan that has something left first; the rest keeps its order.
      return [...(l.agyModels ?? [])].sort((a, b) => Number(usedUp(leftOf("agy", a.name))) - Number(usedUp(leftOf("agy", b.name))));
    }
    return [];
  }

  // The last choice per agent (in `shared`, as localStorage is separate for each set of props);
  // Default where that machine's agent doesn't list it.
  model(kind) {
    const id = shared(MODELS_KEY)?.[kind] ?? null;
    const l = this.loc[key(this.machine)];
    const list = kind === "claude" ? L.CLAUDE_MODELS : kind === "codex" ? l?.codexModels : l?.agyModels;
    const mine = id && list?.length && !list.some((m) => m.id === id) ? null : id;
    return this.picked?.[kind] ? mine : this.instead(kind, mine, list, l)?.id ?? mine;
  }
  // Another model of the same agent, when the one it would start with has no quota left.
  instead(kind, id, list, l) {
    if (kind !== "agy" || !list?.length) return null;
    const name = id ? list.find((m) => m.id === id)?.name ?? id : l?.agyDefault ?? "Gemini";
    if (!usedUp(leftOf("agy", name))) return null;
    const rest = list.filter((m) => { const x = leftOf("agy", m.name); return x && !usedUp(x); });
    return rest.find((m) => /sonnet.*medium/i.test(m.name)) ?? rest.find((m) => /medium/i.test(m.name)) ?? rest[0] ?? null;
  }
  setModel(kind, id) { this.picked = { ...(this.picked ?? {}), [kind]: true }; setShared(MODELS_KEY, { ...(shared(MODELS_KEY) ?? {}), [kind]: id }); }

  // ------------------------------------------------------------------ continue mode

  initContinue(address, cx) {
    this.mode = "continue";
    const agent = agents().find((a) => a.address === address);
    const pane = panes().find((x) => x.terminal === address);
    const term = terminals().find((x) => x.address === address);
    const program = agent?.program ?? pane?.program ?? term?.program ?? null;
    this.src = {
      address,
      machine: L.machineOf(address),
      kind: L.agentKind(agent?.app, program?.key, pane?.app, term?.report?.app),
      program,
      name: program?.name ?? "terminal",
      tab: agent && agentLabel(agent) !== agent.space_name ? agentLabel(agent) : null,
      space: agent?.space ?? null,
      cwd: pane?.cwd ?? term?.cwd ?? null,
      branch: pane?.branch ?? null,
      status: agent?.status ?? pane?.status ?? null,
      title: agent?.title ?? "",
      isAgent: Boolean(agent || program?.agent),
    };
    this.machine = this.src.machine;
    this.transcript = { state: "loading" };
    this.srcGit = null;
    this.outOfQuota = null;
    const others = L.AGENT_ORDER.filter((k) => k !== this.src.kind);
    this.agentChoice = others.find((k) => !usedUp(leftOf(k))) ?? others[0] ?? "codex";
    if (checking()) return;
    this.loadMachines(cx);
    this.loadLocation(this.src.machine, cx);
    cx.spawn(async (cx) => {
      // The agent's own folder: its process's cwd beats the pane's.
      const g = await hcRun(["get", address, "--json"]).catch(() => null);
      try {
        const info = JSON.parse(g?.stdout ?? "");
        this.src.cwd = info.foreground?.cwd || this.src.cwd || info.cwd;
        this.src.title = info.title || this.src.title;
        if (!this.src.status) this.src.status = info.status?.state ?? null;
        this.src.kind ??= L.agentKind(info.status?.app, info.agent, info.foreground?.name);
        this.src.pid = info.foreground?.pid ?? null;
      } catch { /* keep what the panes said */ }
      if (this.src.kind && this.agentChoice === this.src.kind) this.agentChoice = L.AGENT_ORDER.find((k) => k !== this.src.kind);
      cx.notify();
      if (!this.src.cwd) { this.transcript = { state: "none" }; cx.notify(); return; }
      this.applyDefaultFolder();
      this.scheduleProbe(cx, 0);
      const [git, found] = await Promise.all([
        sh(SH.PROBE, [this.src.cwd], this.src.machine).catch(() => null),
        this.findTranscript().catch((e) => ({ state: "error", error: errText(e) })),
      ]);
      this.srcGit = git?.code === 0 ? L.gitSummary(git.stdout) : null;
      if (this.srcGit?.branch) this.src.branch = this.srcGit.branch;
      this.transcript = found;
      cx.notify();
      if (this.src.status === "idle" || this.src.status === "done") {
        const screen = await hcRun(["read", address, "--lines", "0"]).catch(() => null);
        this.outOfQuota = L.looksOutOfQuota(screen?.stdout ?? "");
        cx.notify();
      }
    });
  }

  async findTranscript() {
    const { kind, cwd, machine, title } = this.src;
    if (!kind) return { state: "unsupported" };
    if (this.src.pid) {
      const r = await sh(SH.OPEN_SESSION, [kind, String(this.src.pid)], machine).catch(() => null);
      const [path, size, mtime, id, log] = (r?.stdout ?? "").split("\n")[0].split("\t");
      if (path) return { state: "found", exact: true, path, size: Number(size), mtime: Number(mtime), log: log || null, id: id || (kind === "claude" ? L.claudeSessionId(path) : L.codexSessionId(path)) };
    }
    // Not linked to the process: the newest one for this folder.
    if (kind === "claude") {
      const r = await sh(SH.FIND_CLAUDE, [L.claudeSlug(cwd), L.claudeSlugLegacy(cwd)], machine, 30000);
      const rows = r.stdout.split("\n").filter(Boolean).map((l) => { const [path, size, mtime, t] = l.split("\t"); return { path, size: Number(size), mtime: Number(mtime), title: t ?? "" }; });
      if (!rows.length) return { state: "none" };
      const norm = (s) => String(s ?? "").replace(/^[^\p{L}\p{N}]+/u, "").trim().toLowerCase();
      const pick = (title && rows.find((x) => x.title && norm(x.title) === norm(title))) || rows[0];
      return { state: "found", ...pick, id: L.claudeSessionId(pick.path), matchedTitle: pick !== rows[0] || (title && norm(pick.title) === norm(title)) };
    }
    if (kind === "codex") {
      const r = await sh(SH.FIND_CODEX, [cwd], machine, 30000);
      const line = r.stdout.split("\n").find(Boolean);
      if (!line) return { state: "none" };
      const [path, size, mtime] = line.split("\t");
      return { state: "found", path, size: Number(size), mtime: Number(mtime), id: L.codexSessionId(path) };
    }
    const r = await sh(SH.FIND_AGY, [cwd], machine, 30000);
    const line = r.stdout.split("\n").find(Boolean);
    if (!line) return { state: r.code === 3 ? "error" : "none", error: r.stderr.trim() };
    const [path, size, mtime, id, log] = line.split("\t");
    return { state: "found", path, size: Number(size), mtime: Number(mtime), id, log: log || null };
  }

  applyDefaultFolder() {
    if (this.folderEdited || this.mode !== "continue" || !this.src?.cwd) return;
    const srcHome = this.loc[key(this.src.machine)]?.home;
    const dstHome = this.loc[key(this.machine)]?.home;
    let folder = this.src.cwd;
    if (!sameKey(this.src.machine, this.machine)) {
      if (!srcHome || !dstHome) return;
      folder = L.mapPath(this.src.cwd, srcHome, dstHome);
    }
    if (this.folder.value() !== folder) { this.folder.set_value(folder); this.folderEdited = false; }
  }

  chooseMachine(machine, cx) {
    if (sameKey(machine, this.machine)) return;
    this.machine = machine;
    this.folderEdited = false;
    this.bring = false;
    this.modelOpen = false;
    this.loadLocation(machine, cx);
    if (this.mode === "continue") this.applyDefaultFolder();
    else if (this.mode === "ask") { this.folder.set_value(""); this.folderEdited = false; this.useAskFolder(cx); }
    else if (this.mode === "inbox") { this.folder.set_value(sameKey(machine, null) ? (this.inboxDefaultFolder ?? home()) : (this.loc[key(machine)]?.home ?? "")); this.folderEdited = false; }
    this.scheduleProbe(cx, 0);
    cx.notify();
  }

  methods() {
    const out = [];
    if (this.mode !== "continue") return ["new"];
    const same = sameKey(this.src.machine, this.machine);
    const tk = this.agentChoice, sk = this.src.kind;
    const found = this.transcript?.state === "found" && this.transcript.id;
    if (same && (tk === "claude" || tk === "codex") && found && sk && this.loc[key(this.machine)]?.memex) out.push("import");
    if (!same && tk === sk && (tk === "claude" || tk === "codex") && found) out.push("resume");
    out.push("handoff");
    return out;
  }
  method() { const m = this.methods(); return m.includes(this.methodChoice) ? this.methodChoice : m[0]; }

  // Can the uncommitted changes go along? Returns { ok, why }.
  bringable() {
    const g = this.srcGit, pr = this.probe?.info;
    if (!g?.git) return { ok: false, why: "The source folder isn't a git repository." };
    if (!g.changed) return { ok: false, why: "There are no uncommitted changes to bring." };
    if (this.probe?.state !== "done") return { ok: false, why: "Checking the folder there…" };
    if (!pr?.exists) return { ok: false, why: "The folder doesn't exist there." };
    if (!pr.git) return { ok: false, why: "The folder there isn't a git repository." };
    if (pr.trackedChanged) return { ok: false, why: `The repo there has ${pr.trackedChanged} uncommitted change(s); it must be clean.` };
    if (pr.head !== g.head) return { ok: false, why: `The repo there is at ${String(pr.head).slice(0, 8)}, not ${String(g.head).slice(0, 8)}. Push or pull first.` };
    return { ok: true, why: "The repo there is clean and at the same commit." };
  }

  canAskSummary() {
    return this.mode === "continue" && this.method() === "handoff" && (this.src.status === "idle" || this.src.status === "done") && this.outOfQuota === false;
  }

  // ------------------------------------------------------------------ inbox mode

  initInbox(dir, target, cx, words = "") {
    this.mode = "inbox";
    this.inbox = { dir: String(dir).replace(/\/+$/, ""), text: null, files: [], app: null, loaded: false };
    this.inbox.id = this.inbox.dir.split("/").pop();
    this.inboxTarget = target && agents().some((a) => a.address === target) ? target : "new";
    this.agentChoice = "claude";
    const f = focused();
    const fp = f?.pane ? panes().find((p) => p.pane === f.pane) : null;
    const fMachine = f?.terminal ? L.machineOf(f.terminal) : null;
    this.machine = fMachine;
    this.inboxDefaultFolder = fp?.cwd ?? null;
    this.prompt = TextareaState.new({ placeholder: "What should the agent do with this? (required)", rows: 4 });
    if (words) this.prompt.set_value(words);
    this.prompt.set_soft_wrap(true);
    this.prompt.on("submit", (e, cx) => { if (e?.secondary) this.start(cx); });
    this.prompt.on("change", (_e, cx) => { if (this.errorMsg) { this.errorMsg = null; cx.notify(); } });
    if (this.inboxDefaultFolder) { this.folder.set_value(this.inboxDefaultFolder); this.folderEdited = false; }
    if (checking()) return;
    this.loadMachines(cx);
    this.loadLocation(this.machine, cx);
    cx.timer.after(250, () => this.prompt.focus());
    cx.spawn(async (cx) => {
      const d = this.inbox.dir;
      this.inbox.text = await readTextFile(`${d}/text.txt`).catch(() => null);
      const src = await readTextFile(`${d}/source.json`).catch(() => null);
      try { this.inbox.app = JSON.parse(src ?? "{}").app ?? null; } catch { this.inbox.app = null; }
      const ls = await sh(`cd "$1/files" 2>/dev/null || exit 0; for f in *; do [ -f "$f" ] && printf '%s\\t%s\\n' "$f" "$(wc -c < "$f" | tr -d ' ')"; done; exit 0`, [d]).catch(() => null);
      this.inbox.files = (ls?.stdout ?? "").split("\n").filter(Boolean).map((l) => { const [name, size] = l.split("\t"); return { name, size: Number(size), path: `${d}/files/${name}` }; });
      this.inbox.loaded = true;
      if (!this.inboxDefaultFolder && !this.folderEdited) { this.folder.set_value(this.loc[key(this.machine)]?.home ?? home()); this.folderEdited = false; }
      this.scheduleProbe(cx, 0);
      cx.notify();
    });
  }

  // ------------------------------------------------------------------ ask mode (⌘P > Ask AI)

  // A new agent that looks after the person's other agents. It runs on this computer by default, as
  // only this one sees every machine. props: { ask, go }; go starts at once with the last choices.
  initAsk(p, cx) {
    this.mode = "ask";
    this.machine = null;
    this.agentChoice = shared(ASK_KEY) ?? "claude";
    this.prompt = TextareaState.new({ placeholder: "What should it find out or do?", rows: 4 });
    this.prompt.set_soft_wrap(true);
    this.prompt.set_value(p.ask);
    this.prompt.on("submit", (e, cx) => { if (e?.secondary) this.start(cx); });
    this.prompt.on("change", (_e, cx) => { if (this.errorMsg) { this.errorMsg = null; cx.notify(); } });
    if (checking()) return;
    this.loadMachines(cx);
    this.loadLocation(null, cx);
    this.useAskFolder(cx);
    cx.timer.after(250, () => this.prompt.focus());
    if (p.go) cx.timer.after(50, (cx) => this.start(cx));
  }

  // Its own folder on each machine, so an agent asks only once whether to trust it (Claude Code
  // asks about the home folder every time).
  useAskFolder(cx) {
    const machine = this.machine;
    const h = this.loc[key(machine)]?.home ?? (machine ? null : home());
    if (!h) return;                               // onLocationReady calls again
    const folder = `${h}/${SH.HANDOFF_DIR}/ask-ai`;
    cx.spawn(async (cx) => {
      await exec("mkdir", ["-p", folder], { on: machine ?? null }).catch(() => null);
      if (!sameKey(machine, this.machine) || this.folderEdited) return;
      this.folder.set_value(folder);
      this.folderEdited = false;
      this.scheduleProbe(cx, 0);
    });
  }

  startAsk(cx) {
    const ask = this.prompt.value().trim();
    if (!ask) { this.errorMsg = "Write what it should find out or do."; return null; }
    const problem = this.newAgentProblem();
    if (problem) { this.errorMsg = problem; return null; }
    const target = this.machine ?? null, kind = this.agentChoice, folder = this.folderPath(), model = this.model(kind);
    setShared(ASK_KEY, kind);
    const cwds = new Map(panes().map((x) => [x.terminal, x.cwd]));
    // An agent elsewhere only reaches that machine's own agents, under their short names.
    const list = agents().filter((a) => !target || sameKey(L.machineOf(a.address), target)).map((a) => ({
      address: target ? a.address.split("/").pop() : a.address, app: a.program?.name ?? a.app, status: a.status === "blocked" ? "waiting for the user" : a.status,
      title: agentLabel(a), cwd: cwds.get(a.address) ?? null, machine: !target && L.machineOf(a.address) ? this.placeName(L.machineOf(a.address)) : null,
    }));
    const machines = target ? [] : this.machines.filter((m) => m.machine && m.ok).map((m) => (m.label === m.machine ? m.machine : `${m.machine} (${m.label})`));
    const prompt = L.buildAskPrompt({ ask, agents: list, machines, self: target ? this.placeName(target) : "the user's Mac" });
    return {
      mode: "ask", method: "other", kind, target, source: null, folder, prompt, model, steps: ["open", "begin"], title: ask.split("\n")[0].slice(0, 90),
      sub: `Ask AI · ${L.AGENTS[kind].name} · ${this.placeName(target)}`, argv: L.launchArgv(kind, { run: this.loc[key(target)].known[kind]?.run, model }), names: { source: "this computer", target: this.placeName(target) },
    };
  }

  renderAsk(t, body, cx) {
    body.child(this.label(t, "REQUEST"))
      .child(Textarea.new(this.prompt).h(110).px(10).py(7).rounded(8).border_1().border_color(t.input).bg(t.background).text_size(12.5));
    const n = agents().length;
    body.child(div().pt(2).text_size(11.5).line_height("16px").text_color(t.dim).child(
      `It can see your ${n} open agent${n === 1 ? "" : "s"} and search every past conversation, message agents, and start new ones. It never answers their permission prompts.`));
    body.child(this.label(t, "AGENT")).child(this.agentRow(t, cx)).child(this.modelRow(t, cx));
    body.child(this.label(t, "WHERE", this.machine ? "from there it only reaches that machine's agents" : null)).child(this.whereRow(t, cx));
    body.child(this.label(t, "FOLDER")).child(this.folderRow(t));
    return body;
  }

  // ------------------------------------------------------------------ starting

  // What is still being looked up, or null. Starting waits for all of it, so the method,
  // the agent and the folder are the ones the dialog shows.
  stillChecking() {
    if (this.mode === "inbox" && !this.inbox.loaded) return "reading the inbox";
    const existing = this.mode === "inbox" && this.inboxTarget !== "new" ? this.inboxTarget : null;
    const l = this.loc[key(existing ? L.machineOf(existing) : this.machine)];
    if (!l || l.error) return l ? null : "checking that machine";
    if (!l.home) return "checking that machine";
    if (existing) return null;
    if (!l.has || !l.knownReady) return "checking which agents are there";
    if (this.mode === "continue" && this.transcript?.state === "loading") return "finding the transcript";
    const folder = this.folderPath();
    if (this.mode === "ask" && !folder && !this.folderEdited) return "preparing its folder";
    if (folder.startsWith("/") && (this.probe?.folder !== folder || !sameKey(this.probe?.machine, this.machine) || this.probe?.state === "checking")) return "checking the folder";
    return null;
  }

  start(cx) {
    if (this.mode === "loading" || this.mode === "none") return;
    this.errorMsg = null;
    const pending = this.stillChecking();
    if (pending) {
      this.queued = (this.queued ?? 0) + 1;
      this.step = `Starts when it's done ${pending}…`;
      if (this.queued > 120) { this.queued = 0; this.errorMsg = `Gave up ${pending}; try again.`; }
      else cx.timer.after(400, (cx) => { if (this.queued) this.start(cx); });
      cx.notify();
      return;
    }
    this.queued = 0;
    const spec = this.mode === "ask" ? this.startAsk(cx) : this.mode === "inbox" ? this.startInbox(cx) : this.startContinue(cx);
    if (spec) this.errorMsg = add({ ...spec, home: home(), windowWidth: this.windowWidth ?? null, targets: Object.fromEntries(this.machines.filter((m) => m.machine).map((m) => [m.machine, m.label])) });
    if (!this.errorMsg) this.close();
    else cx.notify();
  }

  // Shared checks for starting a new agent; returns an error message or null.
  newAgentProblem() {
    const kind = this.agentChoice;
    const m = this.machines.find((x) => sameKey(x.machine, this.machine));
    if (m && !m.ok) return `${m.label} isn't connected.`;
    const l = this.loc[key(this.machine)];
    if (l?.error || !l?.home) return `${m?.label ?? "That machine"} can't be reached.`;
    const avail = this.isAvailable(kind, this.machine);
    if (avail === false) return `${L.AGENTS[kind].name} isn't installed on ${m?.label ?? "that machine"}.`;
    const folder = this.folderPath();
    if (!folder.startsWith("/")) return "Give an absolute folder path.";
    if (!this.probe?.info?.exists) return `The folder doesn't exist on ${m?.label ?? "that machine"}.`;
    return null;
  }

  startContinue(cx) {
    const problem = this.newAgentProblem();
    if (problem) { this.errorMsg = problem; return null; }
    const method = this.method();
    const bring = this.bring && !sameKey(this.src.machine, this.machine);
    if (bring && !this.bringable().ok) { this.errorMsg = this.bringable().why; return null; }
    const askSummary = this.askSummary && this.canAskSummary();
    const note = this.note.value().trim();
    const folder = this.folderPath();
    const tk = this.agentChoice, sk = this.src.kind ?? "agent";
    const target = this.machine ?? null, source = this.src.machine ?? null;
    const tl = this.loc[key(target)], sl = this.loc[key(source)];
    const model = this.model(tk);
    const from = this.placeName(source), to = this.placeName(target), who = L.AGENTS[tk].name;
    return {
      mode: "continue", method, kind: tk, target, source, folder, bring, askSummary, note, model,
      steps: method === "resume" ? ["prepare", "copy", ...(bring ? ["changes"] : []), "open", "begin"] : ["prepare", ...(bring ? ["changes"] : []), "copy", "open", "begin"],
      title: this.src.tab || cleanTitle(this.src.title) || this.src.name,
      sub: [from === to ? cap(to) : `${cap(from)} → ${to}`, sk === tk ? who : `${this.src.name} → ${who}`].join(" · "),
      run0: tl.known[tk]?.run ?? null, probe: { files: this.probe.info.files ?? [], top: this.probe.info.top ?? null },
      tl: { home: tl.home, host: tl.host }, sl: { home: sl.home, host: sl.host }, names: { source: from, target: to },
      src: { address: this.src.address, machine: source, kind: this.src.kind, name: this.src.name, tab: this.src.tab, cwd: this.src.cwd, branch: this.src.branch },
      transcript: this.transcript, srcGit: this.srcGit ?? null,
    };
  }

  startInbox(cx) {
    const prompt = this.prompt.value().trim();
    if (!prompt) { this.errorMsg = "Write what the agent should do first."; return null; }
    const existing = this.inboxTarget !== "new" ? this.inboxTarget : null;
    if (!existing) { const problem = this.newAgentProblem(); if (problem) { this.errorMsg = problem; return null; } }
    const target = existing ? L.machineOf(existing) : (this.machine ?? null);
    const folder = this.folderPath();
    const kind = this.agentChoice;
    const model = this.model(kind);
    const ib = this.inbox, to = this.placeName(target), tl = this.loc[key(target)];
    if (target && !tl?.home) { this.errorMsg = `${to} can't be reached.`; return null; }
    const copies = target && (ib.files.length || (ib.text && ib.text.length > 1000));
    const other = existing ? agents().find((a) => a.address === existing) : null;
    return {
      mode: "inbox", method: "other", kind: existing ? L.agentKind(other?.app, other?.program?.key) ?? kind : kind, target, source: null, folder, prompt, existing, model,
      steps: [...(copies ? ["copy"] : []), ...(existing ? ["send"] : ["open", "begin"])],
      title: prompt.split("\n")[0].slice(0, 90), sub: existing ? `To ${other ? agentLabel(other) : "an agent"} · ${to}` : `New task for ${L.AGENTS[kind].name} · ${to}`,
      argv: existing ? null : L.launchArgv(kind, { run: tl.known[kind]?.run, model }), tl: { home: tl?.home ?? home() }, names: { source: "this computer", target: to },
      inbox: { dir: ib.dir, id: ib.id, app: ib.app, text: ib.text, files: ib.files.map((f) => ({ name: f.name, path: f.path })) },
    };
  }

  close() {
    for (const s of [this.folder, this.note, this.prompt]) { try { s?.release(); } catch { /* already freed */ } }
    this.folder = this.note = this.prompt = null;
    if (this.overlay) closeOverlay(this.overlay);
    else this.mode = "none";
  }

  key(e, cx) {
    if (e.key === "escape") { this.close(); cx.stop_propagation(); return; }
    if (e.key === "enter") {
      if (e.modifiers.platform || (!this.noteFocused && !e.modifiers.shift)) { this.start(cx); cx.stop_propagation(); }
    }
  }

  // ------------------------------------------------------------------ rendering

  render(cx) {
    const t = theme();
    if (this.mode === "worker") return div();
    if (this.mode === "moves") return renderCard(this);
    try { this.windowWidth = window.viewport_size().width; } catch { /* only sets where the card opens */ }
    const root = v_flex().id("continue-in").track_focus(this.handle).on_key_down((e, cx) => this.key(e, cx))
      .size_full().min_h(0).bg(t.popover).text_color(t.foreground).text_size(12.8);
    const header = (title, extra) => h_flex().px(18).pt(16).pb(10).gap(8).items_center().flex_none()
      .child(svg("mods/workspace-chrome/terminal.svg").size(16).flex_none().text_color(t.accent))
      .child(div().flex_none().text_size(15).font_semibold().child(title))
      .when(Boolean(extra), (el) => el.child(extra))
      .child(div().flex_1())
      .child(div().flex_none().text_size(11).text_color(t.dim).child("Esc"));
    if (this.mode === "loading") return root.child(header("Continue in…")).child(div().px(18).text_color(t.muted).child("Looking…"));
    if (this.mode === "none") {
      return root.child(header("Continue in…"))
        .child(div().px(18).text_color(t.muted).line_height("19px").child("Open this on an agent's terminal: right-click it and choose Continue in…, or focus it and open this again."))
        .child(div().flex_1())
        .child(h_flex().p(16).justify_end().child(this.button(t, "ci-close", "Close", false, () => this.close())));
    }
    const body = v_flex().id("ci-body").flex_1().min_h(0).overflow_y_scrollbar().px(18).pb(8).gap(2);
    if (this.mode === "continue") return root.child(header("Continue in…")).child(this.renderContinue(t, body, cx)).child(this.footer(t, "Continue"));
    if (this.mode === "ask") return root.child(header("Ask AI", div().text_size(12.5).text_color(t.muted).child("about your agents"))).child(this.renderAsk(t, body, cx)).child(this.footer(t, "Start"));
    return root.child(header("New task", this.inbox.app ? div().text_size(12.5).text_color(t.muted).child(`from ${this.inbox.app}`) : null))
      .child(this.renderInbox(t, body, cx)).child(this.footer(t, this.inboxTarget !== "new" ? "Send" : "Start"));
  }

  button(t, id, label, primary, fn, enabled = true) {
    return h_flex().id(id).h(32).px(14).gap(6).items_center().rounded(8).border_1()
      .border_color(primary ? t.solid : t.input).bg(primary ? t.solid : t.raised)
      .text_color(primary ? t.solid_foreground : t.foreground).text_size(12.5).font_medium()
      .when(!enabled, (el) => el.opacity(0.5)).when(enabled, (el) => el.cursor_pointer().hover((s) => s.opacity(0.88)))
      .on_click((_e, cx) => { if (enabled) fn(cx); }).child(label);
  }

  label(t, text, extra) {
    return h_flex().pt(14).pb(6).gap(6).items_center().text_size(11.5).text_color(t.dim).font_medium()
      .child(text).when(Boolean(extra), (el) => el.child(div().font_normal().opacity(0.8).child(extra)));
  }

  pill(t, id, selected, enabled, children, fn) {
    return h_flex().id(id).h(42).px(11).gap(8).items_center().rounded(8).border_1()
      .border_color(selected ? t.accent : t.input).bg(selected ? t.selected : t.background)
      .when(!enabled, (el) => el.opacity(0.45))
      .when(enabled, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)))
      .on_click((_e, cx) => { if (enabled) { fn(cx); cx.notify(); } })
      .children(children);
  }

  remoteChip(t, name) {
    const ink = t.ansi12 ?? t.accent;
    return h_flex().flex_none().h(18).px(6).gap(4).items_center().rounded(5).bg(ink + "26").text_color(ink).text_size(10.5).font_semibold()
      .child(svg("mods/workspace-chrome/server.svg").size(11)).child(name);
  }

  statusDot(t, status) {
    const c = { working: t.working, blocked: t.blocked, done: t.done, idle: t.idle }[status] ?? t.unknown ?? t.dim;
    return div().w(7).h(7).rounded_full().flex_none().bg(c);
  }

  agentRow(t, cx) {
    const kinds = L.AGENT_ORDER;
    const l = this.loc[key(this.machine)];
    return h_flex().gap(8).flex_wrap().children(kinds.map((k) => {
      const a = L.AGENTS[k];
      const avail = this.isAvailable(k, this.machine);
      const known = l?.known?.[k];
      const icon = known ? programIcon(known, 15, t.foreground) : image(a.icon).w(15).h(15).flex_none();
      const note = avail === null ? "checking…" : avail ? leftText(leftOf(k)) ?? "available" : "not installed";
      return this.pill(t, `ci-agent-${k}`, this.agentChoice === k, avail !== false, [
        icon,
        v_flex().child(div().text_size(12.5).child(a.name)).child(div().text_size(10.5).text_color(avail === false || (avail && usedUp(leftOf(k))) ? t.blocked : t.dim).child(
          this.mode === "continue" && k === this.src?.kind ? `${note} · same as now` : note)),
      ], () => { this.agentChoice = k; this.modelOpen = false; this.methodChoice = null; });
    }));
  }

  modelRow(t, cx) {
    const kind = this.agentChoice;
    const list = this.models(kind, cx);
    const cur = this.model(kind);
    const l = this.loc[key(this.machine)], auto = !this.picked?.[kind] && this.instead(kind, shared(MODELS_KEY)?.[kind] ?? null, l?.agyModels, l);
    const quota = kind === "agy" ? leftOf("agy", cur ? list.find((m) => m.id === cur)?.name ?? cur : l?.agyDefault ?? "Gemini") : leftOf(kind, cur ?? "");
    const curName = cur ? (list.find((m) => m.id === cur)?.name ?? cur) : "Default";
    const head = h_flex().gap(8).items_center()
      .child(div().text_size(11.5).text_color(t.dim).child("Model"))
      .child(h_flex().id("ci-model").h(26).px(9).gap(6).items_center().rounded(6).border_1().border_color(this.modelOpen ? t.accent : t.input).bg(t.background)
        .cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => { this.modelOpen = !this.modelOpen; cx.notify(); })
        .child(div().text_size(12).child(curName)).child(div().text_size(10).text_color(t.dim).child(this.modelOpen ? "▲" : "▼")))
      .when(Boolean(quota) && !auto, (el) => el.child(div().text_size(11).text_color(usedUp(quota) ? t.blocked : t.dim).child(leftText(quota) ?? "")))
      .when(Boolean(auto), (el) => el.child(div().min_w(0).truncate().text_size(11).text_color(t.dim).child(`Gemini is ${leftText(leftOf("agy", "Gemini"))}, so this one (${leftText(quota)})`)))
      .when(kind === "agy" && !list.length, (el) => el.child(div().text_size(11).text_color(t.dim).child("listing models…")));
    if (!this.modelOpen) return v_flex().pt(8).child(head);
    const opts = [{ id: null, name: "Default" }, ...list];
    return v_flex().pt(8).gap(4).child(head).child(v_flex().id("ci-model-list").max_h(150).overflow_y_scrollbar().rounded(7).border_1().border_color(t.input).bg(t.background).p(3)
      .children(opts.map((m, i) => h_flex().id(`ci-m-${i}`).h(26).px(8).gap(8).items_center().rounded(5)
        .when(m.id === cur, (el) => el.bg(t.selected)).hover((s) => s.bg(t.hover)).cursor_pointer()
        .on_click((_e, cx) => { this.setModel(kind, m.id); this.modelOpen = false; cx.notify(); })
        .child(div().flex_1().text_size(12).child(m.name)).when(Boolean(m.id) && m.id !== m.name, (el) => { const x = leftOf(kind, m.name); return el.child(div().text_size(10.5).text_color(usedUp(x) ? t.blocked : t.dim).child(usedUp(x) ? leftText(x) : m.id)); }))));
  }

  whereRow(t, cx) {
    return h_flex().gap(8).flex_wrap().children(this.machines.map((m, i) => this.pill(t, `ci-where-${i}`, sameKey(m.machine, this.machine), m.ok, [
      m.machine ? svg("mods/workspace-chrome/server.svg").size(14).flex_none().text_color(t.ansi12 ?? t.accent) : svg("mods/workspace-chrome/terminal.svg").size(14).flex_none().text_color(t.muted),
      v_flex().child(div().text_size(12.5).child(m.label)).child(div().text_size(10.5).text_color(m.ok ? t.dim : t.blocked).child(m.ok ? (m.sub || (m.machine ? "" : "here")) : (m.state ?? "offline"))),
    ], (cx) => this.chooseMachine(m.machine, cx))));
  }

  folderRow(t) {
    const pr = this.probe;
    let line, ink = t.dim;
    if (!pr) line = "";
    else if (pr.state === "checking") line = "Checking…";
    else if (pr.state === "error") { line = "Couldn't check that machine."; ink = t.blocked; }
    else if (!pr.info?.exists) { line = "Not found there."; ink = t.blocked; }
    else if (!pr.info.git) line = "Exists (not a git repository).";
    else { line = `Exists · ${pr.info.branch ?? "?"} @ ${String(pr.info.head ?? "").slice(0, 8)}${pr.info.trackedChanged ? ` · ${pr.info.trackedChanged} uncommitted` : " · clean"}`; ink = t.done; }
    return v_flex().gap(5)
      .child(Input.new(this.folder).h(32).px(10).rounded(8).border_1().border_color(t.input).bg(t.background).text_size(12.5))
      .child(div().text_size(11.5).text_color(ink).child(line))
      .when(Boolean(pr?.repos?.length), (el) => el.child(h_flex().gap(6).flex_wrap().items_center().text_size(11.5)
        .child(div().text_color(t.muted).child("Same project there:"))
        .children(pr.repos.map((r, i) => h_flex().id(`ci-repo-${i}`).h(24).px(8).gap(5).items_center().rounded(6).border_1().border_color(t.input).bg(t.background)
          .cursor_pointer().hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => { this.folder.set_value(r.path); this.folderEdited = true; this.scheduleProbe(cx, 0); cx.notify(); })
          .child(div().text_color(t.foreground).child(L.tildify(r.path, this.loc[key(this.machine)]?.home)))
          .when(Boolean(r.branch), (b) => b.child(div().text_color(t.dim).child(r.branch)))))));
  }

  renderContinue(t, body, cx) {
    const s = this.src;
    const tr = this.transcript;
    const remote = s.machine;
    const sl = this.loc[key(s.machine)];
    const trLine = !s.kind ? (s.isAgent ? `${s.name}: no transcript reader for this agent; the handoff will have the repo state only.` : "This terminal isn't running an agent.")
      : tr.state === "loading" ? "Finding the transcript…"
      : tr.state === "found" ? `${fmtSize(tr.size)} · ${ago(tr.mtime)} · ${L.tildify(tr.path, sl?.home)}${tr.exact || tr.matchedTitle ? "" : " · a guess: the newest for this folder"}`
      : tr.state === "error" ? `Couldn't look for the transcript: ${tr.error}` : "No transcript found for this folder.";
    const src = v_flex().p(12).gap(5).rounded(10).bg(t.background).border_1().border_color(t.border)
      .child(h_flex().gap(8).items_center()
        .child(programIcon(s.program, 16, t.foreground))
        .child(div().flex_none().font_semibold().child(s.name))
        .when(Boolean(s.tab), (el) => el.child(div().min_w(0).truncate().text_color(t.muted).child(`· ${s.tab}`)))
        .when(Boolean(remote), (el) => el.child(this.remoteChip(t, this.placeName(remote))))
        .child(div().flex_1())
        .when(Boolean(s.status), (el) => el.child(h_flex().gap(5).items_center().child(this.statusDot(t, s.status)).child(div().text_size(11.5).text_color(t.dim).child(s.status)))))
      .child(div().text_size(12).text_color(t.muted).truncate().child(`${s.cwd ? L.tildify(s.cwd, sl?.home) : "…"}${s.branch ? `  ·  ${s.branch}` : ""}`))
      .child(div().text_size(11.5).text_color(tr.state === "found" ? t.dim : t.muted).truncate().child(`Transcript: ${trLine}`))
      .when(this.outOfQuota === true, (el) => el.child(div().text_size(11.5).text_color(t.blocked).child(`${s.name} looks out of quota.`)));

    body.child(this.label(t, "FROM")).child(src);
    body.child(this.label(t, "AGENT")).child(this.agentRow(t, cx)).child(this.modelRow(t, cx));
    body.child(this.label(t, "WHERE")).child(this.whereRow(t, cx));
    body.child(this.label(t, "FOLDER")).child(this.folderRow(t));

    const methods = this.methods();
    const method = this.method();
    const tk = this.agentChoice, sk = s.kind;
    const crossBoth = !sameKey(s.machine, this.machine) && tk !== sk && sk;
    const desc = {
      import: ["Native import (memex)", `memex imports the ${L.AGENTS[sk]?.name ?? "agent"} conversation (messages and replies, not tool output) into ${L.AGENTS[tk].name} as its own session and resumes it. The first prompt points to the full transcript.`],
      resume: ["Move the session and resume it", `Copies the session to ${this.placeName(this.machine)} (paths rewritten to the folder above) and runs ${tk === "claude" ? "claude --resume" : "codex resume"}. The agent knows everything it knows now. Of a long one, history from before its last compaction stays here.`],
      handoff: ["Handoff file", `Writes a condensed handoff to ~/.herdr-handoff there (repo state, last message, last error, recent conversation) for ${L.AGENTS[tk].name} to read first.`],
    };
    body.child(this.label(t, "HOW", crossBoth ? "native import across machines and agents isn't supported yet: handoff file" : null))
      .child(v_flex().gap(6).children(methods.map((m) => h_flex().id(`ci-method-${m}`).gap(9).p(9).rounded(8).border_1()
        .border_color(m === method ? t.accent : t.input).bg(m === method ? t.selected : t.background).cursor_pointer().hover((x) => x.bg(t.hover))
        .on_click((_e, cx) => { this.methodChoice = m; cx.notify(); })
        .child(div().mt(2).w(12).h(12).flex_none().rounded_full().border_1().border_color(m === method ? t.accent : t.input).when(m === method, (el) => el.bg(t.accent)))
        .child(v_flex().flex_1().min_w(0).gap(2).child(div().text_size(12.5).font_medium().child(desc[m][0]))
          .child(div().text_size(11.5).text_color(t.dim).line_height("16px").child(desc[m][1]))))));

    if (!sameKey(s.machine, this.machine) && this.srcGit?.git) {
      const g = this.srcGit;
      const b = this.bringable();
      const there = this.placeName(this.machine);
      const sameCommit = Boolean(g.head) && this.probe?.info?.head === g.head;
      const ahead = sameCommit ? 0 : g.ahead;                 // it has the commits, pushed or not
      const brought = g.changed > 0 && this.bring && b.ok;
      const missing = [g.changed && !brought ? `${g.changed} uncommitted file(s)` : "", ahead ? `${ahead} unpushed commit(s)${g.upstream ? "" : " (no upstream)"}` : ""].filter(Boolean).join(" and ");
      const line = missing
        ? `${missing} ${s.machine ? `on ${this.placeName(s.machine)}` : "here"}. ${cap(there)} won't have them unless you push${g.changed && !brought && b.ok ? ", or bring the uncommitted ones below" : ""}.`
        : brought ? `${g.changed} uncommitted file(s) will be copied to ${there}.`
          : sameCommit ? `${cap(there)} is at the same commit.` : "Everything here is committed and pushed.";
      body.child(this.label(t, "CODE ON THE OTHER MACHINE"))
        .child(v_flex().gap(6)
          .child(div().text_size(12).line_height("17px").text_color(missing ? t.blocked : t.dim).child(line))
          .when(g.changed > 0, (el) => el.child(this.checkbox(t, "ci-bring", this.bring && b.ok, b.ok, "Bring my uncommitted changes", b.why, () => { this.bring = !this.bring; }))));
    }
    if (this.canAskSummary()) {
      body.child(div().pt(10).child(this.checkbox(t, "ci-summary", this.askSummary, true, `Ask ${s.name} to write the summary first`,
        `It is idle, so it can write a structured handoff to ~/.herdr-handoff before it goes. Waits up to 5 minutes.`, () => { this.askSummary = !this.askSummary; })));
    }
    body.child(this.label(t, "NOTE", "optional"))
      .child(Textarea.new(this.note).h(58).px(10).py(7).rounded(8).border_1().border_color(this.noteFocused ? t.accent : t.input).bg(t.background).text_size(12.5));
    return body;
  }

  checkbox(t, id, checked, enabled, text, sub, fn) {
    return h_flex().id(id).gap(9).items_start().when(enabled, (el) => el.cursor_pointer()).when(!enabled, (el) => el.opacity(0.6))
      .on_click((_e, cx) => { if (enabled) { fn(); cx.notify(); } })
      .child(div().mt(1).w(15).h(15).flex_none().rounded(4).border_1().border_color(checked ? t.accent : t.input).bg(checked ? t.accent : t.background)
        .flex().items_center().justify_center().text_size(11).text_color(t.accent_foreground).child(checked ? "✓" : ""))
      .child(v_flex().flex_1().min_w(0).gap(2).child(div().text_size(12.5).child(text)).when(Boolean(sub), (el) => el.child(div().text_size(11.5).text_color(t.dim).line_height("16px").child(sub))));
  }

  renderInbox(t, body, cx) {
    const ib = this.inbox;
    const list = agents();
    body.child(this.label(t, "SEND TO"))
      .child(v_flex().id("ci-targets").flex_none().h(Math.min(150, (list.length + 1) * 36 - 4)).overflow_y_scrollbar().gap(4)
        .child(this.targetRow(t, "new", null, cx))
        .children(list.map((a) => this.targetRow(t, a.address, a, cx))));
    const mono = settings().font_family ?? settings().font ?? "JetBrains Mono";
    body.child(this.label(t, "WHAT CAME IN", ib.loaded ? `${ib.files.length} file(s)${ib.text ? `, ${ib.text.length} characters of text` : ""}` : "reading…"));
    if (ib.text) {
      body.child(v_flex().id("ci-text").flex_none().h(Math.min(96, ib.text.split("\n").length * 16 + 12)).overflow_y_scrollbar().py(6).pl(10).pr(8).rounded_r(8).bg(t.background).border_l(3).border_color(t.accent)
        .font_family(mono).text_size(11.5).line_height("16px").text_color(t.muted)
        .children(ib.text.split("\n").slice(0, 200).map((line, i) => div().id(`ci-tl-${i}`).child(line || " "))));
    }
    if (ib.files.length) {
      // image() only loads from Herdr's own folder, so pictures get an icon, not a thumbnail.
      body.child(h_flex().pt(6).gap(8).flex_wrap().children(ib.files.map((f, i) => h_flex().id(`ci-f-${i}`).h(42).px(10).gap(8).items_center().rounded(7).border_1().border_color(t.border).bg(t.background)
        .child(svg(/\.(png|jpe?g|gif|webp|heic|bmp|tiff?)$/i.test(f.name) ? "mods/workspace-chrome/monitor.svg" : "mods/workspace-chrome/file-text.svg").size(15).flex_none().text_color(t.muted))
        .child(v_flex().child(div().text_size(12).max_w(220).truncate().child(f.name)).child(div().text_size(10.5).text_color(t.dim).child(fmtSize(f.size)))))));
    }
    if (ib.loaded && !ib.text && !ib.files.length) body.child(div().text_size(12).text_color(t.muted).child("The inbox is empty; the prompt goes alone."));
    body.child(this.label(t, "PROMPT", "required"))
      .child(Textarea.new(this.prompt).h(88).px(10).py(7).rounded(8).border_1().border_color(t.input).bg(t.background).text_size(12.5));
    if (this.inboxTarget === "new") {
      body.child(this.label(t, "AGENT")).child(this.agentRow(t, cx)).child(this.modelRow(t, cx));
      body.child(this.label(t, "WHERE")).child(this.whereRow(t, cx));
      body.child(this.label(t, "FOLDER")).child(this.folderRow(t));
    } else {
      const m = L.machineOf(this.inboxTarget);
      body.child(div().pt(10).text_size(11.5).text_color(t.dim).line_height("16px").child(m
        ? `The files are copied to ~/.herdr-handoff/inbox/${ib.id}/ on ${this.placeName(m)} first, then the prompt goes with their paths.`
        : "The prompt goes with the files' paths; hc waits if you are halfway through typing there."));
    }
    return body;
  }

  targetRow(t, id, a, cx) {
    const selected = this.inboxTarget === id;
    const row = h_flex().id(`ci-t-${id}`).h(32).px(9).gap(8).items_center().rounded(7).border_1()
      .border_color(selected ? t.accent : t.input).bg(selected ? t.selected : t.background).cursor_pointer().hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => { this.inboxTarget = id; cx.notify(); });
    if (!a) return row.child(div().w(15).text_center().text_color(t.accent).child("+")).child(div().flex_1().child("New agent")).child(div().text_size(11).text_color(t.dim).child("choose agent, model, place"));
    const m = L.machineOf(a.address);
    const chip = m ? this.remoteChip(t, this.placeName(m)) : null;
    return row.child(programIcon(a.program, 15, t.foreground))
      .child(div().flex_none().child(a.program?.name ?? a.app ?? "agent"))
      .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(agentLabel(a)))
      .when(Boolean(chip), (el) => el.child(chip))
      .child(this.statusDot(t, a.status)).child(div().text_size(11).text_color(t.dim).child(a.status));
  }

  footer(t, verb) {
    const hint = this.queued ? this.step : this.errorMsg ? null : `${verb === "Continue" ? "↩ or ⌘↩ starts" : "⌘↩ starts"} · Esc closes`;
    return h_flex().flex_none().px(18).py(12).gap(8).items_center().border_t(1).border_color(t.border)
      .child(div().flex_1().min_w(0).text_size(11.5).line_height("16px").text_color(this.errorMsg ? t.blocked : t.dim).child(this.errorMsg ?? hint ?? ""))
      .child(this.button(t, "ci-cancel", "Cancel", false, () => this.close()))
      .child(this.button(t, "ci-go", `${verb} ${this.mode === "inbox" || this.mode === "ask" ? "⌘↩" : "↩"}`, true, (cx) => this.start(cx)));
  }
}

// What tells one agent from another in a list: its tab's name, else its title, else its space.
const cleanTitle = (text) => String(text ?? "").replace(/^[^\p{L}\p{N}]+/u, "").trim();
function agentLabel(a) {
  if (a.pane_name) return a.pane_name;
  if (a.tab_name && !/^\d+$/.test(a.tab_name)) return a.tab_name;
  return cleanTitle(a.title) || a.space_name;
}
