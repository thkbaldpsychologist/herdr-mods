// The small card at the top right that shows the moves going on in the background (moves.js).
import { checking, closeOverlay, run, theme } from "herdr";
import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { BUSY, Moves, again, dismiss, hideCard, jobs, stop } from "./moves.js";
import { fmtSize } from "./tools.js";

const STEPS = {
  resume: { prepare: "Pack", copy: "Copy", changes: "Changes", open: "Open", begin: "Start", send: "Send" },
  handoff: { prepare: "Read", copy: "Write", changes: "Changes", open: "Open", begin: "Start", send: "Send" },
  import: { prepare: "Index", copy: "Import", changes: "Changes", open: "Open", begin: "Start", send: "Send" },
  other: { copy: "Copy", open: "Open", begin: "Start", send: "Send" },
};
const clock = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
// "10.9 of 59.2 MB"; the unit once when both have the same.
const of = (a, b) => { const x = fmtSize(a), y = fmtSize(b); return `${x.split(" ")[1] === y.split(" ")[1] ? x.split(" ")[0] : x} of ${y}`; };
const left = (s) => (s < 60 ? `${Math.max(1, Math.round(s))} s left` : `${Math.round(s / 60)} min left`);

export function initCard(view, cx) {
  view.mode = "moves";
  if (checking()) return;
  new Moves().start(cx, true);   // only takes what no worker takes
  cx.timer.every(1000, (cx) => {
    if (!jobs().length) { closeOverlay(view.overlay); return; }
    if (jobs().some((j) => BUSY.has(j.state))) cx.notify();
  });
}

export function renderCard(view) {
  const t = theme(), list = [...jobs()].reverse();
  if (!list.length) return v_flex().id("ci-card");   // it closes within a second; no empty frame until then
  const box = v_flex().id("ci-card").w_full().rounded(12).border_1().border_color(t.border).bg(t.popover).text_color(t.foreground).shadow_lg().overflow_hidden();
  list.forEach((j, i) => box.child(row(view, t, j, i === 0)));
  return box;
}

function button(t, id, label, primary, fn) {
  return h_flex().id(id).h(26).px(11).items_center().flex_none().rounded(7).border_1()
    .border_color(primary ? t.solid : t.input).bg(primary ? t.solid : t.raised).text_color(primary ? t.solid_foreground : t.foreground)
    .text_size(12).font_medium().cursor_pointer().hover((x) => x.opacity(0.88))
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click((_e, cx) => { fn(cx); cx.notify(); }).child(label);
}
function corner(t, id, icon, tip, fn) {
  return h_flex().id(id).w(22).h(22).flex_none().items_center().justify_center().rounded(6).text_color(t.dim).cursor_pointer()
    .hover((x) => x.bg(t.hover).text_color(t.foreground)).tooltip(tip).accessibility_label(tip)
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click((_e, cx) => { fn(cx); cx.notify(); }).child(svg(icon).size(12));
}

