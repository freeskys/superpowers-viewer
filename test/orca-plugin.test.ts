import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeRepo } from './fixture.js';
import { createPlans, clip, MARKDOWN_LIMIT, PlansError, type PlansHost } from '../orca-plugin/src/plans.js';
import { actionFor, type DocSummary } from '../orca-plugin/src/model.js';

test('the plugin ships current copies of the shared modules', () => {
  for (const f of ['docs.ts', 'status.ts'])
    assert.equal(
      fs.readFileSync(`orca-plugin/src/shared/${f}`, 'utf8'),
      fs.readFileSync(`src/${f}`, 'utf8'),
      `${f} is stale: run npm run sync:orca`,
    );
});

interface WorkspaceRow {
  id: string;
  kind: 'worktree' | 'folder';
  name: string;
  path: string;
  branch: string | null;
  hostId: string | null;
}

interface AgentRow {
  terminalId: string | null;
  title: string | null;
  agent: string | null;
  state: 'working' | 'blocked' | 'waiting' | 'done';
  stateStartedAt: number;
}

interface Context {
  workspaceId?: string;
  branch: string;
  displayName: string;
  terminals: { id: string; title?: string }[];
}

function workspace(root: string, over: Partial<WorkspaceRow> = {}): WorkspaceRow {
  return { id: 'w1', kind: 'worktree', name: 'Repo 1', path: root, branch: 'main', hostId: 'local', ...over };
}

function context(workspaceId: string | undefined = 'w1'): Context {
  return {
    ...(workspaceId ? { workspaceId } : {}),
    branch: 'main',
    displayName: 'Repo 1',
    terminals: [],
  };
}

interface Clock {
  now(): number;
  wait(ms: number): Promise<void>;
}

function manualClock(start = 1_000_000): Clock & { set(at: number): void; advance(ms: number): void } {
  let time = start;
  return {
    now: () => time,
    wait: async (ms) => {
      time += ms;
    },
    set: (at) => {
      time = at;
    },
    advance: (ms) => {
      time += ms;
    },
  };
}

function controlledClock(start = 1_000_000): Clock & { advance(ms: number): void; pending(): number } {
  let time = start;
  const waiters: { at: number; resolve: () => void }[] = [];
  return {
    now: () => time,
    wait: (ms) =>
      new Promise<void>((resolve) => {
        waiters.push({ at: time + ms, resolve });
      }),
    advance: (ms) => {
      time += ms;
      for (let index = 0; index < waiters.length;) {
        if (waiters[index].at <= time) {
          const [waiter] = waiters.splice(index, 1);
          waiter.resolve();
        } else {
          index += 1;
        }
      }
    },
    pending: () => waiters.length,
  };
}

function fakeHost(init: {
  context: Context | null;
  workspaces?: WorkspaceRow[];
  agents?: Record<string, AgentRow[]>;
  clock?: Clock;
}) {
  const state = {
    context: init.context,
    workspaces: init.workspaces ?? [],
    agents: init.agents ?? ({} as Record<string, AgentRow[]>),
    calls: [] as { method: string; params?: object }[],
    changed: 0,
    values: new Map<string, unknown>(),
    launchError: null as Error | null,
    terminals: 0,
  };
  const clock = init.clock ?? {
    now: () => Date.now(),
    wait: (ms: number) =>
      new Promise<void>((resolve) => {
        setTimeout(resolve, ms).unref(); // a background state refresh must not hold the test process
      }),
  };
  const host: PlansHost = {
    async call(method, params) {
      state.calls.push({ method, params });
      if (method === 'workspace.readContext') return state.context;
      if (method === 'workspace.list') return { workspaces: state.workspaces, truncated: false };
      if (method === 'agents.list') {
        const workspaceId = (params as { workspaceId?: string } | undefined)?.workspaceId ?? state.context?.workspaceId;
        return { agents: workspaceId ? (state.agents[workspaceId] ?? []) : [] };
      }
      if (method === 'agent.launch') {
        if (state.launchError) throw state.launchError;
        return { terminalId: `term-${++state.terminals}` };
      }
      if (method === 'terminal.sendText') return { accepted: true };
      if (method === 'terminal.focus') return { focused: true };
      if (method === 'editor.open') return { opened: true };
      throw new Error(`unexpected call ${method}`);
    },
    async get(key) {
      return state.values.get(key) ?? null;
    },
    async set(key, value) {
      state.values.set(key, value);
    },
    now: () => clock.now(),
    wait: (ms) => clock.wait(ms),
    changed: () => {
      state.changed += 1;
    },
  };
  return { host, state };
}

async function waitFor(check: () => boolean, ms = 3000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > ms) throw new Error('timed out waiting for condition');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

function agentRow(over: Partial<AgentRow> = {}): AgentRow {
  return {
    terminalId: 'term-1',
    title: null,
    agent: 'opencode',
    state: 'done',
    stateStartedAt: 0,
    ...over,
  };
}

// Holds the first workspace.list call until release() so two view() calls can be overlapped.
function gateFirstList(host: PlansHost) {
  const base = host.call.bind(host);
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let markHeld: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    markHeld = resolve;
  });
  let armed = true;
  host.call = async (method, params) => {
    if (method === 'workspace.list' && armed) {
      armed = false;
      markHeld();
      await gate;
    }
    return base(method, params);
  };
  return { held, release };
}

test('view lists the focused workspace', async () => {
  const root = makeRepo();
  const { host } = fakeHost({ context: context(), workspaces: [workspace(root)] });
  const plans = createPlans(host);
  try {
    const view = await plans.view();
    assert.ok(view.state === 'ready');
    assert.deepEqual(view.workspace, { id: 'w1', name: 'Repo 1', branch: 'main' });
    assert.equal(view.docs.length, 4);
    assert.ok(view.docs.every((doc) => doc.body === ''));
    const alpha = view.docs.find((doc) => doc.title === 'Alpha Plan');
    assert.ok(alpha);
    assert.deepEqual(alpha.steps, { done: 1, total: 2 });
    assert.deepEqual(view.runs, {});
  } finally {
    plans.dispose();
  }
});

test('view without a workspace', async () => {
  const root = makeRepo();
  const contexts: [Context | null, WorkspaceRow[]][] = [
    [null, []],
    [{ branch: 'main', displayName: 'Repo 1', terminals: [] }, [workspace(root)]],
  ];
  for (const [ctx, workspaces] of contexts) {
    const { host } = fakeHost({ context: ctx, workspaces });
    const plans = createPlans(host);
    try {
      assert.deepEqual(await plans.view(), { state: 'none' });
    } finally {
      plans.dispose();
    }
  }
});

test('view refuses remote workspaces', async () => {
  const root = makeRepo();
  const remote = [
    workspace(root, { hostId: 'ssh:box' }),
    workspace(root, { hostId: 'runtime:wsl' }),
    workspace(root, { hostId: 'local', path: '\\\\wsl$\\Ubuntu\\r' }),
  ];
  for (const row of remote) {
    const { host } = fakeHost({ context: context(row.id), workspaces: [row] });
    const plans = createPlans(host);
    try {
      const view = await plans.view();
      assert.ok(view.state === 'remote');
      assert.equal(view.name, 'Repo 1');
    } finally {
      plans.dispose();
    }
  }
  for (const hostId of ['local', null]) {
    const row = workspace(root, { hostId });
    const { host } = fakeHost({ context: context(row.id), workspaces: [row] });
    const plans = createPlans(host);
    try {
      assert.equal((await plans.view()).state, 'ready');
    } finally {
      plans.dispose();
    }
  }
});

