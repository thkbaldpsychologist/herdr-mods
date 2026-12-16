// The "Running" page: servers, simulators and emulators on every machine, whose they are, and Stop.
// Looked at only while the page is open; nothing of it is kept on disk. A row's owner is the Herdr
// terminal that started the program (HC_TERMINAL_ID in its environment), not a guess.
import { div, svg, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { agents, appHome, closeOverlay, exec, hc, machines, panes, run, spaces, terminals } from "herdr";
import { openLink } from "./github.js";
import { Checks } from "./checks.js";
import { titleOf } from "./names.js";
import { redact } from "./redact.js";
import { SCAN, STOP, WHO } from "./scan.js";

const DAY = 86400000;
const on = (address) => (address.includes("/") ? address.slice(0, address.lastIndexOf("/")) : "");   // its machine, "" = this Mac
const base = (path) => (path ?? "").split("/").filter(Boolean).at(-1) ?? "";
const size = (kb) => (kb > 1048576 ? `${(kb / 1048576).toFixed(1)} GB` : `${Math.max(1, Math.round(kb / 1024))} MB`);
const ago = (ms) => { const m = Math.max(0, Math.round(ms / 60000)); return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`; };

// What a program is, in words: [name, "server" | "helper" | "app"]. Helpers are tools that other tools start.
function kindOf(s) {
  const c = s.cmd, t = `${s.topCmd} ${c}`;
  if (/\biproxy\b/.test(c)) return ["iPhone port forward (Flutter)", "helper"];
  if (/(^|\/)adb\b/.test(c)) return ["Android bridge (adb)", "helper"];
  if (/qemu-system|netsimd|\/emulator\//.test(c)) return ["Android emulator", "app"];   // it has its own row above
  if (/agent-browser/.test(c)) return ["Agent's browser", "helper"];
  if (/(^|\/)ssh\s/.test(c)) return ["SSH tunnel", "helper"];
  if (/gradle/i.test(`${c} ${s.cwd}`) && /java/.test(c)) return ["Gradle daemon", "helper"];
  if (/dart\b.*(language-server|tooling-daemon|devtools|development-service)/.test(c)) return ["Dart tools (Flutter)", "helper"];
  if (/vnc/i.test(c)) return ["Remote desktop (VNC)", "helper"];
  if (/remote-debugging-port/.test(c)) return ["Chrome, controlled by a program", "helper"];
  if (/herdr/i.test(`${s.unit?.name} ${s.cwd}`)) return ["Herdr itself", "app"];
  if (!/Python\.app/.test(c) && /^\/(System|usr\/libexec|Library|Applications)\//.test(c) || /Application Support|\.app\/Contents\/MacOS\//.test(`${c.split(" -")[0]} ${s.cwd}`) && !/Python\.app/.test(c)) return [base(c.split(" -")[0]), "app"];
  const known = [[/next-server|\bnext\b.*(dev|start)/, "Next.js"], [/\bvite\b/, "Vite"], [/storybook/, "Storybook"], [/sanity/, "Sanity Studio"], [/http\.server/, "Python file server"], [/uvicorn|fastapi/, "FastAPI"], [/flask/, "Flask"], [/flutter|dart\b/, "Flutter"], [/postgres/, "PostgreSQL"], [/redis-server/, "Redis"], [/\bnx\b/, "Nx"], [/wrangler|workerd/, "Cloudflare worker"], [/jupyter/, "Jupyter"]];
  const hit = known.find(([re]) => re.test(t));
  if (hit) return [hit[1], "server"];
  const script = c.split(/\s+/).slice(1).find((w) => /\.(m?[jt]s|py|rb|sh)$/.test(w));
  return [[base(c.split(/\s+/)[0]).replace(/\.exe$/, ""), script && base(script)].filter(Boolean).join(" "), "server"];
}

export class Running {
  constructor(view) {
    this.view = view;          // lends its button(), link(), panel(), heading()
    this.found = new Map();    // machine ("" = this Mac) -> { scan, at, error }
    this.names = { "": "This Mac" };
    this.open = null;          // { key, what: "details" | "stop", busy, error, force, shot }
    this.more = false;
    this.busy = new Set();
    this.who = new Map();      // machine:pid or phone id + start -> { title, agent, term } or null
    this.lookAt = 0;
    this.checks = new Checks(this);
  }

  // Called every few seconds by the window; does something only while the page is shown.
  tick(cx, now = false, again = false) {
    if (!now && Date.now() - this.lookAt < 10000) return;
    this.lookAt = Date.now();
    for (const m of machines()) if (m.layout === "ready" || m.name === null) {
      this.scan(cx, m.name ?? "");
      if (this.view.page === "running") this.checks.look(cx, m.name ?? "", again);
    }
    if (!this.named) {
      this.named = true;
      cx.spawn(async (cx) => {
        const list = JSON.parse((await hc(["machine", "ls"])).stdout).machines ?? [];
        for (const m of list) { this.names[m.name] = m.target && !m.target.includes("@") ? m.target : m.name; (this.targets ??= {})[m.name] = m.target; }
        cx.notify();
      });
    }
  }

  scan(cx, machine) {
    if (this.busy.has(machine)) return;
    this.busy.add(machine);
    cx.spawn(async (cx) => {
      try {
        const r = await exec("python3", ["-I", "-c", SCAN], { on: machine || null, timeout: 25000 });
        if (r.code !== 0) throw new Error(r.stderr.trim().split("\n").at(-1) || "The look failed");
        const scan = JSON.parse(r.stdout);
        this.found.set(machine, { scan, at: Date.now(), error: null });
        this.ask(cx, machine, scan);
      } catch (e) { this.found.set(machine, { ...(this.found.get(machine) ?? {}), error: String(e.message ?? e).slice(0, 160) }); }
      this.busy.delete(machine);
      cx.notify();
    });
  }

  key(machine, x) { return `${machine}:${x.pid ?? x.id}:${x.at}`; }

  // Once per program that doesn't carry its terminal: which conversation ran the command that started it.
  ask(cx, machine, scan) {
    const list = [...scan.phones, ...scan.servers.filter((s) => !s.agent && !s.unit && kindOf(s)[1] !== "app")].filter((x) => !x.term && x.at && Date.now() / 1000 - x.at < 14 * 86400 && !this.who.has(this.key(machine, x)));
    if (!list.length) return;
    for (const x of list) this.who.set(this.key(machine, x), null);
    const items = list.map((x) => ({ id: this.key(machine, x), at: x.at, words: [x.id, x.name, ...(x.ports ?? []).map((p) => String(p.port)), base(x.cwd), base(x.repo)].filter((w) => w && w.length > 2) }));
    cx.spawn(async (cx) => {
      const r = await exec("python3", ["-I", "-c", WHO, JSON.stringify(items)], { on: machine || null, timeout: 60000 }).catch(() => null);
      if (r?.code === 0) for (const [k, v] of Object.entries(JSON.parse(r.stdout))) this.who.set(k, v);
      cx.notify();
    });
  }

  // { text, go, icon, closed } for the terminal that started it, else the agents working in its folder.
  owner(machine, x) {
    const who = this.who.get(this.key(machine, x));
    if (!x.term && who?.term) x = { ...x, term: who.term };
    else if (!x.term && who?.title) {
      // A Codex chat doesn't tell which terminal it is in; its tab carries the chat's title.
      const a = agents().find((y) => on(y.address) === machine && titleOf(y.address) === who.title);
      if (a) return { text: `${who.title} · ${a.space_name}`, go: a.address, program: a.program };
    }
    if (!x.term && who) return { text: `opened by “${who.title ?? (who.agent === "codex" ? "a Codex chat" : "a Claude chat")}”, closed now`, closed: true };
    const address = x.term && !x.session ? (machine ? `${machine}/${x.term}` : x.term) : null;
    if (address) {
      const a = agents().find((y) => y.address === address), t = terminals().find((y) => y.address === address && (y.state ?? "live") === "live");
      const space = a && spaces().find((s) => s.tabs.some((tab) => tab.id === a.tab));
      if (a || t) return { text: [titleOf(address), space?.name].filter(Boolean).join(" · "), go: address, program: a?.program ?? t?.program };
      return { text: "started in a tab that is closed now", closed: true };
    }
    if (x.unit) return { text: `background service “${x.unit.name}”` };
    const near = x.repo ? agents().filter((a) => on(a.address) === machine && (terminals().find((t) => t.address === a.address)?.cwd ?? "").startsWith(x.repo)) : [];
    if (near.length === 1) return { text: `same folder as ${titleOf(near[0].address)}`, go: near[0].address, program: near[0].program };
    return { text: x.repo ? `project ${base(x.repo)}` : "not started from Herdr" };
  }

  show(address) {
    closeOverlay(this.view.overlay);
    const p = panes().find((x) => x.terminal === address) ?? agents().find((x) => x.address === address);
    if (p?.pane) run("pane.focus", { pane: p.pane }); else run("terminal.peek", { terminal: address });
  }

  toggle(cx, key, what) { this.open = this.open?.key === key && this.open.what === what ? null : { key, what, error: null, busy: false }; cx.notify(); }

  // Runs one action of the opened row; keeps its panel up with the reason when it fails.
  act(cx, machine, fn) {
    const open = this.open;
    if (!open || open.busy) return;
    open.busy = true; open.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try { await fn(open); if (this.open === open && !open.keep) this.open = null; }
      catch (e) { open.error = String(e.message ?? e); }
      open.busy = false;
      this.scan(cx, machine);
      cx.notify();
    });
  }

  async stopServer(machine, s, open) {
    const on = machine || null;
    if (s.unit?.mine) {
      const r = await exec("systemctl", ["--user", "stop", `${s.unit.name}.service`], { on, timeout: 30000 });
      if (r.code !== 0) throw new Error(r.stderr.trim().split("\n").at(-1) || "systemd didn't stop it.");
      return;
    }
    const r = JSON.parse((await exec("python3", ["-I", "-c", STOP, String(s.top), s.topStart, open.force ? "kill" : "term"], { on, timeout: 20000 })).stdout);
    if (r.error) throw new Error(r.error);
    if (!r.gone) { open.force = true; throw new Error(`It didn't stop when asked (${r.left} still running). You can force it: unsaved work in it is lost.`); }
  }

  async stopPhone(p) {
    const r = p.kind === "ios" ? await exec("xcrun", ["simctl", "shutdown", p.id], { timeout: 60000 }) : await exec(p.adb, ["-s", p.id, "emu", "kill"], { timeout: 30000 });
    if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim().split("\n").at(-1) || "It didn't stop.");
  }

  // Open for more than a day, nobody connected, and not started by a tab that still exists: [machine, item, name].
  forgotten() {
    const out = [];
    for (const [m, f] of this.found) {
      if (f.error || !f.scan) continue;
      const old = (x) => x.at && Date.now() - x.at * 1000 > DAY;
      const orphan = (x) => { const o = this.owner(m, x); return o.closed || !x.term; };
      for (const p of f.scan.phones) if (old(p) && orphan(p) && !p.apps.length && (p.kind === "ios" || p.emulator)) out.push({ m, phone: p, name: p.name, at: p.at });
      for (const s of f.scan.servers) {
        const [name, kind] = kindOf(s);
        if (s.agent || s.unit || s.links || kind === "app" || !old(s) || !orphan(s) || /adb|tunnel|VNC|Chrome/.test(name)) continue;
        out.push({ m, server: s, name: `${name} in ${base(s.repo ?? s.cwd) || "/"}`, at: s.at });
      }
    }
    return out;
  }

  // One at a time, each checked again by STOP; the ones that stay are named.
  async stopAll(list) {
    const left = [];
    for (const x of list) {
      try { await (x.phone ? this.stopPhone(x.phone) : this.stopServer(x.m, x.server, {})); } catch { left.push(x); }
    }
    if (this.open?.what === "cleanup") this.open.list = left.length ? left : list;
    if (left.length) throw new Error(`Still running: ${left.map((x) => x.name).join(", ")}. Use its own Stop button to see why.`);
  }

  cleanup(t) {
    const list = this.open?.what === "cleanup" ? this.open.list : this.forgotten();
    if (!list.length) return null;
    const v = this.view, ink = t.ansi3 ?? t.accent, isOpen = this.open?.what === "cleanup", mem = list.reduce((n, x) => n + ((x.phone ?? x.server).rss ?? 0), 0);
    return v_flex().px(16).py(10).gap(6).border_b_1().border_color(t.border).bg(`${ink}14`)
      .child(h_flex().gap(10).items_center()
        .child(v_flex().flex_1().min_w(0).gap(2).child(div().text_size(13).font_semibold().text_color(ink).child(`Probably forgotten: ${list.length}, using ${size(mem)}`))
          .child(div().text_size(11.5).text_color(t.muted).child("Open for more than a day, nobody connected, and no open tab started them.")))
        .child(v.button(t, "cleanup", "Stop these…", (cx) => { this.open = isOpen ? null : { key: "cleanup", what: "cleanup", list, busy: false, error: null }; cx.notify(); }, { on: isOpen })))
      .when(isOpen, (el) => el.child(v.panel(t, [
        v_flex().gap(3).children(list.map((x) => h_flex().gap(8).child(div().flex_1().min_w(0).truncate().child(x.name)).child(div().flex_none().text_color(t.dim).child(`${this.names[x.m] ?? x.m} · ${ago(Date.now() - x.at * 1000)} · ${size((x.phone ?? x.server).rss)}`)))),
        h_flex().gap(8).child(v.button(t, "cleanup-yes", this.open.busy ? "Stopping…" : `Stop all ${list.length}`, (cx) => this.act(cx, "", async () => { await this.stopAll(list); for (const m of this.found.keys()) if (m) this.scan(cx, m); }), { ink: t.ansi1 ?? t.blocked, off: this.open.busy }))
          .child(v.button(t, "cleanup-no", "Cancel", (cx) => { this.open = null; cx.notify(); }, { off: this.open.busy })),
      ], this.open.error)));
  }

  // A picture of the phone's screen, kept outside the mods (a file written in there reloads them).
  shoot(cx, p) {
    const open = this.open, name = `shots/phone-${Date.now()}.png`, path = `${appHome()}/${name}`;
    cx.spawn(async (cx) => {
      await exec("sh", ["-c", 'mkdir -p "$1/shots" && find "$1/shots" -name "phone-*.png" -mmin +5 -delete', "sh", appHome()]).catch(() => {});
      const r = p.kind === "ios" ? await exec("xcrun", ["simctl", "io", p.id, "screenshot", path], { timeout: 20000 }).catch(() => null)
        : await exec("sh", ["-c", '"$1" -s "$2" exec-out screencap -p > "$3"', "sh", p.adb, p.id, path], { timeout: 20000 }).catch(() => null);
      const dim = r?.code === 0 ? await exec("sips", ["-g", "pixelWidth", "-g", "pixelHeight", path]).catch(() => null) : null;
      const [w, h] = [...(dim?.stdout ?? "").matchAll(/pixel(?:Width|Height): (\d+)/g)].map((m) => Number(m[1]));
      open.shot = w && h ? { name, w, h } : { failed: true };
      cx.notify();
    });
  }

  // In the browser. One that only listens inside another machine is reached through an ssh tunnel,
  // which ends by itself after 4 hours (later if a page still uses it).
  browse(cx, machine, port) {
    if (!machine) { openLink(`http://localhost:${port.port}`); return; }
    if (!/^(127\.|::1|localhost)/.test(port.host)) { openLink(`http://${/^[\d.]+$/.test(port.host) && port.host !== "0.0.0.0" ? port.host : machine}:${port.port}`); return; }
    const target = this.targets?.[machine] ?? machine, n = String(port.port);
    this.note = null;
    cx.spawn(async (cx) => {
      const up = (this.found.get("")?.scan?.servers ?? []).find((s) => s.ports.some((p) => p.port === port.port));
      const ours = up && kindOf(up)[0] === "SSH tunnel" && up.cmd.includes(`:${n}:`);
      const r = ours ? { code: 0 } : up ? { code: 1 } : await exec("sh", ["-c", 'ssh -f -o ServerAliveInterval=20 -o BatchMode=yes -o ControlPath=none -o ExitOnForwardFailure=yes -L "127.0.0.1:$2:127.0.0.1:$2" "$1" sleep 14400 >/dev/null 2>&1 </dev/null', "sh", target, n], { timeout: 20000 }).catch(() => ({ code: 1 }));
      if (r.code === 0) openLink(`http://localhost:${n}`);
      else this.note = up ? `Port ${n} is already used on this Mac by ${kindOf(up)[0]}. Stop that first to open this one.` : `Couldn't reach port ${n} on ${this.names[machine] ?? machine}.`;
      this.scan(cx, "");
      cx.notify();
    });
  }

  // Brings its window to the front; a phone on a cable, or an emulator without a window, is mirrored with scrcpy
  // (it counts as open when it's still there after 4 seconds). Xcode 27 has Device Hub instead of the Simulator app, and its link picks the device.
  openPhone(cx, p) {
    this.note = null;
    cx.spawn(async (cx) => {
      const r = await (p.kind === "ios"
        ? exec("sh", ["-c", 'open "devices://device/open?id=$1" || open -a Simulator --args -CurrentDeviceUDID "$1"', "sh", p.id], { timeout: 20000 })
        : !p.window ? exec("sh", ["-c", 'ADB="$1" nohup "$2" -s "$3" --no-audio --window-title "$4" >/dev/null 2>&1 & p=$!; sleep 4; kill -0 $p', "sh", p.adb, p.mirror, p.id, p.name], { timeout: 20000 })
        : exec("osascript", ["-l", "JavaScript", "-e", 'ObjC.import("AppKit"); function run(a) { if (!$.NSRunningApplication.runningApplicationWithProcessIdentifier(Number(a[0])).activateWithOptions(3)) throw new Error("no window"); }', String(p.pid)], { timeout: 20000 })).catch(() => ({ code: 1 }));
      if (r.code !== 0) this.note = `Couldn't open ${p.name}'s window. “Look” still shows its screen.`;
      cx.notify();
    });
  }

  // ---- drawing --------------------------------------------------------------------------------

  ownerChip(t, o, key) {
    return h_flex().id(`own-${key}`).min_w(0).gap(5).items_center().text_size(11.5).text_color(o.closed ? t.ansi3 ?? t.accent : t.muted)
      .when(Boolean(o.go), (el) => el.cursor_pointer().tooltip("Go to its tab").hover((s) => s.text_color(t.accent)).on_click(() => this.show(o.go)))
      .when(Boolean(o.program?.icon), (el) => el.child(o.program.tint ? svg(o.program.icon).size(11).flex_none().text_color(t.foreground) : image(o.program.icon).size(11).flex_none()))
      .child(div().min_w(0).truncate().child(o.text));
  }

  // `press`: [what a click on the title does, its tooltip]
  row(t, key, { ink, title, what, started, meta, owner, buttons, panel, times, press }) {
    const v = this.view;
    return v_flex().id(`run-${key}`).px(16).py(8).border_b_1().border_color(t.border)
      .child(h_flex().gap(10).items_start()
        .child(div().mt(5).size(8).flex_none().rounded_full().bg(ink))
        .child(v_flex().flex_1().min_w(0).gap(2)
          .child(h_flex().gap(7).items_center().child(press ? v.press(t, div().min_w(0).truncate().text_size(13).font_semibold().child(title), `title-${key}`, ...press) : div().min_w(0).truncate().text_size(13).font_semibold().child(title)).child(div().flex_none().text_size(11.5).text_color(t.dim).child(what)))
          .child(h_flex().gap(8).items_center().text_size(11.5).child(this.ownerChip(t, owner, key))
            .children((times ?? [[`started ${ago(Date.now() - started)}`, Date.now() - started > 3 * DAY ? t.ansi3 ?? t.accent : t.dim], [meta, t.dim]]).filter(([text]) => text).map(([text, color]) => div().flex_none().text_color(color).child(text)))))
        .child(h_flex().gap(6).flex_none().children(buttons.map(([id, text, fn, o]) => v.button(t, `${id}-${key}`, text, fn, o)))))
      .when(Boolean(panel), (el) => el.child(panel));
  }

  stopPanel(t, key, text, label, fn, machine) {
    const o = this.open, v = this.view;
    return v.panel(t, [div().child(text), h_flex().gap(8)
      .child(v.button(t, `stop-yes-${key}`, o.busy ? "Stopping…" : o.force ? "Force it to stop" : label, (cx) => this.act(cx, machine, fn), { ink: t.ansi1 ?? t.blocked, off: o.busy }))
      .child(v.button(t, `stop-no-${key}`, "Cancel", (cx) => this.toggle(cx, key, o.what), { off: o.busy }))], o.error);
  }

  // A folder on this Mac opens in Finder.
  folder(t, key, machine, path, text = path) {
    return machine || !path?.startsWith("/") ? text : h_flex().child(this.view.press(t, div().min_w(0).truncate().child(text), `folder-${key}`, () => { exec("open", [path]).catch(() => {}); }, "Open in Finder"));
  }

  facts(t, list) {
    return v_flex().gap(3).children(list.filter(([, x]) => x).map(([name, x]) => h_flex().gap(8).items_start().child(div().w(64).flex_none().text_color(t.dim).child(name)).child(div().flex_1().min_w(0).child(x))));
  }

  server(t, machine, s) {
    const key = `${machine}:${s.pid}`, [name] = kindOf(s), isOpen = this.open?.key === key ? this.open.what : null;
    const home = this.found.get(machine).scan.home, short = (p) => (p ?? "").replace(home, "~");
    const folder = s.repo ? [base(s.repo), s.cwd?.slice(s.repo.length + 1)].filter(Boolean).join("/") : s.cwd && s.cwd !== "/" && s.cwd !== home ? base(s.cwd) : name;
    const canStop = !s.unit || s.unit.mine, web = kindOf(s)[1] === "server" && !/SQL|Redis/.test(name);
    const port = s.ports[0], more = s.ports.length > 1 ? ` +${new Set(s.ports.map((p) => p.port)).size - 1}` : "";
    const panel = isOpen === "stop" ? this.stopPanel(t, key, s.unit ? `Stops the background service “${s.unit.name}” on ${this.names[machine] ?? machine}. It may start again after a restart of the machine.` : `Stops ${name} on port ${port.port}${s.count > 1 ? ` and the ${s.count - 1} other program${s.count > 2 ? "s" : ""} it started` : ""}.`, "Stop it", (o) => this.stopServer(machine, s, o), machine)
      : isOpen === "details" ? this.view.panel(t, [this.facts(t, [["Command", redact(s.topCmd)], ["Folder", this.folder(t, key, machine, s.cwd, short(s.cwd))], ["Ports", !web ? s.ports.map((p) => `${p.host}:${p.port}`).join(", ") : h_flex().gap(10).flex_wrap().children(s.ports.map((p, i) => this.view.press(t, div().child(`${p.host}:${p.port}`), `port-${key}-${i}`, (cx) => this.browse(cx, machine, p), "Open in the browser")))], ["Process", `${s.pid}${s.top !== s.pid ? `, started by ${s.top}` : ""}, ${s.count} in all, CPU ${s.cpu}%`]])]) : null;
    return this.row(t, key, {
      press: web ? [(cx) => this.browse(cx, machine, port), "Open in the browser"] : [(cx) => this.toggle(cx, key, "details"), "Details"],
      ink: t.ansi2 ?? t.accent, title: folder, what: `${name === folder ? "" : `${name} · `}port ${port.port}${more}`.trim(), started: s.at * 1000, meta: `${size(s.rss)}${s.links ? " · in use" : ""}`, owner: this.owner(machine, s), panel,
      buttons: [...(web ? [["open", "Open", (cx) => this.browse(cx, machine, port), {}]] : []), ["details", "Details", (cx) => this.toggle(cx, key, "details"), { on: isOpen === "details" }],
        ["stop", "Stop…", (cx) => this.toggle(cx, key, "stop"), { off: !canStop, on: isOpen === "stop", tip: canStop ? null : "The system runs this one; it can't be stopped from here." }]],
    });
  }

  phone(t, machine, p) {
    const key = `phone:${p.id}`, isOpen = this.open?.key === key ? this.open.what : null, o = this.open, real = p.kind === "android" && !p.emulator;
    const shut = Boolean(machine) || (p.kind === "android" && !p.window && !p.mirror);   // no window to bring up
    const look = (cx) => { this.toggle(cx, key, "details"); if (this.open) this.shoot(cx, p); };
    const pic = isOpen === "details" && o.shot?.name ? Math.min(1, 330 / o.shot.h) : 0;
    const panel = isOpen === "stop" ? this.stopPanel(t, key, `Shuts down ${p.name}. Apps and data on it stay.`, "Shut it down", () => this.stopPhone(p), machine)
      : isOpen === "details" ? this.view.panel(t, [h_flex().gap(14).items_start()
        .child(pic ? div().id(`pic-${key}`).flex_none().when(!shut, (el) => el.cursor_pointer().tooltip("Opens its window").on_click((_e, cx) => this.openPhone(cx, p))).child(image(o.shot.name).w(o.shot.w * pic).h(o.shot.h * pic).rounded(8)) : div().w(150).flex_none().text_color(t.dim).child(o.shot?.failed ? "No picture of its screen." : "Taking a picture…"))
        .child(this.facts(t, [["System", p.os], ["App", p.apps.join(", ") || "none open"], ["ID", p.id], ["Used by", p.by && redact(p.by)]]))]) : null;
    return this.row(t, key, {
      press: shut ? [look, "Look at its screen"] : [(cx) => this.openPhone(cx, p), p.kind === "android" && !p.window ? "Shows its screen here" : "Opens its window"],
      ink: t.ansi2 ?? t.accent, title: p.name, what: real ? "phone on a cable" : p.kind === "ios" ? `${p.os} simulator` : "Android emulator", started: p.at ? p.at * 1000 : Date.now(), meta: [p.apps[0] ?? "no app open", p.rss ? size(p.rss) : null].filter(Boolean).join(" · "),
      times: p.at ? null : [[p.apps[0] ?? "no app open", t.dim]],   // nobody knows since when a phone is plugged in
      owner: p.term || this.who.get(this.key(machine, p)) ? this.owner(machine, p) : { text: "not opened by an agent" }, panel,
      buttons: [["open", "Open", (cx) => this.openPhone(cx, p), { off: shut, tip: machine ? `It's on ${this.names[machine] ?? machine}. “Look” shows its screen.` : shut ? "It has no window here. “Look” shows its screen." : p.kind === "android" && !p.window ? "Shows its screen here, and you can use it with the mouse" : "Opens its window" }],
        ["details", "Look", look, { on: isOpen === "details" }],
        ["stop", "Stop…", (cx) => this.toggle(cx, key, "stop"), { off: real, on: isOpen === "stop", tip: real ? "A real phone: unplug it." : null }]],
    });
  }

  render(t) {
    const out = [], later = [], order = [...this.found.keys()].sort();
    const phones = order.flatMap((m) => (this.found.get(m).scan?.phones ?? []).map((p) => [m, p]));
    if (phones.length) out.push(this.view.heading(t, "Simulators and phones", String(phones.length)), ...phones.map(([m, p]) => this.phone(t, m, p)));
    for (const m of order) {
      const f = this.found.get(m), name = this.names[m] ?? m, all = (f.scan?.servers ?? []).filter((s) => !s.agent).sort((a, b) => b.at - a.at);
      const of = (kind) => all.filter((s) => kindOf(s)[1] === kind);
      const list = of("server");
      out.push(this.view.heading(t, `Servers on ${name}`, f.error ? `Can't look right now: ${f.error}` : list.length ? String(list.length) : "none", f.error ? t.ansi1 ?? t.blocked : null), ...list.map((s) => this.server(t, m, s)));
      if (of("helper").length) later.push(this.view.heading(t, `Helpers on ${name}`, "tools that other tools started"), ...of("helper").map((s) => this.server(t, m, s)));
      const apps = of("app").map((s) => kindOf(s)[0]);
      if (apps.length) later.push(this.view.heading(t, `Ordinary apps on ${name}`, [...new Set(apps)].join(", ")));
    }
    out.push(...this.checks.render(t));
    if (!order.length) out.push(div().px(16).py(14).text_size(12).text_color(t.dim).child("Looking…"));
    const clean = this.cleanup(t);
    if (clean) out.unshift(clean);
    if (this.note) out.unshift(div().px(16).py(8).text_size(12).text_color(t.ansi1 ?? t.blocked).child(this.note));
    if (later.length) out.push(h_flex().px(16).py(10).child(this.view.link(t, "run-more", this.more ? "Hide helpers and other apps" : "Show helpers and other apps", (cx) => { this.more = !this.more; cx.notify(); })), ...(this.more ? later : []));
    return out;
  }
}
