import { div, svg } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle, InputState, Input } from "gpui-base";
import { agents, checking, closeOverlay, exec, keys, machines, openOverlay, panes, props, run, setShared, shared, spaces, terminals, window } from "herdr";
import { coreMachines, DEFAULT_COLOR, PALETTE, markFill, place } from "./spaces.js";
import {
  SORT_MODES, FOLDER_COLORS, agentSortMode, setAgentSortMode, folderColorFill,
  readOrg, folderOf, createFolder, updateFolder, moveFolderBy, deleteFolder, moveAgent,
} from "./org.js";

export function formatShortcut(keys, mac) {
  const labels = mac
    ? { control: "⌃", alt: "⌥", shift: "⇧", platform: "⌘", function: "Fn" }
    : { control: "Ctrl", alt: "Alt", shift: "⇧", platform: "Super", function: "Fn" };
  const modifier = new Map([
    ["ctrl", "control"], ["alt", "alt"], ["shift", "shift"], ["fn", "function"],
    ["cmd", "platform"], ["super", "platform"], ["win", "platform"],
    ["secondary", mac ? "platform" : "control"],
  ]);
  const keyLabels = new Map([...Object.entries(labels), ["escape", "Esc"], ["pageup", "Page Up"], ["pagedown", "Page Down"]]);
  const lowerAscii = text => text.replace(/[A-Z]/g, letter => letter.toLowerCase());

  return (keys ?? "").split(/\p{White_Space}+/u).filter(Boolean).map(stroke => {
    const parts = stroke.split("-");
    const held = new Set();
    let key;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const lower = lowerAscii(part);
      const mod = modifier.get(lower);
      if (mod) {
        held.add(mod);
      } else if (i === parts.length - 1) {
        if (/^[A-Z]$/.test(part)) held.add("shift");
        key = lower;
      } else if (parts[i + 1] === "" && stroke.endsWith("-")) {
        key = "-";
        break;
      } else if (parts[i + 1].length > 1 && parts[i + 1].startsWith(">")) {
        key = part;
        i++;
      } else {
        return stroke;
      }
    }
    if (key === undefined) {
      key = ["shift", "control", "alt", "platform", "function"].find(mod => held.has(mod));
      if (key === undefined) return stroke;
      held.delete(key);
    }
    const first = [...key][0] ?? "";
    const label = keyLabels.get(key) ?? first.toUpperCase() + key.slice(first.length);
    return [...Object.keys(labels).filter(mod => held.has(mod)).map(mod => labels[mod]), label].join(mac ? "" : " ");
  }).join(", ");
}

export function icon(name, size) {
  return svg(`mods/workspace-chrome/${name}.svg`).size(size).flex_none();
}

function unpinIfPinned(address) {
  if (!address) return;
  const a = agents().find(x => x.address === address);
  const t = terminals().find(x => x.address === address);
  if (a?.pinned || t?.labels?.["herdr.pinned"]) run("terminal.pin", { terminal: address, pinned: false });
}

