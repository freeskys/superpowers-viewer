import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test as testWithContext } from 'node:test';
import { assert, hostError, mockHost, mountWorker, test } from 'orca/testing';
import * as worker from './worker';

function emptyRepo(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'spview-orca-'));
}

function writeAlphaPlan(root: string): string {
  const plan = path.join(root, 'docs/superpowers/plans/2026-01-01-alpha.md');
  fs.mkdirSync(path.dirname(plan), { recursive: true });
  fs.writeFileSync(plan, '# Alpha Plan\n\n> **Status: NOT IMPLEMENTED.**\n\n- [ ] one\n');
  return plan;
}

function tempRepo(): string {
  const root = emptyRepo();
  writeAlphaPlan(root);
  return root;
}

function flush(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function workspaceRow(id: string, root: string): Record<string, unknown> {
  return { id, kind: 'worktree', name: 'Repo', path: root, branch: 'main', hostId: 'local' };
}

function workspaceContext(workspaceId: string): Record<string, unknown> {
  return { workspaceId, branch: 'main', displayName: 'Repo', terminals: [] };
}

function agentRow(terminalId: string, state: string, stateStartedAt: number): Record<string, unknown> {
  return { terminalId, title: null, agent: 'claude', state, stateStartedAt };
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

testWithContext('launch waits 10 s before relaunching when the old workspace id is missing', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const root = tempRepo();
  const plan = alphaPlan(root);
  const now = Date.now();
  const host = mockHost({
    results: {
      'workspace.readContext': workspaceContext('w2'),
      'workspace.list': { workspaces: [workspaceRow('w2', root)], truncated: false },
      'agents.list': ({ workspaceId }: { workspaceId?: string }) => {
        if (workspaceId !== 'w2') throw hostError('invalid_params', 'Unknown workspace.');
        return { agents: [] };
      },
      'agent.launch': { terminalId: 'term-2' },
    },
    storage: {
      runs: {
        [plan]: { agent: 'claude', workspaceId: 'w-old', terminalId: 'term-1', startedAt: now - 5_000, seen: true },
      },
    },
  });
  const mounted = await mountWorker(worker, { host });
  try {
    await assert.rejects(
      mounted.request('plans.launch', { workspaceId: 'w2', path: plan, agent: 'claude' }),
      (error: unknown) => {
        assert.equal((error as { code?: string }).code, 'conflict');
        return true;
      },
    );
    assert.equal(host.calls.filter((call) => call.method === 'agent.launch').length, 0);

    t.mock.timers.tick(10_001);
    await flush();
    const launched = await mounted.request('plans.launch', { workspaceId: 'w2', path: plan, agent: 'claude' });
    assert.equal(launched.terminalId, 'term-2');
    assert.equal(host.calls.filter((call) => call.method === 'agent.launch').length, 1);
    const runs = host.data().storage.runs as Record<string, { workspaceId: string; terminalId: string | null }>;
    assert.equal(runs[plan].workspaceId, 'w2');
    assert.equal(runs[plan].terminalId, 'term-2');
  } finally {
    await mounted.deactivate();
  }
});

testWithContext('launch finds the agent in the old workspace when workspace.list is truncated', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const root = tempRepo();
  const plan = alphaPlan(root);
  const now = Date.now();
  const host = mockHost({
    results: {
      'workspace.readContext': workspaceContext('w2'),
      'workspace.list': { workspaces: [workspaceRow('w2', root)], truncated: true },
      'agents.list': ({ workspaceId }: { workspaceId?: string }) => {
        if (workspaceId === 'w2') return { agents: [] };
        if (workspaceId === 'w-old') return { agents: [agentRow('term-1', 'working', now)] };
        throw hostError('invalid_params', 'Unknown workspace.');
      },
      'agent.launch': { terminalId: 'term-2' },
    },
    storage: {
      runs: {
        [plan]: { agent: 'claude', workspaceId: 'w-old', terminalId: 'term-1', startedAt: now - 5_000, seen: true },
      },
    },
  });
  const mounted = await mountWorker(worker, { host });
  try {
    await assert.rejects(
      mounted.request('plans.launch', { workspaceId: 'w2', path: plan, agent: 'claude' }),
      (error: unknown) => {
        assert.equal((error as { code?: string }).code, 'conflict');
        return true;
      },
    );
    assert.equal(host.calls.filter((call) => call.method === 'agent.launch').length, 0);
    const runs = host.data().storage.runs as Record<string, { workspaceId: string; terminalId: string | null }>;
    assert.equal(runs[plan].workspaceId, 'w-old');
    assert.equal(runs[plan].terminalId, 'term-1');
  } finally {
    await mounted.deactivate();
  }
});

