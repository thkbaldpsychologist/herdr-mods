// How much is left of each plan, from the ai-usage-monitor mod's last numbers (the sidebar's "Usage
// left" block shows the same). Used to mark what is used up and to not start an agent on it.
import { shared } from "herdr";

const SNAPSHOTS = "ai-usage-monitor.snapshots.v4";
const DAY = 86400000;
export const EMPTY = 2;   // percent: that little doesn't last one answer

// { left: 0..100, reset: ms } of the tightest limit in these buckets; null when nothing is known.
export function tightest(buckets, now = Date.now()) {
  let worst = null;
  for (const b of buckets ?? []) {
    if (typeof b.remainingFraction !== "number") continue;
    const over = b.resetMs && b.resetMs < now, left = over ? 100 : Math.round(b.remainingFraction * 100);
    if (!worst || left < worst.left) worst = { left, reset: over ? null : b.resetMs ?? null };
  }
  return worst;
}

// kind: claude | codex | agy; model: its name or id ("" = the plan as a whole).
export function leftOf(kind, model = "", snapshots = shared(SNAPSHOTS), now = Date.now()) {
  const provider = kind === "agy" ? "antigravity" : kind;
  let s = null;
  for (const x of Object.values(snapshots ?? {})) if (x?.providerId === provider && x.groups?.length && !(s?.fetchedAt > x.fetchedAt)) s = x;
  if (!s || now - s.fetchedAt > DAY) return null;
  if (kind === "agy") {
    const gemini = s.groups.find((g) => /gemini/i.test(g.name)), other = s.groups.find((g) => g !== gemini);
    if (model) return tightest((/gemini|orchestrator/i.test(model) ? gemini : other)?.buckets, now);
    const both = [gemini, other].map((g) => tightest(g?.buckets, now)).filter(Boolean);
    return both.sort((a, b) => b.left - a.left)[0] ?? null;   // either will do
  }
  const all = tightest(s.groups[0].buckets, now);
  const own = model && s.groups.slice(1).flatMap((g) => g.buckets ?? []).filter((b) => model.toLowerCase().includes((b.name ?? "").split(/\s/)[0].toLowerCase()));
  const one = own?.length ? tightest(own, now) : null;
  return one && (!all || one.left < all.left) ? one : all;
}

const when = (ms) => { const d = new Date(ms); return ms - Date.now() < 20 * 3600000 ? d.toTimeString().slice(0, 5) : `${d.getDate()} ${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getMonth()]}`; };
export const usedUp = (x) => Boolean(x) && x.left <= EMPTY;
export const leftText = (x) => (!x ? null : usedUp(x) ? `used up${x.reset ? ` until ${when(x.reset)}` : ""}` : `${x.left}% left`);
