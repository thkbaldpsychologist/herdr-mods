// The part that runs all the time, in a 0 px block of the layout (see main.js). It watches for blocked
// actions on every machine, gets the advisor's view, relays agents' messages, and carries out the
// person's clicks. Nothing is ever approved without a click: carryOut() only reads store.actions,
// which only main.js's buttons fill.
import { agents, terminals, hc, exec, notify, shared, setShared, appHome, home } from "herdr";
import { store, bump } from "./store.js";
import { parsePrompt, parsePermissions, claudeInput, sameAction, screenTail } from "./screen.js";
import { redact, oneLine, clip, plain, sha, actionText } from "./text.js";
import { assess, assessmentKey, questionKey } from "./advisor.js";
import { parseQuestion, sharpen } from "./question.js";
import { answerQuestion } from "./answering.js";
import { titleOf } from "./names.js";

const KEEP = 12 * 3600000;                       // older denials drop off the list
const ADDRESS = /^(?:[\w.-]+\/)?t[0-9a-z]+$/;
const NAMES = { "claude-code": "Claude Code", codex: "Codex", antigravity: "Antigravity" };
const full = (machine, id) => machine ? `${machine}/${id}` : id;
const machineOf = address => address.includes("/") ? address.split("/")[0] : null;
export const terminalAt = address => terminals().find(t => t.address === address && (t.state ?? "live") === "live") ?? null;
export const appOf = t => t?.report?.app ?? t?.agent ?? null;

// argv: lines of denials.jsonl already read, or -1 the first time (then the last 200).
// Prints LINES <n>, DEN <json> per new denial and OUT <file> <json> per waiting message.
const POLL = `b="$HOME/.herdr-bus"; f="$b/denials.jsonl"; n="$1"; umask 077; mkdir -p "$b/outbox" "$b/sent" "$b/failed"; [ "$n" -lt 0 ] && chmod 700 "$b"
t=0; [ -f "$f" ] && t=$(($(wc -l < "$f")))
if [ "$n" -lt 0 ]; then n=$((t - 200)); [ "$n" -lt 0 ] && n=0; fi
[ "$t" -lt "$n" ] && n=0
echo "LINES $t"
[ "$t" -gt "$n" ] && sed -n "$((n + 1)),$t{s/^/DEN /;p;}" "$f"
for m in "$b"/outbox/*.json; do [ -f "$m" ] || continue
case "\${m##*/}" in *[!A-Za-z0-9._-]*) continue;; esac
printf 'OUT %s ' "\${m##*/}"; head -c 60000 "$m" | tr '\\n\\r' '  '; echo; done
exit 0`;
// argv: file, folder (sent | failed), why. Files keep their name; a failed one gets a note beside it.
const FILE_AWAY = `b="$HOME/.herdr-bus"; mv -f "$b/outbox/$1" "$b/$2/$1" && { [ -z "$3" ] || printf '%s\\n' "$3" > "$b/$2/$1.why"; }`;

// argv: a Claude Code pid. Prints the questions of its last AskUserQuestion call that has no answer
// yet. Claude Code doesn't always write an open question to the file, so often this prints nothing.
const ASKED = `import json,os,sys,glob
h=os.path.expanduser("~/.claude")
try:
    sid=json.load(open(f"{h}/sessions/{int(sys.argv[1])}.json"))["sessionId"]
    f=glob.glob(f"{h}/projects/*/{glob.escape(sid)}.jsonl")[0]
    fh=open(f,"rb"); fh.seek(max(0,os.path.getsize(f)-400000)); last=None
    for l in fh.read().decode("utf8","replace").split("\\n"):
        try: c=(json.loads(l).get("message") or {}).get("content")
        except Exception: continue
        for b in c if isinstance(c,list) else []:
            if b.get("type")=="tool_use" and b.get("name")=="AskUserQuestion": last=b
            if b.get("type")=="tool_result" and last and b.get("tool_use_id")==last["id"]: last=None
    if last: print(json.dumps(last["input"].get("questions") or []))
except Exception: pass`;