test('view reports file changes for one workspace', async () => {
  const a = makeRepo();
  const b = makeRepo();
  const { host, state } = fakeHost({
    context: context('w1'),
    workspaces: [workspace(a, { id: 'w1' }), workspace(b, { id: 'w2', name: 'Repo 2' })],
  });
  const plans = createPlans(host);
  try {
    assert.equal((await plans.view()).state, 'ready');
    await new Promise((resolve) => setTimeout(resolve, 100)); // macOS FSEvents needs a moment to arm
    fs.appendFileSync(path.join(a, 'docs/superpowers/plans/2026-01-02-beta.md'), '\nmore\n');
    await waitFor(() => state.changed > 0);
    const before = state.changed;

    state.context = context('w2');
    const moved = await plans.view();
    assert.ok(moved.state === 'ready');
    assert.equal(moved.workspace.id, 'w2');

    fs.appendFileSync(path.join(a, 'docs/superpowers/plans/2026-01-02-beta.md'), '\nmore\n');
    await new Promise((resolve) => setTimeout(resolve, 400));
    assert.equal(state.changed, before);
  } finally {
    plans.dispose();
  }
});

test('an older view does not replace the watcher of a newer workspace', async () => {
  const a = makeRepo();
  const b = makeRepo();
  const { host, state } = fakeHost({
    context: context('w1'),
    workspaces: [workspace(a, { id: 'w1' }), workspace(b, { id: 'w2', name: 'Repo 2' })],
  });
  const gate = gateFirstList(host);
  const plans = createPlans(host);
  try {
    const older = plans.view();
    await gate.held;
    state.context = context('w2');
    const newer = await plans.view();
    assert.ok(newer.state === 'ready');
    assert.equal(newer.workspace.id, 'w2');
    gate.release();
    const old = await older;
    assert.ok(old.state === 'ready');
    assert.equal(old.workspace.id, 'w1');

    await new Promise((resolve) => setTimeout(resolve, 100)); // macOS FSEvents needs a moment to arm
    fs.appendFileSync(path.join(b, 'docs/superpowers/plans/2026-01-02-beta.md'), '\nmore\n');
    await waitFor(() => state.changed > 0);
    const before = state.changed;
    fs.appendFileSync(path.join(a, 'docs/superpowers/plans/2026-01-02-beta.md'), '\nmore\n');
    await new Promise((resolve) => setTimeout(resolve, 400));
    assert.equal(state.changed, before);
  } finally {
    plans.dispose();
  }
});

test('dispose during a pending view does not start a watcher', async () => {
  const root = makeRepo();
  const { host, state } = fakeHost({ context: context(), workspaces: [workspace(root)] });
  const gate = gateFirstList(host);
  const plans = createPlans(host);
  const pending = plans.view();
  await gate.held;
  plans.dispose();
  gate.release();
  const result = await pending;
  assert.equal(result.state, 'ready');

  await new Promise((resolve) => setTimeout(resolve, 100)); // macOS FSEvents needs a moment to arm
  fs.appendFileSync(path.join(root, 'docs/superpowers/plans/2026-01-02-beta.md'), '\nmore\n');
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.equal(state.changed, 0);
});

test('body returns only listed documents', async () => {
  const root = makeRepo();
  const { host, state } = fakeHost({ context: context(), workspaces: [workspace(root)] });
  const plans = createPlans(host);
  try {
    const alphaPath = path.join(root, 'docs/superpowers/plans/2026-01-01-alpha.md');
    const body = await plans.body('w1', alphaPath);
    assert.equal(body.text, fs.readFileSync(alphaPath, 'utf8'));
    assert.equal(body.truncated, false);

    const invalid = (err: unknown) => err instanceof PlansError && err.code === 'invalid_params';
    await assert.rejects(plans.body('w1', '/etc/passwd'), invalid);
    await assert.rejects(plans.body('w1', path.join(root, 'docs/superpowers/specs/notes.txt')), invalid);

    const stale = (err: unknown) => err instanceof PlansError && err.code === 'conflict';
    await assert.rejects(plans.body('w-old', alphaPath), stale);

    state.context = context('w2');
    state.workspaces = [workspace(root, { id: 'w2' })];
    await assert.rejects(plans.body('w1', alphaPath), stale);
  } finally {
    plans.dispose();
  }
});

test('clip keeps characters whole within the limit', () => {
  const multi = clip('é\n'.repeat(40000));
  assert.equal(multi.truncated, true);
  assert.ok(Buffer.byteLength(multi.text) <= MARKDOWN_LIMIT);
  assert.ok(multi.text.endsWith('\n'));
  assert.ok(!multi.text.includes('\uFFFD'));

  const odd = clip('a' + 'é'.repeat(40000));
  assert.equal(odd.truncated, true);
  assert.ok(Buffer.byteLength(odd.text) <= MARKDOWN_LIMIT);
  assert.ok(odd.text.endsWith('é'));
  assert.ok(!odd.text.includes('\uFFFD'));

  const ascii = clip('x'.repeat(70000));
  assert.equal(ascii.truncated, true);
  assert.equal(ascii.text.length, MARKDOWN_LIMIT);

  assert.deepEqual(clip('short'), { text: 'short', truncated: false });
});

test('actionFor follows the spec button table', () => {
  const summary = (over: Partial<DocSummary>): DocSummary => ({
    kind: 'plan',
    name: 'plan.md',
    path: '/repo/docs/superpowers/plans/plan.md',
    title: 'Plan',
    status: 'todo',
    body: '',
    steps: { done: 0, total: 1 },
    ...over,
  });
  const todoPlan = summary({});
  const donePlan = summary({ status: 'done' });
  const openSpec = summary({
    kind: 'spec',
    name: 'open.md',
    path: '/repo/docs/superpowers/specs/open.md',
    status: 'todo',
  });
  const doneSpec = summary({
    kind: 'spec',
    name: 'done.md',
    path: '/repo/docs/superpowers/specs/done.md',
    status: 'done',
  });
  const linkedSpec = summary({
    kind: 'spec',
    name: 'linked.md',
    path: '/repo/docs/superpowers/specs/linked.md',
    status: 'todo',
    plans: [todoPlan.name],
  });
  const docs = [todoPlan, donePlan, openSpec, doneSpec, linkedSpec];

  assert.deepEqual(actionFor(todoPlan, docs), { kind: 'execute' });
  assert.equal(actionFor(donePlan, docs), null);
  assert.deepEqual(actionFor(openSpec, docs), { kind: 'create' });
  assert.equal(actionFor(doneSpec, docs), null);
  assert.deepEqual(actionFor(linkedSpec, docs), { kind: 'open', path: todoPlan.path });
});

const invalidParams = (err: unknown) => err instanceof PlansError && err.code === 'invalid_params';
const conflict = (err: unknown) => err instanceof PlansError && err.code === 'conflict';

function alphaOf(root: string): string {
  return path.join(root, 'docs/superpowers/plans/2026-01-01-alpha.md');
}

function betaOf(root: string): string {
  return path.join(root, 'docs/superpowers/plans/2026-01-02-beta.md');
}

test('launch sends the previewed prompt', async () => {
  const root = makeRepo();
  const alphaPath = alphaOf(root);
  const { host, state } = fakeHost({ context: context(), workspaces: [workspace(root)] });
  const plans = createPlans(host);
  try {
    const preview = await plans.prompt('w1', alphaPath);
    assert.equal(preview.agent, 'claude');

    const launched = await plans.launch('w1', alphaPath, 'codex');
    assert.equal(launched.terminalId, 'term-1');
    const call = state.calls.find((c) => c.method === 'agent.launch');
    assert.deepEqual(call?.params, { workspaceId: 'w1', agent: 'codex', prompt: preview.prompt });

    assert.equal((await plans.prompt('w1', alphaPath)).agent, 'codex');
  } finally {
    plans.dispose();
  }
});

test('two simultaneous launches start one agent', async () => {
  const root = makeRepo();
  const alphaPath = alphaOf(root);
  const { host, state } = fakeHost({ context: context(), workspaces: [workspace(root)] });
  const plans = createPlans(host);
  try {
    const results = await Promise.allSettled([
      plans.launch('w1', alphaPath, 'codex'),
      plans.launch('w1', alphaPath, 'codex'),
    ]);
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
    const rejected = results.find((r) => r.status === 'rejected');
    assert.ok(rejected?.status === 'rejected' && conflict(rejected.reason));
    assert.equal(state.calls.filter((c) => c.method === 'agent.launch').length, 1);
  } finally {
    plans.dispose();
  }
});

