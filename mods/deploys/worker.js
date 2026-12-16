// Runs all the time in a 0 px block of the layout (props.worker): keeps shared("deploys.status") fresh
// and tells the person when a deploy ends, a site goes down, a store review ends or a machine is in
// trouble. It only reads. Deploys and sites every 60 s, what is running every 15 s, the rest less often:
// about 900 of GitHub's 5,000 calls an hour.
import { notify, setShared, shared } from "herdr";
import { JOB_REPOS, MACHINES, PROJECTS, RUNNER_REPOS } from "./projects.js";
import { between, heads, runsOf, servers, whereIs } from "./github.js";
import { Work } from "./work.js";
import { certificate, billing, failingJobs, liveIos, machine, runners, site, storeLog } from "./monitor.js";

export const STATUS = "deploys.status", POKE = "deploys.poke";
const WARNED = "deploys.warned";   // troubles already told, so a reload doesn't repeat them
const RECENT = 15 * 60000;
const OPEN = { name: "mod.open", args: { name: "deploys" } };

// Four at a time, so a slow connection isn't flooded.
async function each(list, fn) {
  const queue = [...list];
  await Promise.all([1, 2, 3, 4].map(async () => { while (queue.length) await fn(queue.shift()); }));
}
const median = (list) => (list.length ? [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)] : null);

export class Worker {
  start(cx) {
    const old = shared(STATUS);
    this.state = old?.v === 1 ? JSON.parse(JSON.stringify(old)) : { v: 1, at: 0, error: null, projects: {}, repos: {}, servers: null };
    for (const k of ["sites", "apps", "machines"]) this.state[k] ??= {};
    this.state.runners ??= []; this.state.jobs ??= [];
    this.work = new Work();
    this.due = {};             // what -> when it is next looked at
    this.warned = new Set(shared(WARNED) ?? []);
    this.fullAt = 0; this.quickAt = 0; this.fails = 0; this.busy = false;
    this.poke = shared(POKE) ?? 0;
    this.where = new Map();    // finished run id -> where it stopped
    this.diffs = new Map();    // "from..to" -> commits between
    const tick = (cx) => cx.spawn(async () => this.tick());
    cx.timer.after(800, tick);
    cx.timer.every(5000, tick);
  }

  async tick() {
    if (this.busy) return;
    const now = Date.now(), poke = shared(POKE) ?? 0;
    const full = poke !== this.poke || now - this.fullAt > 60000;
    const active = PROJECTS.filter((p) => this.running(p));
    if (!full && !(active.length && now - this.quickAt > 15000)) return;
    this.busy = true;
    this.poke = poke;
    try {
      if (full) this.state.repos = await heads();
      await each(full ? PROJECTS : active, (p) => this.project(p));
      if (full) this.fullAt = Date.now();
      this.fails = 0;
      this.state.error = null;
      this.state.at = Date.now();
    } catch (e) {
      // One miss is the network; the numbers stay up, with their age.
      if (++this.fails > 1) this.state.error = String(e?.message ?? e).slice(0, 240);
      if (full) this.fullAt = Date.now() - 40000;
    }
    this.quickAt = Date.now();
    this.publish();
    if (full) await this.work.look(this.state).catch((e) => console.log(`deploys work: ${e}`));
    if (full) await this.monitor().catch((e) => console.log(`deploys monitor: ${e}`));
    this.busy = false;
    this.publish();
  }

  publish() { setShared(STATUS, JSON.parse(JSON.stringify(this.state))); }
  // True once per period.
  isDue(what, ms) { if (Date.now() < (this.due[what] ?? 0)) return false; this.due[what] = Date.now() + ms; return true; }

