import { setShared, shared } from "herdr";

export const ORG_KEY = "agents.org";
export const SORT_KEY = "agents.sort";

export const SORT_MODES = [
  { id: "custom", label: "Custom & folders", icon: "folder" },
  { id: "priority", label: "Priority", icon: "clock" },
  { id: "grouped", label: "Grouped by space", icon: "layers" },
];

export const FOLDER_COLORS = [
  [null, "Default"],
  ["ansi6", "Cyan"],
  ["ansi3", "Yellow"],
  ["ansi4", "Blue"],
  ["ansi5", "Magenta"],
  ["ansi2", "Green"],
  ["ansi1", "Red"],
];

export function agentSortMode() {
  const value = shared(SORT_KEY);
  return SORT_MODES.some(m => m.id === value) ? value : "custom";
}

export function setAgentSortMode(mode) {
  if (SORT_MODES.some(m => m.id === mode)) setShared(SORT_KEY, mode);
}

export function folderColorFill(t, token) {
  if (!token) return t.muted;
  if (/^#[0-9a-f]{6}$/i.test(token)) return token;
  return t[token] ?? t.muted;
}

export function readOrg() {
  const raw = shared(ORG_KEY);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { v: 1, folders: [], order: [], pinnedOrder: [] };
  }
  const seen = new Set();
  const dedup = list => {
    if (!Array.isArray(list)) return [];
    const out = [];
    for (const item of list) {
      if (typeof item !== "string" || !item || seen.has(item)) continue;
      seen.add(item);
      out.push(item);
    }
    return out;
  };
  const folders = [];
  const folderIds = new Set();
  for (const f of Array.isArray(raw.folders) ? raw.folders : []) {
    if (!f || typeof f !== "object" || typeof f.id !== "string" || !f.id || folderIds.has(f.id)) continue;
    folderIds.add(f.id);
    const name = typeof f.name === "string" && f.name.trim() ? f.name.trim() : "Folder";
    const color = typeof f.color === "string" && f.color ? f.color : null;
    folders.push({ id: f.id, name, color, collapsed: Boolean(f.collapsed), agents: dedup(f.agents) });
  }
  const order = dedup(raw.order);
  const pinnedSeen = new Set();
  const pinnedOrder = [];
  for (const item of Array.isArray(raw.pinnedOrder) ? raw.pinnedOrder : []) {
    if (typeof item !== "string" || !item || pinnedSeen.has(item)) continue;
    pinnedSeen.add(item);
    pinnedOrder.push(item);
  }
  return { v: 1, folders, order, pinnedOrder };
}

export function writeOrg(org) {
  setShared(ORG_KEY, org);
}

export function initOrgIfNeeded() {
  if (shared(ORG_KEY)) return;
  writeOrg({ v: 1, folders: [], order: [], pinnedOrder: [] });
  setShared(SORT_KEY, "custom");
}

export function folderOf(org, address) {
  return org.folders.find(f => f.agents.includes(address)) ?? null;
}

