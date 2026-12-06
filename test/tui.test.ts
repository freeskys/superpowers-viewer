import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { loadDocs } from '../src/docs.js';
import { run, parseInput, selectedText, wrap, type IO } from '../src/tui.js';
import { makeRepo } from './fixture.js';

process.setMaxListeners(60); // each run() adds one process 'exit' restore hook

const K = {
  up: '\x1b[A',
  down: '\x1b[B',
  right: '\x1b[C',
  left: '\x1b[D',
  pageup: '\x1b[5~',
  pagedown: '\x1b[6~',
  home: '\x1b[H',
  end: '\x1b[F',
  tab: '\t',
  enter: '\r',
  ctrlC: '\x03',
  f5: '\x1b[15~',
  esc: '\x1b',
  bs: '\x7f',
};
const wheel = (dir: 'up' | 'down', x: number, y: number) => `\x1b[<${dir === 'up' ? 64 : 65};${x};${y}M`;
const click = (x: number, y: number) => `\x1b[<0;${x};${y}M\x1b[<0;${x};${y}m`;
const strip = (s: string) => s.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '');

// Every TUI the tests start, quit at the end (ctrl+c works in any state) so their file watchers close:
// on Node 22 / Linux, unref() does not release a recursive fs.watch, and the test process would never exit.
const started: NodeJS.ReadStream[] = [];
after(() => {
  for (const input of started) input.emit('data', Buffer.from('\x03'));
});

// list/unfold: most tests predate kanban being the default view and Done being folded, so start in the list with every group open.
function start(root = makeRepo(), cols = 100, rows = 20, unfold = true, list = true) {
  let buf = '';
  const input = Object.assign(new EventEmitter(), {
    setRawMode: () => input,
    pause: () => input,
    resume: () => input,
  }) as unknown as NodeJS.ReadStream;
  const output = Object.assign(new EventEmitter(), {
    columns: cols,
    rows,
    write: (s: string) => {
      buf += s;
      return true;
    },
  }) as unknown as NodeJS.WriteStream;
  const codes: number[] = [];
  const copied: string[] = [];
  const io: IO = {
    input,
    output,
    exit: (c) => codes.push(c),
    copy: (text) => {
      copied.push(text);
      return 'test clipboard';
    },
  };
  run(root, loadDocs(root), io);
  started.push(input);
  if (list) input.emit('data', Buffer.from('1'));
  if (unfold) input.emit('data', Buffer.from('C'));
  return {
    root,
    codes,
    copied,
    output,
    raw: () => buf,
    writes: () => buf.length,
    // Last full frame drawn, with ANSI removed.
    screen: () => strip(buf.slice(buf.lastIndexOf('\x1b[H'))),
    press: (...keys: string[]) => {
      for (const k of keys) input.emit('data', Buffer.from(k));
    },
  };
}

// Screen rows: 0 header, 1 pane titles, 2.. panes, last footer. Mouse y = row index + 1.
const lines = (screen: string) => screen.split('\r\n');
const titles = (screen: string) => lines(screen)[1];
const footer = (screen: string) => lines(screen).at(-1)!;
const leftOf = (screen: string, row: number) => lines(screen)[row].split('│')[0];
const leftPanel = (screen: string) =>
  lines(screen)
    .slice(2, -1)
    .map((l) => leftOf(l, 0))
    .join('\n');
const rowOf = (screen: string, text: string) => lines(screen).findIndex((l) => leftOf(l, 0).includes(text));

async function waitForFrame(t: ReturnType<typeof start>, pattern: RegExp): Promise<void> {
  for (let i = 0; i < 40 && !pattern.test(t.screen()); i++) await new Promise((r) => setTimeout(r, 50));
  assert.match(t.screen(), pattern);
}

function linkedRepo(): string {
  const root = makeRepo();
  fs.appendFileSync(path.join(root, 'docs/superpowers/plans/2026-01-01-alpha.md'), '\n**Spec:** 2026-01-03-gamma.md\n');
  return root;
}

test('linked List members share a status section and stay visible when only the plan matches', () => {
  const t = start(linkedRepo());
  assert.match(leftPanel(t.screen()), /In Progress \(2\)[^\n]*\n[^\n]*Gamma Spec[^\n]*\n[^\n]*Alpha Plan/);
  assert.doesNotMatch(leftPanel(t.screen()), /Done/);
  t.press('j');
  assert.match(titles(t.screen()), /plan · In Progress · .*alpha/);
  t.press('/', 'Alpha', K.enter, ']', ']');
  assert.match(titles(t.screen()), /Docs 2\/2\s+\/Alpha.*alpha/);
  t.press('[');
  assert.match(titles(t.screen()), /Docs 1\/2\s+\/Alpha.*spec · Done · .*gamma/);
  assert.match(footer(t.screen()), /\[\/\].*Spec.*Plan/i);
  t.press(click(4, rowOf(t.screen(), 'Alpha Plan') + 1));
  assert.match(titles(t.screen()), /Docs 2\/2\s+\/Alpha.*alpha/);
  t.press(K.esc, 'j');
  assert.match(titles(t.screen()), /beta/);
  assert.doesNotMatch(footer(t.screen()), /\[\/\]/);
});

test('one Kanban card previews both linked members and switches the active action', () => {
  const t = start(linkedRepo(), 110, 20, false, false);
  assert.match(t.screen(), /In Progress \(1\)/);
  assert.match(t.screen(), /Done \(0\)/);
  assert.match(t.screen(), /Gamma Spec/);
  assert.doesNotMatch(t.screen(), /Alpha Plan/);
  t.press('/', 'Alpha', K.enter, click(40, 4), 'm');
  assert.match(titles(t.screen()), /spec · Done · .*gamma.*raw/);
  assert.match(footer(t.screen()), /\[\/\].*Spec.*Plan/i);
  t.press(']', K.pagedown, 'j');
  assert.match(titles(t.screen()), /plan · In Progress · .*alpha.*raw\s+\d+%/);
  t.press('a', 'p');
  assert.deepEqual(t.copied, ['docs/superpowers/plans/2026-01-01-alpha.md']);
  t.press('z', '[', ']');
  assert.match(titles(t.screen()), /plan · In Progress · .*alpha.*raw\s+Top/);
  t.press('[', 'o');
  assert.match(titles(t.screen()), /Docs 1\/2\s+\/Alpha.*spec · Done · .*gamma.*raw/);
});

