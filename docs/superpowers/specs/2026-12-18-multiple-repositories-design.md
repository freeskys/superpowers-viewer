# Multiple Repositories Design

> **Status: IN PROGRESS.** Task 1 under implementation.

## Intent

Allow `spview` started in a folder such as `~/Github` to show Superpowers plans and specs from its immediate child repositories, with `[repository-folder]` before each document title.

## Approach

Discover `docs/superpowers` in immediate child directories and reuse the existing document loader. This bounds the search and avoids unrelated nested checkouts and dependency folders; recursive discovery was considered but would include those unintentionally. When the starting directory itself contains Superpowers documents, retain the current single-repository behavior and titles.

## Behavior

- Show documents from all qualifying immediate children in the terminal, web viewer, and piped output; prefix titles with the child folder name.
- Link plans and specs only within their own repository, even when different repositories contain identically named files.
- Preserve opening documents, search, status grouping, and live updates, including children or Superpowers directories appearing after startup.
- Keep the viewer read-only and retain existing server security checks. Do not add runtime dependencies or recursive repository discovery.
- Update user documentation and architecture, and test discovery, isolation, and updates alongside existing behavior.