testWithContext('launch clears a missing gap when the working agent returns under the new id', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const root = tempRepo();
  const plan = alphaPlan(root);
  const now = Date.now();
  let agents = [agentRow('term-1', 'working', now)];
  const host = mockHost({
    results: {
      'workspace.readContext': workspaceContext('w2'),
      'workspace.list': { workspaces: [workspaceRow('w2', root)], truncated: false },
      'agents.list': ({ workspaceId }: { workspaceId?: string }) => {
        if (workspaceId === 'w2') return { agents };
        throw hostError('invalid_params', 'Unknown workspace.');
      },
      'agent.launch': { terminalId: 'term-2' },
    },
    storage: {
      runs: {
        [plan]: { agent: 'claude', workspaceId: 'w-old', terminalId: 'term-1', startedAt: now - 5_000, seen: true },
      },
    },
  });
  const mounted = await mountWorker(worker, { host });
  try {
    await assert.rejects(
      mounted.request('plans.launch', { workspaceId: 'w2', path: plan, agent: 'claude' }),
      (error: unknown) => {
        assert.equal((error as { code?: string }).code, 'conflict');
        return true;
      },
    );
    assert.equal(host.calls.filter((call) => call.method === 'agent.launch').length, 0);
    const runs = host.data().storage.runs as Record<
      string,
      { workspaceId: string; terminalId: string | null; missingSince?: number }
    >;
    assert.equal(runs[plan].workspaceId, 'w2');
    assert.equal(runs[plan].terminalId, 'term-1');

    agents = [];
    await assert.rejects(
      mounted.request('plans.launch', { workspaceId: 'w2', path: plan, agent: 'claude' }),
      (error: unknown) => {
        assert.equal((error as { code?: string }).code, 'conflict');
        return true;
      },
    );
    assert.equal(host.calls.filter((call) => call.method === 'agent.launch').length, 0);

    t.mock.timers.tick(9_000);
    await flush();
    agents = [agentRow('term-1', 'working', now)];
    await assert.rejects(
      mounted.request('plans.launch', { workspaceId: 'w2', path: plan, agent: 'claude' }),
      (error: unknown) => {
        assert.equal((error as { code?: string }).code, 'conflict');
        return true;
      },
    );
    const after = host.data().storage.runs as Record<string, { missingSince?: number }>;
    assert.equal(after[plan].missingSince, undefined);

    t.mock.timers.tick(2_000);
    await flush();
    agents = [];
    await assert.rejects(
      mounted.request('plans.launch', { workspaceId: 'w2', path: plan, agent: 'claude' }),
      (error: unknown) => {
        assert.equal((error as { code?: string }).code, 'conflict');
        return true;
      },
    );
    assert.equal(host.calls.filter((call) => call.method === 'agent.launch').length, 0);
  } finally {
    await mounted.deactivate();
  }
});

testWithContext('launch refuses when the old workspace still owns the working agent', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const root = tempRepo();
  const plan = alphaPlan(root);
  const now = Date.now();
  let rejectOld = false;
  const host = mockHost({
    results: {
      'workspace.readContext': workspaceContext('w2'),
      'workspace.list': {
        workspaces: [workspaceRow('w-old', root), workspaceRow('w2', root)],
        truncated: false,
      },
      'agents.list': ({ workspaceId }: { workspaceId?: string }) => {
        if (workspaceId === 'w-old') {
          if (rejectOld) throw hostError('action_failed', 'listing old workspace failed');
          return { agents: [agentRow('term-1', 'working', now)] };
        }
        return { agents: [] };
      },
      'agent.launch': { terminalId: 'term-2' },
    },
    storage: {
      runs: {
        [plan]: { agent: 'claude', workspaceId: 'w-old', terminalId: 'term-1', startedAt: now - 5_000, seen: true },
      },
    },
  });
  const mounted = await mountWorker(worker, { host });
  try {
    await assert.rejects(
      mounted.request('plans.launch', { workspaceId: 'w2', path: plan, agent: 'claude' }),
      (error: unknown) => {
        assert.equal((error as { code?: string }).code, 'conflict');
        return true;
      },
    );
    let runs = host.data().storage.runs as Record<string, { workspaceId: string; terminalId: string | null }>;
    assert.equal(runs[plan].workspaceId, 'w-old');
    assert.equal(runs[plan].terminalId, 'term-1');

    rejectOld = true;
    await assert.rejects(
      mounted.request('plans.launch', { workspaceId: 'w2', path: plan, agent: 'claude' }),
      (error: unknown) => {
        assert.equal((error as { code?: string }).code, 'conflict');
        return true;
      },
    );
    assert.equal(host.calls.filter((call) => call.method === 'agent.launch').length, 0);
    const lists = host.calls
      .filter((call) => call.method === 'agents.list')
      .map((call) => (call.params as { workspaceId?: string }).workspaceId);
    assert.ok(lists.includes('w2'));
    assert.ok(lists.includes('w-old'));
    runs = host.data().storage.runs as Record<string, { workspaceId: string; terminalId: string | null }>;
    assert.equal(runs[plan].workspaceId, 'w-old');
  } finally {
    await mounted.deactivate();
  }
});

