# superpowers-viewer

[![CI](https://github.com/freeskys/superpowers-viewer/actions/workflows/ci.yml/badge.svg)](https://github.com/freeskys/superpowers-viewer/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/github/license/freeskys/superpowers-viewer)](LICENSE)
[![Node](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2Ffreeskys%2Fsuperpowers-viewer%2Fmain%2Fpackage.json&query=%24.engines.node&label=node&logo=nodedotjs)](package.json)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6?logo=typescript&logoColor=white)](tsconfig.json)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-brightgreen)](https://github.com/freeskys/superpowers-viewer/pulls)

> See what's planned, in progress, and done — in your terminal or your browser.

A tiny viewer for the plans and specs that [Superpowers](https://github.com/obra/superpowers) writes to `docs/superpowers/`.

```
 spview   1 List   2 Kanban                                  4 docs · ~/code/my-app
 ○ Todo (2)                │ ◐ In Progress (1)         │ ✓ Done (1)
───────────────────────────│───────────────────────────│───────────────────────────
 P  Billing plan           │ P  Auth rollout           │ S  Auth design
    0/2 · 2026-11-30-billi…│    1/4 · 2026-11-29-auth  │    2026-11-28-auth-design
                           │                           │
 S  Billing design         │                           │
    2026-11-30-billing-des…│                           │
 ←→↑↓ move  enter preview  o open in list  x execute plan  a actions  / filter
```

## Highlights

- Opens on a kanban board: Todo, In Progress, Done
- List view with one key (`1` or `Tab`): unfinished work on top, done at the bottom
- Docs rendered as a readable preview; `m` flips to the raw Markdown
- Terminal UI by default, or a web UI with `--web`
- Reads the status lines and checkboxes you already write
- Action menu: copy a ready-made Superpowers prompt to execute a plan, or write one from a spec
- Live refresh: status, checkboxes and new plans or specs appear as your agent writes them
- Filter, mouse support, open in `$EDITOR`
- Zero runtime dependencies and read-only

## Install

```sh
npm install -g superpowers-viewer
```

Requires Node 22 or later.

## Usage

```sh
cd my-repo
spview
```

That's it. It opens on the kanban board: use the arrows to pick a card, `Enter` to preview it, `m` to see its raw Markdown, and `1` for the list view. Press `?` for all keys.

```sh
spview --web            # web viewer at http://127.0.0.1:4747
spview --web --port 8080
spview ../other-repo    # view another repository
spview | cat            # plain list for scripts: status, kind, path, title
```

| Flag         |                                                                                                      |
| ------------ | ---------------------------------------------------------------------------------------------------- |
| `--tui`      | Terminal viewer (default)                                                                            |
| `--web`      | Local web viewer. It binds to `127.0.0.1` only and uses the next free port if the chosen one is busy |
| `--port <n>` | Port for `--web` (default `4747`)                                                                    |

### Or let your AI agent do it

Paste into Claude Code, Codex, or any coding agent:

```text
Install superpowers-viewer with `npm install -g superpowers-viewer`, run `spview | cat`
here, and summarise which Superpowers plans and specs are Todo, In Progress, and Done.
For any doc listed as "No Status", add `> **Status: NOT IMPLEMENTED.**` under its title.
Then tell me to run `spview` (terminal) or `spview --web` (browser) to browse them.
```

## Keys

The terminal and web viewers share the same keys.

| Key                         | Action                                                                                                               |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `↑` `↓` / `j` `k`           | Select a doc, or scroll the doc when it has focus                                                                    |
| `←` `→` / `h` `l`           | Focus list / doc · move column (kanban)                                                                              |
| `Enter` / `space`           | Read the doc · preview the card beside the board (kanban)                                                            |
| `o`                         | Open the kanban card in List view                                                                                    |
| `Esc`                       | Close the preview · clear the filter                                                                                 |
| `PgUp` `PgDn` / `space` `b` | Page the doc                                                                                                         |
| `g` / `G`                   | Top / bottom of the doc                                                                                              |
| `1` / `2` / `Tab`           | List / kanban / toggle                                                                                               |
| `c` / `C`                   | Collapse or expand the current status group / all groups (click a group header too)                                  |
| `/`                         | Filter by title or filename; `Esc` clears                                                                            |
| `x`                         | The doc's main action: **Execute plan** on a plan; on a spec, **Open plan** if one links to it, else **Create plan** |
| `a`                         | Action menu for the doc or card (see below)                                                                          |
| `m`                         | Switch the doc between the rendered preview and raw Markdown (web: also the **Raw** / **Preview** button)            |
| `e`                         | Open the doc in `$VISUAL` / `$EDITOR` (terminal)                                                                     |
| `r`                         | Reload from disk (both viewers also watch the files)                                                                 |
| `?`                         | Help                                                                                                                 |
| `q`                         | Quit                                                                                                                 |

When every doc is Done, the list shows a 🎉 "All Superpowers shipped!" page in place of a doc (unfold Done with `c` to read them) and the empty kanban columns cheer you on.

In kanban, a card opens in a side panel and the board stays in view. `↑`/`↓` step through the column with the panel following, and each card shows its checklist progress (`1/4`):

```
 spview   1 List   2 Kanban                                  4 docs · ~/code/my-app
 ‹ ◐ In Progress (1) ›                │  plan · In Progress · 2026-11-29-auth.… All
────────────────────────────────────  │ Auth rollout
 P  Auth rollout                      │
    1/4 · 2026-11-29-auth             │ │ Status: IN PROGRESS. Step 2 of 4.
                                      │
                                      │ ☑ Session store
                                      │ ☐ Token refresh
                                      │ ☐ Logout everywhere
                                      │ ☐ Audit log
 ↑↓ next card  PgUp/PgDn scroll  m raw  o open in list  esc close  x execute plan
```

The doc is shown as a rendered preview: headings, `☐`/`☑` tasks, bullets, quotes and aligned tables, without the Markdown markers. Press `m` (or click **Raw** in the web viewer) to see the source as written, and again to go back. The web viewer remembers your view (kanban or list) and preview/raw choice.

In the terminal, clicking selects a doc or opens a card, and the wheel scrolls the panel under the pointer. Drag in the doc pane to select text there and copy it on release; dragging past the edge scrolls. For the terminal's own selection across the whole screen, hold `Shift` (`Option` in iTerm2, `Fn` in Terminal.app). Set `NO_COLOR=1` to turn off colours.

## Actions

Each doc's main button (`x` in both viewers) follows where it is in the Superpowers flow:

| Doc                      | Main action                                                           |
| ------------------------ | --------------------------------------------------------------------- |
| Plan                     | **Execute plan**: copies the execute prompt                           |
| Spec with a linked plan  | **Open plan**: jumps to it (an unfinished one first, else the newest) |
| Spec without a plan      | **Create plan**: copies the writing-plans prompt                      |
| Done spec without a plan | None; nothing left to do                                              |

In the web viewer's kanban, unfinished plan cards also have a **Copy Execution Prompt** button in the bottom-right corner, so you can copy the prompt without opening the card.

Press `a`, or click `⋯`, for everything:

| Key | Action                                                                                                                                                                    |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `x` | The main action above. The execute prompt targets `superpowers:subagent-driven-development` (or `executing-plans`); the create prompt targets `superpowers:writing-plans` |
| `p` | Copy the doc's repo-relative path                                                                                                                                         |
| `y` | Copy a "read this doc and summarise what remains" prompt                                                                                                                  |
| `e` | Open in `$EDITOR` (terminal) or the OS default app (web)                                                                                                                  |

Paste the prompt into your coding agent. Superpowers tracks progress in the agent's own to-do list and ledger, so the prompt also asks the agent to keep the doc current: set `> **Status: IN PROGRESS.**`, tick each task's `- [ ]` once it passes review, and set `> **Status: IMPLEMENTED.**` at the end. It names the doc's absolute path, so an agent working in a git worktree updates the copy that `spview` watches. Leave `spview` open and the doc moves across the board as the agent works.

`spview` copies with `pbcopy`, `wl-copy`, `xclip`, `xsel` or `clip`, falling back to the terminal's clipboard (OSC 52). The web viewer shows the prompt to copy by hand if the browser blocks the clipboard.

## Status

`spview` reads the first status line in each doc:

```md
> **Status: NOT IMPLEMENTED.** → Todo
> **Status:** In progress → In Progress
> status: done (front matter) → Done
```

Clauses are read in order and the first one naming a status wins, so `Approved; implementation completed` is **Done**, while a bare `Approved` (a design that passed brainstorming's approval but isn't built yet) is **Todo**. With no status line, checkboxes decide: none ticked is **Todo**, some is **In Progress**, and all is **Done**. A doc with neither lands in **No Status**.

Superpowers writes the spec first and never gives it a status, so a spec with no status line (or only `Approved`) follows the plan linked to it, in either direction by filename: any plan in progress makes it **In Progress**, all done makes it **Done**. It's marked "from plan", and it updates live as the agent ticks the plan's boxes.

## FAQ

**Where does it look?** It reads `docs/superpowers/plans/*.md` and `docs/superpowers/specs/*.md` under the given directory.

**Does it change my files?** No. It only reads them. `e` opens your own editor, and the prompts from `a` ask your agent to update the docs.

**Is `--web` exposed to my network?** No. It listens on `127.0.0.1` only and rejects requests whose `Host` header isn't local. "Open" only accepts JSON from its own origin, and only for docs it lists.

## Development

```sh
npm install         # also builds the CLI and web app
npm test            # build + tests
npm run coverage    # fails below 80% (Node ≥ 22.8)
npm run lint        # ESLint
npm run format      # Prettier (CI runs format:check)
npm run typecheck   # tsc for CLI + web
npm run dev:web     # Vite dev server for the web app; run `spview --web` alongside for the API
```

CI (GitHub Actions) runs `npm audit`, lint, the format check, the type check and the tests with coverage on Node 22, 24 and 26 for every push to `main` and every pull request. Dependabot keeps dependencies and actions up to date.

The web app lives in `web/` (React, Tailwind CSS, shadcn/ui) and is prebuilt into `dist/web`, so users install no extra dependencies. See [ARCHITECTURE.md](ARCHITECTURE.md) for how the pieces fit together.

## License

MIT
