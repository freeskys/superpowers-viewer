import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  executePrompt,
  launchPrompt,
  groupCategory,
  groupDocs,
  linkSpecs,
  primaryAction,
  loadDocs,
  parseStatus,
  sortDocs,
  stepVisible,
  watchDocs,
  type Status,
} from '../src/docs.js';
import { wrap, fit } from '../src/tui.js';
import { makeRepo } from './fixture.js';

test('loadDocs reads plans and specs, skips non-Markdown, falls back to filename title', () => {
  const docs = loadDocs(makeRepo());
  assert.deepEqual(
    docs.map((d) => [d.kind, d.status, d.title]),
    [
      ['plan', 'in-progress', 'Alpha Plan'],
      ['plan', 'todo', 'Beta Plan'],
      ['spec', 'unknown', '2026-01-04-delta'],
      ['spec', 'done', 'Gamma Spec'],
    ],
  );
  assert.deepEqual(loadDocs('/definitely/not/here'), []);
});

test('parseStatus ignores status values it cannot classify', () => {
  assert.equal(parseStatus('**Status:** see below\n- [x] a'), 'done');
});

test('wrap styles fences, headings, quotes and checked tasks; fit handles zero width', () => {
  const lines = wrap('```\ncode\n```\n# H\n> q\n- [x] t\n\tplain', 80);
  assert.equal(new Set(lines.map((l) => l.style)).size, 4); // dim, head, gray, id
  assert.equal(lines.at(-1)!.text, '  plain');
  assert.equal(fit('abc', 0), '');
});

test('parseStatus reads explicit status lines', () => {
  assert.equal(parseStatus('> **Status: NOT IMPLEMENTED.** Backlog. Then implemented later.'), 'todo');
  assert.equal(parseStatus('**Status:** In progress'), 'in-progress');
  assert.equal(parseStatus('**Status:** Partially implemented'), 'in-progress');
  assert.equal(parseStatus('---\nstatus: done\n---\n# X'), 'done');
  assert.equal(parseStatus('> Status: Implemented. See PR.'), 'done');
  assert.equal(parseStatus('**Status:** Approved; implementation completed'), 'done');
  assert.equal(parseStatus('> **Status: Approved, in progress.**'), 'in-progress');
  assert.equal(parseStatus('**Status:** Approved\n- [x] a'), 'todo'); // approved design, nothing built yet
  assert.equal(parseStatus('> **Status: Accepted.**'), 'todo');
});

test('parseStatus maps the three rskills status lines', () => {
  assert.equal(parseStatus('# T\n\n> **Status: NOT IMPLEMENTED.**'), 'todo');
  assert.equal(parseStatus('# T\n\n> **Status: IN PROGRESS.**'), 'in-progress');
  assert.equal(parseStatus('# T\n\n> **Status: IMPLEMENTED.**'), 'done');
});

test('parseStatus falls back to checkboxes', () => {
  assert.equal(parseStatus('- [ ] a\n- [ ] b'), 'todo');
  assert.equal(parseStatus('- [x] a\n- [ ] b'), 'in-progress');
  assert.equal(parseStatus('- [x] a\n  - [X] b'), 'done');
  assert.equal(parseStatus('# Just a title'), 'unknown');
});

test('sortDocs puts unfinished first, done last, newest first in a group', () => {
  const d = (name: string, status: Status) => ({ name, status });
  const sorted = sortDocs([
    d('2026-01-01-a.md', 'done'),
    d('2026-01-01-b.md', 'todo'),
    d('2026-02-01-c.md', 'todo'),
    d('x.md', 'in-progress'),
  ]);
  assert.deepEqual(
    sorted.map((x) => x.name),
    ['x.md', '2026-02-01-c.md', '2026-01-01-b.md', '2026-01-01-a.md'],
  );
});

test('wrap and fit respect width', () => {
  const lines = wrap('hello wonderful world\n\n' + 'x'.repeat(12), 10);
  assert.deepEqual(
    lines.map((l) => l.text),
    ['hello', 'wonderful', 'world', '', 'xxxxxxxxxx', 'xx'],
  );
  assert.equal(fit('abcdef', 4), 'abc…');
  assert.equal(fit('ab', 4), 'ab  ');
});

