import { spawnSync } from 'node:child_process';
import { relative, resolve } from 'node:path';
import {
  allDone,
  executePrompt,
  groupDocs,
  loadDocs,
  primaryAction,
  readPrompt,
  ALL_DONE,
  progress,
  stepVisible,
  DEFAULT_COLLAPSED,
  KANBAN,
  LABELS,
  ORDER,
  type Doc,
  type Status,
  watchDocs,
} from './docs.js';

type Style = (s: string) => string;
interface Line {
  text: string;
  style: Style;
  cont?: boolean;
} // cont: soft-wrapped continuation of the line above

// https://no-color.org: drop colours but keep bold/dim/inverse.
const NO_COLOR = !!process.env.NO_COLOR;
const esc =
  (code: string): Style =>
  (s) =>
    `\x1b[${code}m${s}\x1b[0m`;
const hue = (code: string, mono: string) => esc(NO_COLOR ? mono : code);
const S = {
  bold: esc('1'),
  dim: esc('2'),
  inv: esc('7'),
  id: ((s) => s) as Style,
  head: hue('1;36', '1'),
  gray: hue('90', '2'),
  key: hue('1;36', '1'),
  focus: hue('1;30;46', '1;7'),
};
const COLOR: Record<Status, Style> = {
  'in-progress': hue('1;33', '1'),
  todo: hue('1;35', '1'),
  unknown: hue('1;90', '1'),
  done: hue('1;32', '1'),
};
const GLYPH: Record<Status, string> = { 'in-progress': '◐', todo: '○', unknown: '?', done: '✓' };
const FENCE = /^\s*(```|~~~)/;
const WHEEL_STEP = 3;
const MIN_W = 40,
  MIN_H = 8;
// SGR mouse reporting: clicks, wheel, and drags (1002) for selecting text inside the doc pane.
// Hold Shift (Option in iTerm2, Fn in Terminal.app) to select natively across the whole screen.
const ENTER_SCREEN = '\x1b[?1049h\x1b[?25l\x1b[2J\x1b[?1000h\x1b[?1002h\x1b[?1006h';
const LEAVE_SCREEN = '\x1b[?1000l\x1b[?1002l\x1b[?1006l\x1b[0m\x1b[?25h\x1b[?1049l';

const HELP: [string, string][] = [
  ['', 'Navigation'],
  ['↑ ↓  j k', 'select doc, or scroll the focused doc'],
  ['← →  h l', 'focus list / doc   (kanban: column)'],
  ['enter', 'read doc   (kanban: preview card)'],
  ['space', 'kanban: preview card'],
  ['o', 'kanban: open card in list view'],
  ['[ ]', 'switch between linked documents in the preview'],
  ['esc', 'close preview / clear filter'],
  ['PgUp PgDn  b space', 'page the doc'],
  ['g G', 'top / bottom of the doc'],
  ['c C', 'collapse/expand the group / all groups'],
  ['', 'Views'],
  ['1 2  tab', 'list / kanban / toggle'],
  ['/', 'filter by title or filename   (esc clears)'],
  ['x', 'plan: execute it · spec: create its plan (copies a prompt)'],
  ['a', 'actions: the above, copy path or prompt, edit'],
  ['m', 'doc: toggle rendered preview / raw Markdown'],
  ['e', 'open doc in $EDITOR'],
  ['r', 'reload from disk (files are also watched)'],
  ['?', 'toggle this help'],
  ['q  ctrl+c', 'quit'],
  ['', 'Mouse'],
  ['click', 'select a doc or card; fold a group header'],
  ['wheel', 'scroll the panel under the pointer'],
  ['drag', 'select text in the doc and copy it'],
  ['shift+drag', 'native terminal selection (Option in iTerm2)'],
];

// shortcut: width = string length, so CJK/emoji misalign columns; switch to string-width if users hit it.
export const fit = (s: string, w: number): string =>
  w <= 0 ? '' : s.length > w ? s.slice(0, w - 1) + '…' : s.padEnd(w);

type Block = { text: string; style: Style };

// Raw view: the Markdown source as written, coloured per line.
function source(body: string): Block[] {
  let code = false;
  return body.split('\n').map((text) => {
    const fence = FENCE.test(text);
    if (fence) code = !code;
    const style =
      fence || code
        ? S.dim
        : /^#{1,6} /.test(text)
          ? S.head
          : /^\s*>/.test(text)
            ? S.gray
            : /^\s*[-*+] \[[xX]\]/.test(text)
              ? S.dim
              : S.id;
    return { text, style };
  });
}

// Inline Markdown markers dropped: links keep their text, emphasis and code keep their content.
// shortcut: no inline styling (would break width and selection maths); add styled spans if users ask.
// Code spans keep their text untouched: `src/__init__.py` must not lose its underscores.
const inline = (s: string) =>
  s
    .split(/(`[^`]+`)/)
    .map((part, i) =>
      i % 2
        ? part.slice(1, -1)
        : part
            .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
            .replace(/(\*\*|__|~~)(.+?)\1/g, '$2')
            .replace(/(^|[^\w*])\*([^*\s][^*]*?)\*/g, '$1$2'),
    )
    .join('');

const isRow = (l: string) => /^\s*\|.*\|\s*$/.test(l);
const cells = (l: string) =>
  l
    .trim()
    .replace(/^\||\|$/g, '')
    .split('|')
    .map((c) => inline(c.trim()));

