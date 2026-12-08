# Shared-name groups

> **Status: NOT IMPLEMENTED.** Specs and plans that share a topic slug are not linked unless one file names the other, and a linked group has no category label.

## Goal

Link a spec and a plan when their filenames share a topic slug, and show that slug as the group's category in the list and on the kanban card.

## Approaches

- **Match the topic slug (approved).** Drop a leading `YYYY-MM-DD-` and a trailing `-design`. The same remaining slug links the documents and is the category.
- **Require the same date as well.** A plan written on a later day would stay separate from its spec.
- **Fuzzy similarity.** Near-miss names would join, including unrelated documents.

## Behaviour

- A topic slug is the filename without `.md`, without a leading `YYYY-MM-DD-`, and without a trailing `-design`. Comparison is case-sensitive. An empty slug links nothing.
- `alpha` does not match `alpha-beta`. A spec and a plan match across different dates: `2026-12-06-linked-documents.md` and `2026-12-07-linked-documents-design.md` are one group whose category is `linked-documents`.
- Record the match the same way as a filename mention, without duplicating a plan that is already linked. A spec with no status of its own still takes its status from those plans. **Open plan** still finds them.
- A filename mention still links documents whose slugs differ. Those groups have no category. A group shows a category only when it has more than one document and every member has the same non-empty slug.
- In the list, the category is a dim line above that group's members. On a kanban card it is the top line, then the first member's title, then the existing `Spec · Plan` line. Standalone documents keep their current rows and cards.

## Constraints

- Keep the logic in `src/status.ts`, with no Node APIs. Keep Markdown files unchanged.
- Preserve mention links, status inheritance, preview switching, and piped TSV output as individual documents.
