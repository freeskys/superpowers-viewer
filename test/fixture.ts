import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Temp repo with one doc per status group, plus a long plan for scrolling.
export function makeRepo(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spview-'));
  const write = (rel: string, body: string) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), body);
  };
  const long = Array.from({ length: 120 }, (_, i) => `line ${i}`).join('\n');
  write(
    'docs/superpowers/plans/2026-01-01-alpha.md',
    `# Alpha Plan\n\n- [x] one\n- [ ] two\n\n\`\`\`sh\n# not a heading\n\`\`\`\n${long}\n`,
  );
  write('docs/superpowers/plans/2026-01-02-beta.md', '# Beta Plan\n\n> **Status: NOT IMPLEMENTED.**\n');
  write('docs/superpowers/specs/2026-01-03-gamma.md', '---\nstatus: done\n---\n# Gamma Spec\n');
  write('docs/superpowers/specs/2026-01-04-delta.md', 'no title, no status\n');
  write('docs/superpowers/specs/notes.txt', 'ignored');
  return root;
}