testWithContext('launch drops an idle run at once when the old workspace id is unknown', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const root = tempRepo();
  const plan = alphaPlan(root);
  const now = Date.now();
  const host = mockHost({
    results: {
      'workspace.readContext': workspaceContext('w2'),
      'workspace.list': {
        workspaces: [workspaceRow('w-old', root), workspaceRow('w2', root)],
        truncated: false,
      },
      'agents.list': ({ workspaceId }: { workspaceId?: string }) => {
        if (workspaceId === 'w2') return { agents: [] };
        throw hostError('invalid_params', 'Unknown workspace.');
      },
      'agent.launch': { terminalId: 'term-2' },
    },
    storage: {
      runs: {
        [plan]: {
          agent: 'claude',
          workspaceId: 'w-old',
          terminalId: 'term-1',
          startedAt: now - 20_000,
          seen: true,
          lastState: 'idle',
        },
      },
    },
  });
  const mounted = await mountWorker(worker, { host });
  try {
    const launched = await mounted.request('plans.launch', { workspaceId: 'w2', path: plan, agent: 'claude' });
    assert.equal(launched.terminalId, 'term-2');
    assert.equal(host.calls.filter((call) => call.method === 'agent.launch').length, 1);
    const runs = host.data().storage.runs as Record<string, { workspaceId: string; terminalId: string | null }>;
    assert.equal(runs[plan].workspaceId, 'w2');
    assert.equal(runs[plan].terminalId, 'term-2');
  } finally {
    await mounted.deactivate();
  }
});

testWithContext('one empty agents.list answer keeps a working run until the agent returns', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const root = tempRepo();
  const plan = alphaPlan(root);
  const t0 = Date.now();
  let agents = [agentRow('term-1', 'working', t0)];
  const host = mockHost({
    results: {
      ...readyResults(root),
      'agents.list': () => ({ agents }),
      'agent.launch': { terminalId: 'term-2' },
    },
    storage: {
      runs: { [plan]: { agent: 'claude', workspaceId: 'w1', terminalId: 'term-1', startedAt: t0, seen: true } },
    },
  });
  const mounted = await mountWorker(worker, { host });
  try {
    let view = await mounted.request('plans.view');
    assert.equal(view.state, 'ready');
    assert.equal(view.state === 'ready' ? view.runs[plan]?.state : null, 'working');

    agents = [];
    view = await mounted.request('plans.view');
    assert.equal(view.state, 'ready');
    assert.equal(view.state === 'ready' ? view.runs[plan]?.state : null, 'working');
    await assert.rejects(
      mounted.request('plans.launch', { workspaceId: 'w1', path: plan, agent: 'claude' }),
      (error: unknown) => {
        assert.equal((error as { code?: string }).code, 'conflict');
        return true;
      },
    );
    assert.equal(host.calls.filter((call) => call.method === 'agent.launch').length, 0);

    t.mock.timers.tick(6_000);
    await flush();
    agents = [agentRow('term-1', 'working', t0)];
    view = await mounted.request('plans.view');
    assert.equal(view.state === 'ready' ? view.runs[plan]?.state : null, 'working');

    t.mock.timers.tick(3_000);
    await flush();
    agents = [];
    view = await mounted.request('plans.view');
    assert.equal(view.state === 'ready' ? view.runs[plan]?.state : null, 'working');

    t.mock.timers.tick(2_000);
    await flush();
    view = await mounted.request('plans.view');
    assert.equal(view.state === 'ready' ? view.runs[plan]?.state : null, 'working');
  } finally {
    await mounted.deactivate();
  }
});

