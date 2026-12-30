import {
  atom,
  Button,
  Callout,
  CodeView,
  Collapsible,
  EmptyState,
  Heading,
  Input,
  List,
  ListItem,
  Markdown,
  plugin,
  read,
  Row,
  Select,
  set,
  Spinner,
  Stack,
  Tab,
  Tabs,
  Text,
  update,
  type PanelContext,
} from 'orca';
import { AGENTS, actionFor } from './model.js';
import type { AgentId, DocBody, DocSummary, Run, View } from './model.js';
import { DEFAULT_COLLAPSED, groupDocs, KANBAN, LABELS } from './shared/status.js';
import type { Status } from './shared/status.js';

const KEEP_ALIVE_MS = 60_000; // Orca stops a worker idle for 5 minutes; the open panel pings it.

const TRUNCATED = 'This document is too long to show in full. Open it in the editor to read the rest.';

type ReadyView = Extract<View, { state: 'ready' }>;

interface Group {
  id: string;
  status: Status;
  docs: DocSummary[];
}

interface Confirm {
  id: number;
  kind: 'execute' | 'create';
  path: string;
  workspaceId: string;
  workspace: string;
  prompt: string;
}

interface Started {
  path: string;
  agent: AgentId;
  terminalId: string;
}

const filter = atom('');
const closed = atom<Status[]>([...DEFAULT_COLLAPSED]);
const view = atom<View | null>(null);
const viewError = atom<string | null>(null);
const openPath = atom<string | null>(null);
const loaded = atom<(DocBody & { path: string }) | null>(null);
const bodyError = atom<string | null>(null);
const confirm = atom<Confirm | null>(null);
const agentChoice = atom<AgentId>('claude');
const launching = atom<number | null>(null);
const launchError = atom<string | null>(null);
const prompting = atom(false);
const started = atom<Started | null>(null);
const actionError = atom<string | null>(null);

let viewTicket = 0; // only the latest plans.view answer may update the panel
let bodyTicket = 0; // only the latest plans.body answer may update the panel
let confirmTicket = 0;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function groupList(current: ReadyView, query: string): Group[] {
  const byPath = new Map(current.docs.map((doc) => [doc.path, doc]));
  return groupDocs(current.docs, query).map((group) => ({
    id: group.id,
    status: group.status,
    docs: group.docs.map((doc) => byPath.get(doc.path)!),
  }));
}

function runLabel(state: Run['state']): string | null {
  if (state === 'starting') return 'Starting';
  if (state === 'working') return 'Working';
  if (state === 'needs-you') return 'Needs you';
  if (state === 'not-started') return 'Not started';
  return null; // idle: launchable again
}

function kindsLabel(docs: DocSummary[]): string {
  const hasSpec = docs.some((doc) => doc.kind === 'spec');
  const hasPlan = docs.some((doc) => doc.kind === 'plan');
  if (hasSpec && hasPlan) return 'Spec + Plan';
  return hasPlan ? 'Plan' : 'Spec';
}

const RUN_PRIORITY: Run['state'][] = ['needs-you', 'not-started', 'starting', 'working'];

function activeLabel(runs: Record<string, Run>, docs: DocSummary[]): string | null {
  let label: string | null = null;
  let rank = RUN_PRIORITY.length;
  for (const doc of docs) {
    const run = runs[doc.path];
    if (!run) continue;
    const index = RUN_PRIORITY.indexOf(run.state);
    if (index !== -1 && index < rank) {
      rank = index;
      label = runLabel(run.state);
    }
  }
  return label;
}

function meta(docs: DocSummary[], runs: Record<string, Run>): string {
  const parts = [kindsLabel(docs)];
  const plan = docs.find((doc) => doc.kind === 'plan');
  if (plan && plan.steps.total > 0) parts.push(`${plan.steps.done}/${plan.steps.total} steps`);
  const label = activeLabel(runs, docs);
  if (label) parts.push(label);
  return parts.join(' · ');
}

function tabLabel(doc: DocSummary, docs: DocSummary[]): string {
  if (doc.kind === 'spec') return docs.filter((entry) => entry.kind === 'spec').length > 1 ? doc.title : 'Spec';
  return docs.filter((entry) => entry.kind === 'plan').length > 1 ? doc.title : 'Plan';
}

