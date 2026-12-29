import type { JsonValue, OrcaWorkerApi } from 'orca/worker';
import { createPlans, PlansError } from './plans.js';

let dispose = (): void => {};

function text(input: unknown, field: string): string {
  const value = input && typeof input === 'object' ? (input as Record<string, unknown>)[field] : undefined;
  if (typeof value !== 'string') throw new PlansError('invalid_params', `Invalid ${field}.`);
  return value;
}

function failure(error: unknown): PlansError {
  if (error instanceof PlansError) return error;
  return new PlansError('action_failed', error instanceof Error ? error.message : String(error));
}

async function guard<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error: unknown) {
    throw failure(error);
  }
}

export default function activate(orca: OrcaWorkerApi): void {
  const plans = createPlans({
    call: (method, params) =>
      (orca.host.call as unknown as (method: string, params?: object) => Promise<unknown>)(method, params),
    get: (key) => orca.storage.get(key),
    set: (key, value) => orca.storage.set(key, value as JsonValue),
    now: () => Date.now(),
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    changed: () => orca.panels.post('plans.changed', {}),
  });
  dispose = plans.dispose;

  orca.panels.handle('plans.view', () => guard(() => plans.view()));
  orca.panels.handle('plans.body', (input) => guard(() => plans.body(text(input, 'workspaceId'), text(input, 'path'))));
  orca.panels.handle('plans.prompt', (input) =>
    guard(() => plans.prompt(text(input, 'workspaceId'), text(input, 'path'))),
  );
  orca.panels.handle('plans.launch', (input) =>
    guard(() => plans.launch(text(input, 'workspaceId'), text(input, 'path'), text(input, 'agent'))),
  );
  orca.panels.handle('plans.open', (input) =>
    guard<{ ok: true }>(async () => {
      await plans.openInEditor(text(input, 'workspaceId'), text(input, 'path'));
      return { ok: true };
    }),
  );
  orca.panels.handle('plans.terminal', (input) =>
    guard<{ ok: true }>(async () => {
      await plans.showTerminal(text(input, 'path'));
      return { ok: true };
    }),
  );

  orca.events.on('workspace.changed', () => {
    orca.panels.post('plans.changed', {});
  });
  orca.events.on('agent.status.changed', async (payload) => {
    try {
      await plans.agentChanged(payload.terminalId, payload.state);
    } catch {
      // A failed storage read or save must not stop the worker; panels still refresh.
    }
    orca.panels.post('plans.changed', {});
  });
}

export function deactivate(): void {
  dispose();
  dispose = () => {};
}
