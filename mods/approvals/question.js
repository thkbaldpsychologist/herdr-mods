// Reads an agent's open question off its screen: Claude Code's "Ask", Codex's "Question 1/2" and
// Antigravity's "Question 1/2: …". Claude Code only sometimes writes an open question to its session
// file and the others don't in a usable form, so the screen decides; sharpen() takes the exact wording
// from the session file when it has the same question. No Herdr calls, so it can be tested outside.
import { sha } from "./text.js";

const SOLID = /^\s*[─━▔]{16,}\s*$/;
const OPTION = /^\s*([❯›>])?\s*(\d{1,2})\.\s+(?:\[([ ✔✓xX])\]\s+)?(\S.*?)?\s*$/;
const OTHER = /^(?:type something|write-in|none of the above|other\b)/i;
const CJK = "[\\u2e80-\\u9fff\\uac00-\\ud7af\\uf900-\\ufaff\\uff00-\\uffef\\u3000-\\u303f]";
export const squeeze = s => String(s ?? "").replace(/\s+/g, "");

// Wrapped lines back into one; Chinese text wraps without a space.
export function rejoin(lines) {
  let out = "";
  for (const raw of lines) {
    const l = raw.replace(/^\s*│ ?/, "").trim();
    if (!l) { if (out && !out.endsWith("\n\n")) out += "\n\n"; continue; }
    if (!out || out.endsWith("\n")) out += l;
    else out += (new RegExp(`${CJK}$`).test(out) && new RegExp(`^${CJK}`).test(l) ? "" : " ") + l;
  }
  return out.trim();
}

// The last list numbered 1..n, with the lines that belong to each entry.
function list(lines) {
  let want = null, first = -1;
  const heads = [];
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = OPTION.exec(lines[i]);
    if (!m || (want !== null && +m[2] !== want)) continue;
    heads.unshift({ i, m });
    first = i;
    want = +m[2] - 1;
    if (want === 0) break;
  }
  if (want !== 0 || !heads.length) return null;
  return { first, entries: heads.map(({ i, m }, k) => ({ m, line: lines[i], more: lines.slice(i + 1, heads[k + 1]?.i ?? lines.length) })) };
}

const mark = label => ({ label: label.replace(/\s*\(recommended\)\s*$/i, ""), recommended: /\(recommended\)\s*$/i.test(label) });