function applyView(next: View): void {
  const previous = read(view);
  const previousId = previous?.state === 'ready' ? previous.workspace.id : null;
  const nextId = next.state === 'ready' ? next.workspace.id : null;
  set(view, next);
  set(viewError, null);

  if (previousId !== nextId) {
    set(openPath, null);
    set(loaded, null);
    set(bodyError, null);
    set(confirm, null);
    set(launchError, null);
    set(started, null);
    set(actionError, null);
    return;
  }
  if (next.state !== 'ready') return;

  const path = read(openPath);
  if (path === null) return;
  if (!next.docs.some((doc) => doc.path === path)) {
    set(openPath, null);
    set(loaded, null);
    set(bodyError, null);
    set(started, null);
    set(actionError, null);
    return; // an open confirmation stays: the worker reports the plan is gone
  }
  void loadBody(next.workspace.id, path);
}

async function loadView(): Promise<void> {
  const ticket = ++viewTicket;
  try {
    const next = await plugin.request('plans.view');
    if (ticket !== viewTicket) return;
    applyView(next);
  } catch (error) {
    if (ticket !== viewTicket) return;
    if (read(view) === null) set(viewError, errorText(error));
  }
}

async function loadBody(workspaceId: string, path: string): Promise<void> {
  const ticket = ++bodyTicket;
  const current = read(loaded);
  if (current && current.path !== path) set(loaded, null);
  set(bodyError, null);
  try {
    const answer = await plugin.request('plans.body', { workspaceId, path });
    if (ticket !== bodyTicket || read(openPath) !== path) return;
    set(loaded, { ...answer, path });
  } catch (error) {
    if (ticket !== bodyTicket || read(openPath) !== path) return;
    const shown = read(loaded);
    if (!shown || shown.path !== path) set(bodyError, errorText(error));
  }
}

function openDoc(path: string): void {
  const current = read(view);
  if (!current || current.state !== 'ready') return;
  set(openPath, path);
  set(started, null);
  set(confirm, null);
  set(launchError, null);
  set(actionError, null);
  void loadBody(current.workspace.id, path);
}

function backToList(): void {
  set(openPath, null);
  set(loaded, null);
  set(bodyError, null);
  set(confirm, null);
  set(launchError, null);
  set(started, null);
  set(actionError, null);
}

async function openConfirm(doc: DocSummary, kind: 'execute' | 'create'): Promise<void> {
  const current = read(view);
  if (!current || current.state !== 'ready' || read(prompting)) return;
  const workspaceId = current.workspace.id;
  set(prompting, true);
  set(actionError, null);
  try {
    const answer = await plugin.request('plans.prompt', { workspaceId, path: doc.path });
    const latest = read(view);
    if (!latest || latest.state !== 'ready' || latest.workspace.id !== workspaceId) return;
    if (read(openPath) !== doc.path) return;
    set(agentChoice, answer.agent);
    set(launchError, null);
    set(confirm, {
      id: ++confirmTicket,
      kind,
      path: doc.path,
      workspaceId,
      workspace: workspaceLabel(current.workspace),
      prompt: answer.prompt,
    });
  } catch (error) {
    if (read(openPath) === doc.path) set(actionError, errorText(error));
  } finally {
    set(prompting, false);
  }
}

function primary(doc: DocSummary): void {
  const current = read(view);
  if (!current || current.state !== 'ready') return;
  const action = actionFor(doc, current.docs);
  if (!action) return;
  if (action.kind === 'open') {
    openDoc(action.path);
    return;
  }
  void openConfirm(doc, action.kind);
}

function screenKey(): string {
  const startedView = read(started);
  if (startedView !== null) return `started:${startedView.path}`;
  const confirmView = read(confirm);
  if (confirmView !== null) return `confirm:${confirmView.id}`;
  return `document:${read(openPath) ?? ''}`;
}

async function openInEditor(doc: DocSummary): Promise<void> {
  const current = read(view);
  if (!current || current.state !== 'ready') return;
  const screen = screenKey();
  set(actionError, null);
  try {
    await plugin.request('plans.open', { workspaceId: current.workspace.id, path: doc.path });
  } catch (error) {
    if (screenKey() === screen) set(actionError, errorText(error));
  }
}

async function showTerminal(path: string): Promise<void> {
  const screen = screenKey();
  set(actionError, null);
  try {
    await plugin.request('plans.terminal', { path });
  } catch (error) {
    if (screenKey() === screen) set(actionError, errorText(error));
  }
}