test('stepVisible skips docs in collapsed groups and stays put at the ends', () => {
  const docs = (['in-progress', 'todo', 'todo', 'done'] as Status[]).map((status) => ({ status }));
  const none = new Set<Status>();
  const todo = new Set<Status>(['todo']);
  assert.equal(stepVisible(docs, 0, 1, none), 1);
  assert.equal(stepVisible(docs, 0, 1, todo), 3);
  assert.equal(stepVisible(docs, 3, -1, todo), 0);
  assert.equal(stepVisible(docs, 3, 1, none), 3);
  assert.equal(stepVisible(docs, 0, -1, none), 0);
  assert.equal(stepVisible(docs, 0, 1, new Set<Status>(['todo', 'done'])), 0);
  assert.equal(stepVisible(docs, -1, 1, none), 0);
});

test('executePrompt asks for the Status line and checkboxes that spview reads', () => {
  const plan = executePrompt({ kind: 'plan' }, 'docs/superpowers/plans/p.md', '/repo/docs/superpowers/plans/p.md');
  assert.match(plan, /superpowers:subagent-driven-development/);
  assert.match(plan, /watches \/repo\/docs\/superpowers\/plans\/p\.md/);
  assert.equal(parseStatus(plan.match(/`(> \*\*Status: IN PROGRESS\.\*\*)`/)![1]), 'in-progress');
  assert.equal(parseStatus(plan.match(/`(> \*\*Status: IMPLEMENTED\.\*\*)`/)![1]), 'done');
  const spec = executePrompt({ kind: 'spec' }, 'docs/superpowers/specs/s.md', '/x');
  assert.match(spec, /superpowers:writing-plans .*specs\/s\.md/);
  assert.equal(parseStatus(spec.match(/`(> \*\*Status: NOT IMPLEMENTED\.\*\*)`/)![1]), 'todo');
});

test('launchPrompt leaves the execution method to the user', () => {
  const p = launchPrompt({ kind: 'plan' }, 'docs/superpowers/plans/a b.md', '/r/docs/superpowers/plans/a b.md');
  assert.match(p, /^Implement the plan at docs\/superpowers\/plans\/a b\.md\./);
  assert.doesNotMatch(p, /superpowers:|ledger/);
  assert.ok(p.includes('/r/docs/superpowers/plans/a b.md'));
  for (const s of ['IN PROGRESS', 'IMPLEMENTED', '- [x]']) assert.ok(p.includes(s));
  const spec = [{ kind: 'spec' }, 's.md', '/r/s.md'] as const;
  assert.equal(launchPrompt(...spec), executePrompt(...spec));
});

test('linkSpecs: a spec with no status of its own takes it from the plans linked to it', () => {
  const doc = (kind: 'plan' | 'spec', name: string, body: string) => ({
    kind,
    name,
    body,
    status: parseStatus(body),
    plans: undefined as string[] | undefined,
    fromPlan: undefined as boolean | undefined,
  });
  const docs = linkSpecs([
    doc('spec', 'a-design.md', '# A\n\nNo status here.'),
    doc('plan', 'a.md', '# A plan\n\n**Spec:** [design](../specs/a-design.md)\n\n- [x] one\n- [ ] two'), // in progress, links the spec
    doc('spec', 'b-design.md', '# B\n\n> **Status: Approved.**\n\nPlan: `b.md`'), // links its plan; Approved is not progress
    doc('plan', 'b.md', '# B plan\n\n- [x] one'),
    doc('spec', 'c-design.md', '# C\n\n> **Status: NOT IMPLEMENTED.**\n\nsee a.md'), // explicit status wins
    doc('spec', 'd-design.md', '# D'), // no plan: stays No Status
    doc('spec', 'e-design.md', '# E\n\nsee xa.md and a.mdx'), // partial filenames are not links
    doc('spec', 'f-design.md', 'plans: a.md, b.md'), // in progress + done
  ]);
  const by = Object.fromEntries(docs.map((d) => [d.name, [d.status, d.fromPlan && d.plans?.join(',')]]));
  assert.deepEqual(by['a-design.md'], ['in-progress', 'a.md']);
  assert.deepEqual(by['b-design.md'], ['done', 'b.md']);
  assert.deepEqual(by['c-design.md'], ['todo', undefined]);
  assert.deepEqual(docs.find((d) => d.name === 'c-design.md')!.plans, ['a.md']); // linked even with its own status
  assert.deepEqual(by['d-design.md'], ['unknown', undefined]);
  assert.deepEqual(by['e-design.md'], ['unknown', undefined]);
  assert.deepEqual(by['f-design.md'], ['in-progress', 'a.md,b.md']);
  assert.equal(linkSpecs([doc('spec', 's.md', '# S'), doc('plan', 'p.md', '[s](s.md)')])[0].status, 'todo'); // a linked plan with no progress yet
});

