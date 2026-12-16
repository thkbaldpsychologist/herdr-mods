// Conversation history across machines, through memex (https://github.com/nicosuave/memex).
// Used by this mod and by picker-guarded's Conversations section.
// Identical copies live in mods/history-search and mods/picker-guarded (a mod can't import
// another mod's files): change both.
//
//   const engine = new HistoryEngine();              // one per view, in init
//   await engine.search("query", { limit: 30 }, (u) => { … u.results, u.machines … });
//   await engine.annotate(groups);                   // fills conversation.row (title, cwd)
//   await engine.open(conversation);                 // running agent, else resume in a new tab
//   engine.openMemex("query");                       // memex's own TUI in a tab on this computer
//
// Each memex machine is searched on its own (`--machine <id>`), in parallel, so this Mac's
// answers (~0.1 s) don't wait for the others over SSH (~0.5–1 s). memex's machines come from
// ~/.memex/config.toml; they map to Herdr machines by `hc machine ls` name, target or host.
//
// Phase 2 (AI search) plugs in through searchArgs' `mode` and `queries`, then a rerank step
// over `results` before groupConversations. Nothing here calls a model.

import { exec, hc, run, home, spaces, agents, panes, terminals, focused } from "herdr";
import * as core from "./core.js";

// Herdr runs programs without a locale; memex gets a UTF-8 one.
const LOCALE = ["LANG=en_US.UTF-8", "LC_ALL=en_US.UTF-8"];
const LOCAL = "local"; // memex's id for this computer

export class HistoryEngine {
  constructor() {
    this.bin = null;
    this.machineList = null; // promise of [{ id, label, herdr }]
  }

  // Runs memex on this computer. Resolves with { code, stdout, stderr }; never rejects.
  async memex(args, timeout = 20000) {
    const bins = this.bin ? [this.bin] : ["memex", "/opt/homebrew/bin/memex", "/usr/local/bin/memex", `${home()}/.local/bin/memex`];
    let last = { code: -1, stdout: "", stderr: "memex isn't installed here" };
    for (const bin of bins) {
      try {
        const r = await exec("/usr/bin/env", [...LOCALE, bin, ...args], { timeout });
        if (r.code === 127) { last = r; continue; }
        this.bin = bin;
        return r;
      } catch (e) {
        last = { code: -1, stdout: "", stderr: String(e?.message ?? e) };
        if (/time/i.test(last.stderr)) return last;
      }
    }
    return last;
  }

  // memex's machines with their Herdr names: { id, label, herdr } (herdr: null here, or a name
  // from `hc machine ls`; undefined when Herdr doesn't know that machine).
  machines() {
    this.machineList ??= (async () => {
      const [m, h] = await Promise.all([
        this.memex(["machines", "--format", "jsonl", "--non-interactive", "--no-update-check"], 5000),
        hc(["machine", "ls", "--json"]).catch(() => ({ code: 1, stdout: "" })),
      ]);
      let herdr = [];
      try { if (h.code === 0) herdr = JSON.parse(h.stdout).machines ?? []; } catch {}
      const rows = m.code === 0 ? core.parseJsonl(m.stdout) : [];
      const list = rows.length ? rows : [{ id: LOCAL, label: "This Mac" }];
      return list.map((r) => {
        if (r.id === LOCAL) return { id: LOCAL, label: "This Mac", herdr: null };
        const match = herdr.find((x) => [x.name, x.target, x.host].includes(r.id));
        return { id: r.id, label: match?.target || r.label || r.id, herdr: match ? match.name : undefined };
      });
    })();
    return this.machineList;
  }

  async machine(id) {
    const list = await this.machines();
    return list.find((m) => m.id === id) ?? { id, label: id, herdr: id === LOCAL ? null : undefined };
  }

