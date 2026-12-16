// Takes keys and tokens out of a command line before it is shown (same rules as the approvals mod).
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
