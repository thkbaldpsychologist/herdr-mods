// Small menus the sidebar's agent rows open on a click (props: what, address, plus what the row knows):
//   goal     Claude Code's /goal: its full text, what the last check said, and Clear goal.
//   context  how full the conversation is: compact it, or carry on in a new agent.
// A command is typed only by a click on its own labelled row here, and only into an agent on this computer:
// to another machine `hc send` wraps the text in <hc from=…>, so "/compact" would arrive as a chat message.
import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { agents, checking, closeOverlay, exec, hc, notify, openOverlay, props, run, theme } from "herdr";

// argv: a Claude Code pid. Prints its session's last goal state as JSON, or nothing.
const GOAL_PY = `import json,os,sys,glob
h=os.path.expanduser("~/.claude")
try:
    sid=json.load(open(f"{h}/sessions/{int(sys.argv[1])}.json"))["sessionId"]
    f=glob.glob(f"{h}/projects/*/{glob.escape(sid)}.jsonl")[0]; size=os.path.getsize(f); fh=open(f,"rb"); end=size; tail=b""; found=None
    while end>0 and not found:
        start=max(0,end-4000000); fh.seek(start); data=fh.read(end-start)+tail; lines=data.split(b"\\n"); tail=lines[0] if start else b""
        for l in reversed(lines[1 if start else 0:]):
            if b'"goal_status"' not in l: continue
            try: a=json.loads(l).get("attachment") or {}
            except Exception: continue
            if a.get("type")=="goal_status":
                if not found: found={"condition":a.get("condition"),"met":a.get("met"),"reason":a.get("reason")}
                break
        end=start
    if found: print(json.dumps(found))
except Exception: pass`;

export default class AgentMenu extends View {
  init(_props, cx) {
    const p = (this.p = props() ?? {});
    this.agent = agents().find((a) => a.address === p.address) ?? null;
    this.handle = cx.focus_handle();
    this.handle.focus();
    this.goal = p.what === "goal" ? undefined : null;   // undefined: looking
    this.error = null;
    this.busy = false;
    if (checking() || p.what !== "goal") return;
    cx.spawn(async (cx) => { this.goal = await this.readGoal().catch(() => null); cx.notify(); });
  }

  machine() { const a = this.p.address ?? ""; return a.includes("/") ? a.slice(0, a.lastIndexOf("/")) : null; }

  async readGoal() {
    const pid = JSON.parse((await hc(["get", this.p.address, "--json"])).stdout).foreground?.pid;
    const r = await exec("python3", ["-I", "-c", GOAL_PY, String(pid)], { on: this.machine(), timeout: 15000 });
    return r.stdout.trim() ? JSON.parse(r.stdout) : null;
  }

  close() { closeOverlay(this.p.overlay); }
  show() { if (this.agent) run("pane.focus", { pane: this.agent.pane }); else run("terminal.peek", { terminal: this.p.address }); }

  // Types a slash command into the agent.
  send(text, done, cx) {
    if (this.busy || this.machine()) return;
    this.busy = true;
    this.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      const r = await hc(["send", this.p.address, text]).catch((e) => ({ code: -1, stdout: "", stderr: String(e) }));
      this.busy = false;
      if (r.code === 0) { notify({ title: done, level: "success", timeout: 2500 }); this.close(); return; }
      this.error = (r.stderr || r.stdout).trim().split("\n").slice(-1)[0] || "It didn't go through.";
      cx.notify();
    });
  }

  row(t, id, label, sub, fn, ink = null) {
    return h_flex().id(id).px(8).py(6).gap(8).rounded(7).items_center().cursor_pointer().hover((s) => s.bg(t.hover))
      .when(this.busy, (el) => el.opacity(0.5))
      .on_click((_e, cx) => { if (!this.busy) fn(cx); })
      .child(v_flex().flex_1().min_w(0).gap(1).child(div().text_color(ink ?? t.foreground).child(label))
        .when(Boolean(sub), (el) => el.child(div().text_size(10.5).line_height("14px").text_color(t.dim).child(sub))));
  }

  render() {
    const t = theme(), p = this.p;
    const name = this.agent?.program?.name ?? "The agent";
    const root = v_flex().id("agent-menu").track_focus(this.handle).p(5).bg(t.popover).text_size(12)
      .on_key_down((e, cx) => { if (e.key === "escape") { this.close(); cx.stop_propagation(); } });
    const head = (text) => h_flex().px(8).pt(5).pb(3).text_size(10.5).text_color(t.dim).child(text);
    const error = () => div().px(8).py(5).text_size(11).line_height("15px").text_color(t.blocked).child(this.error ?? "");
    const hint = (command) => div().px(8).py(5).text_size(11).line_height("15px").text_color(t.dim).child(`It runs on another machine: to do this, type ${command} in its tab.`);
    if (p.what === "goal") {
      const g = this.goal;
      return root.child(head(`Goal${p.time && p.time !== "on" ? ` · ${p.time}` : ""}`))
        .child(div().id("am-goal").px(8).pb(4).max_h(150).overflow_y_scrollbar().line_height("17px").text_color(g?.condition ? t.foreground : t.dim)
          .child(g === undefined ? "Reading it…" : g?.condition ?? "Its text couldn't be read; it's in the agent's tab."))
        .when(Boolean(g?.reason), (el) => el.child(div().px(8).pb(5).text_size(10.5).line_height("14px").text_color(t.dim)
          .child(`Last check: ${g.reason.length > 260 ? `${g.reason.slice(0, 260)}…` : g.reason}`)))
        .child(div().mx(7).my(3).h(1).bg(t.border))
        .child(this.machine() ? hint("/goal clear") : this.row(t, "am-clear", "Clear goal", `${name} may then stop before it's reached`, (cx) => this.send("/goal clear", "Goal cleared", cx), t.blocked))
        .child(this.row(t, "am-show", "Go to its tab", null, () => { this.close(); this.show(); }))
        .when(Boolean(this.error), (el) => el.child(error()));
    }
    const canCompact = p.app === "claude-code" || p.app === "codex", here = !this.machine();
    return root.child(head(`Context ${p.ctx ?? "?"}% full`))
      .when(canCompact && !here, (el) => el.child(hint("/compact")))
      .when(canCompact && here, (el) => el.child(this.row(t, "am-compact", "Compact now", "Sums up the conversation so far to make room (/compact)", (cx) => this.send("/compact", "Compacting", cx))))
      .when(canCompact && !here, (el) => el.child(this.row(t, "am-show", "Go to its tab", null, () => { this.close(); this.show(); })))
      .child(this.row(t, "am-continue", "Continue in a new agent…", "Same task, fresh context; choose agent, model and place", () => {
        this.close();
        openOverlay({ mod: "continue-in", kind: "dialog", width: 700, height: 680, props: { terminal: p.address } });
      }))
      .when(Boolean(this.error), (el) => el.child(error()));
  }
}
