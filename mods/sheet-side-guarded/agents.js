// Changed from Herdr's `sheet-side` mod (0.1.21, Apache-2.0); see NOTICE.
import { div, image, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { agents, terminals, panes, focused, spaces, exec, hc, notify, run, shared, setAgentOrder, window, layoutOptions, openOverlay, checking } from "herdr";
import { hintsOn, keyFor, keycap, nextAttention } from "./hints.js";
import { LiveStatus } from "./live.js";
import { fitLine, LINE } from "./fit.js";
import {
  agentSortMode, folderColorFill, initOrgIfNeeded, moveAgent, orderByList,
  readOrg, reorderFolder, toggleFolderCollapsed,
} from "./org.js";

const TITLE = 11.5, SMALL = 10, ICON = 13;
const ROW_PAD = 7, INDENT = ICON + 7;

const rank = { blocked: 4, done: 3, working: 2, idle: 1 };
const urgency = status => rank[status] ?? 0;
const sections = { blocked: "Needs you", done: "Done", working: "Working", idle: "Idle" };
export const groupedBySpace = () => agentSortMode() === "grouped";
export const customMode = () => agentSortMode() === "custom";

const clean = s => (s ?? "").replace(/^(?:\[ [!.] \] |[✋⏳]\uFE0F?(?=\s)|(?!(?:\p{Emoji}\uFE0F|[#*]\u20E3))[^\p{L}\p{N}\p{Ps}\p{Pi}\p{Emoji_Presentation}])+/u, "").trim();

function folderName(cwd) {
  if (!cwd) return null;
  const trimmed = String(cwd).replace(/[\\/]+$/, "");
  if (!trimmed) return "/";
  const parts = trimmed.split(/[\\/]/);
  return parts[parts.length - 1] || trimmed;
}

const parentOf = k => k.parent || k.labels?.["herdr.parent"] || null;

export function allAgents() {
  const listed = agents();
  const listedAddrs = new Set(listed.map(a => a.address));
  const live = terminals().filter(k => k.state === "live");
  const families = new Map();
  for (const k of live) {
    const p = parentOf(k);
    if (!p || p === k.address) continue;
    if (!families.has(p)) families.set(p, []);
    families.get(p).push(k);
  }
  const nested = new Set();
  const markDescendants = (addr, bucket) => {
    for (const k of families.get(addr) ?? []) {
      if (bucket.has(k.address)) continue;
      bucket.add(k.address);
      markDescendants(k.address, bucket);
    }
  };
  for (const a of listed) markDescendants(a.address, nested);

  const candidates = live.filter(k =>
    !listedAddrs.has(k.address)
    && !nested.has(k.address)
    && (Boolean(k.status) || Boolean(k.program?.agent)),
  );
  const detachedNested = new Set();
  for (const k of candidates) markDescendants(k.address, detachedNested);

  const activeTerm = focused()?.terminal ?? null;
  const extras = [];
  for (const k of candidates) {
    if (detachedNested.has(k.address)) continue;
    const rawStatus = typeof k.status === "string" ? k.status : k.status?.state ?? null;
    const status = rawStatus === "error" ? "blocked" : (rawStatus || "idle");
    const name = k.name || k.title || k.program?.name || k.address;
    extras.push({
      address: k.address,
      pane: null,
      space: null,
      space_name: folderName(k.cwd),
      tab: null,
      tab_index: 0,
      tab_name: name,
      status,
      since: k.status_ms ?? k.created_ms ?? null,
      app: k.report?.app ?? k.agent ?? k.program?.key ?? null,
      program: k.program ?? null,
      title: k.title || k.name || "",
      pane_name: k.name || null,
      seq: 0,
      pinned: Boolean(k.labels?.["herdr.pinned"]),
      focused: activeTerm === k.address,
      detached: true,
    });
  }
  return [...listed, ...extras];
}

function focusAgent(a) {
  if (a.pane) run("pane.focus", { pane: a.pane });
  else run("terminal.peek", { terminal: a.address });
}

function labelsFor(list) {
  const leads = new Map();
  for (const pane of panes()) {
    if (!pane.terminal) continue;
    const lead = leads.get(pane.tab);
    if (!lead || (!lead.program?.agent && (pane.program?.agent || (!lead.focused && pane.focused)))) leads.set(pane.tab, pane);
  }
  const tabs = new Map(spaces().flatMap(s => s.tabs).map(tab => [tab.id, tab]));
  const counts = new Map();
  for (const a of list) if (a.tab) counts.set(a.tab, (counts.get(a.tab) ?? 0) + 1);
  const labels = new Map();
  const seen = new Map();
  for (const a of list) {
    const tab = a.tab ? tabs.get(a.tab) : null;
    const many = Boolean(a.tab) && counts.get(a.tab) > 1;
    const lead = a.tab ? (many ? a : leads.get(a.tab)) : a;
    const program = lead?.program?.name;
    const live = clean(lead?.title);
    const path = /^[~/]|^[A-Za-z]:\\/.test((lead?.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
    const telling = live && live !== (lead?.terminal ?? lead?.address) && live !== program && !path && !live.includes("@") && live.toLowerCase() !== lead?.program?.key;
    const given = a.pane_name && (many || !tab?.named || /^\d+$/.test(tab.name)) ? a.pane_name : null;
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

const published = new Map();
function publishNames(labels) {
  if (checking()) return;
  for (const [address, { label }] of labels) {
    const name = /^\d+$/.test(label ?? "") ? "" : (label ?? "").trim();
    if (!name || published.get(address) === name) continue;
    published.set(address, name);
    hc(["label", address, `herdr.name=${name}`]).then(r => { if (r && r.code !== 0) published.delete(address); }).catch(() => published.delete(address));
  }
}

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

function helperChoices() {
  try {
    const value = JSON.parse(localStorage.getItem("helpers.folded") ?? "{}");
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch { return {}; }
}
const saveHelperChoices = choices => localStorage.setItem("helpers.folded", JSON.stringify(choices));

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

function sameTarget(a, b) {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.kind === b.kind && a.id === b.id && a.container === b.container && a.edge === b.edge;
}

export class AgentList {
  constructor(cx, persist) {
    this.persist = persist;
    this.idleOpen = localStorage.getItem("idle.open") === "true";
    this.folded = new Set();
    this.pendingPins = new Map();
    this.writingPins = new Set();
    this.restoringPins = new Set();
    this.drag = null;
    this.hovered = null;
    this.hoveredFolder = null;
    this.lastContainers = { pinned: [], folders: new Map(), ungrouped: [] };
    try { this.changed = JSON.parse(localStorage.getItem("agents.changed") ?? "{}"); }
    catch { this.changed = {}; }
    if (!this.changed || typeof this.changed !== "object" || Array.isArray(this.changed)) this.changed = {};

    if (persist) initOrgIfNeeded();

    if (persist) cx.timer.every(30000, cx => { if (window()?.visible && allAgents().length) cx.notify(); });
    this.live = new LiveStatus();
    this.liveKey = "";
    const relive = cx => {
      if (!window()?.visible) return;
      const list = allAgents();
      const settle = () => {
        const key = JSON.stringify(list.map(a => this.live.get(a.address)));
        if (key !== this.liveKey) { this.liveKey = key; cx.notify(); }
      };
      this.live.refresh(list).then(settle, settle);
      settle();
    };
    if (persist) { cx.timer.after(300, relive); cx.timer.every(4000, relive); }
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

  onWindowMouseMove(e, cx) {
    if (!this.drag) return;
    if (e.pressed_button !== "left") {
      this.drag = null;
      cx.notify();
      return;
    }
    if (!this.drag.active) {
      const dx = (e.position?.x ?? 0) - this.drag.startX;
      const dy = (e.position?.y ?? 0) - this.drag.startY;
      if (Math.hypot(dx, dy) >= 4) {
        this.drag.active = true;
        cx.notify();
      }
    }
  }

  onListMouseUp(cx) {
    if (!this.drag) return;
    if (this.drag.active) this.commitDrag(cx);
    else {
      this.drag = null;
      cx.notify();
    }
  }

  setDragTarget(next, cx) {
    if (!this.drag) return;
    const wasActive = this.drag.active;
    this.drag.active = true;
    if (!wasActive || !sameTarget(this.drag.target, next)) {
      this.drag.target = next;
      cx.notify();
    }
  }

  commitDrag(cx) {
    const d = this.drag;
    this.drag = null;
    if (!d || !d.active || !d.target) {
      cx.notify();
      return;
    }
    const target = d.target;
    if (d.kind === "folder" && target.kind === "folder-reorder") {
      reorderFolder(d.id, target.id, target.edge);
    } else if (d.kind === "agent") {
      const wasPinned = this.lastContainers.pinned.includes(d.id);
      const container = target.container;
      if (container === "__pinned__") {
        if (!wasPinned) this.writePin(d.id, true, cx);
        moveAgent(
          d.id,
          "__pinned__",
          target.kind === "agent" ? target.id : null,
          target.edge === "before" ? "before" : "after",
          this.lastContainers.pinned,
        );
      } else {
        if (wasPinned) this.writePin(d.id, false, cx);
        const visible = container === null
          ? this.lastContainers.ungrouped
          : (this.lastContainers.folders.get(container) ?? []);
        const targetAddr = target.kind === "agent" ? target.id : null;
        const edge = target.kind === "ungrouped-drop"
          ? "before"
          : target.kind === "folder-drop"
            ? "after"
            : target.edge;
        moveAgent(d.id, container, targetAddr, edge, visible);
      }
    }
    cx.notify();
  }

  restorePins(all) {
    const stored = localStorage.getItem("agents.pendingPins");
    if (!stored) return;
    let pins;
    try { pins = JSON.parse(stored); } catch { return; }
    if (!Array.isArray(pins) || !pins.length) return;

    const live = new Map(all.filter(terminal => terminal.state === "live").map(terminal => [terminal.address, terminal]));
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
    cx.timer.after(4000, cx => {
      if (this.pendingPins.get(address) !== request) return;
      request.visible = false;
      if (request.accepted) this.pendingPins.delete(address);
      cx.notify();
    });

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
    if (this.persist) {
      const choices = helperChoices();
      const stale = Object.keys(choices).filter(a => !addresses.has(a) && !(a in this.changed));
      if (stale.length) { for (const a of stale) delete choices[a]; saveHelperChoices(choices); }
    }
    if (this.persist) localStorage.setItem("agents.changed", JSON.stringify(this.changed));
  }

  row(t, a, { label, detail }, members, now, byPriority, folded, forced, position, attention, dragCtx = null) {
    const toggle = (_e, cx) => {
      cx.stop_propagation();
      saveHelperChoices({ ...helperChoices(), [a.address]: !folded });
      cx.notify();
    };
    const isCustom = Boolean(dragCtx);
    const inFolder = Boolean(dragCtx?.inFolder);
    const container = dragCtx?.container ?? null;
    const duration = age(now - this.changed[a.address].at);
    const machine = a.address.includes("/") ? a.address.split("/")[0] : null;
    const pic = appIcon(a.program, ICON, t);
    const full = byPriority || isCustom || a.pinned;
    const numbered = text => (/^\d+$/.test(text ?? "") ? `${a.program?.name ?? "Agent"} · tab ${text}` : text);
    const title = numbered(full ? detail ?? a.space_name ?? label : detail ?? (/^\d+$/.test(label) ? a.program?.name || label : label));
    const place = full && detail ? a.space_name : null;
    const helperStatus = members.reduce((top, kid) => urgency(kid.status) > urgency(top) ? kid.status : top, null);
    const info = machine ? this.machineInfo?.[machine] : null;
    const where = machine ? `on ${[info?.target, info?.host, machine].filter(Boolean).join(" · ")}` : "on this computer";
    const hints = hintsOn();
    const hint = hints && position <= 9 ? keyFor(`agent.select:${position}`) : null;
    const attentionKey = hints && attention ? keyFor("sheet-tabs-guarded.attention") : null;
    const live = this.live?.get(a.address);
    const doing = a.status === "blocked" ? live?.question ?? "Needs you" : a.status === "working" ? live?.tool ?? live?.activity ?? null : live?.stopped ? `Stopped: ${live.stopped}` : null;
    const red = a.status === "blocked" || Boolean(live?.stopped && a.status !== "working");
    const background = (live?.shells ?? 0) + (live?.agents ?? 0) + (live?.tasks ?? 0);
    const work = shared("deploys.work")?.agents?.[a.address] ?? null;
    const WORK_SHORT = { "PR open": "PR", "PR failing": "PR ✗", "PR conflict": "PR ✗", "deploy failed": "failed", "going live": "going", "in a build": "built" };
    const line = fitLine(this.width - 2 * 8 - 2 * ROW_PAD - INDENT - 4 - (inFolder ? 14 : 0), {
      machine: machine ? machineLabel(machine, this.machineInfo) : null, showName: full, place,
      model: live?.model ? shortModel(live.model) : null, effort: live?.effort ? effortText(live.effort) : null, effortMark: live?.effort ? effortMark(live.effort) : null,
      doing, blocked: red,
      work: work?.text ?? null, workShort: work ? WORK_SHORT[work.text] ?? work.text.replace(/ PRs open$/, " PR") : null,
      goal: live?.goal ? `goal${live.goal === "on" ? "" : ` ${live.goal}`}` : null,
      background: background > 0 ? `⧗${background}` : null,
      quota: live?.usage >= 70 ? `quota ${live.usage}%` : null,
      ctx: live?.ctx !== null && live?.ctx !== undefined ? `${live.ctx}%` : null,
    });
    const act = (el, id, tip, fn) => el.id(`${id}-${a.address}`).cursor_pointer().tooltip(tip)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); fn(cx); });
    const menu = (what, width, more) => () => openOverlay({ mod: "agent-menu", kind: "popup", width, props: { what, address: a.address, app: a.app ?? a.program?.key, ...more } });
    const line2 = h_flex().h(14).gap(5).items_center().text_size(LINE).min_w(0).overflow_hidden()
      .child(div().w(INDENT - 5).flex_none().pl(position > 9 ? 1 : 4).text_size(8.5).text_color(a.focused ? t.muted : t.dim).child(String(position)))
      .when(Boolean(machine), el => el.child(remoteChip(t, machine, this.machineInfo, !line.showName)))
      .when(Boolean(line.place), el => el.child(h_flex().flex_none().max_w(line.placeMax ?? 120).h(14).px(4).gap(3).items_center().rounded(4)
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

    const draggingSelf = isCustom && this.drag?.active && this.drag.kind === "agent" && this.drag.id === a.address;
    const dropTarget = isCustom && this.drag?.active && this.drag.kind === "agent" && this.drag.target?.kind === "agent" && this.drag.target.id === a.address ? this.drag.target : null;
    const showHoverControls = this.hovered === a.address && !this.drag?.active;

    let el = v_flex().relative().id(`agent-${a.address}`).px(ROW_PAD).py(3).gap(1).rounded(6).flex_none()
      .when(a.focused, r => r.bg(t.selected))
      .when(!this.drag?.active, r => r.hover(s => s.bg(t.hover)))
      .when(draggingSelf, r => r.opacity(0.45))
      .cursor_pointer()
      .tooltip([position <= 9 && !a.detached && keyFor(`agent.select:${position}`), a.detached ? `${a.space_name ? `${a.space_name} · ` : ""}background terminal (click to peek)` : a.space_name && `${a.space_name}${tabNumber(a) ? `, tab ${tabNumber(a)}` : ""}`, detail, where, statusWords(live)].filter(Boolean).join(" · "))
      .on_hover((over, cx) => {
        if (over) this.hovered = a.address;
        else if (this.hovered === a.address) this.hovered = null;
        cx.notify();
      })
      .on_mouse_down("right", (_e, cx) => {
        cx.stop_propagation();
        openOverlay({ mod: "menu-guarded", kind: "popup", width: 220, props: { tab: "pane", target: { terminal: a.address, pane: a.pane } } });
      });

    if (isCustom) {
      el = el
        .on_mouse_down("left", e => {
          this.drag = {
            kind: "agent",
            id: a.address,
            pane: a.pane,
            startX: e.position?.x ?? 0,
            startY: e.position?.y ?? 0,
            active: false,
            target: null,
          };
        })
        .on_mouse_move((e, cx) => {
          if (!this.drag || this.drag.kind !== "agent") return;
          if (this.drag.id === a.address) {
            if (this.drag.target !== null) {
              this.drag.target = null;
              cx.notify();
            }
            return;
          }
          const h = e.bounds?.height ?? 0;
          const y = e.local_position?.y ?? 0;
          const edge = h > 0 && y < h / 2 ? "before" : "after";
          this.setDragTarget({ kind: "agent", id: a.address, container, edge }, cx);
        })
        .on_mouse_up("left", (_e, cx) => {
          if (!this.drag) return;
          cx.stop_propagation();
          if (this.drag.kind === "agent" && this.drag.id === a.address && (!this.drag.active || !this.drag.target)) {
            this.drag = null;
            focusAgent(a);
            cx.notify();
            return;
          }
          this.commitDrag(cx);
        });
    } else {
      el = el.on_click(() => focusAgent(a));
    }

    return el
      .when(Boolean(dropTarget), r => r.child(
        div().absolute().left(4).right(4).h(2).rounded(1).bg(t.accent)
          .when(dropTarget.edge === "before", lineEl => lineEl.top(0))
          .when(dropTarget.edge === "after", lineEl => lineEl.bottom(0)),
      ))
      .child(h_flex().h(18).gap(7).items_center().text_size(TITLE)
        .when(Boolean(pic), r => r.child(div().id(`agent-icon-${a.address}`).flex_none().child(pic)
          .when(members.length > 0 && !forced, ic => ic
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_click(toggle))))
        .child(h_flex().flex_1().min_w(0).items_center().gap(5)
          .child(div().min_w(0).flex_1().truncate().text_color(a.status === "idle" && !a.focused ? t.muted : t.foreground).child(title)))
        .when(members.length > 0, r => r.child(h_flex().id(`helper-fold-${a.address}`).gap(2).flex_none().items_center()
          .text_size(SMALL).text_color(folded ? t[helperStatus] ?? t.dim : t.dim)
          .when(!forced, btn => btn.h(16).px(3).rounded(4).cursor_pointer()
            .hover(s => s.bg(t.hover).text_color(t.foreground))
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_click(toggle).tooltip(folded ? "Show helpers" : "Hide helpers"))
          .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(11))
          .when(folded, btn => btn.child(String(members.length)))))
        .when(showHoverControls && Boolean(a.detached), r => r.child(
          div().id(`kill-${a.address}`).p(2).rounded(4).flex_none().text_color(t.dim).cursor_pointer()
            .hover(s => s.bg(t.hover).text_color(t.blocked))
            .tooltip("Close background agent")
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_click((_e, cx) => {
              cx.stop_propagation();
              openOverlay({ mod: "close-pane-guard", kind: "dialog", width: 440, height: 220, props: { terminal: a.address } });
            })
            .child(svg("mods/workspace-chrome/x.svg").size(11))))
        .when(showHoverControls, r => r.child(
          div().id(`pin-${a.address}`).p(2).rounded(4).flex_none().text_color(t.dim).cursor_pointer()
            .hover(s => s.bg(t.hover).text_color(t.foreground))
            .tooltip(a.pinned ? "Unpin" : "Pin to the top")
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_click((_e, cx) => {
              cx.stop_propagation();
              this.togglePin(a, cx);
            })
            .child(svg(`mods/workspace-chrome/${a.pinned ? "pin-off" : "pin"}.svg`).size(11))))
        .when(Boolean(attentionKey), r => r.child(keycap({ ...t, accent: t.blocked }, attentionKey)))
        .when(Boolean(hint), r => r.child(keycap(t, hint)))
        .when(!showHoverControls && !hint, r => r.child(div().flex_none().text_size(SMALL).text_color(t.dim).child(duration)))
        .child(a.status === "blocked" ? div().id(`needs-${a.address}`).flex_none().cursor_pointer().hover(s => s.opacity(0.8))
          .tooltip("Answer here, without opening the tab")
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => { cx.stop_propagation(); run("mod.open", { name: "approvals" }); })
          .child(mark(t, a.status, byPriority && !a.pinned)) : mark(t, a.status, byPriority && !a.pinned)))
      .child(line2);
  }

  openFolder(a, machine, cx) {
    const cwd = panes().find(p => p.terminal === a.address)?.cwd ?? terminals().find(x => x.address === a.address)?.cwd;
    if (!machine && cwd) { exec("open", [cwd]).catch(() => notify({ title: `Couldn't open ${cwd}`, level: "error" })); return; }
    if (!a.pane) { run("terminal.peek", { terminal: a.address }); return; }
    run("pane.focus", { pane: a.pane });
    cx.timer.after(400, () => run("sheet-tabs-guarded.show-files"));
  }

  subRow(t, parent, { terminal: k, status, lines }, shown, listed, byPriority, { titles, paneByTerm, tabById, inFolder = false } = {}) {
    const pic = appIcon(k.program, 12, t);
    const pane = paneByTerm?.get(k.address) ?? null;
    const tab = pane ? tabById?.get(pane.tab) : null;
    const titled = titles?.get(k.address);
    const tabLabel = tab?.named && !/^\d+$/.test(tab.name) ? tab.name : null;
    const liveTitle = clean(k.title);
    const isPath = /^[~/]|^[A-Za-z]:\\/.test((k.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
    const telling = liveTitle && liveTitle !== k.address && liveTitle !== k.program?.name && !isPath && !liveTitle.includes("@") && liveTitle.toLowerCase() !== k.program?.key;
    const label = titled?.detail
      || pane?.name
      || tabLabel
      || k.name
      || (telling ? liveTitle : null)
      || k.labels?.["herdr.name"]
      || k.template
      || k.program?.name
      || k.address;
    const isShown = k.address === shown;
    const showHover = this.hovered === k.address && !this.drag?.active;
    const live = this.live?.get(k.address);
    const tip = [label, pane ? "in tab" : "background (click to peek)", statusWords(live)].filter(Boolean).join(" · ");
    return h_flex().id(`helper-${parent}-${k.address}`).h(23).pl(inFolder ? 14 : 22).pr(ROW_PAD).gap(4).rounded(6).flex_none().items_center().text_size(TITLE - 0.5)
      .when(isShown, el => el.bg(t.selected)).hover(s => s.bg(t.hover)).cursor_pointer()
      .tooltip(tip)
      .on_hover((over, cx) => {
        if (over) this.hovered = k.address;
        else if (this.hovered === k.address) this.hovered = null;
        cx.notify();
      })
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_mouse_down("right", (_e, cx) => {
        cx.stop_propagation();
        openOverlay({ mod: "menu-guarded", kind: "popup", width: 220, props: { tab: "pane", target: { terminal: k.address, pane: pane?.pane ?? null } } });
      })
      .on_click(() => {
        if (pane) run("pane.focus", { pane: pane.pane });
        else run(listed.has(k.address) ? "pane.focus" : "terminal.peek", { terminal: k.address });
      })
      .children(lines.map(line => div().self_start().mt(-4).w(9).h(15).mr(2).flex_none()
        .when(Boolean(line), el => el.border_l(1.5).border_color(t.input))
        .when(line === "└" || line === "├", el => el.border_b(1.5).rounded_bl(6))))
      .when(Boolean(pic), el => el.child(div().mr(3).flex_none().child(pic)))
      .child(div().flex_1().min_w(0).truncate().text_color(isShown ? t.foreground : t.muted).child(label))
      .when(showHover, el => el.child(
        div().id(`sub-kill-${k.address}`).p(2).rounded(4).flex_none().text_color(t.dim).cursor_pointer()
          .hover(s => s.bg(t.hover).text_color(t.blocked))
          .tooltip(pane ? "Close pane" : "Close sub-agent")
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => {
            cx.stop_propagation();
            openOverlay({
              mod: "close-pane-guard",
              kind: "dialog",
              width: 440,
              height: 220,
              props: pane ? { pane: pane.pane, tab: pane.tab } : { terminal: k.address },
            });
          })
          .child(svg("mods/workspace-chrome/x.svg").size(10)),
      ))
      .child(mark(t, status, byPriority));
  }

  folderHeader(t, folder, members) {
    const open = !folder.collapsed;
    const top = members.reduce((best, { state }) => urgency(state) > urgency(best) ? state : best, null);
    const blockedCount = members.filter(({ state }) => state === "blocked").length;
    const fill = folderColorFill(t, folder.color);
    const draggingSelf = this.drag?.active && this.drag.kind === "folder" && this.drag.id === folder.id;
    const agentDropOver = this.drag?.active && this.drag.kind === "agent" && this.drag.target?.kind === "folder-drop" && this.drag.target.id === folder.id;
    const folderDropOver = this.drag?.active && this.drag.kind === "folder" && this.drag.target?.kind === "folder-reorder" && this.drag.target.id === folder.id ? this.drag.target : null;
    const showEdit = this.hoveredFolder === folder.id && !this.drag?.active;

    return h_flex().relative().id(`agent-folder-${folder.id}`).mt(4).h(26).px(ROW_PAD).gap(6).flex_none().items_center()
      .rounded(7).cursor_pointer()
      .when(draggingSelf, el => el.opacity(0.45))
      .when(agentDropOver, el => el.bg(t.accent + "26").border_1().border_color(t.accent))
      .when(!agentDropOver && !this.drag?.active, el => el.hover(s => s.bg(t.hover)))
      .on_hover((over, cx) => {
        if (over) this.hoveredFolder = folder.id;
        else if (this.hoveredFolder === folder.id) this.hoveredFolder = null;
        cx.notify();
      })
      .on_mouse_down("left", e => {
        this.drag = {
          kind: "folder",
          id: folder.id,
          pane: null,
          startX: e.position?.x ?? 0,
          startY: e.position?.y ?? 0,
          active: false,
          target: null,
        };
      })
      .on_mouse_move((e, cx) => {
        if (!this.drag) return;
        if (this.drag.kind === "agent") {
          this.setDragTarget({ kind: "folder-drop", id: folder.id, container: folder.id, edge: "inside" }, cx);
        } else if (this.drag.kind === "folder") {
          if (this.drag.id === folder.id) {
            if (this.drag.target !== null) {
              this.drag.target = null;
              cx.notify();
            }
            return;
          }
          const h = e.bounds?.height ?? 0;
          const y = e.local_position?.y ?? 0;
          const edge = h > 0 && y < h / 2 ? "before" : "after";
          this.setDragTarget({ kind: "folder-reorder", id: folder.id, container: null, edge }, cx);
        }
      })
      .on_mouse_up("left", (_e, cx) => {
        if (!this.drag) return;
        cx.stop_propagation();
        if (this.drag.kind === "folder" && this.drag.id === folder.id && (!this.drag.active || !this.drag.target)) {
          this.drag = null;
          toggleFolderCollapsed(folder.id);
          cx.notify();
          return;
        }
        this.commitDrag(cx);
      })
      .on_mouse_down("right", (_e, cx) => {
        cx.stop_propagation();
        openOverlay({ mod: "sheet-side-guarded", kind: "popup", width: 216, props: { menu: "folder", folderId: folder.id } });
      })
      .when(Boolean(folderDropOver), el => el.child(
        div().absolute().left(4).right(4).h(2).rounded(1).bg(t.accent)
          .when(folderDropOver.edge === "before", lineEl => lineEl.top(0))
          .when(folderDropOver.edge === "after", lineEl => lineEl.bottom(0)),
      ))
      .child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(11).flex_none().text_color(t.dim))
      .child(svg("mods/workspace-chrome/folder.svg").size(13).flex_none().text_color(fill))
      .child(div().min_w(0).truncate().text_size(11.5).font_medium().text_color(open || top === "blocked" ? t.foreground : t.muted).child(folder.name))
      .child(div().flex_none().text_size(SMALL).text_color(t.dim).child(String(members.length)))
      .child(div().flex_1())
      .when(showEdit, el => el.child(
        div().id(`folder-edit-btn-${folder.id}`).p(3).rounded(4).flex_none().text_color(t.dim).cursor_pointer()
          .hover(s => s.bg(t.hover).text_color(t.foreground))
          .tooltip("Rename or style folder")
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => {
            cx.stop_propagation();
            openOverlay({ mod: "sheet-side-guarded", kind: "dialog", width: 400, props: { menu: "folder-edit", folderId: folder.id } });
          })
          .child(svg("mods/workspace-chrome/square-pen.svg").size(11))))
      .when(!open && blockedCount > 0, el => el.child(
        h_flex().h(15).px(5).flex_none().items_center().justify_center().rounded(4)
          .bg(t.blocked + "26").text_color(t.blocked).text_size(LINE).font_semibold()
          .child(`${blockedCount} needs you`)))
      .when(!open && blockedCount === 0 && top && top !== "idle", el => el.child(mark(t, top, true)));
  }

  emptyFolderRow(t, folder) {
    const dropOver = this.drag?.active && this.drag.kind === "agent" && this.drag.target?.kind === "folder-drop" && this.drag.target.id === folder.id;
    return h_flex().id(`agent-folder-empty-${folder.id}`).h(24).px(8).rounded(6).items_center()
      .text_size(10.5).text_color(dropOver ? t.foreground : t.dim)
      .when(dropOver, el => el.bg(t.accent + "1f").border_1().border_color(t.accent))
      .on_mouse_move((_e, cx) => {
        if (!this.drag || this.drag.kind !== "agent") return;
        this.setDragTarget({ kind: "folder-drop", id: folder.id, container: folder.id, edge: "inside" }, cx);
      })
      .on_mouse_up("left", (_e, cx) => {
        if (this.drag?.active) this.commitDrag(cx);
      })
      .child(dropOver ? "Drop to add here" : "Drag agents here");
  }

  renderCustom(t, pinned, rest, helpers, titles, positions, goesNext, now, shown, listed, subMeta) {
    const org = readOrg();
    const pinnedOrdered = orderByList(pinned, org.pinnedOrder);
    const restByAddr = new Map(rest.map(item => [item.agent.address, item]));
    const assigned = new Set();

    const folderBuckets = org.folders.map(folder => {
      const members = [];
      for (const addr of folder.agents) {
        const item = restByAddr.get(addr);
        if (item) {
          members.push(item);
          assigned.add(addr);
        }
      }
      return { folder, members };
    });

    const ungroupedRaw = rest.filter(item => !assigned.has(item.agent.address));
    const ungrouped = orderByList(ungroupedRaw, org.order);

    this.lastContainers = {
      pinned: pinnedOrdered.map(x => x.agent.address),
      folders: new Map(folderBuckets.map(({ folder, members }) => [folder.id, members.map(x => x.agent.address)])),
      ungrouped: ungrouped.map(x => x.agent.address),
    };

    const choices = helperChoices();
    const renderMembers = (items, container, inFolder) => items.flatMap(({ agent: a }) => {
      const kids = helpers.get(a.address);
      const forced = kids.some(k => k.status === "blocked" || k.terminal.address === shown);
      const folded = (choices[a.address] ?? layoutOptions().helpers === "folded") && !forced;
      return [
        this.row(t, a, titles.get(a.address), kids, now, false, folded, forced, positions.get(a.address), a.address === goesNext, { container, inFolder }),
        ...(folded ? [] : kids.map(k => this.subRow(t, a.address, k, shown, listed, false, { ...subMeta, inFolder }))),
      ];
    });

    const elements = [];

    if (pinnedOrdered.length > 0) {
      const open = !this.folded.has("pinned");
      const dropOver = this.drag?.active && this.drag.kind === "agent" && this.drag.target?.kind === "pinned-drop";
      elements.push(
        h_flex().id("agent-section-pinned").mt(3).h(21).px(ROW_PAD).gap(6).flex_none().items_center().text_size(SMALL)
          .text_color(t.dim).rounded(7).cursor_pointer()
          .when(dropOver, el => el.bg(t.accent + "26").border_1().border_color(t.accent))
          .when(!dropOver, el => el.hover(s => s.bg(t.hover)))
          .on_mouse_move((_e, cx) => {
            if (!this.drag || this.drag.kind !== "agent") return;
            this.setDragTarget({ kind: "pinned-drop", id: null, container: "__pinned__", edge: "after" }, cx);
          })
          .on_mouse_up("left", (_e, cx) => {
            if (this.drag?.active) { this.commitDrag(cx); return; }
          })
          .on_click((_e, cx) => {
            if (open) this.folded.add("pinned");
            else this.folded.delete("pinned");
            cx.notify();
          })
          .child(div().font_medium().truncate().child("Pinned"))
          .child(div().text_color(t.dim).child(String(pinnedOrdered.length)))
          .child(div().flex_1())
          .when(!open, el => el.child(svg("mods/workspace-chrome/chevron-right.svg").size(11).text_color(t.dim))),
      );
      if (open) elements.push(...renderMembers(pinnedOrdered, "__pinned__", false));
    }

    for (const { folder, members } of folderBuckets) {
      elements.push(this.folderHeader(t, folder, members));
      if (!folder.collapsed) {
        const guideColor = folder.color ? folderColorFill(t, folder.color) + "55" : t.border;
        const body = members.length > 0
          ? renderMembers(members, folder.id, true)
          : [this.emptyFolderRow(t, folder)];
        elements.push(
          v_flex().id(`agent-folder-body-${folder.id}`).ml(10).pl(4).border_l(1.5).border_color(guideColor).children(body),
        );
      }
    }

    const draggingAgent = this.drag?.active && this.drag.kind === "agent";
    const showUngroupedHeader = (folderBuckets.length > 0 || pinnedOrdered.length > 0) && (ungrouped.length > 0 || draggingAgent);
    if (showUngroupedHeader) {
      const open = !this.folded.has("ungrouped");
      const dropOver = draggingAgent && this.drag.target?.kind === "ungrouped-drop";
      elements.push(
        h_flex().id("agent-section-ungrouped").mt(5).h(21).px(ROW_PAD).gap(6).flex_none().items_center().text_size(SMALL)
          .text_color(dropOver ? t.foreground : t.dim).rounded(7).cursor_pointer()
          .when(dropOver, el => el.bg(t.accent + "26").border_1().border_color(t.accent))
          .when(!dropOver, el => el.hover(s => s.bg(t.hover)))
          .on_mouse_move((_e, cx) => {
            if (!this.drag || this.drag.kind !== "agent") return;
            this.setDragTarget({ kind: "ungrouped-drop", id: null, container: null, edge: "before" }, cx);
          })
          .on_mouse_up("left", (_e, cx) => {
            if (this.drag?.active) { this.commitDrag(cx); return; }
          })
          .on_click((_e, cx) => {
            if (open) this.folded.add("ungrouped");
            else this.folded.delete("ungrouped");
            cx.notify();
          })
          .child(div().font_medium().truncate().child(dropOver ? "Drop to ungroup" : "Ungrouped"))
          .when(ungrouped.length > 0, el => el.child(div().text_color(t.dim).child(String(ungrouped.length))))
          .child(div().flex_1())
          .when(!open, el => el.child(svg("mods/workspace-chrome/chevron-right.svg").size(11).text_color(t.dim))),
      );
      if (open) elements.push(...renderMembers(ungrouped, null, false));
    } else if (ungrouped.length > 0) {
      elements.push(...renderMembers(ungrouped, null, false));
    }

    if (draggingAgent) {
      const endDrop = this.drag.target?.kind === "ungrouped-end";
      elements.push(
        h_flex().id("agent-drop-end").mt(4).h(26).px(ROW_PAD).rounded(6).flex_none().items_center()
          .text_size(10.5).text_color(endDrop ? t.foreground : t.dim)
          .when(endDrop, el => el.bg(t.accent + "1f").border_1().border_color(t.accent))
          .on_mouse_move((_e, cx) => {
            if (!this.drag || this.drag.kind !== "agent") return;
            this.setDragTarget({ kind: "ungrouped-end", id: null, container: null, edge: "after" }, cx);
          })
          .on_mouse_up("left", (_e, cx) => {
            if (this.drag?.active) this.commitDrag(cx);
          })
          .child(endDrop ? "Drop at end" : ""),
      );
    }

    return elements;
  }

  rows(t, rail, width = 240) {
    this.width = width;
    const all = terminals();
    if (this.persist) this.restorePins(all);
    const list = allAgents().map(agent => {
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
      const p = parentOf(k);
      if (!p || p === k.address || k.state !== "live") continue;
      if (!families.has(p)) families.set(p, []);
      families.get(p).push(k);
    }
    const tree = (parent, lead = [], seen = new Set([parent])) => {
      const members = (families.get(parent) ?? []).filter(k => !seen.has(k.address));
      return members.flatMap((k, i) => {
        const last = i === members.length - 1;
        const status = listed.get(k.address) ?? (k.status === "error" ? "blocked" : k.status === "done" ? "idle" : k.status);
        const nextSeen = new Set(seen);
        nextSeen.add(k.address);
        return [{ terminal: k, status, lines: [...lead, last ? "└" : "├"] }, ...tree(k.address, [...lead, last ? "" : "│"], nextSeen)];
      });
    };
    const helpers = new Map(list.map(a => [a.address, tree(a.address)]));
    const nested = new Set([...helpers.values()].flatMap(ks => ks.map(k => k.terminal.address)));
    const status = a => [a.status, ...helpers.get(a.address).map(k => k.status === "done" ? "idle" : k.status)]
      .reduce((top, next) => urgency(next) > urgency(top) ? next : top, null);
    const now = Date.now();
    this.track(list, now);
    const top = list.filter(a => rail || a.pinned || !nested.has(a.address)).map(a => ({ agent: a, state: status(a) }));

    const mode = agentSortMode();
    const isCustom = mode === "custom";
    const byPriority = mode === "priority";

    if (byPriority) {
      top.sort((a, b) => urgency(b.state) - urgency(a.state)
        || this.changed[b.agent.address].at - this.changed[a.agent.address].at
        || b.agent.seq - a.agent.seq);
    }

    const pinned = top.filter(item => item.agent.pinned);
    const rest = top.filter(item => !item.agent.pinned);

    let ordered;
    if (isCustom) {
      const org = readOrg();
      const pinnedOrd = orderByList(pinned, org.pinnedOrder);
      const restByAddr = new Map(rest.map(item => [item.agent.address, item]));
      const assigned = new Set();
      const inFolders = [];
      for (const f of org.folders) {
        for (const addr of f.agents) {
          const item = restByAddr.get(addr);
          if (item) {
            inFolders.push(item);
            assigned.add(addr);
          }
        }
      }
      const ungrouped = orderByList(rest.filter(item => !assigned.has(item.agent.address)), org.order);
      ordered = [...pinnedOrd, ...inFolders, ...ungrouped];
    } else {
      ordered = [...pinned, ...rest];
    }

    setAgentOrder(ordered.map(({ agent }) => agent.address));

    if (rail) return ordered.map(({ agent: a }, i) => h_flex().flex_none().justify_center().child(h_flex().id(`agent-${a.address}`).w(36).h(26).px(1).gap(3)
      .rounded(6).flex_none().items_center().when(a.focused, el => el.bg(t.selected)).hover(s => s.bg(t.hover))
      .tooltip(`${a.space_name ?? "Background"} · ${a.tab_name}`).on_click(() => focusAgent(a))
      .child(h_flex().flex_1().min_w(0).justify_end().child((hintsOn() && i < 9 ? (() => { const k = keyFor(`agent.select:${i + 1}`); return k ? keycap(t, k.replace(/[⌘⌥⌃⇧]/g, "")) : null; })() : null)
        ?? appIcon(a.program, 15, t) ?? div().text_color(a.focused ? t.foreground : t.muted).child(String(i + 1))))
      .child(mark(t, a.status, true))));

    const titles = labelsFor(list);
    publishNames(titles);
    const f = focused();
    const shown = f?.terminal ?? f?.agent ?? null;
    const paneByTerm = new Map(panes().filter(p => p.terminal).map(p => [p.terminal, p]));
    const tabById = new Map(spaces().flatMap(s => s.tabs).map(tab => [tab.id, tab]));
    const subMeta = { titles, paneByTerm, tabById };
    const positions = new Map(ordered.map(({ agent }, i) => [agent.address, i + 1]));
    const goesNext = nextAttention()?.address;

    if (isCustom) {
      return this.renderCustom(t, pinned, rest, helpers, titles, positions, goesNext, now, shown, listed, subMeta);
    }

    const groups = pinned.length ? [{ id: "pinned", label: "Pinned", members: pinned }] : [];
    for (const item of rest) {
      const { agent, state } = item;
      const section = state ?? "idle";
      const id = byPriority ? `status-${section}` : `space-${agent.space ?? "detached"}`;
      if (groups.at(-1)?.id === id) groups.at(-1).members.push(item);
      else groups.push({ id, label: byPriority ? sections[section] : (agent.space ? agent.space_name : "Background"), members: [item], state: byPriority ? section : null });
    }
    return groups.flatMap(({ id, label, members, state }) => {
      const idle = state === "idle";
      const open = idle ? this.idleOpen : !this.folded.has(id);
      const topStatus = members.reduce((best, { agent }) => urgency(agent.status) > urgency(best) ? agent.status : best, null);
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
        .when(!open && !byPriority && topStatus && topStatus !== "idle", el => el.child(mark(t, topStatus, true)))
        .when(!open || idle, el => el.child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(11).text_color(t.dim)));
      const choices = helperChoices();
      return [header, ...(open ? members.flatMap(({ agent: a }) => {
        const kids = helpers.get(a.address);
        const forced = kids.some(k => k.status === "blocked" || k.terminal.address === shown);
        const folded = (choices[a.address] ?? layoutOptions().helpers === "folded") && !forced;
        return [this.row(t, a, titles.get(a.address), kids, now, byPriority, folded, forced, positions.get(a.address), a.address === goesNext, null),
          ...(folded ? [] : kids.map(k => this.subRow(t, a.address, k, shown, listed, byPriority, subMeta)))];
      }) : [])];
    });
  }
}
