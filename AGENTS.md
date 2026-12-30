# Agent instructions

`spview` shows a repo's Superpowers plans and specs by status, in the terminal (`src/tui.ts`) or a local web app (`--web`, `web/`). Read [ARCHITECTURE.md](ARCHITECTURE.md) before changing code.

## Keep ARCHITECTURE.md current

Every architectural change updates `ARCHITECTURE.md` in the same change, not later. Architectural means any of:

- a file or directory added, removed, renamed, or given a new responsibility (section 1);
- a new or changed data flow, front end, HTTP endpoint, or external tool (clipboard, opener, editor) (sections 2, 3, 5);
- a new data store or persisted key, e.g. a `localStorage` key (section 4);
- build, packaging, or release changes (section 6);
- anything touching the server's security checks, or the read-only guarantee (section 7);
- dev/test commands or tooling (section 8);
- a known limit added or removed (section 9);
- a new project term (section 11).

Edit only the sections affected, keep its style (short bullets, real file and function names), and set "Date of last update" in section 10. Bug fixes and UI copy changes that touch none of the above need no update. If unsure, update it.

## Working rules

- `npm test` must pass, and `npm run coverage` must stay at or above 80%.
- `npm run lint`, `npm run format:check` and `npm run typecheck` must pass; CI (`.github/workflows/ci.yml`) runs all four.
- `src/status.ts` stays free of Node APIs: the web bundle imports it.
- Run `npm run sync:orca` after changing `src/docs.ts` or `src/status.ts`; it copies both into `orca-plugin/src/shared/`.
- After changing how `orca-plugin/` launches, tracks or displays agents, ask the user to run the launch check in `ARCHITECTURE.md` section 8 with Claude, Codex and OpenCode. Never commit the sample's progress; reset it after each run.
- The package has zero runtime dependencies; web libraries are dev dependencies, prebuilt into `dist/web`.
- spview never writes to the docs it shows. Status changes come from the prompts in `executePrompt` and `launchPrompt`, which follow the Superpowers skills; recheck them when those skills change.
- Tests never touch the real clipboard or launch apps: inject `IO.copy` / `ServeOptions.opener`.
- After `npx shadcn add …`, change its `import { cn } from "cn"` to `@/lib/utils` and run `npm uninstall cn`.
- Keep README.md (user docs) and `docs/superpowers/specs/` in step with user-visible behaviour.

## Plans and Specs — Status Tags

Every file in `docs/superpowers/plans/` and `docs/superpowers/specs/` carries one status line directly under its title:

- `> **Status: NOT IMPLEMENTED.** <note>`: written, no task executed.
- `> **Status: IN PROGRESS.** <note>`: some tasks merged; name which.
- `> **Status: IMPLEMENTED.** <commit or PR>`: merged to `main`.

Rules:

- A new plan or spec starts as `NOT IMPLEMENTED`. This overrides the default plan template.
- Set `IN PROGRESS` when execution starts and `IMPLEMENTED` in the commit that completes it. A spec follows the status of the plan that implements it.
- Read the tag before treating a doc as a description of current code. `NOT IMPLEMENTED` means the code may differ from the doc.
- An untagged doc has unknown status. Verify it against the code before relying on it; tag it only after checking.

## Workflow models

Use these repository model overrides for the corresponding roles. Roles without a row inherit the workflow defaults. Resolve them before starting or delegating work.

| Role     | Harness | Model             | Effort   |
| -------- | ------- | ----------------- | -------- |
| Planning | claude  | `claude-opus-5-5` | `medium` |
