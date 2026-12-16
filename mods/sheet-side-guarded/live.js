// What an agent is up to, read off the bottom of its screen: the program's own status line
// (model, effort, context, usage, /goal, background shells and agents) and its spinner or
// running tool. Works for Claude Code (with the claude-hud status line), Codex and anything
// that prints similar text; fields it can't find stay null.
import { terminalRows, hc } from "herdr";

const EFFORTS = "minimal|low|medium|high|xhigh|max";
const SPINNER = /^[✻✳✢✶✽✺❋✱*·•⏺]\s+([A-Z][\p{L} ]{2,24}?…)/u;

export function parseStatus(lines) {
  const s = { model: null, effort: null, ctx: null, usage: null, resets: null, goal: null, shells: 0, agents: 0, tasks: 0, activity: null, tool: null, question: null, stopped: null, working: false };
  let rows = 0, hud = 0;
  for (const raw of lines) {
    const line = raw.replace(/\s+$/, "");
    if (!line.trim()) continue;
    let m;
    // claude-hud: "[Opus 5.5 ◔ medium] | folder git:(main*)", or "[Fable 5.2 ◑ ultracode(high)] | …"
    if (!s.model && (m = line.match(new RegExp(`\\[((?:Opus|Sonnet|Haiku|Fable|Claude)[^\\]◔◑◕●○◐◓◒|]*?)\\s*[◔◑◕●○◐◓◒]?\\s*(${EFFORTS}|ultracode(?:\\((?:${EFFORTS})\\))?)?\\]`)))) {
      s.model = m[1].trim(); s.effort = m[2] ?? null;
    }
    // Antigravity: "auto · Gemini 4 Neon · medium · 1 task(s) · /tasks"
    if (!s.model && (m = line.match(new RegExp(`(?:^|\\s)[\\w-]+ · ((?:Gemini|Claude|GPT)[\\w .-]*?)(?: · (${EFFORTS}))?(?= ·|\\s*$)`)))) {
      s.model = m[1].trim(); s.effort = m[2] ?? null;
    }
    if ((m = line.match(/ · (\d+) task\(s\)/))) s.tasks = +m[1];
    // Codex: "gpt-5.5 high · 74% context left · ~/dev/x", or
    // "GPT-6.3-Astra default · ~/dev/x · Context 5% used · weekly 99% left"
    if (!s.model && (m = line.match(new RegExp(`^\\s*(gpt-[\\w.-]+|o\\d[\\w.-]*)(?:\\s+(${EFFORTS}|default))?(?= · )`, "i")))) {
      s.model = m[1]; s.effort = m[2] && m[2] !== "default" ? m[2] : null;
      for (const left of line.matchAll(/ · (?:\w+ ){0,2}(\d{1,3})% left\b/g)) s.usage = Math.max(s.usage ?? 0, 100 - +left[1]);
    }
    if (s.ctx === null && (m = line.match(/Context\D{0,60}?(\d{1,3})%/))) s.ctx = +m[1];
    if (s.ctx === null && (m = line.match(/(\d{1,3})% context left/))) s.ctx = 100 - +m[1];
    if (s.ctx === null && (m = line.match(/(\d{1,3})% (?:of )?context(?: used)?\b/))) s.ctx = +m[1];
    if (s.usage === null && (m = line.match(/Usage\D{0,60}?(\d{1,3})%(?:\s*\(resets in ([^)]+)\))?/))) { s.usage = +m[1]; s.resets = m[2] ?? null; }
    if (!s.goal && (m = line.match(/\/goal active(?: \(([^)]+)\))?/))) s.goal = m[1] ?? "on";
    if (/⏵⏵|⏸|mode on|\? for shortcuts/.test(line) && (m = line.match(/· (\d+) shells?\b/))) s.shells = +m[1];
    // Its own background agents only. "← 3 agents" in Claude Code is a link to every session on
    // the machine, so it says nothing about this one.
    if ((m = line.match(/(\d+) (?:background|local) agents?\b/))) s.agents = Math.max(s.agents, +m[1]);
    if (/^\s*◯\s+\S.*\d+[hms]\b.*\btokens\b/.test(line)) rows++;
    if (/^\s*◐\s+[\w:-]+\s+\[[^\]]+\]:/.test(line)) hud++;
    // claude-hud running work: "◐ general-purpose [model]: Investigate … (6m 18s)" or "◐ SendMessage | ✓ Bash ×4"
    if (!s.tool && (m = line.match(/^\s*◐\s+([^|]+?)(?:\s+\||$)/))) {
      const what = m[1].replace(/\s*\[[^\]]*\]:?/, ":").replace(/\s*\(\d+[hms][^)]*\)\s*$/, "").trim();
      s.tool = what.includes(":") ? what.split(":").slice(1).join(":").trim() || what : what;
    }
    if ((m = line.trim().match(SPINNER))) {
      s.activity = m[1];
      if (/esc to interrupt|\(\d+s|tokens/.test(line)) s.working = true;
    }
    if (/^\s*•\s*Working\b/.test(line)) { s.activity = "Working…"; s.working = true; }
  }
  s.agents = Math.max(s.agents, rows, hud);
  s.question = openQuestion(lines);
  s.stopped = stoppedBy(lines);
  return s;
}