export class Worker {
  start(cx) {
    this.seenLines = {};       // machine ("" = here) -> lines read
    this.polling = new Set();
    this.reads = new Map();    // address -> when its screen was last read
    this.reading = new Set();
    this.delivering = new Map();
    this.jobs = [];
    this.running = 0;
    this.published = null;
    store.beat = Date.now();
    store.owner = this;        // the newest worker takes over; an older one stops
    cx.spawn(async cx => {
      await this.loadOpinions();
      await this.findMachines();
      for (let i = 0; store.owner === this; i++) {
        store.beat = Date.now();
        if (i % 60 === 59) await this.findMachines();
        for (const machine of ["", ...Object.keys(store.machines)]) this.poll(cx, machine);
        await cx.sleep(5000);
      }
    });
    cx.spawn(async cx => {
      while (store.owner === this) {
        store.beat = Date.now();
        try { this.scanPrompts(); } catch (e) { console.warn("approvals: scan", String(e)); }
        await cx.sleep(2000);
      }
    });
    cx.spawn(async cx => {
      while (store.owner === this) {
        const action = store.actions.shift();
        if (action) await this.carryOut(cx, action);
        else await cx.sleep(150);
      }
    });
  }

  async findMachines() {
    try {
      const r = await hc(["machine", "ls", "--json"]);
      const rows = (JSON.parse(r.stdout).machines ?? []).filter(m => !m.temporary);
      store.machines = Object.fromEntries(rows.map(m => [m.name, m]));
    } catch {}
  }

  // ---- new denials and waiting messages -------------------------------------------------------

  poll(cx, machine) {
    if (this.polling.has(machine)) return;
    this.polling.add(machine);
    cx.spawn(async cx => {
      try {
        const first = this.seenLines[machine] === undefined;
        const r = await exec("/bin/sh", ["-c", POLL, "sh", String(first ? -1 : this.seenLines[machine])], { on: machine || undefined, timeout: 20000 });
        if (r.code !== 0) return;
        const before = new Set(store.items.keys());
        for (const line of r.stdout.split("\n")) {
          if (line.startsWith("LINES ")) this.seenLines[machine] = +line.slice(6) || 0;
          else if (line.startsWith("DEN ")) { const item = this.denial(machine, line.slice(4)); if (item) store.items.set(item.id, item); }
          else if (line.startsWith("OUT ") && appHome() === `${home()}/.config/herdr-app`) {   // a second, test Herdr must not relay too
            const at = line.indexOf(" ", 4);
            this.deliver(cx, machine, line.slice(4, at), line.slice(at + 1));
          }
        }
        const fresh = [...store.items.values()].filter(i => i.kind === "denied" && !before.has(i.id));
        this.expire();
        const here = fresh.filter(item => store.items.has(item.id));   // not from a terminal Herdr doesn't have
        for (const item of here) this.advise(item);
        if (!first && here.length) this.toast(here);
        this.publish();
      } catch {} finally { this.polling.delete(machine); }
    });
  }

  denial(machine, line) {
    let row;
    try { row = JSON.parse(line); } catch { return null; }
    const e = row?.event;
    if (!e?.tool_name || !(Date.now() - row.ts < KEEP)) return null;
    const id = `d:${machine}:${e.tool_use_id ?? sha(line)}`;
    if (store.items.has(id) || (shared("approvals.dismissed") ?? []).includes(id)) return null;
    const address = /^t[0-9a-z]+$/.test(row.terminal ?? "") ? full(machine, row.terminal) : null;
    const command = actionText(e.tool_name, e.tool_input);
    const item = {
      id, kind: "denied", app: "claude-code", address, machine: machine || null, at: row.ts,
      tool: e.tool_name, input: e.tool_input, command, description: e.tool_input?.description ?? null,
      reason: e.reason ?? null, cwd: e.cwd ?? null,
    };
    // The same action blocked again: the new entry stands for the old one.
    for (const old of [...store.items.values()]) {
      if (old.kind !== "denied" || old.address !== address || old.tool !== item.tool || old.command !== command) continue;
      item.again = Boolean(old.retried) || old.again;
      this.drop(old.id);
    }
    if (!item.again && (this.retried ?? []).some(r => r.address === address && r.command === command && Date.now() - r.at < 600000)) item.again = true;
    return item;
  }

  toast(fresh) {
    if (store.open) return;
    const [item] = fresh;
    notify({
      title: fresh.length > 1 ? `Auto mode blocked ${fresh.length} actions` : `Auto mode blocked ${item.tool}${terminalAt(item.address) ? ` in ${titleOf(item.address)}` : ""}`,
      body: clip(oneLine(redact(item.command)), 160), level: "warning", timeout: 12000,
      icon: terminalAt(item.address)?.program?.icon ?? undefined,
      action: { name: "mod.open", args: { name: "approvals" } },
    });
  }