test('linkSpecs joins a spec and a plan that share a topic slug', () => {
  const doc = (kind: 'plan' | 'spec', name: string, body: string) => ({
    kind,
    name,
    body,
    status: parseStatus(body),
    plans: undefined as string[] | undefined,
    fromPlan: undefined as boolean | undefined,
  });
  const docs = linkSpecs([
    doc('spec', '2026-12-07-linked-documents-design.md', '# Spec'),
    doc('plan', '2026-12-06-linked-documents.md', '# Plan\n\n- [ ] one'),
    doc('spec', '2026-01-01-alpha-design.md', '# Alpha'),
    doc('plan', '2026-01-01-alpha-beta.md', '# Other\n\n- [ ] one'),
    doc('spec', '2026-01-01-design.md', '# Empty'),
    doc('plan', '2026-01-02-design.md', '# Empty plan\n\n- [ ] one'),
    doc('spec', '2026-02-01-gamma-design.md', '# Gamma\n\nsee 2026-02-02-other.md'),
    doc('plan', '2026-02-02-other.md', '# Other plan\n\n- [x] one'),
    doc('spec', '2026-03-01-both-design.md', '# Both\n\nsee 2026-03-01-both.md'),
    doc('plan', '2026-03-01-both.md', '# Both plan\n\n- [x] one'),
  ]);
  const plansOf = (name: string) => docs.find((d) => d.name === name)!.plans;
  assert.deepEqual(plansOf('2026-12-07-linked-documents-design.md'), ['2026-12-06-linked-documents.md']);
  assert.equal(docs.find((d) => d.name === '2026-12-07-linked-documents-design.md')!.status, 'todo');
  assert.equal(docs.find((d) => d.name === '2026-12-07-linked-documents-design.md')!.fromPlan, true);
  assert.equal(plansOf('2026-01-01-alpha-design.md'), undefined);
  assert.equal(plansOf('2026-01-01-design.md'), undefined);
  assert.deepEqual(plansOf('2026-02-01-gamma-design.md'), ['2026-02-02-other.md']);
  assert.deepEqual(plansOf('2026-03-01-both-design.md'), ['2026-03-01-both.md']);
  const named = docs.find((d) => d.name === '2026-12-07-linked-documents-design.md')!;
  assert.deepEqual(primaryAction(named, docs), {
    kind: 'open',
    plan: docs.find((d) => d.name === '2026-12-06-linked-documents.md'),
  });
  assert.equal(groupCategory([{ name: '2026-12-06-linked-documents.md' }]), undefined);
  assert.equal(
    groupCategory([{ name: '2026-12-07-linked-documents-design.md' }, { name: '2026-12-06-linked-documents.md' }]),
    'linked-documents',
  );
  assert.equal(groupCategory([{ name: '2026-02-01-gamma-design.md' }, { name: '2026-02-02-other.md' }]), undefined);
});

