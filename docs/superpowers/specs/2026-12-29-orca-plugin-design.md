# Orca Plugin Design

> **Status: IMPLEMENTED.** [#5](https://github.com/freeskys/superpowers-viewer/pull/5).

## Intent

Show a repository's Superpowers plans and specs inside Orca, next to the agents that work on them, and start an agent on a plan without copying a prompt into a terminal.

## Goals

- A sidebar panel lists the focused workspace's plans and specs by status, and updates when files or the focused workspace change.
- A linked spec and plan share one entry. Opening it shows either document as rendered Markdown.
- Execute starts a new agent in the focused workspace and sends it the prompt, after one confirmation.
- The panel shows when that agent is working or needs the user.

## Non-goals for v1

- Sending a plan to an agent session that is already open.
- Kanban, rendered Mermaid diagrams (they appear as source), and copying prompts.
- Workspaces on SSH, WSL or a paired machine.
- T3 Code (it has no plugin system) and Herdr (a separate project).

## Anti-goals

- Starting an agent without a confirmation, or two agents from one double-click.
- Writing to plans or specs. The plugin stays read-only; the launched agent makes the status edits.
- Choosing the user's workflow for them. The execute prompt names no execution skill.

## Approaches

- **Native panel with a worker (chosen).** Orca draws the panel with its own controls, and a Node worker reads the files. It fits a narrow sidebar and follows the user's theme. The cost is a third UI beside the terminal and web ones.
- **Reuse the web app.** This keeps kanban and Mermaid, but panels have no network access, so the data layer needs replacing, and the 5.9 MB build is cramped in a sidebar.
- **A command that opens `spview` in an Orca terminal.** This is the least work, but there is no panel and Execute still means copying a prompt.

## Behaviour

### List

- Groups appear in the order Todo, In Progress, Done, No Status, with Done folded. Empty groups are hidden.
- Each entry shows its title, whether it has a spec, a plan or both, and the plan's checkbox progress when it has checkboxes.
- The filter matches titles and filenames, using the existing `groupDocs`.
- An entry whose agent is active shows "Working" or "Needs you".

### Document

- Spec and Plan tabs appear when the entry has both. An entry with several plans lists each one.
- **Open in editor** opens the file in an Orca tab.
- The main button follows the existing `primaryAction`:

| Document                         | Button       | Result                                        |
| -------------------------------- | ------------ | --------------------------------------------- |
| Unfinished plan                  | Execute plan | Confirmation, then an agent implements it     |
| Unfinished spec without a plan   | Create plan  | Confirmation, then an agent writes the plan   |
| Spec with a plan                 | Open plan    | Shows the plan; nothing runs                  |
| Finished plan, or finished spec without a plan | None | Nothing to run                       |

- Orca's Markdown control accepts 64 KiB. A longer document shows its beginning, cut at a line break, with a note and **Open in editor**.

### Confirmation and launch

1. The confirmation shows the agent (Claude, Codex or OpenCode, remembering the last choice), the workspace, and the full prompt.
2. **Start** opens a new terminal in that workspace, starts the agent and sends the prompt.
3. The panel then shows "Starting", then "Working", with **Show terminal**. If the agent has not begun after 30 seconds, it shows "<Agent> has not started. Check its terminal."
4. If the launch fails, for example because the agent is not installed, the confirmation stays open with the error, and the user can try again or pick another agent.

The workspace is fixed when the confirmation opens. If the user focuses another workspace before pressing Start, the confirmation closes and nothing is launched.

The agent's own permission prompts still apply. The plugin neither changes nor bypasses them.

### While an agent is running

- Execute is unavailable for a document from the moment Start is pressed until its agent's terminal closes, or the agent has reported `done` for 10 seconds. Codex reports `done` briefly between steps, so a shorter one does not count.
- `working` shows as "Working". `blocked` and `waiting` show as "Needs you".
- `done` means that the agent's turn ended, not that the plan is complete. Plan status always comes from the file.

### Empty and unsupported states

- No focused workspace: "Open a workspace to see its plans."
- No documents: "No plans or specs in docs/superpowers yet." The panel fills in when one appears.
- A remote workspace: "Remote workspaces are not supported yet."

### Sending the prompt

- Claude and Codex receive the prompt as part of `agent.launch`.
- OpenCode is launched without a prompt. The worker waits until Orca reports it ready, waits 5 more seconds, then types the prompt and presses Enter once. Given a prompt at launch, OpenCode 2.5.1 sometimes submits before its models load; it then opens its provider dialog and leaves the prompt unsent.
- The plugin never sends a second Enter, because it could select something in a dialog.

## Prompts

- **Execute plan** uses a new `launchPrompt` in `src/status.ts`. It says "Implement the plan at `<path>`" and names no execution skill, so the user's own instructions decide how the plan runs. It keeps the existing instructions for updating the status line and checkboxes, without mentioning a ledger.
- **Create plan** uses the existing `executePrompt` for a spec.
- Prompts copied from the terminal and web viewers do not change.
- Status edits go to the file the panel is showing, by absolute path. This is the same rule as `executePrompt`: if the agent creates its own worktree, it still updates the watched file.

## Structure

```
orca-plugin/
├── orca-plugin.json     # Manifest: trusted-worker, one panel, capabilities
├── README.md            # Install steps, and why each permission is needed
└── src/
    ├── worker.ts        # Connects Orca events and panel requests to the logic below
    ├── plans.ts         # Workspace lookup, summaries, bodies, launch guard; no Orca imports
    ├── model.ts         # Types, the agent list and button rules shared by worker and panel; no Node APIs
    ├── panel.tsx        # List, document, confirmation and started views
    ├── protocol.ts      # Request and event types shared by the worker and panel
    └── shared/          # Generated copies of src/docs.ts and src/status.ts
```

- Orca installs only the plugin's folder, so it cannot import from `../src`. `npm run sync:orca` generates `shared/`, and a test fails when a copy differs from its source.
- The plugin has no runtime dependencies and no build step. Orca loads TypeScript directly.

### Data flow

```
docs/superpowers/*.md ─▶ worker (loadDocs, watchDocs) ─▶ panel
                             ▲                             │
Orca workspace/agent events ─┘        launch request ◀─────┘
                                            │
                              agent.launch ─▶ new terminal
```

- The worker finds the focused workspace's folder with `workspace.readContext` and `workspace.list`.
- The list request returns summaries without bodies. Bodies load one at a time, because an answer is limited to 1 MiB and one of the owner's repositories has about 1.6 MB of documents.
- When files change, the worker posts a small "changed" event and the panel requests the list again.
- The worker watches only the focused workspace, and stops the old watcher when focus moves.

## Safety

- The panel sends a workspace id, a document path and an agent name. The worker builds the prompt itself, and accepts only a path in the current `loadDocs` result and an agent from the fixed list.
- The worker records a launch before calling `agent.launch` and refuses a second one for the same document. The record is kept in plugin storage, since Orca may stop an idle worker, and is removed if the launch fails.
- If the plugin restarts before OpenCode has its prompt, the prompt is not sent. The panel shows "Not started", and closing that terminal makes Execute available again.
- A launched agent may take a moment to appear in Orca's agent list. The record holds for 60 seconds before an agent that never appeared counts as closed. An agent that was working and disappears from the list counts as closed after 10 seconds, because Orca can return an empty list for a moment.

| Permission        | Used for                                         |
| ----------------- | ------------------------------------------------ |
| `workspace:read`  | Finding the focused workspace and its folder     |
| `workspace:write` | Opening a file and showing the agent's terminal  |
| `agent:read`      | Showing "Working" and "Needs you"                |
| `agent:launch`    | Starting the chosen agent                        |
| `terminal:send`   | Sending the prompt to OpenCode                   |
| `storage:own`     | Remembering the agent choice and running launches |

A `trusted-worker` plugin runs as the user and is not sandboxed. The plugin's README must say so.

## Testing

- `node:test` covers `plans.ts` with a fake host: summaries, large documents, unknown paths, remote workspaces, double launches, failed launches and closed terminals.
- `node:test` covers `launchPrompt` and the generated copies. These run in the existing CI.
- `orca plugin test` covers the panel and worker through Orca's test tools. It needs Orca installed, so it is a local check, not a CI one.
- A manual check in Orca covers a real launch with Claude, Codex and OpenCode.

## Build order and risk

A throwaway plugin tested launching on 2026-12-29; the plan records the results. The OpenCode method worked in one terminal, for single-line and multi-line prompts. The 5-second wait is based on that test, so a slower start may still need the user, and the panel says so.

The minimum Orca version is 1.4.260, the first release with host API 1.10, which `agents.list` needs to read a workspace that is not focused. The installed version is 1.4.323.

## Documentation

- `README.md`: `orca plugin install freeskys/spview-orca`, a separate repository that holds the published copy. Orca installs a Git source from the repository root only, so a GitHub link to the folder does not work.
- `ARCHITECTURE.md`: the new directory, front end, data flow, plugin storage, permissions, commands and limits.
- `AGENTS.md`: run `npm run sync:orca` after changing `src/docs.ts` or `src/status.ts`.

Listing the plugin in Orca's community catalog is a later step.

## Left to the builder

Exact wording, icons and spacing within Orca's controls, and the names of requests and events.
