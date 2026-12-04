import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadDocs } from './docs.js';

// Built React app (vite build → dist/web), next to this file's dist/src.
export const WEB_DIR = fileURLToPath(new URL('../web/', import.meta.url));

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

// opener: opens a doc in the OS default app; injectable so tests don't launch anything.
export interface ServeOptions {
  port?: number;
  webDir?: string;
  tries?: number;
  opener?: (file: string) => void;
}

function osOpen(file: string): void {
  const [cmd, args] =
    process.platform === 'darwin'
      ? ['open', [file]]
      : process.platform === 'win32'
        ? ['cmd', ['/c', 'start', '""', file]]
        : ['xdg-open', [file]];
  spawn(cmd, args, { detached: true, stdio: 'ignore' })
    .on('error', () => {})
    .unref();
}

// Server-sent events: one "change" per burst of writes in plans/ or specs/, so open pages refresh live.
function watchDocs(root: string, server: http.Server): Set<http.ServerResponse> {
  const clients = new Set<http.ServerResponse>();
  let timer: NodeJS.Timeout | undefined;
  const watchers: fs.FSWatcher[] = [];
  for (const dir of ['plans', 'specs']) {
    try {
      watchers.push(
        fs.watch(path.join(root, 'docs/superpowers', dir), () => {
          clearTimeout(timer);
          timer = setTimeout(() => {
            for (const c of clients) c.write('data: change\n\n');
          }, 150);
        }),
      );
    } catch {
      /* the directory may not exist */
    }
  }
  server.on('close', () => {
    clearTimeout(timer);
    for (const w of watchers) w.close();
  });
  return clients;
}

// Serves the docs API and the web app on loopback only. Retries the next port when one is taken.
export async function serve(root: string, opts: ServeOptions = {}): Promise<{ server: http.Server; url: string }> {
  const webDir = path.resolve(opts.webDir ?? WEB_DIR);
  let port = opts.port ?? 4747;
  const ctx = { root, webDir, opener: opts.opener ?? osOpen, clients: new Set<http.ServerResponse>() };
  const server = http.createServer((req, res) => handle(ctx, server, req, res));
  for (let left = opts.tries ?? 10; ; left--) {
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => {
          server.off('error', reject);
          resolve();
        });
      });
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EADDRINUSE' || left <= 1 || port === 0) throw err;
      port++;
    }
  }
  ctx.clients = watchDocs(root, server);
  const { port: bound } = server.address() as { port: number };
  return { server, url: `http://127.0.0.1:${bound}/` };
}

interface Ctx {
  root: string;
  webDir: string;
  opener: (file: string) => void;
  clients: Set<http.ServerResponse>;
}

function handle(
  { root, webDir, opener, clients }: Ctx,
  server: http.Server,
  req: http.IncomingMessage,
  res: http.ServerResponse,
): void {
  const send = (code: number, body: string | Buffer, type = 'text/plain; charset=utf-8') => {
    res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
    res.end(body);
  };
  // Reject foreign Host headers so a web page cannot read local docs via DNS rebinding.
  const { port } = server.address() as { port: number };
  const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
  if (!hosts.includes(req.headers.host ?? '')) return send(403, 'Forbidden host');
  if (req.method === 'POST' && req.url === '/api/open') {
    // Cross-site pages can't send JSON without a preflight we never answer, and their Origin isn't ours.
    if (
      !hosts.some((h) => req.headers.origin === `http://${h}`) ||
      !req.headers['content-type']?.startsWith('application/json')
    )
      return send(403, 'Forbidden');
    let body = '';
    req.on('data', (c) => {
      body += c;
    });
    req.on('end', () => {
      let rel: unknown;
      try {
        rel = JSON.parse(body).path;
      } catch {
        return send(400, 'Bad request');
      }
      const doc = loadDocs(root).find((d) => path.relative(root, d.path) === rel); // only files spview lists
      if (!doc) return send(404, 'Unknown doc');
      opener(path.resolve(doc.path));
      send(204, '');
    });
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(405, 'Method not allowed');

  let pathname: string;
  try {
    pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname);
  } catch {
    return send(400, 'Bad request');
  }

  if (pathname === '/api/events') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
    res.write(': connected\n\n');
    clients.add(res);
    req.on('close', () => clients.delete(res));
    return;
  }

  if (pathname === '/api/docs') {
    // Read fresh on every request so edits show up on refresh.
    const docs = loadDocs(root).map((d) => ({ ...d, path: path.relative(root, d.path) }));
    return send(200, JSON.stringify({ root: path.resolve(root), docs }), 'application/json'); // absolute: prompts name the watched file
  }

  const file = path.join(webDir, pathname);
  if (file !== webDir && !file.startsWith(webDir + path.sep)) return send(403, 'Forbidden');
  const target = fs.existsSync(file) && fs.statSync(file).isFile() ? file : path.join(webDir, 'index.html'); // SPA fallback
  if (!fs.existsSync(target)) return send(500, 'Web app is not built. Run `npm run build`.');
  send(200, fs.readFileSync(target), TYPES[path.extname(target)] ?? 'application/octet-stream');
}