  // Searches every machine (or `filters.machines`) and calls onUpdate after each answers:
  // { query, results (merged, best first), machines: [{ id, label, status: "searching" | "done" | "error", count, ms, error }], done }.
  async search(query, filters = {}, onUpdate = () => {}) {
    const all = await this.machines();
    const chosen = filters.machines?.length ? all.filter((m) => filters.machines.includes(m.id)) : all;
    const state = chosen.map((m) => ({ id: m.id, label: m.label, status: "searching", count: 0, ms: 0, error: null }));
    const lists = chosen.map(() => []);
    const emit = (done = false) => onUpdate({ query, results: core.mergeByScore(lists), machines: state.map((s) => ({ ...s })), done });
    emit();
    await Promise.all(chosen.map(async (m, i) => {
      const started = Date.now();
      const r = await this.memex(core.searchArgs(query, { ...filters, machine: m.id }));
      const s = state[i];
      s.ms = Date.now() - started;
      if (r.code === 0) {
        lists[i] = core.parseJsonl(r.stdout).map((h) => ({ ...h, machine: h.machine ?? m.id }));
        s.count = lists[i].length;
        s.status = "done";
        // A configured machine that can't be reached still exits 0, with a warning.
        if (!s.count && /unavailable|could not|failed|timed out/i.test(r.stderr ?? "")) {
          s.status = "error";
          s.error = firstLine(r.stderr);
        }
      } else {
        s.status = "error";
        s.error = firstLine(r.stderr) || `memex exited with ${r.code}`;
      }
      emit();
    }));
    emit(true);
  }

  // `memex sessions` rows by session id, from one machine.
  async sessions(machineId, ids) {
    const out = new Map();
    const unique = [...new Set(ids.filter(Boolean))].slice(0, 30);
    if (!unique.length) return out;
    const r = await this.memex(["sessions", "--format", "jsonl", "--origin", "all", "--machine", machineId, "--limit", "60", "--non-interactive", "--no-update-check", ...unique.flatMap((id) => ["--session-id", id])]);
    if (r.code !== 0) return out;
    // A transcript kept twice (a moved project folder) gives two rows: the newest wins.
    for (const row of core.parseJsonl(r.stdout)) {
      const kept = out.get(row.session_id);
      if (!kept || String(row.last_at ?? "") > String(kept.last_at ?? "")) out.set(row.session_id, row);
    }
    return out;
  }

  // { id: { cwd, title } } from Antigravity's own files on that machine; {} when it can't be read.
  async agyFolders(machineId, ids) {
    const { herdr } = await this.machine(machineId);
    if (herdr === undefined) return {};
    try {
      const r = await exec("python3", ["-I", "-c", core.AGY_FOLDERS_PY, ...new Set(ids)], { on: herdr, timeout: 6000 });
      return r.code === 0 ? JSON.parse(r.stdout) : {};
    } catch { return {}; }
  }

  // Adds each conversation's session row (title, cwd) as `conversation.row`.
  async annotate(conversations) {
    const byMachine = new Map();
    for (const c of conversations) if (c.row === undefined) byMachine.set(c.machine, [...(byMachine.get(c.machine) ?? []), c]);
    await Promise.all([...byMachine].map(async ([machine, list]) => {
      const rows = await this.sessions(machine, list.map((c) => c.session_id));
      const agy = list.filter((c) => c.source === "antigravity" && !rows.get(c.session_id)?.cwd);
      const extra = agy.length ? await this.agyFolders(machine, agy.map((c) => c.session_id)) : {};
      for (const c of list) {
        const row = rows.get(c.session_id) ?? null;
        const more = extra[c.session_id];
        c.row = more?.cwd || more?.title ? { ...row, cwd: more.cwd ?? row?.cwd ?? null, resume_cwd: more.cwd ?? row?.resume_cwd ?? null, label: more.title || row?.label } : row;
      }
    }));
  }

  // { agent } | { elsewhere: true } | null (not open) | undefined (couldn't tell).
  async running(conversation, herdrMachine) {
    let r;
    try { r = await exec("python3", ["-I", "-c", core.RUNNING_PY], { on: herdrMachine, timeout: 8000 }); } catch { return undefined; }
    let list;
    try { list = r.code === 0 ? JSON.parse(r.stdout) : null; } catch {}
    if (!Array.isArray(list)) return undefined;
    if (!list.some((x) => x.session_id === conversation.session_id)) return null;
    const known = new Map(terminals().map((t) => [t.address, t.pid]));
    const mine = await Promise.all(core.candidateAgents({ herdrMachine, source: conversation.source }, agents()).map(async (agent) => {
      let pid = known.get(agent.address);
      if (!pid) try { pid = JSON.parse((await hc(["get", agent.address, "--json"])).stdout).pid; } catch {}
      return { agent, pid };
    }));
    return core.matchRunning(conversation.session_id, list, mine);
  }