async function startLaunch(): Promise<void> {
  const current = read(confirm);
  if (!current || read(launching) === current.id) return;
  const agent = read(agentChoice);
  set(launching, current.id);
  set(launchError, null);
  let launched: { terminalId: string };
  try {
    launched = await plugin.request('plans.launch', {
      workspaceId: current.workspaceId,
      path: current.path,
      agent,
    });
  } catch (error) {
    if (read(launching) === current.id) set(launching, null);
    if (read(confirm)?.id === current.id) set(launchError, errorText(error));
    return;
  }
  if (read(launching) === current.id) set(launching, null);
  if (read(confirm)?.id !== current.id) return;
  const latest = read(view);
  if (!latest || latest.state !== 'ready' || latest.workspace.id !== current.workspaceId) {
    if (read(confirm)?.id === current.id) set(confirm, null);
    return;
  }
  set(confirm, null);
  set(agentChoice, agent);
  set(started, { path: current.path, agent, terminalId: launched.terminalId });
  await loadView();
}

function cancelConfirm(): void {
  set(confirm, null);
  set(launchError, null);
}

function backToDocument(): void {
  set(started, null);
  set(actionError, null);
}

function retryView(): void {
  set(viewError, null);
  void loadView();
}

function retryBody(): void {
  const current = read(view);
  const path = read(openPath);
  if (!current || current.state !== 'ready' || path === null) return;
  set(bodyError, null);
  void loadBody(current.workspace.id, path);
}

export function setup(ctx: PanelContext): void {
  const timer = setInterval(() => {
    void loadView();
  }, KEEP_ALIVE_MS);
  ctx.subscriptions.push({ dispose: () => clearInterval(timer) });
  ctx.subscriptions.push(plugin.on('plans.changed', () => void loadView()));
  void loadView();
}

function ViewFailed({ message }: { message: string }) {
  return (
    <Stack gap="sm">
      <Text tone="danger">{message}</Text>
      <Button onPress={retryView}>Try again</Button>
    </Stack>
  );
}

function BodyFailed({ message }: { message: string }) {
  return (
    <Stack gap="sm">
      <Text tone="danger">{message}</Text>
      <Button onPress={retryBody}>Try again</Button>
    </Stack>
  );
}

function ListView({ current }: { current: ReadyView }) {
  const query = read(filter);
  const filtering = query.length > 0;
  const collapsed = read(closed);
  const groups = groupList(current, query);
  const sections = new Map<Status, Group[]>();
  for (const group of groups) {
    const list = sections.get(group.status);
    if (list) list.push(group);
    else sections.set(group.status, [group]);
  }
  return (
    <Stack gap="md">
      <Row justify="between" align="center">
        <Heading>SPView</Heading>
        <Text muted size="sm">
          {workspaceLabel(current.workspace)}
        </Text>
      </Row>
      {current.docs.length === 0 ? (
        <EmptyState title="No plans or specs in docs/superpowers yet." />
      ) : (
        <>
          <Input label="Filter" type="search" value={query} onChange={(value) => set(filter, value)} />
          {groups.length === 0 ? (
            <EmptyState title="No plans or specs match this filter." />
          ) : (
            KANBAN.filter((status) => sections.has(status)).map((status) => (
              <Collapsible
                key={status}
                title={LABELS[status]}
                open={filtering || !collapsed.includes(status)}
                onChange={(open) => {
                  if (filtering) return;
                  update(closed, (previous) =>
                    open
                      ? previous.filter((entry) => entry !== status)
                      : previous.includes(status)
                        ? previous
                        : [...previous, status],
                  );
                }}
              >
                <List label={LABELS[status]}>
                  {sections.get(status)?.map((group) => (
                    <ListItem key={group.id} title={group.docs[0].title} onPress={() => openDoc(group.docs[0].path)}>
                      <Text muted size="xs">
                        {meta(group.docs, current.runs)}
                      </Text>
                    </ListItem>
                  ))}
                </List>
              </Collapsible>
            ))
          )}
        </>
      )}
    </Stack>
  );
}

