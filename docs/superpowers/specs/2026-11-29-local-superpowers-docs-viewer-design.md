# Local Superpowers Docs Viewer — Design

> **Status: IMPLEMENTED.** `47402f6` (npm release 0.1.0). Terminal UI shipped as `superpowers-viewer` (`spview`), replacing the earlier browser-based options (docmd, mdbrowse). See the [implementation plan](../plans/2026-11-29-local-superpowers-docs-viewer.md).

## Goal

Browse a repository's `docs/superpowers/plans/` and `docs/superpowers/specs/` together from the terminal. See at a glance which work is unimplemented, in progress, or done, and read any document without leaving the shell.

## Why a TUI instead of a browser viewer

The browser options evaluated earlier (docmd, mdbrowse) needed a dev server, a port, and for docmd a generated `site/` directory. A TUI runs in the same terminal as the coding agent, needs no server or generated files, and is one global install: `npm install -g superpowers-viewer`.

## Usage

Run `spview` from a repository root, or `spview <repo-dir>`. `--tui` (default) opens the terminal viewer. `--web [--port n]` serves the same views as a React app on `127.0.0.1`. When output is piped and `--web` is not given, `spview` prints a tab-separated list (status, kind, path, title).

The web viewer is optional and kept as close to the TUI as possible: same grouping, kanban, filter and keys. It is prebuilt into the package, so the CLI keeps zero runtime dependencies.

## Views

**List.** `1` (or `Tab`) switches to the list. Left panel lists every plan (`P`) and spec (`S`), grouped by status in this order: In Progress, Todo, No Status, Done. Within a group, newest filename first. Right panel shows the selected document as a rendered preview: headings, bullets, `☐`/`☑` tasks, quote bars, rules and aligned tables, with inline markers removed. `m` switches to the raw Markdown source (styled per line) and back, in both viewers; the web viewer also has a Raw/Preview button and remembers the choice.

**Kanban (default).** Both viewers open on a board (the web viewer then remembers the last view) with columns Todo, In Progress, Done, plus No Status when any document has no detectable status. Each card shows title and filename. `Enter` opens the card in list view. The selected document stays focused when switching modes.

## Status detection

1. An explicit status line, matched case-insensitively: `> **Status: NOT IMPLEMENTED.**`, `**Status:** In progress`, or front matter `status: done`. The value is split into clauses (`.` `;` `,` `—` `(`) and the first clause that names a status wins, so `Approved; implementation completed` is Done and `NOT IMPLEMENTED. Then implemented later` is Todo.
   - Todo: not implemented, not started, backlog, todo, draft, proposed, planned, pending.
   - In Progress: in progress, partial(ly), WIP, ongoing, started, implementing.
   - Done: done, implemented, complete(d), shipped, finished, merged.
2. Otherwise, task checkboxes: none checked → Todo, some → In Progress, all → Done.
3. Otherwise No Status.
4. A spec with no progress of its own (no status line or checkboxes, or only `Approved`) takes the status of the plans linked to it, in either direction by whole filename: all done → Done, any done or in progress → In Progress, else Todo. Viewers mark it "from plan". Brainstorming writes specs without a status, and the plan from writing-plans links its spec, so this is the normal case.

## Keys

| Mode | Keys |
| --- | --- |
| List | `←`/`→` or `h`/`l` focus list/doc · `↑`/`↓` or `j`/`k` act on the focused pane · `Enter` read · `PgUp`/`PgDn`/`space`/`b` page · `g`/`G` top/bottom |
| Kanban | `←`/`→`/`↑`/`↓` or `h`/`j`/`k`/`l` move · `Enter`/`space`/click preview · `o` open in list · `Esc` close preview |
| List groups | `c` fold/unfold the current doc's group · `C` all groups · click a header. Folding keeps the open doc open and highlights its header. `j`/`k` skip folded docs. A filter shows all matches. Opening a doc from a link or the kanban unfolds its group. The web viewer remembers folded groups. |
| Both | `1`/`2`/`Tab` switch view · `/` filter (`Esc` clears) · `a` actions · `e` open in `$EDITOR` · `r` reload · `?` help · `q`/`Ctrl+C` quit |
| Actions | `x` the doc's main action, also outside the menu: plan → Execute plan; spec with a linked plan → Open plan (unfinished first, else newest); other spec → Create plan; Done spec without a plan → none · `p` copy path · `y` copy a read prompt · `e` open in editor (web: OS default app) |
| Mouse | Click selects a doc or card · wheel scrolls the panel under the pointer; the list and the doc scroll independently · drag in the doc pane selects text within it and copies on release (Shift-drag for native selection) |

Kanban cards open in a side panel, as in GitHub Projects and Linear's peek, so the board stays in view. The TUI narrows the board to the columns around the cursor, with `‹`/`›` marking hidden columns. The web viewer uses a shadcn `Sheet` with previous/next and "Open in list". The preview follows the cursor, and cards show checklist progress. Web plan cards carry a **Copy Execution Prompt** button (the Execute plan action) in the bottom-right corner; it does not open the card. Toasts raised while the side panel is open render inside it, above its overlay.

TUI conventions follow lazygit, k9s and htop: pane title bars mark focus and show the doc position (`Top`/`42%`/`Bot`), the footer hints change with the context, `?` opens the full help, there is a "terminal too small" notice, and `NO_COLOR` is honoured.

## Actions and live status

`a` opens an action menu for the selected doc or card (web: an **Actions** button and a `⋯` on each card). Execute copies a prompt for the coding agent rather than running one: agents, models and permission modes differ per user, and the prompt works in any of them.

The prompt is written against the Superpowers skills. `writing-plans` already writes the plan header, `- [ ]` steps and the spec link, then asks how to execute, so the spec prompt only adds the Status line. `subagent-driven-development` and `executing-plans` track progress in the agent's todos and ledger, and implementer subagents never see the plan, so the plan prompt asks the controller to set `IN PROGRESS`, tick a task's steps when its review passes, and set `IMPLEMENTED` (plan and spec) after the final review. Both skills work in a git worktree, so the prompt names the absolute path in the main checkout, which is the copy `spview` watches.

Both viewers watch `docs/superpowers/` recursively (`fs.watch`, 150 ms debounce), so a `plans/` folder created after the spec is picked up; while `docs/superpowers/` is missing they check for it every second, and a folder recreated by `git checkout` is watched again. The TUI redraws and keeps the cursor on the same doc, following a card into its new column. The web server pushes a server-sent event on `/api/events`, and the page refetches. Web "Open" is `POST /api/open` with a JSON body, accepted only from the viewer's own origin and only for a listed doc.

## Scope and limits

- Reads only top-level `*.md` files in `plans/` and `specs/`; it never writes to the repository. Status changes come from the agent the prompt is pasted into.
- No runtime dependencies; TypeScript compiled to Node ≥ 22 ESM. The web app is prebuilt into the package.
- The TUI preview drops inline markers rather than styling them (no inline bold or italic). The web viewer renders full GitHub-flavoured Markdown.
- Column widths assume one cell per character, so CJK and emoji titles can misalign.
