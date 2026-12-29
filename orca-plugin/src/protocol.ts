import type { AgentId, DocBody, View } from './model.js';

declare module 'orca' {
  interface PluginRequests {
    'plans.view': { output: View };
    'plans.body': { input: { workspaceId: string; path: string }; output: DocBody };
    'plans.prompt': {
      input: { workspaceId: string; path: string };
      output: { prompt: string; agent: AgentId };
    };
    'plans.launch': {
      input: { workspaceId: string; path: string; agent: AgentId };
      output: { terminalId: string };
    };
    'plans.open': { input: { workspaceId: string; path: string }; output: { ok: true } };
    'plans.terminal': { input: { path: string }; output: { ok: true } };
  }
  interface PluginPanelEvents {
    'plans.changed': Record<string, never>;
  }
}
