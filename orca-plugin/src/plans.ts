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
}

type StoredRuns = Record<string, StoredRun>;

const DONE_SETTLE_MS = 10_000;
const START_TIMEOUT_MS = 30_000;
const MISSING_TIMEOUT_MS = 60_000;
const OPENCODE_DELAY_MS = 5_000;
const AGENT_POLL_MS = 1_000;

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
    runs[key] = {
      agent: run.agent,
      workspaceId: run.workspaceId,
      terminalId: run.terminalId,
      startedAt: run.startedAt,
      seen: run.seen,
    };
  }
  return runs;
}

async function listAgents(host: PlansHost, workspaceId: string): Promise<AgentRow[]> {
  const result = (await host.call('agents.list', { workspaceId })) as { agents?: unknown } | null;
  return Array.isArray(result?.agents) ? (result.agents as AgentRow[]) : [];
}

function settleRun(run: StoredRun, row: AgentRow | undefined, now: number): Run['state'] | null {
  if (!row) {
    if (run.seen || now - run.startedAt > MISSING_TIMEOUT_MS) return null;
    return 'starting';
  }
  if (row.state === 'working') {
    run.seen = true;
    return 'working';
  }
  if (row.state === 'blocked' || row.state === 'waiting') {
    run.seen = true;
    return 'needs-you';
  }
  if (row.state === 'done') {
    if (run.seen) return now - row.stateStartedAt > DONE_SETTLE_MS ? 'idle' : 'working';
    return now - run.startedAt > START_TIMEOUT_MS ? 'not-started' : 'starting';
  }
  if (run.seen || now - run.startedAt > MISSING_TIMEOUT_MS) return null;
  return 'starting';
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
  let alive = true;
  const pending = new Set<string>();
  const earlySeen = new Set<string>(); // terminal ids reported active before agent.launch returns
  const memoryRuns: StoredRuns = {}; // launched runs held here until a storage write succeeds
  let chain: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = chain.then(fn);
    chain = next.then(
      () => undefined,
      () => undefined,
    );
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
  const loadRuns = async (): Promise<StoredRuns> => {
    const runs = readRuns(await host.get('runs'));
    for (const [docPath, run] of Object.entries(memoryRuns)) runs[docPath] = { ...run };
    return runs;
  };
  const saveRuns = async (runs: StoredRuns): Promise<boolean> => {
    for (const docPath of Object.keys(memoryRuns)) {
      if (docPath in runs) memoryRuns[docPath] = { ...runs[docPath] };
      else delete memoryRuns[docPath];
    }
    try {
      await host.set('runs', runs);
      for (const docPath of Object.keys(memoryRuns)) delete memoryRuns[docPath];
      return true;
    } catch {
      return false;
    }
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
      if (found.state !== 'ready')
        return found.state === 'remote' ? { state: 'remote', name: found.name } : { state: 'none' };
      const { context, workspace } = found;
      const docs: DocSummary[] = loadDocs(workspace.path).map((doc) => ({
        ...doc,
        body: '',
        steps: progress(doc.body),
      }));
      const runs: Record<string, Run> = {};
      await serial(async () => {
        const stored = await loadRuns();
        const mineRuns = Object.keys(stored).filter((docPath) => stored[docPath].workspaceId === workspace.id);
        let dirty = false;
        if (mineRuns.length) {
          const agents = await listAgents(host, workspace.id);
          const now = host.now();
          for (const docPath of mineRuns) {
            const run = stored[docPath];
            const row = run.terminalId === null ? undefined : agents.find((a) => a.terminalId === run.terminalId);
            const before = run.seen;
            const state = settleRun(run, row, now);
            if (state === null) {
              delete stored[docPath];
              dirty = true;
            } else {
              if (run.seen !== before) dirty = true;
              runs[docPath] = { agent: run.agent, state, terminalId: run.terminalId };
            }
          }
        }
        if (dirty || Object.keys(memoryRuns).length > 0) await saveRuns(stored);
      });
      return {
        state: 'ready',
        workspace: { id: workspace.id, name: workspace.name, branch: workspace.branch ?? context.branch },
        docs,
        runs,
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
        let stored: StoredRun = { agent, workspaceId, terminalId: null, startedAt: 0, seen: false };
        await serial(async () => {
          const runs = await loadRuns();
          const existing = runs[path];
          if (existing) {
            const agents = existing.terminalId === null ? [] : await listAgents(host, existing.workspaceId);
            const row =
              existing.terminalId === null
                ? undefined
                : agents.find((candidate) => candidate.terminalId === existing.terminalId);
            const state = settleRun(existing, row, host.now());
            if (state === null) {
              delete runs[path];
            } else if (state !== 'idle') {
              throw new PlansError('conflict', 'This document already has an agent starting or running.');
            }
          }
          stored = { agent, workspaceId, terminalId: null, startedAt: host.now(), seen: false };
          runs[path] = stored;
          memoryRuns[path] = { ...stored };
          try {
            await host.set('agent', agent);
          } catch {
            // Remembering the agent choice is best-effort; it must not block a launch.
          }
          if (!(await saveRuns(runs))) {
            delete memoryRuns[path];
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
            const runs = await loadRuns();
            const current = runs[path];
            if (current && current.startedAt === stored.startedAt && current.terminalId === null) delete runs[path];
            await saveRuns(runs);
          });
          throw new PlansError('action_failed', errorText(error));
        }
        await serial(async () => {
          const early = earlySeen.delete(terminalId);
          const updated: StoredRun = { ...stored, terminalId, seen: early };
          memoryRuns[path] = { ...updated };
          try {
            const runs = await loadRuns();
            runs[path] = { ...updated };
            memoryRuns[path] = { ...updated };
            await saveRuns(runs);
          } catch {
            // The storage read failed: keep the launched run in memory and skip writing this list.
          }
        });
        if (agent === 'opencode') void deliverOpencode(workspaceId, terminalId, text, stored.startedAt);
        return { terminalId };
      } finally {
        pending.delete(path);
        if (pending.size === 0) earlySeen.clear();
      }
    },

    async openInEditor(workspaceId, path) {
      const workspace = await workspaceFor(host, workspaceId);
      const { doc } = findDoc(workspace, path);
      await host.call('editor.open', { workspaceId: workspace.id, path: relative(workspace.path, doc.path) });
    },

    async showTerminal(path) {
      const runs = await serial(() => loadRuns());
      const run = runs[path];
      if (!run) throw new PlansError('invalid_params', 'No terminal is recorded for that document.');
      if (!run.terminalId) throw new PlansError('conflict', 'The agent terminal is not ready yet.');
      await host.call('terminal.focus', { terminalId: run.terminalId });
    },

    async agentChanged(terminalId, state) {
      if (!terminalId) return;
      if (state !== 'working' && state !== 'blocked' && state !== 'waiting') return;
      await serial(async () => {
        const runs = await loadRuns();
        let dirty = false;
        let matched = false;
        for (const run of Object.values(runs)) {
          if (run.terminalId === terminalId) {
            matched = true;
            if (!run.seen) {
              run.seen = true;
              dirty = true;
            }
          }
        }
        if (!matched && pending.size > 0) earlySeen.add(terminalId);
        if (dirty) await saveRuns(runs);
      });
    },

    dispose() {
      request++;
      alive = false;
      unwatch();
    },
  };
}
