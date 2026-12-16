// What an agent row's second line can show at the sidebar's width. Parts shorten, then drop out,
// least important first, so nothing is ever cut off at the edge.
export const LINE = 9.5;                         // its font size
const GAP = 5;

// Estimated, a little generous: the real width is only known after drawing.
export function textWidth(text, size = LINE) {
  let em = 0;
  for (const c of String(text ?? "")) em += c.codePointAt(0) >= 0x2e80 ? 1 : /[ilj.,:;|'!()\s]/.test(c) ? 0.31 : /[mwMW%@⧗◔◑◕●○]/.test(c) ? 0.9 : 0.57;
  return em * size;
}
const chip = (text, icon) => 10 + icon + textWidth(text, LINE) * 1.04;

// parts: { machine, showName, place, model, effort, effortMark, doing, blocked, goal, background, quota, ctx }
// Returns the same parts as they should be drawn; a part that has no room is null.
export function fitLine(avail, parts) {
  const p = { ...parts };
  const widths = () => [
    p.machine ? (p.showName ? chip(p.machine, 13) : 16) : 0,
    p.place ? Math.min(p.placeMax ?? 120, chip(p.place, 13)) : 0,
    p.model ? textWidth(`${p.model}${p.effort ? ` ${p.effort}` : ""}`) : 0,
    p.doing ? Math.min(textWidth(p.doing), p.blocked ? 110 : 34) : 0,
    p.work ? 8 + textWidth(p.work) : 0,
    p.goal ? 8 + textWidth(p.goal) : 0,
    p.background ? textWidth(p.background) : 0,
    p.quota ? textWidth(p.quota) : 0,
    p.ctx ? textWidth(p.ctx) : 0,
  ].filter(w => w > 0);
  const over = () => { const w = widths(); return w.reduce((a, b) => a + b, 0) + GAP * Math.max(0, w.length - 1) - avail; };
  const steps = [
    () => { p.showName = false; },
    () => { if (p.effort) p.effort = p.effortMark; },
    () => { if (p.goal) p.goal = "goal"; },
    () => { if (!p.blocked) p.doing = null; },
    () => { if (p.place) p.placeMax = Math.max(44, chip(p.place, 13) - over()); },
    () => { p.background = null; },
    () => { if (p.work) p.work = p.workShort ?? p.work; },
    () => { p.place = null; },
    () => { p.goal = null; },
    () => { p.effort = null; },
    () => { if (p.blocked) p.ctx = null; },
    () => { if (p.blocked) p.model = null; },
    () => { p.quota = null; },
    () => { p.work = null; },
  ];
  for (const step of steps) { if (over() <= 0) break; step(); }
  if (p.place && p.placeMax && over() < 0) p.placeMax = Math.min(chip(p.place, 13), p.placeMax - over());   // room given back by what dropped out
  return p;
}