test('Kanban refresh follows a moving group and falls back within it when the open member is deleted', () => {
  const t = start(linkedRepo(), 110, 20, false, false);
  t.press(K.enter, ']');
  assert.match(titles(t.screen()), /plan · In Progress · .*alpha/);
  const plan = path.join(t.root, 'docs/superpowers/plans/2026-01-01-alpha.md');
  fs.appendFileSync(plan, '\nStatus: done\n');
  t.press('r');
  assert.match(titles(t.screen()), /Done \(1\).*plan · Done · .*alpha/);
  fs.rmSync(plan);
  t.press('r');
  assert.match(titles(t.screen()), /Done \(1\).*spec · Done · .*gamma/);
  assert.match(footer(t.screen()), /next card/);
});

test('the watcher keeps an open List preview when the last linked group completes', async () => {
  const root = linkedRepo();
  fs.rmSync(path.join(root, 'docs/superpowers/plans/2026-01-02-beta.md'));
  fs.rmSync(path.join(root, 'docs/superpowers/specs/2026-01-04-delta.md'));
  const t = start(root, 110, 20, false);
  t.press(K.enter, ']');
  assert.match(titles(t.screen()), /plan · In Progress · .*alpha/);
  await new Promise((r) => setTimeout(r, 100)); // macOS FSEvents needs a moment to arm
  fs.appendFileSync(path.join(root, 'docs/superpowers/plans/2026-01-01-alpha.md'), '\nStatus: done\n');
  await waitForFrame(t, /Done \(2\)/);
  assert.match(titles(t.screen()), /Docs 2\/2.*plan · Done · .*alpha/);
  assert.match(footer(t.screen()), /\[\/\].*Spec.*Plan.*↑↓ scroll/i);
  t.press('[');
  assert.match(titles(t.screen()), /Docs 1\/2.*spec · Done · .*gamma/);
  t.press('c');
  assert.match(titles(t.screen()), /All done/);
});

test('the watcher shows the List celebration when the last standalone plan completes', async () => {
  const root = makeRepo();
  fs.rmSync(path.join(root, 'docs/superpowers/plans/2026-01-02-beta.md'));
  fs.rmSync(path.join(root, 'docs/superpowers/specs'), { recursive: true });
  const t = start(root, 110, 20, false);
  assert.match(titles(t.screen()), /plan · In Progress · .*alpha/);
  await new Promise((r) => setTimeout(r, 100)); // macOS FSEvents needs a moment to arm
  fs.appendFileSync(path.join(root, 'docs/superpowers/plans/2026-01-01-alpha.md'), '\nStatus: done\n');
  await waitForFrame(t, /Done \(1\)/);
  assert.match(titles(t.screen()), /All done/);
});

test('the watcher keeps the Kanban preview open when its only matching member is deleted', async () => {
  const t = start(linkedRepo(), 110, 20, false, false);
  t.press('/', 'Alpha', K.enter, K.enter, ']');
  assert.match(titles(t.screen()), /plan · In Progress · .*alpha/);
  assert.match(footer(t.screen()), /clear filter/);
  await new Promise((r) => setTimeout(r, 100)); // macOS FSEvents needs a moment to arm
  fs.rmSync(path.join(t.root, 'docs/superpowers/plans/2026-01-01-alpha.md'));
  await waitForFrame(t, /3 docs/);
  assert.match(titles(t.screen()), /Done \(1\).*spec · Done · .*gamma/);
  assert.match(footer(t.screen()), /next card/);
  assert.doesNotMatch(footer(t.screen()), /clear filter/);
  t.press('o');
  assert.match(titles(t.screen()), /Docs 3\/3.*spec · Done · .*gamma/);
});

function sharedPlanRepo(): string {
  const root = linkedRepo();
  fs.writeFileSync(
    path.join(root, 'docs/superpowers/specs/2026-02-01-zeta.md'),
    '# Zeta Spec\n\nStatus: done\n\n**Plan:** 2026-01-01-alpha.md\n',
  );
  return root;
}

test('the watcher preserves a matching spec filter when deletion splits the group', async () => {
  const t = start(sharedPlanRepo(), 110, 20, false, false);
  t.press('/', 'Gamma', K.enter, K.enter, '[');
  assert.match(titles(t.screen()), /plan · In Progress · .*alpha/);
  await new Promise((r) => setTimeout(r, 100)); // macOS FSEvents needs a moment to arm
  fs.rmSync(path.join(t.root, 'docs/superpowers/plans/2026-01-01-alpha.md'));
  await waitForFrame(t, /4 docs/);
  assert.match(titles(t.screen()), /Done \(1\).*spec · Done · .*gamma/);
  t.press('o');
  assert.match(titles(t.screen()), /Docs 1\/1\s+\/Gamma.*spec · Done · .*gamma/);
});

test('the watcher retains the active spec when its linked plan was the only filter match', async () => {
  const t = start(sharedPlanRepo(), 110, 20, false, false);
  t.press('/', 'Alpha', K.enter, K.enter, ']');
  assert.match(titles(t.screen()), /spec · Done · .*gamma/);
  assert.match(footer(t.screen()), /clear filter/);
  await new Promise((r) => setTimeout(r, 100)); // macOS FSEvents needs a moment to arm
  fs.rmSync(path.join(t.root, 'docs/superpowers/plans/2026-01-01-alpha.md'));
  await waitForFrame(t, /4 docs/);
  assert.match(titles(t.screen()), /Done \(2\).*spec · Done · .*gamma/);
  assert.match(footer(t.screen()), /next card/);
  assert.doesNotMatch(footer(t.screen()), /clear filter/);
});

