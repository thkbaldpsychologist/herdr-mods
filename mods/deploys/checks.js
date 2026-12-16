// "Scheduled checks" on the Running page: what agents promised to look at again later (Claude Code's
// CronCreate and /loop, Antigravity's schedule tool, the Codex app's automations). They live inside their
// chat (Codex's in its app): when it closes they stop without a word, and while it works they wait. Read
// from what each agent saves, so a check that died with its chat is still listed.
import { div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { agents, closeOverlay, exec, focused, notify, run, setShared, shared, spaces, terminals } from "herdr";
import { redact } from "./redact.js";
import { CHECKS } from "./scan.js";

const HIDDEN = "deploys.checksHidden";   // ["<session>:<id>"] the person doesn't want to see any more
const APPS = { claude: ["Claude Code", "Claude"], antigravity: ["Antigravity", "Antigravity"], codex: ["Codex", "Codex"] };
const pad = (n) => String(n).padStart(2, "0");
// "20:47", "tomorrow 08:47", "16 Dec 10:13"
export function clock(sec, now = Date.now()) {
  const d = new Date(sec * 1000), day = (x) => new Date(x).setHours(0, 0, 0, 0), diff = Math.round((day(d) - day(now)) / 86400000), at = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return diff === 0 ? at : diff === 1 ? `tomorrow ${at}` : diff === -1 ? `yesterday ${at}` : `${d.getDate()} ${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getMonth()]} ${at}`;
}
// The start of its instructions, without the words it was started with: "[Its name: more] …" gives what's in the brackets.
export function nameOf(what) {
  const said = redact(what).replace(/^\/loop\s+(\d+[smhd]\s+)?/, "").trim(), text = said.match(/^\[([^\]]{4,})\]/)?.[1] ?? said.replace(/^\[/, ""), stop = text.search(/[.:;!?](\s|$)|\s\(/);
  return (stop > 8 && stop < 90 ? text.slice(0, stop) : text.slice(0, 90)) || "A check";
}

export class Checks {
  constructor(running) { this.running = running; this.found = new Map(); this.busy = new Set(); this.at = new Map(); }

  // Reading the transcripts takes a few seconds of work, so: when the page opens, then every 5 minutes.
  look(cx, machine, now = false) {
    if (this.busy.has(machine) || (!now && Date.now() - (this.at.get(machine) ?? 0) < 300000)) return;
    this.busy.add(machine); this.at.set(machine, Date.now());
    cx.spawn(async (cx) => {
      const r = await exec("python3", ["-I", "-c", CHECKS], { on: machine || null, timeout: 60000 }).catch(() => null);
      if (r?.code === 0) this.found.set(machine, JSON.parse(r.stdout).checks);
      else console.log(`deploys: scheduled checks on ${machine || "this Mac"}: ${(r?.stderr ?? "no answer").trim().split("\n").at(-1)}`);
      this.busy.delete(machine);
      cx.notify();
    });
  }

  // Claude Code brings its recurring checks back when the chat is resumed. A /loop it doesn't, so that one is
  // asked for again in its own words ("<<…>>" stands for a loop without words). Antigravity cancels them all.
  reopen(machine, x) {
    this.at.delete(machine);
    if (x.app === "codex") return void exec("open", ["-b", "com.openai.codex"]).catch(() => {});
    const argv = x.app === "antigravity" ? ["agy", "--conversation", x.session, ...(x.ask ? ["-i", x.ask] : [])] : ["env", "-u", "CLAUDE_CONFIG_DIR", "claude", "--resume", x.session, ...(x.ask ? [/^<</.test(x.ask) ? "/loop" : /^\/loop\b/.test(x.ask) ? x.ask : `/loop ${x.ask}`] : [])], all = spaces(), on = (s) => (s.machine ?? "") === machine;
    const shown = all.find((s) => s.id === focused()?.space), space = shown && on(shown) ? shown : all.find(on), common = { argv, ...(x.cwd ? { folder: x.cwd } : {}) };
    closeOverlay(this.running.view.overlay);
    if (space) run("tab.new", { space: space.id, ...common }); else run("space.new", { machine, ...common });
  }

  // Its chat is open again without the check. A click never types into an agent: the person pastes the request.
  copy(cx, x, address) {
    cx.write_to_clipboard(x.ask);
    notify({ title: "Copied. Paste it in the chat", body: "It asks for the check again, in the same words.", timeout: 8000 });
    if (address) this.running.show(address);
  }

  row(t, machine, x) {
    const r = this.running, key = `check:${machine}:${x.session}:${x.id}`, isOpen = r.open?.key === key, warn = t.ansi3 ?? t.accent, loop = x.id === "wake", [app, short] = APPS[x.app] ?? APPS.claude, codex = x.app === "codex";
    const last = x.last ? `last ran ${clock(x.last)}` : "never ran";
    const address = x.term ? (machine ? `${machine}/${x.term}` : x.term) : null, a = address && agents().find((y) => y.address === address), go = a || address && terminals().some((y) => y.address === address && (y.state ?? "live") === "live") ? address : null, busy = x.busy ?? a?.status === "working";
    const on = x.pid && !x.dead, again = loop || x.dead, program = { icon: `icons/${x.app}.svg` }, chat = x.title ?? `${/^A/.test(short) ? "an" : "a"} ${short} chat`;
    const state = !on ? [loop ? `would have gone on at ${clock(x.next)}` : last, t.dim] : x.late ? [`${x.last ? "should have run again" : "hasn't run yet"}: ${busy ? "it waits until its chat is free" : "late"}`, warn] : [x.next ? `next ${clock(x.next)}` : "", t.dim];
    const note = codex ? "Runs only while the ChatGPT app is open." : on ? `Stops ${x.app === "antigravity" ? "for good " : ""}when its chat is closed.` : x.pid ? "“Start again” copies the request and goes to its chat, for you to paste." : again ? `“Start again” reopens the chat and asks for the ${loop ? "loop" : "check"} again, in the same words.` : "Reopening the chat starts it again.";
    const panel = isOpen ? r.view.panel(t, [r.facts(t, [["Task", redact(x.what)], ["Agent", app], ["When", `${x.when}${x.next && on ? `, next ${clock(x.next)}` : ""}`], ["Ends", x.most ? `by itself after ${x.most} runs (${x.runs ? `${x.runs} so far` : "none yet"})` : null], ["Last run", x.last ? clock(x.last) : loop ? null : "never"], ["Set up", clock(x.made)], ["Folder", r.folder(t, key, machine, x.cwd)], ["Note", note]])]) : null;
    const start = x.pid ? [(cx) => this.copy(cx, x, go), "Its chat is open: copies the request and goes there, for you to paste"] : [() => this.reopen(machine, x), codex ? "Opens the app, and its automations run again" : again ? `Opens the chat again and asks for the ${loop ? "loop" : "check"} in the same words` : "Opens the chat again, and the check with it"];
    return r.row(t, key, {
      press: [(cx) => r.toggle(cx, key, "details"), "Details"], ink: !on ? t.ansi1 ?? t.blocked : x.late ? warn : t.ansi2 ?? t.accent, title: x.name || nameOf(x.what), what: loop ? "loop" : x.when, panel,
      owner: codex ? { text: on ? "in the ChatGPT app" : "stopped: the ChatGPT app is closed", closed: !on, program }
        : on ? { text: chat, go, program: a?.program ?? program }
        : x.pid ? { text: `stopped when “${x.title ?? short}” was closed`, closed: true, go, program }
        : { text: `stopped: “${x.title ?? short}” is closed`, closed: true, program },
      times: [state, ...(on && x.last ? [[last, t.dim]] : [])],
      buttons: [["details", "Details", (cx) => r.toggle(cx, key, "details"), { on: isOpen }], ...(on ? [] : [["reopen", codex ? "Open ChatGPT" : again ? "Start again" : "Reopen chat", start[0], { tip: start[1] }],
        ["hide", "Hide", (cx) => { setShared(HIDDEN, [...(shared(HIDDEN) ?? []), `${x.session}:${x.id}`].slice(-200)); cx.notify(); }, { tip: "Not needed any more: take it off this list" }]])],
    });
  }

  render(t) {
    // A chat moved to another machine goes on there; what it left here isn't a stopped check.
    const alive = (x) => x.pid && !x.dead, moved = (m, x) => [...this.found].some(([other, list]) => other !== m && list.some((y) => y.pid && y.session === x.session)), hidden = new Set(shared(HIDDEN) ?? []), all = [...this.found].flatMap(([m, list]) => list.filter((x) => alive(x) || !moved(m, x) && !hidden.has(`${x.session}:${x.id}`)).map((x) => [m, x]));
    if (!all.length) return [];
    const on = all.filter(([, x]) => alive(x)).sort((a, b) => (a[1].next ?? 0) - (b[1].next ?? 0)), off = all.filter(([, x]) => !alive(x)).sort((a, b) => b[1].seen - a[1].seen);
    return [this.running.view.heading(t, "Scheduled checks", [on.length && `${on.length} on`, off.length && `${off.length} stopped`].filter(Boolean).join(", ")), ...[...on, ...off].map(([m, x]) => this.row(t, m, x))];
  }
}
