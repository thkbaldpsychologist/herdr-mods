// Changed from Herdr's `sheet-side` mod (0.1.21, Apache-2.0); see NOTICE.
import { div, image, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { agents, terminals, panes, focused, spaces, exec, hc, notify, run, shared, setAgentOrder, window, layoutOptions, openOverlay } from "herdr";
import { hintsOn, keyFor, keycap, nextAttention } from "./hints.js";
import { LiveStatus } from "./live.js";
import { fitLine, LINE } from "./fit.js";

// Sizes of the list, in one place. The second line's is LINE in fit.js.
const TITLE = 11.5, SMALL = 10, ICON = 13;
const ROW_PAD = 7, INDENT = ICON + 7;   // the second line starts under the title

const rank = { blocked: 4, done: 3, working: 2, idle: 1 };
const urgency = status => rank[status] ?? 0;
const sections = { blocked: "Needs you", done: "Done", working: "Working", idle: "Idle" };
export const groupedBySpace = () => shared("agents.sort") === "grouped";

// Keep the same title rules as the shipped Agents list.
const clean = s => (s ?? "").replace(/^(?:\[ [!.] \] |[✋⏳]\uFE0F?(?=\s)|(?!(?:\p{Emoji}\uFE0F|[#*]\u20E3))[^\p{L}\p{N}\p{Ps}\p{Pi}\p{Emoji_Presentation}])+/u, "").trim();

function labelsFor(list) {
  const leads = new Map();
  for (const pane of panes()) {
    if (!pane.terminal) continue;
    const lead = leads.get(pane.tab);
    if (!lead || (!lead.program?.agent && (pane.program?.agent || (!lead.focused && pane.focused)))) leads.set(pane.tab, pane);
  }
  const tabs = new Map(spaces().flatMap(s => s.tabs).map(tab => [tab.id, tab]));
  const counts = new Map();
  for (const a of list) counts.set(a.tab, (counts.get(a.tab) ?? 0) + 1);
  const labels = new Map();
  const seen = new Map();
  for (const a of list) {
    const tab = tabs.get(a.tab);
    const many = counts.get(a.tab) > 1;
    const lead = many ? a : leads.get(a.tab);
    const program = lead?.program?.name;
    const live = clean(lead?.title);
    const path = /^[~/]|^[A-Za-z]:\\/.test((lead?.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
    const telling = live && live !== (lead?.terminal ?? lead?.address) && live !== program && !path && !live.includes("@") && live.toLowerCase() !== lead?.program?.key;
    const given = a.pane_name && (many || !tab?.named || /^\d+$/.test(tab.name)) ? a.pane_name : null;   // the person's word first
    const label = given ? given : tab ? ((tab.name === program || !tab.named || many) && telling ? live : tab.name) : a.title || a.program?.name || "";
    const detail = /^\d+$/.test(label) ? null : label;
    const key = JSON.stringify([a.space_name, detail]);
    seen.set(key, (seen.get(key) ?? 0) + 1);
    labels.set(a.address, { label, detail, key });
  }
  for (const entry of labels.values()) {
    if (entry.detail === null && seen.get(entry.key) > 1) entry.detail = entry.label;
  }
  return labels;
}

// Which tab of its space an agent is in: 1 is the leftmost.
const tabNumber = a => { const s = spaces().find(s => s.tabs.some(x => x.id === a.tab)); return s ? s.tabs.findIndex(x => x.id === a.tab) + 1 : null; };

function age(ms) {
  const minutes = Math.floor(ms / 60000);
  if (minutes < 1) return "<1m";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

function appIcon(program, size, t) {
  if (!program?.icon) return null;
  return program.tint
    ? svg(program.icon).size(size).flex_none().text_color(t.foreground)
    : image(program.icon).size(size).flex_none();
}

// Agents on another machine carry this: a blue chip with the machine's ssh name,
// so they can't be mistaken for ones on this computer.
export const remoteInk = t => t.ansi12 ?? t.accent;
export function machineLabel(machine, info) {
  return info?.[machine]?.target || machine;
}
export function remoteChip(t, machine, info, compact = false) {
  const ink = remoteInk(t);
  return h_flex().flex_none().h(14).px(compact ? 3 : 5).gap(3).items_center().rounded(4)
    .bg(ink + "26").text_color(ink).text_size(LINE).font_semibold()
    .child(svg("mods/workspace-chrome/server.svg").size(10))
    .when(!compact, el => el.child(div().max_w(90).truncate().child(machineLabel(machine, info))));
}

function mark(t, status, compact = false) {
  if (status === "blocked") return h_flex().h(15).px(compact ? 4 : 5).flex_none().items_center().justify_center().rounded(4)
    .bg(t.blocked + "26").text_color(t.blocked).text_size(LINE).font_semibold().child(compact ? "!" : "Needs you");
  const slot = h_flex().w(14).flex_none().items_center().justify_center();
  if (status === "working") return slot.child(svg("mods/workspace-chrome/spinner.svg").size(11).text_color(t.working).spin(900));
  const dot = div().size(6).rounded_full();
  if (status === "idle") return slot.child(dot.border(1.5).border_color(t.idle ?? t.dim));
  return status === "done" ? slot.child(dot.bg(t.done)) : slot;
}

// Agent address -> helpers folded (true) or shown (false), as the person last chose. Read fresh
// each time: several copies of this mod share the store, and none may write over another's click.
function helperChoices() {
  try {
    const value = JSON.parse(localStorage.getItem("helpers.folded") ?? "{}");
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch { return {}; }
}
const saveHelperChoices = choices => localStorage.setItem("helpers.folded", JSON.stringify(choices));

// The same circles claude-hud draws, so a row and the agent's own status line agree.
const EFFORT_MARK = { minimal: "○", low: "○", medium: "◔", high: "◑", xhigh: "◕", max: "●", ultracode: "●" };
const effortMark = e => EFFORT_MARK[e.match(/\((\w+)\)/)?.[1] ?? e] ?? "";
const effortText = e => `${effortMark(e)} ${e.replace(/\(.*/, "")}`.trim();
const shortModel = m => (m ?? "").replace(/^Claude\s+/i, "").replace(/^(Opus|Sonnet|Haiku|Fable)\s+[\d.]+$/i, "$1");
const levelInk = (t, pct) => pct >= 80 ? (t.ansi1 ?? t.blocked) : pct >= 60 ? (t.ansi3 ?? t.done) : t.dim;
function statusWords(s) {
  if (!s) return null;
  return [s.model && `${s.model}${s.effort ? ` · ${s.effort} effort` : ""}`,
    s.ctx !== null && `context ${s.ctx}%`, s.usage !== null && `usage ${s.usage}%${s.resets ? ` (resets in ${s.resets})` : ""}`,
    s.goal && `/goal active${s.goal === "on" ? "" : ` (${s.goal})`}`,
    s.shells && `${s.shells} background shell${s.shells > 1 ? "s" : ""}`, s.agents && `${s.agents} background agent${s.agents > 1 ? "s" : ""}`,
    s.tasks && `${s.tasks} scheduled or background task${s.tasks > 1 ? "s" : ""}`,
    s.tool && `running: ${s.tool}`].filter(Boolean).join(" · ");
}

export class AgentList {
  constructor(cx, persist) {
    this.persist = persist;
    this.idleOpen = localStorage.getItem("idle.open") === "true";
    this.folded = new Set();
    this.pendingPins = new Map();
    this.writingPins = new Set();
    this.restoringPins = new Set();
    try { this.changed = JSON.parse(localStorage.getItem("agents.changed") ?? "{}"); }
    catch { this.changed = {}; }
    if (!this.changed || typeof this.changed !== "object" || Array.isArray(this.changed)) this.changed = {};

    if (persist) cx.timer.every(30000, cx => { if (window()?.visible && agents().length) cx.notify(); });
    // Second line of each row: what the agent's own status line says, re-read every 4 s.
    this.live = new LiveStatus();
    this.liveKey = "";
    const relive = cx => {
      if (!window()?.visible) return;
      const list = agents();
      const settle = () => {
        const key = JSON.stringify(list.map(a => this.live.get(a.address)));
        if (key !== this.liveKey) { this.liveKey = key; cx.notify(); }
      };
      this.live.refresh(list).then(settle, settle);
      settle();
    };
    if (persist) { cx.timer.after(300, relive); cx.timer.every(4000, relive); }
    // Machine names are what `hc machine add` was given (an IP here): show their ssh names.
    this.machineInfo = {};
    if (persist) cx.spawn(async cx => {
      try {
        const result = await hc(["machine", "ls", "--json"]);
        if (result.code !== 0) return;
        for (const m of JSON.parse(result.stdout).machines ?? []) this.machineInfo[m.name] = m;
        cx.notify();
      } catch {}
    });
  }

  restorePins(all) {
    const stored = localStorage.getItem("agents.pendingPins");
    if (!stored) return;
    let pins;
    try { pins = JSON.parse(stored); } catch { return; }
    if (!Array.isArray(pins) || !pins.length) return;

    const live = new Map(all.filter(terminal => terminal.state === "live").map(terminal => [terminal.address, terminal]));
    // The core's label is the confirmation, even if the write was sent earlier.
    const pending = pins.filter(address => {
      if (typeof address !== "string" || !address) return false;
      const terminal = live.get(address);
      if (!terminal || terminal.labels?.["herdr.pinned"]) {
        this.restoringPins.delete(address);
        return !terminal;
      }
      if (!this.restoringPins.has(address)) {
        this.restoringPins.add(address);
        run("terminal.pin", { terminal: address, pinned: true });
      }
      return true;
    });
    if (pending.length !== pins.length) localStorage.setItem("agents.pendingPins", JSON.stringify(pending));
  }

  togglePin(agent, cx) {
    const request = this.pendingPins.get(agent.address);
    this.writePin(agent.address, !(request?.visible ? request.pinned : agent.pinned), cx);
  }

  writePin(address, pinned, cx) {
    const request = { pinned, accepted: false, visible: true };
    this.pendingPins.set(address, request);
    this.hovered = null;
    cx.notify();
    // The feedback can expire while an older request still holds up this one.
    cx.timer.after(4000, cx => {
      if (this.pendingPins.get(address) !== request) return;
      request.visible = false;
      if (request.accepted) this.pendingPins.delete(address);
      cx.notify();
    });

    // Use the same core label as terminal.pin, with a result we can check.
    // Serialize clicks on one row so a slow pin cannot overwrite a newer unpin.
    if (this.writingPins.has(address)) return;
    this.writingPins.add(address);
    cx.spawn(async cx => {
      try {
        for (let next = this.pendingPins.get(address); next; next = this.pendingPins.get(address)) {
          let accepted = false;
          try {
            const result = await hc(["label", address, `herdr.pinned=${next.pinned ? "1" : ""}`]);
            accepted = result.code === 0;
          } catch {}
          if (this.pendingPins.get(address) !== next) continue;
          if (accepted && next.visible) next.accepted = true;
          else this.pendingPins.delete(address);
          cx.notify();
          break;
        }
      } finally {
        this.writingPins.delete(address);
      }
    });
  }

  track(list, now) {
    let dirty = false;
    for (const a of list) {
      const status = a.status === "done" ? "idle" : a.status;
      const previous = this.changed[a.address];
      if ((previous?.s ?? previous?.status) === status) continue;
      this.changed[a.address] = { s: status, at: now };
      dirty = true;
    }
    if (!dirty) return;
    const addresses = new Set(list.map(a => a.address));
    for (const [address, entry] of Object.entries(this.changed)) {
      if (!addresses.has(address) && now - entry.at > 30 * 86400000) {
        delete this.changed[address];
      }
    }
    // A fold outlives its agent only as long as the agent's age record does.
    if (this.persist) {
      const choices = helperChoices();
      const stale = Object.keys(choices).filter(a => !addresses.has(a) && !(a in this.changed));
      if (stale.length) { for (const a of stale) delete choices[a]; saveHelperChoices(choices); }
    }
    if (this.persist) localStorage.setItem("agents.changed", JSON.stringify(this.changed));
  }

  row(t, a, { label, detail }, members, now, byPriority, folded, forced, position, attention) {
    const toggle = (_e, cx) => {
      cx.stop_propagation();
      saveHelperChoices({ ...helperChoices(), [a.address]: !folded });
      cx.notify();
    };
    const duration = age(now - this.changed[a.address].at);
    const machine = a.address.includes("/") ? a.address.split("/")[0] : null;
    const pic = appIcon(a.program, ICON, t);
    const full = byPriority || a.pinned;
    // Pinned and by-priority rows mix spaces: the thread's own name leads, its space goes on line 2.
    const numbered = (text) => (/^\d+$/.test(text ?? "") ? `${a.program?.name ?? "Agent"} · tab ${text}` : text);
    const title = numbered(full ? detail ?? a.space_name ?? label : detail ?? (/^\d+$/.test(label) ? a.program?.name || label : label));
    const place = full && detail ? a.space_name : null;
    const helperStatus = members.reduce((top, kid) => urgency(kid.status) > urgency(top) ? kid.status : top, null);
    const info = machine ? this.machineInfo?.[machine] : null;
    const where = machine ? `on ${[info?.target, info?.host, machine].filter(Boolean).join(" · ")}` : "on this computer";
    // Holding ⌘: this row's agent.select key, and the attention key on the agent it goes to next.
    const hints = hintsOn();
    const hint = hints && position <= 9 ? keyFor(`agent.select:${position}`) : null;
    const attentionKey = hints && attention ? keyFor("sheet-tabs-guarded.attention") : null;
    const live = this.live?.get(a.address);
    const doing = a.status === "blocked" ? live?.question ?? "Needs you" : a.status === "working" ? live?.tool ?? live?.activity ?? null : live?.stopped ? `Stopped: ${live.stopped}` : null;
    const red = a.status === "blocked" || Boolean(live?.stopped && a.status !== "working");
    const background = (live?.shells ?? 0) + (live?.agents ?? 0) + (live?.tasks ?? 0);
    // How far its pull requests got: merged, live, failing… (kept by the deploys mod).
    const work = shared("deploys.work")?.agents?.[a.address] ?? null;
    const WORK_SHORT = { "PR open": "PR", "PR failing": "PR ✗", "PR conflict": "PR ✗", "deploy failed": "failed", "going live": "going", "in a build": "built" };
    // Under a space's header the machine's name is already there, so its rows carry just the blue icon.
    const line = fitLine(this.width - 2 * 8 - 2 * ROW_PAD - INDENT - 4, {
      machine: machine ? machineLabel(machine, this.machineInfo) : null, showName: full, place,
      model: live?.model ? shortModel(live.model) : null, effort: live?.effort ? effortText(live.effort) : null, effortMark: live?.effort ? effortMark(live.effort) : null,
      doing, blocked: red,
      work: work?.text ?? null, workShort: work ? WORK_SHORT[work.text] ?? work.text.replace(/ PRs open$/, " PR") : null,
      goal: live?.goal ? `goal${live.goal === "on" ? "" : ` ${live.goal}`}` : null,
      background: background > 0 ? `⧗${background}` : null,
      quota: live?.usage >= 70 ? `quota ${live.usage}%` : null,
      ctx: live?.ctx !== null && live?.ctx !== undefined ? `${live.ctx}%` : null,
    });
    // A part of the line that does something of its own when clicked.
    const act = (el, id, tip, fn) => el.id(`${id}-${a.address}`).cursor_pointer().tooltip(tip)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); fn(cx); });
    const menu = (what, width, more) => () => openOverlay({ mod: "agent-menu", kind: "popup", width, props: { what, address: a.address, app: a.app ?? a.program?.key, ...more } });
    const line2 = h_flex().h(14).gap(5).items_center().text_size(LINE).min_w(0).overflow_hidden()
      
      // The number under the icon is the one ⌘⌥<number> goes to.
      .child(div().w(INDENT - 5).flex_none().pl(position > 9 ? 1 : 4).text_size(8.5).text_color(a.focused ? t.muted : t.dim).child(String(position)))
      .when(Boolean(machine), el => el.child(remoteChip(t, machine, this.machineInfo, !line.showName)))
      .when(Boolean(line.place), el => el.child(act(h_flex(), "row-folder", machine ? "Show its files" : "Open its folder in Finder", cx => this.openFolder(a, machine, cx)).flex_none().hover(s => s.border_color(t.accent)).max_w(line.placeMax ?? 120).h(14).px(4).gap(3).items_center().rounded(4)
        .bg(t.hover).border_1().border_color(t.input).text_color(t.foreground).font_weight(500)
        .child(svg("mods/workspace-chrome/folder.svg").size(9).flex_none().text_color(t.muted))
        .child(div().min_w(0).truncate().child(line.place))))
      .when(Boolean(line.model), el => el.child(div().flex_none().text_color(t.muted)
        .child(`${line.model}${line.effort ? ` ${line.effort}` : ""}`)))
      .child(div().flex_1().min_w(0).truncate().text_color(red ? t.blocked : t.dim).child(line.doing ?? ""))
      .when(Boolean(line.work), el => {
        const ink = { bad: t.ansi1 ?? t.blocked, busy: t.working ?? t.accent, good: t.ansi2 ?? t.accent }[work.tone] ?? t.muted;
        return el.child(act(div(), "row-work", `${work.tip}\n(click to open it on GitHub)`, () => exec("open", [work.url]).catch(() => {})).flex_none().px(4).rounded(3).bg(`${ink}1f`).text_color(ink).hover(s => s.bg(`${ink}40`)).child(line.work));
      })
      .when(Boolean(line.goal), el => el.child(act(div(), "row-goal", "Read or clear its goal", menu("goal", 320, { time: live.goal })).flex_none().px(4).rounded(3).bg(t.hover).text_color(t.accent)
        .hover(s => s.bg(t.accent + "40")).child(line.goal)))
      .when(Boolean(line.background), el => el.child(div().flex_none().text_color(t.dim).child(line.background)))
      .when(Boolean(line.quota), el => el.child(act(div(), "row-quota", "Show all usage", () => run("mod.open", { name: "ai-usage-monitor" })).flex_none().px(3).mx(-3).rounded(3).hover(s => s.bg(t.selected)).text_color(levelInk(t, live.usage)).child(line.quota)))
      .when(Boolean(line.ctx), el => el.child(act(div(), "row-ctx", "Context used: compact it or continue elsewhere", menu("context", 250, { ctx: live.ctx })).flex_none().px(3).mx(-3).rounded(3).hover(s => s.bg(t.selected)).text_color(levelInk(t, live.ctx)).child(line.ctx)));
    return v_flex().id(`agent-${a.address}`).px(ROW_PAD).py(3).gap(1).rounded(6).flex_none()
      .when(a.focused, el => el.bg(t.selected))
      .hover(s => s.bg(t.hover)).cursor_pointer()
      .tooltip([position <= 9 && keyFor(`agent.select:${position}`), a.space_name && `${a.space_name}${tabNumber(a) ? `, tab ${tabNumber(a)}` : ""}`, detail, where, statusWords(live)].filter(Boolean).join(" · "))
      .on_hover((over, cx) => {
        if (over) this.hovered = a.address;
        else if (this.hovered === a.address) this.hovered = null;
        cx.notify();
      })
      .on_click(() => run("pane.focus", { pane: a.pane }))
      // Right-click: the same menu as the agent's pane (Reply, Continue in…, Rename, Close…).
      .on_mouse_down("right", (_e, cx) => {
        cx.stop_propagation();
        openOverlay({ mod: "menu-guarded", kind: "popup", width: 220, props: { tab: "pane", target: { terminal: a.address, pane: a.pane } } });
      })
      .child(h_flex().h(18).gap(7).items_center().text_size(TITLE)
      .when(Boolean(pic), el => el.child(div().id(`agent-icon-${a.address}`).flex_none().child(pic)
        .when(members.length > 0 && !forced, icon => icon.on_click(toggle))))
      .child(h_flex().flex_1().min_w(0).items_center().gap(5)
        .child(div().min_w(0).flex_1().truncate().text_color(a.status === "idle" && !a.focused ? t.muted : t.foreground).child(title))
        )
      .when(members.length > 0, el => el.child(h_flex().id(`helper-fold-${a.address}`).gap(2).flex_none().items_center()
        .text_size(SMALL).text_color(folded ? t[helperStatus] ?? t.dim : t.dim)
        .when(!forced, btn => btn.h(16).px(3).rounded(4).cursor_pointer()
          .hover(s => s.bg(t.hover).text_color(t.foreground))
          .on_click(toggle).tooltip(folded ? "Show helpers" : "Hide helpers"))
        .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(11))
        .when(folded, btn => btn.child(String(members.length)))))
      .when(this.hovered === a.address, el => el.child(
        div().id(`pin-${a.address}`).p(2).rounded(4).flex_none().text_color(t.dim).cursor_pointer()
          .hover(s => s.bg(t.hover).text_color(t.foreground))
          .tooltip(a.pinned ? "Unpin" : "Pin to the top")
          .on_click((_e, cx) => {
            cx.stop_propagation();
            this.togglePin(a, cx);
          })
          .child(svg(`mods/workspace-chrome/${a.pinned ? "pin-off" : "pin"}.svg`).size(11))))
      .when(Boolean(attentionKey), el => el.child(keycap({ ...t, accent: t.blocked }, attentionKey)))
      .when(Boolean(hint), el => el.child(keycap(t, hint)))
      .when(this.hovered !== a.address && !hint, el => el.child(div().flex_none().text_size(SMALL).text_color(t.dim).child(duration)))
      .child(a.status === "blocked" ? div().id(`needs-${a.address}`).flex_none().cursor_pointer().hover(s => s.opacity(0.8))
        .tooltip("Answer here, without opening the tab")
        .on_click((_e, cx) => { cx.stop_propagation(); run("mod.open", { name: "approvals" }); })
        .child(mark(t, a.status, byPriority && !a.pinned)) : mark(t, a.status, byPriority && !a.pinned)))
      .child(line2);
  }

  // On this computer: Finder. Elsewhere: that agent's tab with the Files panel open.
  openFolder(a, machine, cx) {
    const cwd = panes().find(p => p.terminal === a.address)?.cwd ?? terminals().find(x => x.address === a.address)?.cwd;
    if (!machine && cwd) { exec("open", [cwd]).catch(() => notify({ title: `Couldn't open ${cwd}`, level: "error" })); return; }
    run("pane.focus", { pane: a.pane });
    cx.timer.after(400, () => run("sheet-tabs-guarded.show-files"));
  }

  subRow(t, parent, { terminal: k, status, lines }, shown, listed, byPriority) {
    const pic = appIcon(k.program, 12, t);
    return h_flex().id(`helper-${parent}-${k.address}`).h(21).pl(25).pr(ROW_PAD).rounded(6).flex_none().items_center().text_size(TITLE - 0.5)
      .when(k.address === shown, el => el.bg(t.selected)).hover(s => s.bg(t.hover)).cursor_pointer()
      .on_click(() => run(listed.has(k.address) ? "pane.focus" : "terminal.peek", { terminal: k.address }))
      .children(lines.map(line => div().self_start().mt(-4).w(9).h(14).mr(4).flex_none()
        .when(Boolean(line), el => el.border_l(1.5).border_color(t.input))
        .when(line === "└" || line === "├", el => el.border_b(1.5).rounded_bl(6))))
      .when(Boolean(pic), el => el.child(div().mr(8).child(pic)))
      .child(div().flex_1().min_w(0).truncate().text_color(k.address === shown ? t.foreground : t.muted).child(k.name || k.template || k.program?.name || k.address))
      .child(mark(t, status, byPriority));
  }

  rows(t, rail, width = 240) {
    this.width = width;
    const all = terminals();
    if (this.persist) this.restorePins(all);
    const list = agents().map(agent => {
      const request = this.pendingPins.get(agent.address);
      if (!request?.visible) return agent;
      if (request.accepted && agent.pinned === request.pinned) {
        this.pendingPins.delete(agent.address);
        return agent;
      }
      return { ...agent, pinned: request.pinned };
    });
    const listed = new Map(list.map(a => [a.address, a.status]));
    const families = new Map();
    for (const k of all) {
      if (!k.parent || k.state !== "live") continue;
      if (!families.has(k.parent)) families.set(k.parent, []);
      families.get(k.parent).push(k);
    }
    const tree = (parent, lead = []) => {
      const members = families.get(parent) ?? [];
      return members.flatMap((k, i) => {
        const last = i === members.length - 1;
        const status = listed.get(k.address) ?? (k.status === "error" ? "blocked" : k.status === "done" ? "idle" : k.status);
        return [{ terminal: k, status, lines: [...lead, last ? "└" : "├"] }, ...tree(k.address, [...lead, last ? "" : "│"])];
      });
    };
    const helpers = new Map(list.map(a => [a.address, tree(a.address)]));
    const nested = new Set([...helpers.values()].flatMap(ks => ks.map(k => k.terminal.address)));
    const status = a => [a.status, ...helpers.get(a.address).map(k => k.status === "done" ? "idle" : k.status)]
      .reduce((top, next) => urgency(next) > urgency(top) ? next : top, null);
    const now = Date.now();
    this.track(list, now);
    const top = list.filter(a => rail || a.pinned || !nested.has(a.address)).map(a => ({ agent: a, state: status(a) }));
    const byPriority = !groupedBySpace();
    if (byPriority) top.sort((a, b) => urgency(b.state) - urgency(a.state)
      || this.changed[b.agent.address].at - this.changed[a.agent.address].at
      || b.agent.seq - a.agent.seq);
    const pinned = top.filter(item => item.agent.pinned);
    const rest = top.filter(item => !item.agent.pinned);

    const ordered = [...pinned, ...rest];
    setAgentOrder(ordered.map(({ agent }) => agent.address));
    // A fixed cell centered in the rail: the rail is wider where window buttons sit above it.
    if (rail) return ordered.map(({ agent: a }, i) => h_flex().flex_none().justify_center().child(h_flex().id(`agent-${a.address}`).w(36).h(26).px(1).gap(3)
      .rounded(6).flex_none().items_center().when(a.focused, el => el.bg(t.selected)).hover(s => s.bg(t.hover))
      .tooltip(`${a.space_name} · ${a.tab_name}`).on_click(() => run("pane.focus", { pane: a.pane }))
      .child(h_flex().flex_1().min_w(0).justify_end().child((hintsOn() && i < 9 ? (() => { const k = keyFor(`agent.select:${i + 1}`); return k ? keycap(t, k.replace(/[⌘⌥⌃⇧]/g, "")) : null; })() : null)
        ?? appIcon(a.program, 15, t) ?? div().text_color(a.focused ? t.foreground : t.muted).child(String(i + 1))))
      .child(mark(t, a.status, true))));

    const titles = labelsFor(ordered.map(({ agent }) => agent));
    const shown = focused()?.agent;
    const positions = new Map(ordered.map(({ agent }, i) => [agent.address, i + 1]));
    const goesNext = nextAttention()?.address;
    const groups = pinned.length ? [{ id: "pinned", label: "Pinned", members: pinned }] : [];
    for (const item of rest) {
      const { agent, state } = item;
      const section = state ?? "idle";
      const id = byPriority ? `status-${section}` : `space-${agent.space}`;
      if (groups.at(-1)?.id === id) groups.at(-1).members.push(item);
      else groups.push({ id, label: byPriority ? sections[section] : agent.space_name, members: [item], state: byPriority ? section : null });
    }
    return groups.flatMap(({ id, label, members, state }) => {
      const idle = state === "idle";
      const open = idle ? this.idleOpen : !this.folded.has(id);
      const top = members.reduce((top, { agent }) => urgency(agent.status) > urgency(top) ? agent.status : top, null);
      const groupMachine = id.startsWith("space-") && members[0]?.agent.address.includes("/") ? members[0].agent.address.split("/")[0] : null;
      const header = h_flex().id(`agent-section-${id}`).mt(3).h(21).px(ROW_PAD).gap(6).flex_none().items_center().text_size(SMALL)
        .text_color(idle ? t.muted : t[state] ?? t.dim).child(div().font_medium().truncate().child(label))
        .when(Boolean(groupMachine), el => el.child(remoteChip(t, groupMachine, this.machineInfo)))
        .when(byPriority || !open, el => el.child(div().text_color(t.dim).child(String(members.length))))
        .rounded(7).hover(s => s.bg(t.hover)).cursor_pointer()
        .on_click((_e, cx) => {
          if (idle) {
            this.idleOpen = !open;
            if (this.persist) localStorage.setItem("idle.open", String(this.idleOpen));
          } else if (open) this.folded.add(id);
          else this.folded.delete(id);
          cx.notify();
        })
        .child(div().flex_1())
        .when(!open && !byPriority && top && top !== "idle", el => el.child(mark(t, top, true)))
        .when(!open || idle, el => el.child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(11).text_color(t.dim)));
      const choices = helperChoices();
      return [header, ...(open ? members.flatMap(({ agent: a }) => {
        const kids = helpers.get(a.address);
        const forced = kids.some(k => k.status === "blocked");
        // Until the person chooses, the layout's option decides; a helper that needs you always shows.
        const folded = (choices[a.address] ?? layoutOptions().helpers === "folded") && !forced;
        return [this.row(t, a, titles.get(a.address), kids, now, byPriority, folded, forced, positions.get(a.address), a.address === goesNext),
          ...(folded ? [] : kids.map(k => this.subRow(t, a.address, k, shown, listed, byPriority)))];
      }) : [])];
    });
  }
}