test('a restarted worker still refuses a second', async () => {
  const root = makeRepo();
  const alphaPath = alphaOf(root);
  const { host, state } = fakeHost({ context: context(), workspaces: [workspace(root)] });
  const first = createPlans(host);
  await first.launch('w1', alphaPath, 'codex');
  first.dispose();

  const second = createPlans(host);
  try {
    await assert.rejects(second.launch('w1', alphaPath, 'codex'), conflict);
    assert.equal(state.calls.filter((c) => c.method === 'agent.launch').length, 1);
  } finally {
    second.dispose();
  }
});

test('a failed launch can be retried', async () => {
  const root = makeRepo();
  const alphaPath = alphaOf(root);
  const { host, state } = fakeHost({ context: context(), workspaces: [workspace(root)] });
  const plans = createPlans(host);
  try {
    state.launchError = new Error('Codex is not installed');
    await assert.rejects(
      plans.launch('w1', alphaPath, 'codex'),
      (err: unknown) =>
        err instanceof PlansError && err.code === 'action_failed' && err.message === 'Codex is not installed',
    );
    const runs = state.values.get('runs') as Record<string, unknown> | undefined;
    assert.ok(!runs || !(alphaPath in runs));

    state.launchError = null;
    const retried = await plans.launch('w1', alphaPath, 'codex');
    assert.ok(retried.terminalId);
    assert.equal(state.calls.filter((c) => c.method === 'agent.launch').length, 2);
  } finally {
    plans.dispose();
  }
});

test('launch checks its input', async () => {
  const root = makeRepo();
  const alphaPath = alphaOf(root);
  const betaPath = betaOf(root);
  const { host, state } = fakeHost({ context: context(), workspaces: [workspace(root)] });
  const plans = createPlans(host);
  try {
    await plans.prompt('w1', alphaPath);
    await assert.rejects(plans.launch('w1', alphaPath, 'gemini'), invalidParams);
    await assert.rejects(plans.launch('w1', '/etc/passwd', 'claude'), invalidParams);
    fs.unlinkSync(alphaPath);
    await assert.rejects(plans.launch('w1', alphaPath, 'claude'), invalidParams);

    state.context = context('w2');
    state.workspaces = [workspace(root, { id: 'w1' }), workspace(root, { id: 'w2', name: 'Repo 2' })];
    await assert.rejects(plans.launch('w1', betaPath, 'claude'), conflict);

    assert.equal(state.calls.filter((c) => c.method === 'agent.launch').length, 0);
    assert.equal(state.values.get('runs'), undefined);
  } finally {
    plans.dispose();
  }
});

test('launch refuses documents with nothing to run', async () => {
  const root = makeRepo();
  const donePlan = path.join(root, 'docs/superpowers/plans/2026-01-03-done.md');
  fs.writeFileSync(donePlan, '# Done Plan\n\n> **Status: IMPLEMENTED.**\n');
  const linkedSpec = path.join(root, 'docs/superpowers/specs/2026-01-05-linked-design.md');
  fs.writeFileSync(linkedSpec, '# Linked Spec\n\nSee `2026-01-02-beta.md`.\n');
  const { host, state } = fakeHost({ context: context(), workspaces: [workspace(root)] });
  const plans = createPlans(host);
  try {
    await assert.rejects(plans.launch('w1', donePlan, 'claude'), invalidParams);
    await assert.rejects(plans.launch('w1', linkedSpec, 'claude'), invalidParams);
    assert.equal(state.calls.filter((c) => c.method === 'agent.launch').length, 0);
  } finally {
    plans.dispose();
  }
});

test('runs follow the agent', async () => {
  const root = makeRepo();
  const alphaPath = alphaOf(root);
  const clock = manualClock();
  const t0 = clock.now();
  const { host, state } = fakeHost({ context: context(), workspaces: [workspace(root)], clock });
  const plans = createPlans(host);
  const row = (over: Partial<AgentRow>): AgentRow => ({
    terminalId: 'term-1',
    title: null,
    agent: 'claude',
    state: 'working',
    stateStartedAt: t0,
    ...over,
  });
  try {
    await plans.launch('w1', alphaPath, 'claude');

    state.agents.w1 = [row({ state: 'working' })];
    let view = await plans.view();
    assert.ok(view.state === 'ready');
    assert.deepEqual(view.runs[alphaPath], { agent: 'claude', state: 'working', terminalId: 'term-1' });
    await assert.rejects(plans.launch('w1', alphaPath, 'claude'), conflict);

    state.agents.w1 = [row({ state: 'blocked' })];
    view = await plans.view();
    assert.ok(view.state === 'ready');
    assert.equal(view.runs[alphaPath].state, 'needs-you');
    state.agents.w1 = [row({ state: 'waiting' })];
    view = await plans.view();
    assert.ok(view.state === 'ready');
    assert.equal(view.runs[alphaPath].state, 'needs-you');

    state.agents.w1 = [row({ state: 'done', stateStartedAt: t0 })];
    clock.set(t0 + 9_000);
    view = await plans.view();
    assert.ok(view.state === 'ready');
    assert.equal(view.runs[alphaPath].state, 'working');
    clock.set(t0 + 11_000);
    view = await plans.view();
    assert.ok(view.state === 'ready');
    assert.equal(view.runs[alphaPath].state, 'idle');

    const relaunched = await plans.launch('w1', alphaPath, 'claude');
    assert.equal(relaunched.terminalId, 'term-2');

    state.agents.w1 = [row({ terminalId: 'term-2', state: 'working' })];
    view = await plans.view();
    assert.ok(view.state === 'ready');
    assert.equal(view.runs[alphaPath].state, 'working');
    state.agents.w1 = [];
    view = await plans.view();
    assert.ok(view.state === 'ready');
    assert.equal(view.runs[alphaPath].state, 'working');
    clock.advance(10_001);
    view = await plans.view();
    assert.ok(view.state === 'ready');
    assert.equal(view.runs[alphaPath], undefined);
    const stored = state.values.get('runs') as Record<string, unknown>;
    assert.ok(!(alphaPath in stored));
  } finally {
    plans.dispose();
  }
});

test('view refreshes just after a seen done agent waits 10 s', async () => {
  const root = makeRepo();
  const alphaPath = alphaOf(root);
  const t0 = 1_000_000;
  const clock = controlledClock(t0);
  const { host, state } = fakeHost({
    context: context(),
    workspaces: [workspace(root)],
    clock,
    agents: { w1: [agentRow({ state: 'done', stateStartedAt: t0 })] },
  });
  state.values.set('runs', {
    [alphaPath]: { agent: 'claude', workspaceId: 'w1', terminalId: 'term-1', startedAt: t0, seen: true },
  });
  const plans = createPlans(host);
  try {
    let view = await plans.view();
    assert.ok(view.state === 'ready');
    assert.equal(view.runs[alphaPath].state, 'working');
    assert.equal(clock.pending(), 1);
    clock.advance(10_000);
    await flush();
    assert.equal(state.changed, 0);
    clock.advance(1);
    await flush();
    assert.equal(state.changed, 1);
    view = await plans.view();
    assert.ok(view.state === 'ready');
    assert.equal(view.runs[alphaPath].state, 'idle');
    assert.equal(clock.pending(), 0);
  } finally {
    plans.dispose();
  }
});

