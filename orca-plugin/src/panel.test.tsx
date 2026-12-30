import { test, type TestContext } from 'node:test';
import { assert, hostError, mockHost, mount, type MockHost, type TestPanel } from 'orca/testing';
import type { DocBody, DocSummary, Run, View } from './model';
import * as panel from './panel';

const WORKSPACE = { id: 'w1', name: 'Repo', branch: 'main' };

function summary(over: Partial<DocSummary> & Pick<DocSummary, 'kind' | 'name' | 'title' | 'status'>): DocSummary {
  return {
    path: `/repo/docs/superpowers/${over.kind === 'plan' ? 'plans' : 'specs'}/${over.name}`,
    body: '',
    steps: { done: 0, total: 0 },
    ...over,
  };
}

function ready(
  docs: DocSummary[],
  runs: Record<string, Run> = {},
  workspace = WORKSPACE,
): Extract<View, { state: 'ready' }> {
  return { state: 'ready', workspace, docs, runs };
}

const alphaPlan = summary({
  kind: 'plan',
  name: 'alpha.md',
  title: 'Alpha Plan',
  status: 'in-progress',
  steps: { done: 1, total: 3 },
});

const alphaSpec = summary({
  kind: 'spec',
  name: 'alpha-design.md',
  title: 'Alpha Spec',
  status: 'in-progress',
  plans: ['alpha.md'],
});

const betaSpec = summary({ kind: 'spec', name: 'beta.md', title: 'Beta Spec', status: 'todo' });

const doneSpec = summary({ kind: 'spec', name: 'finished.md', title: 'Finished Spec', status: 'done' });

const alphaDone = summary({ kind: 'spec', name: 'alpha-done.md', title: 'Alpha Done', status: 'done' });