function DocumentView({ current, doc }: { current: ReadyView; doc: DocSummary }) {
  const groups = groupList(current, '');
  const group = groups.find((entry) => entry.docs.some((option) => option.path === doc.path));
  const docs = group?.docs ?? [doc];
  const body = read(loaded);
  const error = read(bodyError);
  const promptBusy = read(prompting);
  const actionErrorText = read(actionError);
  const action = actionFor(doc, current.docs);
  const run = current.runs[doc.path];
  const active = run !== undefined && run.state !== 'idle';
  const labels = { execute: 'Execute plan', create: 'Create plan', open: 'Open plan' } as const;
  return (
    <Stack gap="md">
      <Row justify="between" align="center">
        <Button variant="ghost" onPress={backToList}>
          All plans
        </Button>
        <Button variant="ghost" onPress={() => void openInEditor(doc)}>
          Open in editor
        </Button>
      </Row>
      <Heading>{doc.title}</Heading>
      {docs.length > 1 ? (
        <Tabs label="Documents" value={doc.path} onChange={openDoc}>
          {docs.map((option) => (
            <Tab key={`${option.kind}:${option.name}`} value={option.path} label={tabLabel(option, docs)} />
          ))}
        </Tabs>
      ) : null}
      {body !== null && body.path === doc.path ? (
        <Stack gap="sm">
          {body.truncated ? <Callout tone="warning">{TRUNCATED}</Callout> : null}
          <Markdown content={body.text} />
        </Stack>
      ) : error !== null ? (
        <BodyFailed message={error} />
      ) : (
        <Spinner label="Loading document" />
      )}
      {actionErrorText !== null ? <Text tone="danger">{actionErrorText}</Text> : null}
      {active ? (
        <Button onPress={() => void showTerminal(doc.path)}>Show terminal</Button>
      ) : action ? (
        <Button disabled={promptBusy} onPress={() => primary(doc)}>
          {labels[action.kind]}
        </Button>
      ) : null}
    </Stack>
  );
}

function Confirmation() {
  const current = read(confirm);
  if (!current) return null;
  const selected = read(agentChoice);
  const agent = AGENTS.find((entry) => entry.id === selected) ?? AGENTS[0];
  const busy = read(launching) === current.id;
  const error = read(launchError);
  return (
    <Stack gap="md">
      <Heading>{current.kind === 'execute' ? 'Execute this plan?' : 'Create a plan from this spec?'}</Heading>
      <Stack gap="xs">
        <Text muted size="sm">
          Workspace
        </Text>
        <Text>{current.workspace}</Text>
      </Stack>
      <Select
        label="Agent"
        value={agent.id}
        options={AGENTS.map((entry) => ({ value: entry.id, label: entry.label }))}
        disabled={busy}
        onChange={(value) => set(agentChoice, value as AgentId)}
      />
      <CodeView code={current.prompt} language="markdown" label="Prompt" />
      {error !== null ? <Text tone="danger">{error}</Text> : null}
      <Row gap="sm">
        <Button variant="ghost" disabled={busy} onPress={cancelConfirm}>
          Cancel
        </Button>
        <Button disabled={busy} onPress={() => void startLaunch()}>
          Start {agent.label}
        </Button>
      </Row>
    </Stack>
  );
}

function StartedView() {
  const current = read(started);
  if (!current) return null;
  const latest = read(view);
  const run = latest && latest.state === 'ready' ? latest.runs[current.path] : undefined;
  const matching = run?.terminalId === current.terminalId ? run : undefined;
  const agentId = matching?.agent ?? current.agent;
  const label = AGENTS.find((entry) => entry.id === agentId)?.label ?? agentId;
  const error = read(actionError);
  const heading =
    matching?.state === 'not-started' ? `${label} has not started. Check its terminal.` : `${label} started`;
  return (
    <Stack gap="md">
      <Heading>{heading}</Heading>
      {error !== null ? <Text tone="danger">{error}</Text> : null}
      <Row gap="sm">
        <Button onPress={() => void showTerminal(current.path)}>Show terminal</Button>
        <Button variant="ghost" onPress={backToDocument}>
          Back to the document
        </Button>
      </Row>
    </Stack>
  );
}

function workspaceLabel({ name, branch }: { name: string; branch: string }): string {
  return name === branch ? name : `${name} (${branch})`;
}

export default function Panel() {
  const current = read(view);
  const error = read(viewError);
  const startedState = read(started);
  const confirmState = read(confirm);
  const path = read(openPath);

  if (current === null) {
    return error !== null ? <ViewFailed message={error} /> : <Spinner label="Loading plans" />;
  }
  if (current.state === 'none') {
    return <EmptyState title="Open a workspace to see its plans." />;
  }
  if (current.state === 'remote') {
    return <EmptyState title="Remote workspaces are not supported yet." />;
  }
  if (startedState !== null) return <StartedView />;
  if (confirmState !== null) return <Confirmation />;
  if (path !== null) {
    const doc = current.docs.find((entry) => entry.path === path);
    if (doc) return <DocumentView current={current} doc={doc} />;
  }
  return <ListView current={current} />;
}
