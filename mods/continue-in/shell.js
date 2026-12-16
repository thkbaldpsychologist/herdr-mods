// POSIX sh snippets that continue-in runs on a machine with exec("sh", ["-c", SCRIPT, "sh", ...args], { on }).
// Pure strings: tested by running them with sh in node. Nothing here deletes or commits; the only
// files written are under ~/.herdr-handoff (and, for a native resume, the copied session file).

// The handoff folder, private to the user.
export const HANDOFF_DIR = ".herdr-handoff";

// The person's own PATH (nvm and friends are often set only in the interactive shell's config),
// put in front of the script that needs it. Reads it from their shell the way Herdr starts agents.
export const USER_PATH = `
__p=$("\${SHELL:-/bin/sh}" -lic 'printf "\\n@@PATH@@%s\\n" "$PATH"' </dev/null 2>/dev/null | sed -n 's/^@@PATH@@//p' | tail -n 1)
[ -n "$__p" ] && PATH="$__p:$PATH" && export PATH
`;

// $HOME and the short host name.
export const WHOAMI = `printf '%s\\n%s\\n' "$HOME" "$(hostname 2>/dev/null | cut -d. -f1)"`;

// Which agent commands exist here ($@: commands). Prints "name<TAB>path" for each found.
export const HAS_COMMANDS = `for c in "$@"; do p=$(command -v "$c" 2>/dev/null) && printf '%s\\t%s\\n' "$c" "$p"; done; exit 0`;

// Git folders up to two levels under $HOME: "path<TAB>branch<TAB>origin" lines, to find where a
// project lives on another machine. Skips the folders macOS asks permission for.
export const REPOS = `
export GIT_OPTIONAL_LOCKS=0
for d in "$HOME"/*/ "$HOME"/*/*/; do
  case "$d" in "$HOME"/Library/*|"$HOME"/Documents/*|"$HOME"/Desktop/*|"$HOME"/Downloads/*|"$HOME"/Movies/*|"$HOME"/Music/*|"$HOME"/Pictures/*) continue;; esac
  [ -e "\${d}.git" ] || continue
  printf '%s\\t%s\\t%s\\n' "\${d%/}" "$(git -C "$d" symbolic-ref --short -q HEAD)" "$(git -C "$d" config --get remote.origin.url)"
done
exit 0
`;

// Git state of a folder ($1), plus project instruction files there and at the repo top.
export const PROBE = `
d="$1"
[ -d "$d" ] || { echo "@@nodir"; exit 0; }
cd "$d" || { echo "@@nodir"; exit 0; }
export GIT_OPTIONAL_LOCKS=0
echo "@@dir"; pwd -P
for n in CLAUDE.md AGENTS.md GEMINI.md .claude/CLAUDE.md; do [ -f "$n" ] && echo "@@file $PWD/$n"; done
if ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then echo "@@nogit"; exit 0; fi
top=$(git rev-parse --show-toplevel)
if [ "$top" != "$PWD" ]; then for n in CLAUDE.md AGENTS.md GEMINI.md; do [ -f "$top/$n" ] && echo "@@file $top/$n"; done; fi
echo "@@top"; echo "$top"
echo "@@branch"; git rev-parse --abbrev-ref HEAD 2>/dev/null
echo "@@head"; git rev-parse HEAD 2>/dev/null
echo "@@status"; git -c core.quotepath=off status --short 2>/dev/null | head -n 200
echo "@@count"; git status --porcelain 2>/dev/null | wc -l | tr -d ' '
echo "@@tracked"; git status --porcelain --untracked-files=no 2>/dev/null | wc -l | tr -d ' '
echo "@@upstream"; git rev-parse --abbrev-ref --symbolic-full-name '@{u}' 2>/dev/null
echo "@@ahead"
if git rev-parse '@{u}' >/dev/null 2>&1; then git rev-list --count '@{u}..HEAD' 2>/dev/null; else git rev-list --count HEAD --not --remotes 2>/dev/null; fi
echo "@@origin"; git config --get remote.origin.url 2>/dev/null
echo "@@log"; git log -5 --oneline --no-decorate 2>/dev/null
echo "@@stat"; git -c core.quotepath=off diff HEAD --stat 2>/dev/null | tail -n 60
echo "@@end"
`;

