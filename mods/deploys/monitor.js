// What the Deploys window watches besides deploys. Read-only, and nothing here holds a password:
// public addresses, the person's own `gh` login and `ssh` keys.
import { exec } from "herdr";
import { OWNER } from "./projects.js";
import { gh } from "./github.js";

// ---- sites: does the address answer, how fast, and how long its certificate lasts ----
export async function site(url) {
  const r = await exec("curl", ["-s", "-L", "-o", "/dev/null", "-m", "15", "-w", "%{http_code} %{time_total}", url], { timeout: 20000 }).catch(() => null);
  const [code, sec] = (r?.stdout ?? "").trim().split(" ");
  return { ok: /^[23]\d\d$/.test(code ?? ""), code: Number(code) || 0, ms: Math.round(Number(sec) * 1000) || 0 };
}
export async function certificate(url) {
  const host = url.split("/")[2];
  const r = await exec("sh", ["-c", 'openssl s_client -connect "$1:443" -servername "$1" </dev/null 2>/dev/null | openssl x509 -noout -enddate', "sh", host], { timeout: 20000 }).catch(() => null);
  const end = Date.parse((r?.stdout ?? "").trim().replace("notAfter=", ""));
  return Number.isFinite(end) ? end : null;
}

// ---- app stores: the "Store watch" workflow prints one line per store; its log is read, the keys stay on the runner ----
// "ios: 1.2.0 IN_REVIEW -> other", "android: 1.1.0 (42) APPROVED_NOT_PUBLISHED -> approved"
export function parseStores(log) {
  const out = {};
  for (const m of log.matchAll(/\b(ios|android): (\S.*?) ([A-Z][A-Z_]+) -> (approved|rejected|live|other)\s*$/gm)) out[m[1]] = { version: m[2], state: m[3], kind: m[4] };
  return out;
}
export const storeLog = async (p, run) => parseStores(await gh(["run", "view", String(run.id), "-R", `${OWNER}/${p.repo}`, "--log"], 60000));

// What everyone can download from the App Store now, with its rating (Apple's public lookup).
export async function liveIos(bundle) {
  const r = await exec("curl", ["-s", "-m", "15", `https://itunes.apple.com/lookup?bundleId=${bundle}`], { timeout: 20000 });
  const a = JSON.parse(r.stdout).results?.[0];
  return a ? { version: a.version, since: a.currentVersionReleaseDate, rating: a.userRatingCount ? a.averageUserRating : null, count: a.userRatingCount ?? 0 } : null;
}

// ---- machines ----
const LOOK = `echo "load $(cut -d' ' -f1-3 /proc/loadavg)"; echo "cores $(nproc)"; free -m | awk '/^Mem:/{print "mem",$2,$7}'; df -P / | awk 'NR==2{sub("%","",$5); print "disk",$5,$4}'
command -v nvidia-smi >/dev/null && nvidia-smi --query-gpu=memory.used,memory.total,utilization.gpu --format=csv,noheader,nounits | head -1 | tr -d , | sed 's/^/gpu /'; exit 0`;
export async function machine(host) {
  const r = await exec("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=8", host, LOOK], { timeout: 25000 }).catch(() => null);
  if (!r || r.code !== 0) return { error: true };
  const v = Object.fromEntries(r.stdout.trim().split("\n").map((l) => l.trim().split(/\s+/)).map(([k, ...n]) => [k, n.map(Number)]));
  if (!v.load || !v.cores || !v.mem || !v.disk) return { error: true };
  return {
    load: v.load[1], cores: v.cores[0], mem: Math.round((1 - v.mem[1] / v.mem[0]) * 100), memGb: Math.round(v.mem[0] / 1024),
    disk: v.disk[0], freeGb: Math.round(v.disk[1] / 1048576), gpu: v.gpu ? { mem: Math.round((v.gpu[0] / v.gpu[1]) * 100), busy: v.gpu[2] } : null,
  };
}
// The machines that build. If one is offline, releases that need it wait for ever.
export async function runners(repos) {
  const all = new Map();
  for (const repo of repos) {
    for (const r of JSON.parse(await gh(["api", `repos/${OWNER}/${repo}/actions/runners`, "-q", "[.runners[]|{name,status,busy}]"]))) {
      const was = all.get(r.name);
      all.set(r.name, { name: r.name, repo, online: r.status === "online" || was?.online === true, busy: r.busy || was?.busy === true });
    }
  }
  return [...all.values()];
}

