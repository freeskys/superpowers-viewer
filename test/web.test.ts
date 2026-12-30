import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { serve } from '../src/web.js';
import { makeRepo } from './fixture.js';

function webDir(withIndex = true): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spview-web-'));
  if (withIndex) {
    fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><title>app</title>');
    fs.mkdirSync(path.join(dir, 'assets'));
    fs.writeFileSync(path.join(dir, 'assets', 'app.js'), 'console.log(1)');
  }
  return dir;
}

// Raw request so tests can send odd paths and Host headers that fetch() would normalise.
function get(url: string, reqPath: string, opts: { host?: string; method?: string } = {}) {
  const { port } = new URL(url);
  return new Promise<{ status: number; type: string; body: string }>((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: reqPath,
        method: opts.method ?? 'GET',
        headers: { host: opts.host ?? `127.0.0.1:${port}` },
      },
      (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => resolve({ status: res.statusCode!, type: String(res.headers['content-type']), body }));
      },
    );
    req.on('error', reject);
    req.end();
  });
}

test('serves the docs API with repo-relative paths, read fresh per request', async (t) => {
  const root = makeRepo();
  const { server, url } = await serve(root, { port: 0, webDir: webDir() });
  t.after(() => server.close());
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/$/);

  let r = await get(url, '/api/docs');
  assert.equal(r.status, 200);
  assert.match(r.type, /application\/json/);
  const data = JSON.parse(r.body);
  assert.equal(data.root, root);
  assert.deepEqual(
    data.docs.map((d: { status: string }) => d.status),
    ['in-progress', 'todo', 'unknown', 'done'],
  );
  assert.equal(data.docs[0].path, path.join('docs', 'superpowers', 'plans', '2026-01-01-alpha.md'));

  fs.writeFileSync(path.join(root, 'docs/superpowers/plans/2026-03-01-new.md'), '# New\n');
  r = await get(url, '/api/docs');
  assert.equal(JSON.parse(r.body).docs.length, 5);
});

test('serves static files, falls back to index.html, and blocks traversal and bad input', async (t) => {
  const { server, url } = await serve(makeRepo(), { port: 0, webDir: webDir() });
  t.after(() => server.close());

  const asset = await get(url, '/assets/app.js');
  assert.equal(asset.status, 200);
  assert.match(asset.type, /text\/javascript/);
  for (const p of ['/', '/some/client/route']) {
    const r = await get(url, p);
    assert.equal(r.status, 200);
    assert.match(r.body, /<title>app/);
  }
  assert.equal((await get(url, '/../../etc/passwd')).status, 200); // URL parser normalises to /etc/passwd → SPA fallback
  assert.equal((await get(url, '/%2e%2e/%2e%2e/etc/passwd')).status, 200); // dot segments normalised too
  assert.equal((await get(url, '/..%2f..%2f..%2fetc%2fpasswd')).status, 403); // encoded slashes survive parsing: blocked
  assert.equal((await get(url, '/%E0%A4%A')).status, 400);
  assert.equal((await get(url, '/api/docs', { method: 'POST' })).status, 405);
  assert.equal((await get(url, '/api/docs', { host: 'evil.example:80' })).status, 403);
  const { port } = new URL(url);
  assert.equal((await get(url, '/api/docs', { host: `localhost:${port}` })).status, 200);
});

test('reports a missing web build and unknown file types', async (t) => {
  const dir = webDir(false);
  fs.writeFileSync(path.join(dir, 'data.bin'), 'x');
  const { server, url } = await serve(makeRepo(), { port: 0, webDir: dir });
  t.after(() => server.close());
  const r = await get(url, '/');
  assert.equal(r.status, 500);
  assert.match(r.body, /npm run build/);
  assert.match((await get(url, '/data.bin')).type, /octet-stream/);
});

