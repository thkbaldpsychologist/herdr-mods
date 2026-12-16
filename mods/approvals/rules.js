// "Always allow…": adds entries to Claude Code's user settings on the agent's machine, only after
// the person presses Write in the dialog. Merges as JSON, backs up first, never removes anything.
import { exec } from "herdr";

export const KINDS = {
  bash: { path: "permissions.allow", title: "Exact command" },
  allow: { path: "autoMode.allow", title: "Describe what's allowed" },
  environment: { path: "autoMode.environment", title: "Describe a trusted place" },
};

// argv: settings file, "permissions.allow" | "autoMode.allow" | "autoMode.environment", entries...
const WRITE = String.raw`
import json, os, shutil, sys, tempfile, time
path, where, entries = os.path.realpath(os.path.expanduser(sys.argv[1])), sys.argv[2], sys.argv[3:]
def stop(why):
    print(json.dumps({"ok": False, "error": why})); sys.exit(0)
if where not in ("permissions.allow", "autoMode.allow", "autoMode.environment") or not entries or not all(e.strip() for e in entries): stop("nothing to write")
section, key = where.split(".")
old = None
try:
    with open(path, encoding="utf-8") as f: old = f.read()
except FileNotFoundError: pass
try: data = json.loads(old) if old and old.strip() else {}
except ValueError as e: stop("settings.json isn't valid JSON, so it was left alone: %s" % e)
if not isinstance(data, dict): stop("settings.json isn't a JSON object, so it was left alone")
block = data.setdefault(section, {})
if not isinstance(block, dict): stop("%s isn't an object, so it was left alone" % section)
fresh = key not in block
rows = block.setdefault(key, ["$defaults"] if section == "autoMode" else [])
if not isinstance(rows, list): stop("%s isn't a list, so it was left alone" % where)
added = [e for i, e in enumerate(entries) if e not in rows and e not in entries[:i]]
if not added:
    print(json.dumps({"ok": True, "added": [], "backup": None})); sys.exit(0)
rows.extend(added)
backup = None
if old is not None:
    base = backup = "%s.before-approvals-%s" % (path, time.strftime("%Y%m%d-%H%M%S"))
    n = 1
    while os.path.exists(backup):
        n += 1
        backup = "%s-%d" % (base, n)
    shutil.copy2(path, backup)
os.makedirs(os.path.dirname(path), exist_ok=True)
fd, tmp = tempfile.mkstemp(dir=os.path.dirname(path), prefix=".settings-")
try:
    with os.fdopen(fd, "w", encoding="utf-8") as f: f.write(json.dumps(data, indent=2, ensure_ascii=False) + "\n")
    os.chmod(tmp, os.stat(path).st_mode & 0o777 if old is not None else 0o600)
    if old is not None:
        with open(path, encoding="utf-8") as f:
            if f.read() != old: stop("settings.json changed while this was writing; nothing was written, try again")
    os.replace(tmp, path)
finally:
    if os.path.exists(tmp): os.unlink(tmp)
print(json.dumps({"ok": True, "added": added, "backup": backup, "no_defaults": section == "autoMode" and not fresh and "$defaults" not in rows}))
`;

export async function writeRule(machine, kind, entries, file = "~/.claude/settings.json") {
  const r = await exec("python3", ["-c", WRITE, file, KINDS[kind].path, ...entries], { on: machine ?? undefined, timeout: 15000 });
  try { return JSON.parse(r.stdout.trim().split("\n").at(-1)); }
  catch { return { ok: false, error: r.stderr.trim().split("\n").at(-1) || `python3 ended with ${r.code}` }; }
}
