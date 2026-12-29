import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('the plugin ships current copies of the shared modules', () => {
  for (const f of ['docs.ts', 'status.ts'])
    assert.equal(
      fs.readFileSync(`orca-plugin/src/shared/${f}`, 'utf8'),
      fs.readFileSync(`src/${f}`, 'utf8'),
      `${f} is stale: run npm run sync:orca`,
    );
});
