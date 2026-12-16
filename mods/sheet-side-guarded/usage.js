// The "Usage" block between Spaces and Agents: how much is LEFT of each plan's 5-hour and weekly limit.
//   Claude Code: the limits Claude Code hands its status line, as claude-hud keeps them in
//   ~/.claude/plugins/claude-hud/heartbeat.json (no request of our own).
//   Codex and Antigravity: the ai-usage-monitor mod's last numbers, in shared(); a 0 px copy of it (both machines)
//   in layouts/guarded.json keeps asking. Click: that mod's window, with everything in it.
import { div, image, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { checking, home, knownAgents, readTextFile, run, shared } from "herdr";

const SNAPSHOTS = "ai-usage-monitor.snapshots.v4";
const NAMES = { claude: "Claude", codex: "Codex", gemini: "Gemini", other: "Claude/GPT" };
const APP_ICON = { claude: "claude-code", codex: "codex", gemini: "antigravity", other: "antigravity" };

export function until(ms) {
  const m = Math.max(0, Math.round(ms / 60000));
  if (m < 60) return `${m}m`;
  if (m < 48 * 60) return `${Math.floor(m / 60)}h${m % 60 && m < 600 ? ` ${m % 60}m` : ""}`;
  return `${Math.floor(m / 1440)}d`;
}

// { left: 0..100, reset: ms } A limit that has started over since the last look is full again.
const limit = (used, reset, now) => (typeof used !== "number" || !Number.isFinite(used) ? null : { left: reset && reset < now ? 100 : 100 - Math.max(0, Math.min(100, used)), reset: reset && reset > now ? reset : null });

export function claudeRow(text, now) {
  try {
    const d = JSON.parse(text), l = d.stdin?.rate_limits;
    if (!l) return null;
    const one = (w) => (w ? limit(w.used_percentage, w.resets_at * 1000, now) : null);
    return { id: "claude", five: one(l.five_hour), week: one(l.seven_day), at: d.at };
  } catch { return null; }
}

// One row per plan. The same account is asked through more than one machine: the newest answer counts.
export function snapshotRows(snapshots, now) {
  const newest = {};
  for (const s of Object.values(snapshots ?? {})) if (s?.groups && !(newest[s.providerId]?.fetchedAt > s.fetchedAt)) newest[s.providerId] = s;
  const row = (id, group, at) => {
    const one = (w) => { const b = group?.buckets?.find((x) => x.window === w); return b ? limit((1 - b.remainingFraction) * 100, b.resetMs, now) : null; };
    return group ? { id, five: one("5h"), week: one("weekly"), at } : null;
  };
  const agy = newest.antigravity, groups = agy?.groups ?? [];
  const gemini = groups.find((g) => /gemini/i.test(g.name)) ?? groups[0];
  // A model with a weekly limit of its own, such as Fable.
  const models = (newest.claude?.groups.slice(1) ?? []).flatMap((g) => g.buckets ?? []).filter((b) => /week/i.test(b.window) && now - newest.claude.fetchedAt < 12 * 3600000)
    .map((b) => ({ id: `claude:${b.id ?? b.name}`, name: b.name.replace(/\s*\(.*/, ""), five: null, week: limit((1 - b.remainingFraction) * 100, b.resetMs, now) }));
  return [
    row("claude", newest.claude?.groups[0], newest.claude?.fetchedAt), ...models,
    row("codex", newest.codex?.groups[0], newest.codex?.fetchedAt),
    row("gemini", gemini, agy?.fetchedAt),
    row("other", groups.find((g) => g !== gemini), agy?.fetchedAt),
  ].filter((r) => r && (r.five || r.week));
}

export class Usage {
  constructor(cx) {
    this.claude = null;
    this.programs = {};
    if (checking()) return;
    cx.spawn(async (cx) => {
      for (const a of await knownAgents({ on: null }).catch(() => [])) this.programs[a.key] = a;
      cx.notify();
    });
    const path = `${home()}/.claude/plugins/claude-hud/heartbeat.json`;
    cx.spawn(async (cx) => {
      for (;;) {
        const text = await readTextFile(path).catch(() => null);
        if (text) this.claude = text;
        cx.notify();
        await cx.sleep(20000);
      }
    });
  }

  rows() {
    if (checking()) return [{ id: "claude", five: { left: 88, reset: Date.now() + 9e6 }, week: { left: 0, reset: Date.now() + 3e8 } }];
    const now = Date.now();
    const rest = snapshotRows(shared(SNAPSHOTS), now);
    const claude = claudeRow(this.claude, now) ?? rest.find((r) => r.id === "claude");
    return [claude, ...rest.filter((r) => r.id !== "claude")].filter(Boolean);
  }

  render(t, narrow) {
    const rows = this.rows();
    const ink = (left) => (left <= 10 ? t.ansi1 ?? t.blocked : left <= 30 ? t.ansi3 ?? t.done : t.ansi2 ?? t.accent);
    const name = (r) => r.name ?? NAMES[r.id];
    const icon = (full, size) => {
      const id = full.split(":")[0];
      const p = this.programs[APP_ICON[id]] ?? this.programs[id];
      return !p?.icon ? div().size(size).flex_none() : p.tint ? svg(p.icon).size(size).flex_none().text_color(t.foreground) : image(p.icon).size(size).flex_none();
    };
    const bar = (l, w) => div().w(w).h(3).rounded_full().flex_none().overflow_hidden().bg(t.border)
      .when(Boolean(l) && l.left >= 1, (el) => el.child(div().h_full().w(`${Math.max(6, l.left)}%`).rounded_full().bg(ink(l.left))));
    const words = (l, name) => (l ? `${name} ${Math.round(l.left)}% left${l.reset ? `, resets in ${until(l.reset - Date.now())}` : ""}` : `no ${name.toLowerCase()} limit`);
    const tip = (r) => `${r.name ? `Claude ${r.name} models` : NAMES[r.id]}${r.id === "gemini" || r.id === "other" ? " models in Antigravity" : ""} · ${words(r.five, "5-hour")} · ${words(r.week, "Weekly")}`;
    const open = () => run("mod.open", { name: "ai-usage-monitor" });
    if (narrow) {
      return v_flex().size_full().items_center().justify_center().gap(5).children(rows.filter((r) => !r.name).map((r) => v_flex().id(`us-${r.id}`).gap(2).items_center().cursor_pointer()
        .tooltip(tip(r)).on_click(open).child(icon(r.id, 12)).child(bar(r.five ?? r.week, 22)).child(bar(r.week, 22))));
    }
    // Nearly used up: when it comes back matters more than the number.
    const cell = (l) => h_flex().w(57).flex_none().gap(5).items_center().child(bar(l, 28))
      .child(div().flex_1().min_w(0).truncate().text_color(!l ? t.dim : l.left <= 30 ? ink(l.left) : t.muted)
        .child(!l ? "–" : l.left <= 1 && l.reset ? `↻${until(l.reset - Date.now()).split(" ")[0]}` : `${Math.round(l.left)}%`));
    return v_flex().size_full().min_h(0).overflow_hidden().pt(7).px(8).text_size(9.5)
      .child(h_flex().id("us-head").h(17).px(7).gap(6).flex_none().items_center().text_size(10).text_color(t.dim).rounded(5).cursor_pointer()
        .hover((s) => s.text_color(t.foreground)).tooltip("Everything about usage").on_click(open)
        .child(div().flex_1().child("Usage left")).child(div().w(57).flex_none().child("5h")).child(div().w(57).flex_none().child("Week")))
      .when(rows.length === 0, (el) => el.child(div().px(7).text_color(t.dim).child("Needs claude-hud or AI Usage Monitor")))
      .children(rows.map((r) => h_flex().id(`us-${r.id}`).h(17).px(7).gap(6).flex_none().items_center().rounded(5).cursor_pointer()
        .hover((s) => s.bg(t.hover)).tooltip(tip(r)).on_click(open)
        .child(r.name ? div().w(11).flex_none() : icon(r.id, 11)).child(div().flex_1().min_w(0).truncate().text_color(r.name ? t.muted : t.foreground).child(name(r))).child(cell(r.five)).child(cell(r.week))));
  }
}
