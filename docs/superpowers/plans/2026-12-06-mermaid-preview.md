# Mermaid Web Preview Implementation Plan

> **Status: IN PROGRESS.** Task 1 is implemented and verified in the worktree. Pending merge to main.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to execute this single task inline. Track the checkboxes in claude-mem `work_state` and keep the plan and spec status tags current under `AGENTS.md`.

**Goal:** Render fenced Mermaid diagrams in the web list and kanban previews, with a readable fallback per diagram.

**Architecture:** Handle Mermaid at the `<pre>` boundary in `DocBody`. A React component loads a restricted local renderer frame on demand and owns the loading and fallback states for each SVG image.

**Tech Stack:** React 19, TypeScript, react-markdown, Vite, Mermaid.

**Spec:** [Mermaid Diagrams in the Web Preview](../specs/2026-12-06-mermaid-preview-design.md)

## Global Constraints

- Keep zero npm runtime dependencies. Mermaid is a development dependency bundled into `dist/web`.
- Serve renderer assets locally. Rendering ordinary diagrams needs no CDN or remote render API.
- Treat the diagram source as untrusted. Use Mermaid’s strict security configuration in a frame whose content security policy blocks document-selected network requests. Display the result as an SVG image. Diagram callbacks and interactive links are out of scope.
- Keep verification in the existing browser workflow and run the repository’s required checks.

## Review Focus

- A diagram finishes after navigation, a live file edit, or a Raw toggle. Only the current preview can display its result.
- A malformed diagram or blocked Mermaid chunk leaves the source visible and the rest of the Markdown intact.
- Several diagrams render independently. A failure or a repeated block never overwrites a sibling.
- A wide diagram stays inside the preview at a narrow viewport width and is legible in both themes.
- Document configuration cannot enable callbacks, clickable diagrams, or unsafe markup in the page. Inspect requests during rendering as well as the finished image.

## Task 1: Render Mermaid fences in the shared web preview

**Files**

- Create `web/src/components/MermaidDiagram.tsx` for loading, rendering, and fallback.
- Create `web/mermaid.html` and `web/src/mermaid-frame.ts` for the restricted renderer document.
- Modify `web/vite.config.ts` to build the renderer as a second HTML entry.
- Modify `web/src/App.tsx` in `DocBody` for the Markdown `pre` override.
- Modify `package.json` and `package-lock.json` for the development dependency.
- Update `README.md` and sections 1, 3.4, 6, 7, 8, 9, and 10 of `ARCHITECTURE.md` where affected.

**Interfaces**

- Consumes `ReactMarkdown`’s `pre` component mapping and its code child’s `className` and text. Retains `DocBody({ doc, openLink })` and its existing anchor mapping.
- Produces `MermaidDiagram({ source }: { source: string })`, shared by both preview surfaces through `DocBody`.

- [x] **Add the browser regression fixture and check that it fails.** In a temporary repository, create `docs/superpowers/plans/mermaid.md` with a heading `Mermaid preview fixture`, a `mermaid` fence containing `flowchart LR` and `A[Start] --> B[Finish]`, a second Mermaid fence containing `sequenceDiagram` and `Alice->>Bob: Hello`, a malformed Mermaid fence containing `not a diagram`, a `text` fence containing `literal code`, a GFM task and table, and an inline code span. Create another Markdown file without Mermaid. Run `npm run build`, then `node dist/src/cli.js --web <fixture-root>`. Select the fixture in the list. After rendering settles, this browser-console assertion should fail because the current viewer has zero Mermaid images:

  ```js
  const images = [...document.querySelectorAll('article img[alt="Mermaid diagram"]')];
  if (images.length !== 2 || images.some((image) => !image.complete || image.naturalWidth === 0)) {
    throw new Error('Expected two loaded Mermaid diagram images');
  }
  ```

- [x] **Add Mermaid to the web build.** Install a supported, audit-clean Mermaid release with `npm install --save-dev mermaid`. Bundle Mermaid into the separate renderer entry and load its frame only for Mermaid previews. Restrict frame resource loads to local scripts, inline styles, and data images with a content security policy. Initialise Mermaid once with `startOnLoad: false`, `securityLevel: 'strict'`, `htmlLabels: false`, `suppressErrorRendering: true`, and the default light theme. Preserve Mermaid’s default secure configuration keys and lock `htmlLabels`, `dompurifyConfig`, and `themeCSS` against document overrides. Confirm the package remains free of runtime dependencies.
- [x] **Implement `MermaidDiagram`.** Use a fresh Mermaid render ID for each render request, including React Strict Mode retries. Call `mermaid.render(id, source)` in the frame and display the returned SVG as a percent-encoded `data:image/svg+xml` `<img>` with `alt="Mermaid diagram"`, constrained to the preview width on a light surface. Show `Rendering Mermaid diagram…` while pending. If the import, render, or image load fails, show `Could not render Mermaid diagram.` and the original source in `<pre><code>`. Scope effect cleanup and results to the initiating request so late completions cannot replace newer content. Do not bind Mermaid event handlers or inject the SVG as page markup.
- [x] **Wire the Markdown override.** In `DocBody`, add `components.pre`. Match a single code child with the exact `language-mermaid` class token. Pass its text to `MermaidDiagram`, using an empty string for empty fences and removing only the trailing newline added by the Markdown renderer. For other blocks, forward the original children and DOM props to `<pre>` and omit react-markdown’s `node` metadata. Keep the existing early return for Raw mode.
- [x] **Run browser acceptance against the production build.** Rebuild, restart the CLI against the fixture root, and rerun the regression assertion. Confirm the error and malformed source are visible, the text fence remains a `<pre>`, the inline code remains inline, and the surrounding GFM renders. Repeat in the kanban preview. Toggle Raw and assert that fence syntax is visible and no diagram images remain. Switch docs and edit the fixture while Mermaid loads, then verify that only the current document’s diagrams appear. Check both themes and a narrow viewport. In DevTools, verify a fresh plain-Markdown view does not request Mermaid chunks and valid diagrams open with external network requests blocked. Block a local Mermaid chunk and verify the fallback. Review the strict-mode boundary with a diagram-local config override and Mermaid click syntax, using benign test values. Confirm the output stays a static image and leaves no temporary render nodes in the frame. Verify an empty fence falls back and a diagram referencing a benign external image starts no outbound request.
- [x] **Document the user-visible behaviour.** Tell README readers the web preview renders static Mermaid diagrams and the terminal displays their source. Record the new component, render flow, lazy build output, security boundary, browser checks, and any measured limitation in `ARCHITECTURE.md`. Set the architecture update date to the implementation date.
- [x] **Run repository verification.** `npm test`, `npm run coverage` (at least 80% lines, branches, and functions), `npm run lint`, `npm run format:check`, `npm run typecheck`, `npm run build`, and `npm audit --audit-level=moderate` must exit 0. Inspect `npm pack --dry-run` output for the lazy chunks. Record the results and follow the repo’s review and status rules. Commit or push only when requested.

## Verification

- Chromium verified Mermaid rendering in the production list and kanban previews, failed-render fallback, the Raw toggle, live edits, lazy load failures, and blocking remote image requests. The Vite dev preview also rendered both diagrams.
- `npm test` passed 70 tests on the final run. The existing macOS watcher test reported an initial fixture event in earlier runs, including the baseline.
- Coverage reached 97.99% lines, 96.28% branches, and 98.00% functions. Lint, formatting, type checks, build, and the npm audit passed. The package dry run included the renderer frame and its assets.