  async monitor() {
    const s = this.state, live = PROJECTS.filter((p) => p.url), apps = PROJECTS.filter((p) => p.watch);
    const looks = [];
    looks.push(Promise.all(live.map(async (p) => [p, await site(p.url)])).then((all) => {
      // Nothing answers and GitHub doesn't either: it's this Mac's connection, not the sites.
      if (s.error && all.every(([, r]) => !r.ok)) return;
      for (const [p, r] of all) {
        const was = s.sites[p.id] ?? {};
        const fails = r.ok ? 0 : (was.fails ?? 0) + 1;
        s.sites[p.id] = { ...was, ...r, fails, at: Date.now(), since: r.ok ? null : was.since ?? Date.now() };
        this.trouble(`site:${p.id}`, fails >= 2, `${p.name} is down`, `${p.where} ${r.code ? `answers with error ${r.code}` : "doesn't answer"}`, `${p.name} is back`);
      }
      this.publish();   // the rocket shouldn't wait for the slower looks
    }));
    if (this.isDue("certs", 6 * 3600000)) looks.push(each(live, async (p) => {
      const cert = await certificate(p.url);
      if (!cert) return;
      s.sites[p.id] = { ...s.sites[p.id], cert };
      this.trouble(`cert:${p.id}`, cert - Date.now() < 10 * 86400000, `${p.where}: certificate runs out in ${Math.max(0, Math.round((cert - Date.now()) / 86400000))} days`, "It should have renewed by itself.");
    }));
    looks.push(each(apps, (p) => this.app(p).catch(() => {})));
    if (this.isDue("machines", 120000)) looks.push(each(MACHINES, async (m) => {
      const r = await machine(m.host), was = s.machines[m.host] ?? {};
      const fails = r.error ? (was.fails ?? 0) + 1 : 0;
      s.machines[m.host] = r.error ? { ...was, fails, error: fails > 1 } : { ...r, fails, at: Date.now() };
      if (!s.error) this.trouble(`machine:${m.host}`, fails > 2, `${m.name} can't be reached`, m.about, `${m.name} is back`);
      if (!r.error) this.trouble(`disk:${m.host}`, r.disk >= 90, `${m.name}: disk ${r.disk}% full`, `${r.freeGb} GB left`);
    }));
    if (this.isDue("runners", 300000)) looks.push(runners(RUNNER_REPOS).then((list) => {
      s.runners = list;
      for (const r of list) this.trouble(`runner:${r.name}`, !r.online, `Build machine ${r.name} is offline`, "Releases that need it will wait until it's back.", `Build machine ${r.name} is back`);
    }));
    if (this.isDue("jobs", 600000)) {
      looks.push(Promise.all(JOB_REPOS.map((repo) => failingJobs(repo, s.jobs))).then((all) => { s.jobs = all.flat(); }));
      looks.push(billing(JOB_REPOS, s.billing?.seen).then((r) => {
        s.billing = r;
        this.trouble("unpaid", Boolean(r.stuck), "GitHub doesn't start some jobs", "A payment failed, or the spending limit is used up. Deploys and releases still work.", "GitHub starts all jobs again");
      }));
    }
    if (this.isDue("coolify", 120000)) looks.push(servers().catch(() => ({ error: true })).then((r) => { s.servers = r; }));
    await Promise.all(looks.map((l) => l.catch(() => {})));
  }

  // One toast when a trouble starts and, with `over`, one when it ends.
  trouble(key, is, title, body, over = null) {
    if (is === this.warned.has(key)) return;
    if (is) { this.warned.add(key); notify({ title, body, level: "error", timeout: 20000, action: OPEN }); }
    else { this.warned.delete(key); if (over) notify({ title: over, level: "success", timeout: 8000, action: OPEN }); }
    setShared(WARNED, [...this.warned]);
  }

