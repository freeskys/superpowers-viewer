// Pure status logic, shared by the CLI/TUI (Node) and the web app (browser bundle).
export type Status = 'in-progress' | 'todo' | 'unknown' | 'done';

export interface Doc {
  kind: 'plan' | 'spec';
  repo?: string;
  name: string;
  path: string;
  title: string;
  status: Status;
  body: string;
  plans?: string[]; // spec only: names of the plans linked to it (either direction)
  fromPlan?: boolean; // spec only: its status was taken from those plans
}

// Display order in list mode: unfinished work first, done last.
export const ORDER: Status[] = ['in-progress', 'todo', 'unknown', 'done'];
// List groups folded until the user opens them: finished work stays out of the way.
export const DEFAULT_COLLAPSED: Status[] = ['done'];
// Kanban column order: work flows left to right.
export const KANBAN: Status[] = ['todo', 'in-progress', 'done', 'unknown'];
export const LABELS: Record<Status, string> = {
  'in-progress': 'In Progress',
  todo: 'Todo',
  unknown: 'No Status',
  done: 'Done',
};

// Checked in order: "not implemented" must hit todo before "implemented" hits done.
const RULES: [RegExp, Status][] = [
  [/\b(not (yet )?(implemented|started|done)|backlog|todo|draft|proposed|planned|pending)\b/i, 'todo'],
  [/\b(in[ -]?progress|partial(ly)?|wip|ongoing|started|implementing)\b/i, 'in-progress'],
  [/\b(done|implemented|complete[d]?|shipped|finished|merged)\b/i, 'done'],
];

export function parseStatus(text: string): Status {
  return readStatus(text).status;
}

