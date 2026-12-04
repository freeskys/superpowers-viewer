import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { makeRepo } from './fixture.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const spview = (...args: string[]) =>
  spawnSync(process.execPath, ['--enable-source-maps', cli, ...args], { encoding: 'utf8' });

test('defaults to the current directory', () => {
  const r = spawnSync(process.execPath, [cli], { encoding: 'utf8', cwd: makeRepo() });
  assert.equal(r.status, 0);
  assert.equal(r.stdout.trim().split('\n').length, 4);
});

test('--help and -h print usage with both modes', () => {
  for (const flag of ['--help', '-h']) {
    const r = spview(flag);
    assert.equal(r.status, 0);
    assert.match(r.stdout, /Usage: spview \[repo-dir\] \[--tui \| --web/);
  }
});

test('missing docs dir exits 1 with a message', () => {
  const r = spview('/definitely/not/here');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /No Markdown docs found/);
});

test('piped output lists docs as TSV in status order', () => {
  const r = spview(makeRepo());
  assert.equal(r.status, 0);
  const rows = r.stdout
    .trim()
    .split('\n')
    .map((l) => l.split('\t'));
  assert.deepEqual(
    rows.map((c) => c[0]),
    ['In Progress', 'Todo', 'No Status', 'Done'],
  );
  assert.deepEqual(rows[0], ['In Progress', 'plan', 'docs/superpowers/plans/2026-01-01-alpha.md', 'Alpha Plan']);
  assert.equal(rows[2][3], '2026-01-04-delta');
});

test('rejects bad flag combinations', () => {
  const cases: [string[], RegExp][] = [
    [['--tui', '--web'], /choose one of --tui or --web/],
    [['--web', '--port', 'abc'], /invalid --port "abc"/],
    [['--web', '--port', '70000'], /invalid --port/],
    [['--port', '5000'], /--port only applies to --web/],
    [['a', 'b'], /at most one repo-dir/],
    [['--nope'], /Unknown option/],
    [['--tui', makeRepo()], /--tui needs an interactive terminal/],
  ];
  for (const [args, msg] of cases) {
    const r = spview(...args);
    assert.equal(r.status, 1, args.join(' '));
    assert.match(r.stderr, msg);
  }
});

test('--web starts a loopback server that serves the docs API', async () => {
  const child = spawn(process.execPath, ['--enable-source-maps', cli, makeRepo(), '--web', '--port', '0']);
  try {
    const url = await new Promise<string>((resolve, reject) => {
      let out = '';
      child.stdout.on('data', (c) => {
        out += c;
        const m = out.match(/http:\/\/127\.0\.0\.1:\d+\//);
        if (m) resolve(m[0]);
      });
      child.on('exit', (code) => reject(new Error(`exited ${code}`)));
    });
    const res = await fetch(new URL('api/docs', url));
    assert.equal(res.status, 200);
    assert.equal(((await res.json()) as { docs: unknown[] }).docs.length, 4);
  } finally {
    child.kill();
  }
});