// Newest Claude Code sessions for a folder ($1 slug, $2 legacy slug).
// Prints "path<TAB>bytes<TAB>mtime<TAB>last ai-title" for up to 6, newest first.
export const FIND_CLAUDE = `
d="$HOME/.claude/projects/$1"
[ -d "$d" ] || d="$HOME/.claude/projects/$2"
[ -d "$d" ] || exit 0
ls -t "$d"/*.jsonl 2>/dev/null | head -n 6 | while IFS= read -r f; do
  s=$(wc -c < "$f" | tr -d ' ')
  m=$(stat -c %Y "$f" 2>/dev/null || stat -f %m "$f" 2>/dev/null)
  t=$(tail -c 3000000 "$f" | grep -o '"aiTitle":"[^"]*"' | tail -n 1 | sed 's/^"aiTitle":"//; s/"$//')
  printf '%s\\t%s\\t%s\\t%s\\n' "$f" "$s" "$m" "$t"
done
`;

// The session a running agent has open: $1 claude|codex|agy, $2 its process id. Claude Code keeps
// ~/.claude/sessions/<pid>.json, Codex holds its rollout open, Antigravity a presence/<id>.lock.
// Same columns as the folder finders below, which are the fallback; prints nothing when unsure.
export const OPEN_SESSION = `
kind="$1"; pid="$2"
PATH="$PATH:/usr/sbin:/sbin"
case "$pid" in ''|*[!0-9]*) exit 0 ;; esac
opened() {
  if [ -d "/proc/$pid/fd" ]; then ls -l "/proc/$pid/fd" 2>/dev/null | sed -n 's/.* -> //p'
  else lsof -p "$pid" -Fn 2>/dev/null | sed -n 's/^n//p'; fi
}
row() {
  s=$(wc -c < "$1" | tr -d ' ')
  m=$(stat -c %Y "$1" 2>/dev/null || stat -f %m "$1" 2>/dev/null)
  printf '%s\\t%s\\t%s\\t%s\\t%s\\n' "$1" "$s" "$m" "$2" "$3"
}
case "$kind" in
  claude)
    id=$(grep -o '"sessionId":"[^"]*"' "$HOME/.claude/sessions/$pid.json" 2>/dev/null | head -n 1 | sed 's/^"sessionId":"//; s/"$//')
    [ -n "$id" ] || exit 0
    # A session that was moved can be in two project folders: the one of the folder it was started in is this
    # agent's (the folder's path with every other character a dash); the newest when that isn't there.
    d=$(grep -o '"cwd":"[^"]*"' "$HOME/.claude/sessions/$pid.json" | head -n 1 | sed 's/^"cwd":"//; s/"$//' | LC_ALL=C sed 's/[^A-Za-z0-9]/-/g')
    f="$HOME/.claude/projects/$d/$id.jsonl"
    [ -n "$d" ] && [ -f "$f" ] || f=$(ls -t "$HOME"/.claude/projects/*/"$id.jsonl" 2>/dev/null | head -n 1)
    [ -f "$f" ] && row "$f" "" "" ;;
  codex)
    opened | grep -E '/\\.codex/sessions/.*/rollout-[^/]*\\.jsonl$' | sort -u | while IFS= read -r f; do
      [ -f "$f" ] || continue
      case "$(head -c 12000 "$f" | head -n 1)" in *'"source":{"subagent"'*) continue ;; esac
      row "$f" "" ""
    done | sort -t "$(printf '\\t')" -k3,3nr | head -n 1 ;;
  agy)
    id=$(opened | sed -n 's#.*/antigravity-cli/presence/\\([^/]*\\)\\.lock$#\\1#p' | head -n 1)
    b="$HOME/.gemini/antigravity-cli"; f="$b/conversations/$id.db"; l="$b/brain/$id/.system_generated/logs/transcript_full.jsonl"
    [ -n "$id" ] && [ -f "$f" ] || exit 0
    [ -f "$l" ] || l=""
    row "$f" "$id" "$l" ;;
esac
exit 0
`;