// `weak`: nothing in the doc says how far the work is (no status line, or only brainstorming's "Approved").
function readStatus(text: string): { status: Status; weak: boolean } {
  // Matches "> **Status: NOT IMPLEMENTED.** ...", "**Status:** Done", and frontmatter "status: done".
  const m = text.match(/^[>\s*_-]*status\s*[:*_]+\s*(.+)$/im);
  if (m) {
    // First clause that names a status wins: "Approved; implementation completed" is done,
    // and "NOT IMPLEMENTED. Then implemented later" stays todo.
    for (const clause of m[1].replace(/[*_`]/g, '').split(/[.;,—(]/)) {
      for (const [re, status] of RULES) if (re.test(clause)) return { status, weak: false };
    }
    // brainstorming's approval gate: an approved design with nothing built yet.
    if (/\b(approved|accepted)\b/i.test(m[1])) return { status: 'todo', weak: true };
  }
  const boxes = [...text.matchAll(/^\s*[-*] \[([ xX])\]/gm)].map((b) => b[1] !== ' ');
  if (!boxes.length) return { status: 'unknown', weak: true };
  const checked = boxes.filter(Boolean).length;
  return { status: checked === boxes.length ? 'done' : checked ? 'in-progress' : 'todo', weak: false };
}

// "2026-12-07-linked-documents-design.md" -> "linked-documents".
export function topicSlug(name: string): string {
  return name
    .replace(/\.md$/i, '')
    .replace(/^\d{4}-\d{2}-\d{2}-/, '')
    .replace(/(^|-)design$/, ''); // a bare "design" left after the date is the suffix too: empty slug
}

// The label of a linked group: the slug every member shares.
export function groupCategory(docs: Pick<Doc, 'name'>[]): string | undefined {
  const [first, ...rest] = docs.map((d) => topicSlug(d.name));
  return rest.length && first && rest.every((slug) => slug === first) ? first : undefined;
}

// Superpowers writes the spec first (brainstorming) and never gives it a status line; the plan
// (writing-plans) links its spec and carries the progress. So a spec whose own text says nothing about
// progress takes it from the plans linked to it, in either direction (by filename), or sharing its topic slug.
// Explicit status wins.
export function linkSpecs<T extends Pick<Doc, 'kind' | 'name' | 'body' | 'status' | 'plans' | 'fromPlan'>>(
  docs: T[],
): T[] {
  const plans = docs.filter((d) => d.kind === 'plan');
  const esc = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const mentions = (text: string, name: string) => new RegExp(`(?<![\\w-])${esc(name)}(?![\\w-])`).test(text); // whole filename only
  for (const spec of docs) {
    if (spec.kind !== 'spec') continue;
    const slug = topicSlug(spec.name);
    const mentioned = plans.filter((p) => mentions(p.body, spec.name) || mentions(spec.body, p.name));
    const sameSlug = plans.filter((p) => slug && topicSlug(p.name) === slug);
    const linked = [...new Set([...mentioned, ...sameSlug])];
    if (!linked.length) continue;
    spec.plans = linked.map((p) => p.name);
    if (!readStatus(spec.body).weak) continue;
    const s = linked.map((p) => p.status);
    spec.status = s.every((x) => x === 'done')
      ? 'done'
      : s.some((x) => x === 'done' || x === 'in-progress')
        ? 'in-progress'
        : 'todo';
    spec.fromPlan = true;
  }
  return docs;
}

// The doc's main action (x / the primary button). A spec that already has a plan opens it (an unfinished one first,
// then the newest) instead of creating another; a finished spec with no plan has nothing left to do.
export type Primary<T> = { kind: 'execute' } | { kind: 'create' } | { kind: 'open'; plan: T } | null;
export function primaryAction<T extends Pick<Doc, 'kind' | 'name' | 'status' | 'plans' | 'repo'>>(
  doc: T,
  docs: T[],
): Primary<T> {
  if (doc.kind === 'plan') return { kind: 'execute' };
  const linked = new Set(doc.plans);
  const plan = docs
    .filter((d) => d.kind === 'plan' && d.repo === doc.repo && linked.has(d.name))
    .sort((a, b) => Number(a.status === 'done') - Number(b.status === 'done') || b.name.localeCompare(a.name))[0];
  if (plan) return { kind: 'open', plan };
  return doc.status === 'done' ? null : { kind: 'create' };
}

// Checklist progress ("- [x]" items), shown on kanban cards.
export function progress(body: string): { done: number; total: number } {
  const boxes = [...body.matchAll(/^\s*[-*] \[([ xX])\]/gm)];
  return { done: boxes.filter((b) => b[1] !== ' ').length, total: boxes.length };
}

// Group by status order, newest filename (date prefix) first within a group.
export function sortDocs<T extends Pick<Doc, 'name' | 'status'>>(docs: T[]): T[] {
  return docs.sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status) || b.name.localeCompare(a.name));
}

// Index of the next doc from `from` in direction `delta` that is not in a collapsed group; `from` if there is none.
export function stepVisible<T extends Pick<Doc, 'status'>>(
  docs: T[],
  from: number,
  delta: 1 | -1,
  collapsed: ReadonlySet<Status>,
): number {
  for (let i = from + delta; i >= 0 && i < docs.length; i += delta) if (!collapsed.has(docs[i].status)) return i;
  return from;
}

// Prompts that hand a doc to a coding agent, written against the Superpowers skills:
// - writing-plans already writes the plan header, `- [ ]` steps and the **Spec:** link, then asks how to execute.
// - executing-plans / subagent-driven-development track progress in todos and a ledger, not in the plan file,
//   and implementer subagents never see the plan, so the controller must tick boxes and set the Status line.
// - Both work in a git worktree: spview watches the main checkout, so status edits go to `abs`, not the worktree copy.
export function executePrompt(doc: Pick<Doc, 'kind'>, rel: string, abs: string): string {
  if (doc.kind === 'spec') {
    return [
      `Use superpowers:writing-plans to write the implementation plan for the spec at ${rel}.`,
      '',
      'For progress tracking in spview, also:',
      '- Put `> **Status: NOT IMPLEMENTED.**` on its own line right after the plan header\'s "For agentic workers" note.',
      `- Add a link to the new plan near the top of ${rel}, and leave the spec's own Status line as it is.`,
    ].join('\n');
  }
  return [
    `Use superpowers:subagent-driven-development to implement the plan at ${rel} (superpowers:executing-plans if you have no subagent tool).`,
    '',
    `Keep the plan's status current for spview, which watches ${abs}. If you work in a worktree, make these edits to that file in the main checkout, not the worktree copy, and do not commit them from the worktree:`,
    '1. Before Task 1, set the line under the title to `> **Status: IN PROGRESS.**` (add it if missing).',
    '2. When a task is complete (after its review passes, at the moment you record it in the ledger), change all of its `- [ ]` steps to `- [x]`.',
    '3. When the final review is clean, set the line to `> **Status: IMPLEMENTED.**`, and set the same line in the spec linked from the plan header.',
    '',
    'On resume, trust the ledger and git log over these checkboxes.',
  ].join('\n');
}

export function launchPrompt(doc: Pick<Doc, 'kind'>, rel: string, abs: string): string {
  if (doc.kind === 'spec') return executePrompt(doc, rel, abs);
  return [
    `Implement the plan at ${rel}.`,
    '',
    `Keep the plan's status current for spview, which watches ${abs}. If you work in a worktree, make these edits to that file, not the worktree copy, and do not commit them from the worktree:`,
    '1. Before the first task, set the line under the title to `> **Status: IN PROGRESS.**` (add it if missing).',
    '2. When a task is complete and reviewed, change all of its `- [ ]` steps to `- [x]`.',
    '3. When all the work is complete and reviewed, set the line to `> **Status: IMPLEMENTED.**`, and set the same line in the spec linked from the plan header.',
  ].join('\n');
}

export function readPrompt(rel: string): string {
  return `Read ${rel} and summarise its goal, current status, and the work that remains.`;
}

// Empty state for a repo whose work is all done. Emoji are surrogate pairs only: two code units, two cells,
// so the TUI's length-based column math stays aligned.
export const allDone = (docs: Pick<Doc, 'status'>[]): boolean =>
  docs.length > 0 && docs.every((d) => d.status === 'done');
export const ALL_DONE = {
  emoji: '🎉 🦸 🚀',
  title: 'All Superpowers shipped!',
  lines: ['Every plan and spec is done. Nothing left to execute.', "Let's work on another Superpowers project 🏆"],
  hint: 'Start one with superpowers:brainstorming',
};

// Case-insensitive match on title or filename.
export function filterDocs<T extends Pick<Doc, 'title' | 'name'>>(docs: T[], query: string): T[] {
  const q = query.toLowerCase();
  return q ? docs.filter((d) => `${d.title} ${d.name}`.toLowerCase().includes(q)) : docs;
}

export interface DocGroup {
  id: string;
  status: Status;
  docs: Doc[];
}

export function groupDocs(docs: Doc[], query: string): DocGroup[] {
  const unique = [...new Map(docs.map((doc) => [doc.path, doc])).values()];
  const plans = new Map(
    unique.filter((doc) => doc.kind === 'plan').map((doc) => [`${doc.repo ?? ''}\0${doc.name}`, doc]),
  );
  const parents = new Map(unique.map((doc) => [doc.path, doc.path]));
  const root = (id: string): string => {
    let r = id;
    while (parents.get(r) !== r) r = parents.get(r)!;
    while (parents.get(id) !== id) {
      const parent = parents.get(id)!;
      parents.set(id, r);
      id = parent;
    }
    return r;
  };
  for (const spec of unique) {
    if (spec.kind !== 'spec') continue;
    for (const name of spec.plans ?? []) {
      const plan = plans.get(`${spec.repo ?? ''}\0${name}`);
      if (plan) parents.set(root(spec.path), root(plan.path));
    }
  }

  const groups = new Map<string, Doc[]>();
  for (const doc of unique) {
    const key = root(doc.path);
    const group = groups.get(key);
    if (group) group.push(doc);
    else groups.set(key, [doc]);
  }
  const q = query.toLowerCase();
  return [...groups.values()]
    .map((members) => {
      const grouped = members.sort(
        (a, b) => Number(b.kind === 'spec') - Number(a.kind === 'spec') || b.name.localeCompare(a.name),
      );
      const linkedPlans = grouped.filter((doc) => doc.kind === 'plan');
      const status = linkedPlans.length
        ? linkedPlans.reduce(
            (best, doc) => (ORDER.indexOf(doc.status) < ORDER.indexOf(best) ? doc.status : best),
            'done' as Status,
          )
        : grouped[0].status;
      return { id: grouped[0].path, status, docs: grouped };
    })
    .filter((group) => !q || group.docs.some((doc) => `${doc.title} ${doc.name}`.toLowerCase().includes(q)))
    .sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status) || b.docs[0].name.localeCompare(a.docs[0].name));
}
