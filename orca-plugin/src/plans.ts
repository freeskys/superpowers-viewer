import { relative } from 'node:path';
import { loadDocs, watchDocs } from './shared/docs.js';
import { launchPrompt, progress } from './shared/status.js';
import { AGENTS, actionFor } from './model.js';
import type { AgentId, DocBody, DocSummary, Run, View } from './model.js';
import type { Doc } from './shared/status.js';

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
  ) {
    super(message);
    this.name = 'PlansError';
  }
}

export const MARKDOWN_LIMIT = 65536; // bytes

export function clip(text: string): DocBody {
  const bytes = Buffer.from(text);
  if (bytes.length <= MARKDOWN_LIMIT) return { text, truncated: false };
  let end = MARKDOWN_LIMIT;
  while (end > 0 && (bytes[end] & 0xc0) === 0x80) end--; // back up to the character's first byte
  let cut = bytes.subarray(0, end).toString('utf8');
  const line = cut.lastIndexOf('\n');
  if (line !== -1) cut = cut.slice(0, line + 1);
  return { text: cut, truncated: true };
}

interface Context {
  workspaceId?: string;
  branch: string;
  displayName: string;
  terminals: { id: string; title?: string }[];
}

interface WorkspaceRow {
  id: string;
  name: string;
  path: string;
  branch: string | null;
  hostId: string | null;
}

type Lookup =
  { state: 'none' } | { state: 'remote'; name: string } | { state: 'ready'; context: Context; workspace: WorkspaceRow };

interface AgentRow {
  terminalId: string | null;
  state: string;
  stateStartedAt: number;
}

interface StoredRun {
  agent: AgentId;
  workspaceId: string;
  terminalId: string | null;
  startedAt: number;
  seen: boolean;
  lastState?: Run['state'];
  missingSince?: number;
}

type StoredRuns = Record<string, StoredRun>;

const DONE_SETTLE_MS = 10_000;
const GONE_SETTLE_MS = 10_000;
const START_TIMEOUT_MS = 30_000;
const MISSING_TIMEOUT_MS = 60_000;
const OPENCODE_DELAY_MS = 5_000;
const AGENT_POLL_MS = 1_000;
const RUN_STATES: readonly Run['state'][] = ['starting', 'working', 'needs-you', 'idle', 'not-started'];

function isRemote(row: WorkspaceRow): boolean {
  return (row.hostId !== null && row.hostId !== 'local') || /^(\\\\|\/\/)/.test(row.path);
}

async function resolve(host: PlansHost): Promise<Lookup> {
  const context = (await host.call('workspace.readContext')) as Context | null;
  const workspaceId = context?.workspaceId;
  if (!context || !workspaceId) return { state: 'none' };
  const list = (await host.call('workspace.list')) as { workspaces?: WorkspaceRow[] } | null;
  const workspace = list?.workspaces?.find((row) => row.id === workspaceId);
  if (!workspace) return { state: 'none' };
  if (isRemote(workspace)) return { state: 'remote', name: workspace.name };
  return { state: 'ready', context, workspace };
}

function isAgent(value: unknown): value is AgentId {
  return typeof value === 'string' && AGENTS.some((agent) => agent.id === value);
}

function readAgent(value: unknown): AgentId {
  return isAgent(value) ? value : AGENTS[0].id;
}