  expire() {
    for (const item of [...store.items.values()]) {
      if (item.kind !== "denied") continue;
      const gone = item.address && (!item.machine || terminals().some(t => machineOf(t.address) === item.machine)) && terminals().length && !terminalAt(item.address);
      if (gone || Date.now() - item.at > KEEP) store.items.delete(item.id);
    }
  }

  // Off the list for good, also after a restart.
  drop(id) {
    store.items.delete(id);
    if (id.startsWith("d:")) setShared("approvals.dismissed", [...(shared("approvals.dismissed") ?? []).filter(x => x !== id), id].slice(-300));
  }

  // ---- agents waiting at a prompt -------------------------------------------------------------

  async read(address) {
    const r = await hc(["read", address]);
    if (r.code !== 0) throw new Error(oneLine(r.stderr) || "Couldn't read that terminal.");
    return r.stdout;
  }

  scanPrompts() {
    const blocked = terminals().filter(t => (t.state ?? "live") === "live" && t.status === "blocked" && NAMES[appOf(t)]);
    const live = new Set(blocked.map(t => t.address));
    let dirty = false;
    for (const item of [...store.items.values()]) if (item.kind !== "denied" && !live.has(item.address) && !item.busy && !item.answered) { store.items.delete(item.id); dirty = true; }
    for (const address of this.reads.keys()) if (!live.has(address)) this.reads.delete(address);
    if (dirty) this.publish();
    // Each on its own: one slow machine mustn't hold up the others.
    for (const t of blocked) {
      if (this.reading.has(t.address) || Date.now() - (this.reads.get(t.address) ?? 0) < 6000) continue;
      this.reading.add(t.address);
      this.reads.set(t.address, Date.now());
      this.read(t.address)
        .then(text => { const now = terminalAt(t.address); if (now?.status === "blocked" && this.prompt(now, text)) this.publish(); }, () => {})
        .finally(() => this.reading.delete(t.address));
    }
  }

  prompt(t, text) {
    const address = t.address;
    const app = appOf(t);
    const report = t.report ?? null;
    const q = report?.kind === "permission" ? null : parseQuestion(text, app);
    const p = q ? null : parsePrompt(text, report);
    const kind = q ? "question" : p ? "prompt" : "waiting";
    const command = q ? q.question : p ? p.command : report?.msg ?? "";
    const sig = q?.sig ?? p?.sig ?? sha(command);
    const id = `p:${address}:${sig}`;
    const mine = [...store.items.values()].filter(i => i.kind !== "denied" && i.address === address);
    if (mine.some(i => i.id === id || i.busy)) return false;
    // The next of several questions asked together takes the last one's place, with its answer noted.
    const before = q && mine.find(i => i.answered && i.q);
    for (const old of mine) store.items.delete(old.id);
    const item = {
      id, kind, app, address, machine: machineOf(address), at: agents().find(a => a.address === address)?.since ?? t.status_ms ?? Date.now(),
      tool: p?.tool ?? null, input: null, command, description: p?.description ?? null, question: p?.question ?? null,
      reason: p?.reason ?? null, cwd: t.foreground?.cwd ?? t.cwd ?? null,
      options: p?.options ?? [], once: p?.approve?.label ?? null, sig, q,
      trail: before && !q.review ? [...before.trail ?? [], { about: before.q.header ?? clip(oneLine(before.q.question), 60), answer: before.answered }] : [],
    };
    store.items.set(id, item);
    if (kind === "prompt") this.advise(item, text);
    if (q && app === "claude-code" && !q.review) this.exactWording(t, item);
    return true;
  }

  async exactWording(t, item) {
    const pid = t.foreground?.pid;
    if (!pid) return;
    try {
      const r = await exec("python3", ["-c", ASKED, String(pid)], { on: item.machine || undefined, timeout: 10000 });
      if (!r.stdout.trim() || store.items.get(item.id) !== item) return;
      item.q = sharpen(item.q, JSON.parse(r.stdout));
      bump();
    } catch {}
  }

  // ---- the advisor ----------------------------------------------------------------------------

  async loadOpinions() {
    try {
      const r = await exec("/bin/sh", ["-c", 'tail -n 400 "$HOME/.herdr-bus/assessments.jsonl" 2>/dev/null || true']);
      for (const line of r.stdout.split("\n")) {
        try {
          const row = JSON.parse(line);
          if (row.key && row.result) store.opinions.set(row.key, { ...store.opinions.get(row.key), [row.advisor]: { advisor: row.advisor, model: row.model, ms: row.ms, at: row.ts, result: row.result } });
        } catch {}
      }
    } catch {}
  }

