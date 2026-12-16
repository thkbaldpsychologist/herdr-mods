// Keep the Mac awake (replaces Amphetamine): macOS's own `caffeinate -dims` (display, idle,
// disk and system sleep), started detached and tied to Herdr with -w, so it ends when Herdr quits.
// Modes, shared by every window: "off", "on", or "agents" (awake only while an agent is working,
// on any machine). The caffeinate pid lives in localStorage so a reloaded mod finds it again.
import { agents, exec, shared, setShared } from "herdr";

export const AWAKE_KEY = "awake.mode";
export const awakeMode = () => shared(AWAKE_KEY) ?? localStorage.getItem("awake.mode") ?? "off";
export const awakeRunning = () => shared("awake.running") === true;

async function alive(pid) {
  if (!pid) return false;
  const r = await exec("/bin/ps", ["-p", String(pid), "-o", "comm="]).catch(() => null);
  return Boolean(r && r.code === 0 && /caffeinate/.test(r.stdout));
}

async function start() {
  const r = await exec("/bin/sh", ["-c", "/usr/bin/caffeinate -dims -w $PPID >/dev/null 2>&1 & echo $!"]);
  const pid = Number(String(r?.stdout ?? "").trim());
  if (pid) localStorage.setItem("awake.pid", String(pid));
}

async function stop() {
  const pid = Number(localStorage.getItem("awake.pid"));
  if (await alive(pid)) await exec("/bin/kill", [String(pid)]).catch(() => {});
  localStorage.removeItem("awake.pid");
}

// Makes the caffeinate process match the mode. Returns whether it is running now.
export async function syncAwake() {
  const mode = awakeMode();
  const want = mode === "on" || (mode === "agents" && agents().some(a => a.status === "working"));
  const running = await alive(Number(localStorage.getItem("awake.pid")));
  if (want && !running) await start();
  if (!want && running) await stop();
  const now = want ? await alive(Number(localStorage.getItem("awake.pid"))) : false;
  if (awakeRunning() !== now) setShared("awake.running", now);
  return now;
}

export function setAwakeMode(mode) {
  localStorage.setItem("awake.mode", mode);
  setShared(AWAKE_KEY, mode);
  return syncAwake();
}
