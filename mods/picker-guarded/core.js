// Pure helpers for memex search results: no Herdr imports, so node can unit-test them
// (tests live outside the mod). engine.js does the exec/run side.
// Identical copies live in mods/history-search and mods/picker-guarded (a mod can't import
// another mod's files): change both.

// Agents memex indexes that Herdr can resume, with the icon Herdr ships for each.
export const SOURCES = {
  claude: { name: "Claude", icon: "icons/claude.svg", apps: ["claude-code", "claude"] },
  codex: { name: "Codex", icon: "icons/codex.svg", apps: ["codex"] },
  antigravity: { name: "Antigravity", icon: "icons/antigravity.svg", apps: ["antigravity", "agy"] },
};

export const SEARCH_FIELDS = "machine,score,ts,role,session_id,source,project,source_path,record_id,snippet,matches,rolled_up_to";

// `memex search` arguments. Options come before `--` so a query starting with "-" stays a query.
// role: "user" | "assistant" | null (both). includeTools adds tool calls and results.
// mode: "lexical" (default) | "semantic" | "hybrid" (hybrid needs embeddings: phase 2).
// queries: extra wordings fused with the main one (phase 2: LLM-expanded queries).
// perSession: at most this many hits per session (1 = one per session; 0 = no cap).
export function searchArgs(query, { machine = null, source = null, role = null, includeTools = false, since = null, limit = 40, perSession = 0, mode = "lexical", queries = [] } = {}) {
  const args = ["search", "--format", "jsonl", "--non-interactive", "--no-update-check", "--fields", SEARCH_FIELDS, "--limit", String(limit)];
  if (machine) args.push("--machine", machine);
  if (source) args.push("--source", source);
  const roles = role ? [role] : includeTools ? [] : ["user", "assistant"];
  if (roles.length) args.push("--role", roles.join(","));
  if (since) args.push("--since", since);
  if (perSession > 0) args.push("--top-n-per-session", String(perSession));
  if (mode && mode !== "lexical") args.push("--mode", mode);
  for (const q of queries) if (q) args.push("--query", q);
  args.push("--", query);
  return args;
}

// JSON lines from stdout; anything else (warnings) is skipped.
export function parseJsonl(text) {
  const out = [];
  for (const line of String(text ?? "").split("\n")) {
    const s = line.trim();
    if (!s.startsWith("{")) continue;
    try { out.push(JSON.parse(s)); } catch {}
  }
  return out;
}

// A hit in a subagent belongs to the conversation it worked for (memex's rolled_up_to).
export function rootSession(hit) {
  const up = hit?.rolled_up_to;
  return up?.session_id ? { session_id: up.session_id, source_path: up.source_path || hit.source_path } : { session_id: hit?.session_id, source_path: hit?.source_path };
}
export const conversationKey = (hit) => `${hit?.machine ?? "local"}|${rootSession(hit).session_id}`;

// Several machines' hits merged by score (memex scores lexical hits on one scale), newest first on ties.
export function mergeByScore(lists) {
  return lists.flat().sort((a, b) => (b.score ?? 0) - (a.score ?? 0) || String(b.ts ?? "").localeCompare(String(a.ts ?? "")));
}

// One entry per conversation, in the order of each conversation's best hit.
export function groupConversations(hits, max = Infinity) {
  const byKey = new Map();
  for (const hit of hits) {
    const key = conversationKey(hit);
    let c = byKey.get(key);
    if (!c) {
      if (byKey.size >= max) continue;
      const root = rootSession(hit);
      c = { key, machine: hit.machine ?? "local", source: hit.source, session_id: root.session_id, source_path: root.source_path, project: hit.project, best: hit, hits: [], ts: hit.ts };
      byKey.set(key, c);
    }
    c.hits.push(hit);
    if (String(hit.ts ?? "") > String(c.ts ?? "")) c.ts = hit.ts;
  }
  return [...byKey.values()];
}

