# SPView for Orca

An Orca sidebar panel that lists the focused workspace's Superpowers plans and specs by status, shows a linked spec and plan together, and starts Claude, Codex or OpenCode on a plan after a confirmation.

SPView is an unofficial, independent plugin. It is not affiliated with or endorsed by Orca or the Superpowers project.

![SPView panel listing plans and specs under Todo, In Progress and Done](images/list.png)

## What it does

- Lists the focused workspace's plans and specs under Todo, In Progress, Done and No Status, with Done folded, a title/filename filter and each plan's checkbox progress.
- Shows part of a document's rendered Markdown when opened, with **Open in editor** for the full file. Documents over 64 KiB are cut at a line break and marked truncated.
- **Execute plan** (or **Create plan** for a spec without a plan) opens a confirmation showing the agent, workspace and full prompt, then starts the chosen agent in a new terminal in that workspace.
- Shows **Starting**, **Working**, **Needs you** or **Not started** for a running agent, with **Show terminal**. `done` means the agent's turn ended, not that the plan is complete; plan status still comes from the file.
- Follows edits to plans and specs, and workspace changes, without a reload.

The plugin never writes to plans or specs. Status changes come from the launched agent. It never launches without the confirmation screen, and a double click starts one agent.

## Install

Requires Orca 1.4.260 or later (host API 1.10).

```sh
orca plugin install freeskys/spview-orca
```

Orca asks for approval and prints the exact `--approve <fingerprint>` command to re-run; read that approval first. The plugin has no build step and no runtime dependencies; Orca loads its TypeScript directly.

## Development

The plugin is developed in [`orca-plugin/`](https://github.com/freeskys/superpowers-viewer/tree/main/orca-plugin) of superpowers-viewer; [spview-orca](https://github.com/freeskys/spview-orca) holds the published copy. Report issues and send changes to superpowers-viewer. From a checkout of it:

```sh
orca plugin dev watch orca-plugin
```

## Permissions and safety

This is a `trusted-worker` plugin: it runs as you, with your full access, and is **not sandboxed**. Install only code you trust. It requests exactly these capabilities:

| Permission        | Used for                                          |
| ----------------- | ------------------------------------------------- |
| `workspace:read`  | Finding the focused workspace and its folder      |
| `workspace:write` | Opening a file and showing the agent's terminal   |
| `agent:read`      | Showing "Working" and "Needs you"                 |
| `agent:launch`    | Starting the chosen agent                         |
| `terminal:send`   | Sending the prompt to OpenCode                    |
| `storage:own`     | Remembering the agent choice and running launches |

The worker builds the prompt itself, and accepts only a listed document path in the focused workspace and one of Claude, Codex or OpenCode. Launch records live in memory with a copy in plugin storage, blocking a second launch for the same document. Claude and Codex receive the prompt from `agent.launch`; OpenCode is opened without a prompt and the prompt is typed once it is ready, never twice.

## v1 limits

- Only the focused workspace's local documents are shown. Remote workspaces (SSH, WSL or a paired machine) show "Remote workspaces are not supported yet."
- A plan cannot be sent to an agent session that is already open. There is no kanban, no rendered Mermaid (diagrams appear as source), and no copying prompts.
- Documents over 64 KiB are cut at a line break and marked truncated; **Open in editor** shows the full file.
- A launch can wait up to 60 seconds for its terminal to appear before the run is dropped.
- Closing an agent's terminal frees a document that shows "Not started". If a plugin restart happens before OpenCode has its prompt, the prompt is not sent later; closing that terminal frees the document again.
- After you close the terminal of a working agent, its document stays blocked for about 10 seconds. The same can happen on the first launch after you remove a repository from Orca and add it again; try again after 10 seconds.
- An OpenCode prompt is typed 5 seconds after the agent is first listed `done`, and only if it is still `done`; if the agent never appears within 30 seconds, the prompt is given up and you must type it.
- Orca stops an idle worker after about five minutes, so the open panel requests the plan list every 60 seconds to keep the worker and its file watcher alive. While the panel is closed, changes appear when it reopens.
- The shown status can be up to a minute late when a refresh fails, and it corrects itself.