test('groupDocs joins linked documents and filters by any member without hiding group members', () => {
  const doc = (kind: 'plan' | 'spec', name: string, status: Status, plans?: string[], body = '') => ({
    kind,
    name,
    path: `${kind === 'plan' ? 'plans' : 'specs'}/${name}`,
    title: name,
    status,
    body,
    plans,
  });
  const spec = doc('spec', '2026-01-01-a-design.md', 'done', ['2026-01-01-a.md', '2026-01-02-b.md']);
  const plan = doc('plan', '2026-01-01-a.md', 'in-progress');
  const todoPlan = doc('plan', '2026-01-02-b.md', 'todo');
  const sharedSpec = doc('spec', '2026-01-03-c-design.md', 'done', ['2026-01-02-b.md']);
  const unrelated = doc('plan', '2026-01-04-other.md', 'done');
  const docs = [spec, plan, todoPlan, sharedSpec, unrelated];

  const groups = groupDocs([spec, plan, todoPlan], '2026-01-01-a.md');
  assert.equal(groups.length, 1);
  assert.equal(groups[0].status, 'in-progress');
  assert.deepEqual(groups[0].docs, [spec, todoPlan, plan]);
  assert.deepEqual(groupDocs(docs, '2026-01-01-a.md')[0].docs, [sharedSpec, spec, todoPlan, plan]);
  assert.equal(groupDocs(docs, 'other')[0].docs[0], unrelated);
  assert.equal(groupDocs(docs, 'missing').length, 0);
  assert.deepEqual(
    groupDocs(docs, '').map((g) => g.docs.map((d) => d.name)),
    [
      ['2026-01-03-c-design.md', '2026-01-01-a-design.md', '2026-01-02-b.md', '2026-01-01-a.md'],
      ['2026-01-04-other.md'],
    ],
  );
});

test('groupDocs handles a long list of plans linked from one spec', () => {
  const plans = Array.from({ length: 12_000 }, (_, i) => ({
    kind: 'plan' as const,
    name: `2026-01-${String(i).padStart(5, '0')}-plan.md`,
    path: `plans/${i}`,
    title: `Plan ${i}`,
    status: i === 0 ? ('in-progress' as Status) : ('todo' as Status),
    body: '',
  }));
  const spec = {
    kind: 'spec' as const,
    name: '2026-01-01-many-design.md',
    path: 'specs/many.md',
    title: 'Many plans',
    status: 'done' as Status,
    body: '',
    plans: plans.map((plan) => plan.name),
  };

  const [group] = groupDocs([spec, ...plans], '');
  assert.equal(group.status, 'in-progress');
  assert.equal(group.docs.length, 12_001);
  assert.equal(group.docs[0], spec);
});

test('primaryAction: execute a plan; a spec opens its plan, else creates one, unless it is already done', () => {
  type D = { kind: 'plan' | 'spec'; name: string; status: Status; plans?: string[] };
  const old: D = { kind: 'plan', name: '2026-01-01-p.md', status: 'done' };
  const open: D = { kind: 'plan', name: '2026-01-02-p.md', status: 'todo' };
  const newest: D = { kind: 'plan', name: '2026-01-03-p.md', status: 'done' };
  const docs = [old, open, newest];
  assert.deepEqual(primaryAction(old, docs), { kind: 'execute' });
  assert.deepEqual(
    primaryAction({ kind: 'spec', name: 's.md', status: 'todo', plans: [old.name, open.name, newest.name] }, docs),
    { kind: 'open', plan: open },
  ); // unfinished first
  assert.deepEqual(
    primaryAction({ kind: 'spec', name: 's.md', status: 'done', plans: [old.name, newest.name] }, docs),
    { kind: 'open', plan: newest },
  ); // then newest
  assert.deepEqual(primaryAction({ kind: 'spec', name: 's.md', status: 'todo' }, docs), { kind: 'create' });
  assert.equal(primaryAction({ kind: 'spec', name: 's.md', status: 'done' }, docs), null);
  assert.deepEqual(primaryAction({ kind: 'spec', name: 's.md', status: 'unknown', plans: ['gone.md'] }, docs), {
    kind: 'create',
  }); // a stale link is no plan
});

// Repeats write() until onChange fires (5 s limit). fs.watch events are asynchronous, and macOS drops events
// that land while a watcher is starting, so a single write could be missed even when the folder is watched.
async function changes(hits: () => number, write: () => void) {
  const before = hits();
  for (let t = 0; t < 5000; t += 250) {
    write();
    await new Promise((r) => setTimeout(r, 250));
    if (hits() > before) return;
  }
  throw new Error('no change event');
}

// Waits 300 ms after starting: macOS drops events that land while a new watcher is starting, and a folder
// created in that window would be a one-off event no retry can repeat.
async function watched(root: string) {
  let n = 0;
  const stop = watchDocs(root, () => n++);
  await new Promise((r) => setTimeout(r, 300));
  return { hits: () => n, stop };
}

