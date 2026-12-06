# Linked Specs and Plans Implementation Plan

> **Status: IMPLEMENTED.** `6c42aaa` (linked grouping, preview switching, and live refresh fixes).

> **For agentic workers:** REQUIRED SUB-SKILL: Execute with Orca orchestration under `AGENTS.md`. Track gates and task progress in claude-mem `work_state`.

**Goal:** Group linked specs and plans and add direct switching inside the previews.

**Architecture:** A pure grouping function uses `Doc.plans` to build the same filtered groups for both viewers. Each interface keeps its selected document distinct from the selected group and uses the same group as the source of preview destinations.

**Tech Stack:** TypeScript, Node `node:test`, terminal ANSI UI, React.

**Spec:** [Linked Specs and Plans](../specs/2026-12-06-linked-documents-design.md)

## Global Constraints

- Reuse the links produced by `linkSpecs`. Keep Markdown files in `plans/` and `specs/` and preserve their metadata.
- Keep `src/status.ts` free of Node APIs. Preserve the existing API and piped TSV output as individual documents.
- Use the existing web and terminal navigation patterns. Keep standalone documents’ selection, actions, keys and filter behaviour.
- Only the coordinator edits `ARCHITECTURE.md`, `README.md`, this plan, and the linked spec. Workers commit only their assigned files.

## Review Focus

- Different statuses within a group, including an In Progress plan linked to a Done spec.
- Several plans for one spec and specs sharing a plan. Each document is reachable exactly once from its group.
- Filtering by a single member keeps every member accessible in the preview.
- Switching documents inside an open board preview keeps the group selected and the view open. Existing actions target the active document.
- A live update that moves a group or removes its active member keeps the expected document or falls back within the group.

## Task 1: Shared linked-document groups

**Files:** `src/status.ts`, `test/docs.test.ts`.

**Interfaces**

- Consumes ordered `Doc[]` with `Doc.plans` from `linkSpecs`.
- Produces `export interface DocGroup { id: string; status: Status; docs: Doc[] }` and `export function groupDocs(docs: Doc[], query: string): DocGroup[]` from `src/status.ts`. `id` is the first member’s path. `docs[0]` names the group and is the default preview document.

- [x] Add a failing `node:test` case asserting that a Done spec with a Todo and an In Progress plan belongs to one In Progress group, with all three document objects retained when only one plan matches the filter. Add cases for shared plans, unrelated documents and no match.
- [x] Implement `groupDocs` using the existing filename references and filter semantics. Traverse the links in both directions so shared plans join their specs. Deduplicate by path, order each kind newest first, derive group status from its most active plan by `ORDER`, and keep groups in status order, newest group name source first within each status.
- [x] Run `npm test`, `npm run coverage`, `npm run typecheck`, `npm run lint`, and `npm run format:check`. Commit the assigned files.

## Task 2: Web grouping and preview switch

**Files:** `web/src/App.tsx`, plus a web component only if a control is meaningfully reused outside `App.tsx`.

**Interfaces**

- Consumes Task 1’s `groupDocs(docs: Doc[], query: string): DocGroup[]` and `DocGroup`.
- Produces grouped List rows and Kanban cards, and a shared control rendered near the heading in the right panel and Kanban sheet.

- [x] Capture a failing browser regression using a spec, two differently dated plans including an In Progress plan, and an unrelated document. Search by just one plan’s title, assert the pair remains visible in one group, then assert clicks on **Spec** and **Plan** change the preview in place in both views.
- [x] Render one List group and one board card per `DocGroup` under its group status. Preserve the current document selection and keyboard traversal in List. Render direct member controls on a group. Use each document’s badge or title for clarity where group status and member status differ.
- [x] Add the shared preview switch. Use real buttons, an accessible selected state, and visible titles when a kind repeats. In List update the selected path as a normal document selection. In Kanban update the peeked document without closing the sheet or moving to another card. Reset the relevant scroll area. Keep filtering, Raw mode, and each document’s existing actions.
- [x] Rerun the browser regression. Verify collapsed groups, unlinked documents, group status changes and removed members, the active action after switching, one card per group, and keyboard focus. Run `npm run build`, `npm run typecheck`, `npm run lint`, and `npm run format:check`. Commit the assigned files.

## Task 3: Terminal grouping and preview switch

**Files:** `src/tui.ts`, `test/tui.test.ts`.

**Interfaces**

- Consumes Task 1’s `groupDocs(docs: Doc[], query: string): DocGroup[]` and `DocGroup`.
- Produces the same grouping in the terminal List and Kanban views. `[` and `]` switch preview members in either view.

- [x] Add failing tests using injected IO. Assert both documents appear in one List status section, one board card represents them, searching a plan name retains its spec, and `]` and `[` change the active document in the open preview without moving the group or changing the filter. Cover a group status change and existing standalone navigation.
- [x] Keep document-level selection for List and group-level movement for Kanban. Render members together and use existing keyboard or mouse navigation to open them. Keep the active preview member within the selected group. Add the bracket shortcuts and a visible hint for groups with multiple documents. Clear the document scroll on a switch and preserve existing clipboard, fold, filter and Raw behaviour.
- [x] Run `npm test`, `npm run coverage`, `npm run typecheck`, `npm run lint`, and `npm run format:check`. Commit the assigned files.

## Coordinator verification

- [x] Update `README.md` and relevant `ARCHITECTURE.md` sections for grouping and preview shortcuts. Set the architecture update date.
- [x] Fix the whole-branch review findings: Kanban completion must account for each member's status; previews must close or fall back when a standalone card leaves the filter; live edits and deletions must preserve the query and current matching results in both viewers.
- [x] Document the terminal's filter-clearing exception when a live deletion leaves no matches but a surviving linked preview remains open.
- [x] Rerun all required checks and obtain a passing whole-branch review. Both docs are Implemented in the completing commit after the fixes were integrated on `main`.