test('view refreshes just after an unseen done agent waits 30 s', async () => {
  const root = makeRepo();
  const alphaPath = alphaOf(root);
  const t0 = 1_000_000;
  const clock = controlledClock(t0);
  const { host, state } = fakeHost({
    context: context(),
    workspaces: [workspace(root)],
    clock,
    agents: { w1: [agentRow({ state: 'done', stateStartedAt: t0 })] },
  });
  state.values.set('runs', {
    [alphaPath]: { agent: 'claude', workspaceId: 'w1', terminalId: 'term-1', startedAt: t0, seen: false },
  });
  const plans = createPlans(host);
  try {
    let view = await plans.view();
    assert.ok(view.state === 'ready');
    assert.equal(view.runs[alphaPath].state, 'starting');
    assert.equal(clock.pending(), 1);
    clock.advance(30_000);
    await flush();
    assert.equal(state.changed, 0);
    clock.advance(1);
    await flush();
    assert.equal(state.changed, 1);
    view = await plans.view();
    assert.ok(view.state === 'ready');
    assert.equal(view.runs[alphaPath].state, 'not-started');
    assert.equal(clock.pending(), 0);
  } finally {
    plans.dispose();
  }
});

test('view refreshes just after a missing agent waits 60 s', async () => {
  const root = makeRepo();
  const alphaPath = alphaOf(root);
  const t0 = 1_000_000;
  const clock = controlledClock(t0);
  const { host, state } = fakeHost({
    context: context(),
    workspaces: [workspace(root)],
    clock,
    agents: { w1: [] },
  });
  state.values.set('runs', {
    [alphaPath]: { agent: 'claude', workspaceId: 'w1', terminalId: 'term-1', startedAt: t0, seen: false },
  });
  const plans = createPlans(host);
  try {
    let view = await plans.view();
    assert.ok(view.state === 'ready');
    assert.equal(view.runs[alphaPath].state, 'starting');
    assert.equal(clock.pending(), 1);
    clock.advance(60_000);
    await flush();
    assert.equal(state.changed, 0);
    clock.advance(1);
    await flush();
    assert.equal(state.changed, 1);
    view = await plans.view();
    assert.ok(view.state === 'ready');
    assert.equal(view.runs[alphaPath], undefined);
    assert.equal(clock.pending(), 0);
  } finally {
    plans.dispose();
  }
});

test('view schedules no refresh for states that change only by events or are settled', async () => {
  const t0 = 1_000_000;
  const cases = [
    {
      name: 'working',
      at: t0,
      seen: true,
      row: agentRow({ state: 'working', stateStartedAt: t0 }),
      expected: 'working',
    },
    {
      name: 'needs-you',
      at: t0,
      seen: true,
      row: agentRow({ state: 'blocked', stateStartedAt: t0 }),
      expected: 'needs-you',
    },
    {
      name: 'waiting',
      at: t0,
      seen: true,
      row: agentRow({ state: 'waiting', stateStartedAt: t0 }),
      expected: 'needs-you',
    },
    {
      name: 'idle',
      at: t0 + 11_000,
      seen: true,
      row: agentRow({ state: 'done', stateStartedAt: t0 }),
      expected: 'idle',
    },
    {
      name: 'not-started',
      at: t0 + 31_000,
      seen: false,
      row: agentRow({ state: 'done', stateStartedAt: t0 }),
      expected: 'not-started',
    },
  ];
  for (const entry of cases) {
    const root = makeRepo();
    const alphaPath = alphaOf(root);
    const clock = controlledClock(entry.at);
    const { host, state } = fakeHost({
      context: context(),
      workspaces: [workspace(root)],
      clock,
      agents: { w1: [entry.row] },
    });
    state.values.set('runs', {
      [alphaPath]: { agent: 'claude', workspaceId: 'w1', terminalId: 'term-1', startedAt: t0, seen: entry.seen },
    });
    const plans = createPlans(host);
    try {
      const view = await plans.view();
      assert.ok(view.state === 'ready');
      assert.equal(view.runs[alphaPath].state, entry.expected, entry.name);
      assert.equal(clock.pending(), 0, entry.name);
      clock.advance(120_000);
      await flush();
      assert.equal(state.changed, 0, entry.name);
    } finally {
      plans.dispose();
    }
  }
});

test('successive views schedule one refresh for the same moment', async () => {
  const root = makeRepo();
  const alphaPath = alphaOf(root);
  const t0 = 1_000_000;
  const clock = controlledClock(t0);
  const { host, state } = fakeHost({
    context: context(),
    workspaces: [workspace(root)],
    clock,
    agents: { w1: [agentRow({ state: 'done', stateStartedAt: t0 })] },
  });
  state.values.set('runs', {
    [alphaPath]: { agent: 'claude', workspaceId: 'w1', terminalId: 'term-1', startedAt: t0, seen: true },
  });
  const plans = createPlans(host);
  try {
    await plans.view();
    await plans.view();
    assert.equal(clock.pending(), 2);
    clock.advance(10_001);
    await flush();
    assert.equal(state.changed, 1);
    const view = await plans.view();
    assert.ok(view.state === 'ready');
    assert.equal(view.runs[alphaPath].state, 'idle');
    assert.equal(clock.pending(), 0);
  } finally {
    plans.dispose();
  }
});

test('overlapping views schedule one refresh for the same moment', async () => {
  const root = makeRepo();
  const alphaPath = alphaOf(root);
  const t0 = 1_000_000;
  const clock = controlledClock(t0);
  const { host, state } = fakeHost({
    context: context(),
    workspaces: [workspace(root)],
    clock,
    agents: { w1: [agentRow({ state: 'done', stateStartedAt: t0 })] },
  });
  state.values.set('runs', {
    [alphaPath]: { agent: 'claude', workspaceId: 'w1', terminalId: 'term-1', startedAt: t0, seen: true },
  });
  const gate = gateFirstList(host);
  const plans = createPlans(host);
  try {
    const older = plans.view();
    await gate.held;
    const newer = await plans.view();
    assert.ok(newer.state === 'ready');
    assert.equal(newer.runs[alphaPath].state, 'working');
    gate.release();
    await older;
    assert.equal(clock.pending(), 1);
    clock.advance(10_001);
    await flush();
    assert.equal(state.changed, 1);
    const view = await plans.view();
    assert.ok(view.state === 'ready');
    assert.equal(view.runs[alphaPath].state, 'idle');
  } finally {
    gate.release();
    plans.dispose();
  }
});

test('dispose cancels a pending refresh', async () => {
  const root = makeRepo();
  const alphaPath = alphaOf(root);
  const t0 = 1_000_000;
  const clock = controlledClock(t0);
  const { host, state } = fakeHost({
    context: context(),
    workspaces: [workspace(root)],
    clock,
    agents: { w1: [agentRow({ state: 'done', stateStartedAt: t0 })] },
  });
  state.values.set('runs', {
    [alphaPath]: { agent: 'claude', workspaceId: 'w1', terminalId: 'term-1', startedAt: t0, seen: true },
  });
  const plans = createPlans(host);
  await plans.view();
  assert.equal(clock.pending(), 1);
  plans.dispose();
  clock.advance(10_001);
  await flush();
  assert.equal(state.changed, 0);
});

test('a failed newer view keeps an older scheduled refresh', async () => {
  const root = makeRepo();
  const alphaPath = alphaOf(root);
  const t0 = 1_000_000;
  const clock = controlledClock(t0);
  const { host, state } = fakeHost({
    context: context(),
    workspaces: [workspace(root)],
    clock,
    agents: { w1: [agentRow({ state: 'done', stateStartedAt: t0 })] },
  });
  state.values.set('runs', {
    [alphaPath]: { agent: 'claude', workspaceId: 'w1', terminalId: 'term-1', startedAt: t0, seen: true },
  });
  let failAgents = false;
  const baseCall = host.call.bind(host);
  host.call = async (method, params) => {
    if (method === 'agents.list' && failAgents) {
      failAgents = false;
      throw new Error('agents unavailable');
    }
    return baseCall(method, params);
  };
  const plans = createPlans(host);
  try {
    let view = await plans.view();
    assert.ok(view.state === 'ready');
    assert.equal(view.runs[alphaPath].state, 'working');
    assert.equal(clock.pending(), 1);

    failAgents = true;
    await assert.rejects(plans.view(), /agents unavailable/);
    clock.advance(10_001);
    await flush();
    assert.equal(state.changed, 1);
    view = await plans.view();
    assert.ok(view.state === 'ready');
    assert.equal(view.runs[alphaPath].state, 'idle');
    assert.equal(clock.pending(), 0);
  } finally {
    plans.dispose();
  }
});

