# superpowers-viewer

[![CI](https://github.com/freeskys/superpowers-viewer/actions/workflows/ci.yml/badge.svg)](https://github.com/freeskys/superpowers-viewer/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/github/license/freeskys/superpowers-viewer)](LICENSE)
[![Node](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2Ffreeskys%2Fsuperpowers-viewer%2Fmain%2Fpackage.json&query=%24.engines.node&label=node&logo=nodedotjs)](package.json)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6?logo=typescript&logoColor=white)](tsconfig.json)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-brightgreen)](https://github.com/freeskys/superpowers-viewer/pulls)

> See what's planned, in progress, and done — in your terminal or your browser.

[Superpowers](https://github.com/obra/superpowers) is one of the best ways to write code in the agentic era: your agent brainstorms a design, writes a plan, then builds it task by task, saving a spec and a plan to `docs/superpowers/` at every step. Those docs pile up fast, and it gets hard to tell which plan is half done and which spec still needs one.

**superpowers-viewer** (`spview`) is a small tool with one job: help you find your way around your Superpowers plans and specs.

- **See everything at a glance:** every plan and spec on a kanban board (Todo, In Progress, Done), or in a list with `1`.
- **Keep related docs together:** linked specs and plans appear in one group under the most active plan's status. Filtering by either title reveals the full group.
- **Switch in the preview:** use the **Spec** and **Plan** buttons in the web preview, or `[` / `]` in the terminal, to move between linked docs.
- **Watch your agent work:** cards move live as it ticks checkboxes, updates status lines, and writes new docs.
- **Take the next step in one key:** copy a ready-made prompt to execute a plan, or to write the plan for a spec.
- **Read comfortably:** read rendered Markdown in either viewer. The web preview draws static Mermaid diagrams, and the terminal shows their source. Press `m` to see the full Markdown source.
- **Stay in your flow:** terminal by default, browser with `--web`. No config, no runtime dependencies, and it never changes your files.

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

## Get started

```sh
npm install -g superpowers-viewer   # Node 22 or later
npx superpowers-viewer              # or try it without installing
cd my-repo && spview                # terminal viewer
spview --web [--port 8080]          # web viewer, local only (127.0.0.1, default port 4747)
spview ../other-repo                # another repository
spview | cat                        # plain list for scripts: status, kind, path, title
NO_COLOR=1 spview                   # without colours
```

Run `spview` in a parent folder such as `~/Github` to browse documents in its immediate child folders. Titles are prefixed with the child folder name, for example `[my-repo] Plan`. If the current folder has its own `docs/superpowers`, only that repository is shown.

Getting `EACCES` on install? Don't use `sudo`; install Node with [nvm](https://github.com/nvm-sh/nvm) or follow [npm's fix](https://docs.npmjs.com/resolving-eacces-permissions-errors-when-installing-packages-globally).

Or paste this into your coding agent:

```text
Install superpowers-viewer with `npm install -g superpowers-viewer`, run `spview | cat`
here, and summarise which Superpowers plans and specs are Todo, In Progress, and Done.
For any doc listed as "No Status", check whether it is built and add the matching status
line under its title: `> **Status: NOT IMPLEMENTED.**`, `IN PROGRESS.` or `IMPLEMENTED.`
Then tell me to run `spview` (terminal) or `spview --web` (browser) to browse them.
```

## Keys

Both viewers share these keys. Press `?` for the full list.

| Key                         | Action                                                                       |
| --------------------------- | ---------------------------------------------------------------------------- |
| arrows / `h` `j` `k` `l`    | Move between cards, docs and columns; scroll a focused doc                   |
| `Enter` / `space` · `Esc`   | Preview a card beside the board, or read a doc · close / clear the filter    |
| `1` / `2` / `Tab` · `o`     | List / kanban / toggle · open the card in the list                           |
| `[` / `]`                   | Switch between linked documents in the terminal preview                      |
| `PgUp` `PgDn` `b` · `g` `G` | Page the doc · top / bottom                                                  |
| `/` · `c` `C`               | Filter by title or filename · fold the group / all groups                    |
| `x` · `a`                   | The doc's main action (see below) · all actions                              |
| `m`                         | Rendered preview ↔ raw Markdown (web: also the **Raw** / **Preview** button) |
| `e` · `r` · `q`             | Open in `$EDITOR` · reload · quit                                            |

## Actions

The main action (`x`, or the button beside each doc) follows the Superpowers flow:

| Doc                      | Main action                                                           |
| ------------------------ | --------------------------------------------------------------------- |
| Plan                     | **Execute plan**: copies a `subagent-driven-development` prompt       |
| Spec with a linked plan  | **Open plan**: jumps to it (an unfinished one first, else the newest) |
| Spec without a plan      | **Create plan**: copies a `writing-plans` prompt                      |
| Done spec without a plan | None; nothing left to do                                              |

`a` (or `⋯`) also copies the doc's path or a "summarise what remains" prompt, and opens the doc in your editor. On the web board, standalone unfinished plan cards have a **Copy Execution Prompt** button. For linked groups, open the card and switch to the plan to see its actions.

Paste the prompt into your agent. It asks the agent to keep the doc current (set `Status: IN PROGRESS`, tick each `- [ ]`, then `Status: IMPLEMENTED`) at its absolute path, so even an agent in a git worktree moves the card on your board. Copying uses `pbcopy`, `wl-copy`, `xclip`, `xsel` or `clip`, falling back to OSC 52; the web viewer shows the text to copy by hand if the browser blocks the clipboard.

## Orca plugin

The same plans-and-specs view is available as an [Orca](https://github.com/stablyai/orca) sidebar panel, SPView: `orca plugin install freeskys/spview-orca`. It lists the focused workspace's plans and specs, opens a linked spec and plan, and starts Claude, Codex or OpenCode on a plan after one confirmation. Requires Orca 1.4.260 or later; see [orca-plugin/README.md](orca-plugin/README.md) for approval, permissions and v1 limits.

## Status

`spview` reads a doc's `> **Status: …**` line (`NOT IMPLEMENTED` → Todo, `IN PROGRESS`, `IMPLEMENTED` → Done); without one, its checkboxes decide. A spec without a status follows its linked plan. A doc in **No Status** just needs a status line.

## Development

```sh
npm install         # also builds the CLI and web app
git config --local core.hooksPath .githooks
npm test            # build + tests (npm run coverage fails below 80%)
npm run lint        # ESLint; also format, format:check, typecheck
npm run dev:web     # Vite dev server; run `spview --web` alongside for the API
```

Enable the hook once per clone with the Git command above. It blocks commits when staged files fail Prettier. To fix a failure, format the flagged files and stage the fixes before committing again.

CI runs `npm audit`, lint, format, type checks and coverage on Node 22, 24 and 26; Dependabot keeps dependencies current. The web app (`web/`, React + Tailwind + shadcn/ui) is prebuilt into `dist/web`. See [ARCHITECTURE.md](ARCHITECTURE.md).

## License

MIT License - see [LICENSE](LICENSE) file for details.
