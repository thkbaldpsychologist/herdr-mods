// The work of carrying a thread over: moving files, reading the transcript, the uncommitted changes. Methods for
// a move in the background (moves.js), which has: progress(text), stopped(), temp(machine, path), copying(copy), home,
// srcGit, src, transcript, mode and targets (machine name -> what ssh calls it).
import { agents, exec, panes, spaces } from "herdr";
import * as L from "./logic.js";
import * as SH from "./shell.js";
import { CHUNK, PER_CALL, WINDOW, fmtSize, sameKey, sh } from "./tools.js";

// One connection, kept for a minute: opening it can take a second or two, so warm() does that while the session is packed.
const SSH = "ssh -o BatchMode=yes -o ConnectTimeout=10 -o ServerAliveInterval=10 -o ServerAliveCountMax=3 -o ControlMaster=auto -o ControlPath=~/.ssh/herdr-%C -o ControlPersist=60";
const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
const there = (target, command) => (target ? `${SSH} -- ${q(target)} ${q(command)}` : command);
export const wait = (cx, ms) => new Promise((done) => cx.timer.after(ms, () => done()));
const tempName = (end) => `${L.stamp()}-${Math.random().toString(36).slice(2, 8)}${end}`;

export class Stopped extends Error {}

// Herdr ends a mod's code that runs for half a second without a pause: no error, no finally, the rest of that
// task just never happens. So anything that grows with the conversation is done in portions with a breath between.
const PORTION = 40;
async function inPortions(cx, list, each, look) {
  let t = Date.now();
  for (const x of list) {
    each(x);
    if (Date.now() - t < PORTION) continue;
    await wait(cx, 0);
    look?.();
    t = Date.now();
  }
}
const SMALL = 3000000;   // up to here Herdr's own connection is faster than opening a new one with ssh