test('the watcher preserves the filter when a different group still matches after deletion', async () => {
  const root = linkedRepo();
  const plans = path.join(root, 'docs/superpowers/plans');
  const linked = path.join(plans, '2026-01-01-alpha.md');
  fs.writeFileSync(linked, '# Needle Alpha\n\nStatus: in progress\n\n**Spec:** 2026-01-03-gamma.md\n');
  fs.writeFileSync(path.join(plans, '2026-01-02-beta.md'), '# Needle Beta\n\nStatus: todo\n');
  const t = start(root, 110, 20, false, false);
  t.press('/', 'Needle', K.enter, K.enter, ']');
  assert.match(titles(t.screen()), /plan · In Progress · .*alpha/);
  await new Promise((r) => setTimeout(r, 100)); // macOS FSEvents needs a moment to arm
  fs.rmSync(linked);
  await waitForFrame(t, /3 docs/);
  assert.match(titles(t.screen()), /plan · Todo · .*beta/);
  assert.match(footer(t.screen()), /clear filter/);
  t.press('o');
  assert.match(titles(t.screen()), /Docs 1\/1\s+\/Needle.*plan · Todo · .*beta/);
});

test('the preview cycles through every spec and plan in a group with a shared plan', () => {
  const root = linkedRepo();
  fs.writeFileSync(
    path.join(root, 'docs/superpowers/specs/2026-02-01-other.md'),
    '# Other Spec\n\n**Plan:** 2026-01-01-alpha.md\n',
  );
  fs.appendFileSync(path.join(root, 'docs/superpowers/plans/2026-01-02-beta.md'), '\n**Spec:** 2026-01-03-gamma.md\n');
  const t = start(root, 110, 20, false, false);
  assert.match(t.screen(), /Todo \(0\).*In Progress \(1\).*Done \(0\)/);
  t.press(K.enter);
  assert.match(footer(t.screen()), /\[\/\] 2 Specs · 2 Plans/);
  for (const name of ['other', 'gamma', 'beta', 'alpha', 'other']) {
    assert.match(titles(t.screen()), new RegExp(`-${name}\\.md`));
    t.press(']');
  }
  t.press('[', '[', '1');
  assert.match(titles(t.screen()), /Docs 4\/5.*alpha/);
  assert.match(leftPanel(t.screen()), /Other Spec\s*\n[^\n]*Gamma Spec\s*\n[^\n]*Beta Plan\s*\n[^\n]*Alpha Plan/);
});

test('parseInput splits keys and mouse events', () => {
  assert.deepEqual(
    parseInput('j\x1b[A\x1b[<65;50;3M\x1b[<64;2;4M\x1b[<0;5;6M\x1b[<0;5;6m\x1b[<66;1;1M\x1b[<1;1;1M\x1b[<32;1;1M'),
    [
      { key: 'j' },
      { key: 'up' },
      { mouse: 'down', x: 50, y: 3 },
      { mouse: 'up', x: 2, y: 4 },
      { mouse: 'click', x: 5, y: 6 },
      { mouse: 'release', x: 5, y: 6 },
      { mouse: 'drag', x: 1, y: 1 },
    ],
  );
  assert.deepEqual(parseInput('\x1bOB\x03 \t\r\x1b\x7f'), [
    { key: 'down' },
    { key: 'ctrl-c' },
    { key: 'space' },
    { key: 'tab' },
    { key: 'return' },
    { key: 'escape' },
    { key: 'backspace' },
  ]);
});