// ---- jobs that run by themselves: the newest run of each, kept when it failed ----
// `known`: the list from last time, so GitHub is asked only once about each failed run.
export async function failingJobs(repo, known = []) {
  const jq = "[.workflow_runs[]|select(.status==\"completed\")|{name,ok:(.conclusion!=\"failure\" and .conclusion!=\"timed_out\"),at:.created_at,url:.html_url,id,flow:.workflow_id}]";
  const runs = JSON.parse(await gh(["api", `repos/${OWNER}/${repo}/actions/runs?event=schedule&per_page=100`, "-q", jq]));
  const newest = new Map();
  for (const r of runs) if (!newest.has(r.name)) newest.set(r.name, { ...r, repo, fails: 0, open: true });
  for (const r of runs) { const n = newest.get(r.name); if (n.open) { if (r.ok) n.open = false; else n.fails++; } }
  // One that hasn't run for a month was switched off.
  let bad = [...newest.values()].filter((r) => !r.ok && Date.now() - Date.parse(r.at) < 30 * 86400000).map(({ open, ...r }) => r);
  if (!bad.length) return bad;
  // One that somebody switched off keeps its last failed run; it isn't a problem any more.
  const on = await activeFlows(repo);
  bad = bad.filter((r) => on.has(r.flow));
  for (const r of bad) r.unpaid = known.find((k) => k.id === r.id)?.unpaid ?? (await fate(repo, r.id).then((f) => f === "refused", () => undefined));
  return bad;
}
// What happened to a run: "refused" (GitHub wouldn't start it: a payment failed or the spending limit is used up, so it
// "fails" at once, with no steps and no log, and only a note on the job says why), "own" (it ran on the person's own
// machines) or "github" (it ran on GitHub's).
async function fate(repo, run) {
  const jobs = JSON.parse(await gh(["api", `repos/${OWNER}/${repo}/actions/runs/${run}/jobs?per_page=50`, "-q", "[.jobs[]|{id,bad:(.conclusion==\"failure\"),steps:((.steps//[])|length),own:((.labels//[])|index(\"self-hosted\")!=null)}]"]));
  const job = jobs.find((j) => j.bad && j.steps === 0);
  if (job && /payments? have failed|spending limit|billing/i.test(await gh(["api", `repos/${OWNER}/${repo}/check-runs/${job.id}/annotations`, "-q", "[.[].message]|join(\" \")"]))) return "refused";
  return jobs.some((j) => !j.own && j.steps > 0) ? "github" : "own";
}
const activeFlows = async (repo) => new Set(JSON.parse(await gh(["api", `repos/${OWNER}/${repo}/actions/workflows?per_page=100`, "-q", "[.workflows[]|select(.state==\"active\")|.id]"])));
// Is GitHub refusing jobs right now, in any of these repositories (the bill is one for all of them)? Looks at the newest
// failed run of every workflow that is on, then at the newest run of those that were refused. One that started on GitHub's
// machines after the last refusal ends it; a workflow that moved to the person's own machines doesn't count either way.
// `seen`: run id -> its fate, so each run is asked about once. Returns { seen, stuck: null or the newest refused run }.
export async function billing(repos, seen = {}) {
  const next = {}, refused = [];
  let paid = 0;
  for (const repo of repos) {
    const jq = "[.workflow_runs[]|select(.status==\"completed\")|{id,name,flow:.workflow_id,ok:(.conclusion!=\"failure\"),skip:(.conclusion==\"skipped\" or .conclusion==\"cancelled\"),at:.created_at,url:.html_url}]";
    const runs = JSON.parse(await gh(["api", `repos/${OWNER}/${repo}/actions/runs?per_page=60`, "-q", jq])).filter((r) => !r.skip && Date.now() - Date.parse(r.at) < 10 * 86400000);
    if (!runs.some((r) => !r.ok)) continue;
    const on = await activeFlows(repo), ask = async (r) => (next[r.id] ??= typeof seen[r.id] === "string" ? seen[r.id] : await fate(repo, r.id));
    for (const flow of new Set(runs.filter((r) => !r.ok && on.has(r.flow)).map((r) => r.flow))) {
      const mine = runs.filter((r) => r.flow === flow);   // newest first
      if ((await ask(mine.find((r) => !r.ok))) !== "refused") continue;
      const now = await ask(mine[0]);
      if (now === "refused") refused.push({ ...mine[0], repo });
      else if (now === "github") paid = Math.max(paid, Date.parse(mine[0].at));
    }
  }
  const last = refused.sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];
  return { seen: next, stuck: last && Date.parse(last.at) > paid ? { id: last.id, name: last.name, repo: last.repo, at: last.at, url: last.url } : null };
}
