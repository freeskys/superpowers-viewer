# Local Superpowers Docs Viewer — TUI Plan

> **Status: IMPLEMENTED.** `47402f6` ([npm release 0.1.0](https://www.npmjs.com/package/superpowers-viewer/v/0.1.0)). See the [design](../specs/2026-11-29-local-superpowers-docs-viewer-design.md).

The browser-based evaluation (docmd, mdbrowse) is superseded by a terminal UI shipped as an npm package.

## Layout

| File | Role |
| --- | --- |
| `src/status.ts` | Pure status parsing, ordering and filtering, shared by Node and the web app. |
| `src/docs.ts` | Load `docs/superpowers/{plans,specs}/*.md` and parse each doc's title and status. |
| `src/web.ts` | `--web` server: `/api/docs` plus the static web app, loopback only, with Host-header and traversal checks. |
| `web/` | React + Tailwind + shadcn/ui app: list, kanban, filter, dark mode, links between docs. |
| `test/web.test.ts` | API, static serving, security checks, port fallback. |
| `src/tui.ts` | Raw-mode terminal UI: list view, kanban view, key handling. |
| `src/cli.ts` | `spview` entry: argument, empty-repo error, piped (non-TTY) output. |
| `test/docs.test.ts` | Loading, status parsing, sort order, wrap and truncation. |
| `test/tui.test.ts` | Drives `run()` through fake input/output: both views, keys, reload, quit, resize. |
| `test/cli.test.ts` | Spawns the built CLI: help, missing docs, piped TSV, default directory. |

## Tasks

- [x] Status detection from status lines, front matter, and checkboxes.
- [x] List view: status-grouped left panel (unfinished on top, done at bottom), document on the right.
- [x] Kanban view: Todo / In Progress / Done (+ No Status) columns, `Tab` to switch, `Enter` to open.
- [x] Reload (`r`), terminal resize, and piped output.
- [x] TypeScript build (`npm run build`) and tests (`npm test`).
- [x] TUI UX pass: focusable panes with titles, view tabs (`1`/`2`), `/` filter, `?` help, `e` to edit, mouse click and per-pane wheel scroll, `NO_COLOR`.
- [x] `--web`: loopback server (`src/web.ts`) with a docs API and a React + Tailwind + shadcn/ui app (`web/`), prebuilt into `dist/web`.
- [x] Coverage gate (`npm run coverage`): at least 80% lines, branches and functions over `src/*.ts`.
- [x] README with install command and an AI prompt.
- [x] Publish `superpowers-viewer` to npm and verify `spview` from a fresh global installation in an isolated npm prefix.

## Verify

```bash
npm install
npm test
node dist/src/cli.js            # TUI on this repo's own docs
node dist/src/cli.js | cat      # piped list
```
