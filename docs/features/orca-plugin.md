# Orca plugin

<!-- rstack:commit -->
> In progress: decisions and open points so far.
<!-- /rstack:commit -->

## What it does

## Decisions

- 2026-12-29, user: Claude Opus plans and reviews, OpenCode executes, with the rstack skills. Why: not recorded.
- 2026-12-29, user: the plugin may type into terminals (terminal:send). Why: OpenCode does not reliably submit a prompt given at launch.
- 2026-12-29, agent: the minimum Orca version is 1.4.260. Why: agents.list needs its workspaceId parameter to read a workspace that is not focused.
- 2026-12-29, agent: an OpenCode prompt that was not sent before a plugin restart is never sent later. Why: it could be typed twice.
- 2026-12-29, agent: launch records live in memory, with a copy in plugin storage. Why: rereading storage at every step let one failed save leave a finished agent stuck as not started.
- 2026-12-29, agent: the open panel asks for the plan list once a minute. Why: Orca stops an idle worker, and the file watcher with it, after about five minutes even while the panel is open.
- 2026-12-29, user: for this plan, a second failed review that is only about documentation is fixed and checked by the coordinator without stopping. Why: no code changes, and the final review covers the whole branch.
- 2026-12-29, agent: the worker tells the panel when a run state falls due, instead of the panel asking more often. Why: the spec promises Execute after 10 seconds and a not-started message after 30, and frequent requests would reload the open document each time.
- 2026-12-29, user: fix the small panel bugs found in review before the live check. Why: the live check should test the version that is kept.
- 2026-12-30, user: ship with a status that can be up to a minute late when a refresh fails at the moment it falls due, and after a failed launch in a workspace the user left and came back to. Why: both correct themselves, and no wrong or second agent starts.
- 2026-12-30, agent: the plugin is installed from a clone of this repository. Why: Orca installs a Git source from the repository root only, and the plugin lives in a subfolder. A catalog entry or its own repository would allow a one-line install.
- 2026-12-30, user: the panel is headed SPView and lists Todo, In Progress, Done, then No Status. Why: the user found the workspace name wrong as a heading and wanted Todo first.
- 2026-12-30, user: the hello world sample stays in the repository as the launch check in ARCHITECTURE.md section 8. Why: it shows the whole launch works; it passed with Claude, Codex and OpenCode on 2026-12-30.
- 2026-12-30, user: after the second failed whole-branch review, fix again with a new design: look for the agent under both workspace ids and always wait 10 seconds. Why: the workspace list is cut at 500 rows, so an absent workspace does not prove its agent is gone.
- 2026-12-30, user: ship although a second agent can start when a document is visible from two workspaces, Orca keeps rejecting the agent list of the first, and the user confirms again after 10 seconds. Why: that rejection was never seen for an existing workspace, and telling it apart needs Orca's exact error text.

## Known bugs

<!-- rstack:known-bugs -->

<!-- /rstack:known-bugs -->

## Your checklist

<!-- rstack:checklists -->

<!-- /rstack:checklists -->

- [ ] Run the live check of Task 6 in Orca. Done when: one launch each with Claude and Codex and three with OpenCode show Working without a key press.

## Not checked

- Whether the panel still follows file changes after more than five quiet minutes in a running Orca.
- Why one run of npm test hung for 10 minutes in test/web.test.ts during the review of the panel; the next run passed in 9 seconds.
- A real orca plugin install of the orca-plugin folder.
- Open in editor, the Needs you label, and the cut view of a plan over 64 KiB, in a running Orca.
