import { primaryAction } from './shared/status.js';
import type { Doc } from './shared/status.js';

export const AGENTS = [
  { id: 'claude', label: 'Claude' },
  { id: 'codex', label: 'Codex' },
  { id: 'opencode', label: 'OpenCode' },
] as const;
export type AgentId = (typeof AGENTS)[number]['id'];

export interface DocSummary extends Doc {
  body: ''; // stays in the worker; `body` keeps groupDocs usable in the panel
  steps: { done: number; total: number };
}

export interface Run {
  agent: AgentId;
  state: 'starting' | 'working' | 'needs-you' | 'idle' | 'not-started';
  terminalId: string | null; // null while agent.launch is pending
}

export type View =
  | { state: 'none' }
  | { state: 'remote'; name: string }
  | {
      state: 'ready';
      workspace: { id: string; name: string; branch: string };
      docs: DocSummary[];
      runs: Record<string, Run>; // by absolute document path
    };

export interface DocBody {
  text: string;
  truncated: boolean;
}

export type Action = { kind: 'execute' } | { kind: 'create' } | { kind: 'open'; path: string } | null;

export function actionFor(doc: DocSummary, docs: DocSummary[]): Action {
  if (doc.kind === 'plan' && doc.status === 'done') return null;
  const action = primaryAction(doc, docs);
  if (!action) return null;
  return action.kind === 'open' ? { kind: 'open', path: action.plan.path } : { kind: action.kind };
}