// Newest Codex rollout (last 30 days) whose session_meta cwd is $1 and that isn't a sub-agent's.
export const FIND_CODEX = `
cwd="$1"
base="$HOME/.codex/sessions"
[ -d "$base" ] || exit 0
find "$base" -type f \\( -name 'rollout-*.jsonl' -o -name 'rollout-*.jsonl.zst' \\) -mtime -30 -exec ls -t {} + 2>/dev/null | head -n 400 | while IFS= read -r f; do
  case "$f" in
    *.zst) h=$(zstd -dc "$f" 2>/dev/null | head -c 12000 | head -n 1) ;;
    *) h=$(head -c 12000 "$f" | head -n 1) ;;
  esac
  case "$h" in *'"source":{"subagent"'*) continue ;; esac
  case "$h" in *"\\"cwd\\":\\"$cwd\\""*) ;; *) continue ;; esac
  s=$(wc -c < "$f" | tr -d ' ')
  m=$(stat -c %Y "$f" 2>/dev/null || stat -f %m "$f" 2>/dev/null)
  printf '%s\\t%s\\t%s\\t\\n' "$f" "$s" "$m"
  break
done
exit 0
`;

// Antigravity CLI: the latest conversation for a folder ($1 cwd). Candidates come from
// cache/last_conversations.json and conversation_metadata.json (WorkspaceURIs); the one whose
// database changed last wins. Prints "db<TAB>bytes<TAB>mtime<TAB>id<TAB>jsonl log (if any)".
export const FIND_AGY = `
base="$HOME/.gemini/antigravity-cli"
[ -d "$base/conversations" ] || exit 0
command -v python3 >/dev/null 2>&1 || { echo "no python3" >&2; exit 3; }
python3 - "$base" "$1" <<'PY'
import json, sys, os
base, cwd = sys.argv[1], sys.argv[2]
ids = []
try:
    m = json.load(open(os.path.join(base, "cache", "last_conversations.json")))
    if m.get(cwd): ids.append(m[cwd])
except Exception: pass
try:
    meta = json.load(open(os.path.join(base, "cache", "conversation_metadata.json"))).get("conversations", {})
    for cid, c in meta.items():
        s = c.get("summary") or {}
        if not c.get("is_internal") and ("file://" + cwd) in (s.get("WorkspaceURIs") or []): ids.append(cid)
except Exception: pass
best = None
for cid in dict.fromkeys(ids):
    db = os.path.join(base, "conversations", cid + ".db")
    if not os.path.isfile(db): continue
    t = max(os.path.getmtime(x) for x in (db, db + "-wal") if os.path.exists(x))
    if best is None or t > best[0]: best = (t, cid, db)
if best:
    t, cid, db = best
    log = os.path.join(base, "brain", cid, ".system_generated", "logs", "transcript_full.jsonl")
    print("%s\t%d\t%d\t%s\t%s" % (db, os.path.getsize(db), int(t), cid, log if os.path.isfile(log) else ""))
PY
`;

