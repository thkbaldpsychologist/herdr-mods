// GitHub through the `gh` CLI on this computer, with the person's own login. No token is read or kept here.
import { exec, home } from "herdr";
import { OWNER, PANEL, PROJECTS } from "./projects.js";

export const slug = (p) => `${OWNER}/${p.repo}`;

export async function gh(args, timeout = 30000) {
  const r = await exec("gh", args, { timeout });
  if (r.code !== 0) {
    const text = (r.stderr || r.stdout || `gh stopped with status ${r.code}`).trim();
    throw new Error(text.split("\n").filter(Boolean).slice(0, 2).join(" ").slice(0, 240));
  }
  return r.stdout;
}
export const repoUrl = (repo, path = "") => `https://github.com/${OWNER}/${repo}${path}`;
export const openLink = (url) => { exec("open", [url]).catch(() => {}); };
const api = async (path, jq) => JSON.parse(await gh(["api", path, "-q", jq]) || "null");

const RUN = "{id,status,conclusion,sha:.head_sha,branch:.head_branch,event,title:.display_title,url:.html_url,at:.run_started_at,end:.updated_at}";
export const runsOf = (p, file = p.file, n = 15) => api(`repos/${slug(p)}/actions/workflows/${file}/runs?per_page=${n}`, `[.workflow_runs[]|${RUN}]`);

// Where a run is now, or where it stopped.
export async function whereIs(p, run) {
  const jobs = await api(`repos/${slug(p)}/actions/runs/${run.id}/jobs?per_page=50`, "[.jobs[]|{name,status,conclusion,steps:[(.steps//[])[]|{name,status,conclusion}]}]");
  const job = run.status === "completed" ? jobs.find((j) => j.conclusion === "failure" || j.conclusion === "timed_out") : jobs.find((j) => j.status === "in_progress");
  if (!job) return run.status === "completed" ? null : "Waiting for a machine";
  const step = run.status === "completed" ? job.steps.find((s) => s.conclusion === "failure") : job.steps.find((s) => s.status === "in_progress");
  return step ? `${job.name}: ${step.name}` : job.name;
}

// The newest commit of each project's branch, and its open pull requests.
export async function heads() {
  const repos = [...new Map(PROJECTS.map((p) => [p.repo, p])).values()];
  if (!repos.length) return {};
  const q = repos.map((p, i) => `r${i}:repository(owner:"${OWNER}",name:"${p.repo}"){viewerDefaultMergeMethod
    ref(qualifiedName:"refs/heads/${p.branch}"){target{... on Commit{oid messageHeadline committedDate}}}
    pullRequests(states:OPEN,baseRefName:"${p.branch}",first:20,orderBy:{field:UPDATED_AT,direction:DESC}){nodes{number title url isDraft mergeable headRefOid commits(last:1){nodes{commit{statusCheckRollup{state}}}}}}}`).join("\n");
  const data = JSON.parse(await gh(["api", "graphql", "-f", `query={${q}}`])).data;
  return Object.fromEntries(repos.map((p, i) => {
    const r = data[`r${i}`], c = r.ref?.target;
    return [p.repo, {
      head: c ? { sha: c.oid, title: c.messageHeadline, at: c.committedDate } : null,
      merge: r.viewerDefaultMergeMethod.toLowerCase(),
      prs: r.pullRequests.nodes.filter((x) => !x.isDraft).map((x) => ({ number: x.number, title: x.title, url: x.url, sha: x.headRefOid, mergeable: x.mergeable, checks: x.commits.nodes[0]?.commit.statusCheckRollup?.state ?? null })),
    }];
  }));
}

export const headSha = async (p) => (await gh(["api", `repos/${slug(p)}/commits/${p.branch}`, "-q", ".sha"])).trim();
// Commits on the branch that the last deploy didn't have, newest first.
export const between = (p, from, to) => api(`repos/${slug(p)}/compare/${from}...${to}?per_page=100`, '{n:.ahead_by,status,titles:[.commits[-30:]|reverse|.[]|.commit.message|split("\\n")[0]],shas:[.commits[-30:]|reverse|.[]|.sha]}');
export const workflowFile = (p) => gh(["api", "-H", "Accept: application/vnd.github.raw+json", `repos/${slug(p)}/contents/.github/workflows/${p.file}?ref=${p.branch}`]);

// ---- These three change something outside this computer. Only main.js's confirm buttons call them. ----
export const startRun = (p, file, inputs) => gh(["workflow", "run", file, "-R", slug(p), "--ref", p.branch, ...Object.entries(inputs).flatMap(([k, v]) => ["-f", `${k}=${v}`])]);
export const mergePr = (p, pr, how) => gh(["pr", "merge", String(pr.number), "-R", slug(p), `--${how}`, "--match-head-commit", pr.sha], 60000);

// The hosting panel's status command (PANEL in projects.js), if there is one. Services that were stopped on purpose aren't a problem.
export async function servers() {
  if (!PANEL?.command) return null;
  const r = await exec(PANEL.command[0], PANEL.command.slice(1), { timeout: 20000 });
  if (r.code !== 0) throw new Error(`${PANEL.name} can't be reached`);
  const all = JSON.parse(r.stdout);
  return { running: all.filter((s) => s.status.startsWith("running")).length, bad: all.filter((s) => /unhealthy|degraded|restarting/.test(s.status)).map((s) => s.name) };
}