  advise(item, screen = null, advisor = "claude", again = false) {
    item.key ??= item.kind === "question" ? questionKey(item) : assessmentKey(item);
    const known = store.opinions.get(item.key)?.[advisor];
    if (known && (known === "running" || known.result || !again)) return;
    store.opinions.set(item.key, { ...store.opinions.get(item.key), [advisor]: "running" });
    this.jobs.push({ item, screen, advisor });
    this.work();
    bump();
  }

  async work() {
    if (this.running >= 2) return;
    const job = this.jobs.shift();
    if (!job) return;
    this.running++;
    try {
      const { item, advisor } = job;
      let screen = job.screen;
      if (!screen && item.address) try { screen = await this.read(item.address); } catch {}
      const opinion = await assess(advisor, {
        ...item, agentName: NAMES[item.app] ?? item.app, tab: terminalAt(item.address) ? titleOf(item.address) : null,
        machineLabel: store.machines[item.machine]?.target,
      }, screen ? screenTail(screen, 30) : "");
      store.opinions.set(item.key, { ...store.opinions.get(item.key), [advisor]: opinion });
      const row = {
        ts: opinion.at, key: item.key, advisor, model: opinion.model, ms: opinion.ms, machine: item.machine ?? "this Mac", terminal: item.address,
        tool: item.tool, command: clip(redact(item.command), 500), ...(opinion.result ? { result: JSON.parse(redact(JSON.stringify(opinion.result))) } : { error: opinion.error }),
      };
      exec("/bin/sh", ["-c", 'umask 077; printf "%s\\n" "$1" >> "$HOME/.herdr-bus/assessments.jsonl"', "sh", JSON.stringify(row)]).catch(() => {});
    } catch (e) {
      store.opinions.set(job.item.key, { ...store.opinions.get(job.item.key), [job.advisor]: { advisor: job.advisor, error: String(e?.message ?? e) } });
    } finally {
      this.running--;
      this.publish();
      bump();
      this.work();
    }
  }

  // ---- what other mods see --------------------------------------------------------------------

  publish() {
    const list = [...store.items.values()].filter(i => !i.answered).sort((a, b) => a.at - b.at).map(i => ({
      id: i.id, address: i.address, kind: i.kind, app: i.app, summary: clip(oneLine(redact(`${i.q?.header ? `${i.q.header}: ` : ""}${i.command || i.question || ""}`)), 140),
      at: i.at, verdict: store.opinions.get(i.key)?.claude?.result?.verdict ?? null,
    }));
    const text = JSON.stringify(list);
    if (text !== this.published) { this.published = text; setShared("approvals.pending", list); }
    bump();
  }

  // ---- the person's clicks --------------------------------------------------------------------

  async carryOut(cx, action) {
    const item = store.items.get(action.id);
    if (!item) return;
    if (action.type === "dismiss") { this.drop(item.id); this.publish(); return; }
    if (action.type === "opinion") { this.advise(item, null, action.advisor, true); return; }
    if (item.busy || item.answered) return;
    item.busy = action.type;
    item.note = null;
    bump();
    try {
      if (action.type === "retry") {
        const note = await this.retry(cx, item);
        item.retried = Date.now();
        item.note = { ok: true, text: note };
        this.retried = [...(this.retried ?? []).slice(-20), { address: item.address, command: item.command, at: Date.now() }];
        bump();
        cx.spawn(async cx => { await cx.sleep(8000); if (store.items.get(item.id) === item) { this.drop(item.id); this.publish(); } });
      } else if (action.type === "choose") {
        await this.choose(cx, item, item.options[action.index]);
        this.settled(cx, item, item.options[action.index].label);
      } else if (action.type === "answer") {
        const screen = await answerQuestion({
          read: () => this.read(item.address), press: (...keys) => this.press(item.address, ...keys), sleep: ms => cx.sleep(ms),
          blocked: () => terminalAt(item.address)?.status === "blocked",
          paste: text => this.paste(item.address, text),
        }, item, action);
        const labels = item.q.options.filter(o => action.picks.includes(o.n)).map(o => o.label);
        this.settled(cx, item, [...labels, action.text].filter(Boolean).join(", "));
        item.busy = null;
        const now = terminalAt(item.address);
        if (now?.status === "blocked") this.prompt(now, screen);
      }
    } catch (e) {
      item.note = { ok: false, text: String(e?.message ?? e) };
      item.answering = null;
      this.reads.delete(item.address);
    } finally {
      item.busy = null;
      this.publish();
    }
  }