async function flush(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (reason?: unknown) => void } {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const unmounted = new WeakSet<TestPanel>();

async function unmount(view: TestPanel): Promise<void> {
  if (unmounted.has(view)) return;
  unmounted.add(view);
  await view.unmount();
}

async function mounted(t: TestContext, host: MockHost): Promise<TestPanel> {
  const view = await mount(panel, { host });
  t.after(() => unmount(view));
  return view;
}

async function finish(view: TestPanel): Promise<void> {
  assert.deepEqual(view.errors, []);
  assert.deepEqual(view.refusals, []);
  await unmount(view);
}

test('names the panel SPView and shows a workspace named after its branch once', async (t) => {
  const workspace = { id: 'w1', name: 'orca-plugin', branch: 'orca-plugin' };
  const host = mockHost({ requests: { 'plans.view': () => ready([alphaPlan], {}, workspace) } });
  const view = await mounted(t, host);
  await flush();
  assert.ok(view.find({ text: 'SPView' }));
  assert.ok(view.find({ text: 'orca-plugin' }));
  assert.equal(view.find({ text: 'orca-plugin (orca-plugin)' }), null);
});

test('lists sections as Todo, In Progress, Done, No Status', async (t) => {
  const noStatus = summary({ kind: 'spec', name: 'notes.md', title: 'Notes', status: 'unknown' });
  const host = mockHost({ requests: { 'plans.view': () => ready([alphaPlan, betaSpec, noStatus, doneSpec]) } });
  const view = await mounted(t, host);
  await view.settled();
  assert.deepEqual(
    view.findAll({ type: 'Collapsible' }).map((section) => section.props.title),
    ['Todo', 'In Progress', 'Done', 'No Status'],
  );
  await finish(view);
});

test('groups documents and folds Done', async (t) => {
  const host = mockHost({
    requests: {
      'plans.view': () => ready([alphaPlan, doneSpec]),
    },
  });
  const view = await mounted(t, host);
  await view.settled();

  assert.ok(view.find({ label: 'In Progress' }));
  assert.ok(view.find({ type: 'ListItem', label: 'Alpha Plan' }));
  assert.ok(view.find({ text: /1\/3 steps/ }));
  assert.equal(view.find({ type: 'ListItem', label: 'Finished Spec' }), null);

  await view.toggle({ type: 'Collapsible', label: 'Done' });
  assert.ok(view.find({ type: 'ListItem', label: 'Finished Spec' }));
  await finish(view);
});

test('filters by title and filename', async (t) => {
  const host = mockHost({
    requests: {
      'plans.view': () => ready([alphaPlan, betaSpec]),
    },
  });
  const view = await mounted(t, host);
  await view.settled();

  await view.type({ label: 'Filter' }, 'beta', { replace: true });
  assert.equal(view.find({ text: /Alpha Plan/ }), null);
  assert.ok(view.find({ text: /Beta Spec/ }));

  await view.type({ label: 'Filter' }, 'alpha.md', { replace: true });
  assert.ok(view.find({ text: /Alpha Plan/ }));
  assert.equal(view.find({ text: /Beta Spec/ }), null);

  await view.type({ label: 'Filter' }, 'nothing here', { replace: true });
  assert.ok(view.find({ text: 'No plans or specs match this filter.' }));
  await finish(view);
});

test('shows a document and switches between spec and plan', async (t) => {
  const host = mockHost({
    requests: {
      'plans.view': () => ready([alphaSpec, alphaPlan]),
      'plans.body': ({ path }) => ({
        text: path === alphaSpec.path ? '# Alpha Spec\n\nSpec body words' : '# Alpha Plan\n\nPlan body words',
        truncated: false,
      }),
    },
  });
  const view = await mounted(t, host);
  await view.settled();

  await view.press({ label: 'Alpha Spec' });
  assert.ok(view.find({ text: /Spec body words/ }));
  assert.ok(view.find({ text: 'All plans' }));
  assert.ok(view.find({ text: 'Open in editor' }));
  assert.ok(view.find({ label: 'Documents' }));

  await view.select({ label: 'Documents' }, alphaPlan.path);
  assert.ok(view.find({ text: /Plan body words/ }));
  assert.equal(view.find({ text: /Spec body words/ }), null);
  await finish(view);
});

test('executes only after confirmation', async (t) => {
  const launches: unknown[] = [];
  const host = mockHost({
    requests: {
      'plans.view': () => ready([alphaPlan]),
      'plans.body': () => ({ text: '# Alpha Plan\n\nStep one', truncated: false }),
      'plans.prompt': ({ path }) => ({ prompt: `Implement the plan at ${path}`, agent: 'claude' }),
      'plans.launch': (input) => {
        launches.push(input);
        return { terminalId: 'term-1' };
      },
    },
  });
  const view = await mounted(t, host);
  await view.settled();

  await view.press({ label: 'Alpha Plan' });
  await view.press({ text: 'Execute plan' });
  await view.settled();
  assert.equal(launches.length, 0);
  assert.ok(view.find({ text: 'Execute this plan?' }));
  assert.ok(view.find({ text: /Implement the plan at/ }));
  assert.ok(view.find({ text: /Repo/ }));

  await view.select({ label: 'Agent' }, 'opencode');
  await view.press({ text: 'Start OpenCode' });
  await view.settled();
  assert.equal(launches.length, 1);
  assert.deepEqual(launches[0], { workspaceId: 'w1', path: alphaPlan.path, agent: 'opencode' });
  assert.ok(view.find({ text: 'OpenCode started' }));
  await finish(view);
});

test('shows the not-started message', async (t) => {
  let launched = false;
  const host = mockHost({
    requests: {
      'plans.view': () =>
        ready(
          [alphaPlan],
          launched ? { [alphaPlan.path]: { agent: 'claude', state: 'not-started', terminalId: 't1' } } : {},
        ),
      'plans.body': () => ({ text: '# Alpha Plan\n\nStep one', truncated: false }),
      'plans.prompt': () => ({ prompt: 'the prompt', agent: 'claude' }),
      'plans.launch': () => {
        launched = true;
        return { terminalId: 't1' };
      },
    },
  });
  const view = await mounted(t, host);
  await view.settled();

  await view.press({ label: 'Alpha Plan' });
  await view.press({ text: 'Execute plan' });
  await view.settled();
  await view.press({ text: 'Start Claude' });
  await view.settled();
  assert.ok(view.find({ text: 'Claude has not started. Check its terminal.' }));
  assert.ok(view.find({ text: 'Show terminal' }));
  assert.ok(view.find({ text: 'Back to the document' }));
  await finish(view);
});

test('ignores a second Start press', async (t) => {
  let resolveLaunch!: (value: { terminalId: string }) => void;
  let launches = 0;
  const host = mockHost({
    requests: {
      'plans.view': () => ready([alphaPlan]),
      'plans.body': () => ({ text: '# Alpha Plan\n\nStep one', truncated: false }),
      'plans.prompt': () => ({ prompt: 'the prompt', agent: 'claude' }),
      'plans.launch': () => {
        launches++;
        return new Promise<{ terminalId: string }>((resolve) => {
          resolveLaunch = resolve;
        });
      },
    },
  });
  const view = await mounted(t, host);
  await view.settled();

  await view.press({ label: 'Alpha Plan' });
  await view.press({ text: 'Execute plan' });
  await view.settled();
  const pressing = view.press({ text: 'Start Claude' });
  await flush();
  assert.equal(launches, 1);
  const start = view.find({ text: 'Start Claude' });
  assert.ok(start);
  assert.equal(start.disabled, true);
  const second = view.press({ text: 'Start Claude' }).catch(() => undefined);
  await flush();
  assert.equal(launches, 1);

  resolveLaunch({ terminalId: 't1' });
  await pressing;
  await second;
  await view.settled();
  await finish(view);
});

test('keeps the confirmation open when a launch fails', async (t) => {
  let launches = 0;
  const host = mockHost({
    requests: {
      'plans.view': () => ready([alphaPlan]),
      'plans.body': () => ({ text: '# Alpha Plan\n\nStep one', truncated: false }),
      'plans.prompt': () => ({ prompt: 'the prompt', agent: 'claude' }),
      'plans.launch': () => {
        launches++;
        throw hostError('action_failed', 'agent not installed');
      },
    },
  });
  const view = await mounted(t, host);
  await view.settled();

  await view.press({ label: 'Alpha Plan' });
  await view.press({ text: 'Execute plan' });
  await view.settled();
  await view.press({ text: 'Start Claude' });
  await view.settled();
  assert.equal(launches, 1);
  assert.ok(view.find({ text: 'Execute this plan?' }));
  assert.ok(view.find({ text: /agent not installed/ }));
  const start = view.find({ text: 'Start Claude' });
  assert.ok(start);
  assert.equal(start.disabled, false);
  await finish(view);
});

test('closes the confirmation when the workspace changes', async (t) => {
  let views = 0;
  let launches = 0;
  const host = mockHost({
    requests: {
      'plans.view': () => {
        views++;
        return views === 1
          ? ready([alphaPlan])
          : ready([alphaPlan], {}, { id: 'w2', name: 'Other Repo', branch: 'dev' });
      },
      'plans.body': () => ({ text: '# Alpha Plan\n\nStep one', truncated: false }),
      'plans.prompt': () => ({ prompt: 'the prompt', agent: 'claude' }),
      'plans.launch': () => {
        launches++;
        return { terminalId: 't1' };
      },
    },
  });
  const view = await mounted(t, host);
  await view.settled();

  await view.press({ label: 'Alpha Plan' });
  await view.press({ text: 'Execute plan' });
  await view.settled();
  assert.ok(view.find({ text: 'Execute this plan?' }));

  await view.post('plans.changed', {});
  await flush();
  await view.settled();
  assert.equal(view.find({ text: 'Execute this plan?' }), null);
  assert.equal(view.find({ text: 'Start Claude' }), null);
  assert.ok(view.find({ text: 'Other Repo (dev)' }));
  assert.equal(launches, 0);
  await finish(view);
});

test('ignores late answers', async (t) => {
  const pendingViews: Array<(view: View) => void> = [];
  const pendingBodies: Array<{ path: string; resolve: (body: DocBody) => void }> = [];
  let defer = false;
  const host = mockHost({
    requests: {
      'plans.view': () => {
        if (!defer) return ready([alphaPlan], {}, { id: 'initial', name: 'Initial Repo', branch: 'main' });
        return new Promise<View>((resolve) => pendingViews.push(resolve));
      },
      'plans.body': ({ path }) => new Promise<DocBody>((resolve) => pendingBodies.push({ path, resolve })),
    },
  });
  const view = await mounted(t, host);
  await view.settled();
  assert.ok(view.find({ text: 'Initial Repo (main)' }));

  defer = true;
  const first = view.post('plans.changed', {});
  await flush();
  assert.equal(pendingViews.length, 1);
  const second = view.post('plans.changed', {});
  await flush();
  assert.equal(pendingViews.length, 2);

  const oldView = ready([alphaPlan], {}, { id: 'old', name: 'Old Repo', branch: 'old' });
  const newView = ready([alphaSpec, alphaPlan], {}, { id: 'new', name: 'New Repo', branch: 'new' });
  pendingViews[1](newView);
  pendingViews[0](oldView);
  await Promise.all([first, second]);
  await view.settled();
  assert.ok(view.find({ text: 'New Repo (new)' }));
  assert.equal(view.find({ text: 'Old Repo (old)' }), null);

  const opening = view.press({ label: 'Alpha Spec' });
  await flush();
  assert.equal(pendingBodies.length, 1);
  assert.equal(pendingBodies[0].path, alphaSpec.path);

  const switching = view.select({ label: 'Documents' }, alphaPlan.path);
  await flush();
  assert.equal(pendingBodies.length, 2);
  assert.equal(pendingBodies[1].path, alphaPlan.path);

  pendingBodies[1].resolve({ text: '# Alpha Plan\n\nPlan body words', truncated: false });
  pendingBodies[0].resolve({ text: '# Alpha Spec\n\nSpec body words', truncated: false });
  await opening;
  await switching;
  await view.settled();
  assert.ok(view.find({ text: /Plan body words/ }));
  assert.equal(view.find({ text: /Spec body words/ }), null);
  await finish(view);
});

test('shows Execute plan again when a run becomes idle on plans.changed', async (t) => {
  let runs: Record<string, Run> = {
    [alphaPlan.path]: { agent: 'claude', state: 'working', terminalId: 'term-1' },
  };
  const host = mockHost({
    requests: {
      'plans.view': () => ready([alphaPlan], runs),
      'plans.body': () => ({ text: '# Alpha Plan\n\nStep one', truncated: false }),
    },
  });
  const view = await mounted(t, host);
  await view.settled();

  await view.press({ label: 'Alpha Plan' });
  assert.ok(view.find({ text: 'Show terminal' }));
  assert.equal(view.find({ text: 'Execute plan' }), null);

  runs = {};
  await view.post('plans.changed', {});
  await view.settled();
  assert.ok(view.find({ text: 'Execute plan' }));
  assert.equal(view.find({ text: 'Show terminal' }), null);
  await finish(view);
});

test('keeps the open document text when a background refresh fails', async (t) => {
  let bodyCalls = 0;
  const host = mockHost({
    requests: {
      'plans.view': () => ready([alphaPlan, betaSpec]),
      'plans.body': ({ path }) => {
        if (path === alphaPlan.path) {
          bodyCalls++;
          if (bodyCalls === 1) return { text: '# Alpha Plan\n\nAlpha body words', truncated: false };
          throw hostError('action_failed', 'body refresh failed');
        }
        throw hostError('action_failed', 'body load failed');
      },
    },
  });
  const view = await mounted(t, host);
  await view.settled();
  await view.press({ label: 'Alpha Plan' });
  assert.ok(view.find({ text: /Alpha body words/ }));

  await view.post('plans.changed', {});
  await view.settled();
  assert.ok(view.find({ text: /Alpha body words/ }));
  assert.equal(view.find({ text: /body refresh failed/ }), null);
  assert.equal(view.find({ text: 'Try again' }), null);

  await view.press({ text: 'All plans' });
  await view.press({ label: 'Beta Spec' });
  assert.ok(view.find({ text: /body load failed/ }));
  assert.ok(view.find({ text: 'Try again' }));
  await finish(view);
});

test('shows every section open while filtering without changing remembered folds', async (t) => {
  const zebra = summary({ kind: 'spec', name: 'zebra.md', title: 'Zebra Spec', status: 'done' });
  const host = mockHost({
    requests: {
      'plans.view': () => ready([alphaPlan, zebra]),
    },
  });
  const view = await mounted(t, host);
  await view.settled();
  assert.equal(view.find({ type: 'ListItem', label: 'Zebra Spec' }), null);

  await view.type({ label: 'Filter' }, 'zebra', { replace: true });
  assert.ok(view.find({ type: 'ListItem', label: 'Zebra Spec' }));
  assert.equal(view.find({ type: 'ListItem', label: 'Alpha Plan' }), null);

  await view.toggle({ type: 'Collapsible', label: 'Done' });
  assert.ok(view.find({ type: 'ListItem', label: 'Zebra Spec' }));

  await view.type({ label: 'Filter' }, '', { replace: true });
  assert.equal(view.find({ type: 'ListItem', label: 'Zebra Spec' }), null);
  await finish(view);
});

test('names the launched agent in the Started view while the view is stale', async (t) => {
  const stale: Record<string, Run> = {
    [alphaPlan.path]: { agent: 'claude', state: 'idle', terminalId: 'term-old' },
  };
  const launches: unknown[] = [];
  const host = mockHost({
    requests: {
      'plans.view': () => ready([alphaPlan], stale),
      'plans.body': () => ({ text: '# Alpha Plan\n\nStep one', truncated: false }),
      'plans.prompt': () => ({ prompt: 'the prompt', agent: 'claude' }),
      'plans.launch': (input) => {
        launches.push(input);
        return { terminalId: 'term-new' };
      },
    },
  });
  const view = await mounted(t, host);
  await view.settled();

  await view.press({ label: 'Alpha Plan' });
  await view.press({ text: 'Execute plan' });
  await view.settled();
  await view.select({ label: 'Agent' }, 'codex');
  await view.press({ text: 'Start Codex' });
  await view.settled();
  assert.equal(launches.length, 1);
  assert.ok(view.find({ text: 'Codex started' }));
  assert.equal(view.find({ text: 'Claude started' }), null);
  await finish(view);
});

async function openSecondWorkspaceConfirm(
  t: TestContext,
  launch: Promise<{ terminalId: string }>,
): Promise<{ view: TestPanel; pending: Promise<unknown>[] }> {
  let workspace = WORKSPACE;
  const host = mockHost({
    requests: {
      'plans.view': () =>
        workspace.id === 'w1' ? ready([alphaPlan], {}, workspace) : ready([betaSpec], {}, workspace),
      'plans.body': ({ path }) => ({
        text: path === alphaPlan.path ? '# Alpha Plan\n\nStep one' : '# Beta Spec\n\nBeta body',
        truncated: false,
      }),
      'plans.prompt': ({ path }) => ({ prompt: `prompt ${path}`, agent: 'claude' }),
      'plans.launch': () => launch,
    },
  });
  const view = await mounted(t, host);
  await view.settled();
  await view.press({ label: 'Alpha Plan' });
  await view.press({ text: 'Execute plan' });
  await view.settled();
  const pending: Promise<unknown>[] = [view.press({ text: 'Start Claude' })];
  await flush();

  workspace = { id: 'w2', name: 'Other Repo', branch: 'dev' };
  pending.push(view.post('plans.changed', {}));
  await flush();
  await flush();
  assert.ok(view.find({ text: 'Other Repo (dev)' }));
  pending.push(view.press({ label: 'Beta Spec' }));
  await flush();
  pending.push(view.press({ text: 'Create plan' }));
  for (let i = 0; i < 5; i++) await flush();
  assert.ok(view.find({ text: 'Create a plan from this spec?' }));
  return { view, pending };
}

test('ignores a launch error from a confirmation no longer on screen', async (t) => {
  const launch = deferred<{ terminalId: string }>();
  const { view, pending } = await openSecondWorkspaceConfirm(t, launch.promise);

  launch.reject(hostError('action_failed', 'w1 launch failed'));
  await Promise.allSettled(pending);
  await view.settled();
  assert.ok(view.find({ text: 'Create a plan from this spec?' }));
  assert.equal(view.find({ text: /w1 launch failed/ }), null);
  const start = view.find({ text: 'Start Claude' });
  assert.ok(start);
  assert.equal(start.disabled, false);
  await finish(view);
});

test('ignores a launch success from a confirmation no longer on screen', async (t) => {
  const launch = deferred<{ terminalId: string }>();
  const { view, pending } = await openSecondWorkspaceConfirm(t, launch.promise);

  launch.resolve({ terminalId: 'term-w1' });
  await Promise.allSettled(pending);
  await view.settled();
  assert.ok(view.find({ text: 'Create a plan from this spec?' }));
  assert.equal(view.find({ text: 'Claude started' }), null);
  assert.equal(view.find({ text: 'Show terminal' }), null);
  const start = view.find({ text: 'Start Claude' });
  assert.ok(start);
  assert.equal(start.disabled, false);
  await finish(view);
});

test('does not mark a new confirmation busy because of an older launch', async (t) => {
  const launch = deferred<{ terminalId: string }>();
  const { view, pending } = await openSecondWorkspaceConfirm(t, launch.promise);

  const start = view.find({ text: 'Start Claude' });
  assert.ok(start);
  assert.equal(start.disabled, false);
  launch.resolve({ terminalId: 'term-w1' });
  await Promise.allSettled(pending);
  await finish(view);
});

test('shows action errors only on the screen and document that asked', async (t) => {
  {
    const open = deferred<{ ok: true }>();
    let openCalls = 0;
    const host = mockHost({
      requests: {
        'plans.view': () => ready([alphaPlan, betaSpec]),
        'plans.body': ({ path }) => ({
          text: path === alphaPlan.path ? '# Alpha Plan\n\nAlpha body' : '# Beta Spec\n\nBeta body',
          truncated: false,
        }),
        'plans.open': () => {
          openCalls++;
          return open.promise;
        },
      },
    });
    const view = await mounted(t, host);
    await view.settled();
    await view.press({ label: 'Alpha Plan' });
    const pressing = view.press({ text: 'Open in editor' });
    await flush();
    assert.equal(openCalls, 1);
    const leaving = view.press({ text: 'All plans' });
    await flush();
    const opening = view.press({ label: 'Beta Spec' });
    await flush();
    assert.ok(view.find({ text: /Beta body/ }));

    open.reject(hostError('action_failed', 'editor late error'));
    await Promise.allSettled([pressing, leaving, opening]);
    await view.settled();
    assert.ok(view.find({ text: /Beta body/ }));
    assert.equal(view.find({ text: /editor late error/ }), null);
    await finish(view);
  }
  {
    const terminal = deferred<{ ok: true }>();
    let terminalCalls = 0;
    const runs: Record<string, Run> = {
      [alphaPlan.path]: { agent: 'claude', state: 'working', terminalId: 'term-1' },
    };
    const host = mockHost({
      requests: {
        'plans.view': () => ready([alphaPlan, betaSpec], runs),
        'plans.body': ({ path }) => ({
          text: path === alphaPlan.path ? '# Alpha Plan\n\nAlpha body' : '# Beta Spec\n\nBeta body',
          truncated: false,
        }),
        'plans.terminal': () => {
          terminalCalls++;
          return terminal.promise;
        },
      },
    });
    const view = await mounted(t, host);
    await view.settled();
    await view.press({ label: 'Alpha Plan' });
    const pressing = view.press({ text: 'Show terminal' });
    await flush();
    assert.equal(terminalCalls, 1);
    const leaving = view.press({ text: 'All plans' });
    await flush();
    const opening = view.press({ label: 'Beta Spec' });
    await flush();
    assert.ok(view.find({ text: /Beta body/ }));

    terminal.reject(hostError('action_failed', 'terminal late error'));
    await Promise.allSettled([pressing, leaving, opening]);
    await view.settled();
    assert.ok(view.find({ text: /Beta body/ }));
    assert.equal(view.find({ text: /terminal late error/ }), null);
    await finish(view);
  }
});

test('shows the most important run label for a group with several active runs', async (t) => {
  const zetaPlan = summary({ kind: 'plan', name: 'zeta.md', title: 'Zeta Plan', status: 'in-progress' });
  const runsSpec = summary({
    kind: 'spec',
    name: 'runs-design.md',
    title: 'Runs Spec',
    status: 'in-progress',
    plans: ['zeta.md', 'alpha.md'],
  });
  let runs: Record<string, Run> = {
    [zetaPlan.path]: { agent: 'claude', state: 'working', terminalId: 'term-1' },
    [alphaPlan.path]: { agent: 'claude', state: 'needs-you', terminalId: 'term-2' },
  };
  const host = mockHost({
    requests: {
      'plans.view': () => ready([runsSpec, alphaPlan, zetaPlan], runs),
    },
  });
  const view = await mounted(t, host);
  await view.settled();
  const text = () => view.find({ type: 'ListItem', label: 'Runs Spec' })?.text ?? '';
  assert.match(text(), /Needs you/);
  assert.equal(/Working/.test(text()), false);

  runs = {
    [zetaPlan.path]: { agent: 'claude', state: 'working', terminalId: 'term-1' },
    [alphaPlan.path]: { agent: 'claude', state: 'not-started', terminalId: 'term-2' },
  };
  await view.post('plans.changed', {});
  await view.settled();
  assert.match(text(), /Not started/);

  runs = {
    [zetaPlan.path]: { agent: 'claude', state: 'working', terminalId: 'term-1' },
    [alphaPlan.path]: { agent: 'claude', state: 'starting', terminalId: 'term-2' },
  };
  await view.post('plans.changed', {});
  await view.settled();
  assert.match(text(), /Starting/);

  runs = {
    [zetaPlan.path]: { agent: 'claude', state: 'working', terminalId: 'term-1' },
  };
  await view.post('plans.changed', {});
  await view.settled();
  assert.match(text(), /Working/);
  await finish(view);
});

test('shows every empty state', async (t) => {
  {
    const host = mockHost({ requests: { 'plans.view': () => ({ state: 'none' }) } });
    const view = await mounted(t, host);
    await view.settled();
    assert.ok(view.find({ text: 'Open a workspace to see its plans.' }));
    await finish(view);
  }
  {
    const host = mockHost({ requests: { 'plans.view': () => ready([]) } });
    const view = await mounted(t, host);
    await view.settled();
    assert.ok(view.find({ text: 'No plans or specs in docs/superpowers yet.' }));
    await finish(view);
  }
  {
    const host = mockHost({ requests: { 'plans.view': () => ({ state: 'remote', name: 'Remote' }) } });
    const view = await mounted(t, host);
    await view.settled();
    assert.ok(view.find({ text: 'Remote workspaces are not supported yet.' }));
    await finish(view);
  }
  {
    const host = mockHost({ requests: { 'plans.view': () => ready([alphaPlan]) } });
    const view = await mounted(t, host);
    await view.settled();
    await view.type({ label: 'Filter' }, 'no such plan', { replace: true });
    assert.ok(view.find({ text: 'No plans or specs match this filter.' }));
    await finish(view);
  }
  {
    const host = mockHost({
      requests: {
        'plans.view': () => ready([alphaPlan]),
        'plans.body': () => ({ text: '# Alpha Plan\n\nCut here', truncated: true }),
      },
    });
    const view = await mounted(t, host);
    await view.settled();
    await view.press({ label: 'Alpha Plan' });
    assert.ok(
      view.find({ text: 'This document is too long to show in full. Open it in the editor to read the rest.' }),
    );
    await finish(view);
  }
  {
    let fail = true;
    const host = mockHost({
      requests: {
        'plans.view': () => {
          if (fail) throw hostError('action_failed', 'cannot read plans');
          return ready([alphaPlan]);
        },
      },
    });
    const view = await mounted(t, host);
    await view.settled();
    assert.ok(view.find({ text: /cannot read plans/ }));
    assert.ok(view.find({ text: 'Try again' }));
    fail = false;
    await view.press({ text: 'Try again' });
    assert.ok(view.find({ text: /Alpha Plan/ }));
    await finish(view);
  }
});

test('keeps polling plans.view every 60 seconds until unmounted', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  let requests = 0;
  const host = mockHost({
    requests: {
      'plans.view': (): View => {
        requests++;
        return { state: 'none' };
      },
    },
  });
  const view = await mounted(t, host);
  await flush();
  assert.equal(requests, 1);

  t.mock.timers.tick(60_000);
  await flush();
  assert.equal(requests, 2);

  t.mock.timers.tick(60_000);
  await flush();
  assert.equal(requests, 3);

  await unmount(view);
  t.mock.timers.tick(60_000);
  await flush();
  assert.equal(requests, 3);
  assert.deepEqual(view.errors, []);
  assert.deepEqual(view.refusals, []);
});

