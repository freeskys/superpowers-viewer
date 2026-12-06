# Linked Specs and Plans

> **Status: IMPLEMENTED.** `6c42aaa` (linked grouping, preview switching, and live refresh fixes).

## Goal

Keep a spec and its linked plans together in List and Kanban so readers can find either from one place. Let readers switch directly between those documents from the right-hand preview, including the Kanban side preview.

## Approaches

- **Group linked documents in both views (approved).** Reuse the existing spec-to-plan links. Searching for either document reveals the whole group, and every document opens independently.
- **Add shortcuts to separate documents.** This would provide preview navigation with fewer changes, but linked documents would still appear in different places when their statuses differ.

## Behaviour

- Each linked set appears once in List and once on the Kanban board. A document with no links appears on its own. If two specs share a plan, place all linked documents in the same group so each appears once.
- The group follows its most active plan status in this order: In Progress, Todo, No Status, Done. Each document keeps its own status. Order specs before plans inside a group and order each kind by newest filename first. The first spec names the group. A standalone document names its own group.
- Filtering by title or filename shows the entire group when any member matches. Any member can be opened directly from its group.
- In the web List preview and Kanban sheet, buttons marked **Spec** and **Plan** switch documents in the same panel. If there are several documents of one kind, identify them by title. Show the active document. In the terminal preview, show the available document kinds and use `[` and `]` to move between members, with wraparound. Hide the switch for standalone documents.
- Switching updates the document body, actions, and any selected document indicator. It resets the preview scroll and keeps the current view, filter and Raw preference. A live refresh retains the active document where possible and falls back to the first member if it is removed.

## Constraints

- Reuse the links produced by `linkSpecs`. Keep Markdown files in `plans/` and `specs/` and preserve their metadata.
- Keep `src/status.ts` free of Node APIs. Preserve the existing API and piped TSV output as individual documents.
- Use the existing web and terminal navigation patterns. Keep standalone documents’ selection, actions, keys and filter behaviour.