// The end of a JSONL transcript, read backwards so huge files stay cheap.
// $1 file, $2 kind (claude|codex), $3 conversation budget, $4 tool-result budget, $5 longest line,
// $6 most bytes to read. Prints "C\t<line>" and "R\t<line>", oldest first.
export const TAIL = `
f="$1"; K="$2"; B="$3"; RB="$4"; M="$5"; CAP="$6"
rev() { if command -v tac >/dev/null 2>&1; then tac "$@"; else tail -r "$@"; fi; }
src() { case "$f" in *.zst) zstd -dc "$f" | rev ;; *) rev "$f" ;; esac; }
src 2>/dev/null | LC_ALL=C awk -v B="$B" -v RB="$RB" -v M="$M" -v CAP="$CAP" -v K="$K" '
{ total += length($0) + 1; if (total > CAP) exit }
length($0) > M { next }
{
  res = 0
  if (K == "claude") {
    if (index($0, "\\"type\\":\\"api-request") || index($0, "\\"isSidechain\\":true")) next
    if (index($0, "\\"type\\":\\"tool_result\\"")) res = 1
    else if (!(index($0, "\\"type\\":\\"user\\"") || index($0, "\\"type\\":\\"assistant\\"") || index($0, "\\"queued_command\\"") || index($0, "\\"type\\":\\"summary\\""))) next
  } else {
    if (index($0, "_call_output\\"") || index($0, "\\"exec_command_end\\"")) res = 1
    else if (!(index($0, "\\"type\\":\\"response_item\\"") || index($0, "\\"type\\":\\"compacted\\""))) next
    else if (index($0, "\\"type\\":\\"reasoning\\"")) next
  }
  if (res) { if (rn < RB) { rn += length($0) + 1; print "R\\t" $0 } }
  else if (cn < B) { cn += length($0) + 1; print "C\\t" $0 }
  if (cn >= B && rn >= RB) exit
}' | rev
`;

// Antigravity rows ($1 db, $2 budget for user/assistant steps, $3 budget for recent tool results):
// "idx type base64" lines. python3 reads SQLite (the database may be open in agy: read-only).
export const AGY_PY = `
import sqlite3, sys, base64
p, B, RB = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
def rows(q):
    try:
        return sqlite3.connect("file:" + p + "?mode=ro", uri=True).execute(q).fetchall()
    except Exception:
        return sqlite3.connect("file:" + p + "?mode=ro&immutable=1", uri=True).execute(q).fetchall()
out = []
for q, budget in (("select idx, step_type, step_payload from steps where step_type in (14, 15) order by idx desc", B),
                  ("select idx, step_type, step_payload from steps where step_type = 132 order by idx desc limit 30", RB)):
    n = 0
    for idx, t, b in rows(q):
        s = base64.b64encode(b or b"").decode()
        n += len(s) + 16
        if n > budget and n != len(s) + 16: break
        out.append("%d %d %s" % (idx, t, s))
sys.stdout.write("\\n".join(out) + "\\n")
`;
export const AGY_DUMP = `
db="$1"; B="$2"; RB="$3"; PY="$4"
if command -v python3 >/dev/null 2>&1; then exec python3 -c "$PY" "$db" "$B" "$RB"; fi
if command -v sqlite3 >/dev/null 2>&1; then
  echo "#hex"
  sqlite3 -readonly "$db" "select idx||' '||step_type||' '||hex(step_payload) from steps where step_type in (14,15) order by idx desc limit 300"
  sqlite3 -readonly "$db" "select idx||' '||step_type||' '||hex(step_payload) from steps where step_type = 132 order by idx desc limit 15"
  exit 0
fi
echo "no python3 or sqlite3 here" >&2; exit 3
`;