test('a newer view without a due moment drops an older wait', async () => {
  const root = makeRepo();
  const alphaPath = alphaOf(root);
  const t0 = 1_000_000;
  const clock = controlledClock(t0);
  const { host, state } = fakeHost({
    context: context(),
    workspaces: [workspace(root)],
    clock,
    agents: { w1: [agentRow({ state: 'done', stateStartedAt: t0 })] },
  });
  state.values.set('runs', {
    [alphaPath]: { agent: 'claude', workspaceId: 'w1', terminalId: 'term-1', startedAt: t0, seen: true },
  });
  const plans = createPlans(host);
  try {
    const first = await plans.view();
    assert.ok(first.state === 'ready');
    assert.equal(first.runs[alphaPath].state, 'working');
    assert.equal(clock.pending(), 1);

    state.agents.w1 = [agentRow({ state: 'working', stateStartedAt: t0 })];
    const second = await plans.view();
    assert.ok(second.state === 'ready');
    assert.equal(second.runs[alphaPath].state, 'working');
    assert.equal(clock.pending(), 1);

    clock.advance(10_001);
    await flush();
    assert.equal(state.changed, 0);
  } finally {
    plans.dispose();
  }
});

test('a due moment that passes during the save still signals a refresh', async () => {
  const root = makeRepo();
  const alphaPath = alphaOf(root);
  const betaPath = betaOf(root);
  const t0 = 1_000_000;
  const clock = controlledClock(t0 + 9_998);
  const { host, state } = fakeHost({
    context: context(),
    workspaces: [workspace(root)],
    clock,
    agents: {
      w1: [
        agentRow({ terminalId: 'term-1', state: 'done', stateStartedAt: t0 }),
        agentRow({ terminalId: 'term-2', state: 'working', stateStartedAt: t0 }),
      ],
    },
  });
  state.values.set('runs', {
    [alphaPath]: { agent: 'claude', workspaceId: 'w1', terminalId: 'term-1', startedAt: t0, seen: true },
    [betaPath]: { agent: 'claude', workspaceId: 'w1', terminalId: 'term-2', startedAt: t0, seen: false },
  });
  const baseSet = host.set.bind(host);
  host.set = async (key, value) => {
    if (key === 'runs') clock.advance(5);
    return baseSet(key, value);
  };
  const plans = createPlans(host);
  try {
    const view = await plans.view();
    assert.ok(view.state === 'ready');
    assert.equal(view.runs[alphaPath].state, 'working');
    assert.equal(clock.pending(), 1);

    clock.advance(0);
    await flush();
    assert.equal(state.changed, 1);

    const after = await plans.view();
    assert.ok(after.state === 'ready');
    assert.equal(after.runs[alphaPath].state, 'idle');
    assert.equal(clock.pending(), 0);
    clock.advance(60_000);
    await flush();
    assert.equal(state.changed, 1);
  } finally {
    plans.dispose();
  }
});

test('a rejected refresh wait is swallowed', async () => {
  const root = makeRepo();
  const alphaPath = alphaOf(root);
  const t0 = 1_000_000;
  const clock: Clock = { now: () => t0, wait: () => Promise.reject(new Error('wait failed')) };
  const { host, state } = fakeHost({
    context: context(),
    workspaces: [workspace(root)],
    clock,
    agents: { w1: [agentRow({ state: 'done', stateStartedAt: t0 })] },
  });
  state.values.set('runs', {
    [alphaPath]: { agent: 'claude', workspaceId: 'w1', terminalId: 'term-1', startedAt: t0, seen: true },
  });
  const plans = createPlans(host);
  try {
    const view = await plans.view();
    assert.ok(view.state === 'ready');
    assert.equal(view.runs[alphaPath].state, 'working');
    await flush();
    assert.equal(state.changed, 0);
  } finally {
    plans.dispose();
  }
});

test('OpenCode gets its prompt once it is ready', async () => {
  const root = makeRepo();
  const alphaPath = alphaOf(root);
  const clock = manualClock(3_000_000);
  const start = clock.now();
  const { host, state } = fakeHost({
    context: context(),
    workspaces: [workspace(root)],
    clock,
    agents: {
      w1: [{ terminalId: 'term-1', title: null, agent: 'opencode', state: 'done', stateStartedAt: start }],
    },
  });
  const plans = createPlans(host);
  try {
    const { prompt } = await plans.prompt('w1', alphaPath);
    const launched = await plans.launch('w1', alphaPath, 'opencode');
    assert.equal(launched.terminalId, 'term-1');
    const call = state.calls.find((c) => c.method === 'agent.launch');
    assert.deepEqual(call?.params, { workspaceId: 'w1', agent: 'opencode' });

    await waitFor(() => state.calls.some((c) => c.method === 'terminal.sendText'));
    const sends = state.calls.filter((c) => c.method === 'terminal.sendText');
    assert.equal(sends.length, 1);
    assert.deepEqual(sends[0].params, { terminalId: 'term-1', text: prompt, enter: true });
    assert.equal(clock.now() - start, 5_000);
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(state.calls.filter((c) => c.method === 'terminal.sendText').length, 1);
  } finally {
    plans.dispose();
  }

  const other = makeRepo();
  const otherPath = alphaOf(other);
  const quietClock = manualClock(4_000_000);
  const quietStart = quietClock.now();
  const { host: quietHost, state: quietState } = fakeHost({
    context: context(),
    workspaces: [workspace(other)],
    clock: quietClock,
  });
  const quietPlans = createPlans(quietHost);
  try {
    await quietPlans.launch('w1', otherPath, 'opencode');
    await waitFor(() => quietClock.now() >= quietStart + 30_000);
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(quietState.calls.filter((c) => c.method === 'terminal.sendText').length, 0);
    assert.equal(quietClock.now(), quietStart + 30_000);
  } finally {
    quietPlans.dispose();
  }
});

test('a starting agent is not finished', async () => {
  const root = makeRepo();
  const alphaPath = alphaOf(root);
  const betaPath = betaOf(root);
  const clock = manualClock(2_000_000);
  const t0 = clock.now();
  const { host, state } = fakeHost({ context: context(), workspaces: [workspace(root)], clock });
  const plans = createPlans(host);
  try {
    await plans.launch('w1', alphaPath, 'claude');
    await plans.launch('w1', betaPath, 'claude');
    state.agents.w1 = [{ terminalId: 'term-1', title: null, agent: 'claude', state: 'done', stateStartedAt: t0 }];

    clock.set(t0 + 29_000);
    let view = await plans.view();
    assert.ok(view.state === 'ready');
    assert.equal(view.runs[alphaPath].state, 'starting');
    assert.equal(view.runs[betaPath].state, 'starting');

    clock.set(t0 + 31_000);
    view = await plans.view();
    assert.ok(view.state === 'ready');
    assert.equal(view.runs[alphaPath].state, 'not-started');
    assert.equal(view.runs[betaPath].state, 'starting');

    clock.set(t0 + 59_000);
    view = await plans.view();
    assert.ok(view.state === 'ready');
    assert.equal(view.runs[betaPath].state, 'starting');

    clock.set(t0 + 61_000);
    view = await plans.view();
    assert.ok(view.state === 'ready');
    assert.equal(view.runs[betaPath], undefined);
    assert.equal(view.runs[alphaPath].state, 'not-started');

    const launched = await plans.launch('w1', betaPath, 'claude');
    await plans.agentChanged(launched.terminalId, 'working');
    const seenRuns = state.values.get('runs') as Record<string, { seen: boolean }>;
    assert.equal(seenRuns[betaPath].seen, true);

    state.agents.w1.push({
      terminalId: launched.terminalId,
      title: null,
      agent: 'claude',
      state: 'done',
      stateStartedAt: t0 + 61_000,
    });
    clock.set(t0 + 61_000 + 9_000);
    view = await plans.view();
    assert.ok(view.state === 'ready');
    assert.equal(view.runs[betaPath].state, 'working');
    clock.set(t0 + 61_000 + 11_000);
    view = await plans.view();
    assert.ok(view.state === 'ready');
    assert.equal(view.runs[betaPath].state, 'idle');
  } finally {
    plans.dispose();
  }
});