export class SidebarMenu {
  constructor(options, cx) {
    this.options = options;
    this.at = 0;
    this.colors = false;
    this.colorAt = -1;
    this.focus = cx.focus_handle();
    this.focus.focus();

    if (options.menu === "folder-edit") {
      const existing = options.folderId ? readOrg().folders.find(f => f.id === options.folderId) : null;
      this.text = existing?.name ?? "";
      this.folderColor = existing?.color ?? null;
      this.input = InputState.new({ value: this.text, placeholder: "e.g. MindForest, TreeholeHK…" });
      if (this.text) this.input.set_selected_range({ start: 0, end: this.text.length });
      this.input.on("change", (_e, cx) => { this.text = this.input.value(); cx.notify(); });
      this.input.on("submit", () => this.submitFolder());
      this.inputFocused = true;
      this.input.on("focus", (_e, cx) => { this.inputFocused = true; cx.notify(); });
      this.input.on("blur", (_e, cx) => { this.inputFocused = false; cx.notify(); });
      this.input.focus();
      if (!checking()) {
        cx.timer.after(80, () => this.input.focus());
        cx.timer.after(350, () => this.input.focus());
      }
      return;
    }

    if (options.menu === "agents-sort" || options.menu === "folder" || options.menu === "agent-folder") {
      this.scroll = ScrollHandle.new();
      return;
    }

    if (options.menu !== "space") {
      this.scroll = ScrollHandle.new();
      if (!checking()) {
        cx.spawn(async cx => {
          try { this.coreMachines = await coreMachines(); cx.notify(); } catch {}
        });
      }
      return;
    }

    const space = spaces().find(s => s.id === options.space);
    const cwd = space && place(space, panes());
    if (!cwd || checking()) return;
    cx.spawn(async cx => {
      try {
        const on = space.machine;
        const [top, common] = await Promise.all([
          exec("git", ["rev-parse", "--path-format=absolute", "--show-toplevel"], { cwd, on }),
          exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, on }),
        ]);
        if (top.code === 0 && common.code === 0) {
          this.git = common.stdout.replace(/\n$/, "") === `${top.stdout.replace(/\n$/, "")}/.git` ? "main" : "linked";
          cx.notify();
        }
      } catch {}
    });
  }

  submitFolder() {
    const trimmed = String(this.text ?? "").trim();
    if (!trimmed) return;
    const { folderId, assignAgent } = this.options;
    closeOverlay(props().overlay);
    if (folderId) {
      updateFolder(folderId, { name: trimmed, color: this.folderColor });
    } else {
      if (assignAgent) unpinIfPinned(assignAgent);
      createFolder(trimmed, this.folderColor, assignAgent ?? null);
    }
  }

  machines() {
    const close = () => closeOverlay(props().overlay);
    const active = spaces().find(s => s.active)?.machine ?? null;
    const next = machinesFromSpaces();
    const names = new Set([...machines(), ...(this.coreMachines ?? [])].map(m => m.name).filter(Boolean));
    for (const remote of [...names].sort()) {
      if (!next.has(remote)) next.set(remote, null);
    }
    return [
      ...[...next].map(([name, space]) => ({
        label: name ?? "This computer", icon: name ? "server" : "monitor", checked: name === active,
        action: () => {
          close();
          if (space) run("space.select", { id: space.id });
          else run("space.new", { machine: name ?? "" });
        },
      })),
      { label: "Add machine", icon: "plus", action: () => { close(); run("mod.open", { name: "machine-add" }); } },
      { label: "Manage machines", icon: "settings", action: () => { close(); run("app.settings", { section: "machines" }); } },
    ];
  }

  spaceItems() {
    const { space: id } = this.options;
    const command = (label, icon, name) => ({ label, icon, hint: formatShortcut(keys().find(b => b.section === "global"
      && (b.action === name || b.action === `${name}:${id}`))?.keys, window()?.platform === "macos"), action: () => {
      closeOverlay(props().overlay);
      run(name, { id });
    } });
    const worktree = (label, action) => ({ label, icon: "git-branch", action: () => {
      closeOverlay(props().overlay);
      openOverlay({ mod: "worktree", kind: "dialog",
        ...(action === "open" ? { width: 560, height: 480 } : { width: 440, height: 260 }),
        props: { space: id, action } });
    } });
    return [
      command("Rename", "square-pen", "space.rename"),
      ...(this.git ? [worktree("New worktree", "new"), worktree("Open worktree", "open")] : []),
      ...(this.git === "linked" ? [worktree("Remove worktree", "remove")] : []),
      { label: "Color", icon: "circle-check", action: () => { this.colors = !this.colors; this.colorAt = -1; } },
      { ...command("Close", "x", "space.close"), separated: true },
    ];
  }

  agentsSortItems() {
    const active = agentSortMode();
    const close = () => closeOverlay(props().overlay);
    return [
      ...SORT_MODES.map(m => ({
        label: m.label,
        icon: m.icon,
        checked: m.id === active,
        action: () => { setAgentSortMode(m.id); close(); },
      })),
      {
        label: "New folder…",
        icon: "folder-plus",
        separated: true,
        action: () => {
          close();
          openOverlay({ mod: "sheet-side-guarded", kind: "dialog", width: 400, props: { menu: "folder-edit" } });
        },
      },
    ];
  }

  folderItems() {
    const { folderId } = this.options;
    const org = readOrg();
    const idx = org.folders.findIndex(f => f.id === folderId);
    const close = () => closeOverlay(props().overlay);
    return [
      {
        label: "Rename…",
        icon: "square-pen",
        action: () => {
          close();
          openOverlay({ mod: "sheet-side-guarded", kind: "dialog", width: 400, props: { menu: "folder-edit", folderId } });
        },
      },
      {
        label: "Color",
        icon: "circle-check",
        action: () => { this.colors = !this.colors; this.colorAt = -1; },
      },
      ...(idx > 0 ? [{ label: "Move up", icon: "chevron-left", action: () => { moveFolderBy(folderId, -1); close(); } }] : []),
      ...(idx >= 0 && idx < org.folders.length - 1 ? [{ label: "Move down", icon: "chevron-right", action: () => { moveFolderBy(folderId, 1); close(); } }] : []),
      {
        label: "Delete folder",
        icon: "x",
        separated: true,
        danger: true,
        action: () => { deleteFolder(folderId); close(); },
      },
    ];
  }

  agentFolderItems(t) {
    const { address } = this.options;
    const org = readOrg();
    const current = folderOf(org, address);
    const close = () => closeOverlay(props().overlay);
    return [
      ...org.folders.map(f => ({
        label: f.name,
        icon: "folder",
        iconColor: folderColorFill(t, f.color),
        checked: current?.id === f.id,
        action: () => {
          unpinIfPinned(address);
          moveAgent(address, f.id, null, "after");
          if (agentSortMode() !== "custom") setAgentSortMode("custom");
          close();
        },
      })),
      ...(current ? [{
        label: "Remove from folder",
        icon: "minus",
        separated: org.folders.length > 0,
        action: () => {
          moveAgent(address, null, null, "after");
          close();
        },
      }] : []),
      {
        label: "New folder…",
        icon: "folder-plus",
        separated: org.folders.length > 0 || Boolean(current),
        action: () => {
          close();
          openOverlay({ mod: "sheet-side-guarded", kind: "dialog", width: 400, props: { menu: "folder-edit", assignAgent: address } });
        },
      },
    ];
  }

  chooseColor(token) {
    if (this.options.menu === "folder") {
      updateFolder(this.options.folderId, { color: token });
      closeOverlay(props().overlay);
      return;
    }
    const id = this.options.space;
    if (spaces().some(s => s.id === id)) setShared("space.colors", { ...(shared("space.colors") ?? {}), [id]: token });
    closeOverlay(props().overlay);
  }

  renderFolderEdit(t) {
    const editing = Boolean(this.options.folderId);
    const canSubmit = String(this.text ?? "").trim().length > 0;
    const label = text => div().pt(14).pb(6).text_size(11.5).text_color(t.dim).child(text);
    const button = (id, text, primary, disabled, action) => h_flex().id(id).h(32).px(14).items_center().rounded(8)
      .border_1().border_color(primary ? t.solid : t.input).bg(primary ? t.solid : t.raised)
      .text_color(primary ? t.solid_foreground : t.foreground).text_size(12.5).font_medium()
      .when(disabled, el => el.opacity(0.45))
      .when(!disabled, el => el.cursor_pointer().hover(s => s.opacity(0.88)).on_click(action))
      .child(text);
    return v_flex().id("folder-edit").track_focus(this.focus)
      .on_key_down((e, cx) => {
        if (e.key === "escape") { closeOverlay(props().overlay); cx.stop_propagation(); }
      })
      .w_full().min_h(0).p(18).bg(t.popover).text_color(t.foreground)
      .child(h_flex().items_center()
        .child(div().flex_1().text_size(15).font_semibold().child(editing ? "Rename folder" : "New folder"))
        .child(div().text_size(11).text_color(t.dim).child("Esc")))
      .child(label("Name"))
      .child(Input.new(this.input).h(36).px(10).rounded(9).border_1()
        .border_color(this.inputFocused ? t.accent : t.input).bg(t.background).text_size(12.8).text_color(t.foreground))
      .child(label("Color"))
      .child(h_flex().gap(6).items_center().children(FOLDER_COLORS.map(([token, name]) => {
        const picked = (this.folderColor ?? null) === token;
        const fill = folderColorFill(t, token);
        return h_flex().id(`fc-${token ?? "default"}`).size(28).items_center().justify_center().rounded(6)
          .tooltip(name).cursor_pointer().hover(s => s.bg(t.hover))
          .when(picked, el => el.bg(t.selected))
          .on_click((_e, cx) => { this.folderColor = token; cx.notify(); })
          .child(token
            ? h_flex().size(16).items_center().justify_center().rounded(4).bg(fill)
                .when(picked, el => el.child(icon("check", 11).text_color(t.chrome)))
            : h_flex().size(16).items_center().justify_center().rounded(4).border_1().border_color(t.dim)
                .when(picked, el => el.child(icon("check", 10).text_color(t.foreground))));
      })))
      .child(h_flex().pt(20).gap(8).justify_end()
        .child(button("fe-cancel", "Cancel", false, false, () => closeOverlay(props().overlay)))
        .child(button("fe-save", editing ? "Save" : "Create", true, !canSubmit, () => this.submitFolder())));
  }

  render(t) {
    if (this.options.menu === "folder-edit") return this.renderFolderEdit(t);

    const kind = this.options.menu;
    let menu;
    let heading = null;
    if (kind === "space") menu = this.spaceItems();
    else if (kind === "agents-sort") { heading = "Agents view"; menu = this.agentsSortItems(); }
    else if (kind === "folder") menu = this.folderItems();
    else if (kind === "agent-folder") { heading = "Move to folder"; menu = this.agentFolderItems(t); }
    else menu = this.machines();

    const isFolderMenu = kind === "folder";
    const swatches = isFolderMenu ? FOLDER_COLORS : PALETTE;
    const selected = isFolderMenu
      ? (readOrg().folders.find(f => f.id === this.options.folderId)?.color ?? null)
      : (shared("space.colors")?.[this.options.space] ?? DEFAULT_COLOR);

    return v_flex().id("sheet-side-menu").track_focus(this.focus).w_full().min_h(0).p(5).bg(t.popover).text_size(12.8)
      .when(Boolean(this.scroll) && menu.length > 9, el => el.h(300).overflow_y_scrollbar().mode("hover").track_scroll(this.scroll))
      .on_key_down((e, cx) => {
        if (e.key === "escape") {
          if (this.colors) { this.colors = false; this.colorAt = -1; }
          else closeOverlay(props().overlay);
        } else if (e.key === "up" || e.key === "down") {
          this.colorAt = -1;
          this.at = (this.at + (e.key === "down" ? 1 : menu.length - 1)) % menu.length;
          this.scroll?.scroll_to_item(this.at);
        } else if (this.colors && (e.key === "left" || e.key === "right")) {
          const count = swatches.length;
          this.colorAt = this.colorAt < 0 ? (e.key === "right" ? 0 : count - 1)
            : (this.colorAt + (e.key === "right" ? 1 : count - 1)) % count;
        } else if (e.key === "enter") {
          if (this.colors && this.colorAt >= 0) this.chooseColor(swatches[this.colorAt][0]);
          else menu[this.at]?.action();
        } else return;
        cx.stop_propagation();
        cx.notify();
      })
      .when(Boolean(heading), el => el.child(div().px(8).pt(4).pb(5).text_size(11).text_color(t.dim).child(heading)))
      .children(menu.flatMap((item, i) => {
        const color = item.label === "Color";
        const row = h_flex().id(`menu-item-${i}`).h(31).px(8).gap(9).rounded(7).items_center().flex_none()
          .text_color(item.danger ? t.blocked : t.foreground)
          .when(i === this.at, el => el.bg(t.selected)).hover(s => s.bg(t.hover)).cursor_pointer()
          .on_click((_e, cx) => {
            this.at = i;
            item.action();
            cx.notify();
          })
          .child(icon(item.icon, 14).text_color(item.iconColor ?? (item.danger ? t.blocked : t.muted)))
          .child(div().flex_1().truncate().child(item.label))
          .when(Boolean(item.hint), el => el.child(div().flex_none().text_size(11).text_color(t.dim).child(item.hint)))
          .when(item.checked, el => el.child(icon("check", 14)))
          .when(color, el => el.child(icon(`chevron-${this.colors ? "down" : "right"}`, 11).text_color(t.dim)));
        if (item.separated) return [v_flex().flex_none().child(div().mx(7).my(4).h(1).bg(t.border)).child(row)];
        if (!color || !this.colors) return [row];
        return [row, h_flex().h(33).px(6).gap(3).items_center().children(swatches.map(([token, name], j) =>
          h_flex().id(`swatch-${token ?? "default"}`).size(26).items_center().justify_center().rounded(5)
            .tooltip(name).cursor_pointer().hover(s => s.bg(t.hover))
            .when(j === this.colorAt, el => el.bg(t.selected))
            .on_click(() => this.chooseColor(token))
            .child(token
              ? h_flex().size(15).items_center().justify_center().rounded(4).bg(isFolderMenu ? folderColorFill(t, token) : markFill(t, token))
                  .when(token === selected, el => el.child(icon("check", 10).text_color(t.chrome)))
              : h_flex().size(15).items_center().justify_center().rounded(4).border_1().border_color(t.dim)
                  .when(token === selected, el => el.child(icon("check", 10).text_color(t.foreground))))))];
      }));
  }
}

function machinesFromSpaces() {
  const result = new Map([[null, null]]);
  for (const space of spaces()) {
    const name = space.machine ?? null;
    if (!result.get(name) || space.active) result.set(name, space);
  }
  return result;
}