// Starts a file that chunks are appended to ($1 part path).
export const CHUNK_BEGIN = `umask 077; mkdir -p "$(dirname "$1")" && : > "$1"`;
// Appends chunks ($1 part path, $2… pieces).
export const CHUNK_APPEND = `f="$1"; shift; for c in "$@"; do printf '%s' "$c"; done >> "$f"`;
// For a session that was moved without its older history ($first: text of its first line after $hl header lines):
// when the file that is there has that line, what it has before it stays (the session came home).
const SPLICE = `if [ -n "$first" ] && [ -f "$dst" ]; then
  n=$(LC_ALL=C grep -n -m 1 -F -- "$first" "$dst" | cut -d: -f1)
  if [ -n "$n" ] && [ "$n" -gt 1 ]; then
    { head -n "$((n - 1))" "$dst"; tail -n "+$((hl + 1))" "$tmp"; } > "$tmp.whole" && mv "$tmp.whole" "$tmp" || { rm -f "$tmp" "$tmp.whole"; exit 4; }
  fi
fi
`;
// Decodes the part into the file ($1 part, $2 file, $3 "gz" to gunzip too). Moves an existing
// file aside to "<file>.before-<stamp>" ($4) instead of replacing it. $5 and $6 as in SPLICE. Prints the new file's size.
export const CHUNK_FINISH = `
umask 077
part="$1"; dst="$2"; gz="$3"; keep="$4"; first="$5"; hl="\${6:-0}"
mkdir -p "$(dirname "$dst")" || exit 3
if base64 -d </dev/null >/dev/null 2>&1; then D="-d"; else D="-D"; fi
tmp="$dst.incoming.$$"
if [ "$gz" = "gz" ]; then base64 $D < "$part" | gzip -dc > "$tmp"; else base64 $D < "$part" > "$tmp"; fi || { rm -f "$tmp"; exit 4; }
${SPLICE}if [ -e "$dst" ] && [ -n "$keep" ]; then mv "$dst" "$dst.before-$keep" || exit 5; fi
mv "$tmp" "$dst" && rm -f "$part" && wc -c < "$dst" | tr -d ' '
`;

// Size of a file ($1).
export const SIZE = `wc -c < "$1" | tr -d ' '`;
// A window of a file as base64 on one line ($1 file, $2 offset, $3 length; length a multiple of 3).
export const READ_B64 = `tail -c +$(($2 + 1)) "$1" | head -c "$3" | base64 | tr -d '\\n\\r'`;

// Where the part of a session begins that its agent still works with: from its last compaction on, with the
// messages that one kept. Everything before is history the agent no longer sees (222 MB became 1.9 MB, and both
// resumed with the same number of tokens, for Claude Code and for Codex, 15 Dec 2026). Prints nothing when unsure.
export const CUT_PY = String.raw`
import sys, os, mmap, json
# Where the part of a session that its agent still uses begins: "<byte offset>\t<bytes of the first line to keep>\t<uuid>".
def claude(m):
    end = len(m)
    while True:
        i = m.rfind(b'"subtype":"compact_boundary"', 0, end)
        if i < 0: return None
        s = m.rfind(b"\n", 0, i) + 1; e = m.find(b"\n", i); e = len(m) if e < 0 else e
        try: o = json.loads(m[s:e])
        except Exception: o = {}
        if o.get("type") == "system" and o.get("subtype") == "compact_boundary" and not o.get("isSidechain"): break
        end = s
    c = o.get("compactMetadata") or {}; seg = c.get("preservedSegment") or {}; kept = c.get("preservedMessages") or {}
    must = [u for u in [seg.get("headUuid"), seg.get("tailUuid")] + list(kept.get("uuids") or []) if u]
    start, first = s, o["uuid"]
    for u in must + list(kept.get("allUuids") or []):
        key = b'"uuid":"' + u.encode() + b'"'
        if m.find(key, start) >= 0: continue
        need = u in must
        j = m.rfind(key, 0 if need else max(0, start - 4000000), start)
        if j < 0:
            if need: return None
            continue
        start, first = m.rfind(b"\n", 0, j) + 1, u
    return start, 0, '"uuid":"%s"' % first
def codex(m):
    end = len(m)
    while True:
        i = m.rfind(b'"type":"compacted"', 0, end)
        if i < 0: return None
        s = m.rfind(b"\n", 0, i) + 1; e = m.find(b"\n", i); e = len(m) if e < 0 else e
        try: o = json.loads(m[s:e])
        except Exception: o = {}
        if o.get("type") == "compacted" and (o.get("payload") or {}).get("replacement_history"): break
        end = s
    h = m.find(b"\n") + 1
    w = (o.get("payload") or {}).get("compaction_response_id")
    return (s, h, '"compaction_response_id":"%s"' % w if w else "") if s > h else None
f, kind = sys.argv[1:3]
with open(f, "rb") as fh:
    m = mmap.mmap(fh.fileno(), 0, access=mmap.ACCESS_READ)
    r = (claude if kind == "claude" else codex)(m)
    if r: print("%d\t%d\t%s" % r)
`;