test('keeps polling after a rejected plans.view', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  let requests = 0;
  let fail = true;
  const host = mockHost({
    requests: {
      'plans.view': (): View => {
        requests++;
        if (fail) throw hostError('action_failed', 'worker unavailable');
        return { state: 'none' };
      },
    },
  });
  const view = await mounted(t, host);
  await flush();
  assert.equal(requests, 1);
  assert.deepEqual(view.errors, []);
  assert.deepEqual(view.refusals, []);

  fail = false;
  t.mock.timers.tick(60_000);
  await view.settled();
  assert.equal(requests, 2);
  assert.ok(view.find({ text: 'Open a workspace to see its plans.' }));
  await finish(view);
});

test('keeps a shown list when a refresh fails', async (t) => {
  let calls = 0;
  const host = mockHost({
    requests: {
      'plans.view': () => {
        calls++;
        if (calls === 1) return ready([alphaPlan]);
        throw hostError('action_failed', 'refresh failed');
      },
    },
  });
  const view = await mounted(t, host);
  await view.settled();
  assert.ok(view.find({ text: /Alpha Plan/ }));

  await view.post('plans.changed', {});
  await flush();
  await view.settled();
  assert.ok(view.find({ text: /Alpha Plan/ }));
  assert.equal(view.find({ text: /refresh failed/ }), null);
  await finish(view);
});

