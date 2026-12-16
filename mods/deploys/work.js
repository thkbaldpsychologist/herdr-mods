// Answers "is it merged, is it live?" for each agent: which pull requests (or direct pushes) its
// conversation made, and how far they got. The sidebar shows it on the agent's row
// (shared("deploys.work").agents[address] = { text, tone, tip, url }).
import { agents, exec, hc, setShared } from "herdr";
import { OWNER, PROJECTS } from "./projects.js";
import { gh } from "./github.js";
import { titleOf } from "./names.js";
import { TRACK } from "./scan.js";

export const WORK = "deploys.work";
const KINDS = { "claude-code": "claude", claude: "claude", codex: "codex", antigravity: "agy", agy: "agy" };
const DAY = 86400000;
const machineOf = (address) => (address.includes("/") ? address.slice(0, address.lastIndexOf("/")) : "");
// Worst first: the row shows the first one that applies.
const ORDER = ["deploy failed", "PR failing", "PR conflict", "going live", "PR open", "merged", "in a build", "live"];
const TONE = { "deploy failed": "bad", "PR failing": "bad", "PR conflict": "bad", "going live": "busy", "PR open": "wait", merged: "wait", "in a build": "good", live: "good" };

export class Work {
  constructor() {
    this.pids = new Map();   // address -> { pid, at }
    this.seen = new Map();   // address -> what TRACK said last, so only new lines are read
    this.prs = new Map();    // "owner/repo#12" -> its state on GitHub
  }

  async pid(address) {
    const old = this.pids.get(address);
    if (old && Date.now() - old.at < 10 * 60000) return old;
    const f = JSON.parse((await hc(["get", address, "--json"])).stdout).foreground ?? {};
    const now = { pid: f.pid, cwd: f.cwd, at: Date.now() };
    this.pids.set(address, now);
    return now;
  }

  async look(state) {
    const all = agents().map((a) => ({ a, kind: KINDS[a.app] ?? KINDS[a.program?.key] })).filter((x) => x.kind);
    const byMachine = Map.groupBy ? Map.groupBy(all, (x) => machineOf(x.a.address)) : all.reduce((m, x) => m.set(machineOf(x.a.address), [...(m.get(machineOf(x.a.address)) ?? []), x]), new Map());
    await Promise.all([...byMachine].map(async ([machine, list]) => {
      const ask = (await Promise.all(list.map(async ({ a, kind }) => {
        const p = await this.pid(a.address).catch(() => null);
        return p?.pid ? { id: a.address, kind, pid: p.pid, cwd: p.cwd, title: titleOf(a.address), seen: this.seen.get(a.address) ?? null } : null;
      }))).filter(Boolean);
      if (!ask.length) return;
      const r = await exec("python3", ["-I", "-c", TRACK, JSON.stringify(ask)], { on: machine || null, timeout: 30000 }).catch(() => null);
      if (r?.code !== 0) return;
      for (const [id, v] of Object.entries(JSON.parse(r.stdout))) { this.seen.set(id, v); if (v.error) this.pids.delete(id); }
    }));
    const here = new Set(all.map((x) => x.a.address));
    for (const id of this.seen.keys()) if (!here.has(id)) { this.seen.delete(id); this.pids.delete(id); }
    await this.ask();
    const out = {};
    for (const [id, v] of this.seen) { const w = this.sum(v, state); if (w) out[id] = w; }
    setShared(WORK, { at: Date.now(), agents: out });
  }

  // The newest few of a conversation; older ones are history.
  recent(v) {
    return Object.entries(v.prs ?? {}).filter(([k, at]) => k.startsWith(`${OWNER}/`) && (!at || Date.now() - Date.parse(at) < 4 * DAY))
      .sort((a, b) => (Date.parse(b[1]) || 0) - (Date.parse(a[1]) || 0)).slice(0, 8);
  }

