# Guarded: a Herdr layout for running several coding agents

[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](https://github.com/the-shop/mitnc/blob/main/LICENSE)

A layout and thirteen mods for the [Herdr](https://herdr.dev) desktop app, made for one person running Claude Code,
Codex and Antigravity side by side, on this Mac and on other machines.

![Guarded](preview.png)

> **As is.** I built this for myself and share it in case it helps. There is no support, Issues are off, and a Herdr
> update may break it. Fork it and change what you like.

## What's in it

| Mod | What it does | Key |
|---|---|---|
| `continue-in` | Carries a conversation on in another agent, with another model, or on another machine. It runs in the background with a progress card. It never touches the agent you came from. | right-click an agent |
| `reply-quote` | Select text in a terminal, write a comment, send both to that agent or to another one. | ⌘R |
| `approvals` | Every agent that waits for a permission or an answer, on all machines, in one window. A small model says what the action would do. Nothing is approved without your click. | ⇧⌘A |
| `picker-guarded` | Herdr's ⌘P, plus past conversations and "Ask AI". | ⌘P |
| `history-search` | Opens [memex](https://github.com/nicosuave/memex) to search every past conversation. | ⇧⌘F |
| `deploys` | Deploys through GitHub Actions, what runs on this Mac, and work not pushed yet. **Ships empty**: list your projects in `mods/deploys/projects.js`. | ⇧⌘R |
| `sheet-side-guarded` | The sidebar: model, context, what an agent is doing, and how much of each plan is left. | |
| `sheet-tabs-guarded` | The tab bar: pinned tabs, keep awake, hold ⌘ to see every key. | ⌘J: go to what needs you |
| `sheet-pane-guarded`, `menu-guarded`, `agent-menu` | Pane headers and right-click menus that go with the rest. | |
| `close-tab-guard`, `close-pane-guard` | Pinned tabs can't be closed, and closing a running agent asks first. | ⌘W, ⇧⌘W |

## Install

macOS only. Ask an agent in Herdr:

```
Read ~/.config/herdr-app/AGENTS.md, then add this layout: https://github.com/thkbaldpsychologist/herdr-mods
```

Or by hand, in this order:

1. Copy `mods/*` to `~/.config/herdr-app/mods/` and `layouts/guarded.json` to `~/.config/herdr-app/layouts/`.
2. Merge `keys.json` into yours. It takes over ⌘P, ⌘W, ⇧⌘W and ⌘Q.
3. Run `sh build-helpers.sh` (needs Xcode's command line tools). Without it, holding ⌘ shows no keys, and Reply's
   Insert doesn't work.
4. `herdr-app do layout.switch '{"name":"guarded"}'`. Your own layout stays as it was; ⇧⌃L switches back.

The mods open each other, so take the whole set unless you want to edit.

## Optional

- **Past conversations**: install [memex](https://github.com/nicosuave/memex). It also lets `continue-in` import a
  conversation between Claude Code and Codex. Without it, a handoff file is used.
- **Usage left**: [claude-hud](https://github.com/jarrodwatts/claude-hud) for Claude, and
  [AI Usage Monitor](https://github.com/Dofeyna/ai-usage-monitor) for the others.
- **Deploys**: `gh`, signed in.
- **Blocked actions in Approvals**: copy `extras/herdr-denied.sh` to `~/.claude/hooks/` and register it as a
  `PermissionDenied` hook in Claude Code. It only logs.
- **Persist agent sessions across Linux reboots**: copy `extras/herdr-persist`, `extras/herdr-agy-autotitle`, and
  `extras/hc-names` to `~/.local/bin/`, and enable the user units under `extras/systemd/` (`herdr-core.service`,
  `herdr-persist.service`). Kept `herdr-core` terminals automatically resume their `agy`, `claude`, and `codex`
  sessions after reboot.
- **The advisor's language and your own rules**: `mods/approvals/owner.js`.

## What it reads, runs and sends

Read this before installing. These mods do more than draw.

- They read the transcripts your agents keep under `~/.claude`, `~/.codex` and `~/.gemini`, here and, over ssh, on the
  machines you added to Herdr.
- `continue-in` copies a conversation to the machine you pick, and, only if you ask for it, uncommitted changes. It
  writes under `~/.herdr-handoff`.
- `approvals` sends the waiting action, its folder and the last lines of the agent's screen to a small model through
  the agent CLI you are signed in to. Things that look like keys are taken out first, but no filter is perfect. It
  keeps its log in `~/.herdr-bus`.
- `deploys` starts workflows, merges pull requests and stops programs, each only after a button and a confirm.

Nothing is sent to me or to a server of mine.

## Licence

[MIT + NO CLAUDE License (`MITNC-1.0`)](LICENSE) (`LicenseRef-MITNC-1.0`) for all original work and modifications. Parts are modified copies of Herdr's own mods under [Apache-2.0](LICENSE-APACHE-2.0) (and bundled `yaml` under ISC); see [NOTICE](NOTICE).
