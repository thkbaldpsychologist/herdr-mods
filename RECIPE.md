# Guarded

A dark Herdr window for directing many coding agents at once. The left sidebar lists spaces, how much of each plan is
left, and every agent grouped by what it needs, with the ones waiting for you on top. Terminals fill the rest. Dialogs
carry a conversation to another agent or machine, reply to selected text, and gather every question agents ask.

![Guarded](preview.png)

## What you see

- **Sidebar, left**: a 46 px top strip, then Spaces, a 117 px "Usage left" block, Agents, and a foot with the machine
  switcher and settings. The lists share the remaining height.
- **Usage left**: one 17 px row per plan with two thin bars, 5-hour and weekly, showing what is left. Red at 10% or
  less, yellow at 30% or less.
- **Agent rows**: program icon, title, age and status; a smaller second line with the key number, folder or machine,
  model, context used and what it is doing. Agents on another machine carry a blue chip.
- **Tab bar, top**: tabs, then Deploys (rocket), keep awake (cup), Files and Changes.
- **Pane header**: program, folder, status, and Reply when text is selected.

## How it behaves

- **Statuses**: blocked rows say "Needs you" in red and go first; working ones show a spinner; done ones wait to be
  seen; idle ones fold together.
- **Hold ⌘** for a third of a second: every tab, space, agent and button with a key shows it as a keycap.
- **⌘J** goes to the agent that has waited longest for you; again for the next.
- **Right-click an agent**: Reply, Continue in…, Rename, split, zoom, close.
- **Continue in…** asks for agent, model, machine, folder and method, then closes. A card at the top right shows
  Pack, Copy, Open and Start, with Stop. The source agent is left alone.
- **Rename** names the tab when the pane is alone in it, else the pane. A given name always wins over the live title.
- **Closing** a pinned tab is refused; closing a running agent asks first.
- Clicks on a row only navigate or open something. They never type into an agent.

## Built from

- `layouts/guarded.json`: Herdr's `main`, with the sidebar, tab bar and pane header replaced, the `usage` block added,
  and three 0 px blocks (`worker: true`) that keep `approvals`, `deploys` and `continue-in` working in the background.
- Mods that are changed copies of Herdr's: `sheet-side-guarded`, `sheet-tabs-guarded`, `sheet-pane-guarded`,
  `menu-guarded`, `picker-guarded`. New ones: `continue-in`, `reply-quote`, `approvals`, `history-search`, `deploys`,
  `agent-menu`, `close-tab-guard`, `close-pane-guard`.
- Shipped mods it opens: `files`, `changes`, `prompt`, `new-menu`, `machine-add`, `worktree`, `agents`.
- Programs: `hc`, `ssh`, `python3`, `git`, `claude`, `codex`, `agy`, and, if present, `memex` and `gh`. Two Swift
  helpers: `cmdwatch` (is ⌘ held?) and `clip` (puts the clipboard back after Insert).
- Mods share state through `shared()`: `continue-in.jobs`, `approvals.pending`, `deploys.status`, `cmdhints.on`.

## Watch out

- **A mod's code may run for about half a second without a pause** (490 ms passed, 520 ms did not, on 0.1.21). Past
  that it is ended with no error, `catch` or `finally`. Split long work and `await` between the portions.
- **Moving a long conversation**: send only the part from the last compaction on, with the messages that compaction
  kept. The rest stays where it was and is joined again when the session comes home.
- Text sent with `hc send` to another machine arrives wrapped in `<hc from=…>`, so a slash command would be chat.
- A file written inside a mod's folder reloads that mod in the middle of its work. Keep data elsewhere.
- Mods can't import each other's files: `core.js` and `engine.js` are the same in `history-search` and
  `picker-guarded`, and `hints.js` in four mods. Change all copies.
- It was made on macOS with Herdr 0.1.21. `deploys` and `approvals` assume `gh` and an agent CLI that is signed in.

## Done when

- `herdr-app check` passes for every mod, and `herdr-app status` shows no errors with the layout on.
- With one working, one idle and one blocked agent, the blocked one is on top and ⌘J goes to it.
- Holding ⌘ shows the keys; letting go hides them.
- An agent told a code word on one machine still knows it after Continue in… to another.
- Renaming a pane from the right-click menu changes the sidebar and the tab at once.
