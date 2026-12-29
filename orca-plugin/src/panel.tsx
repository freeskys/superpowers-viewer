import { Heading, plugin, type PanelContext } from 'orca';

const KEEP_ALIVE_MS = 60_000; // Orca stops a worker idle for 5 minutes; the open panel pings it.

export function setup(ctx: PanelContext): void {
  const timer = setInterval(() => {
    void plugin.request('plans.view').catch(() => {});
  }, KEEP_ALIVE_MS);
  ctx.subscriptions.push({ dispose: () => clearInterval(timer) });
}

export default function Panel() {
  return <Heading>Plans and specs</Heading>;
}
