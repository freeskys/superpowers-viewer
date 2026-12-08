# Shared-name Groups Implementation Plan

> **Status: IMPLEMENTED.** `281fa39` (Task 1, slug linking, is on `main`). Task 2, the category label, is not in that commit.

> **For agentic workers:** REQUIRED SUB-SKILL: Execute with Orca orchestration under `AGENTS.md`. Track gates and task progress in claude-mem `work_state`.

**Goal:** Link specs and plans that share a topic slug, and show that slug as the group category.

**Architecture:** `topicSlug` and `groupCategory` live in `src/status.ts`. `linkSpecs` records slug matches on `Doc.plans` beside filename mentions. Both viewers call `groupCategory` and change only the group label.

**Tech Stack:** TypeScript, Node `node:test`, terminal ANSI UI, React.

**Spec:** [Shared-name groups](../specs/2026-12-08-shared-name-groups-design.md)

## Global Constraints

- Keep the logic in `src/status.ts`, with no Node APIs. Keep Markdown files unchanged.
- Preserve mention links, status inheritance, preview switching, and piped TSV output as individual documents.
- The coordinator edits `ARCHITECTURE.md`, `README.md`, this plan, and the linked spec. Workers commit only their assigned files.

## Review Focus

- A plan dated a different day than its spec still joins when the slug matches, and the spec with no status of its own becomes that plan's status.
- `alpha` stays separate from `alpha-beta`, and two files whose slug is empty after stripping do not link.
- A mention link between different slugs still groups the documents and shows no category.
- A plan linked by both a mention and a slug appears once in `Doc.plans`.
- The list category line is not a selectable document, and a kanban card with a category stays three lines.

---

### Task 1: Slug links and the category

**Files:**
- Modify: `src/status.ts`
- Test: `test/docs.test.ts`

**Interfaces:**
- Consumes: `Doc.name`, `linkSpecs`, `groupDocs`.
- Produces: `export function topicSlug(name: string): string` and `export function groupCategory(docs: Pick<Doc, 'name'>[]): string | undefined` from `src/status.ts`. `topicSlug` removes a trailing `.md` (any case), one leading `YYYY-MM-DD-`, and one trailing `-design`. `groupCategory` returns that slug when `docs.length > 1` and every member's slug is the same non-empty string. Otherwise it returns `undefined`. `linkSpecs` appends slug matches to the mention matches, in plan-list order, with no duplicate names.

- [ ] **Step 1: Write the failing test**

Add `groupCategory` to the import from `../src/docs.js` in `test/docs.test.ts`. Add this test next to the existing `linkSpecs` test. The helper is local to the test.

```ts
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
  assert.deepEqual(
    primaryAction(named, docs),
    { kind: 'open', plan: docs.find((d) => d.name === '2026-12-06-linked-documents.md') },
  );
  assert.equal(groupCategory([{ name: '2026-12-06-linked-documents.md' }]), undefined);
  assert.equal(
    groupCategory([{ name: '2026-12-07-linked-documents-design.md' }, { name: '2026-12-06-linked-documents.md' }]),
    'linked-documents',
  );
  assert.equal(
    groupCategory([{ name: '2026-02-01-gamma-design.md' }, { name: '2026-02-02-other.md' }]),
    undefined,
  );
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node node_modules/typescript7/bin/tsc && node --test --enable-source-maps dist/test/docs.test.js`

Expected: FAIL because `groupCategory` is not exported. `tsc` fails first if the test imports it.

- [ ] **Step 3: Implement `topicSlug` and `groupCategory`, and extend `linkSpecs`**

In `src/status.ts`, add the two functions and use them at the end of each spec's link pass. Keep mention matching as it is. Append plans whose `topicSlug` equals the spec's non-empty slug and whose name is not already included.

- [ ] **Step 4: Run the test to verify it passes**

Run: `node node_modules/typescript7/bin/tsc && node --test --enable-source-maps dist/test/docs.test.js`