test('moves to the next port when the requested one is taken, and gives up after the retries', async (t) => {
  const blocker = http.createServer();
  await new Promise<void>((r) => blocker.listen(0, '127.0.0.1', r));
  t.after(() => blocker.close());
  const taken = (blocker.address() as { port: number }).port;

  const { server, url } = await serve(makeRepo(), { port: taken, webDir: webDir() });
  t.after(() => server.close());
  assert.notEqual(Number(new URL(url).port), taken);

  await assert.rejects(serve(makeRepo(), { port: taken, webDir: webDir(), tries: 1 }), /EADDRINUSE/);
});

function post(url: string, body: string, headers: Record<string, string>) {
  const { port } = new URL(url);
  return new Promise<number>((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: '/api/open',
        method: 'POST',
        headers: { host: `127.0.0.1:${port}`, ...headers },
      },
      (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode!));
      },
    );
    req.on('error', reject);
    req.end(body);
  });
}

test('POST /api/open opens only listed docs, only from our own origin with JSON', async (t) => {
  const root = makeRepo();
  const opened: string[] = [];
  const { server, url } = await serve(root, { port: 0, webDir: webDir(), opener: (f) => opened.push(f) });
  t.after(() => server.close());
  const origin = url.slice(0, -1);
  const json = { 'content-type': 'application/json', origin };
  const rel = path.join('docs', 'superpowers', 'plans', '2026-01-01-alpha.md');

  assert.equal(await post(url, JSON.stringify({ path: rel }), json), 204);
  assert.deepEqual(opened, [path.join(root, rel)]);
  assert.equal(await post(url, JSON.stringify({ path: rel }), { ...json, origin: 'http://evil.example' }), 403);
  assert.equal(await post(url, JSON.stringify({ path: rel }), { origin, 'content-type': 'text/plain' }), 403);
  assert.equal(await post(url, JSON.stringify({ path: '../../etc/passwd' }), json), 404);
  assert.equal(await post(url, JSON.stringify({ path: 'docs/superpowers/specs/notes.txt' }), json), 404);
  assert.equal(await post(url, '{nope', json), 400);
  assert.equal(opened.length, 1);
});

test('GET /api/events pushes a change when a doc is written', { timeout: 10_000 }, async (t) => {
  const root = makeRepo();
  const { server, url } = await serve(root, { port: 0, webDir: webDir() });
  let writes: NodeJS.Timeout | undefined;
  t.after(() => {
    clearInterval(writes);
    server.closeAllConnections();
    server.close();
  });
  // macOS can miss a write made while the watcher is starting, so write until the change arrives.
  const write = () =>
    fs.writeFileSync(path.join(root, 'docs/superpowers/plans/2026-01-02-beta.md'), '# Beta\n- [x] done\n');
  const { port } = new URL(url);
  const got = await new Promise<string>((resolve, reject) => {
    http
      .get({ host: '127.0.0.1', port, path: '/api/events', headers: { host: `127.0.0.1:${port}` } }, (res) => {
        assert.match(String(res.headers['content-type']), /text\/event-stream/);
        let buf = '';
        res.on('data', (c) => {
          buf += c;
          if (!writes && buf.includes(': connected')) {
            write();
            writes = setInterval(write, 500);
          }
          if (buf.includes('data: change')) {
            resolve(buf);
            res.destroy();
          }
        });
      })
      .on('error', reject);
  });
  assert.match(got, /data: change\n\n/);
});

test('multi-repository API lists and opens only child documents', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spview-multi-web-'));
  const rel = 'repo/docs/superpowers/plans/feature.md';
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), '# Feature\n');
  const opened: string[] = [];
  const { server, url } = await serve(root, { port: 0, webDir: webDir(), opener: (file) => opened.push(file) });
  t.after(() => server.close());
  const data = JSON.parse((await get(url, '/api/docs')).body);
  assert.equal(data.docs[0].title, '[repo] Feature');
  assert.equal(data.docs[0].path, rel);
  const headers = { 'content-type': 'application/json', origin: url.slice(0, -1) };
  assert.equal(await post(url, JSON.stringify({ path: rel }), headers), 204);
  assert.deepEqual(opened, [path.join(root, rel)]);
  assert.equal(await post(url, JSON.stringify({ path: '../outside.md' }), headers), 404);
});
