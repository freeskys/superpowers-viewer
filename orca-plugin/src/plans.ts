import { loadDocs, watchDocs } from './shared/docs.js';
import { progress } from './shared/status.js';
import type { DocBody, DocSummary, Run, View } from './model.js';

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

export function createPlans(host: PlansHost): {
  view(): Promise<View>;
  body(workspaceId: string, path: string): Promise<DocBody>;
  dispose(): void;
} {
  let watched: string | null = null;
  let stop: (() => void) | null = null;
  let request = 0; // only the latest view() or dispose() may touch the watcher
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
      return {
        state: 'ready',
        workspace: { id: workspace.id, name: workspace.name, branch: workspace.branch ?? context.branch },
        docs,
        runs,
      };
    },

    async body(workspaceId, path) {
      const found = await resolve(host);
      if (found.state !== 'ready')
        throw new PlansError(
          'conflict',
          found.state === 'remote' ? 'Remote workspaces are not supported yet.' : 'No focused workspace.',
        );
      if (found.workspace.id !== workspaceId) throw new PlansError('conflict', 'The focused workspace changed.');
      const doc = loadDocs(found.workspace.path).find((d) => d.path === path);
      if (!doc) throw new PlansError('invalid_params', 'That document is not listed in this workspace.');
      return clip(doc.body);
    },

    dispose() {
      request++;
      unwatch();
    },
  };
}