function readRuns(value: unknown): StoredRuns {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const runs: StoredRuns = {};
  for (const [key, raw] of Object.entries(value)) {
    if (!key || !raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const run = raw as Record<string, unknown>;
    if (!isAgent(run.agent)) continue;
    if (typeof run.workspaceId !== 'string') continue;
    if (run.terminalId !== null && typeof run.terminalId !== 'string') continue;
    if (typeof run.startedAt !== 'number' || !Number.isFinite(run.startedAt)) continue;
    if (typeof run.seen !== 'boolean') continue;
    const stored: StoredRun = {
      agent: run.agent,
      workspaceId: run.workspaceId,
      terminalId: run.terminalId,
      startedAt: run.startedAt,
      seen: run.seen,
    };
    if (isRunState(run.lastState)) stored.lastState = run.lastState;
    if (typeof run.missingSince === 'number' && Number.isFinite(run.missingSince) && run.missingSince >= 0)
      stored.missingSince = run.missingSince;
    runs[key] = stored;
  }
  return runs;
}

function isRunState(value: unknown): value is Run['state'] {
  return typeof value === 'string' && (RUN_STATES as readonly string[]).includes(value);
}

async function listAgents(host: PlansHost, workspaceId: string): Promise<AgentRow[]> {
  const result = (await host.call('agents.list', { workspaceId })) as { agents?: unknown } | null;
  return Array.isArray(result?.agents) ? (result.agents as AgentRow[]) : [];
}

interface SettledRun {
  state: Run['state'] | null;
  due: number | null; // absolute time just after which the state changes by time alone
  changed: boolean;
}

function settleRun(run: StoredRun, row: AgentRow | undefined, now: number): SettledRun {
  const known =
    row && (row.state === 'working' || row.state === 'blocked' || row.state === 'waiting' || row.state === 'done')
      ? row
      : undefined;
  if (!known) {
    if (!run.seen) {
      if (now - run.startedAt > MISSING_TIMEOUT_MS) return { state: null, due: null, changed: false };
      return { state: 'starting', due: run.startedAt + MISSING_TIMEOUT_MS + 1, changed: false };
    }
    if (run.lastState === 'idle') return { state: null, due: null, changed: false };
    let changed = false;
    if (run.missingSince === undefined) {
      run.missingSince = now;
      changed = true;
    }
    if (now - run.missingSince > GONE_SETTLE_MS) return { state: null, due: null, changed };
    return {
      state: run.lastState ?? 'working',
      due: run.missingSince + GONE_SETTLE_MS + 1,
      changed,
    };
  }
  let changed = false;
  if (run.missingSince !== undefined) {
    delete run.missingSince;
    changed = true;
  }
  let state: Run['state'];
  let due: number | null = null;
  if (known.state === 'working') {
    state = 'working';
    if (!run.seen) {
      run.seen = true;
      changed = true;
    }
  } else if (known.state === 'blocked' || known.state === 'waiting') {
    state = 'needs-you';
    if (!run.seen) {
      run.seen = true;
      changed = true;
    }
  } else if (run.seen) {
    if (now - known.stateStartedAt > DONE_SETTLE_MS) state = 'idle';
    else {
      state = 'working';
      due = known.stateStartedAt + DONE_SETTLE_MS + 1;
    }
  } else if (now - run.startedAt > START_TIMEOUT_MS) {
    state = 'not-started';
  } else {
    state = 'starting';
    due = run.startedAt + START_TIMEOUT_MS + 1;
  }
  if (run.lastState !== state) {
    run.lastState = state;
    changed = true;
  }
  return { state, due, changed };
}

async function workspaceFor(host: PlansHost, workspaceId: string): Promise<WorkspaceRow> {
  const found = await resolve(host);
  if (found.state !== 'ready')
    throw new PlansError(
      'conflict',
      found.state === 'remote' ? 'Remote workspaces are not supported yet.' : 'No focused workspace.',
    );
  if (found.workspace.id !== workspaceId) throw new PlansError('conflict', 'The focused workspace changed.');
  return found.workspace;
}

function findDoc(workspace: WorkspaceRow, docPath: string): { doc: Doc; docs: Doc[] } {
  const docs = loadDocs(workspace.path);
  const doc = docs.find((d) => d.path === docPath);
  if (!doc) throw new PlansError('invalid_params', 'That document is not listed in this workspace.');
  return { doc, docs };
}

function runnable(doc: Doc, docs: Doc[]): boolean {
  const summaries: DocSummary[] = docs.map((d) => ({ ...d, body: '', steps: progress(d.body) }));
  const summary = summaries.find((d) => d.path === doc.path);
  if (!summary) return false;
  const action = actionFor(summary, summaries);
  return action?.kind === 'execute' || action?.kind === 'create';
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createPlans(host: PlansHost): {
  view(): Promise<View>;
  body(workspaceId: string, path: string): Promise<DocBody>;
  prompt(workspaceId: string, path: string): Promise<{ prompt: string; agent: AgentId }>;
  launch(workspaceId: string, path: string, agent: string): Promise<{ terminalId: string }>;
  openInEditor(workspaceId: string, path: string): Promise<void>;
  showTerminal(path: string): Promise<void>;
  agentChanged(terminalId: string | undefined, state: string): Promise<void>;
  dispose(): void;
} {
  let watched: string | null = null;
  let stop: (() => void) | null = null;
  let request = 0; // only the latest view() or dispose() may touch the watcher
  let refresh = 0; // only the latest successfully settled view() may call changed()
  let refreshOwner = 0; // start id of the view that raised refresh
  let alive = true;
  const pending = new Set<string>();
  const activeIds = new Set<string>(); // active terminal ids not yet matched to a run
  let runs: StoredRuns | null = null;
  let dirty = false;
  let chain: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = chain.then(fn);
    chain = next.catch(() => undefined);
    return next;
  };
  const watch = (root: string) => {
    if (watched === root) return;
    stop?.();
    watched = root;
    stop = watchDocs(root, () => host.changed());
  };
  const unwatch = () => {
    stop?.();
    stop = null;
    watched = null;
  };
  const applyActive = () => {
    if (!runs) return;
    for (const id of activeIds)
      for (const run of Object.values(runs)) {
        if (run.terminalId !== id) continue;
        if (!run.seen) {
          run.seen = true;
          dirty = true;
        }
        if (run.missingSince !== undefined) {
          delete run.missingSince;
          dirty = true;
        }
        if (run.lastState === 'idle') {
          delete run.lastState;
          dirty = true;
        }
      }
    if (pending.size === 0) activeIds.clear();
  };
  const load = async (): Promise<StoredRuns> => {
    if (runs) return runs;
    runs = readRuns(await host.get('runs'));
    applyActive();
    return runs;
  };
  const save = async (): Promise<boolean> => {
    if (!runs || !dirty) return true;
    const ok = await host
      .set('runs', structuredClone(runs))
      .then(() => true)
      .catch(() => false);
    dirty = !ok;
    return ok;
  };
  const begin = async (): Promise<StoredRuns> => {
    await save();
    return load();
  };
  const scheduleRefresh = (mine: number, nextDue: number | null): void => {
    if (!alive || mine <= refreshOwner) return;
    refreshOwner = mine;
    const ticket = ++refresh;
    if (nextDue === null) return;
    const delay = Math.max(0, nextDue - host.now());
    void (async () => {
      try {
        await host.wait(delay);
      } catch {
        return;
      }
      if (alive && ticket === refresh) host.changed();
    })();
  };
  const deliverOpencode = async (
    workspaceId: string,
    terminalId: string,
    prompt: string,
    startedAt: number,
  ): Promise<void> => {
    const deadline = startedAt + START_TIMEOUT_MS;
    try {
      while (alive && host.now() < deadline) {
        let agents: AgentRow[] | null = null;
        try {
          agents = await listAgents(host, workspaceId);
        } catch {
          // A listing failure is retried until the deadline.
        }
        if (!alive || host.now() >= deadline) return;
        const row = agents?.find((agent) => agent.terminalId === terminalId);
        if (row?.state === 'done') {
          await host.wait(OPENCODE_DELAY_MS);
          if (!alive) return;
          let after: AgentRow[] | null = null;
          try {
            after = await listAgents(host, workspaceId);
          } catch {
            return;
          }
          if (!alive) return;
          const still = after.find((agent) => agent.terminalId === terminalId);
          if (still?.state !== 'done') return;
          try {
            await host.call('terminal.sendText', { terminalId, text: prompt, enter: true });
          } catch {
            // One attempt only; the prompt is never resent.
          }
          return;
        }
        await host.wait(AGENT_POLL_MS);
      }
    } catch {
      // Prompt delivery stops quietly if a host call is aborted.
    }
  };

  return {
    async view() {
      const mine = ++request;
      const found = await resolve(host);
      if (mine === request) {
        if (found.state === 'ready') watch(found.workspace.path);
        else unwatch();
      }
      if (found.state !== 'ready') {
        scheduleRefresh(mine, null);
        return found.state === 'remote' ? { state: 'remote', name: found.name } : { state: 'none' };
      }
      const { context, workspace } = found;
      const docs: DocSummary[] = loadDocs(workspace.path).map((doc) => ({
        ...doc,
        body: '',
        steps: progress(doc.body),
      }));
      const visible: Record<string, Run> = {};
      let nextDue: number | null = null;
      await serial(async () => {
        const map = await begin();
        const mineRuns = Object.keys(map).filter((docPath) => map[docPath].workspaceId === workspace.id);
        if (mineRuns.length) {
          const agents = await listAgents(host, workspace.id);
          const now = host.now();
          for (const docPath of mineRuns) {
            const run = map[docPath];
            const row = run.terminalId === null ? undefined : agents.find((a) => a.terminalId === run.terminalId);
            const settled = settleRun(run, row, now);
            if (settled.changed) dirty = true;
            if (settled.due !== null && (nextDue === null || settled.due < nextDue)) nextDue = settled.due;
            const state = settled.state;
            if (state === null) {
              delete map[docPath];
              dirty = true;
            } else {
              visible[docPath] = { agent: run.agent, state, terminalId: run.terminalId };
            }
          }
        }
        await save();
      });
      scheduleRefresh(mine, nextDue);
      return {
        state: 'ready',
        workspace: { id: workspace.id, name: workspace.name, branch: workspace.branch ?? context.branch },
        docs,
        runs: visible,
      };
    },

    async body(workspaceId, path) {
      const workspace = await workspaceFor(host, workspaceId);
      return clip(findDoc(workspace, path).doc.body);
    },

    async prompt(workspaceId, path) {
      const workspace = await workspaceFor(host, workspaceId);
      const { doc, docs } = findDoc(workspace, path);
      if (!runnable(doc, docs)) throw new PlansError('invalid_params', 'That document has nothing to run.');
      return {
        prompt: launchPrompt(doc, relative(workspace.path, doc.path), doc.path),
        agent: readAgent(await host.get('agent')),
      };
    },

    async launch(workspaceId, path, agent) {
      if (pending.has(path)) throw new PlansError('conflict', 'A launch for this document is already in progress.');
      pending.add(path);
      try {
        if (!isAgent(agent)) throw new PlansError('invalid_params', 'Unknown agent.');
        const workspace = await workspaceFor(host, workspaceId);
        const { doc, docs } = findDoc(workspace, path);
        if (!runnable(doc, docs)) throw new PlansError('invalid_params', 'That document has nothing to run.');
        const text = launchPrompt(doc, relative(workspace.path, doc.path), doc.path);
        let run: StoredRun = { agent, workspaceId, terminalId: null, startedAt: 0, seen: false };
        await serial(async () => {
          const map = await begin();
          const existing = map[path];
          let prior: StoredRun | null = null;
          if (existing) {
            let agents: AgentRow[] = [];
            let drop = false;
            if (existing.terminalId !== null) {
              if (existing.workspaceId === workspaceId) {
                agents = await listAgents(host, workspaceId);
              } else {
                const list = (await host.call('workspace.list')) as { workspaces?: WorkspaceRow[] } | null;
                const oldExists = list?.workspaces?.some((row) => row.id === existing.workspaceId) ?? false;
                if (oldExists) {
                  agents = await listAgents(host, existing.workspaceId);
                } else {
                  agents = await listAgents(host, workspaceId);
                  if (agents.some((row) => row.terminalId === existing.terminalId)) {
                    existing.workspaceId = workspaceId;
                    dirty = true;
                  } else {
                    drop = true;
                  }
                }
              }
            }
            if (drop) {
              delete map[path];
              dirty = true;
            } else {
              const row =
                existing.terminalId === null ? undefined : agents.find((c) => c.terminalId === existing.terminalId);
              const settled = settleRun(existing, row, host.now());
              if (settled.changed) dirty = true;
              if (settled.state === null) {
                delete map[path];
                dirty = true;
              } else if (settled.state !== 'idle') {
                await save();
                throw new PlansError('conflict', 'This document already has an agent starting or running.');
              } else {
                prior = existing;
              }
            }
          }
          run = { agent, workspaceId, terminalId: null, startedAt: host.now(), seen: false };
          map[path] = run;
          dirty = true;
          await host.set('agent', agent).catch(() => {}); // agent choice is best-effort
          if (!(await save())) {
            if (prior) map[path] = prior;
            else delete map[path];
            dirty = true;
            throw new PlansError('action_failed', 'Could not save the launch.');
          }
        });
        let terminalId: string;
        try {
          const params = agent === 'opencode' ? { workspaceId, agent } : { workspaceId, agent, prompt: text };
          const result = (await host.call('agent.launch', params)) as { terminalId?: unknown } | null;
          if (typeof result?.terminalId !== 'string') throw new Error('The agent did not return a terminal.');
          terminalId = result.terminalId;
        } catch (error) {
          await serial(async () => {
            const map = await begin();
            const current = map[path];
            if (current && current.startedAt === run.startedAt && current.terminalId === null) {
              delete map[path];
              dirty = true;
            }
            await save();
          });
          throw new PlansError('action_failed', errorText(error));
        }
        await serial(async () => {
          const map = await begin();
          map[path] = { ...(map[path] ?? run), terminalId };
          dirty = true;
          applyActive();
          await save();
        });
        if (agent === 'opencode') void deliverOpencode(workspaceId, terminalId, text, run.startedAt);
        return { terminalId };
      } finally {
        pending.delete(path);
        if (pending.size === 0 && runs) activeIds.clear();
      }
    },

    async openInEditor(workspaceId, path) {
      const workspace = await workspaceFor(host, workspaceId);
      const { doc } = findDoc(workspace, path);
      await host.call('editor.open', { workspaceId: workspace.id, path: relative(workspace.path, doc.path) });
    },

    async showTerminal(path) {
      const run = await serial(async () => {
        const map = await begin();
        await save();
        return map[path];
      });
      if (!run) throw new PlansError('invalid_params', 'No terminal is recorded for that document.');
      if (!run.terminalId) throw new PlansError('conflict', 'The agent terminal is not ready yet.');
      await host.call('terminal.focus', { terminalId: run.terminalId });
    },

    async agentChanged(terminalId, state) {
      const active = state === 'working' || state === 'blocked' || state === 'waiting';
      await serial(async () => {
        if (terminalId && active && (!runs || pending.size > 0)) activeIds.add(terminalId);
        await begin();
        if (terminalId && active) {
          activeIds.add(terminalId);
          applyActive();
        }
        await save();
      });
    },

    dispose() {
      request++;
      refresh++;
      alive = false;
      unwatch();
    },
  };
}
