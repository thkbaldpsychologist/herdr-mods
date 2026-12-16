// Reads agents' approval prompts and Claude Code's /permissions dialog off plain screen text.
// Checked against real screens of Claude Code 2.1.347, Codex 0.177.4 and Antigravity CLI 1.5.31
// on 2026-12-15. No Herdr calls here, so it can be tested outside the app.
import { oneLine, sha } from "./text.js";

const CURSOR = "❯›>";
const NUMBERED = new RegExp(`^\\s*([${CURSOR}])?\\s*(\\d{1,2})\\.\\s+(\\S.*?)\\s*$`);
const PLAIN_CHOICE = new RegExp(`^\\s*([${CURSOR}])?\\s*((?:Yes|No|Allow|Deny|Approve|Reject)\\b.*?)\\s*$`);
const SOLID = /^\s*[─━▔]{16,}\s*$/;
const DASHED = /^\s*╌{8,}\s*$/;
const HINT = /^\s*(?:press |tab |enter |esc |↑|ctrl\+|shift\+|\? for)/i;

// "Yes" for this one time only: never an option that also remembers, switches mode or trusts more.
const YES_ONCE = /^(?:yes|allow|approve|proceed|run)\b/i;
const YES_MORE = /\b(?:and|always|don['’]t ask|session|conversation|persist|switch|all)\b/i;
const NO = /^(?:no|deny|reject|cancel|don['’]t)\b/i;

function choices(lines) {
  let last = -1;
  for (let i = lines.length - 1; i >= 0; i--) if (NUMBERED.test(lines[i])) { last = i; break; }
  if (last >= 0) {
    const found = [];
    let first = -1;
    let tail = [];
    for (let i = last; i >= 0 && last - i < 40; i--) {
      const m = lines[i].match(NUMBERED);
      if (m) {
        found.unshift({ n: +m[2], label: [m[3], ...tail].join(" "), cursor: Boolean(m[1]) });
        tail = [];
        first = i;
        if (+m[2] === 1) break;
      } else if (!lines[i].trim() || SOLID.test(lines[i])) break;
      else tail.unshift(lines[i].trim());   // an option wrapped in a narrow pane
    }
    for (let i = last + 1; i < lines.length && lines[i].trim() && !HINT.test(lines[i]) && !SOLID.test(lines[i]); i++)
      found.at(-1).label += ` ${lines[i].trim()}`;
    if (found[0]?.n === 1 && found.length > 1 && found.every((o, i) => o.n === i + 1)) return { first, options: found };
  }
  // Trust prompts list their choices without numbers.
  for (let i = lines.length - 1; i > 0; i--) {
    const pair = [lines[i - 1].match(PLAIN_CHOICE), lines[i].match(PLAIN_CHOICE)];
    if (pair[0] && pair[1] && Boolean(pair[0][1]) !== Boolean(pair[1][1]))
      return { first: i - 1, options: pair.map(m => ({ n: null, label: m[2], cursor: Boolean(m[1]) })) };
  }
  return null;
}

// null: no choices on this screen. `approve` / `deny` are null when no option is a plain yes / no.
export function parsePrompt(text, report = null) {
  const lines = text.split("\n").map(l => l.replace(/\s+$/, ""));
  const found = choices(lines);
  if (!found) return null;
  const { first, options } = found;
  let start = Math.max(0, first - 40);
  for (let i = first - 1; i >= start; i--) {
    if (SOLID.test(lines[i])) { start = i + 1; break; }
    if (/^\s*(?:Would you like|Requesting permission)/.test(lines[i])) { start = i; break; }
  }
  const body = lines.slice(start, first);
  const said = /^approve ([\w-]+):\s*([\s\S]+)$/i.exec(report?.msg ?? "");
  let command = null;
  const ask = body.findIndex(l => /^\s*Requesting permission for:/.test(l));
  const dollar = body.findIndex(l => /^\s*\$ /.test(l));
  const dashes = body.flatMap((l, i) => DASHED.test(l) ? [i] : []);
  const undent = ls => {
    const filled = ls.filter(l => l.trim());
    const pad = Math.min(...filled.map(l => l.match(/^\s*/)[0].length));
    return filled.map(l => l.slice(pad)).join("\n");
  };
  if (ask >= 0) {                                                    // Antigravity
    const end = body.findIndex((l, i) => i > ask && /\?\s*$/.test(l) && !lines[start + i + 1]?.trim().startsWith("$"));
    command = undent(body.slice(ask + 1, end > ask ? end : body.length));
  } else if (dollar >= 0 && /^\s*Would you like/.test(body[0] ?? "")) { // Codex, a command
    let end = body.findIndex((l, i) => i > dollar && !l.trim());
    if (end < 0) end = body.length;
    command = undent([body[dollar].replace(/\$ /, "  "), ...body.slice(dollar + 1, end)]);
  } else if (dashes.length >= 2) {                                   // Claude Code
    command = undent(body.slice(dashes[0] + 1, dashes[1]).map(l => l.replace(/^\s*│ ?/, "")));
  }
  const heading = body.map(l => l.trim()).filter(l => l && !DASHED.test(l));
  const question = heading.find(l => /^Would you like/.test(l)) ?? [...heading].reverse().find(l => l.endsWith("?")) ?? heading[0] ?? "";
  // Claude Code says why it asks after "│"; its countdown line ("⚠ … in 1:53") is left out.
  const outside = dashes.length >= 2 ? [...body.slice(0, dashes[0]), ...body.slice(dashes[1] + 1)].map(l => l.trim()) : heading;
  const why = outside.filter(l => /^│\s*\S/.test(l)).map(l => l.replace(/^│\s*/, "")).join(" ");
  const reason = heading.find(l => /^(?:Reason|Destination):/.test(l)) ?? (dashes.length >= 2 && why ? why : null);
  // What the agent says the command is for: the lines between Claude Code's title and the command.
  const description = dashes.length >= 2 && /^Bash command/.test(heading[0] ?? "") ? body.slice(0, dashes[0]).map(l => l.trim()).filter(l => l && !/^(?:│|Bash command|⚠)/.test(l)).join(" ") || null : null;
  const tool = said?.[1] ?? (/^Bash command/.test(heading[0] ?? "") || dollar >= 0 ? "Bash" : heading[0] && dashes.length ? heading[0] : null);
  // A file edit's block is the diff; say which file as well.
  const target = tool && tool !== "Bash" && said ? said[2].trim() : null;
  const shown = command?.trim() ? (target && !command.includes(target) ? `${target}\n${command}` : command)
    : said?.[2]?.trim() || heading.join("\n");
  const keyed = options.map(o => {
    const hinted = /\((y|n|a|p|d|esc)\)\s*$/.exec(o.label)?.[1];
    return { ...o, label: o.label.replace(/\s*\((?:y|n|a|p|d|esc)\)\s*$/, ""), key: hinted ?? (o.n ? String(o.n) : null) };
  });
  return {
    question, reason, description, tool, command: shown, options: keyed,
    approve: keyed.find(o => YES_ONCE.test(o.label) && !YES_MORE.test(o.label)) ?? null,
    deny: [...keyed].reverse().find(o => NO.test(o.label)) ?? null,
    sig: sha(JSON.stringify([question, shown, keyed.map(o => [o.n, o.label])])),
  };
}

// Where Claude Code's input line is, and what is typed in it: the "❯ " line between two rules.
export function claudeInput(text) {
  const lines = text.split("\n").map(l => l.replace(/\s+$/, ""));
  for (let i = lines.length - 1; i > 0; i--) {
    if (!SOLID.test(lines[i])) continue;
    let top = i - 1;
    while (top >= 0 && !SOLID.test(lines[top])) top--;
    const inside = lines.slice(top + 1, i);
    if (top >= 0 && /^\s*❯/.test(inside[0] ?? "")) return inside.join("\n").replace(/^\s*❯[\s\u00a0]?/, "").trimEnd();
    i = top + 1;
  }
  return null;
}

// Claude Code's /permissions dialog, or null when it isn't open.
export function parsePermissions(text) {
  const lines = text.split("\n").map(l => l.replace(/\s+$/, ""));
  let tabs = -1;
  for (let i = lines.length - 1; i >= 0; i--) if (/^\s*Permissions\s+Recently blocked\b/.test(lines[i]) || /^\s*Permissions\s+(?:\S+\s+)*Allow\s+Ask\s+Deny/.test(lines[i])) { tabs = i; break; }
  if (tabs < 0) return null;
  const rest = lines.slice(tabs + 1);
  if (!rest.some(l => /auto mode recently blocked/i.test(l))) return { recent: false, hasRecent: /Recently blocked/.test(lines[tabs]), rows: [] };
  const rows = [];
  for (const l of rest) {
    const m = /^\s*(❯)?\s*(\d+)\.\s+([✘✔])\s+(.*)$/.exec(l);
    if (m) rows.push({ n: +m[2], cursor: Boolean(m[1]), approved: m[3] === "✔", retry: /\(retry\)/.test(m[4]), text: m[4] });
  }
  const dashes = rest.flatMap((l, i) => DASHED.test(l) ? [i] : []);
  const detail = dashes.length >= 2 ? rest.slice(dashes[0] + 1, dashes[1]).map(l => l.replace(/^\s*│ ?/, "")).join("\n") : "";
  return { recent: true, hasRecent: true, rows, detail, cannot: rest.some(l => /can['’]t be approved here/i.test(l)) };
}

// The dialog wraps long commands, so compare without whitespace.
const squeeze = s => String(s ?? "").replace(/\s+/g, "");
export function sameAction(detail, tool, input) {
  const seen = squeeze(detail);
  if (!seen) return false;
  if (typeof input?.command === "string") return seen === squeeze(input.command);
  const strings = Object.entries(input ?? {}).filter(([k, v]) => k !== "description" && typeof v === "string" && v.trim()).map(([, v]) => squeeze(v));
  return strings.length > 0 && strings.every(v => seen.includes(v));
}

export const screenTail = (text, n) => text.split("\n").map(l => oneLine(l) ? l.replace(/\s+$/, "").slice(0, 220) : "").filter(Boolean).slice(-n).join("\n");