  // Claude Code deletes conversations after 30 days (cleanupPeriodDays); the search index can outlive them.
  // Only a clear "it isn't there" counts, so a slow or unreachable machine doesn't get in the way.
  async fileGone(conversation, herdrMachine) {
    const path = conversation.row?.source_path;
    if (!path || !["claude", "codex"].includes(conversation.source)) return false;
    try { return (await exec("sh", ["-c", '[ -e "$1" ] || echo gone', "sh", path], { on: herdrMachine, timeout: 5000 })).stdout.trim() === "gone"; } catch { return false; }
  }

  // What Enter does: { kind: "focus", agent } | { kind: "resume", launch, herdr } |
  // { kind: "confirm", reason } (it may be open already: open again with force) | { kind: "none", reason }.
  async plan(conversation, force = false) {
    const name = core.SOURCES[conversation.source]?.name ?? conversation.source;
    const machine = await this.machine(conversation.machine);
    if (machine.herdr === undefined) return { kind: "none", reason: `${machine.label} isn't in Herdr: add it in Settings > Machines to resume there.` };
    if (conversation.row === undefined) await this.annotate([conversation]);
    const launch = core.resumeLaunch(conversation.source, conversation.session_id, conversation.row);
    const found = await this.running(conversation, machine.herdr);
    if (found?.agent) return { kind: "focus", agent: found.agent };
    if (!launch) return { kind: "none", reason: `Herdr can't resume ${name} conversations.` };
    if (await this.fileGone(conversation, machine.herdr)) return { kind: "none", reason: `${name} has deleted this conversation on ${machine.label}, so it can't be reopened. The search still has its text.` };
    // Two programs on one conversation write over each other: ask first.
    if (found?.elsewhere && !force) return { kind: "confirm", reason: "Already open outside Herdr. Enter again opens a second copy." };
    if (found === undefined && !force) return { kind: "confirm", reason: `Couldn't check if it's already open on ${machine.label}. Enter again resumes it.` };
    return { kind: "resume", launch, herdr: machine.herdr };
  }

  // Goes to the agent running it, or resumes it in a new tab on its machine, in its folder.
  async open(conversation, force = false) {
    const plan = await this.plan(conversation, force);
    if (plan.kind === "focus") run("pane.focus", { pane: plan.agent.pane });
    else if (plan.kind === "resume") this.openTab(plan.herdr, plan.launch);
    return plan;
  }

  // A tab on that machine (null: this computer), in the shown space when it lives there, else in
  // that machine's first space, else in a new space.
  openTab(machine, { folder = null, argv, name = null }) {
    const all = spaces();
    const shown = all.find((s) => s.id === focused()?.space);
    const on = (s) => (s.machine ?? null) === (machine ?? null);
    const space = shown && on(shown) ? shown : all.find(on);
    const common = { argv, ...(folder ? { folder } : {}) };
    if (space) run("tab.new", { space: space.id, ...common, ...(name ? { name } : {}) });
    else run("space.new", { machine: machine ?? "", ...common, ...(name ? { tab: name } : {}) });
  }

  // memex's TUI in a tab named "memex" on this computer, starting with `query`. Without a query,
  // a memex tab that's still running is shown instead of opening another.
  openMemex(query = "") {
    const q = String(query ?? "").trim();
    if (!q) {
      const all = panes();
      for (const s of spaces()) {
        if (s.machine) continue;
        const tab = s.tabs.find((x) => x.name === "memex" && all.some((p) => p.tab === x.id && isMemex(p)));
        if (tab) { run("tab.select", { id: tab.id }); return; }
      }
    }
    this.openTab(null, { name: "memex", argv: ["memex", "tui", ...(q ? [`--query=${q}`] : [])] });
  }
}

const isMemex = (pane) => /memex/i.test(`${pane.program?.key ?? ""} ${pane.program?.name ?? ""} ${pane.title ?? ""}`);
const firstLine = (text) => String(text ?? "").split("\n").map((s) => s.trim()).find(Boolean)?.slice(0, 160) ?? "";