test('watchDocs releases every watcher on stop', async () => {
  // On Linux, fs.watch(…, { recursive: true }).unref() returns undefined: chaining off it once leaked a watcher a second.
  const handles = () => process.getActiveResourcesInfo().filter((r) => r === 'FSEventWrap').length;
  const before = handles();
  const w = await watched(makeRepo());
  await new Promise((r) => setTimeout(r, 1500)); // long enough for the missing-folder poll to fire if it is wrongly running
  const hitsBeforeStop = w.hits();
  w.stop();
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(handles(), before);
  assert.equal(w.hits(), hitsBeforeStop); // macOS may report initial rename events for existing files
});

test('watchDocs picks up a plans folder created after watching started', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spview-watch-'));
  const specs = path.join(root, 'docs/superpowers/specs');
  fs.mkdirSync(specs, { recursive: true }); // brainstorming wrote the spec; no plans/ yet
  fs.writeFileSync(path.join(specs, '2026-01-01-x-design.md'), '# X\n');
  const w = await watched(root);
  try {
    const plan = path.join(root, 'docs/superpowers/plans/2026-01-01-x.md');
    await changes(w.hits, () => {
      fs.mkdirSync(path.dirname(plan), { recursive: true }); // writing-plans creates the folder and its plan
      fs.writeFileSync(plan, '# X Plan\n\n- [ ] one\n');
    });
    await changes(w.hits, () => fs.writeFileSync(plan, '# X Plan\n\n- [x] one\n')); // the new folder is watched
  } finally {
    w.stop();
  }
});

test('watchDocs waits for docs/superpowers itself to appear', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spview-watch-'));
  const w = await watched(root);
  try {
    const spec = path.join(root, 'docs/superpowers/specs/2026-01-01-x-design.md');
    await changes(w.hits, () => {
      fs.mkdirSync(path.dirname(spec), { recursive: true });
      fs.writeFileSync(spec, '# X\n');
    });
    await changes(w.hits, () => fs.writeFileSync(spec, '# X v2\n'));
  } finally {
    w.stop();
  }
});

test('watchDocs keeps watching after the docs folder is deleted and recreated (git checkout)', async () => {
  const root = makeRepo();
  const base = path.join(root, 'docs/superpowers');
  const plan = path.join(base, 'plans/2026-01-01-alpha.md');
  const body = fs.readFileSync(plan, 'utf8');
  const w = await watched(root);
  try {
    await changes(w.hits, () => fs.rmSync(base, { recursive: true, force: true }));
    await changes(w.hits, () => {
      fs.mkdirSync(path.dirname(plan), { recursive: true });
      fs.writeFileSync(plan, body);
    });
    await changes(w.hits, () => fs.writeFileSync(plan, body + '\n- [x] more\n')); // the recreated folder is watched
  } finally {
    w.stop();
  }
});

test('loads immediate repositories and keeps identical document links separate', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spview-multi-'));
  for (const repo of ['one', 'two']) {
    for (const kind of ['plans', 'specs']) {
      const dir = path.join(root, repo, 'docs/superpowers', kind);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, kind === 'plans' ? 'feature.md' : 'feature-design.md'), `# ${kind}\n`);
    }
  }
  fs.mkdirSync(path.join(root, 'nested', 'inner', 'docs/superpowers/plans'), { recursive: true });
  fs.writeFileSync(path.join(root, 'nested', 'inner', 'docs/superpowers/plans/hidden.md'), '# Hidden\n');
  fs.symlinkSync(path.join(root, 'one'), path.join(root, 'alias'));
  const docs = loadDocs(root);
  assert.equal(docs.length, 4);
  assert.ok(docs.every((d) => /^\[(one|two)\] /.test(d.title)));
  assert.equal(groupDocs(docs, '').length, 2);
  for (const spec of docs.filter((d) => d.kind === 'spec')) {
    const action = primaryAction(spec, docs);
    assert.equal(action?.kind, 'open');
    if (action?.kind === 'open') assert.equal(action.plan.repo, spec.repo);
  }
});

test('watches documents in a child added after startup', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spview-multi-watch-'));
  const w = await watched(root);
  try {
    const file = path.join(root, 'repo/docs/superpowers/plans/feature.md');
    await changes(w.hits, () => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, '# Feature\n');
    });
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await changes(w.hits, () => fs.writeFileSync(file, '# Updated\n'));
    assert.equal(loadDocs(root)[0].title, '[repo] Updated');
  } finally {
    w.stop();
  }
});