// Why an agent stopped without finishing, when the last thing on its screen is the program's own
// error line (real texts of Claude Code and Codex). Something said or typed after it clears it.
const STOPS = [
  [/went to sleep|computer was asleep/i, "the Mac slept"],
  [/^You've hit your .{2,24}\blimit\b/i, "quota used up"],
  [/run \/login|Login expired|Login reached its time limit|OAuth (?:access )?token has expired/i, "sign in again"],
  [/account is on hold/i, "account on hold"],
  [/Can't reach the API|Connection (?:error|lost|closed)|stream (?:disconnected|error)|timed? ?out|ENOTFOUND|ECONN/i, "no connection"],
  [/^API Error\b/, "an error"],
];
const ERROR_LINE = /^\s*(?:[⎿●⏺•■✗⚠!]\s*)*((?:API Error\b|You've hit your |Login expired|Login reached|Please run \/login|Your account is on hold|stream (?:disconnected|error)|Connection error).*)/;
export function stoppedBy(lines) {
  const at = lines.findLastIndex(l => ERROR_LINE.test(l));
  if (at < 0) return null;
  const box = lines.findLastIndex(l => /^\s*[>❯›](\s|$)/.test(l));   // the input box: a hint or a draft, not something sent
  if (lines.some((l, i) => i > at && (/^\s*[●⏺•]\s+\S/.test(l) || i !== box && /^\s*[>❯›]\s+\S/.test(l) || SPINNER.test(l.trim())))) return null;
  const text = lines[at].match(ERROR_LINE)[1];
  return STOPS.find(([re]) => re.test(text))?.[1] ?? "an error";
}

// The question an agent is waiting on: the paragraph above its numbered choices, when the screen
// ends with a "↑/↓ to navigate · enter to select" style footer. Long ones keep their last sentence,
// which is the actual question, led by the header the agent gave it ("Ask · Merge #600").
const CJK = /[\u3000-\u9fff\uff00-\uffef]/;
function openQuestion(lines) {
  const text = lines.map(l => l.replace(/^[\s│┃]+/, "").replace(/[\s│┃]+$/, ""));
  const end = text.findLastIndex(l => /\b(enter|tab|esc)\b.*\b(select|submit|confirm|cancel|back)\b/i.test(l));
  if (end < 0) return null;
  const first = text.findLastIndex((l, i) => i < end && /^(?:[❯›>]\s*)?1\.\s/.test(l));
  let i = first - 1;
  while (i >= 0 && !text[i]) i--;
  const part = [];
  for (; i >= 0 && /\p{L}/u.test(text[i]); i--) part.unshift(text[i]);
  if (!part.length) return null;
  while (i >= 0 && !text[i]) i--;
  const header = text[i]?.match(/^Ask · (.+)/)?.[1] ?? null;
  const whole = part.reduce((all, l) => all + (CJK.test(all.at(-1)) && CJK.test(l[0]) ? "" : " ") + l)
    .replace(/^Question \d+\/\d+(?: \([^)]*\))?:?\s*/, "");
  const last = whole.length > 90 ? whole.split(/(?<=[.!?])\s+|(?<=[。！？])/).at(-1) : whole;
  return header ? `${header}: ${last}` : last || null;
}

// While a question or a menu covers the status line, the last one read still holds.
const STATUS_LINE = ["model", "effort", "ctx", "usage", "resets", "goal", "shells", "agents", "tasks"];
const carry = (next, last) => {
  if (last && !next.model && last.program === next.program) for (const k of STATUS_LINE) next[k] = last[k];
  return next;
};

const textOf = row => row.cells.map(c => c.text || " ").join("");

// Keeps one parsed status per agent, refreshed on a timer while the window is visible.
export class LiveStatus {
  constructor() { this.by = new Map(); this.slow = new Map(); }

  keep(address, program, lines) {
    this.by.set(address, carry({ ...parseStatus(lines), program }, this.by.get(address)));
  }

  read(address, program, now) {
    // Attached views read for free; others (remote agents not shown here) go through hc, less often.
    const head = terminalRows(address, 0, 1);
    if (head) {
      const from = Math.max(0, head.total - 24);
      const rows = terminalRows(address, from, head.total - from);
      if (rows) this.keep(address, program, rows.rows.map(textOf));
      return null;
    }
    if (now - (this.slow.get(address) ?? 0) < 15000) return null;
    this.slow.set(address, now);
    return hc(["read", address, "--lines", "24"]).then(r => {
      if (r.code === 0) this.keep(address, program, r.stdout.split("\n"));
    }, () => {});
  }

  refresh(list) {
    const now = Date.now();
    const pending = [];
    for (const a of list) {
      try { const p = this.read(a.address, a.program?.name ?? null, now); if (p) pending.push(p); } catch {}
    }
    for (const address of this.by.keys()) if (!list.some(a => a.address === address)) this.by.delete(address);
    return Promise.all(pending);
  }

  get(address) { return this.by.get(address) ?? null; }
}
