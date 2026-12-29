import { test } from 'node:test';
import { assert, hostError, mockHost, mount } from 'orca/testing';
import type { View } from './model';
import * as panel from './panel';

async function flush(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
}

test('requests plans.view every 60 seconds until unmounted', async (t) => {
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
  const view = await mount(panel, { host });
  assert.equal(requests, 0);

  t.mock.timers.tick(60_000);
  await flush();
  assert.equal(requests, 1);

  t.mock.timers.tick(60_000);
  await flush();
  assert.equal(requests, 2);

  await view.unmount();
  t.mock.timers.tick(60_000);
  await flush();
  assert.equal(requests, 2);
  assert.deepEqual(view.errors, []);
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
  const view = await mount(panel, { host });

  t.mock.timers.tick(60_000);
  await flush();
  assert.equal(requests, 1);
  assert.deepEqual(view.errors, []);

  fail = false;
  t.mock.timers.tick(60_000);
  await flush();
  assert.equal(requests, 2);
  assert.deepEqual(view.errors, []);
  await view.unmount();
});