// A session made ready to move: cwd rewritten, decompressed, gzipped into $3 ($1 source, $2 sed expression,
// $4 CUT_PY, $5 claude|codex, $6 how much history must go before it's worth leaving behind).
// Prints "<packed bytes>\t<bytes left behind>\t<header lines>\t<text in the first line of the rest>".
export const PREPARE_SESSION = `
umask 077
src="$1"; expr="$2"; out="$3"; off=0; head=0; first=
mkdir -p "$(dirname "$out")" || exit 3
case "$src" in *.zst) ;; *)
  if [ -n "$4" ] && command -v python3 >/dev/null 2>&1; then
    r=$(python3 -c "$4" "$src" "$5" 2>/dev/null) || r=
    o=$(printf '%s' "$r" | cut -f1); h=$(printf '%s' "$r" | cut -f2)
    case "$o$h" in ''|*[!0-9]*) ;; *) if [ "$((o - h))" -gt "$6" ]; then off=$o; head=$h; first=$(printf '%s' "$r" | cut -f3); fi ;; esac
  fi ;;
esac
{ if [ "$off" -gt 0 ]; then [ "$head" -gt 0 ] && head -c "$head" "$src"; tail -c "+$((off + 1))" "$src"
  else case "$src" in *.zst) zstd -dc "$src" ;; *) cat "$src" ;; esac; fi; } | sed -E "$expr" | gzip -1 -c > "$out" || exit 4
[ "$head" -gt 0 ] && n=1 || n=0
printf '%s\\t%s\\t%s\\t%s\\n' "$(wc -c < "$out" | tr -d ' ')" "$((off - head))" "$n" "$first"
`;

// Files git would carry ($1 repo top): tracked changes vs HEAD, then untracked, NUL-separated lists
// printed as "T<TAB>path" / "U<TAB>path" lines (paths with newlines are skipped).
export const CHANGED_FILES = `
cd "$1" || exit 3
export GIT_OPTIONAL_LOCKS=0
git -c core.quotepath=off diff HEAD --name-only 2>/dev/null | awk '{ print "T\\t" $0 }'
git -c core.quotepath=off ls-files --others --exclude-standard 2>/dev/null | awk '{ print "U\\t" $0 }'
`;

// Writes a patch of the given files to $2 ($1 repo top, $3 tracked paths, $4 untracked paths, one per line).
// Nothing in the repo changes: git diff only reads, and --no-index diffs new files against /dev/null.
export const MAKE_PATCH = `
top="$1"; out="$2"; tracked="$3"; untracked="$4"
cd "$top" || exit 3
export GIT_OPTIONAL_LOCKS=0
umask 077
mkdir -p "$(dirname "$out")" || exit 3
: > "$out"
printf '%s\\n' "$tracked" | while IFS= read -r p; do
  [ -n "$p" ] && git diff HEAD --binary -- ":(literal)$p" >> "$out" 2>/dev/null
done
printf '%s\\n' "$untracked" | while IFS= read -r p; do
  [ -n "$p" ] && [ -f "$p" ] && { git diff --no-index --binary -- /dev/null "$p" >> "$out" 2>/dev/null; true; }
done
wc -c < "$out" | tr -d ' '
`;