test('same filename in two repositories', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spview-folder-'));
  const same = '2026-01-01-same.md';
  for (const child of ['a', 'b']) {
    const dir = path.join(root, child, 'docs/superpowers/plans');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, same), '# Same Plan\n\n- [ ] one\n');
  }
  const aPlan = path.join(root, 'a/docs/superpowers/plans', same);
  const bPlan = path.join(root, 'b/docs/superpowers/plans', same);
  const { host, state } = fakeHost({
    context: context(),
    workspaces: [workspace(root, { kind: 'folder' })],
  });
  const plans = createPlans(host);
  try {
    const first = await plans.launch('w1', aPlan, 'claude');
    const view = await plans.view();
    assert.ok(view.state === 'ready');
    assert.ok(view.runs[aPlan]);
    assert.equal(view.runs[bPlan], undefined);
    const second = await plans.launch('w1', bPlan, 'claude');
    assert.notEqual(first.terminalId, second.terminalId);
    assert.equal(state.calls.filter((c) => c.method === 'agent.launch').length, 2);
  } finally {
    plans.dispose();
  }
});

test('bad stored data is ignored', async () => {
  const root = makeRepo();
  const alphaPath = alphaOf(root);
  const { host, state } = fakeHost({ context: context(), workspaces: [workspace(root)] });
  state.values.set('runs', 'junk');
  state.values.set('agent', 'gemini');
  const plans = createPlans(host);
  try {
    const view = await plans.view();
    assert.ok(view.state === 'ready');
    assert.deepEqual(view.runs, {});
    assert.equal((await plans.prompt('w1', alphaPath)).agent, 'claude');
  } finally {
    plans.dispose();
  }
});

test('openInEditor passes a relative path and showTerminal focuses the run', async () => {
  const root = makeRepo();
  const alphaPath = alphaOf(root);
  const { host, state } = fakeHost({ context: context(), workspaces: [workspace(root)] });
  const plans = createPlans(host);
  try {
    const { terminalId } = await plans.launch('w1', alphaPath, 'claude');
    await plans.openInEditor('w1', alphaPath);
    const opened = state.calls.find((c) => c.method === 'editor.open');
    assert.deepEqual(opened?.params, {
      workspaceId: 'w1',
      path: 'docs/superpowers/plans/2026-01-01-alpha.md',
    });
    await assert.rejects(plans.openInEditor('w1', '/etc/passwd'), invalidParams);
    await assert.rejects(plans.openInEditor('w-other', alphaPath), conflict);

    await plans.showTerminal(alphaPath);
    const focused = state.calls.find((c) => c.method === 'terminal.focus');
    assert.deepEqual(focused?.params, { terminalId });
    await assert.rejects(plans.showTerminal('/elsewhere/plan.md'), invalidParams);
  } finally {
    plans.dispose();
  }
});

test('OpenCode prompt reaches a launch after focus moves to another workspace', async () => {
  const a = makeRepo();
  const b = makeRepo();
  const alphaPath = alphaOf(a);
  const clock = manualClock(5_000_000);
  const start = clock.now();
  const { host, state } = fakeHost({
    context: context('w1'),
    workspaces: [workspace(a, { id: 'w1' }), workspace(b, { id: 'w2', name: 'Repo 2' })],
    clock,
    agents: {
      w1: [agentRow({ terminalId: 'term-1', state: 'done', stateStartedAt: start })],
      w2: [],
    },
  });
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let held: () => void = () => {};
  const heldList = new Promise<void>((resolve) => {
    held = resolve;
  });
  const baseCall = host.call.bind(host);
  let gated = false;
  host.call = async (method, params) => {
    if (method === 'agents.list' && !gated) {
      gated = true;
      held();
      await gate;
    }
    return baseCall(method, params);
  };
  const plans = createPlans(host);
  try {
    const { prompt } = await plans.prompt('w1', alphaPath);
    const launched = await plans.launch('w1', alphaPath, 'opencode');
    await heldList;
    state.context = context('w2');
    release();
    await flush();
    const sends = state.calls.filter((c) => c.method === 'terminal.sendText');
    assert.equal(sends.length, 1);
    assert.deepEqual(sends[0].params, { terminalId: launched.terminalId, text: prompt, enter: true });
    const lists = state.calls.filter((c) => c.method === 'agents.list');
    assert.ok(lists.length >= 1);
    assert.ok(lists.every((c) => (c.params as { workspaceId?: string } | undefined)?.workspaceId === 'w1'));
  } finally {
    release();
    plans.dispose();
  }
});

test('OpenCode keeps polling after a failed agents.list', async () => {
  const root = makeRepo();
  const alphaPath = alphaOf(root);
  const clock = manualClock(6_000_000);
  const start = clock.now();
  const { host, state } = fakeHost({
    context: context(),
    workspaces: [workspace(root)],
    clock,
    agents: { w1: [agentRow({ state: 'done', stateStartedAt: start })] },
  });
  const baseCall = host.call.bind(host);
  let lists = 0;
  host.call = async (method, params) => {
    if (method === 'agents.list') {
      lists += 1;
      state.calls.push({ method, params });
      if (lists === 1) throw new Error('temporary listing failure');
      return { agents: state.agents.w1 };
    }
    return baseCall(method, params);
  };
  const plans = createPlans(host);
  try {
    await plans.launch('w1', alphaPath, 'opencode');
    await flush();
    assert.ok(lists >= 2);
    assert.equal(state.calls.filter((c) => c.method === 'terminal.sendText').length, 1);
  } finally {
    plans.dispose();
  }
});

test('OpenCode stops polling at the deadline when listings keep failing', async () => {
  const root = makeRepo();
  const alphaPath = alphaOf(root);
  const clock = manualClock(6_500_000);
  const start = clock.now();
  const { host, state } = fakeHost({ context: context(), workspaces: [workspace(root)], clock });
  const baseCall = host.call.bind(host);
  let lists = 0;
  host.call = async (method, params) => {
    if (method === 'agents.list') {
      lists += 1;
      state.calls.push({ method, params });
      throw new Error('listing stays broken');
    }
    return baseCall(method, params);
  };
  const plans = createPlans(host);
  try {
    await plans.launch('w1', alphaPath, 'opencode');
    await flush();
    assert.ok(lists >= 2);
    assert.equal(clock.now(), start + 30_000);
    assert.equal(state.calls.filter((c) => c.method === 'terminal.sendText').length, 0);
  } finally {
    plans.dispose();
  }
});

test('OpenCode ignores a listing that returns after the deadline', async () => {
  const root = makeRepo();
  const alphaPath = alphaOf(root);
  const clock = manualClock(7_000_000);
  const start = clock.now();
  const { host, state } = fakeHost({ context: context(), workspaces: [workspace(root)], clock });
  const baseCall = host.call.bind(host);
  let lists = 0;
  host.call = async (method, params) => {
    if (method === 'agents.list') {
      lists += 1;
      state.calls.push({ method, params });
      clock.set(start + 31_000);
      return { agents: [agentRow({ state: 'done', stateStartedAt: start })] };
    }
    return baseCall(method, params);
  };
  const plans = createPlans(host);
  try {
    await plans.launch('w1', alphaPath, 'opencode');
    await flush();
    assert.equal(lists, 1);
    assert.equal(clock.now(), start + 31_000);
    assert.equal(state.calls.filter((c) => c.method === 'terminal.sendText').length, 0);
  } finally {
    plans.dispose();
  }
});

