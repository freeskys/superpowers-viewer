# Orca Plugin Implementation Plan

> **Status: IMPLEMENTED.** [#5](https://github.com/freeskys/superpowers-viewer/pull/5). Task 6, Step 4 is partly done: not checked in a running Orca are Open in editor, "Needs you", a large plan, and an edit after five quiet minutes.

> **For agentic workers:** This repository's owner runs multi-task plans through Orca orchestration (one executor per task, then a fresh reviewer from another vendor). That replaces the default Superpowers execution skill. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An Orca sidebar panel that lists the focused workspace's plans and specs and starts Claude, Codex or OpenCode on one after a confirmation.

**Architecture:** A `trusted-worker` Orca plugin in `orca-plugin/`. `plans.ts` holds all logic behind a small host interface, so the existing `node:test` suite covers it without Orca. `worker.ts` connects it to Orca, and `panel.tsx` draws the views. The plugin ships generated copies of `src/docs.ts` and `src/status.ts`.

**Tech Stack:** TypeScript, `node:test`, Orca plugin host API 1.10, Orca components panel (TSX).

**Spec:** `docs/superpowers/specs/2026-12-29-orca-plugin-design.md`

## Global Constraints

- `engines.orca` is `>=1.4.260`; `manifestVersion` 2; `execution` `trusted-worker`; `pluginApi` 1.
- Capabilities are exactly `workspace:read`, `workspace:write`, `agent:read`, `agent:launch`, `terminal:send`, `storage:own`.
- Agents are exactly Claude (`claude`), Codex (`codex`) and OpenCode (`opencode`), in that order, Claude first by default.
- The plugin never writes to plans or specs, and never launches without the confirmation screen.
- Zero runtime dependencies and no plugin build step.
- `src/status.ts` and `orca-plugin/src/model.ts` use no Node APIs. `plans.ts` and `model.ts` import nothing from `orca`.
- Existing prompts from `executePrompt` and `readPrompt` do not change.
- `npm run lint`, `npm run format:check`, `npm run typecheck`, `npm test` and `npm run coverage` (at least 80%) pass after every task.
- Architectural changes update `ARCHITECTURE.md` in the same task, including its date.
- Do not push. Commit only inside a task's own branch.

## Review Focus

- A plan deleted or renamed while its confirmation is open: Start reports an error and launches nothing (Task 3).
- Two child repositories with the same plan filename: launching one must not mark or block the other (Task 3).
- An agent that reports `done` while starting up, or briefly between steps: Execute must stay unavailable (Task 3).
- A document over 64 KiB with multi-byte characters: the cut must not break a character or exceed the limit (Task 2).
- Focus moving to another workspace while a list or document request is in flight: the late answer must not replace the new workspace's view (Task 5).

---

### Task 0: Prove `agent.launch` works (throwaway, coordinator only)

Run this in the coordinator session, because the user must approve the plugin in Orca. Nothing from it is committed except the findings below.

**Files:**

- Create: a scaffold in the session's scratchpad, never in the repository
- Modify: this plan, "Findings"

- [x] **Step 1:** Run `orca plugin create <scratchpad>/launch-spike --template worker-panel`. Give it the plan's five capabilities and three buttons, one per agent. Each calls `agent.launch` for the focused workspace with the prompt `Reply with the single word READY. Do not run tools or edit files.`
- [x] **Step 2:** Run `orca plugin dev watch <dir>`. Ask the user to approve it and press each button.
- [x] **Step 3:** For each agent, log `agents.list` every second for 60 seconds. Confirm that the prompt was submitted (the reply is READY), that `terminalId` matches the launch result, and which states appear in order.
- [x] **Step 4:** Call `terminal.focus` with the returned id, and `editor.open` with an absolute path and then a workspace-relative path. Record which path form works.
- [x] **Step 5:** Record the results under Findings, then unload the plugin with Ctrl-C.

**Gate:** if any agent leaves the prompt unsubmitted, or never appears in `agents.list`, stop and ask the user. Do not start Task 1.

**Findings (2026-12-29, Orca 1.4.323, host API 1.10, OpenCode 2.5.1):** passed for Claude and Codex; passed for OpenCode with the changed method below.

- Claude and Codex submit the prompt from `agent.launch` and are `working` within 4 seconds.
- OpenCode given a prompt by `agent.launch` is unreliable. When it submits before its models load, it opens its provider dialog, keeps the prompt unsent and stays `done`. A blind Enter would select a provider.
- OpenCode launched without a prompt opened normally (one launch). `terminal.sendText` with the prompt and `enter: true` then submitted single-line and multi-line text as one message, `working` within 1 second.
- `terminal.sendText` rejects an empty `text`.
- An agent is missing from `agents.list` for the first 1 to 3 seconds, and may report `done` before its first `working`.
- Codex went `working`, `done`, `working`, `done` during one short prompt.
- `terminalId` in `agents.list` matches the launch result, and `terminal.focus` works.
- `editor.open` accepts only a workspace-relative path.

---

### Task 1: Launch prompt and shared copies

**Files:**

- Modify: `src/status.ts` (beside `executePrompt`), `package.json`, `AGENTS.md`, `ARCHITECTURE.md`
- Create: `orca-plugin/src/shared/docs.ts`, `orca-plugin/src/shared/status.ts` (generated)
- Test: `test/docs.test.ts`, `test/orca-plugin.test.ts`

**Interfaces:**

- Produces: `launchPrompt(doc: Pick<Doc, 'kind'>, rel: string, abs: string): string` in `src/status.ts`; `npm run sync:orca`

- [x] **Step 1: Write the failing prompt test** in `test/docs.test.ts`

```ts
test('launchPrompt leaves the execution method to the user', () => {
  const p = launchPrompt({ kind: 'plan' }, 'docs/superpowers/plans/a b.md', '/r/docs/superpowers/plans/a b.md');
  assert.match(p, /^Implement the plan at docs\/superpowers\/plans\/a b\.md\./);
  assert.doesNotMatch(p, /superpowers:|ledger/);
  assert.ok(p.includes('/r/docs/superpowers/plans/a b.md'));
  for (const s of ['IN PROGRESS', 'IMPLEMENTED', '- [x]']) assert.ok(p.includes(s));
  const spec = [{ kind: 'spec' }, 's.md', '/r/s.md'] as const;
  assert.equal(launchPrompt(...spec), executePrompt(...spec));
});
```

- [x] **Step 2:** Run `npm test`. Expected: the compile fails because `launchPrompt` is not exported.
- [x] **Step 3: Implement `launchPrompt`.** A spec delegates to `executePrompt`. A plan uses this exact text:

```
Implement the plan at ${rel}.

Keep the plan's status current for spview, which watches ${abs}. If you work in a worktree, make these edits to that file, not the worktree copy, and do not commit them from the worktree:
1. Before the first task, set the line under the title to `> **Status: IN PROGRESS.**` (add it if missing).
2. When a task is complete and reviewed, change all of its `- [ ]` steps to `- [x]`.
3. When all the work is complete and reviewed, set the line to `> **Status: IMPLEMENTED.**`, and set the same line in the spec linked from the plan header.
```

- [x] **Step 4: Write the failing copy test** in `test/orca-plugin.test.ts`

```ts
test('the plugin ships current copies of the shared modules', () => {
  for (const f of ['docs.ts', 'status.ts'])
    assert.equal(
      fs.readFileSync(`orca-plugin/src/shared/${f}`, 'utf8'),
      fs.readFileSync(`src/${f}`, 'utf8'),
      `${f} is stale: run npm run sync:orca`,
    );
});
```

- [x] **Step 5:** Run `npm test`. Expected: FAIL with ENOENT.
- [x] **Step 6:** Add `"sync:orca"` to `package.json`: a `node -e` one-liner that creates `orca-plugin/src/shared` and copies both files, so it also works on Windows. Run it.
- [x] **Step 7:** Add the sync rule to `AGENTS.md` "Working rules". Add `orca-plugin/` and the command to `ARCHITECTURE.md` sections 1 and 8.
- [x] **Step 8:** Run all five checks. Expected: PASS.
- [x] **Step 9:** Commit as `feat: add the Orca launch prompt and shared copies`.

---

### Task 2: Workspace view and document bodies

**Files:**

- Create: `orca-plugin/src/model.ts`, `orca-plugin/src/plans.ts`
- Test: `test/orca-plugin.test.ts`

**Interfaces:**

- Consumes: `orca-plugin/src/shared/docs.ts` and `shared/status.ts`
- Produces, in `model.ts`:

```ts
export const AGENTS = [
  { id: 'claude', label: 'Claude' },
  { id: 'codex', label: 'Codex' },
  { id: 'opencode', label: 'OpenCode' },
] as const;
export type AgentId = (typeof AGENTS)[number]['id'];
export interface DocSummary extends Doc {
  body: ''; // stays in the worker; `body` keeps groupDocs usable in the panel
  steps: { done: number; total: number };
}
export interface Run {
  agent: AgentId;
  state: 'starting' | 'working' | 'needs-you' | 'idle' | 'not-started';
  terminalId: string | null; // null while agent.launch is pending
}
export type View =
  | { state: 'none' }
  | { state: 'remote'; name: string }
  | {
      state: 'ready';
      workspace: { id: string; name: string; branch: string };
      docs: DocSummary[];
      runs: Record<string, Run>; // by absolute document path
    };
export interface DocBody {
  text: string;
  truncated: boolean;
}
export type Action = { kind: 'execute' } | { kind: 'create' } | { kind: 'open'; path: string } | null;
export function actionFor(doc: DocSummary, docs: DocSummary[]): Action;
```

- Produces, in `plans.ts`:

```ts
export interface PlansHost {
  call(method: string, params?: object): Promise<unknown>;
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
  now(): number;
  wait(ms: number): Promise<void>;
  changed(): void; // tells open panels to reload
}
export class PlansError extends Error {
  constructor(
    readonly code: 'invalid_params' | 'conflict' | 'action_failed',
    message: string,
  );
}
export const MARKDOWN_LIMIT = 65536; // bytes
export function clip(text: string): DocBody;
export function createPlans(host: PlansHost): {
  view(): Promise<View>;
  body(workspaceId: string, path: string): Promise<DocBody>;
  dispose(): void;
};
```

- [x] **Step 1: Write the failing tests.** Use `makeRepo()` and a `fakeHost` helper that answers `workspace.readContext`, `workspace.list` and `agents.list` from mutable fields and records every call.

| Test                                           | Assertions                                                                                                                |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `view lists the focused workspace`             | `state` is `ready`; 4 docs, all with `body === ''`; Alpha has `steps` `{ done: 1, total: 2 }`                               |
| `view without a workspace`                     | A null context, or one without `workspaceId`, gives `{ state: 'none' }`                                                   |
| `view refuses remote workspaces`               | `hostId` `ssh:box` and `runtime:wsl`, and path `\\wsl$\Ubuntu\r`, each give `remote`; `local` and null give `ready`       |
| `view reports file changes for one workspace`  | After `view()`, writing a plan calls `changed()`. After focus moves and `view()` runs, writing to the old repo does not    |
| `body returns only listed documents`           | Alpha's text comes back; `/etc/passwd`, `notes.txt` and a stale `workspaceId` reject with `invalid_params`, or `conflict` for the workspace |
| `clip keeps characters whole within the limit` | `clip('é\n'.repeat(40000))` is `truncated`, at most 65536 bytes, ends in `\n` and has no `\uFFFD`; `clip('x'.repeat(70000))` is 65536 long; `clip('short')` is unchanged |
| `actionFor follows the spec's button table`    | Todo plan → `execute`; done plan → `null`; spec without a plan → `create`; done spec without a plan → `null`; linked spec → `open` with the plan's path |

- [x] **Step 2:** Run `npm test`. Expected: the compile fails because the modules are missing.
- [x] **Step 3: Implement both files.** `view()` matches the context's `workspaceId` against `workspace.list` to get `path` and `hostId`. It keeps one `watchDocs` watcher, replaced only when the path changes. `runs` is `{}` until Task 3. `actionFor` wraps `primaryAction` and returns null for a done plan.
- [x] **Step 4:** Run all five checks. Expected: PASS.
- [x] **Step 5:** Commit as `feat: read plans for the focused Orca workspace`.

---

### Task 3: Launching and the double-launch guard

**Files:**

- Modify: `orca-plugin/src/plans.ts`
- Test: `test/orca-plugin.test.ts`

**Interfaces:**

- Consumes: Task 2's `PlansHost`, `PlansError`, `Run`, `AgentId`; Task 1's `launchPrompt`
- Produces, added to the object from `createPlans`:

```ts
prompt(workspaceId: string, path: string): Promise<{ prompt: string; agent: AgentId }>; // agent: last choice
launch(workspaceId: string, path: string, agent: string): Promise<{ terminalId: string }>;
openInEditor(workspaceId: string, path: string): Promise<void>;
showTerminal(path: string): Promise<void>;
agentChanged(terminalId: string | undefined, state: string): Promise<void>; // marks a run as seen
```

- Storage keys: `agent` (an `AgentId`) and `runs`, a `Record<string, { agent: AgentId; workspaceId: string; terminalId: string | null; startedAt: number; seen: boolean }>`

- [x] **Step 1: Write the failing tests**

| Test                                          | Assertions                                                                                                                                       |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `launch sends the previewed prompt` | `agent.launch` gets exactly `{ workspaceId, agent: 'codex', prompt }`, with `prompt` equal to `prompt()`'s; the next `prompt()` returns `codex` |
| `two simultaneous launches start one agent`   | `Promise.allSettled` of two calls gives one fulfilled and one `conflict`; `agent.launch` was called once                                         |
| `a restarted worker still refuses a second`   | A new `createPlans` over the same storage rejects with `conflict`                                                                                |
| `a failed launch can be retried`              | When `agent.launch` rejects, `launch` rejects with `action_failed` and the host's message; a second call succeeds                                |
| `launch checks its input`                     | Agent `gemini`, an unlisted path, and a plan deleted after `prompt()` give `invalid_params`; a changed focus gives `conflict`; nothing launches   |
| `launch refuses documents with nothing to run` | A done plan and a spec that has a plan give `invalid_params`                                                                                    |
| `runs follow the agent` | `working` → `working`; `blocked` and `waiting` → `needs-you`; after `working`, `done` for 9 s → `working`, for 11 s → `idle`, and launching works again; terminal gone → no run |
| `OpenCode gets its prompt once it is ready` | `agent.launch` has no `prompt`; `terminal.sendText` is called once, 5 s after the agent is first listed as `done`, with `{ terminalId, text: prompt, enter: true }`; if it is never listed within 30 s, nothing is sent |
| `a starting agent is not finished` | Unseen `done` → `starting` at 29 s, `not-started` at 31 s; unseen and missing → `starting` at 59 s, no run at 61 s; `agentChanged(id, 'working')` marks it seen |
| `same filename in two repositories`           | In a folder workspace with `a/` and `b/`, a run on `a`'s plan leaves `b`'s plan launchable                                                       |
| `bad stored data is ignored`                  | `runs: 'junk'` and `agent: 'gemini'` give no runs and `claude`                                                                                   |

- [x] **Step 2:** Run `npm test`. Expected: the compile fails because `launch` is missing.
- [x] **Step 3: Implement.** Add the path to an in-memory `Set` before the first `await`, and store the run before calling `agent.launch`; remove both if it fails. `view()` settles stored runs of the focused workspace against `agents.list`:

```
working             → 'working', seen = true
blocked or waiting  → 'needs-you', seen = true
done, seen          → 'idle' once now - stateStartedAt > 10_000, else 'working'
done, not seen      → 'not-started' once now - startedAt > 30_000, else 'starting'
missing             → drop if seen, or once now - startedAt > 60_000; else 'starting'
```

Only `idle` runs may be replaced by a new launch; every other state gives `conflict`. For OpenCode, `launch` returns once the terminal exists, and the prompt is delivered in the background. It is never resent, not even after a worker restart: the run then shows `not-started`, and closing its terminal frees the document. Every `agents.list` call names the run's `workspaceId`, because the default is whichever workspace has focus.

`openInEditor` calls `editor.open` with a workspace-relative path. `showTerminal` calls `terminal.focus` with the stored run's id.

- [x] **Step 4:** Run all five checks. Expected: PASS.
- [x] **Step 5:** Commit as `feat: launch an agent on a plan from the Orca plugin`.

---

### Task 4: Manifest and worker

**Files:**

- Create: `orca-plugin/orca-plugin.json`, `orca-plugin/tsconfig.json`, `orca-plugin/.gitignore`, `orca-plugin/src/protocol.ts`, `orca-plugin/src/worker.ts`, `orca-plugin/src/panel.tsx` (heading only)
- Modify: `eslint.config.js` and `.prettierignore` (ignore `.orca`)
- Test: `orca-plugin/src/worker.test.ts`

**Interfaces:**

- Consumes: `createPlans` with every method from Tasks 2 and 3
- Produces, in `protocol.ts`, on `declare module 'orca'`:

| `PluginRequests` | Input                                                  | Output                               |
| ---------------- | ------------------------------------------------------ | ------------------------------------ |
| `plans.view`     | none                                                   | `View`                               |
| `plans.body`     | `{ workspaceId: string; path: string }`                | `DocBody`                            |
| `plans.prompt`   | `{ workspaceId: string; path: string }`                | `{ prompt: string; agent: AgentId }` |
| `plans.launch`   | `{ workspaceId: string; path: string; agent: AgentId }` | `{ terminalId: string }`             |
| `plans.open`     | `{ workspaceId: string; path: string }`                | `{ ok: true }`                       |
| `plans.terminal` | `{ path: string }`                                     | `{ ok: true }`                       |

`PluginPanelEvents` has `'plans.changed': Record<string, never>`.

- [x] **Step 1:** Write the manifest: `id` `superpowers-viewer`, `name` `Superpowers Viewer`, `version` `0.1.0`, `license` `MIT`, one components panel (`id` `plans`, `title` `Plans and specs`, `icon` `file-text`), and events `workspace.changed` and `agent.status.changed`. Copy the scaffold's `tsconfig.json` and `.gitignore`.
- [x] **Step 2: Write the failing worker tests** with `mockHost` and `mountWorker`

  - `answers plans.view`: a temporary repository gives `state: 'ready'`, and `worker.refusals` is empty.
  - `tells panels about workspace and agent changes`: emitting each event posts one `plans.changed`, and an agent event reaches `agentChanged`.
  - `passes error codes through`: `plans.launch` with an unlisted path rejects with code `invalid_params`.
  - `rejects malformed input`: `plans.launch` with `{ path: 5 }` rejects with `invalid_params`.

- [x] **Step 3:** Run `orca plugin test orca-plugin`. Expected: FAIL because `worker.ts` is missing.
- [x] **Step 4: Implement `worker.ts`.** The default export `activate(orca)` builds the `PlansHost`, registers the six handlers and both events, and checks that each input field is a string. `deactivate` calls `dispose()`.
- [x] **Step 5:** Run `orca plugin types orca-plugin`, `npx tsc -p orca-plugin`, `orca plugin test orca-plugin`, `orca plugin validate orca-plugin` and all five checks. Expected: PASS.
- [x] **Step 6:** Commit as `feat: add the Orca plugin worker`.

---

### Task 5: Panel

**Files:**

- Modify: `orca-plugin/src/panel.tsx`
- Test: `orca-plugin/src/panel.test.tsx`

**Interfaces:**

- Consumes: Task 4's requests and event; `AGENTS`, `actionFor` and types from `model.ts`; `groupDocs`, `LABELS` and `DEFAULT_COLLAPSED` from `shared/status.ts`

Views and fixed copy:

| View         | Controls                                                                                                                                         |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| List         | Workspace name and branch; search `Input` labelled "Filter"; one `Collapsible` per non-empty status; `ListItem` with title, kinds, `done/total steps`, and the run's label: "Starting", "Working", "Needs you" or "Not started" |
| Document     | "All plans"; "Open in editor"; `Tabs` when the group has several documents; `Markdown`; main button "Execute plan", "Create plan" or "Open plan"; "Show terminal" instead while a run is active (any state but `idle`) |
| Confirmation | "Execute this plan?" or "Create a plan from this spec?"; agent `Select`; workspace; full prompt in `CodeView`; "Cancel"; "Start <agent>"          |
| Started      | "<Agent> started", or "<Agent> has not started. Check its terminal." for `not-started`; "Show terminal"; "Back to the document"                                                                                        |

| State         | Text                                                                      |
| ------------- | ------------------------------------------------------------------------- |
| No workspace  | "Open a workspace to see its plans."                                      |
| No documents  | "No plans or specs in docs/superpowers yet."                              |
| Remote        | "Remote workspaces are not supported yet."                                |
| No match      | "No plans or specs match this filter."                                    |
| Truncated     | "This document is too long to show in full. Open it in the editor to read the rest." |
| Load failed   | The error's message, with a "Try again" button                            |

- [x] **Step 1: Write the failing panel tests** with `mount` and `mockHost({ requests })`. Each also asserts that `view.errors` and `view.refusals` are empty.

  - `groups documents and folds Done`: In Progress entries are found; a Done title is not until its section is toggled.
  - `filters by title and filename`, including the no-match text.
  - `shows a document and switches between spec and plan`.
  - `executes only after confirmation`: pressing "Execute plan" makes no `plans.launch` request. Selecting OpenCode and pressing "Start OpenCode" makes one, with `agent: 'opencode'`, then shows "OpenCode started". A `not-started` run shows its message instead.
  - `ignores a second Start press`: with `plans.launch` pending, Start is disabled and one request exists.
  - `keeps the confirmation open when a launch fails`: shows the error, and Start is enabled again.
  - `closes the confirmation when the workspace changes`: a `plans.changed` whose new view has another workspace id returns to the list with no launch.
  - `ignores late answers`: a `plans.view` answer that resolves after a newer one does not replace it; the same holds for `plans.body` after another document opens.
  - `shows every empty state`, one assertion per row of the state table.

- [x] **Step 2:** Run `orca plugin test orca-plugin`. Expected: FAIL.
- [x] **Step 3: Implement the panel.** State lives in atoms. Number each `plans.view` and `plans.body` request and drop an answer whose number is not the latest. On `plans.changed`, reload the view and the open document. If the open document has gone, return to the list.
- [x] **Step 4:** Run `npx tsc -p orca-plugin`, `orca plugin test orca-plugin`, `orca plugin check orca-plugin` and all five checks. Expected: PASS with no warnings.
- [x] **Step 5:** Commit as `feat: add the Orca plugin panel`.

---

### Task 6: Documentation and check in Orca

**Files:**

- Create: `orca-plugin/README.md`
- Modify: `README.md`, `ARCHITECTURE.md`, this plan and its spec (status lines)

- [x] **Step 1:** Write `orca-plugin/README.md`: what the panel does, the install command for a cloned folder (Orca cannot install a repository subfolder from a Git link), the spec's permission table, the statement that the plugin runs with the user's full access and is not sandboxed, and the v1 limits.
- [x] **Step 2:** Add an Orca section to `README.md` that links to it.
- [x] **Step 3:** Update `ARCHITECTURE.md` sections 1 to 5 and 7 to 11: files, data flow, worker and panel, plugin storage keys, Orca as an external tool, the launch guard, `orca plugin test` as a local-only check, the limits and the date.
- [ ] **Step 4 (coordinator, with the user):** Run `orca plugin dev watch orca-plugin` and check:
  - The list matches `spview` for this repository and follows a workspace switch.
  - Editing a plan updates the panel without a reload.
  - A throwaway plan in a scratch repository launches once with each of Claude and Codex, and three times with OpenCode, each showing "Working" without a key press.
  - "Show terminal" and "Open in editor" work, and a permission prompt shows "Needs you".
  - The 320 KB plan in another repository opens, cut, with its note.
- [x] **Step 5:** Run all five checks, `orca plugin test orca-plugin` and `orca plugin validate orca-plugin`. Expected: PASS.
- [x] **Step 6:** Commit as `docs: document the Orca plugin`. Set both status lines to IMPLEMENTED only in the commit that completes the merge to `main`.