  async press(address, ...keys) {
    const r = await hc(["keys", address, ...keys]);
    if (r.code !== 0) throw new Error(oneLine(r.stderr) || "The key didn't reach that terminal.");
  }

  // The card says what was answered for a moment, then goes.
  settled(cx, item, text) {
    item.answered = text;
    this.reads.delete(item.address);
    cx.spawn(async cx => { await cx.sleep(2500); if (store.items.get(item.id) === item) { store.items.delete(item.id); this.publish(); } });
  }

  // Types text and Enter into an open answer box. `hc send` to another machine wraps the text in an
  // <hc from="…"> tag, so there it's that machine's own hc that types it.
  async paste(address, text) {
    const machine = machineOf(address);
    const r = machine
      ? await exec("/bin/sh", ["-c", 'PATH="$HOME/.local/bin:$PATH"; unset HC_TERMINAL_ID; exec hc send --force "$1" "$2"', "sh", address.split("/")[1], text], { on: machine, timeout: 70000 })
      : await hc(["send", "--force", address, text]);
    if (r.code !== 0) throw new Error(oneLine(r.stderr) || "The text didn't reach that terminal.");
  }

  // Codex, Antigravity and Claude Code permission prompts: press the option's key, but only if the
  // prompt on screen is still exactly the one the person saw.
  async choose(cx, item, option) {
    if (!option) throw new Error("That choice isn't there. Open the agent to answer it.");
    const now = async () => parsePrompt(await this.read(item.address), terminalAt(item.address)?.report);
    if (terminalAt(item.address)?.status !== "blocked") throw new Error("It isn't waiting any more.");
    if ((await now())?.sig !== item.sig) throw new Error("The prompt on its screen changed, so nothing was pressed. Look again.");
    if (option.key) await this.press(item.address, option.key);
    else {
      // No numbers (folder trust): move the cursor, check it, then Enter.
      const to = item.options.findIndex(o => o.label === option.label);
      const from = item.options.findIndex(o => o.cursor);
      for (let i = 0; i < Math.abs(to - from); i++) await this.press(item.address, to > from ? "down" : "up");
      await cx.sleep(400);
      const p = await now();
      if (p?.sig !== item.sig || !p.options[to]?.cursor) throw new Error("The cursor didn't land on that choice, so Enter wasn't pressed. Open the agent to answer it.");
      await this.press(item.address, "enter");
    }
    for (let i = 0; i < 6; i++) {
      await cx.sleep(500);
      if (terminalAt(item.address)?.status !== "blocked" || (await now())?.sig !== item.sig) return;
    }
    throw new Error("The key was sent, but the prompt is still there. Open the agent to check.");
  }