// Preview: Markdown rendered for the terminal: markers removed, bullets, checkboxes, quote bars, aligned tables.
function preview(body: string, w: number): Block[] {
  const out: Block[] = [];
  const lines = body.split('\n');
  let code = false;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    let m: RegExpMatchArray | null;
    if (FENCE.test(l)) code = !code;
    else if (code) out.push({ text: '  ' + l, style: S.dim });
    else if (isRow(l)) {
      const rows: string[][] = [];
      for (; i < lines.length && isRow(lines[i]); i++) rows.push(cells(lines[i]));
      i--;
      const rule = (r: string[]) => r.every((c) => /^:?-+:?$/.test(c));
      const widths = rows[0].map((_, c) => Math.max(...rows.filter((r) => !rule(r)).map((r) => (r[c] ?? '').length)));
      rows.forEach((r, n) =>
        out.push(
          rule(r)
            ? { text: widths.map((x) => '─'.repeat(x)).join('─┼─'), style: S.gray }
            : { text: widths.map((x, c) => (r[c] ?? '').padEnd(x)).join(' │ '), style: n === 0 ? S.bold : S.id },
        ),
      );
    } else if ((m = l.match(/^#{1,6} +(.*)/))) out.push({ text: inline(m[1]), style: S.head });
    else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(l)) out.push({ text: '─'.repeat(w), style: S.gray });
    else if ((m = l.match(/^\s*> ?(.*)/))) out.push({ text: '│ ' + inline(m[1]), style: S.gray });
    else if ((m = l.match(/^(\s*)[-*+] \[([ xX])\] +(.*)/)))
      out.push({ text: `${m[1]}${m[2] === ' ' ? '☐' : '☑'} ${inline(m[3])}`, style: m[2] === ' ' ? S.id : S.dim });
    else if ((m = l.match(/^(\s*)[-*+] +(.*)/))) out.push({ text: `${m[1]}• ${inline(m[2])}`, style: S.id });
    else out.push({ text: inline(l), style: S.id });
  }
  return out;
}

// Word-wraps Markdown to width w, as the raw source or as a rendered preview.
export function wrap(body: string, w: number, raw = true): Line[] {
  const out: Line[] = [];
  for (const { text, style } of raw ? source(body) : preview(body, w)) {
    const flat = text.replace(/\t/g, '  ');
    let rest = flat;
    do {
      let cut = rest.length <= w ? rest.length : rest.lastIndexOf(' ', w);
      if (cut <= 0) cut = Math.min(w, rest.length);
      out.push({ text: rest.slice(0, cut), style, cont: rest !== flat });
      rest = rest.slice(cut).replace(/^ /, '');
    } while (rest.length);
  }
  return out;
}

export type Input = { key: string } | { mouse: 'up' | 'down' | 'click' | 'drag' | 'release'; x: number; y: number };

const TOKEN = /\x1b\[<(\d+);(\d+);(\d+)([Mm])|\x1b\[[0-9;]*[~A-Za-z]|\x1bO[A-Za-z]|[\s\S]/g;
const NAMES: Record<string, string> = {
  '\x1b[A': 'up',
  '\x1bOA': 'up',
  '\x1b[B': 'down',
  '\x1bOB': 'down',
  '\x1b[C': 'right',
  '\x1bOC': 'right',
  '\x1b[D': 'left',
  '\x1bOD': 'left',
  '\x1b[5~': 'pageup',
  '\x1b[6~': 'pagedown',
  '\x1b[H': 'home',
  '\x1bOH': 'home',
  '\x1b[1~': 'home',
  '\x1b[F': 'end',
  '\x1bOF': 'end',
  '\x1b[4~': 'end',
  '\t': 'tab',
  '\r': 'return',
  '\n': 'return',
  ' ': 'space',
  '\x03': 'ctrl-c',
  '\x1b': 'escape',
  '\x7f': 'backspace',
  '\b': 'backspace',
};

// Splits raw terminal input into keys and SGR mouse events (x/y are 1-based screen cells).
// shortcut: assumes the terminal never splits one escape sequence across reads; buffer partial tails if that shows up.
export function parseInput(chunk: string): Input[] {
  const out: Input[] = [];
  for (const m of chunk.matchAll(TOKEN)) {
    if (m[1] === undefined) {
      out.push({ key: NAMES[m[0]] ?? m[0] });
      continue;
    }
    const b = +m[1],
      x = +m[2],
      y = +m[3];
    if (b & 64) {
      if ((b & 3) < 2) out.push({ mouse: b & 1 ? 'down' : 'up', x, y });
    } // ignore horizontal wheel
    else if ((b & 3) === 0 && (b & ~28) === 0)
      out.push({ mouse: m[4] === 'm' ? 'release' : 'click', x, y }); // left button, any modifier
    else if ((b & ~28) === 32) out.push({ mouse: 'drag', x, y }); // motion with the left button held
  }
  return out;
}

// Renders "key label" pairs, dropping trailing pairs that do not fit in w cells.
function hints(pairs: [string, string][], w: number): string {
  let plain = '',
    styled = '';
  for (const [k, l] of pairs) {
    const seg = ` ${k} ${l} `;
    if (plain.length + seg.length > w) break;
    plain += seg;
    styled += ` ${S.key(k)} ${S.dim(l)} `;
  }
  return styled + ' '.repeat(w - plain.length);
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(v, hi));

interface Pos {
  l: number;
  c: number;
} // content line and column in the wrapped doc
const ordered = (d: { a: Pos; b: Pos }): [Pos, Pos] =>
  d.a.l < d.b.l || (d.a.l === d.b.l && d.a.c <= d.b.c) ? [d.a, d.b] : [d.b, d.a];

// Text between two positions; soft-wrapped lines rejoin with the space wrap() dropped.
export function selectedText(lines: Line[], from: Pos, to: Pos): string {
  let out = '';
  for (let i = from.l; i <= to.l && i < lines.length; i++) {
    if (i > from.l) out += lines[i].cont ? ' ' : '\n';
    out += lines[i].text.slice(i === from.l ? from.c : 0, i === to.l ? to.c + 1 : undefined);
  }
  return out.replace(/ +$/gm, '');
}

// Terminal handles, injectable so tests can drive the UI without a real TTY.
export interface IO {
  input: NodeJS.ReadStream;
  output: NodeJS.WriteStream;
  exit: (code: number) => void;
  copy?: (text: string) => string; // returns where the text went, for the confirmation
}

const CLIPBOARD: [string, string[]][] = [
  ['pbcopy', []],
  ['clip', []],
  ['wl-copy', []],
  ['xclip', ['-selection', 'clipboard']],
  ['xsel', ['--clipboard', '--input']],
];

// First clipboard tool that works; otherwise OSC 52, which most terminals (and tmux, over SSH) forward to the clipboard.
function systemCopy(out: NodeJS.WriteStream): (text: string) => string {
  return (text) => {
    for (const [cmd, args] of CLIPBOARD)
      if (spawnSync(cmd, args, { input: text, stdio: ['pipe', 'ignore', 'ignore'] }).status === 0) return cmd;
    out.write(`\x1b]52;c;${Buffer.from(text).toString('base64')}\x07`);
    return 'terminal clipboard (OSC 52)';
  };
}

interface Action {
  key: string;
  label: string;
  run: (d: Doc) => void;
}

export function run(
  root: string,
  initialDocs: Doc[],
  io: IO = { input: process.stdin, output: process.stdout, exit: process.exit },
): void {
  let all = initialDocs;
  const st = {
    mode: 'list' as 'list' | 'kanban',
    focus: 'list' as 'list' | 'doc', // list mode: which pane ↑↓ act on
    sel: 0,
    scroll: 0,
    page: 10, // list: selected doc (index into view.list), doc scroll
    top: 0,
    follow: true, // list: list scroll; follow = bring selection into view on next render
    col: 0,
    row: 0,
    peek: false, // kanban cursor; peek = preview pane open
    member: '', // kanban: path of the active member of the selected group
    query: '',
    typing: false,
    help: false,
    raw: false, // doc pane shows the Markdown source instead of the preview
    collapsed: new Set<Status>(DEFAULT_COLLAPSED), // list: folded status groups (ignored while filtering)
    leftW: 0,
    colW: 1,
    colFirst: 0,
    boardW: 0, // last rendered geometry, for mouse hit-testing
    paneX: 0,
    paneW: 0,
    paneH: 0,
    paneLines: [] as Line[], // doc pane geometry and wrapped content, for selection
    drag: null as null | { a: Pos; b: Pos; moved: boolean }, // text selection in the doc pane (content line/column)
    flash: '', // one-line footer notice, cleared by the next input
    hits: [] as { y: number; x0: number; x1: number; doc: Doc }[],
    heads: [] as { y: number; status: Status }[], // clickable group headers in the list
    menu: -1, // action menu: highlighted item, -1 = closed
    menuTop: 0, // screen row of the first menu item, for clicks
    copied: null as null | { what: string; where: string; text: string }, // confirmation after copying
  };
  const out = io.output;
  const copy = io.copy ?? systemCopy(out);
  function groupViews() {
    const groups = groupDocs(all, st.query);
    return {
      list: groups.flatMap((group) => group.docs.map((doc) => ({ doc, group, status: group.status }))),
      columns: KANBAN.map((status) => ({ status, groups: groups.filter((g) => g.status === status) })).filter(
        (c) => c.status !== 'unknown' || c.groups.length,
      ),
    };
  }
  let view = groupViews();
  const card = () => view.columns[st.col]?.groups[st.row];
  const currentGroup = () => (st.mode === 'list' ? view.list[st.sel]?.group : card());
  const current = (): Doc | undefined => {
    if (st.mode === 'list') return view.list[st.sel]?.doc;
    const docs = card()?.docs;
    return docs?.find((d) => d.path === st.member) ?? docs?.[0];
  };
  const listIndex = (d: Doc | undefined) => view.list.findIndex(({ doc }) => doc === d);
  const kinds = (docs: Doc[]) => {
    const specs = docs.filter((d) => d.kind === 'spec').length;
    const plans = docs.length - specs;
    return `${specs > 1 ? `${specs} Specs` : 'Spec'} · ${plans > 1 ? `${plans} Plans` : 'Plan'}`;
  };
  const rel = (d: Doc) => relative(root, d.path) || d.path;
  const put = (what: string, text: string) => {
    st.copied = { what, where: copy(text), text };
  };
  // The menu for a doc: its main action (x), when it has one, then the fixed ones.
  function actionsFor(d: Doc): Action[] {
    const p = primaryAction(d, all);
    const prompt = (what: string) => (doc: Doc) => put(what, executePrompt(doc, rel(doc), resolve(doc.path)));
    const main: Action[] = !p
      ? []
      : p.kind === 'execute'
        ? [{ key: 'x', label: 'Execute plan: copy prompt for your agent', run: prompt('Execute-plan prompt') }]
        : p.kind === 'create'
          ? [{ key: 'x', label: 'Create plan: copy prompt for your agent', run: prompt('Create-plan prompt') }]
          : [{ key: 'x', label: `Open plan: ${p.plan.title}`, run: () => openDoc(p.plan) }];
    return [
      ...main,
      { key: 'p', label: 'Copy path', run: (doc) => put('Path', rel(doc)) },
      { key: 'y', label: 'Copy "read this doc" prompt', run: (doc) => put('Read prompt', readPrompt(rel(doc))) },
      { key: 'e', label: 'Open in $EDITOR', run: (doc) => edit(doc) },
    ];
  }
  const items = () => {
    const d = current();
    return d ? actionsFor(d) : [];
  };
  const mainHint = (d: Doc): [string, string][] => {
    const p = primaryAction(d, all);
    return p ? [['x', p.kind === 'execute' ? 'execute plan' : p.kind === 'create' ? 'create plan' : 'open plan']] : [];
  };
  const hidden = (): ReadonlySet<Status> => (st.query ? new Set() : st.collapsed);

  function listView(W: number, h: number): string[] {
    const docs = view.list;
    const L = clamp(Math.floor(W * 0.35), 24, 48);
    const R = Math.max(1, W - L - 3);
    const ch = h - 1; // rows under the pane titles
    st.leftW = L;
    st.paneX = L + 4; // after the list and " │ "
    const count: Partial<Record<Status, number>> = {};
    for (const d of docs) count[d.status] = (count[d.status] ?? 0) + 1;

    const left: string[] = [];
    const lineDoc: (Doc | undefined)[] = [];
    const lineHead: (Status | undefined)[] = [];
    const folded = hidden();
    const selStatus = docs[st.sel]?.status;
    let selLine = 0,
      selHead = 0;
    docs.forEach(({ doc, group, status }, i) => {
      const head = i === 0 || docs[i - 1].status !== status;
      const open = !folded.has(status);
      if (head) {
        const h = fit(` ${open ? '▾' : '▸'} ${GLYPH[status]} ${LABELS[status]} (${count[status]})`, L);
        // A folded group holding the open doc is highlighted, like a file tree's collapsed parent.
        left.push(!open && status === selStatus ? S.inv(h) : COLOR[status](h));
        lineDoc.push(undefined);
        lineHead.push(status);
        if (!open && status === selStatus) {
          selLine = left.length - 1;
          selHead = 0;
        }
      }
      if (!open) return;
      if (i === st.sel) {
        selLine = left.length;
        selHead = head ? 1 : 0;
      }
      const indent = group.docs[0] === doc ? '   ' : '     ';
      const t = fit(`${indent}${doc.kind === 'plan' ? 'P' : 'S'}  ${doc.title}`, L);
      left.push(i !== st.sel ? t : st.focus === 'list' ? S.focus(t) : S.inv(t));
      lineDoc.push(doc);
      lineHead.push(undefined);
    });
    if (!docs.length) left.push(S.dim(fit(`   No docs match “${st.query}”`, L)));
    if (st.follow) {
      if (selLine - selHead < st.top)
        st.top = selLine - selHead; // keep the group header in view too
      else if (selLine >= st.top + ch) st.top = selLine - ch + 1;
      st.follow = false;
    }
    st.top = clamp(st.top, 0, Math.max(0, left.length - ch));

    const doc = docs[st.sel]?.doc;
    const party = celebrates();
    if (party) st.paneX = 0; // no text to select
    const pane = party ? allDonePane(R, h) : docPane(doc, R, h, st.focus === 'doc');
    const filter = st.query ? `  /${st.query}` : '';
    const rows = [
      paneTitle(` Docs ${docs.length ? st.sel + 1 : 0}/${docs.length}${filter}`, L, st.focus === 'list') +
        '   ' +
        pane[0],
    ];
    for (let r = 0; r < ch; r++) {
      const d = lineDoc[st.top + r];
      if (d) st.hits.push({ y: r + 3, x0: 1, x1: L, doc: d });
      const g = lineHead[st.top + r];
      if (g) st.heads.push({ y: r + 3, status: g });
      rows.push((left[st.top + r] ?? ' '.repeat(L)) + S.gray(' │ ') + pane[r + 1]);
    }
    return rows;
  }

  const paneTitle = (text: string, w: number, on: boolean) => (on ? S.focus : S.inv)(fit(text, w));
  const celebrates = () => !st.query && allDone(all) && st.collapsed.has('done');

  // A doc in a w×h pane: title bar (kind · status · file + position) over its scrolled body. Uses st.scroll.
  function docPane(doc: Doc | undefined, w: number, h: number, focused: boolean): string[] {
    const ch = h - 1;
    const content = doc ? wrap(doc.body, w, st.raw) : [];
    const max = Math.max(0, content.length - ch);
    st.page = Math.max(1, ch - 1);
    st.scroll = clamp(st.scroll, 0, max);
    const pos = !max
      ? 'All'
      : st.scroll === 0
        ? 'Top'
        : st.scroll === max
          ? 'Bot'
          : `${Math.round((100 * st.scroll) / max)}%`;
    const title = doc
      ? fit(
          ` ${doc.kind} · ${LABELS[doc.status]}${doc.fromPlan ? ' (from plan)' : ''} · ${doc.name}${st.raw ? ' · raw' : ''}`,
          w - pos.length - 2,
        ) +
        ' ' +
        pos +
        ' '
      : '';
    Object.assign(st, { paneW: w, paneH: ch, paneLines: content });
    const sel = st.drag?.moved ? ordered(st.drag) : undefined;
    const rows = [paneTitle(title, w, focused)];
    for (let r = 0; r < ch; r++) {
      const i = st.scroll + r;
      const c = content[i];
      if (!c) {
        rows.push(' '.repeat(w));
        continue;
      }
      const t = fit(c.text, w);
      if (!sel || i < sel[0].l || i > sel[1].l) {
        rows.push(c.style(t));
        continue;
      }
      const from = i === sel[0].l ? sel[0].c : 0;
      const to = Math.max(from, Math.min(c.text.length, i === sel[1].l ? sel[1].c + 1 : w));
      rows.push(c.style(t.slice(0, from)) + S.inv(t.slice(from, to)) + c.style(t.slice(to)));
    }
    return rows;
  }

  function allDonePane(w: number, h: number): string[] {
    const lines: Line[] = [
      { text: ALL_DONE.emoji, style: S.id },
      { text: '', style: S.id },
      { text: ALL_DONE.title, style: S.head },
      { text: '', style: S.id },
      ...ALL_DONE.lines.map((text) => ({ text, style: S.id })),
      { text: '', style: S.id },
      { text: ALL_DONE.hint, style: S.dim },
      { text: 'c shows the finished docs', style: S.dim },
    ];
    return [
      paneTitle(' All done', w, false),
      ...centered(
        lines.map((l) => ({ ...l, text: l.text.slice(0, w) })),
        w,
        h - 1,
      ),
    ];
  }

  const MIN_COL = 22;

  // Board on the left; with the preview open, the board narrows to the columns around the cursor.
  function kanbanView(W: number, h: number): string[] {
    const { columns } = view;
    const peek = st.peek ? current() : undefined;
    const BW = peek ? clamp(Math.floor(W * 0.45), MIN_COL, W - 30) : W;
    const n = peek ? clamp(Math.floor(BW / MIN_COL), 1, columns.length) : columns.length;
    const first = clamp(st.col - n + 1, 0, columns.length - n);
    const cols = columns.slice(first, first + n);
    const cw = Math.floor(BW / n);
    Object.assign(st, { colW: Math.max(1, cw), colFirst: first, boardW: BW });
    const visible = Math.max(1, Math.floor((h - 2) / 3)); // 3 lines per card
    const grid = cols.map((c, i) => {
      const ci = first + i;
      const more = i === 0 && first > 0 ? '‹ ' : ''; // columns hidden to the left/right while previewing
      const title = fit(
        ` ${more}${GLYPH[c.status]} ${LABELS[c.status]} (${c.groups.length})${i === n - 1 && first + n < columns.length ? ' ›' : ''}`,
        cw - 1,
      );
      const lines = [ci === st.col ? S.focus(title) : COLOR[c.status](title), S.gray('─'.repeat(cw - 1))];
      if (!c.groups.length && !st.query && allDone(all) && c.status !== 'done') {
        // the board's empty state when everything shipped
        const msg =
          c.status === 'todo'
            ? ['  🎉 Nothing left to do!', "  Let's work on another", '  Superpowers project 🚀']
            : ['  🦸 All Superpowers', '     shipped!'];
        lines.push(' '.repeat(cw - 1), ...msg.map((m) => S.bold(fit(m, cw - 1))));
      } else if (!c.groups.length) lines.push(S.dim(fit('   (empty)', cw - 1)));
      const sel = ci === st.col ? st.row : -1;
      const start = Math.max(0, sel - visible + 1);
      c.groups.slice(start, start + visible).forEach((group, k) => {
        const on = start + k === sel;
        const d = group.docs[0];
        const p = progress(d.body);
        const t = fit(` ${d.kind === 'plan' ? 'P' : 'S'}  ${d.title}`, cw - 1);
        const meta =
          group.docs.length > 1
            ? kinds(group.docs)
            : `${p.total ? `${p.done}/${p.total} · ` : ''}${d.name.replace(/\.md$/, '')}`;
        const m = fit(`    ${meta}`, cw - 1);
        for (const y of [lines.length + 2, lines.length + 3])
          st.hits.push({ y, x0: i * cw + 1, x1: (i + 1) * cw, doc: d });
        lines.push(on ? S.focus(t) : S.bold(t), on ? S.focus(m) : S.dim(m), ' '.repeat(cw - 1));
      });
      return lines;
    });
    st.paneX = peek ? BW + 4 : 0;
    const pane = peek ? docPane(peek, W - BW - 3, h, true) : [];
    const rows: string[] = [];
    for (let r = 0; r < h; r++) {
      const board =
        grid.map((g, i) => (g[r] ?? ' '.repeat(cw - 1)) + (i < n - 1 ? S.gray('│') : ' ')).join('') +
        ' '.repeat(BW - cw * n);
      rows.push(peek ? board + S.gray(' │ ') + pane[r] : board);
    }
    return rows;
  }

  // Full-screen centred box: used for help and the too-small notice.
  function centered(lines: Line[], W: number, h: number): string[] {
    const w = Math.min(W, Math.max(...lines.map((l) => l.text.length)));
    const pad = ' '.repeat(Math.max(0, Math.floor((W - w) / 2)));
    const top = Math.max(0, Math.floor((h - lines.length) / 2));
    return Array.from({ length: h }, (_, r) => {
      const l = lines[r - top];
      return l ? fit(pad + l.style(fit(l.text, w)), W + l.style('').length) : ' '.repeat(W);
    });
  }

  function helpView(W: number, h: number): string[] {
    const lines: Line[] = HELP.map(([k, l]) =>
      k ? { text: `   ${k.padEnd(20)} ${l}`, style: S.id } : { text: l, style: S.head },
    );
    lines.push({ text: '', style: S.id }, { text: 'Press any key to close', style: S.dim });
    return centered(lines, W, h);
  }

  function menuView(W: number, h: number): string[] {
    const d = current()!;
    const rows = actionsFor(d).map((a, i) => ({
      text: ` ${i === st.menu ? '›' : ' '} ${a.key}  ${a.label} `,
      style: i === st.menu ? S.focus : S.id,
    }));
    const lines: Line[] = [
      { text: `Actions · ${d.title}`, style: S.head },
      { text: rel(d), style: S.dim },
      { text: '', style: S.id },
      ...rows,
    ];
    st.menuTop = 2 + Math.max(0, Math.floor((h - lines.length) / 2)) + 3; // header row + centring + title lines
    return centered(lines, W, h);
  }

  function copiedView(W: number, h: number): string[] {
    const c = st.copied!;
    const w = Math.min(W - 4, 80);
    const lines: Line[] = [{ text: `${c.what} copied to ${c.where}`, style: S.head }];
    if (c.what !== 'Path') lines.push({ text: 'Paste it into your coding agent:', style: S.dim });
    lines.push(
      { text: '', style: S.id },
      ...wrap(c.text, w).slice(0, Math.max(1, h - 5)),
      { text: '', style: S.id },
      { text: 'Press any key to close', style: S.dim },
    );
    return centered(lines, W, h);
  }

  function header(W: number): string {
    if (W < MIN_W) return S.inv(fit(' spview', W));
    const tab = (label: string, on: boolean) => (on ? S.focus : S.dim)(label);
    const info = ` ${all.length} docs · ${root} `;
    return (
      S.inv(' spview ') +
      ' ' +
      tab(' 1 List ', st.mode === 'list') +
      ' ' +
      tab(' 2 Kanban ', st.mode === 'kanban') +
      S.dim(info.length > W - 28 ? fit(info, W - 28) : info.padStart(W - 28))
    );
  }

  function footer(W: number): string {
    const hw = Math.min(28, W);
    if (st.typing)
      return (
        fit(` /${st.query}▏`, W - hw) +
        hints(
          [
            ['enter', 'keep'],
            ['esc', 'clear'],
          ],
          hw,
        )
      );
    if (st.help || st.copied) return hints([['any key', 'close']], W);
    if (st.flash) return S.key(fit(` ${st.flash}`, W));
    if (st.menu >= 0)
      return hints(
        [
          ['↑↓', 'move'],
          ['enter', 'run'],
          [
            items()
              .map((a) => a.key)
              .join(' '),
            'pick',
          ],
          ['esc', 'close'],
        ],
        W,
      );
    const d = current();
    const group = currentGroup();
    const switchHint: [string, string][] =
      group && group.docs.length > 1 && (st.mode === 'list' ? !celebrates() : st.peek)
        ? [['[/]', kinds(group.docs)]]
        : [];
    const common: [string, string][] = [
      ...(d ? mainHint(d) : []),
      ['a', 'actions'],
      ['/', 'filter'],
      ['e', 'edit'],
      ['?', 'help'],
      ['q', 'quit'],
    ];
    if (st.query) common.unshift(['esc', 'clear filter']);
    if (st.mode === 'kanban' && st.peek)
      return hints(
        [
          ...switchHint,
          ['↑↓', 'next card'],
          ['PgUp/PgDn', 'scroll'],
          ['m', st.raw ? 'preview' : 'raw'],
          ['o', 'open in list'],
          ['esc', 'close'],
          ...common,
        ],
        W,
      );
    if (st.mode === 'kanban')
      return hints([['←→↑↓', 'move'], ['enter', 'preview'], ['o', 'open in list'], ...common], W);
    if (st.focus === 'doc')
      return hints(
        [
          ...switchHint,
          ['↑↓', 'scroll'],
          ['m', st.raw ? 'preview' : 'raw'],
          ['PgUp/PgDn', 'page'],
          ['←', 'list'],
          ...common,
        ],
        W,
      );
    return hints([...switchHint, ['↑↓', 'select'], ['→', 'read'], ['c/C', 'fold'], ['2', 'kanban'], ...common], W);
  }

  function render(): void {
    const W = out.columns || 80,
      H = out.rows || 24;
    const h = H - 2;
    st.hits = [];
    st.heads = [];
    const body =
      W < MIN_W || H < MIN_H
        ? centered([{ text: `Terminal too small: need ${MIN_W}×${MIN_H}`, style: S.dim }], W, h)
        : st.help
          ? helpView(W, h)
          : st.copied
            ? copiedView(W, h)
            : st.menu >= 0 && current()
              ? menuView(W, h)
              : st.mode === 'list'
                ? listView(W, h)
                : kanbanView(W, h);
    out.write('\x1b[H' + [header(W), ...body, footer(W)].join('\r\n'));
  }

  // Kanban cursor <-> list selection, so switching modes keeps the same doc focused.
  function toKanban(): void {
    const entry = view.list[st.sel];
    st.col = entry ? view.columns.findIndex((c) => c.status === entry.status) : 0;
    st.row = entry ? view.columns[st.col].groups.indexOf(entry.group) : 0;
    st.member = entry?.doc.path ?? '';
    st.mode = 'kanban';
  }
  function toList(): void {
    const d = current();
    if (d) {
      st.sel = listIndex(d);
      st.scroll = 0;
      st.follow = true;
      st.collapsed.delete(view.list[st.sel].status);
    } // reveal its group
    st.mode = 'list';
  }
  // Jump to a doc in list view, wherever it is: clears a filter that hides it and unfolds its group.
  function openDoc(d: Doc): void {
    if (listIndex(d) < 0) setQuery('');
    st.mode = 'list';
    st.peek = false;
    select(listIndex(d));
    st.collapsed.delete(view.list[st.sel].status);
    st.focus = 'doc';
  }

  function select(i: number): void {
    const n = clamp(i, 0, view.list.length - 1);
    if (n !== st.sel) st.scroll = 0;
    st.sel = Math.max(0, n);
    st.follow = true;
  }
  function toggleGroup(s: Status): void {
    if (!st.collapsed.delete(s)) st.collapsed.add(s);
    st.follow = true;
  }
  function moveCard(col: number, row: number): void {
    const prev = card();
    st.col = clamp(col, 0, view.columns.length - 1);
    st.row = clamp(row, 0, Math.max(0, view.columns[st.col].groups.length - 1));
    if (card() !== prev) {
      st.member = '';
      st.scroll = 0;
    }
  }
  function switchDoc(step: 1 | -1): boolean {
    if (st.mode === 'kanban' ? !st.peek : celebrates()) return false;
    const docs = currentGroup()?.docs;
    if (!docs || docs.length < 2) return false;
    const index = docs.indexOf(current()!);
    const next = docs[(index + docs.length + step) % docs.length];
    if (st.mode === 'list') select(listIndex(next));
    else st.member = next.path;
    st.scroll = 0;
    return true;
  }
  function setQuery(q: string): void {
    if (q === st.query) return;
    const cur = current();
    st.query = q;
    view = groupViews();
    const index = listIndex(cur);
    st.sel = Math.max(0, index);
    st.scroll = 0;
    st.top = 0;
    st.follow = true;
    if (st.mode === 'kanban') {
      if (index >= 0) toKanban();
      else {
        st.member = '';
        moveCard(st.col, st.row);
      }
    }
  }

  function reload(): boolean {
    const cur = current()?.path;
    const previous = currentGroup();
    const previewOpen = st.mode === 'list' ? !celebrates() : st.peek;
    all = loadDocs(root);
    if (!all.length) {
      quit('All docs disappeared from ' + root);
      return false;
    }
    view = groupViews();
    let index = view.list.findIndex(({ doc }) => doc.path === cur);
    if (index < 0 && previous) {
      const paths = new Set(previous.docs.map((d) => d.path));
      const firstVisible = () => view.list.find(({ doc }) => paths.has(doc.path))?.group.docs[0];
      let fallback = firstVisible();
      if (!view.list.length && previewOpen && st.query) {
        const surviving = all.filter((d) => paths.has(d.path));
        if (surviving.length && surviving.length < paths.size) {
          st.query = ''; // deletion emptied the filter; reveal the surviving group
          view = groupViews();
          fallback = surviving.find((d) => d.path === cur) ?? firstVisible();
        }
      }
      index = listIndex(fallback);
    }
    st.sel = Math.max(0, index);
    if (view.list[st.sel]?.doc.path !== cur) {
      st.scroll = 0;
      st.drag = null;
    }
    st.follow = true;
    if (st.mode === 'list' && previewOpen && previous && previous.docs.length > 1 && celebrates())
      st.collapsed.delete('done'); // keep the linked preview visible when the last group finishes
    if (st.mode === 'kanban') toKanban(); // the cursor follows the card if its status column changed
    return true;
  }

  // Hands the terminal to $VISUAL/$EDITOR, then takes it back and reloads.
  function edit(d = current()): void {
    if (!d) return;
    const editor = process.env.VISUAL || process.env.EDITOR || 'vi';
    const file = process.platform === 'win32' ? '"%SPVIEW_FILE%"' : '"$SPVIEW_FILE"'; // path via env: no shell quoting issues
    out.write(LEAVE_SCREEN);
    io.input.setRawMode(false);
    io.input.pause();
    spawnSync(`${editor} ${file}`, { shell: true, stdio: 'inherit', env: { ...process.env, SPVIEW_FILE: d.path } });
    io.input.setRawMode(true);
    io.input.resume();
    out.write(ENTER_SCREEN);
    if (reload()) render();
  }

  function onMouse(ev: Exclude<Input, { key: string }>): void {
    if (st.menu >= 0 && ev.mouse === 'click') {
      const i = ev.y - st.menuTop;
      st.menu = -1;
      return i >= 0 && i < items().length ? runAction(i) : render();
    }
    if (st.menu >= 0) return;
    if (st.copied) {
      st.copied = null;
      return render();
    }
    if (st.help || st.typing) {
      st.help = false;
      st.typing = false;
      return render();
    }
    if (ev.mouse === 'drag' || ev.mouse === 'release') {
      if (dragText(ev)) render();
      return;
    }
    if (ev.mouse === 'click') dragText(ev); // a click also focuses, so it carries on below
    st.flash = '';
    const hit = st.hits.find((t) => t.y === ev.y && ev.x >= t.x0 && ev.x <= t.x1)?.doc;
    const step = ev.mouse === 'down' ? WHEEL_STEP : -WHEEL_STEP;
    if (st.mode === 'list') {
      const head = st.heads.find((t) => t.y === ev.y)?.status;
      if (ev.mouse === 'click') {
        if (ev.x > st.leftW) st.focus = 'doc';
        else if (hit) {
          select(listIndex(hit));
          st.focus = 'list';
        } else if (head) toggleGroup(head);
        else return;
      } else if (ev.x <= st.leftW)
        st.top += step; // left panel scrolls the list only
      else st.scroll += step; // right panel scrolls the doc only
    } else {
      if (ev.mouse === 'click') {
        if (!hit) return;
        const group = view.list[listIndex(hit)].group;
        const col = view.columns.findIndex((c) => c.status === group.status);
        moveCard(col, view.columns[col].groups.indexOf(group));
        st.peek = true; // clicking a card opens it beside the board
        st.scroll = 0;
      } else if (st.peek && ev.x > st.boardW)
        st.scroll += step; // wheel over the preview scrolls it
      else {
        moveCard(st.colFirst + Math.floor((ev.x - 1) / st.colW), st.row + Math.sign(step));
        st.scroll = 0;
      }
    }
    render();
  }

  // Selection inside the doc pane: press starts it, drag extends it (scrolling at the edges), release copies it.
  function dragText(ev: Exclude<Input, { key: string }>): boolean {
    const inPane = !!st.paneX && ev.x >= st.paneX && ev.x < st.paneX + st.paneW && ev.y >= 3 && ev.y < 3 + st.paneH;
    const at = (): Pos => {
      if (ev.y < 3) st.scroll = Math.max(0, st.scroll - 1);
      else if (ev.y >= 3 + st.paneH) st.scroll = Math.min(Math.max(0, st.paneLines.length - st.paneH), st.scroll + 1);
      const l = clamp(st.scroll + clamp(ev.y - 3, 0, st.paneH - 1), 0, Math.max(0, st.paneLines.length - 1));
      return { l, c: clamp(ev.x - st.paneX, 0, st.paneW - 1) };
    };
    if (ev.mouse === 'click') {
      st.drag = inPane ? { a: at(), b: at(), moved: false } : null;
      return false;
    }
    if (ev.mouse === 'drag' && st.drag) {
      st.drag.b = at();
      st.drag.moved = true;
      return true;
    }
    if (ev.mouse === 'release' && st.drag) {
      const d = st.drag;
      if (!d.moved) {
        st.drag = null;
        return false;
      }
      const text = selectedText(st.paneLines, ...ordered(d));
      if (text) {
        const n = text.split('\n').length;
        st.flash = `✓ Copied ${n} line${n > 1 ? 's' : ''} to ${copy(text)}`;
      }
      return true; // keep the highlight until the next click or key
    }
    return false;
  }

  function runAction(i: number): void {
    const d = current();
    const a = d && actionsFor(d)[i];
    if (!a) return;
    a.run(d);
    if (a.key !== 'e') render(); // edit renders after the editor exits
  }

  function onKey(k: string): void {
    if (k === 'ctrl-c') return quit();
    st.drag = null;
    st.flash = '';
    if (st.help) {
      st.help = false;
      return render();
    }
    if (st.copied) {
      st.copied = null;
      return render();
    }
    if (st.menu >= 0) {
      const list = items();
      const pick = list.findIndex((a) => a.key === k);
      if (k === 'up' || k === 'k') st.menu = (st.menu + list.length - 1) % list.length;
      else if (k === 'down' || k === 'j' || k === 'tab') st.menu = (st.menu + 1) % list.length;
      else if (k === 'return' || k === 'space' || pick >= 0) {
        const i = pick >= 0 ? pick : st.menu;
        st.menu = -1;
        return runAction(i);
      } else if (k === 'escape' || k === 'q' || k === 'a') st.menu = -1;
      else return;
      return render();
    }
    if (st.typing) {
      if (k === 'return') st.typing = false;
      else if (k === 'escape') {
        st.typing = false;
        setQuery('');
      } else if (k === 'backspace') setQuery(st.query.slice(0, -1));
      else if (k === 'space') setQuery(st.query + ' ');
      else if (k.length === 1 && k >= ' ') setQuery(st.query + k);
      else return;
      return render();
    }
    if (k === 'q') return quit();
    if (k === '?') st.help = true;
    else if (k === '/') st.typing = true;
    else if (k === 'escape' && st.mode === 'kanban' && st.peek) st.peek = false;
    else if (k === 'escape' && st.query) setQuery('');
    else if (k === 'r') {
      if (!reload()) return;
    } else if (k === 'e') return edit();
    else if (k === 'm') st.raw = !st.raw;
    else if (k === 'a') {
      if (!current()) return;
      st.menu = 0;
    } else if (k === 'x') {
      if (items()[0]?.key !== 'x') return;
      return runAction(0);
    } // the doc's main action, without the menu
    else if (k === '[' || k === ']') {
      if (!switchDoc(k === '[' ? -1 : 1)) return;
    } else if (k === '1' || k === '2' || k === 'tab' || k === 'v') {
      const want = k === '1' ? 'list' : k === '2' ? 'kanban' : st.mode === 'list' ? 'kanban' : 'list';
      if (want === st.mode) return;
      want === 'list' ? toList() : toKanban();
    } else if (st.mode === 'list') {
      const doc = st.focus === 'doc';
      if (k === 'left' || k === 'h') st.focus = 'list';
      else if ((k === 'right' || k === 'l' || k === 'return') && view.list.length) st.focus = 'doc';
      else if (k === 'up' || k === 'k') doc ? st.scroll-- : select(stepVisible(view.list, st.sel, -1, hidden()));
      else if (k === 'down' || k === 'j') doc ? st.scroll++ : select(stepVisible(view.list, st.sel, 1, hidden()));
      else if (k === 'c' && view.list.length) toggleGroup(view.list[st.sel].status);
      else if (k === 'C') st.collapsed = st.collapsed.size ? new Set() : new Set(ORDER);
      else if (k === 'pageup' || k === 'b') st.scroll -= st.page;
      else if (k === 'pagedown' || k === 'space') st.scroll += st.page;
      else if (k === 'home' || k === 'g') st.scroll = 0;
      else if (k === 'end' || k === 'G') st.scroll = Infinity;
      else return;
    } else {
      if (k === 'left' || k === 'h') moveCard(st.col - 1, st.row);
      else if (k === 'right' || k === 'l') moveCard(st.col + 1, st.row);
      else if (k === 'up' || k === 'k') moveCard(st.col, st.row - 1);
      else if (k === 'down' || k === 'j') moveCard(st.col, st.row + 1);
      else if ((k === 'return' || k === 'space') && card()) {
        st.peek = !st.peek;
        st.scroll = 0;
      } else if (k === 'o' && card()) {
        toList();
        st.focus = 'doc';
      } else if (st.peek && (k === 'pageup' || k === 'b')) st.scroll -= st.page;
      else if (st.peek && k === 'pagedown') st.scroll += st.page;
      else if (st.peek && (k === 'home' || k === 'g')) st.scroll = 0;
      else if (st.peek && (k === 'end' || k === 'G')) st.scroll = Infinity;
      else return;
    }
    render();
  }

  // Live refresh: agents tick checkboxes and edit Status lines while the viewer is open.
  const unwatch = watchDocs(root, () => {
    if (reload()) render();
  });

  const restore = () => out.write(LEAVE_SCREEN);
  function quit(msg?: string): void {
    unwatch();
    restore();
    io.input.setRawMode(false);
    if (msg) console.error(msg);
    io.exit(msg ? 1 : 0);
  }

  process.once('exit', restore);
  io.input.setRawMode(true);
  io.input.on('data', (chunk: Buffer | string) => {
    for (const ev of parseInput(chunk.toString())) 'key' in ev ? onKey(ev.key) : onMouse(ev);
  });
  out.on('resize', () => {
    out.write('\x1b[2J');
    render();
  });
  out.write(ENTER_SCREEN);
  toKanban(); // the board is the default view
  render();
}