Expected: PASS, including the existing `linkSpecs` and `groupDocs` tests.

- [ ] **Step 5: Commit**

```bash
git add src/status.ts test/docs.test.ts
git commit -m "feat: link specs and plans that share a topic slug"
```

---

### Task 2: Show the category in both viewers

**Files:**
- Modify: `src/tui.ts`
- Modify: `web/src/App.tsx`
- Test: `test/tui.test.ts`

**Interfaces:**
- Consumes: `groupCategory(docs: Pick<Doc, 'name'>[]): string | undefined` from Task 1.
- Produces: a dim category line in the TUI list, a three-line kanban card when the category exists, and the same label in the web list group and kanban card. No new export.

- [ ] **Step 1: Write the failing test**

Add this test to `test/tui.test.ts` after `linkedRepo`.

```ts
function sameNameRepo(): string {
  const root = makeRepo();
  fs.writeFileSync(
    path.join(root, 'docs/superpowers/specs/2026-01-05-alpha-design.md'),
    '# Alpha Design\n',
  );
  return root;
}

test('a shared slug is the list category and the kanban card title line', () => {
  const t = start(sameNameRepo());
  assert.match(leftPanel(t.screen()), /alpha\n\s+S {2}Alpha Design\n\s+P {2}Alpha Plan/);
  assert.match(footer(t.screen()), /\[\/\].*Spec.*Plan/i);
  t.press('2');
  assert.match(t.screen(), /alpha/);
  assert.match(t.screen(), /Alpha Design/);
  assert.match(t.screen(), /Spec · Plan/);
});
```

The plan `2026-01-01-alpha.md` in `makeRepo` has checkboxes and no status line, so the group is In Progress. `Alpha Design` has no status of its own. Neither file mentions the other.

- [ ] **Step 2: Run the test to verify it fails**

Run: `node node_modules/typescript7/bin/tsc && node --test --enable-source-maps dist/test/tui.test.js`

Expected: FAIL because the list has no `alpha` category line. The documents may already be grouped once Task 1 has landed.

- [ ] **Step 3: Render the category**

In `src/tui.ts`, import `groupCategory`. In `listView`, when the row is the group's first document and `groupCategory(group.docs)` is set, draw that slug on its own dim line before the member. Leave `lineDoc` and `lineHead` empty for that line so it is not a document hit and not a status header.

In `kanbanView`, keep three lines per card. When `groupCategory(group.docs)` is set, the lines are the slug, `S` or `P` plus the first member's title, and the existing meta (`kinds` for several documents). When it is not set, keep the current title, meta, and blank line. Register card hits on the title line and the meta line, as today.

In `web/src/App.tsx`, import `groupCategory`. Above the members of a multi-document list group, and above a kanban card title, render the category in `text-[11px] font-medium text-muted-foreground` when it is set. Do not render it for a standalone document.

- [ ] **Step 4: Run the test to verify it passes**

Run: `node node_modules/typescript7/bin/tsc && node --test --enable-source-maps dist/test/tui.test.js`

Expected: PASS. The existing linked-repo tests still pass, because `alpha` and `gamma` do not share a slug and those screens show no category line.

- [ ] **Step 5: Commit**

```bash
git add src/tui.ts web/src/App.tsx test/tui.test.ts
git commit -m "feat: show the shared slug as the group category"
```

Do not edit `ARCHITECTURE.md` or `README.md` in this task. The coordinator updates those after both tasks are reviewed.

---

## Coordinator after both tasks

Update `ARCHITECTURE.md` §3.1 (`linkSpecs` and `groupDocs`), §3.2, §3.4, the glossary entry **Linked document group**, and "Date of last update". Update the README "Keep related docs together" bullet so a shared topic slug is a link and the category. Set this plan and the spec to `IMPLEMENTED` with the completing commit. Run `npm test`, `npm run coverage`, `npm run lint`, `npm run format:check`, and `npm run typecheck`.
