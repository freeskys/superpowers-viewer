# Multiple Repositories Implementation Plan

> **Status: IN PROGRESS.** Task 1 under implementation.

**Goal:** Show Superpowers documents from immediate child repositories, labelled with their folder names.

**Architecture:** Keep single-repository mode when the root has `docs/superpowers`; otherwise discover immediate child directories. Load and link each repository independently, carry repository identity through the shared document model, and use it when resolving groups and actions. Extend watching to track children and their document directories.

**Tech Stack:** TypeScript, Node filesystem APIs, node:test, React.

**Spec:** `docs/superpowers/specs/2026-12-18-multiple-repositories-design.md`

## Global Constraints

- Search immediate children only; preserve single-repository behavior.
- Keep documents read-only, server security checks intact, and runtime dependencies at zero.
- Update README, CLI help, architecture and the spec status as required by AGENTS.md.
- Do not commit unless the user asks.

## Review Focus

- Identical filenames in separate repositories must never cross-link or open the wrong plan.
- A child or Superpowers directory created, removed, or recreated while watching must update the viewer.
- Symlinked or inaccessible children must not expose unintended files or crash discovery.
- Existing single-repository titles, actions, watchers, and server open restrictions remain intact.
- Relative paths returned by the web API and copied prompts must identify the correct document.

### Task 1: Add multi-repository discovery and isolation

**Files:** `src/docs.ts`, `src/status.ts`, `src/cli.ts`, `src/tui.ts`, `src/web.ts`, relevant web files, `test/docs.test.ts`, `test/tui.test.ts`, `test/web.test.ts`, `test/cli.test.ts`, `README.md`, `ARCHITECTURE.md`, spec and plan status lines.

**Interfaces:** Preserve `loadDocs(root: string): Doc[]` and `watchDocs(root: string, onChange: () => void): () => void`. Extend `Doc` with optional repository identity if needed; preserve compatibility with existing single-repository fixtures and consumers.

- [ ] Write failing tests for two immediate child repositories with same-named plans and specs: both titles carry their folder prefix, groups and primary actions resolve only within their own repository, and nested directories are excluded. Assert existing root repository titles remain unchanged.
- [ ] Run the relevant tests and confirm they fail for the intended behavior.
- [ ] Implement bounded discovery and per-repository linking, and update shared group and action resolution to use repository identity. Ignore symlinked child directories and tolerate children disappearing or becoming inaccessible during discovery.
- [ ] Write failing watcher tests for a child added after startup, an existing child gaining `docs/superpowers`, document edits, and deletion/recreation; assert cleanup stops notifications. Implement child watcher reconciliation while retaining single-repository watcher behavior.
- [ ] Write CLI and web tests asserting prefixed titles and correct relative paths, and that opening a listed child document works while unlisted paths remain rejected. Check TUI and web actions resolve the correct plan when filenames collide.
- [ ] Update CLI help, README and affected ARCHITECTURE.md sections, including the update date. Update plan and spec status in accordance with AGENTS.md; do not mark implemented before merge to main.
- [ ] Run `npm test`, `npm run coverage`, `npm run lint`, `npm run format:check`, and `npm run typecheck`; all must pass and coverage must remain at least 80%.
- [ ] Request a review of the complete change, address findings, and run appropriate verification again.
