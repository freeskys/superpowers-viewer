import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test as testWithContext } from 'node:test';
import { assert, hostError, mockHost, mountWorker, test } from 'orca/testing';
import * as worker from './worker';

function tempRepo(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spview-orca-'));
  const plan = path.join(root, 'docs/superpowers/plans/2026-01-01-alpha.md');
  fs.mkdirSync(path.dirname(plan), { recursive: true });
  fs.writeFileSync(plan, '# Alpha Plan\n\n> **Status: NOT IMPLEMENTED.**\n\n- [ ] one\n');
  return root;
}

function emptyRepo(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'spview-orca-'));
}

function readyResults(root: string): Record<string, unknown> {
  return {
    'workspace.readContext': { workspaceId: 'w1', branch: 'main', displayName: 'Repo', terminals: [] },
    'workspace.list': {
      workspaces: [{ id: 'w1', kind: 'worktree', name: 'Repo', path: root, branch: 'main', hostId: 'local' }],
      truncated: false,
    },
    'agents.list': { agents: [] },
  };
}

function alphaPlan(root: string): string {
  return path.join(root, 'docs/superpowers/plans/2026-01-01-alpha.md');
}

test('answers plans.view', async () => {
  const root = tempRepo();
  const host = mockHost({ results: readyResults(root) });
  const mounted = await mountWorker(worker, { host });
  const view = await mounted.request('plans.view');
  assert.equal(view.state, 'ready');
  assert.deepEqual(mounted.refusals, []);
  await mounted.deactivate();
});

test('tells panels about workspace and agent changes', async () => {
  const root = tempRepo();
  const host = mockHost({
    results: readyResults(root),
    storage: {
      runs: {
        [alphaPlan(root)]: {
          agent: 'claude',
          workspaceId: 'w1',
          terminalId: 'term-1',
          startedAt: 1,
          seen: false,
        },
      },
    },
  });
  const mounted = await mountWorker(worker, { host });
  const initial = mounted.posts.length; // subscribing delivers the current workspace once

  await mounted.emit('workspace.changed', {
    context: { workspaceId: 'w1', branch: 'main', displayName: 'Repo', terminals: [] },
  });
  assert.equal(mounted.posts.length, initial + 1);
  assert.deepEqual(mounted.posts.at(-1), { event: 'plans.changed', payload: {} });

  await mounted.emit('agent.status.changed', {
    workspaceId: 'w1',
    paneKey: 'pane-1',
    terminalId: 'term-1',
    state: 'working',
    receivedAt: 1,
  });
  assert.equal(mounted.posts.length, initial + 2);
  assert.deepEqual(mounted.posts.at(-1), { event: 'plans.changed', payload: {} });
  assert.ok(mounted.posts.every((post) => post.event === 'plans.changed' && post.payload !== null));
  const runs = host.data().storage.runs as Record<string, { seen: boolean }>;
  assert.equal(runs[alphaPlan(root)].seen, true);
  await mounted.deactivate();
});

test('passes error codes through', async () => {
  const root = tempRepo();
  const host = mockHost({ results: readyResults(root) });
  const mounted = await mountWorker(worker, { host });
  await assert.rejects(
    mounted.request('plans.launch', {
      workspaceId: 'w1',
      path: path.join(root, 'docs/superpowers/plans/missing.md'),
      agent: 'claude',
    }),
    (error: unknown) => {
      assert.equal((error as { code?: string }).code, 'invalid_params');
      assert.match((error as Error).message, /not listed/i);
      return true;
    },
  );
  await mounted.deactivate();
});

test('rejects malformed input', async () => {
  const host = mockHost();
  const mounted = await mountWorker(worker, { host });
  await assert.rejects(mounted.request('plans.launch', { path: 5 } as never), (error: unknown) => {
    assert.equal((error as { code?: string }).code, 'invalid_params');
    return true;
  });
  await mounted.deactivate();
});

test('keeps answering after a failed agent change', async () => {
  const root = tempRepo();
  let fail = true;
  const host = mockHost({
    results: {
      ...readyResults(root),
      'storage.get': () => {
        if (fail) throw hostError('action_failed', 'storage unavailable');
        return { value: null };
      },
    },
  });
  const mounted = await mountWorker(worker, { host });
  const initial = mounted.posts.length;
  await mounted.emit('agent.status.changed', {
    workspaceId: 'w1',
    paneKey: 'pane-1',
    terminalId: 'term-1',
    state: 'working',
    receivedAt: 1,
  });
  assert.equal(mounted.posts.length, initial + 1);
  assert.deepEqual(mounted.posts.at(-1), { event: 'plans.changed', payload: {} });
  fail = false;
  const view = await mounted.request('plans.view');
  assert.equal(view.state, 'ready');
  await mounted.deactivate();
});

test('reports other failures as action_failed with the message', async () => {
  const root = tempRepo();
  const host = mockHost({
    results: {
      ...readyResults(root),
      'workspace.list': () => {
        throw new Error('host exploded');
      },
    },
  });
  const mounted = await mountWorker(worker, { host });
  await assert.rejects(mounted.request('plans.view'), (error: unknown) => {
    const failure = error as Error & { code?: string };
    assert.equal(failure.code, 'action_failed');
    assert.equal(failure.message, 'host exploded');
    return true;
  });
  await mounted.deactivate();
});

testWithContext('posts plans.changed when a done run becomes idle after 10 s', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const root = emptyRepo(); // a just-written plan can deliver a late fs.watch event on the mocked clock
  const plan = alphaPlan(root);
  const now = Date.now();
  const host = mockHost({
    results: {
      ...readyResults(root),
      'agents.list': {
        agents: [{ terminalId: 'term-1', title: null, agent: 'claude', state: 'done', stateStartedAt: now }],
      },
    },
    storage: {
      runs: {
        [plan]: { agent: 'claude', workspaceId: 'w1', terminalId: 'term-1', startedAt: now, seen: true },
      },
    },
  });
  const mounted = await mountWorker(worker, { host });
  try {
    const initial = mounted.posts.length;
    const view = await mounted.request('plans.view');
    assert.equal(view.state, 'ready');
    assert.equal(view.state === 'ready' ? view.runs[plan]?.state : null, 'working');
    assert.equal(mounted.posts.length, initial);

    t.mock.timers.tick(10_000);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(mounted.posts.length, initial);
    t.mock.timers.tick(1);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(mounted.posts.length, initial + 1);
    assert.deepEqual(mounted.posts.at(-1), { event: 'plans.changed', payload: {} });

    const after = await mounted.request('plans.view');
    assert.equal(after.state, 'ready');
    assert.equal(after.state === 'ready' ? after.runs[plan]?.state : null, 'idle');
    t.mock.timers.tick(60_000);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(mounted.posts.length, initial + 1);
  } finally {
    await mounted.deactivate();
  }
});