function row(view, t, j, first) {
  const s = j.spec, busy = BUSY.has(j.state), bad = j.state === "failed" || j.state === "interrupted", asks = j.state === "asks";
  const ink = bad || asks ? t.blocked : j.state === "done" ? t.done : j.state === "stopped" ? t.dim : t.working;
  const names = STEPS[s.method] ?? STEPS.other, at = s.steps.indexOf(j.step);
  const share = j.total ? Math.min(1, j.done / j.total) : null;

  const top = h_flex().gap(8).items_center()
    .child(div().w(8).h(8).rounded_full().flex_none().bg(ink).when(busy && !asks, (el) => el.loop("opacity", { from: 0.35, to: 1, period: 1100 })))
    .child(div().flex_1().min_w(0).truncate().text_size(13).font_semibold().child(s.title))
    .child(div().flex_none().text_size(11).text_color(t.dim).child(clock((j.ended ?? Date.now()) - (j.started ?? j.at))))
    .child(busy ? (first ? corner(t, `ci-hide-${j.id}`, "mods/continue-in/hide.svg", "Hide. It goes on; its progress stays in the top bar", () => hideCard(view.overlay)) : div().w(22).flex_none())
      : corner(t, `ci-x-${j.id}`, "mods/continue-in/x.svg", "Remove from this list", () => dismiss(j.id)));

  // One bar per step, filled as far as it is known; the labels say which one it is on.
  const bars = h_flex().gap(4).pt(2);
  s.steps.forEach((step, i) => {
    const done = j.state === "done" || i < at, now = busy && i === at;
    const fill = done ? 1 : i === at ? (share ?? (busy ? 1 : 0)) : 0;
    bars.child(v_flex().id(`ci-step-${j.id}-${step}`).flex_1().min_w(0).gap(4).when(step === "copy" && s.method === "resume", (el) => el.flex_grow(2.2))
      .child(div().relative().w_full().h(4).rounded(2).bg(t.hover).overflow_hidden()
        .when(fill > 0, (el) => el.child(div().absolute().top(0).left(0).h(4).rounded(2).w(`${Math.max(2, Math.round(fill * 100))}%`).bg(done ? t.done : ink)
          .when(now && share === null && !asks, (x) => x.loop("opacity", { from: 0.3, to: 0.9, period: 1100 })))))
      .child(div().truncate().text_size(10.5).text_color(now || (i === at && bad) ? ink : t.dim).when(now, (el) => el.font_medium()).child(names[step] ?? step)));
  });

  let text = j.stop && busy ? "Stopping…" : j.state === "stopped" ? "Stopped. The old one is untouched." : bad ? j.error : j.text;
  if (busy && j.total && !j.stop && share < 1) text = `${j.text}: ${of(j.done, j.total)}`;
  const stuck = j.total && share < 1 && Date.now() - (j.moved ?? 0) > 8000;
  const side = busy && stuck && !j.stop ? "waiting for the connection" : busy && j.total && j.speed && share < 1 && !j.stop ? `${fmtSize(Math.round(j.speed))}/s · ${left((j.total - j.done) / j.speed)}` : null;

  const keys = h_flex().gap(6).justify_end().pt(2);
  // Its question may be right under the card; the top bar keeps showing that it waits.
  const go = () => { run("pane.focus", { terminal: j.terminal }); if (j.state === "done") dismiss(j.id); else if (asks) hideCard(view.overlay); };
  if (asks) keys.child(button(t, `ci-go-${j.id}`, "Show tab", true, go));
  else if (busy && !j.stop) keys.child(j.terminal ? button(t, `ci-go-${j.id}`, "Show tab", false, go) : button(t, `ci-stop-${j.id}`, "Stop", false, () => stop(j.id)));
  else if (bad) keys.when(Boolean(j.terminal), (el) => el.child(button(t, `ci-go-${j.id}`, "Show tab", false, go))).child(button(t, `ci-again-${j.id}`, j.newer ? "Replace it" : "Try again", true, () => again(j.id)));
  else if (j.state === "done" && j.terminal) keys.child(button(t, `ci-go-${j.id}`, "Go to it", true, go));

  return v_flex().id(`ci-job-${j.id}`).px(14).py(12).gap(7).when(!first, (el) => el.border_t(1).border_color(t.border))
    .child(v_flex().gap(1).child(top).child(div().pl(16).truncate().text_size(11.5).text_color(t.muted).child(s.sub)))
    .child(bars)
    .child(h_flex().gap(8).items_start()
      .child(div().flex_1().min_w(0).text_size(12).line_height("16px").text_color(bad || asks ? t.blocked : t.muted).child(text ?? ""))
      .when(Boolean(side), (el) => el.child(div().flex_none().text_size(11.5).line_height("16px").text_color(t.dim).child(side))))
    .when(Boolean(j.notice), (el) => el.child(div().text_size(11.5).line_height("15px").text_color(t.blocked).child(j.notice)))
    .child(keys);
}

