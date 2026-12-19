#!/usr/bin/env node
import path from 'node:path';
import { parseArgs } from 'node:util';
import { loadDocs, LABELS } from './docs.js';
import { run } from './tui.js';
import { serve } from './web.js';

const USAGE = `Usage: spview [repo-dir] [--tui | --web [--port <n>]]

Browse Superpowers plans and specs in docs/superpowers/{plans,specs},
or in immediate child repositories.

  --tui         Terminal viewer (default)
  --web         Serve a web viewer on http://127.0.0.1 (default port 4747)
  --port <n>    Port for --web; the next free port is used if it is taken
  -h, --help    Show this help

Defaults to the current directory. When output is not a terminal and --web is
not given, prints a tab-separated list (status, kind, path, title) instead.`;

function fail(msg: string): never {
  console.error(`spview: ${msg}\n\n${USAGE}`);
  process.exit(1);
}

let args;
try {
  args = parseArgs({
    allowPositionals: true,
    options: {
      tui: { type: 'boolean' },
      web: { type: 'boolean' },
      port: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
} catch (err) {
  fail((err as Error).message);
}
const { values, positionals } = args;
if (values.help) {
  console.log(USAGE);
  process.exit(0);
}
if (values.tui && values.web) fail('choose one of --tui or --web');
if (positionals.length > 1) fail('expected at most one repo-dir');
const port = values.port === undefined ? undefined : Number(values.port);
if (port !== undefined && !(Number.isInteger(port) && port >= 0 && port <= 65535))
  fail(`invalid --port "${values.port}"`);
if (port !== undefined && !values.web) fail('--port only applies to --web');

const root = path.resolve(positionals[0] ?? '.');
const docs = loadDocs(root);
if (!docs.length) {
  console.error(
    `No Markdown docs found in ${path.join(root, 'docs', 'superpowers', '{plans,specs}')} or immediate child repositories`,
  );
  process.exit(1);
}

if (values.web) {
  const { url } = await serve(root, { port });
  console.log(`spview web viewer for ${root}\n\n  ${url}\n\nPress Ctrl+C to stop.`);
} else if (!process.stdin.isTTY || !process.stdout.isTTY) {
  if (values.tui) fail('--tui needs an interactive terminal');
  for (const d of docs) console.log([LABELS[d.status], d.kind, path.relative(root, d.path), d.title].join('\t'));
} else {
  run(root, docs);
}