  // Claude Code: /permissions > Recently blocked > this action's row > r > Esc. Every step is read
  // back from the screen first, and r is only pressed on a row whose full command is this one.
  async retry(cx, item) {
    const { address } = item;
    const t = address && terminalAt(address);
    if (!t) throw new Error("That agent's terminal is gone.");
    if (appOf(t) !== "claude-code") throw new Error("Claude Code isn't running in that terminal now.");
    if (t.status === "blocked") throw new Error("It's waiting at another prompt. Answer that one first.");
    const busy = t.status === "working";
    let screen = await this.read(address);
    if (parsePermissions(screen)) throw new Error("Its /permissions dialog is already open. Close it first.");
    const draft = claudeInput(screen);
    if (draft === null) throw new Error("Its prompt isn't showing (a dialog may be open). Open the agent to check.");
    const command = [..."/permissions"];
    await this.press(address, ...command);
    await cx.sleep(500);
    if (claudeInput(await this.read(address)) !== "/permissions") {
      await this.press(address, ...command.map(() => "backspace"));
      throw new Error("There's an unfinished draft in its prompt, so nothing was sent. Send or clear the draft, then try again.");
    }
    await this.press(address, "enter");
    let dialog = null;
    const look = async () => (dialog = parsePermissions(await this.read(address)));
    for (let i = 0; i < 12 && !dialog; i++) { await cx.sleep(350); await look(); }
    if (!dialog) throw new Error("The /permissions dialog didn't open. Open the agent to check.");
    let marked = false;
    try {
      for (let i = 0; i < 8 && dialog && !dialog.recent; i++) { await this.press(address, "right"); await cx.sleep(300); await look(); }
      if (!dialog?.recent) throw new Error("Claude Code lists nothing as recently blocked here.");
      let found = false;
      for (let i = 0; i < Math.max(1, dialog.rows.length) + 1 && i < 40; i++) {
        const row = dialog.rows.find(r => r.cursor);
        if (row && !row.approved && sameAction(dialog.detail, item.tool, item.input)) { found = true; break; }
        await this.press(address, "down");
        await cx.sleep(250);
        if (!(await look())?.recent) break;
      }
      if (!found) throw new Error("This action isn't in its Recently blocked list any more (a new session, or already handled).");
      if (dialog.cannot) throw new Error("Claude Code says this row can't be approved here. Tell the agent in a message instead.");
      marked = true;
      await this.press(address, "r");
      await cx.sleep(400);
      await look();
      const row = dialog?.rows.find(r => r.cursor);
      if (!row?.approved || !row.retry || !sameAction(dialog.detail, item.tool, item.input) || dialog.rows.filter(r => r.approved).length !== 1)
        throw new Error("The row didn't show as approved, so the approval was discarded.");
    } catch (e) {
      // Esc applies approvals, so after r only Ctrl+C (which discards them) may close the dialog.
      for (let i = 0; i < 2 && (await look().catch(() => null)); i++) { await this.press(address, marked ? "ctrl+c" : "esc").catch(() => {}); await cx.sleep(400); }
      throw e;
    }
    await this.press(address, "esc");
    await cx.sleep(600);
    if (await look()) throw new Error("The approval is set, but its dialog is still open. Press Esc there to let it retry.");
    return busy
      ? "Approved. It was busy: if it doesn't retry by itself, tell it to once it stops."
      : "Approved. It's retrying now; auto mode checks it once more.";
  }

  // ---- messages between machines --------------------------------------------------------------

  // ~/.herdr-bus/outbox/<name>.json on any machine: { to, from, text }, addresses as this Mac sees
  // them. Only terminals running an agent get messages: typed into a shell, text would run. Only
  // the app with the real home relays, so a second test Herdr doesn't deliver twice.
  deliver(cx, machine, file, body) {
    const id = `${machine}:${file}`;
    if (this.delivering.has(id)) {
      const state = this.delivering.get(id);
      if (state.busy || state.done || Date.now() < state.next) return;
    }
    const state = this.delivering.get(id) ?? { since: Date.now(), next: 0 };
    this.delivering.set(id, state);
    state.busy = true;
    cx.spawn(async () => {
      const fileAway = async (folder, why = "") => {
        state.done = true;
        const r = await exec("/bin/sh", ["-c", FILE_AWAY, "sh", file, folder, why], { on: machine || undefined, timeout: 20000 });
        if (r.code === 0) this.delivering.delete(id);
        store.relay = [...store.relay.slice(-19), { at: Date.now(), ok: folder === "sent", why, file }];
        bump();
      };
      const waitFor = async why => {
        state.next = Date.now() + 15000;
        if (Date.now() - state.since > 600000) await fileAway("failed", why);
      };
      try {
        let m = null;
        try { m = JSON.parse(body); } catch {}
        if (!m) return Date.now() - state.since > 20000 ? await fileAway("failed", "not valid JSON") : undefined;
        const to = String(m.to ?? "").trim();
        const text = plain(m.text).trim();
        if (!ADDRESS.test(to)) return await fileAway("failed", "\"to\" isn't an address like t49 or my-server/t5x");
        if (!text || text.length > 20000) return await fileAway("failed", text ? "text is over 20000 characters" : "no text");
        const target = terminalAt(to);
        if (!target || !NAMES[appOf(target)] || !target.status) return await fileAway("failed", `no agent is running at ${to}`);
        if (target.status === "blocked") return await waitFor(`${to} stayed at a prompt for 10 minutes`);
        // The sender's machine is the one the file came from, whatever the file claims.
        const sender = /^t[0-9a-z]+$/.exec(String(m.from ?? "").split("/").at(-1))?.[0] ?? "unknown terminal";
        const r = await hc(["send", to, `[from ${full(machine, sender)}] ${text}`]);
        if (r.code === 0) await fileAway("sent");
        else await waitFor(clip(oneLine(redact(r.stderr || r.stdout)), 300) || "hc send failed");
      } catch (e) { state.next = Date.now() + 15000; if (!state.done) console.warn("approvals: relay", String(e)); }
      finally { state.busy = false; }
    });
  }
}
