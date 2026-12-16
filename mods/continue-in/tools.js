// Small helpers shared by the dialog (main.js) and the moves that run in the background (carry.js, moves.js).
import { exec, home } from "herdr";
import * as SH from "./shell.js";

export const CHUNK = 100000;          // no single argument over 100 KB
export const PER_CALL = 400000;       // arguments per exec call
export const WINDOW = 3 * 1024 * 1024; // raw bytes read per call when copying a file in pieces (4 MB as base64)

export const key = (machine) => machine ?? "";
export const sameKey = (a, b) => (a ?? null) === (b ?? null);
export const sh = (script, args = [], on = null, timeout = 30000) => exec("sh", ["-c", script, "sh", ...args], { on: on ?? null, timeout });
// With the person's own PATH, for agents and memex.
export const shl = (script, args = [], on = null, timeout = 30000) => exec("sh", ["-lc", `${SH.USER_PATH}\n${script}`, "sh", ...args], { on: on ?? null, timeout });
export const hcRun = (args, timeout = 30000) => exec("hc", args, { timeout }).catch(() => shl('hc "$@"', args, null, timeout));
export const appDo = async (command, args) => {
  const tryIt = (bin) => exec(bin, ["do", command, JSON.stringify(args)], { timeout: 60000 });
  let r = await tryIt("herdr-app").catch(() => null);
  if (!r) r = await tryIt(`${home()}/.local/bin/herdr-app`);
  let out = null;
  try { out = JSON.parse(r.stdout); } catch { out = null; }
  if (r.code !== 0 || !out || out.error) throw new Error(out?.error || r.stderr.trim() || `${command} failed`);
  return out;
};
export const fmtSize = (n) => (n >= 1 << 20 ? `${(n / (1 << 20)).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`);
export const errText = (e) => String(e?.message ?? e ?? "failed").split("\n").filter(Boolean).slice(-2).join(" ");

// Says something to an agent as the person. `hc send` to another machine wraps the text in <hc from="…">, so
// there a slash command would be plain text and the agent would try to answer "the sender". Same result as exec.
export async function say(address, text) {
  const call = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "terminal.send", params: { terminal: address, text } });
  const r = await exec("sh", ["-c", 'PATH="$PATH:$HOME/.local/bin"; unset HC_TERMINAL_ID; printf "%s\\n" "$1" | hc connect', "sh", call], { timeout: 90000 });
  let out = null;
  try { out = JSON.parse(r.stdout.split("\n")[0]); } catch { out = null; }
  const e = out?.error;
  return out?.result ? { code: 0, stdout: "", stderr: "" } : { code: 1, stdout: "", stderr: e ? [e.message, e.data?.hint].filter(Boolean).join(": ") : r.stderr.trim() || "It didn't go through." };
}