export function createFolder(name, color = null, assignAgent = null) {
  const trimmed = String(name ?? "").trim();
  if (!trimmed) return null;
  const org = readOrg();
  const id = `f_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const folder = { id, name: trimmed, color: color || null, collapsed: false, agents: [] };
  if (assignAgent) {
    removeAddressEverywhere(org, assignAgent);
    folder.agents.push(assignAgent);
  }
  org.folders.push(folder);
  writeOrg(org);
  if (agentSortMode() !== "custom") setAgentSortMode("custom");
  return folder;
}

export function updateFolder(folderId, { name, color } = {}) {
  const org = readOrg();
  const folder = org.folders.find(f => f.id === folderId);
  if (!folder) return false;
  if (name !== undefined) {
    const trimmed = String(name ?? "").trim();
    if (!trimmed) return false;
    folder.name = trimmed;
  }
  if (color !== undefined) folder.color = color || null;
  writeOrg(org);
  return true;
}

export function toggleFolderCollapsed(folderId) {
  const org = readOrg();
  const folder = org.folders.find(f => f.id === folderId);
  if (!folder) return;
  folder.collapsed = !folder.collapsed;
  writeOrg(org);
}

export function moveFolderBy(folderId, delta) {
  const org = readOrg();
  const idx = org.folders.findIndex(f => f.id === folderId);
  if (idx < 0) return;
  const next = idx + delta;
  if (next < 0 || next >= org.folders.length) return;
  const [moved] = org.folders.splice(idx, 1);
  org.folders.splice(next, 0, moved);
  writeOrg(org);
}

export function reorderFolder(sourceId, targetId, edge = "before") {
  if (!sourceId || !targetId || sourceId === targetId) return;
  const org = readOrg();
  const from = org.folders.findIndex(f => f.id === sourceId);
  if (from < 0) return;
  const [moved] = org.folders.splice(from, 1);
  const to = org.folders.findIndex(f => f.id === targetId);
  if (to < 0) {
    org.folders.push(moved);
  } else {
    org.folders.splice(edge === "after" ? to + 1 : to, 0, moved);
  }
  writeOrg(org);
}

export function deleteFolder(folderId) {
  const org = readOrg();
  const idx = org.folders.findIndex(f => f.id === folderId);
  if (idx < 0) return;
  const [removed] = org.folders.splice(idx, 1);
  const existing = new Set(org.order);
  for (const addr of removed.agents) {
    if (!existing.has(addr)) org.order.push(addr);
  }
  writeOrg(org);
}

function removeAddressEverywhere(org, address, keepPinned = false) {
  for (const f of org.folders) {
    const i = f.agents.indexOf(address);
    if (i >= 0) f.agents.splice(i, 1);
  }
  const oi = org.order.indexOf(address);
  if (oi >= 0) org.order.splice(oi, 1);
  if (!keepPinned) {
    const pi = org.pinnedOrder.indexOf(address);
    if (pi >= 0) org.pinnedOrder.splice(pi, 1);
  }
}

function mergeVisibleOrder(stored, visible) {
  const out = [];
  const seen = new Set();
  for (const id of visible ?? []) {
    if (id && !seen.has(id)) { seen.add(id); out.push(id); }
  }
  for (const id of stored ?? []) {
    if (id && !seen.has(id)) { seen.add(id); out.push(id); }
  }
  return out;
}

export function moveAgent(address, targetContainer, targetAddress = null, edge = "after", visibleInTarget = null) {
  if (!address || (targetAddress && targetAddress === address)) return;
  const org = readOrg();

  if (targetContainer === "__pinned__") {
    let list = mergeVisibleOrder(org.pinnedOrder, visibleInTarget);
    const prev = list.indexOf(address);
    if (prev >= 0) list.splice(prev, 1);
    insertRelative(list, address, targetAddress, edge);
    org.pinnedOrder = list;
    writeOrg(org);
    return;
  }

  let targetList;
  if (targetContainer === null) {
    targetList = mergeVisibleOrder(org.order, visibleInTarget);
  } else {
    const folder = org.folders.find(f => f.id === targetContainer);
    if (!folder) return;
    targetList = mergeVisibleOrder(folder.agents, visibleInTarget);
  }

  removeAddressEverywhere(org, address);
  const idx = targetList.indexOf(address);
  if (idx >= 0) targetList.splice(idx, 1);
  insertRelative(targetList, address, targetAddress, edge);

  if (targetContainer === null) {
    org.order = targetList;
  } else {
    const folder = org.folders.find(f => f.id === targetContainer);
    if (folder) folder.agents = targetList;
  }
  writeOrg(org);
}

function insertRelative(list, item, target, edge) {
  if (!target) {
    if (edge === "before") list.unshift(item);
    else list.push(item);
    return;
  }
  const at = list.indexOf(target);
  if (at < 0) {
    list.push(item);
    return;
  }
  list.splice(edge === "after" ? at + 1 : at, 0, item);
}

export function orderByList(items, orderList) {
  const pos = new Map();
  for (let i = 0; i < orderList.length; i++) pos.set(orderList[i], i);
  const known = [];
  const fresh = [];
  for (const item of items) {
    if (pos.has(item.agent.address)) known.push(item);
    else fresh.push(item);
  }
  known.sort((a, b) => pos.get(a.agent.address) - pos.get(b.agent.address));
  return [...known, ...fresh];
}