testWithContext('an active agent event clears the missing time', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const root = tempRepo();
  const plan = alphaPlan(root);
  const t0 = Date.now();
  let agents = [agentRow('term-1', 'working', t0)];
  const host = mockHost({
    results: {
      ...readyResults(root),
      'agents.list': () => ({ agents }),
    },
    storage: {
      runs: { [plan]: { agent: 'claude', workspaceId: 'w1', terminalId: 'term-1', startedAt: t0, seen: true } },
    },
  });
  const mounted = await mountWorker(worker, { host });
  try {
    let view = await mounted.request('plans.view');
    assert.equal(view.state === 'ready' ? view.runs[plan]?.state : null, 'working');
    agents = [];
    view = await mounted.request('plans.view');
    assert.equal(view.state === 'ready' ? view.runs[plan]?.state : null, 'working');

    t.mock.timers.tick(9_000);
    await flush();
    await mounted.emit('agent.status.changed', {
      workspaceId: 'w1',
      paneKey: 'pane-1',
      terminalId: 'term-1',
      state: 'working',
      receivedAt: Date.now(),
    });
    t.mock.timers.tick(2_000);
    await flush();
    view = await mounted.request('plans.view');
    assert.equal(view.state === 'ready' ? view.runs[plan]?.state : null, 'working');
  } finally {
    await mounted.deactivate();
  }
});

testWithContext('an unchanged missing run does not rewrite stored runs', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const root = tempRepo();
  const plan = alphaPlan(root);
  const t0 = Date.now();
  let agents = [agentRow('term-1', 'working', t0)];
  const host = mockHost({
    results: {
      ...readyResults(root),
      'agents.list': () => ({ agents }),
    },
    storage: {
      runs: { [plan]: { agent: 'claude', workspaceId: 'w1', terminalId: 'term-1', startedAt: t0, seen: true } },
    },
  });
  const mounted = await mountWorker(worker, { host });
  try {
    await mounted.request('plans.view');
    agents = [];
    await mounted.request('plans.view');
    const stored = host.data().storage.runs;
    t.mock.timers.tick(1_000);
    await flush();
    await mounted.request('plans.view');
    assert.equal(host.data().storage.runs, stored);
  } finally {
    await mounted.deactivate();
  }
});

testWithContext('a run missing for more than 10 s refreshes the panel, drops, and can launch again', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const root = emptyRepo();
  const plan = alphaPlan(root);
  const t0 = Date.now();
  let agents = [agentRow('term-1', 'working', t0)];
  const host = mockHost({
    results: {
      ...readyResults(root),
      'agents.list': () => ({ agents }),
      'agent.launch': { terminalId: 'term-2' },
    },
    storage: {
      runs: { [plan]: { agent: 'claude', workspaceId: 'w1', terminalId: 'term-1', startedAt: t0, seen: true } },
    },
  });
  const mounted = await mountWorker(worker, { host });
  try {
    let view = await mounted.request('plans.view');
    assert.equal(view.state === 'ready' ? view.runs[plan]?.state : null, 'working');
    agents = [];
    view = await mounted.request('plans.view');
    assert.equal(view.state === 'ready' ? view.runs[plan]?.state : null, 'working');

    const initial = mounted.posts.length;
    t.mock.timers.tick(10_000);
    await flush();
    assert.equal(mounted.posts.length, initial);
    t.mock.timers.tick(1);
    await flush();
    assert.equal(mounted.posts.length, initial + 1);
    assert.deepEqual(mounted.posts.at(-1), { event: 'plans.changed', payload: {} });

    view = await mounted.request('plans.view');
    assert.equal(view.state, 'ready');
    assert.equal(view.state === 'ready' ? view.runs[plan] : null, undefined);
    const runs = host.data().storage.runs as Record<string, unknown>;
    assert.equal(plan in runs, false);

    writeAlphaPlan(root);
    const launched = await mounted.request('plans.launch', { workspaceId: 'w1', path: plan, agent: 'claude' });
    assert.equal(launched.terminalId, 'term-2');
  } finally {
    await mounted.deactivate();
  }
});

testWithContext('a run last shown as idle drops at once when its terminal disappears', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const root = tempRepo();
  const plan = alphaPlan(root);
  const t0 = Date.now();
  let agents = [agentRow('term-1', 'done', t0 - 11_000)];
  const host = mockHost({
    results: {
      ...readyResults(root),
      'agents.list': () => ({ agents }),
    },
    storage: {
      runs: {
        [plan]: { agent: 'claude', workspaceId: 'w1', terminalId: 'term-1', startedAt: t0 - 11_000, seen: true },
      },
    },
  });
  const mounted = await mountWorker(worker, { host });
  try {
    let view = await mounted.request('plans.view');
    assert.equal(view.state === 'ready' ? view.runs[plan]?.state : null, 'idle');
    agents = [];
    view = await mounted.request('plans.view');
    assert.equal(view.state, 'ready');
    assert.equal(view.state === 'ready' ? view.runs[plan] : null, undefined);
    const runs = host.data().storage.runs as Record<string, unknown>;
    assert.equal(plan in runs, false);
  } finally {
    await mounted.deactivate();
  }
});