// One line, without terminal colour codes ("\x1b[0m", or "^[[0m" as some logs write it).
const squash = (s) => String(s ?? "").replace(/(?:\x1b|\^\[)\[[0-9;?]*[A-Za-z]/g, "").replace(/\s+/g, " ");

// The snippet as three runs around its first match: { before, match, after }. `lead` caps the
// text kept before the match (in characters, not UTF-16 units) so the match stays in view.
export function snippetParts(hit, lead = 42) {
  const s = String(hit?.snippet ?? "");
  const m = Array.isArray(hit?.matches) ? hit.matches.find((x) => x?.text) : null;
  let at = -1;
  let len = 0;
  if (m) {
    const withBefore = s.indexOf(String(m.before ?? "") + m.text);
    if (m.before && withBefore >= 0) at = withBefore + m.before.length;
    else at = s.indexOf(m.text);
    if (at < 0) at = s.toLowerCase().indexOf(m.text.toLowerCase());
    len = m.text.length;
  }
  if (at < 0) return { before: "", match: "", after: squash(s).trim() };
  let before = squash(s.slice(0, at)).trimStart();
  const chars = Array.from(before);
  if (chars.length > lead) before = "…" + chars.slice(chars.length - lead).join("").trimStart();
  return { before, match: squash(s.slice(at, at + len)), after: squash(s.slice(at + len)).trimEnd() };
}

// "now", "5m", "3h", "2d", "3w", then "17 Oct" (and the year when it isn't this one).
export function relativeAge(ts, now = Date.now()) {
  const t = typeof ts === "number" ? ts : Date.parse(ts ?? "");
  if (!Number.isFinite(t)) return "";
  const min = Math.floor((now - t) / 60000);
  if (min < 1) return "now";
  if (min < 60) return `${min}m`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h}h`;
  const d = Math.floor(h / 24);
  if (d < 14) return `${d}d`;
  if (d < 56) return `${Math.floor(d / 7)}w`;
  const date = new Date(t);
  const month = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][date.getMonth()];
  return date.getFullYear() === new Date(now).getFullYear() ? `${date.getDate()} ${month}` : `${date.getDate()} ${month} ${date.getFullYear()}`;
}

// The last folder of a path, for a compact label ("~" for a home folder).
export function folderName(path, home = null) {
  if (!path) return "";
  const p = String(path).replace(/\/+$/, "");
  if (home && p === String(home).replace(/\/+$/, "")) return "~";
  if (/^\/(Users|home)\/[^/]+$/.test(p)) return "~";
  return p.split("/").pop() || p;
}

// How to resume a session in a new Herdr tab: { folder, argv } or null. Built from each CLI's
// own resume flag (checked with --help on both machines), so it works for sessions on
// machines where memex's sessions row carries no resume_cmd. `row` is the session's
// `memex sessions` row (cwd, resume_cwd, profile, source_path, resume_cmd) or null.
export function resumeLaunch(source, sessionId, row = null) {
  if (!sessionId) return null;
  const folder = row?.resume_cwd || row?.cwd || null;
  if (source === "claude") {
    // Like memex: resume by id in the recorded workspace, by transcript path when it's gone.
    const moved = row?.cwd && row?.resume_cwd && row.resume_cwd !== row.cwd && row?.source_path;
    const target = moved ? row.source_path : sessionId;
    const projects = String(row?.source_path ?? "").indexOf("/projects/");
    const profile = row?.profile;
    const env = profile && profile !== ".claude" && profile !== "claude" && projects > 0
      ? [`CLAUDE_CONFIG_DIR=${row.source_path.slice(0, projects)}`]
      : ["-u", "CLAUDE_CONFIG_DIR"];
    return { folder, argv: ["env", ...env, "claude", "--resume", target] };
  }
  // Herdr starts Codex with --no-daemon; `codex resume` takes it too.
  if (source === "codex") return { folder, argv: ["codex", "resume", "--no-daemon", sessionId] };
  if (source === "antigravity") return { folder, argv: ["agy", "--conversation", sessionId] };
  if (row?.resume_cmd) return { folder, argv: ["/bin/sh", "-c", row.resume_cmd] };
  return null;
}

// memex keeps no folder for Antigravity conversations, and without one they would reopen in the
// home folder. agy's own history has it: argv = conversation ids, prints { id: { cwd, title } }.
export const AGY_FOLDERS_PY = String.raw`
import json, os, sys, urllib.parse
want, out = set(sys.argv[1:]), {}
base = os.path.expanduser("~/.gemini/antigravity-cli")
try:
    meta = json.load(open(base + "/cache/conversation_metadata.json")).get("conversations", {})
except Exception:
    meta = {}
for i in want:
    s = (meta.get(i) or {}).get("summary") or {}
    uri = (s.get("WorkspaceURIs") or [""])[0]
    out[i] = {"cwd": urllib.parse.unquote(uri[7:]) if uri.startswith("file:///") else None, "title": s.get("Title") or None}
try:
    for line in open(base + "/history.jsonl", errors="replace"):
        if not any(i in line for i in want): continue
        try: d = json.loads(line)
        except Exception: continue
        if d.get("conversationId") in want and d.get("workspace"): out[d["conversationId"]]["cwd"] = d["workspace"]
except OSError:
    pass
for v in out.values():
    if v["cwd"] and not os.path.isdir(v["cwd"]): v["cwd"] = None
print(json.dumps(out))
`;

export const machineOfAddress = (address) => (String(address ?? "").includes("/") ? String(address).split("/")[0] : null);

function appMatches(source, agent) {
  const apps = SOURCES[source]?.apps ?? [source];
  const app = String(agent?.app ?? "").toLowerCase();
  const key = String(agent?.program?.key ?? "").toLowerCase();
  return apps.some((a) => app === a || key === a || app.startsWith(a));
}

// Agents of this conversation's app on its machine: the only terminals that can be running it.
export function candidateAgents({ herdrMachine, source }, agents) {
  return agents.filter((a) => machineOfAddress(a.address) === (herdrMachine ?? null) && appMatches(source, a));
}

// Conversations open right now on a machine, as JSON: [{ source, session_id, pids }], where pids
// is the agent's process and its ancestors (one of them is its Herdr terminal's). Read-only:
//   Claude Code  ~/.claude/sessions/<pid>.json (pid and sessionId only)
//   Codex        the rollout-…-<id>.jsonl it holds open (its shared app-server is left out)
//   Antigravity  the presence/<id>.lock it holds open
// memex's cwd can't tell: it follows the conversation's last folder, not where it was started.
export const RUNNING_PY = String.raw`
import glob, json, os, re, subprocess, sys
parent, args = {}, {}
for line in subprocess.run(["ps", "-axo", "pid=,ppid=,command="], capture_output=True, text=True, errors="replace").stdout.splitlines():
    p = line.split(None, 2)
    if len(p) == 3:
        parent[int(p[0])], args[int(p[0])] = int(p[1]), p[2]
if not parent:
    sys.exit(1)
found = []
def add(source, session, pid):
    chain, at = [], pid
    while at and at > 1 and at not in chain:
        chain.append(at)
        at = parent.get(at)
    found.append({"source": source, "session_id": session, "pids": chain})
for path in glob.glob(os.path.expanduser("~/.claude/sessions/*.json")):
    try:
        with open(path) as f:
            d = json.load(f)
        if "claude" in args.get(int(d["pid"]), ""):
            add("claude", d["sessionId"], int(d["pid"]))
    except (OSError, ValueError, KeyError, TypeError):
        pass
OPEN = [("codex", re.compile(r"/rollout-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-([0-9a-f-]{36})\.jsonl")),
        ("antigravity", re.compile(r"/antigravity-cli/presence/([0-9a-f-]{36})\.lock"))]
def note(pid, path):
    for source, pattern in OPEN:
        m = pattern.search(path)
        if m:
            add(source, m.group(1), pid)
pids = [p for p, a in args.items() if re.search(r"(^|[/\s])(codex|agy)(\s|$)", a) and "app-server" not in a]
if os.path.isdir("/proc/self/fd"):
    for pid in pids:
        try:
            for fd in os.listdir("/proc/%d/fd" % pid):
                try:
                    note(pid, os.readlink("/proc/%d/fd/%s" % (pid, fd)))
                except OSError:
                    pass
        except OSError:
            pass
elif pids:
    out = subprocess.run(["/usr/sbin/lsof", "-nP", "-p", ",".join(map(str, pids)), "-Fpn"], capture_output=True, text=True, errors="replace").stdout
    pid = None
    for line in out.splitlines():
        if line[:1] == "p":
            pid = int(line[1:])
        elif line[:1] == "n" and pid:
            note(pid, line[1:])
print(json.dumps(found))
`;

// The agent showing a conversation: `running` from RUNNING_PY, `terminals` [{ agent, pid }].
// { agent } when it's in a Herdr terminal, { elsewhere: true } when it's open outside Herdr, null
// when it isn't open.
export function matchRunning(sessionId, running, terminals) {
  const open = running.filter((r) => r.session_id === sessionId);
  if (!open.length) return null;
  for (const r of open) {
    const t = terminals.find((x) => x.pid && r.pids.includes(x.pid));
    if (t) return { agent: t.agent };
  }
  return { elsewhere: true };
}