export function parseQuestion(text, app) {
  const lines = text.split("\n").map(l => l.replace(/\s+$/, ""));
  const last = test => { for (let i = lines.length - 1; i >= 0; i--) if (test.test(lines[i])) return i; return -1; };
  const q = { app, header: null, index: null, total: null, question: "", options: [], other: null, multi: false, textMode: false, submit: null, review: false };
  let body, width = 999;
  if (app === "claude-code") {
    const foot = last(/^\s*↑\/↓ to navigate\b/);
    if (foot < 0 || lines.slice(foot + 1).some(l => SOLID.test(l))) return null;
    let top = foot;
    while (top >= 0 && !SOLID.test(lines[top])) top--;
    const head = lines.findIndex((l, i) => i > top && l.trim());
    if (top < 0 || !/^\s*Ask\b/.test(lines[head])) return null;
    width = lines[top].trim().length;
    const one = /^\s*Ask · (.*)$/.exec(lines[head]);
    if (one) { q.header = one[1].trim(); q.index = q.total = 1; }
    else q.total = lines[head].trim().split(/\s{2,}/).length - 2;        // "Ask  Days ✔   Format   Submit"
    body = lines.slice(head + 1, foot);
    q.textMode = /ctrl\+g to edit/.test(lines[foot]);
    const at = body.findLastIndex(l => /^\s*❯?\s+(?:Submit|Next)$/.test(l));
    if (at >= 0) { q.submit = { label: body[at].replace("❯", "").trim(), cursor: body[at].includes("❯") }; body.splice(at, 1); }
  } else {
    const start = last(/^\s*Question \d+\/\d+\b/);
    if (start < 0) return null;
    const m = /Question (\d+)\/(\d+)(?:: ?(.*)| \(\d+ unanswered\))?/.exec(lines[start]);
    q.index = +m[1]; q.total = +m[2];
    let foot = lines.findIndex((l, i) => i > start && /^\s*(?:↑\/↓ Navigate|enter Submit|tab to add notes|tab or esc to clear notes)/.test(l));
    if (foot < 0) return null;
    body = lines.slice(start + 1, foot);
    if (m[3]) body.unshift(m[3]);
    const typing = body.findIndex(l => /^\s*Your answer:|^\s*›?\s*Add notes\b/.test(l));
    q.textMode = typing >= 0 || /clear notes|esc Back/.test(lines[foot]);
    // Anything more than a status line under it means the agent has moved on.
    if (lines.slice(foot + 1).filter(l => l.trim()).length > 2) return null;
    if (typing >= 0) body = body.slice(0, typing);
    if (app === "antigravity") width = Math.max(...lines.map(l => SOLID.test(l) ? l.trim().length : 0)) || 999;
  }
  const found = list(body);
  if (!found) return null;
  q.question = rejoin(body.slice(0, found.first));
  for (const { m, line, more } of found.entries) {
    const rest = more.filter(l => l.trim());
    let label = m[4] ?? "", description = "";
    if (app === "codex") {
      const at = label.search(/\s{2,}/);
      if (at > 0) { description = label.slice(at).trim(); label = label.slice(0, at); }
      description = rejoin([description, ...rest]);
    } else if (app === "antigravity") {
      const whole = rejoin([label, ...rest]);
      const at = /: | [-–—] /.exec(whole);                 // "Label: description" or "Label - description"
      label = at ? whole.slice(0, at.index) : whole;
      description = at ? whole.slice(at.index + at[0].length) : "";
    } else {
      // A label that fills the line goes on in the next one; everything after is the description.
      while (rest.length && line.length >= width - 10 && label.length < 300 && !OTHER.test(label)) { label = rejoin([label, rest.shift()]); if (rest.length < 2) break; }
      description = rejoin(rest);
    }
    const o = { n: +m[2], ...mark(label), description, cursor: Boolean(m[1]), checked: m[3] === undefined ? null : m[3] !== " " };
    if (o.checked !== null) q.multi = true;
    q.options.push(o);
  }
  if (app === "claude-code" && q.options[0]?.label === "Submit answers") { q.review = true; q.question = body.slice(0, found.first).map(l => l.trim()).filter(Boolean).join("\n"); }
  const tail = q.options.at(-1);
  // In Claude Code the last row is always the free-text one, and turns into what was typed there.
  if (!q.review && (OTHER.test(tail.label) || app === "claude-code")) { q.other = { n: tail.n, typed: !OTHER.test(tail.label), cursor: tail.cursor, checked: tail.checked, label: tail.label }; }
  const fixed = q.options.filter(o => o.n !== q.other?.n);
  q.sig = sha(JSON.stringify([app, q.index, q.total, squeeze(q.question), fixed.map(o => [o.n, squeeze(o.label), squeeze(o.description)])]));
  return q;
}

// The exact wording (and whether several answers are allowed) from the tool call in the session
// file, only when its question and options are the ones on the screen.
export function sharpen(q, questions) {
  const at = (questions ?? []).findIndex(x => squeeze(x.question) === squeeze(q.question));
  if (at < 0 || q.review) return q;
  const x = questions[at];
  const fixed = q.options.filter(o => o.n !== q.other?.n);
  if (x.options?.length !== fixed.length) return q;
  const seen = fixed.map(o => squeeze(o.label) + squeeze(o.description));
  if (!x.options.every((o, i) => { const s = squeeze(o.label).replace(/\(recommended\)$/i, "") + squeeze(o.description); return s === seen[i].replace(/\(recommended\)/i, ""); })) return q;
  const exact = new Map(fixed.map((o, i) => [o.n, { ...o, ...mark(x.options[i].label), description: x.options[i].description ?? "" }]));
  return { ...q, question: x.question, header: x.header ?? q.header, index: at + 1, total: questions.length, options: q.options.map(o => exact.get(o.n) ?? o) };
}
