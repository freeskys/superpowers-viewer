import fs from 'node:fs';
import path from 'node:path';
import { linkSpecs, parseStatus, sortDocs, type Doc } from './status.js';

export * from './status.js';

export function loadDocs(root: string): Doc[] {
  const docs: Doc[] = [];
  for (const kind of ['plan', 'spec'] as const) {
    const dir = path.join(root, 'docs', 'superpowers', `${kind}s`);
    if (!fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(dir)) {
      if (!name.endsWith('.md')) continue;
      const file = path.join(dir, name);
      const body = fs.readFileSync(file, 'utf8');
      const title = body.match(/^# (.+)$/m)?.[1].trim() ?? name.replace(/\.md$/, '');
      docs.push({ kind, name, path: file, title, status: parseStatus(body), body });
    }
  }
  return sortDocs(linkSpecs(docs));
}
