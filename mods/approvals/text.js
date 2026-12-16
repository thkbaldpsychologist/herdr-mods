// Pure text helpers: no Herdr calls here, so they can be tested outside the app.
import { createHash } from "crypto";

export const sha = text => String(createHash("sha256").update(text).digest("hex")).slice(0, 24);
export const oneLine = text => String(text ?? "").replace(/\s+/g, " ").trim();
export const clip = (text, n) => text.length > n ? `${text.slice(0, n - 1)}…` : text;
// Control characters other than newline and tab could act as keys when pasted into a terminal.
export const plain = text => String(text ?? "").replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "");

const HIDDEN = "[REDACTED]";
const SECRET_NAME = "(?:api[_-]?key|access[_-]?key|secret[_-]?key|private[_-]?key|client[_-]?secret|auth[_-]?token|token|secret|passw(?:or)?d|passwd|pwd|credentials?|bearer|cookie|session[_-]?key)";
const VALUE = "(?:\"[^\"]*\"|'[^']*'|[^\\s\"'&;|,})]+)";

// Anything that looks like a key or token, before text goes to a model, a log or shared state.
export function redact(text) {
  return String(text ?? "")
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, HIDDEN)
    .replace(/\b(?:sk|pk|rk)[-_](?:live|test|ant|proj|or)?[-_A-Za-z0-9]{16,}/g, HIDDEN)
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9]{16,}|github_pat_\w{16,}|glpat-[\w-]{16,}|xox[abeprs]-[\w-]{10,}|npm_[A-Za-z0-9]{20,}|hf_[A-Za-z0-9]{20,}|shpat_\w{16,}|SG\.[\w.-]{20,}|AIza[\w-]{30,}|ya29\.[\w.-]{20,}|(?:AKIA|ASIA)[A-Z0-9]{16})/g, HIDDEN)
    .replace(/\beyJ[\w-]{8,}\.[\w-]{8,}(?:\.[\w-]*)?/g, HIDDEN)
    .replace(/(authorization["']?\s*[:=]\s*["']?(?:(?:bearer|basic|token)\s+)?)[^\s"']+/gi, `$1${HIDDEN}`)
    .replace(/\b(bearer|basic)\s+[\w.~+/=-]{12,}/gi, `$1 ${HIDDEN}`)
    .replace(/(\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]*:)[^\s@/]+@/gi, `$1${HIDDEN}@`)
    .replace(new RegExp(`(--?[\\w-]*${SECRET_NAME}[\\w-]*(?:=|\\s+))(?!-)${VALUE}`, "gi"), `$1${HIDDEN}`)
    .replace(new RegExp(`([\\w.-]*${SECRET_NAME}[\\w.-]*["']?\\s*[=:]\\s*)(?!\\[REDACTED\\])${VALUE}`, "gi"), `$1${HIDDEN}`)
    .replace(/(\s-u\s+["']?[^\s:"']+:)[^\s"']+/g, `$1${HIDDEN}`)
    // Long random-looking strings. Git hashes (40 hex), sha256: digests and paths stay readable.
    .replace(/(sha256:)?(?<![\w/.-])[A-Za-z0-9+_=-]{32,}(?![\w/])/g, (hit, digest) =>
      digest || /^[0-9a-f]{40}$/.test(hit) || !/\d/.test(hit) || !/[a-z]/i.test(hit) || (/-/.test(hit) && !/[A-Z]/.test(hit)) ? hit : HIDDEN);
}
export const looksSecret = text => redact(text) !== String(text ?? "");

// What a tool call will do, in one string: the command itself for Bash, else its arguments.
export function actionText(tool, input) {
  if (!input || typeof input !== "object") return String(input ?? "");
  if (typeof input.command === "string") return input.command;
  const entries = Object.entries(input).filter(([k]) => k !== "description");
  if (entries.length === 1 && typeof entries[0][1] === "string") return entries[0][1];
  return entries.map(([k, v]) => `${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`).join("\n");
}

// Claude Code checks every part of a compound command on its own, so an exact rule needs one line
// per part. null when the command is too clever to split safely ($(), heredocs, subshells, loops).
export function splitCommand(command) {
  const parts = [];
  let part = "", quote = null;
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (quote) {
      if (c === "\\" && quote === '"') { part += c + (command[++i] ?? ""); continue; }
      if (quote === '"' && (c === "`" || (c === "$" && command[i + 1] === "("))) return null;
      if (c === quote) quote = null;
      part += c;
      continue;
    }
    if (c === "\\") { part += c + (command[++i] ?? ""); continue; }
    if (c === "'" || c === '"') { quote = c; part += c; continue; }
    if (c === "`" || c === "(" || c === ")" || (c === "<" && command[i + 1] === "<") || (c === "$" && command[i + 1] === "(")) return null;
    if (c === "&" && (command[i - 1] === ">" || command[i + 1] === ">")) { part += c; continue; }
    if (c === ";" || c === "|" || c === "&" || c === "\n") {
      parts.push(part.trim()); part = "";
      while (/[;|&\n]/.test(command[i + 1] ?? "")) i++;
      continue;
    }
    part += c;
  }
  if (quote) return null;
  parts.push(part.trim());
  const list = [...new Set(parts.filter(Boolean))];
  return list.some(p => /^(?:for|while|until|if|case|do|done|then|else|fi|esac|function|\{|\})\b/.test(p)) ? null : list;
}

export function bashRules(command) {
  const parts = splitCommand(command.trim());
  return parts?.length ? parts.map(p => `Bash(${p})`) : null;
}

export function age(ms) {
  const minutes = Math.floor(ms / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h ago` : `${Math.floor(hours / 24)}d ago`;
}