  // One GitHub call for every pull request that can still change.
  async ask() {
    const keys = [...new Set([...this.seen.values()].flatMap((v) => this.recent(v).map(([k]) => k)))].filter((k) => k.includes("#") && this.prs.get(k)?.state !== "MERGED");
    if (!keys.length) return;
    const q = keys.map((k, i) => { const [repo, n] = k.slice(OWNER.length + 1).split("#"); return `p${i}:repository(owner:"${OWNER}",name:"${repo}"){pullRequest(number:${Number(n)}){number title url state isDraft mergeable mergedAt commits(last:1){nodes{commit{statusCheckRollup{state}}}}}}`; });
    const data = JSON.parse(await gh(["api", "graphql", "-f", `query={${q.join("\n")}}`])).data;
    keys.forEach((k, i) => { const p = data[`p${i}`]?.pullRequest; if (p) this.prs.set(k, { ...p, checks: p.commits.nodes[0]?.commit.statusCheckRollup?.state ?? null }); });
  }

  // How far a change on the main branch of a repository got, since `at`.
  landed(repo, at, state) {
    const of = PROJECTS.filter((p) => p.repo === repo), p = of.find((x) => x.kind === "live") ?? of[0], s = p && state.projects?.[p.id];
    if (!s) return ["merged", ""];
    const after = (run) => run && Date.parse(run.at) >= at - 60000;
    if (after(s.good)) return p.kind === "live" ? ["live", `on ${p.where}`] : ["in a build", `${p.name} was built with it`];
    if (after(s.run) && s.run.status !== "completed") return ["going live", `${p.name} is deploying`];
    if (after(s.run) && s.run.conclusion !== "cancelled") return ["deploy failed", `${p.name} didn't deploy`];
    return ["merged", p.kind === "live" ? "not deployed yet" : "not in a build yet"];
  }

  sum(v, state) {
    const items = [];
    const pushed = new Set();   // repositories: the newest push contains the ones before it
    for (const [k, when] of this.recent(v)) {
      const [repo, mark] = k.slice(OWNER.length + 1).split(/[#@]/);
      if (k.includes("@")) {
        if (pushed.has(repo)) continue;
        pushed.add(repo);
        const at = Date.parse(when);
        if (!at) continue;
        const [text, more] = this.landed(repo, at, state);
        items.push({ text: text === "merged" ? "pushed" : text, rank: text, name: `${repo} ${mark}`, more, at, url: `https://github.com/${OWNER}/${repo}/commit/${mark}` });
        continue;
      }
      const p = this.prs.get(k);
      if (!p || p.state === "CLOSED") continue;
      const at = p.state === "MERGED" ? Date.parse(p.mergedAt) : Date.parse(when) || 0;
      const [text, more] = p.state === "MERGED" ? this.landed(repo, at, state)
        : p.checks === "FAILURE" || p.checks === "ERROR" ? ["PR failing", "its checks fail"] : p.mergeable === "CONFLICTING" ? ["PR conflict", "it doesn't merge cleanly"]
        : ["PR open", p.isDraft ? "draft" : p.checks === "PENDING" ? "checks running" : "ready to merge"];
      items.push({ text, rank: text, name: `#${p.number} ${p.title}`, more, at, url: p.url });
    }
    // What went live more than a day ago isn't news.
    const fresh = items.filter((x) => TONE[x.rank] !== "good" || Date.now() - x.at < DAY).sort((a, b) => ORDER.indexOf(a.rank) - ORDER.indexOf(b.rank) || b.at - a.at);
    if (!fresh.length) return null;
    const top = fresh[0], same = fresh.filter((x) => x.rank === top.rank).length;
    const f = v.folder, left = [f?.unpushed ? `${f.unpushed} commit${f.unpushed > 1 ? "s" : ""} not pushed` : null].filter(Boolean);
    return {
      text: top.rank === "PR open" && same > 1 ? `${same} PRs open` : top.text, tone: TONE[top.rank], url: top.url,
      tip: [...fresh.slice(0, 6).map((x) => `${x.name.length > 60 ? `${x.name.slice(0, 59)}…` : x.name}: ${x.text}${x.more ? `, ${x.more}` : ""}`), ...left, fresh.every((x) => x.rank === "live") && !left.length ? "Everything it made is live." : null].filter(Boolean).join("\n"),
    };
  }
}