  // Where each store is with the app: read from the newest "Store watch" run.
  async app(p) {
    const s = this.state, a = (s.apps[p.id] ??= {});
    const runs = await runsOf(p, p.watch, 5);
    a.checking = runs.some((r) => r.status !== "completed");
    const run = runs.find((r) => r.conclusion === "success");
    if (run && run.id !== a.run) {
      const now = await storeLog(p, run);
      for (const store of ["ios", "android"]) {
        const was = a[store], is = now[store];
        if (!is) continue;
        a[store] = is;
        if (!was || (was.kind === is.kind && was.version === is.version)) continue;
        const name = store === "ios" ? "the App Store" : "Google Play";
        if (is.kind === "approved") notify({ title: `${p.name} ${is.version} passed review`, body: `Ready to release on ${name}. Click to open Deploys.`, level: "success", timeout: 30000, action: OPEN });
        if (is.kind === "rejected") notify({ title: `${p.name} ${is.version} was rejected by ${name}`, level: "error", timeout: 30000, action: OPEN });
        if (is.kind === "live") notify({ title: `${p.name} ${is.version} is live on ${name}`, level: "success", timeout: 10000, action: OPEN });
      }
      a.run = run.id;
      a.at = Date.parse(run.end);
    }
    const pub = (await runsOf(p, p.publish, 1))[0] ?? null;
    if (pub?.status === "completed" && a.publish?.id === pub.id && a.publish.status !== "completed") {
      if (pub.conclusion === "success") notify({ title: `${p.name} ${a.ios?.version ?? ""} is released`, body: "It shows up on the App Store within minutes.", level: "success", timeout: 12000, action: OPEN });
      else notify({ title: `Releasing ${p.name} didn't work`, body: "Nothing went out. Click to see why.", level: "error", timeout: 30000, action: OPEN });
    }
    a.publish = pub && Date.now() - Date.parse(pub.at) < 86400000 ? pub : null;
    if (this.isDue(`live:${p.id}`, 600000)) a.live = await liveIos(p.bundle).catch(() => a.live ?? null);
  }

  running(p) { const r = this.state.projects[p.id]?.run; return Boolean(r) && r.status !== "completed"; }

  async project(p) {
    const before = this.state.projects[p.id] ?? null;
    const runs = (await runsOf(p)).filter((r) => r.branch === p.branch);
    const run = runs[0] ?? null, good = runs.find((r) => r.conclusion === "success") ?? null;
    const took = median(runs.filter((r) => r.conclusion === "success").slice(0, 7).map((r) => Date.parse(r.end) - Date.parse(r.at)));
    const head = this.state.repos[p.repo]?.head ?? null;
    let ahead = null;
    if (good && head) {
      if (good.sha === head.sha) ahead = { n: 0, titles: [] };
      else {
        const key = `${good.sha}..${head.sha}`;
        if (!this.diffs.has(key)) this.diffs.set(key, await between(p, good.sha, head.sha).catch(() => null));
        ahead = this.diffs.get(key);
      }
    }
    let where = null;
    if (run && (run.status !== "completed" || run.conclusion === "failure" || run.conclusion === "timed_out")) {
      where = this.where.get(run.id) ?? await whereIs(p, run).catch(() => null);
      if (run.status === "completed" && where) this.where.set(run.id, where);
    }
    this.state.projects[p.id] = { run, good, took, ahead, where };
    this.tell(p, before, run, where);
  }

  // A toast when a run ends, once, and only for one that was seen running or just ended.
  tell(p, before, run, where) {
    if (!run || run.status !== "completed" || !before) return;
    const same = before.run?.id === run.id;
    if (same && before.run.status === "completed") return;
    if (!same && Date.now() - Date.parse(run.end) > RECENT) return;
    if (run.conclusion === "success") notify({ title: `${p.name}: ${p.kind === "app" ? "release finished" : "deployed"}`, body: p.kind === "app" ? "" : run.title.slice(0, 90), level: "success", timeout: 8000, action: OPEN });
    else if (run.conclusion === "failure" || run.conclusion === "timed_out") notify({ title: `${p.name}: ${p.kind === "app" ? "release" : "deploy"} failed`, body: where ?? run.title.slice(0, 90), level: "error", timeout: 20000, action: OPEN });
  }
}