test('OpenCode sends only if the agent is still done after the wait', async () => {
  const outcomes = ['working', 'waiting', 'blocked', 'gone', 'error'] as const;
  for (const outcome of outcomes) {
    const root = makeRepo();
    const alphaPath = alphaOf(root);
    const clock = manualClock(8_000_000);
    const start = clock.now();
    const { host, state } = fakeHost({ context: context(), workspaces: [workspace(root)], clock });
    const baseCall = host.call.bind(host);
    let lists = 0;
    const done = agentRow({ state: 'done', stateStartedAt: start });
    host.call = async (method, params) => {
      if (method === 'agents.list') {
        lists += 1;
        state.calls.push({ method, params });
        if (lists === 1) return { agents: [done] };
        if (outcome === 'error') throw new Error('second listing failed');
        if (outcome === 'gone') return { agents: [] };
        return { agents: [{ ...done, state: outcome }] };
      }
      return baseCall(method, params);
    };
    const plans = createPlans(host);
    try {
      await plans.launch('w1', alphaPath, 'opencode');
      await flush();
      assert.equal(lists, 2, outcome);
      assert.equal(clock.now(), start + 5_000, outcome);
      assert.equal(state.calls.filter((c) => c.method === 'terminal.sendText').length, 0, outcome);
    } finally {
      plans.dispose();
    }
  }
});

test('OpenCode sends at most once and never after dispose', async () => {
  const root = makeRepo();
  const alphaPath = alphaOf(root);
  const clock = manualClock(9_000_000);
  const start = clock.now();
  const { host, state } = fakeHost({
    context: context(),
    workspaces: [workspace(root)],
    clock,
    agents: { w1: [agentRow({ state: 'done', stateStartedAt: start })] },
  });
  const baseCall = host.call.bind(host);
  let attempts = 0;
  host.call = async (method, params) => {
    if (method === 'terminal.sendText') {
      attempts += 1;
      state.calls.push({ method, params });
      throw new Error('terminal closed');
    }
    return baseCall(method, params);
  };
  const plans = createPlans(host);
  try {
    await plans.launch('w1', alphaPath, 'opencode');
    await flush();
    assert.equal(attempts, 1);
    assert.equal(clock.now(), start + 5_000);
  } finally {
    plans.dispose();
  }

  const other = makeRepo();
  const otherPath = alphaOf(other);
  let releaseWait: () => void = () => {};
  const waitGate = new Promise<void>((resolve) => {
    releaseWait = resolve;
  });
  let waits = 0;
  const waitClock: Clock = {
    now: () => 10_000_000,
    wait: () => {
      waits += 1;
      return waitGate;
    },
  };
  const { host: otherHost, state: otherState } = fakeHost({
    context: context(),
    workspaces: [workspace(other)],
    clock: waitClock,
    agents: { w1: [agentRow({ state: 'done', stateStartedAt: 10_000_000 })] },
  });
  const otherPlans = createPlans(otherHost);
  try {
    await otherPlans.launch('w1', otherPath, 'opencode');
    await flush();
    assert.ok(waits >= 1);
    otherPlans.dispose();
    releaseWait();
    await flush();
    assert.equal(otherState.calls.filter((c) => c.method === 'terminal.sendText').length, 0);
  } finally {
    otherPlans.dispose();
  }
});

test('a failed run write after launch keeps the run in memory', async () => {
  const root = makeRepo();
  const alphaPath = alphaOf(root);
  const clock = manualClock(11_000_000);
  const start = clock.now();
  const { host, state } = fakeHost({
    context: context(),
    workspaces: [workspace(root)],
    clock,
    agents: { w1: [agentRow({ state: 'done', stateStartedAt: start })] },
  });
  let failNextRuns = false;
  let runsFailures = 0;
  const baseSet = host.set.bind(host);
  host.set = async (key, value) => {
    if (key === 'runs' && failNextRuns) {
      failNextRuns = false;
      runsFailures += 1;
      throw new Error('storage unavailable');
    }
    return baseSet(key, value);
  };
  const baseCall = host.call.bind(host);
  host.call = async (method, params) => {
    const result = await baseCall(method, params);
    if (method === 'agent.launch') failNextRuns = true;
    return result;
  };
  const plans = createPlans(host);
  try {
    const launched = await plans.launch('w1', alphaPath, 'opencode');
    assert.equal(launched.terminalId, 'term-1');
    assert.equal(runsFailures, 1);
    await flush();
    assert.equal(state.calls.filter((c) => c.method === 'terminal.sendText').length, 1);
    const before = state.values.get('runs') as Record<string, { terminalId: string | null }>;
    assert.equal(before[alphaPath].terminalId, null);

    state.agents.w1 = [agentRow({ terminalId: 'term-1', state: 'working', stateStartedAt: start })];
    clock.set(start + 61_000);
    await assert.rejects(plans.launch('w1', alphaPath, 'opencode'), conflict);
    assert.equal(state.calls.filter((c) => c.method === 'agent.launch').length, 1);

    const view = await plans.view();
    assert.ok(view.state === 'ready');
    assert.equal(view.runs[alphaPath]?.state, 'working');
    const after = state.values.get('runs') as Record<string, { terminalId: string | null; seen: boolean }>;
    assert.equal(after[alphaPath].terminalId, 'term-1');
    assert.equal(after[alphaPath].seen, true);
  } finally {
    plans.dispose();
  }
});

test('a failed runs read on first use fails without writing and retries', async () => {
  const root = makeRepo();
  const betaPath = betaOf(root);
  const clock = manualClock(14_000_000);
  const start = clock.now();
  const { host, state } = fakeHost({ context: context(), workspaces: [workspace(root)], clock });
  const first = createPlans(host);
  await first.launch('w1', betaPath, 'codex');
  first.dispose();

  let failNextGet = true;
  let gets = 0;
  let sets = 0;
  const baseGet = host.get.bind(host);
  host.get = async (key) => {
    if (key === 'runs') {
      gets += 1;
      if (failNextGet) {
        failNextGet = false;
        throw new Error('runs read failed');
      }
    }
    return baseGet(key);
  };
  const baseSet = host.set.bind(host);
  host.set = async (key, value) => {
    if (key === 'runs') sets += 1;
    return baseSet(key, value);
  };
  state.agents.w1 = [agentRow({ terminalId: 'term-1', agent: 'codex', state: 'working', stateStartedAt: start })];
  const second = createPlans(host);
  try {
    await assert.rejects(second.view(), /runs read failed/);
    assert.equal(gets, 1);
    assert.equal(sets, 0);
    const view = await second.view();
    assert.ok(view.state === 'ready');
    assert.equal(view.runs[betaPath]?.state, 'working');
    assert.equal(gets, 2);
    assert.equal(sets, 1);
    const stored = state.values.get('runs') as Record<string, { seen: boolean }>;
    assert.equal(stored[betaPath].seen, true);
  } finally {
    second.dispose();
  }
});

test('a failed reservation before launch refuses and can be retried', async () => {
  const root = makeRepo();
  const alphaPath = alphaOf(root);
  const clock = manualClock(15_000_000);
  const { host, state } = fakeHost({ context: context(), workspaces: [workspace(root)], clock });
  let failNextRuns = true;
  let failures = 0;
  const baseSet = host.set.bind(host);
  host.set = async (key, value) => {
    if (key === 'runs' && failNextRuns) {
      failNextRuns = false;
      failures += 1;
      throw new Error('storage unavailable');
    }
    return baseSet(key, value);
  };
  const plans = createPlans(host);
  try {
    await assert.rejects(
      plans.launch('w1', alphaPath, 'codex'),
      (err: unknown) => err instanceof PlansError && err.code === 'action_failed' && err.message.length > 0,
    );
    assert.equal(failures, 1);
    assert.equal(state.calls.filter((c) => c.method === 'agent.launch').length, 0);
    const failed = state.values.get('runs') as Record<string, unknown> | null | undefined;
    assert.ok(!failed || !(alphaPath in failed));

    const retried = await plans.launch('w1', alphaPath, 'codex');
    assert.equal(retried.terminalId, 'term-1');
    assert.equal(failures, 1);
    assert.equal(state.calls.filter((c) => c.method === 'agent.launch').length, 1);
    const stored = state.values.get('runs') as Record<string, { terminalId: string | null }>;
    assert.equal(stored[alphaPath].terminalId, 'term-1');
  } finally {
    plans.dispose();
  }
});