test('list view: tabs, status groups unfinished first, pane titles, mouse on', () => {
  const t = start();
  const s = t.screen();
  assert.match(lines(s)[0], /spview\s+1 List\s+2 Kanban .*4 docs/);
  const order = ['◐ In Progress (1)', '○ Todo (1)', '? No Status (1)', '✓ Done (1)'].map((h) => s.indexOf(h));
  assert.deepEqual(
    [...order].sort((a, b) => a - b),
    order,
  );
  assert.ok(order.every((i) => i >= 0));
  assert.match(titles(s), /Docs 1\/4 .*plan · In Progress · 2026-01-01-alpha\.md\s+Top/);
  assert.match(s, /# not a heading/);
  assert.match(footer(s), /↑↓ select .*\? help/);
  assert.ok(t.raw().includes('\x1b[?1006h'));
});

test('list selection moves with arrows and j/k and stops at the ends', () => {
  const t = start();
  t.press(K.up);
  assert.match(titles(t.screen()), /Docs 1\/4.*alpha/);
  t.press('j');
  assert.match(titles(t.screen()), /Docs 2\/4.*beta/);
  t.press(K.down, K.down, K.down);
  assert.match(titles(t.screen()), /Docs 4\/4.*gamma/);
  t.press('k');
  assert.match(titles(t.screen()), /delta/);
});

test('doc scrolls with page keys and shows its position', () => {
  const t = start();
  t.press(K.pagedown);
  assert.match(t.screen(), /line 1\d/);
  assert.match(titles(t.screen()), /\d+%/);
  t.press(' ', 'b', K.pageup);
  assert.match(titles(t.screen()), /Top/);
  t.press('G');
  assert.match(t.screen(), /line 119/);
  assert.match(titles(t.screen()), /Bot/);
  t.press('g');
  assert.match(titles(t.screen()), /Top/);
  t.press(K.end, K.home);
  assert.match(titles(t.screen()), /Top/);
  t.press(K.down, K.down); // short docs fit entirely
  assert.match(titles(t.screen()), /All/);
});

test('focus moves between panes; ↑↓ act on the focused pane', () => {
  const t = start();
  t.press('l');
  assert.match(footer(t.screen()), /↑↓ scroll/);
  t.press('j', 'j', K.down);
  assert.match(titles(t.screen()), /Docs 1\/4.*\d+%/); // scrolled the doc, selection unchanged
  t.press('k', K.up, 'k');
  assert.match(titles(t.screen()), /Top/);
  t.press(K.left, 'j');
  assert.match(titles(t.screen()), /Docs 2\/4/);
  t.press(K.enter, 'h', K.right);
  assert.match(footer(t.screen()), /↑↓ scroll/);
});

test('mouse wheel over the right panel scrolls the doc, not the list', () => {
  const t = start();
  t.press(wheel('down', 80, 5), wheel('down', 80, 5));
  const s = t.screen();
  assert.match(s, /line \d/);
  assert.match(titles(s), /Docs 1\/4.*\d+%/);
  assert.match(leftOf(s, 3), /Alpha Plan/);
  t.press(wheel('up', 80, 5), wheel('up', 80, 5));
  assert.match(titles(t.screen()), /Top/);
});

test('mouse wheel over the left panel scrolls the list, not the doc or selection', () => {
  const t = start(makeRepo(), 100, 8); // 5 list rows, 8 list lines
  assert.match(leftOf(t.screen(), 2), /In Progress/);
  t.press(wheel('down', 5, 4));
  const s = t.screen();
  assert.match(leftOf(s, 2), /Todo|Beta/);
  assert.match(titles(s), /Docs 1\/4.*alpha.*Top/);
  t.press(wheel('down', 5, 4), wheel('down', 5, 4));
  assert.match(leftOf(t.screen(), 6), /Gamma Spec/); // clamped at the end
  t.press(wheel('up', 5, 4), wheel('up', 5, 4), wheel('up', 5, 4));
  assert.match(leftOf(t.screen(), 2), /In Progress/);
});

test('clicking a doc selects it; clicking the doc pane focuses it; blank rows do nothing', () => {
  const t = start();
  t.press(click(4, rowOf(t.screen(), 'Gamma Spec') + 1));
  assert.match(titles(t.screen()), /spec · Done · 2026-01-03-gamma/);
  const n = t.writes();
  t.press(click(4, 19)); // blank row (group headers fold: see the folding test)
  assert.equal(t.writes(), n);
  t.press(click(80, 10));
  assert.match(footer(t.screen()), /↑↓ scroll/);
  t.press(click(4, rowOf(t.screen(), 'Beta Plan') + 1));
  assert.match(footer(t.screen()), /↑↓ select/);
  t.press(K.down);
  assert.match(titles(t.screen()), /delta/);
});

test('keyboard selection keeps the selected doc and its group header visible', () => {
  const t = start(makeRepo(), 100, 8);
  t.press(K.down, K.down, K.down);
  assert.ok(t.screen().includes('Gamma Spec'));
  t.press(K.up, K.up, K.up);
  assert.match(leftOf(t.screen(), 2), /In Progress/);
});

test('filter narrows list and kanban, keeps the selection, and clears with esc', () => {
  const t = start();
  t.press('j', '/');
  assert.match(footer(t.screen()), /^ \/▏/);
  t.press('b', 'e', 't', 'a');
  const s = t.screen();
  assert.match(titles(s), /Docs 1\/1\s+\/beta/);
  assert.ok(!s.includes('Alpha Plan'));
  t.press(K.bs, K.bs, K.bs, K.bs, 'z', ' ', 'q');
  assert.match(t.screen(), /No docs match “z q”/);
  t.press(K.f5, K.enter); // unknown key ignored while typing; enter keeps the filter
  assert.match(footer(t.screen()), /esc clear filter/);
  t.press('l', 'e', 'j'); // no doc: focus, edit and select are no-ops
  t.press('2');
  assert.match(t.screen(), /\(empty\)/);
  t.press(K.enter, 'e', '1');
  t.press(K.esc);
  assert.match(titles(t.screen()), /Docs 1\/4/);
  t.press('/', 'g', 'a', 'm', K.esc);
  assert.match(titles(t.screen()), /Docs 4\/4.*gamma/); // esc clears but keeps the matched doc selected
});

test('filter in kanban follows the matching card and survives a vanished column', () => {
  const t = start();
  t.press('2', 'l', 'l', 'l'); // No Status column
  t.press('/', 'g', 'a', 'm');
  t.press(K.enter, 'o');
  assert.match(titles(t.screen()), /Docs 1\/1.*gamma/);
  t.press('2', '/', 'z', 'z', K.esc);
  assert.match(t.screen(), /No Status \(1\)/);
});

test('help screen opens with ? and closes on any key or click', () => {
  const t = start();
  t.press('?');
  assert.match(t.screen(), /Navigation[\s\S]*filter by title/);
  assert.match(footer(t.screen()), /any key/);
  t.press('j');
  assert.match(titles(t.screen()), /Docs 1\/4/); // key closed help without moving
  t.press('?', click(5, 5));
  assert.doesNotMatch(t.screen(), /Navigation/);
  t.press('/', click(5, 5));
  assert.doesNotMatch(footer(t.screen()), /▏/);
});

test('Done starts folded in list mode; other groups start open', () => {
  const t = start(makeRepo(), 100, 20, false);
  const s = t.screen();
  assert.match(leftPanel(s), /▾ ◐ In Progress[\s\S]*▾ ○ Todo[\s\S]*▾ \? No Status[\s\S]*▸ ✓ Done \(1\)/);
  assert.doesNotMatch(leftPanel(s), /Gamma Spec/);
  t.press('j', 'j', 'j'); // stops at the last visible doc
  assert.match(titles(t.screen()), /delta/);
  t.press('2');
  assert.match(t.screen(), /Gamma Spec/); // kanban still shows every card
});

test('status groups fold like a file tree: c toggles the current group, C all, click a header', () => {
  const t = start();
  assert.match(leftOf(t.screen(), 2), /▾ ◐ In Progress \(1\)/);
  t.press('c'); // fold In Progress, which holds the open doc
  let s = t.screen();
  assert.match(leftOf(s, 2), /▸ ◐ In Progress \(1\)/);
  assert.ok(!leftPanel(s).includes('Alpha Plan'), 'docs in a folded group are hidden');
  assert.match(titles(s), /alpha/); // the open doc stays open
  t.press('k'); // nothing visible above
  assert.match(titles(t.screen()), /alpha/);
  t.press('j'); // skips the folded group's docs
  assert.match(titles(t.screen()), /beta/);

  t.press(click(4, rowOf(t.screen(), '▸ ◐ In Progress') + 1)); // click the header to unfold
  assert.ok(leftPanel(t.screen()).includes('Alpha Plan'));
  t.press(click(4, rowOf(t.screen(), '▾ ○ Todo') + 1)); // fold Todo by clicking
  s = t.screen();
  assert.match(s, /▸ ○ Todo/);
  t.press('k', 'j'); // beta is folded: j from alpha skips to delta
  assert.match(titles(t.screen()), /delta/);

  t.press('C'); // some folded → expand all
  assert.ok(['▾ ◐', '▾ ○', '▾ ?', '▾ ✓'].every((h) => t.screen().includes(h)));
  t.press('C'); // none folded → collapse all
  s = t.screen();
  assert.ok(['▸ ◐', '▸ ○', '▸ ?', '▸ ✓'].every((h) => s.includes(h)));
  assert.doesNotMatch(leftPanel(s), /Alpha Plan|Beta Plan|Gamma Spec/);
  assert.match(footer(s), /c\/C fold/);
});

test('filtering shows matches inside folded groups; opening a card reveals its group', () => {
  const t = start();
  t.press('C', '/', 'g', 'a', 'm');
  assert.ok(leftPanel(t.screen()).includes('Gamma Spec'), 'filter ignores folding');
  t.press('c'); // toggling while filtering only takes effect once the filter is cleared
  t.press(K.esc, K.esc);
  assert.doesNotMatch(leftPanel(t.screen()), /Gamma Spec/);
  t.press('2', K.left, 'o'); // open Todo's card from the kanban
  assert.match(titles(t.screen()), /beta/);
  assert.ok(leftPanel(t.screen()).includes('Beta Plan'), 'its group was unfolded');
});

test('unknown keys and stray mouse buttons do not redraw', () => {
  const t = start();
  const n = t.writes();
  t.press('z', K.f5, '\x1b[<2;5;5M', K.esc, '1');
  assert.equal(t.writes(), n);
});

test('kanban view: columns, keyboard and number keys', () => {
  const t = start();
  t.press(K.tab);
  let s = t.screen();
  assert.match(lines(s)[0], /2 Kanban/);
  for (const h of ['Todo (1)', 'In Progress (1)', 'Done (1)', 'No Status (1)']) assert.ok(s.includes(h), h);
  assert.ok(s.indexOf('Todo (1)') < s.indexOf('In Progress (1)'));
  assert.match(footer(s), /←→↑↓ move/);

  t.press(K.left, 'h', K.down, 'j', K.up, 'k', 'o');
  assert.match(titles(t.screen()), /beta/);
  assert.match(footer(t.screen()), /↑↓ scroll/); // o opens the doc focused in list view

  t.press('2', K.right, 'l', 'l', 'l', 'z', '2', '1');
  s = t.screen();
  assert.match(titles(s), /delta/);
  t.press('v', 'v', K.tab, K.tab);
  assert.match(titles(t.screen()), /delta/);
});

test('kanban cards show checklist progress', () => {
  const t = start();
  t.press('2');
  assert.match(t.screen(), /1\/2 · 2026-01-01-al/); // done/total before the (truncated) filename
  assert.doesNotMatch(t.screen(), /\d\/\d · 2026-01-02-beta/);
});

test('kanban preview pane: open, follow the cursor, scroll, close', () => {
  const t = start();
  t.press('2', K.enter);
  let s = t.screen();
  assert.match(titles(s), /plan · In Progress · 2026-01-01-alpha\.md\s+Top/);
  assert.match(s, /Alpha Plan {10}/); // body beside the board, rendered
  assert.match(footer(s), /↑↓ next card .*o open in list .*esc close/);
  assert.match(lines(s)[1], /In Progress \(1\) ›/); // board narrowed, more columns to the right

  t.press(K.pagedown);
  assert.match(titles(t.screen()), /\d+%/);
  t.press('G');
  assert.match(titles(t.screen()), /Bot/);
  t.press('b', K.pageup, 'g', K.end, K.home);
  assert.match(titles(t.screen()), /Top/);
  t.press(wheel('down', 80, 10));
  assert.match(titles(t.screen()), /\d+%/); // wheel over the preview scrolls it
  t.press(wheel('down', 5, 10)); // wheel over the board moves the cursor (In Progress has one card)
  t.press(K.left);
  s = t.screen();
  assert.match(titles(s), /beta.*All/); // preview follows the cursor, scroll reset (short doc fits)
  assert.match(s, /│ Beta Plan/);

  t.press(K.right, K.right);
  assert.match(lines(t.screen())[1], /‹ .*In Progress/); // columns hidden to the left
  assert.match(titles(t.screen()), /gamma/);

  t.press(K.esc);
  assert.match(footer(t.screen()), /enter preview/);
  assert.doesNotMatch(t.screen(), /# Gamma Spec/);
  t.press(' ', ' ');
  assert.match(footer(t.screen()), /enter preview/); // space toggles too
  t.press('z');
});

test('kanban mouse: click picks a card, wheel moves within the hovered column', () => {
  const t = start();
  t.press(K.tab);
  // 4 columns of 25 cells; Done is the third column, its first card title on screen row 4.
  t.press(click(55, 4));
  assert.match(t.screen(), /Gamma Spec/);
  assert.match(footer(t.screen()), /next card/); // click opened the preview
  t.press('o');
  assert.match(titles(t.screen()), /gamma/);
  t.press(K.tab, K.esc);
  const n = t.writes();
  t.press(click(55, 10)); // empty space below cards
  assert.equal(t.writes(), n);
  t.press(wheel('down', 5, 10), 'o'); // hover Todo column
  assert.match(titles(t.screen()), /beta/);
});

test('enter on an empty kanban column keeps the list selection', () => {
  const root = makeRepo();
  fs.rmSync(path.join(root, 'docs/superpowers/specs/2026-01-04-delta.md'));
  const t = start(root);
  t.press(K.tab);
  assert.ok(!t.screen().includes('No Status'));
  fs.rmSync(path.join(root, 'docs/superpowers/plans/2026-01-01-alpha.md'));
  t.press('r', K.right, 'o', K.enter, ' '); // In Progress column is now empty: open/preview do nothing
  assert.match(lines(t.screen())[0], /2 Kanban/);
  assert.match(footer(t.screen()), /enter preview/);
  t.press('1');
  assert.match(lines(t.screen())[0], /1 List/);
});

test('reload picks up new docs in both modes and keeps the selection', () => {
  const t = start();
  t.press('j');
  fs.writeFileSync(path.join(t.root, 'docs/superpowers/plans/2026-02-01-new.md'), '# New\n\nStatus: in progress\n');
  t.press('r');
  assert.match(lines(t.screen())[0], /5 docs/);
  assert.match(titles(t.screen()), /beta/);
  t.press(K.tab);
  fs.rmSync(path.join(t.root, 'docs/superpowers/plans/2026-02-01-new.md'));
  t.press('r');
  assert.match(lines(t.screen())[0], /4 docs/);
});

test('reload with no docs left exits with an error', () => {
  const t = start();
  const err = console.error;
  const logged: string[] = [];
  console.error = (m: string) => logged.push(m);
  try {
    fs.rmSync(path.join(t.root, 'docs'), { recursive: true });
    t.press('r');
  } finally {
    console.error = err;
  }
  assert.deepEqual(t.codes, [1]);
  assert.match(logged[0], /All docs disappeared/);
});

test('e opens the selected doc in $EDITOR, then reloads', { skip: process.platform === 'win32' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spview-ed-'));
  const editor = path.join(dir, 'ed.sh');
  fs.writeFileSync(editor, '#!/bin/sh\nprintf "# Edited Beta\\n\\n> Status: done\\n" > "$1"\n', { mode: 0o755 });
  const prev = { VISUAL: process.env.VISUAL, EDITOR: process.env.EDITOR };
  delete process.env.VISUAL;
  process.env.EDITOR = editor;
  try {
    const t = start();
    t.press('j', 'e');
    assert.ok(t.raw().includes('\x1b[?1049l'), 'left the alternate screen for the editor');
    assert.match(titles(t.screen()), /plan · Done · 2026-01-02-beta/);
    assert.match(t.screen(), /Edited Beta/);
    t.press('2', 'e'); // kanban edits the card under the cursor
    assert.match(lines(t.screen())[0], /2 Kanban/);
  } finally {
    process.env.EDITOR = prev.EDITOR;
    if (prev.VISUAL !== undefined) process.env.VISUAL = prev.VISUAL;
    if (prev.EDITOR === undefined) delete process.env.EDITOR;
  }
});

test('q and Ctrl+C quit cleanly and disable mouse reporting; resize redraws', () => {
  const t = start();
  t.press('q', K.ctrlC);
  assert.deepEqual(t.codes, [0, 0]);
  assert.ok(t.raw().includes('\x1b[?1006l'));
  const n = t.writes();
  t.output.emit('resize');
  assert.ok(t.writes() > n);
});

test('tiny terminals show a notice; missing sizes fall back to 80x24', () => {
  const t = start(makeRepo(), 0, 0);
  assert.equal(lines(t.screen()).length, 24);
  const n = start(makeRepo(), 30, 10);
  assert.match(n.screen(), /Terminal too small/);
  assert.equal(lines(n.screen()).length, 10);
  n.press('/', 'x');
  assert.equal(lines(n.screen()).length, 10);
});

test('action menu: open with a, pick by letter, arrows, enter, click; confirmation closes on any key', () => {
  const t = start();
  t.press('a');
  const s = t.screen();
  assert.match(s, /Actions · Alpha Plan/);
  assert.match(s, /x\s+Execute plan: copy prompt/);
  assert.match(footer(s), /enter run/);
  t.press('x');
  assert.match(
    t.copied[0],
    /superpowers:subagent-driven-development to implement the plan at docs\/superpowers\/plans\/2026-01-01-alpha\.md/,
  );
  assert.ok(t.copied[0].includes(path.resolve(t.root, 'docs/superpowers/plans/2026-01-01-alpha.md')));
  assert.match(t.screen(), /Execute-plan prompt copied to test clipboard/);
  t.press('j'); // any key closes, and does not move the selection
  assert.match(titles(t.screen()), /Docs 1\/4/);

  t.press('a', K.down, K.enter);
  assert.equal(t.copied[1], 'docs/superpowers/plans/2026-01-01-alpha.md');
  t.press('q'); // closes the confirmation, does not quit
  assert.deepEqual(t.codes, []);

  t.press('a', K.up, K.esc);
  assert.doesNotMatch(t.screen(), /Actions ·/);
  t.press('a');
  const row = lines(t.screen()).findIndex((l) => l.includes('Copy "read this doc" prompt'));
  t.press(click(50, row + 1));
  assert.equal(
    t.copied[2],
    'Read docs/superpowers/plans/2026-01-01-alpha.md and summarise its goal, current status, and the work that remains.',
  );
  t.press(click(1, 1));
  t.press('a', click(1, 1)); // clicking outside the items closes the menu
  assert.doesNotMatch(t.screen(), /Actions ·/);
  assert.equal(t.copied.length, 3);
});

test('action menu on a spec card in kanban copies the write-plan prompt', () => {
  const t = start();
  t.press('2', K.right, K.right); // from Alpha (In Progress) to No Status: Delta, a spec with no plan
  t.press('a');
  assert.match(t.screen(), /Create plan: copy prompt/);
  t.press(K.enter);
  assert.match(t.copied[0], /superpowers:writing-plans .*2026-01-04-delta\.md/);
});

test('reload keeps the kanban cursor on a card whose status changed', () => {
  const t = start();
  t.press('2', K.down); // Todo column holds Beta only, so move to In Progress then back
  t.press(K.left);
  fs.writeFileSync(
    path.join(t.root, 'docs/superpowers/plans/2026-01-02-beta.md'),
    '# Beta Plan\n\n> **Status: IN PROGRESS.**\n',
  );
  t.press('r', 'a');
  assert.match(t.screen(), /Actions · Beta Plan/);
  t.press(K.esc);
  assert.match(t.screen(), /In Progress \(2\)/);
});

test('watches plans and specs and redraws when a doc changes', async () => {
  const t = start();
  await new Promise((r) => setTimeout(r, 100)); // macOS FSEvents needs a moment to arm
  fs.writeFileSync(
    path.join(t.root, 'docs/superpowers/specs/2026-01-04-delta.md'),
    '# Delta\n\n> **Status: IN PROGRESS.**\n',
  );
  for (let i = 0; i < 40 && !t.screen().includes('In Progress (2)'); i++) await new Promise((r) => setTimeout(r, 50));
  assert.match(t.screen(), /In Progress \(2\)/);
  t.press('q');
});

const drag = (x0: number, y0: number, x1: number, y1: number) =>
  `\x1b[<0;${x0};${y0}M\x1b[<32;${x1};${y1}M\x1b[<0;${x1};${y1}m`;

test('selectedText rejoins soft-wrapped lines and keeps real line breaks', () => {
  const lines = wrap('hello wonderful world\nnext line', 10); // hello / wonderful / world / next line
  assert.equal(selectedText(lines, { l: 0, c: 0 }, { l: 2, c: 4 }), 'hello wonderful world');
  assert.equal(selectedText(lines, { l: 1, c: 4 }, { l: 3, c: 3 }), 'erful world\nnext');
});

test('wrap renders a Markdown preview, or keeps the source when raw', () => {
  const md = [
    '## Goal **now**',
    '- [ ] open `x`',
    '- [x] done',
    '* item with [a link](b.md)',
    '> quoted',
    '---',
    '```',
    '# not a heading',
    '```',
    '| A | Long B |',
    '|---|:-:|',
    '| 1 | 2 |',
    'plain *em* ~~old~~',
    '`__init__.py` `a**b`',
  ].join('\n');
  assert.deepEqual(
    wrap(md, 20, false).map((l) => l.text),
    [
      'Goal now',
      '☐ open x',
      '☑ done',
      '• item with a link',
      '│ quoted',
      '─'.repeat(20),
      '  # not a heading',
      'A │ Long B',
      '──┼───────',
      '1 │ 2     ', // cells padded to the column width
      'plain em old',
      '__init__.py a**b', // code spans keep their text
    ],
  );
  assert.deepEqual(
    wrap(md, 80).map((l) => l.text),
    md.split('\n'),
  );
});

test('m toggles the doc pane between preview and raw Markdown', () => {
  const t = start();
  assert.doesNotMatch(t.screen(), /# Alpha Plan/);
  t.press('m');
  assert.match(titles(t.screen()), / · raw/);
  assert.match(t.screen(), /# Alpha Plan/);
  assert.match(t.screen(), /- \[x\] one/);
  t.press('m');
  assert.doesNotMatch(titles(t.screen()), / · raw/);
  assert.match(t.screen(), /☑ one/);
});

test('dragging in the doc pane selects only doc text and copies it on release', () => {
  const t = start();
  const x = leftOf(t.screen(), 2).length + 3; // first column of the doc pane (after " │ ")
  t.press(drag(x, 3, x + 3, 5)); // "Alpha Plan", "", "☑ on" — rows 3..5 (preview)
  assert.deepEqual(t.copied, ['Alpha Plan\n\n☑ on']);
  assert.match(footer(t.screen()), /Copied 3 lines to test clipboard/);
  assert.ok(t.raw().includes('\x1b[7m☑ on')); // highlighted in place
  t.press('j'); // any key clears the selection and the notice
  assert.doesNotMatch(footer(t.screen()), /Copied/);

  t.press(drag(2, 4, 10, 4)); // drags that start in the list never select
  t.press(click(x, 4)); // a plain click in the pane copies nothing
  assert.equal(t.copied.length, 1);
});

test('dragging past the bottom of the pane scrolls the doc', () => {
  const t = start(undefined, 100, 12);
  const x = leftOf(t.screen(), 2).length + 3;
  t.press(`\x1b[<0;${x};3M`, ...Array(5).fill(`\x1b[<32;${x + 5};12M`), `\x1b[<0;${x + 5};12m`);
  assert.match(titles(t.screen()), /\d+%|Bot/);
  assert.match(t.copied[0], /^Alpha Plan\n/);
});

test('drag selection works in the kanban preview pane', () => {
  const t = start();
  t.press('2', K.enter);
  const row = lines(t.screen())[2];
  const x = row.lastIndexOf('│') + 3;
  t.press(drag(x, 3, x + 6, 3));
  assert.deepEqual(t.copied, ['Alpha P']);
});

function doneRepo(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spview-done-'));
  fs.mkdirSync(path.join(root, 'docs/superpowers/plans'), { recursive: true });
  fs.mkdirSync(path.join(root, 'docs/superpowers/specs'), { recursive: true });
  fs.writeFileSync(path.join(root, 'docs/superpowers/plans/2026-01-01-a.md'), '# A Plan\n\n- [x] one\n');
  fs.writeFileSync(
    path.join(root, 'docs/superpowers/specs/2026-01-01-a.md'),
    '# A Spec\n\n> **Status: Approved; implementation completed.**\n',
  );
  return root;
}

test('all docs done: list shows a celebration instead of a doc until Done is unfolded', () => {
  const t = start(doneRepo(), 100, 20, false);
  t.press('c'); // switching to the list revealed Done (the selected card's group); fold it again
  let s = t.screen();
  assert.match(s, /🎉 🦸 🚀/);
  assert.match(s, /All Superpowers shipped!/);
  assert.match(s, /Let's work on another Superpowers project 🏆/);
  assert.match(s, /superpowers:brainstorming/);
  assert.match(titles(s), /All done/);
  t.press('c');
  s = t.screen();
  assert.doesNotMatch(s, /All Superpowers shipped/);
  assert.match(titles(s), /plan · Done/);
  t.press('/', 'A', K.enter, 'c'); // a filter always shows matches
  assert.doesNotMatch(t.screen(), /All Superpowers shipped/);
});

test('all docs done: kanban empty columns cheer instead of "(empty)"', () => {
  const t = start(doneRepo(), 100, 20, false);
  t.press('2');
  const s = t.screen();
  assert.match(s, /🎉 Nothing left to do!/);
  assert.match(s, /🦸 All Superpowers/);
  assert.doesNotMatch(s, /\(empty\)/);
});

test('starts on the kanban board, with the cursor on the first doc', () => {
  const t = start(makeRepo(), 100, 20, false, false);
  assert.match(footer(t.screen()), /enter preview/); // the board's own hints
});

test('kanban keeps "(empty)" while work remains', () => {
  const root = makeRepo();
  fs.rmSync(path.join(root, 'docs/superpowers/plans/2026-01-02-beta.md')); // Todo column now empty
  const t = start(root);
  t.press('2');
  assert.match(t.screen(), /\(empty\)/);
  assert.doesNotMatch(t.screen(), /Nothing left to do/);
});

test('x runs the primary action directly: execute a plan, create a plan from a spec', () => {
  const t = start();
  assert.match(footer(t.screen()), /x execute plan/);
  t.press('x');
  assert.match(t.copied[0], /subagent-driven-development to implement the plan at .*alpha\.md/);
  assert.match(t.screen(), /Execute-plan prompt copied/);
  t.press('z', '2', K.right, K.right); // close, then kanban: No Status column, Delta spec (no plan)
  assert.match(footer(t.screen()), /x create plan/);
  t.press('x');
  assert.match(t.copied[1], /writing-plans to write the implementation plan for the spec at .*delta\.md/);
  assert.match(t.screen(), /Create-plan prompt copied/);
});

test('a spec without a status line follows its plan, live, and says so', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spview-link-'));
  fs.mkdirSync(path.join(root, 'docs/superpowers/plans'), { recursive: true });
  fs.mkdirSync(path.join(root, 'docs/superpowers/specs'), { recursive: true });
  const plan = path.join(root, 'docs/superpowers/plans/2026-01-01-x.md');
  fs.writeFileSync(path.join(root, 'docs/superpowers/specs/2026-01-01-x-design.md'), '# X Design\n\nNo status.\n');
  fs.writeFileSync(plan, '# X Plan\n\n**Spec:** `docs/superpowers/specs/2026-01-01-x-design.md`\n\n- [ ] one\n');
  const t = start(root);
  assert.match(titles(t.screen()), /spec · Todo \(from plan\) · 2026-01-01-x-design\.md/);
  await new Promise((r) => setTimeout(r, 100)); // macOS FSEvents needs a moment to arm
  fs.writeFileSync(plan, '# X Plan\n\n**Spec:** `docs/superpowers/specs/2026-01-01-x-design.md`\n\n- [x] one\n');
  for (let i = 0; i < 40 && !t.screen().includes('Done (from plan)'); i++) await new Promise((r) => setTimeout(r, 50));
  assert.match(titles(t.screen()), /spec · Done \(from plan\)/); // the cursor stayed on the spec as it moved group
  t.press('q');
});

test('x on a spec with a plan opens the plan; a done spec without one has no main action', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spview-open-'));
  fs.mkdirSync(path.join(root, 'docs/superpowers/plans'), { recursive: true });
  fs.mkdirSync(path.join(root, 'docs/superpowers/specs'), { recursive: true });
  fs.writeFileSync(path.join(root, 'docs/superpowers/specs/2026-01-01-x-design.md'), '# X Design\n');
  fs.writeFileSync(
    path.join(root, 'docs/superpowers/specs/2026-01-02-y-design.md'),
    '# Y Design\n\n> **Status: IMPLEMENTED.**\n',
  );
  fs.writeFileSync(
    path.join(root, 'docs/superpowers/plans/2026-01-01-x.md'),
    '# X Plan\n\n**Spec:** 2026-01-01-x-design.md\n\n- [ ] one\n',
  );
  const t = start(root);
  assert.match(titles(t.screen()), /x-design/);
  assert.match(footer(t.screen()), /x open plan/);
  t.press('a');
  assert.match(t.screen(), /x\s+Open plan: X Plan/);
  assert.doesNotMatch(t.screen(), /Create plan/);
  t.press('x');
  assert.match(titles(t.screen()), /plan · Todo · 2026-01-01-x\.md/);
  assert.match(footer(t.screen()), /↑↓ scroll/); // opened with the doc focused

  t.press('2', K.right, K.right); // kanban: Done column, Y Design
  assert.doesNotMatch(footer(t.screen()), /x (create|open|execute)/);
  t.press('x'); // nothing to do
  t.press('a');
  assert.doesNotMatch(t.screen(), /Create plan|Open plan/);
  assert.match(t.screen(), /›\s*p\s+Copy path/); // the menu starts at the first remaining item
  t.press('p');
  assert.equal(t.copied[0], 'docs/superpowers/specs/2026-01-02-y-design.md');
});