test('keeps search, folds, open document, chosen agent and confirmation across a refresh', async (t) => {
  const bodies: Record<string, string> = {
    [alphaSpec.path]: '# Alpha Spec\n\nSpec body words',
    [alphaPlan.path]: '# Alpha Plan\n\nPlan body words',
    [alphaDone.path]: '# Alpha Done\n\nDone body words',
  };
  let bodyCalls = 0;
  const host = mockHost({
    requests: {
      'plans.view': () => ready([alphaSpec, alphaPlan, alphaDone]),
      'plans.body': ({ path }) => {
        bodyCalls++;
        return { text: bodies[path] ?? '', truncated: false };
      },
      'plans.prompt': () => ({ prompt: 'the prompt', agent: 'claude' }),
    },
  });
  const view = await mounted(t, host);
  await view.settled();

  await view.toggle({ type: 'Collapsible', label: 'Done' });
  await view.type({ label: 'Filter' }, 'alpha', { replace: true });
  assert.ok(view.find({ type: 'ListItem', label: 'Alpha Done' }));

  await view.press({ label: 'Alpha Spec' });
  await view.select({ label: 'Documents' }, alphaPlan.path);
  assert.ok(view.find({ text: /Plan body words/ }));
  const callsBefore = bodyCalls;

  await view.press({ text: 'Execute plan' });
  await view.settled();
  await view.select({ label: 'Agent' }, 'opencode');
  assert.ok(view.find({ text: 'Start OpenCode' }));

  await view.post('plans.changed', {});
  await flush();
  await view.settled();
  assert.equal(bodyCalls, callsBefore + 1);
  assert.ok(view.find({ text: 'Execute this plan?' }));
  assert.ok(view.find({ text: 'Start OpenCode' }));

  await view.press({ text: 'Cancel' });
  assert.ok(view.find({ text: /Plan body words/ }));

  await view.press({ text: 'All plans' });
  assert.equal(view.valueOf({ label: 'Filter' }), 'alpha');
  assert.ok(view.find({ type: 'ListItem', label: 'Alpha Done' }));
  assert.ok(view.find({ type: 'ListItem', label: 'Alpha Spec' }));
  assert.equal(view.find({ text: /Beta/ }), null);
  await view.type({ label: 'Filter' }, '', { replace: true });
  assert.ok(view.find({ type: 'ListItem', label: 'Alpha Done' }));
  await finish(view);
});