// Applies a patch ($2) in a repo ($1) only when it is clean and at commit $3. Exit codes say why not.
export const APPLY_PATCH = `
cd "$1" || { echo "The folder isn't there."; exit 3; }
export GIT_OPTIONAL_LOCKS=0
[ -z "$(git status --porcelain --untracked-files=no)" ] || { echo "The repo there has uncommitted changes."; exit 4; }
[ "$(git rev-parse HEAD)" = "$3" ] || { echo "The repo there is at another commit."; exit 5; }
git apply --check --binary "$2" 2>&1 || { echo "The changes don't apply cleanly there."; exit 6; }
git apply --binary "$2" 2>&1 && echo applied
`;

// Whether a file exists ($1).
export const EXISTS = `[ -e "$1" ] && echo yes || echo no`;
// A small text file's mtime age in seconds ($1), or nothing.
export const AGE = `[ -f "$1" ] || exit 0; m=$(stat -c %Y "$1" 2>/dev/null || stat -f %m "$1" 2>/dev/null); echo $(( $(date +%s) - m ))`;

// ---- one straight copy over ssh, run from this computer in the background ----
// $1 folder for its notes (pid, code, err), $2 the whole command line. Starts it in a process group of its
// own, so it goes on by itself and can be stopped as a whole. Prints the group's id.
export const STREAM_START = `
umask 077
d="$1"; mkdir -p "$d" || exit 3
rm -f "$d/code" "$d/err"
nohup perl -MPOSIX -e 'POSIX::setsid(); exec @ARGV' sh -c "{ $2 ; } 2>\\"\\$0/err\\"; echo \\$? > \\"\\$0/code\\"" "$d" >/dev/null 2>&1 </dev/null &
echo $!
`;
// $1 the notes folder, $2 group id: "<exit code, gone, or empty while it runs>" then the last line of what went wrong.
export const STREAM_STATE = `if kill -0 -- "-$2" 2>/dev/null; then a=; else a=gone; fi; cat "$1/code" 2>/dev/null || echo "$a"; tail -n 1 "$1/err" 2>/dev/null`;
// $1 group id (as STREAM_START printed it), $2 the notes folder: stops it and tidies up.
export const STREAM_END = `case "$1" in ''|*[!0-9]*) ;; *) [ -f "$2/code" ] || kill -TERM -- "-$1" 2>/dev/null ;; esac; rm -f "$2/code" "$2/err"; rmdir "$2" 2>/dev/null; exit 0`;
// Puts a copied file in its place ($1 part, $2 file, $3 "gz" to gunzip, $4 stamp for the file that was there).
// $5 and $6 as in SPLICE.
export const PLACE = `
umask 077
part="$1"; dst="$2"; gz="$3"; keep="$4"; first="$5"; hl="\${6:-0}"
mkdir -p "$(dirname "$dst")" || exit 3
tmp="$dst.incoming.$$"
if [ "$gz" = "gz" ]; then gzip -dc < "$part" > "$tmp" || { rm -f "$tmp"; exit 4; }; else mv "$part" "$tmp" || exit 4; fi
${SPLICE}if [ -e "$dst" ] && [ -n "$keep" ]; then mv "$dst" "$dst.before-$keep" || exit 5; fi
mv "$tmp" "$dst" && rm -f "$part" && wc -c < "$dst" | tr -d ' '
`;
// "<seconds since the epoch> <bytes>" of a file's last change, or nothing ($1 file).
export const CHANGED = `[ -f "$1" ] && echo "$(stat -c %Y "$1" 2>/dev/null || stat -f %m "$1") $(wc -c < "$1" | tr -d ' ')"; exit 0`;
// Leftovers of moves that were cut off, older than two hours. Only names this mod makes.
export const TIDY = `d="$HOME/.herdr-handoff/.tmp"; [ -d "$d" ] && find "$d" -maxdepth 1 -type f \\( -name '*.part' -o -name '*-session.gz' \\) -mmin +120 -delete; exit 0`;