testWithContext('an idle run that gets active work is kept when its terminal goes missing', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const root = tempRepo();
  const plan = alphaPlan(root);
  const t0 = Date.now();
  let agents = [agentRow('term-1', 'done', t0 - 11_000)];
  const host = mockHost({
    results: {
      ...readyResults(root),
      'agents.list': () => ({ agents }),
      'agent.launch': { terminalId: 'term-2' },
    },
    storage: {
      runs: {
        [plan]: { agent: 'claude', workspaceId: 'w1', terminalId: 'term-1', startedAt: t0 - 11_000, seen: true },
      },
    },
  });
  const mounted = await mountWorker(worker, { host });
  try {
    let view = await mounted.request('plans.view');
    assert.equal(view.state === 'ready' ? view.runs[plan]?.state : null, 'idle');

    agents = [];
    await mounted.emit('agent.status.changed', {
      workspaceId: 'w1',
      paneKey: 'pane-1',
      terminalId: 'term-1',
      state: 'working',
      receivedAt: 1,
    });
    await assert.rejects(
      mounted.request('plans.launch', { workspaceId: 'w1', path: plan, agent: 'claude' }),
      (error: unknown) => {
        assert.equal((error as { code?: string }).code, 'conflict');
        return true;
      },
    );
    assert.equal(host.calls.filter((call) => call.method === 'agent.launch').length, 0);
    view = await mounted.request('plans.view');
    assert.equal(view.state, 'ready');
    assert.equal(view.state === 'ready' ? view.runs[plan]?.state : null, 'working');
  } finally {
    await mounted.deactivate();
  }
});

testWithContext('a run last shown as needs-you keeps that label while its terminal is missing', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const root = tempRepo();
  const plan = alphaPlan(root);
  const t0 = Date.now();
  let agents = [agentRow('term-1', 'blocked', t0)];
  const host = mockHost({
    results: {
      ...readyResults(root),
      'agents.list': () => ({ agents }),
    },
    storage: {
      runs: { [plan]: { agent: 'claude', workspaceId: 'w1', terminalId: 'term-1', startedAt: t0, seen: true } },
    },
  });
  const mounted = await mountWorker(worker, { host });
  try {
    let view = await mounted.request('plans.view');
    assert.equal(view.state === 'ready' ? view.runs[plan]?.state : null, 'needs-you');
    agents = [];
    t.mock.timers.tick(5_000);
    await flush();
    view = await mounted.request('plans.view');
    assert.equal(view.state === 'ready' ? view.runs[plan]?.state : null, 'needs-you');
    const runs = host.data().storage.runs as Record<string, unknown>;
    assert.ok(plan in runs);
  } finally {
    await mounted.deactivate();
  }
});

testWithContext('a stored run saved without the new fields still loads', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const root = tempRepo();
  const plan = alphaPlan(root);
  const t0 = Date.now();
  const host = mockHost({
    results: {
      ...readyResults(root),
      'agents.list': { agents: [] },
    },
    storage: {
      runs: { [plan]: { agent: 'claude', workspaceId: 'w1', terminalId: 'term-1', startedAt: t0, seen: true } },
    },
  });
  const mounted = await mountWorker(worker, { host });
  try {
    const view = await mounted.request('plans.view');
    assert.equal(view.state, 'ready');
    assert.equal(view.state === 'ready' ? view.runs[plan]?.state : null, 'working');
  } finally {
    await mounted.deactivate();
  }
});

testWithContext('a stored run with invalid optional fields still loads', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const root = tempRepo();
  const plan = alphaPlan(root);
  const now = Date.now();
  const host = mockHost({
    results: {
      ...readyResults(root),
      'agents.list': { agents: [] },
    },
    storage: {
      runs: {
        [plan]: {
          agent: 'claude',
          workspaceId: 'w1',
          terminalId: 'term-1',
          startedAt: now,
          seen: true,
          lastState: 'confused',
          missingSince: 'yesterday',
        },
      },
    },
  });
  const mounted = await mountWorker(worker, { host });
  try {
    const view = await mounted.request('plans.view');
    assert.equal(view.state, 'ready');
    assert.equal(view.state === 'ready' ? view.runs[plan]?.state : null, 'working');
  } finally {
    await mounted.deactivate();
  }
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