export const CARRY = {
  // Writes text to a file on a machine in base64 pieces (no argument over 100 KB).
  async writeText(machine, homeDir, path, text) {
    return this.writeB64(machine, homeDir, path, L.textToBase64(text), false, null);
  },

  async writeB64(machine, homeDir, path, b64, gz, keep) {
    const part = `${homeDir}/${SH.HANDOFF_DIR}/.tmp/${tempName(".part")}`;
    let r = await sh(SH.CHUNK_BEGIN, [part], machine);
    if (r.code !== 0) throw new Error(`Couldn't write on ${machine ?? "this computer"}: ${r.stderr.trim()}`);
    for (const g of L.groupChunks(L.chunkString(b64, CHUNK), PER_CALL)) {
      r = await sh(SH.CHUNK_APPEND, [part, ...g], machine, 60000);
      if (r.code !== 0) throw new Error(`Writing failed: ${r.stderr.trim()}`);
    }
    r = await sh(SH.CHUNK_FINISH, [part, path, gz ? "gz" : "", keep ?? ""], machine, 120000);
    if (r.code !== 0) throw new Error(`Couldn't finish ${path}: ${r.stderr.trim() || `exit ${r.code}`}`);
    return Number(r.stdout.trim());
  },

  // Copies a file between machines: straight over ssh; in small pieces through Herdr when ssh can't.
  // `moved(done, total)` is called as it goes.
  async copyFile(fromMachine, fromPath, toMachine, toHome, toPath, { gz = false, keep = null, label = "file", cx, moved = null, placing = null, first = "", headers = 0 } = {}) {
    const size = Number((await sh(SH.SIZE, [fromPath], fromMachine)).stdout.trim());
    if (!Number.isFinite(size)) throw new Error(`Can't read ${fromPath}`);
    const tell = moved ?? ((done) => { if (cx && size > WINDOW) this.progress(`Copying ${label}: ${fmtSize(Math.min(size, done))} of ${fmtSize(size)}…`, cx); });
    const part = `${toHome}/${SH.HANDOFF_DIR}/.tmp/${tempName(".part")}`;
    this.temp(toMachine, part);
    tell(0, size);
    const straight = cx && size > SMALL ? await this.stream(cx, fromMachine, fromPath, toMachine, part, size, tell) : false;
    if (!straight) await this.inPieces(fromMachine, fromPath, toMachine, part, size, tell);
    placing?.();
    const r = await this.held(sh(straight ? SH.PLACE : SH.CHUNK_FINISH, [part, toPath, gz ? "gz" : "", keep ?? "", first, String(headers)], toMachine, 600000));
    if (r.code !== 0) throw new Error(`Couldn't finish ${toPath}: ${r.stderr.trim() || `exit ${r.code}`}`);
    return Number(r.stdout.trim());
  },

  warm(...machines) {
    for (const m of machines) if (m && this.targets?.[m]) sh(`${there(this.targets[m], "true")} </dev/null >/dev/null 2>&1; exit 0`).catch(() => null);
  },

  // True when the whole file arrived; false when ssh couldn't do it, for the slower way.
  async stream(cx, fromMachine, fromPath, toMachine, part, size, tell) {
    const from = fromMachine ? this.targets?.[fromMachine] : "", to = toMachine ? this.targets?.[toMachine] : "";
    if (from === undefined || to === undefined) return false;
    if ((await sh(SH.CHUNK_BEGIN, [part], toMachine)).code !== 0) return false;
    const notes = `${this.home}/${SH.HANDOFF_DIR}/.tmp/${tempName(".copy")}`;
    const started = await sh(SH.STREAM_START, [notes, `${there(from, `cat ${q(fromPath)}`)} | ${there(to, `cat > ${q(part)}`)}`]).catch(() => null);
    const group = started?.code === 0 ? started.stdout.trim() : "";
    if (!group) return false;
    this.copying({ group, notes });
    let done = 0, still = Date.now();
    try {
      for (;;) {
        await wait(cx, 400);
        this.stopped();
        const [state, got] = await Promise.all([sh(SH.STREAM_STATE, [notes, group]), sh(SH.SIZE, [part], toMachine).catch(() => null)]);
        const n = Number(got?.stdout.trim());
        if (got?.code === 0 && n > done) { done = n; still = Date.now(); tell(done, size); }
        const [code, why] = state.stdout.split("\n");
        if (code.trim() !== "") {
          const end = Number((await sh(SH.SIZE, [part], toMachine)).stdout.trim());
          if (code.trim() === "0" && end === size) { tell(size, size); return true; }
          if (end > 0 && end !== size) throw new Error(`The connection broke after ${fmtSize(end)} of ${fmtSize(size)}. ${why ?? ""}`.trim());
          console.log(`continue-in: ssh can't copy (${why ?? code}); using the slower way`);
          return false;
        }
        if (Date.now() - still > 90000) throw new Error(`Nothing has moved for a minute and a half (${fmtSize(done)} of ${fmtSize(size)} arrived). Is the other machine online?`);
      }
    } finally {
      await sh(SH.STREAM_END, [group, notes]).catch(() => null);
      this.copying(null);
    }
  },

  async inPieces(fromMachine, fromPath, toMachine, part, size, tell) {
    let r = await sh(SH.CHUNK_BEGIN, [part], toMachine);
    if (r.code !== 0) throw new Error(`Couldn't write on ${toMachine ?? "this computer"}: ${r.stderr.trim()}`);
    for (let off = 0; off < size; off += WINDOW) {
      this.stopped();
      const b = await this.held(sh(SH.READ_B64, [fromPath, String(off), String(WINDOW)], fromMachine, 120000));
      if (b.code !== 0) throw new Error(`Reading ${fromPath} failed`);
      for (const g of L.groupChunks(L.chunkString(b.stdout.trim(), CHUNK), PER_CALL)) {
        r = await this.held(sh(SH.CHUNK_APPEND, [part, ...g], toMachine, 60000));
        if (r.code !== 0) throw new Error(`Writing failed: ${r.stderr.trim()}`);
      }
      tell(Math.min(size, off + WINDOW), size);
    }
  },

  // Reads the transcript where it is and condenses it: { markdown, omitted, lastUser, lastError }.
  // Its end is nearly always enough; a second, longer look only when that was little. `errorOnly`: just lastError.
  async condense(cx, errorOnly = false) {
    const t = this.transcript;
    if (t?.state !== "found") return { markdown: "", omitted: 0 };
    const kind = this.src.kind, on = this.src.machine;
    const look = async (talk, results, most) => {
      const st = L.condensed(), stopped = () => this.stopped();
      if (kind === "agy") {
        const r = await this.held(sh(SH.AGY_DUMP, [t.path, String(talk), String(results), SH.AGY_PY], on, 90000));
        if (r.code !== 0) throw new Error(r.stderr.trim() || "couldn't read the conversation database");
        const { lines, hex } = L.agyLines(r.stdout);
        await wait(cx, 0);
        await inPortions(cx, lines, (l) => { if (l.length < 1000000) L.condenseAgy([L.agyRow(l, hex)], st); }, stopped);   // one row can't be done in portions
      } else {
        const r = await this.held(sh(SH.TAIL, [t.path, kind, String(talk), String(results), "400000", String(most)], on, 120000));
        if (r.code !== 0 && !r.stdout) throw new Error(r.stderr.trim() || "couldn't read the transcript");
        const lines = L.splitTail(r.stdout), add = kind === "claude" ? L.condenseClaude : L.condenseCodex;
        await wait(cx, 0);
        await inPortions(cx, lines, (l) => add([l], st), stopped);
      }
      return st;
    };
    if (errorOnly) return { lastError: (await look(300000, 300000, 20000000)).lastError };
    // (Antigravity's rows hold much more than the words in them.)
    let res = await look(kind === "agy" ? 2000000 : 700000, 400000, 30000000), conv;
    const render = () => { conv = L.renderConversation(res.events, { budget: 60000, agentName: this.src.name }); };
    render();
    if (!conv.omitted && conv.markdown.length < 40000 && kind !== "agy") { res = await look(2500000, 1000000, 80000000); render(); }
    return { markdown: conv.markdown, omitted: conv.omitted, lastUser: L.lastUserMessage(res.events), lastError: res.lastError };
  },

  // Sends the source's uncommitted changes (minus anything secret-looking) and applies them there.
  async bringChanges(cx, st, source, sl, target, tl, probe) {
    const g = this.srcGit;
    this.progress("Collecting your uncommitted changes…", cx);
    const list = await sh(SH.CHANGED_FILES, [g.top], source);
    const rows = list.stdout.split("\n").filter(Boolean).map((l) => [l[0], l.slice(2)]);
    const skipped = rows.filter(([, p]) => L.isSecretPath(p)).map(([, p]) => p);
    const tracked = rows.filter(([k, p]) => k === "T" && !L.isSecretPath(p)).map(([, p]) => p);
    const untracked = rows.filter(([k, p]) => k === "U" && !L.isSecretPath(p)).map(([, p]) => p);
    if (!tracked.length && !untracked.length) return `No uncommitted changes were brought (only secret-looking files changed: ${skipped.join(", ")}).`;
    const srcPatch = `${sl.home}/${SH.HANDOFF_DIR}/${st}-changes.patch`;
    const mk = await this.held(sh(SH.MAKE_PATCH, [g.top, srcPatch, tracked.join("\n"), untracked.join("\n")], source, 120000));
    if (mk.code !== 0) throw new Error(`Couldn't collect the changes: ${mk.stderr.trim()}`);
    const size = Number(mk.stdout.trim());
    if (size > 50 * 1024 * 1024) throw new Error(`The changes are ${fmtSize(size)}; too big to bring. Commit and push them instead.`);
    this.progress(`Sending your changes (${fmtSize(size)})…`, cx);
    const dstPatch = `${tl.home}/${SH.HANDOFF_DIR}/${st}-changes.patch`;
    await this.copyFile(source, srcPatch, target, tl.home, dstPatch, { label: "the changes", cx });
    this.progress("Applying your changes there…", cx);
    const ap = await this.held(sh(SH.APPLY_PATCH, [probe.top, dstPatch, g.head], target, 120000));
    if (ap.code !== 0) throw new Error(`Your changes weren't applied: ${ap.stdout.trim().split("\n").slice(-1)[0] || `exit ${ap.code}`} Nothing was started.`);
    return `The source's uncommitted changes were applied here with git apply (${tracked.length} changed, ${untracked.length} new file(s); patch kept at \`${dstPatch}\`).` +
      (skipped.length ? ` Not brought, as they look like secrets: ${skipped.join(", ")}.` : "");
  },

  // A space on that machine: the source's when it is there, else one already in that folder, else any.
  chooseSpace(machine, folder) {
    const onMachine = spaces().filter((s) => sameKey(s.machine, machine));
    if (!onMachine.length) return null;
    const srcSpace = this.mode === "continue" ? agents().find((a) => a.address === this.src.address)?.space : null;
    if (srcSpace && onMachine.some((s) => s.id === srcSpace)) return srcSpace;
    const inFolder = onMachine.find((s) => {
      const tabs = new Set(s.tabs.map((t) => t.id));
      return panes().some((p) => tabs.has(p.tab) && p.cwd && (p.cwd === folder || p.cwd.startsWith(folder + "/")));
    });
    return (inFolder ?? onMachine.find((s) => s.active) ?? onMachine[0]).id;
  },
};
