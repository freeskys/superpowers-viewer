import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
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

function fakeHost(init: { context: Context | null; workspaces?: WorkspaceRow[]; agents?: AgentRow[] }) {
  const state = {
    context: init.context,
    workspaces: init.workspaces ?? [],
    agents: init.agents ?? [],
    calls: [] as { method: string; params?: object }[],
    changed: 0,
    values: new Map<string, unknown>(),
  };
  const host: PlansHost = {
    async call(method, params) {
      state.calls.push({ method, params });
      if (method === 'workspace.readContext') return state.context;
      if (method === 'workspace.list') return { workspaces: state.workspaces, truncated: false };
      if (method === 'agents.list') return { agents: state.agents };
      throw new Error(`unexpected call ${method}`);
    },
    async get(key) {
      return state.values.get(key) ?? null;
    },
    async set(key, value) {
      state.values.set(key, value);
    },
    now: () => Date.now(),
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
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
    assert.equal(view.state, 'ready');
    if (view.state !== 'ready') return;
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
      assert.equal(view.state, 'remote');
      if (view.state === 'remote') assert.equal(view.name, 'Repo 1');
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
    assert.equal(moved.state, 'ready');
    if (moved.state === 'ready') assert.equal(moved.workspace.id, 'w2');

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
    assert.equal(newer.state, 'ready');
    if (newer.state === 'ready') assert.equal(newer.workspace.id, 'w2');
    gate.release();
    const old = await older;
    assert.equal(old.state, 'ready');
    if (old.state === 'ready') assert.equal(old.workspace.id, 'w1');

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