test('a failed working event save survives a done event', async () => {
  const results: { restarted: boolean; state: string | undefined; relaunched: string }[] = [];
  for (const restarted of [false, true]) {
    const root = makeRepo();
    const alphaPath = alphaOf(root);
    const clock = manualClock(16_000_000);
    const start = clock.now();
    const { host, state } = fakeHost({ context: context(), workspaces: [workspace(root)], clock });
    let failNextRuns = false;
    let failures = 0;
    const baseSet = host.set.bind(host);
    host.set = async (key, value) => {
      if (key === 'runs' && failNextRuns) {
        failNextRuns = false;
        failures += 1;
        throw new Error('storage unavailable');
      }
      return baseSet(key, value);
    };
    const initial = createPlans(host);
    await initial.launch('w1', alphaPath, 'codex');
    let plans = initial;
    if (restarted) {
      initial.dispose();
      plans = createPlans(host);
    }
    try {
      failNextRuns = true;
      await plans.agentChanged('term-1', 'working');
      assert.equal(failures, 1);
      await plans.agentChanged('term-1', 'done');
      state.agents.w1 = [
        agentRow({ terminalId: 'term-1', agent: 'codex', state: 'done', stateStartedAt: start + 20_000 }),
      ];
      clock.set(start + 31_000);
      const view = await plans.view();
      const stateName = view.state === 'ready' ? view.runs[alphaPath]?.state : view.state;
      let relaunched = '';
      try {
        relaunched = (await plans.launch('w1', alphaPath, 'codex')).terminalId;
      } catch (err) {
        relaunched = err instanceof PlansError ? err.code : String(err);
      }
      results.push({ restarted, state: stateName, relaunched });
    } finally {
      plans.dispose();
    }
  }
  assert.deepEqual(results, [
    { restarted: false, state: 'idle', relaunched: 'term-2' },
    { restarted: true, state: 'idle', relaunched: 'term-2' },
  ]);
});

test('a failed runs read on first agentChanged still marks the agent seen', async () => {
  const root = makeRepo();
  const alphaPath = alphaOf(root);
  const clock = manualClock(17_000_000);
  const start = clock.now();
  const { host, state } = fakeHost({ context: context(), workspaces: [workspace(root)], clock });
  const first = createPlans(host);
  await first.launch('w1', alphaPath, 'codex');
  first.dispose();
  state.agents.w1 = [agentRow({ terminalId: 'term-1', agent: 'codex', state: 'done', stateStartedAt: start + 20_000 })];
  clock.set(start + 31_000);

  let failNextGet = true;
  let getFailures = 0;
  const baseGet = host.get.bind(host);
  host.get = async (key) => {
    if (key === 'runs' && failNextGet) {
      failNextGet = false;
      getFailures += 1;
      throw new Error('runs read failed');
    }
    return baseGet(key);
  };

  const second = createPlans(host);
  try {
    await assert.rejects(second.agentChanged('term-1', 'working'), /runs read failed/);
    assert.equal(getFailures, 1);
    const view = await second.view();
    assert.ok(view.state === 'ready');
    assert.equal(view.runs[alphaPath]?.state, 'idle');
  } finally {
    second.dispose();
  }
});

test('a failed launch cleanup save still rejects with the host error and retries', async () => {
  const root = makeRepo();
  const alphaPath = alphaOf(root);
  const { host, state } = fakeHost({ context: context(), workspaces: [workspace(root)] });
  state.launchError = new Error('Codex is not installed');
  let failNextRuns = false;
  let failures = 0;
  const baseSet = host.set.bind(host);
  host.set = async (key, value) => {
    if (key === 'runs' && failNextRuns) {
      failNextRuns = false;
      failures += 1;
      throw new Error('storage unavailable');
    }
    return baseSet(key, value);
  };
  let launchCalls = 0;
  const baseCall = host.call.bind(host);
  host.call = async (method, params) => {
    if (method === 'agent.launch') {
      launchCalls += 1;
      if (launchCalls === 1) failNextRuns = true;
    }
    return baseCall(method, params);
  };
  const plans = createPlans(host);
  try {
    await assert.rejects(
      plans.launch('w1', alphaPath, 'codex'),
      (err: unknown) =>
        err instanceof PlansError && err.code === 'action_failed' && err.message === 'Codex is not installed',
    );
    assert.equal(failures, 1);
    state.launchError = null;
    const retried = await plans.launch('w1', alphaPath, 'codex');
    assert.ok(retried.terminalId);
    assert.equal(state.calls.filter((c) => c.method === 'agent.launch').length, 2);
  } finally {
    plans.dispose();
  }
});

test('an early working event marks the launched run as seen', async () => {
  const root = makeRepo();
  const alphaPath = alphaOf(root);
  const clock = manualClock(12_000_000);
  const start = clock.now();
  const { host, state } = fakeHost({
    context: context(),
    workspaces: [workspace(root)],
    clock,
  });
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let started: () => void = () => {};
  const launchStarted = new Promise<void>((resolve) => {
    started = resolve;
  });
  const baseCall = host.call.bind(host);
  host.call = async (method, params) => {
    if (method === 'agent.launch') {
      started();
      await gate;
    }
    return baseCall(method, params);
  };
  const plans = createPlans(host);
  try {
    const pending = plans.launch('w1', alphaPath, 'claude');
    await launchStarted;
    await plans.agentChanged('term-1', 'working');
    release();
    const launched = await pending;
    assert.equal(launched.terminalId, 'term-1');

    state.agents.w1 = [
      agentRow({ terminalId: 'term-1', agent: 'claude', state: 'done', stateStartedAt: start + 20_000 }),
    ];
    clock.set(start + 31_000);
    const view = await plans.view();
    assert.ok(view.state === 'ready');
    assert.equal(view.runs[alphaPath].state, 'idle');
  } finally {
    release();
    plans.dispose();
  }
});

test('a restarted worker does not resend an OpenCode prompt', async () => {
  const root = makeRepo();
  const alphaPath = alphaOf(root);
  const start = 13_000_000;
  let time = start;
  const clock: Clock = {
    now: () => time,
    wait: () => new Promise<void>(() => {}),
  };
  const { host, state } = fakeHost({
    context: context(),
    workspaces: [workspace(root)],
    clock,
    agents: { w1: [agentRow({ state: 'done', stateStartedAt: start })] },
  });
  const first = createPlans(host);
  const launched = await first.launch('w1', alphaPath, 'opencode');
  first.dispose();
  await flush();
  assert.equal(launched.terminalId, 'term-1');
  assert.equal(state.calls.filter((c) => c.method === 'terminal.sendText').length, 0);

  const second = createPlans(host);
  try {
    time = start + 31_000;
    let view = await second.view();
    assert.ok(view.state === 'ready');
    assert.equal(view.runs[alphaPath]?.state, 'not-started');
    await flush();
    assert.equal(state.calls.filter((c) => c.method === 'terminal.sendText').length, 0);

    state.agents.w1 = [];
    time = start + 61_000;
    view = await second.view();
    assert.ok(view.state === 'ready');
    assert.equal(view.runs[alphaPath], undefined);
    const relaunched = await second.launch('w1', alphaPath, 'opencode');
    assert.equal(relaunched.terminalId, 'term-2');
  } finally {
    second.dispose();
  }
});
