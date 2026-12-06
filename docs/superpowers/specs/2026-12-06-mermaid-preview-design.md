# Mermaid Diagrams in the Web Preview

> **Status: IN PROGRESS.** Task 1 is implemented and verified in the worktree. Pending merge to main.

## Goal

Render fenced `mermaid` blocks as diagrams in the web list’s right panel and the kanban preview. A broken diagram should leave the rest of the document readable and show its source with the message “Could not render Mermaid diagram.”

## Approaches

- **Local browser rendering — proposed.** Add Mermaid to the Vite build as a lazy-loaded development dependency. The same Markdown component serves both panels, and rendering needs only the locally served assets.
- **Server-side rendering.** Centralised rendering could serve reusable SVG, but would require browser tooling on the server and expand the CLI distribution and HTTP surface.

## Design

The shared `DocBody` replaces only `<pre>` blocks whose code child has the `language-mermaid` class. Other Markdown keeps its existing rendering, and the `Raw` button and `m` still show the complete source. The terminal viewer keeps its existing code-block behaviour.

The preview loads a local renderer frame on demand. Each diagram renders independently and displays its SVG as a responsive static image on a light surface in either application theme. While rendering, the block displays “Rendering Mermaid diagram…”. Errors show the fallback message and original fenced block content. The latest document source wins when the user navigates, switches to Raw, or a document changes on disk.

## Constraints

- Keep zero npm runtime dependencies. Mermaid is a development dependency bundled into `dist/web`.
- Serve renderer assets locally. Rendering ordinary diagrams needs no CDN or remote render API.
- Treat the diagram source as untrusted. Use Mermaid’s strict security configuration in a frame whose content security policy blocks document-selected network requests. Display the result as an SVG image. Diagram callbacks and interactive links are out of scope.
- Keep verification in the existing browser workflow and run the repository’s required checks.

References: [Mermaid rendering API](https://mermaid.js.org/config/usage), [Mermaid configuration schema](https://mermaid.js.org/config/schema-docs/config.html), [SVG image restrictions](https://developer.mozilla.org/en-US/docs/Web/SVG/Guides/SVG_as_an_image).
