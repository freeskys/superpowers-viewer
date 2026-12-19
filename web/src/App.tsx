import {
  createContext,
  isValidElement,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import ReactMarkdown, { type ExtraProps } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  ChevronUp,
  Code,
  Copy,
  Ellipsis,
  Eye,
  FileInput,
  FilePlus,
  FileText,
  Kanban,
  List,
  ListChecks,
  Maximize2,
  MessageSquareText,
  Moon,
  Play,
  RefreshCw,
  Search,
  SquarePen,
  Sun,
  X,
  type LucideIcon,
} from 'lucide-react';
import {
  allDone,
  ALL_DONE,
  DEFAULT_COLLAPSED,
  executePrompt,
  groupDocs,
  primaryAction,
  filterDocs,
  readPrompt,
  KANBAN,
  LABELS,
  ORDER,
  progress,
  stepVisible,
  type Doc,
  type DocGroup,
  type Status,
} from '../../src/status';
import { MermaidDiagram } from '@/components/MermaidDiagram';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

type View = 'list' | 'kanban';
// Raw Markdown source instead of the rendered doc, shared by the list and the kanban side panel.
const RawMode = createContext<readonly [boolean, (raw: boolean) => void]>([false, () => {}]);

const DOT: Record<Status, string> = {
  'in-progress': 'bg-amber-500',
  todo: 'bg-violet-500',
  unknown: 'bg-zinc-400',
  done: 'bg-emerald-500',
};
const BADGE: Record<Status, string> = {
  'in-progress': 'bg-amber-500/15 text-amber-700 dark:text-amber-400 border-amber-500/30',
  todo: 'bg-violet-500/15 text-violet-700 dark:text-violet-400 border-violet-500/30',
  unknown: 'bg-zinc-500/15 text-zinc-600 dark:text-zinc-400 border-zinc-500/30',
  done: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border-emerald-500/30',
};

// A spec with no status of its own shows its linked plans' status, marked "from plan".
function StatusBadge({ doc }: { doc: Doc }) {
  const { status } = doc;
  return (
    <Badge
      variant="outline"
      className={cn('gap-1.5 font-medium', BADGE[status])}
      title={doc.fromPlan ? `From ${doc.plans?.join(', ')}` : undefined}
    >
      <span className={cn('size-1.5 rounded-full', DOT[status])} />
      {LABELS[status]}
      {doc.fromPlan && <span className="font-normal opacity-70">· from plan</span>}
    </Badge>
  );
}

function KindBadge({ kind }: { kind: Doc['kind'] }) {
  return (
    <Badge variant="secondary" className="font-mono text-[10px] uppercase">
      {kind}
    </Badge>
  );
}

// A hand-edited or truncated link (e.g. "#%E0") must not crash the app.
function hashPath(): string {
  try {
    return decodeURIComponent(location.hash.slice(1));
  } catch {
    return '';
  }
}

function savedCollapsed(): Set<Status> {
  try {
    const saved = localStorage.getItem('spview-collapsed');
    return new Set(saved ? (JSON.parse(saved) as Status[]) : DEFAULT_COLLAPSED); // saved choice wins over the default
  } catch {
    return new Set(DEFAULT_COLLAPSED);
  }
}

type Notify = (message: string, text?: string) => void;
// What the actions need from the app: every doc (to find a spec's plan), the repo root, the toast, and navigation.
interface Ctx {
  docs: Doc[];
  root: string;
  notify: Notify;
  dismissToast: () => void;
  openDoc: (d: Doc) => void;
}

// Same actions as the TUI's `a` menu; the first is the doc's main action (x), when it has one.
// Prompts name the absolute path because spview watches the main checkout.
interface Item {
  key: string;
  icon: LucideIcon;
  label: string;
  hint?: string;
  run: () => unknown;
}
function actions(doc: Doc, { docs, root, notify, openDoc }: Ctx): Item[] {
  const copy = async (what: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      notify(what === 'Path' ? 'Path copied' : `${what} copied. Paste it into your coding agent.`);
    } catch {
      notify(`Could not reach the clipboard. Copy the ${what.toLowerCase()} below.`, text);
    }
  };
  const open = async () => {
    const res = await fetch('/api/open', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: doc.path }),
    }).catch(() => null);
    notify(res?.ok ? `Opened ${doc.name}` : 'Could not open the doc. Is `spview --web` still running?');
  };
  const p = primaryAction(doc, docs);
  const prompt = (what: string) => () => copy(what, executePrompt(doc, doc.path, `${root}/${doc.path}`));
  const main: Item[] = !p
    ? []
    : p.kind === 'execute'
      ? [
          {
            key: 'x',
            icon: Play,
            label: 'Execute plan',
            hint: 'Copies a prompt for your agent',
            run: prompt('Execute-plan prompt'),
          },
        ]
      : p.kind === 'create'
        ? [
            {
              key: 'x',
              icon: FilePlus,
              label: 'Create plan',
              hint: 'Copies a writing-plans prompt for your agent',
              run: prompt('Create-plan prompt'),
            },
          ]
        : [{ key: 'x', icon: FileInput, label: 'Open plan', hint: p.plan.title, run: () => openDoc(p.plan) }];
  return [
    ...main,
    { key: 'p', icon: Copy, label: 'Copy path', run: () => copy('Path', doc.path) },
    {
      key: 'y',
      icon: MessageSquareText,
      label: 'Copy "read this doc" prompt',
      run: () => copy('Read prompt', readPrompt(doc.path)),
    },
    { key: 'e', icon: SquarePen, label: 'Open in default app', run: open },
  ];
}

// The doc's primary action (spec: create plan, plan: execute plan) as a button, the rest in a menu beside it.
// Menu events are stopped so a click inside it never reaches a card behind it (React bubbles through portals).
function DocActions({
  doc,
  ctx,
  open,
  onOpenChange,
  compact,
}: {
  doc: Doc;
  ctx: Ctx;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  compact?: boolean;
}) {
  const items = actions(doc, ctx);
  const primary = items[0].key === 'x' ? items[0] : undefined;
  const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();
  const menu = (
    <DropdownMenu open={open} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger
        asChild
        onClick={stop}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') stop(e);
        }}
      >
        {compact ? (
          <Button variant="ghost" size="icon" className="size-7 shrink-0" aria-label={`Actions for ${doc.title}`}>
            <Ellipsis className="size-4" />
          </Button>
        ) : (
          <Button
            variant="outline"
            size="icon"
            className="size-8 shrink-0"
            aria-label="More actions (a)"
            title="More actions (a)"
          >
            <Ellipsis className="size-4" />
          </Button>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-72"
        onClick={stop}
        onKeyDown={(e) => {
          const item = items.find((i) => i.key === e.key);
          if (item && !e.metaKey && !e.ctrlKey && !e.altKey) {
            e.preventDefault();
            onOpenChange?.(false);
            item.run();
          }
        }}
      >
        <DropdownMenuLabel className="truncate">{doc.title}</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {items.map(({ key, icon: Icon, label, hint, run }) => (
          <DropdownMenuItem key={key} onSelect={run} className="items-start">
            <Icon className="mt-0.5" />
            <span className="flex flex-col">
              {label}
              {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
            </span>
            <DropdownMenuShortcut>{key}</DropdownMenuShortcut>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
  if (compact) return menu;
  return (
    <div className="flex shrink-0 items-center gap-1">
      {primary && (
        <Button size="sm" className="h-8 gap-1.5" onClick={primary.run} title={`${primary.hint} (x)`}>
          <primary.icon className="size-3.5" />
          {primary.label}
          <kbd className="ml-1 font-mono text-[10px] opacity-70">x</kbd>
        </Button>
      )}
      {menu}
    </div>
  );
}

// Plan cards: the "Execute plan" action from the ⋯ menu as a button, without opening the card.
function CopyExecutePrompt({ doc, ctx }: { doc: Doc; ctx: Ctx }) {
  if (doc.status === 'done' || primaryAction(doc, ctx.docs)?.kind !== 'execute') return null;
  const execute = actions(doc, ctx)[0]; // the main action comes first
  const stop = (e: { stopPropagation: () => void }) => e.stopPropagation(); // the card behind opens the preview
  return (
    <div className="flex justify-end">
      <Button
        variant="secondary"
        size="sm"
        className="h-7 gap-1.5 text-xs"
        title={execute.hint}
        onClick={(e) => {
          stop(e);
          execute.run();
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') stop(e);
        }}
      >
        <Play className="size-3.5" />
        Copy Execution Prompt
      </Button>
    </div>
  );
}

// Shown instead of a doc when every doc is done and the Done group is folded: nothing left to read.
function AllDone({ onShow }: { onShow: () => void }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center">
      <div className="text-5xl" aria-hidden="true">
        {ALL_DONE.emoji}
      </div>
      <h2 className="text-2xl font-semibold tracking-tight">{ALL_DONE.title}</h2>
      {ALL_DONE.lines.map((l) => (
        <p key={l} className="text-muted-foreground">
          {l}
        </p>
      ))}
      <p className="text-sm text-muted-foreground">
        Start one with{' '}
        <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">superpowers:brainstorming</code>
      </p>
      <Button variant="outline" size="sm" className="mt-2" onClick={onShow}>
        Show finished docs
      </Button>
    </div>
  );
}

function Toast({ toast, close }: { toast: { message: string; text?: string } | null; close: () => void }) {
  // An open side panel is a modal: it paints over the page and traps focus, so the toast goes inside it.
  const host = (toast && document.querySelector<HTMLElement>('[role="dialog"]')) || document.body;
  return createPortal(
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-none fixed right-4 bottom-4 z-50 w-96 max-w-[calc(100vw-2rem)]"
    >
      {toast && (
        <div className="pointer-events-auto flex flex-col gap-2 rounded-lg border bg-popover p-3 text-sm text-popover-foreground shadow-lg">
          <div className="flex items-start gap-2">
            <span className="flex-1">{toast.message}</span>
            <button
              type="button"
              onClick={close}
              aria-label="Dismiss"
              className="text-muted-foreground hover:text-foreground"
            >
              <X className="size-4" />
            </button>
          </div>
          {toast.text && (
            <textarea
              readOnly
              aria-label="Text to copy"
              value={toast.text}
              onFocus={(e) => e.currentTarget.select()}
              className="h-40 resize-none rounded-md border bg-muted p-2 font-mono text-xs"
            />
          )}
        </div>
      )}
    </div>,
    host,
  );
}

const isTyping = (e: KeyboardEvent) => e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;

function findGroup(groups: DocGroup[], path: string | undefined) {
  return path ? groups.find((group) => group.docs.some((doc) => doc.path === path)) : undefined;
}

function refreshedPath(groups: DocGroup[], previousGroups: DocGroup[], path: string, matches = groups) {
  if (findGroup(groups, path)) return path;
  const previous = findGroup(previousGroups, path);
  if (!previous) return '';
  const oldPaths = new Set(previous.docs.map((doc) => doc.path));
  const survivingGroup = (candidates: DocGroup[]) =>
    findGroup(candidates, previous.id) ?? candidates.find((group) => group.docs.some((doc) => oldPaths.has(doc.path)));
  return (survivingGroup(matches) ?? survivingGroup(groups))?.docs[0].path ?? '';
}

function refreshedPreviewPath(
  groups: DocGroup[],
  matches: DocGroup[],
  previous: { groups: DocGroup[]; matches: DocGroup[] },
  path: string,
) {
  const retained = refreshedPath(groups, previous.groups, path, matches);
  if (!retained || findGroup(matches, retained)) return retained;
  const oldGroup = findGroup(previous.groups, path);
  // A singleton already outside the results can be the surviving member of a linked preview.
  return oldGroup && (oldGroup.docs.length > 1 || !previous.matches.includes(oldGroup)) ? retained : '';
}

function usePeekPath(groups: DocGroup[], matches: DocGroup[]) {
  const [path, setPath] = useState('');
  const [previous, setPrevious] = useState({ groups, matches });
  if (previous.groups !== groups || previous.matches !== matches) {
    setPrevious({ groups, matches });
    if (previous.groups !== groups) setPath(refreshedPreviewPath(groups, matches, previous, path));
    else if (!findGroup(matches, path)) setPath('');
  }
  return [path, setPath] as const;
}

function useListSelection(groups: DocGroup[], matches: DocGroup[], query: string) {
  const [selection, setSelection] = useState(() => ({ groups, matches, query, selected: hashPath(), displayed: '' }));
  const select = useCallback((path: string) => {
    setSelection((previous) => ({ ...previous, selected: path, displayed: path }));
  }, []);
  if (selection.groups !== groups || selection.query !== query) {
    const sameFilter = query !== '' && query === selection.query;
    const retained = sameFilter ? refreshedPreviewPath(groups, matches, selection, selection.displayed) : '';
    // A filtered preview can be temporary. Keep the unfiltered selection unless it was also the displayed doc.
    const retainedSelection = selection.displayed === selection.selected ? retained : '';
    const selected =
      selection.groups === groups
        ? selection.selected
        : retainedSelection ||
          refreshedPath(groups, selection.groups, selection.selected) ||
          groups[0]?.docs[0].path ||
          '';
    const displayed = retained || (findGroup(matches, selected) ? selected : (matches[0]?.docs[0].path ?? ''));
    setSelection({ groups, matches, query, selected, displayed });
  }
  return [selection.selected, selection.displayed, select] as const;
}

function usePreviewScroll(path: string | undefined) {
  const scroll = useRef<HTMLDivElement>(null);
  useEffect(() => {
    scroll.current?.querySelector('[data-slot="scroll-area-viewport"]')?.scrollTo(0, 0);
  }, [path]);
  return scroll;
}

function LinkedDocuments({ group, selected, select }: { group: DocGroup; selected?: Doc; select: (doc: Doc) => void }) {
  if (group.docs.length < 2) return null;
  const specs = group.docs.filter((doc) => doc.kind === 'spec').length;
  return (
    <div role="group" aria-label="Linked documents" className="flex max-h-28 flex-wrap gap-1.5 overflow-y-auto p-1">
      {group.docs.map((doc) => (
        <Button
          key={doc.path}
          type="button"
          variant={doc === selected ? 'secondary' : 'outline'}
          size="sm"
          aria-pressed={selected ? doc === selected : undefined}
          title={doc.name}
          className="h-auto min-h-7 max-w-full justify-start py-1 text-left text-xs whitespace-normal"
          onClick={(e) => {
            e.stopPropagation();
            select(doc);
          }}
        >
          {doc.kind === 'spec' ? 'Spec' : 'Plan'}
          {(doc.kind === 'spec' ? specs : group.docs.length - specs) > 1 && <> · {doc.title}</>}
          {!selected && doc.status !== group.status && <StatusBadge doc={doc} />}
        </Button>
      ))}
    </div>
  );
}

export function App() {
  const [docs, setDocs] = useState<Doc[]>([]);
  const [root, setRoot] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [view, setView] = useState<View>(() => (localStorage.getItem('spview-view') as View) || 'kanban');
  const [collapsed, setCollapsed] = useState(savedCollapsed);
  const [dark, setDark] = useState(() => document.documentElement.classList.contains('dark'));
  const search = useRef<HTMLInputElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [toast, setToast] = useState<{ message: string; text?: string } | null>(null);
  const notify = useCallback<Notify>((message, text) => setToast({ message, text }), []);
  useEffect(() => {
    if (!toast || toast.text) return; // a manual-copy box stays until dismissed
    const t = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(t);
  }, [toast]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/docs');
      if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
      const data = (await res.json()) as { root: string; docs: Doc[] };
      setDocs(data.docs);
      setRoot(data.root);
      setError('');
    } catch (err) {
      setError(`Cannot reach the spview server (${(err as Error).message}). Is \`spview --web\` still running?`);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch; loading starts true, so no extra render
    load();
    window.addEventListener('focus', load);
    // Live refresh: the server pushes "change" when a plan or spec is written, e.g. an agent ticking checkboxes.
    const events = new EventSource('/api/events');
    events.onmessage = () => load();
    return () => {
      window.removeEventListener('focus', load);
      events.close();
    };
  }, [load]);

  useEffect(() => {
    localStorage.setItem('spview-view', view);
  }, [view]);
  const [raw, setRaw] = useState(() => localStorage.getItem('spview-raw') === '1');
  const rawMode = useMemo(() => [raw, setRaw] as const, [raw]);
  useEffect(() => {
    localStorage.setItem('spview-raw', raw ? '1' : '0');
  }, [raw]);
  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    localStorage.setItem('spview-theme', dark ? 'dark' : 'light');
  }, [dark]);

  const groups = useMemo(() => groupDocs(docs, ''), [docs]);
  const matches = useMemo(
    () => (query ? groups.filter((g) => filterDocs(g.docs, query).length) : groups),
    [groups, query],
  );
  const [selected, displayed, setSelected] = useListSelection(groups, matches, query);
  const currentGroup = findGroup(groups, displayed);
  const current = currentGroup?.docs.find((doc) => doc.path === displayed);
  const shownDocs = useMemo(
    () => matches.flatMap((group) => group.docs.map((doc) => ({ doc, status: group.status }))),
    [matches],
  );

  const selectPath = useCallback(
    (path: string) => {
      setSelected(path);
      history.replaceState(null, '', `#${encodeURIComponent(path)}`);
    },
    [setSelected],
  );
  const select = useCallback(
    (d: Doc) => {
      selectPath(d.path);
      // Opening a doc from a link or the kanban reveals its group, like a file tree revealing the active file.
      const status = findGroup(groups, d.path)?.status ?? d.status;
      setCollapsed((c) => (c.has(status) ? new Set([...c].filter((s) => s !== status)) : c));
    },
    [groups, selectPath],
  );
  useEffect(() => {
    const linked = hashPath();
    if (linked && linked !== selected)
      history.replaceState(
        null,
        '',
        selected ? `#${encodeURIComponent(selected)}` : location.pathname + location.search,
      );
  }, [selected]);

  useEffect(() => {
    localStorage.setItem('spview-collapsed', JSON.stringify([...collapsed]));
  }, [collapsed]);
  // A filter shows every match, so groups only collapse while no filter is active.
  const hidden = useMemo(() => (query ? new Set<Status>() : collapsed), [query, collapsed]);
  const toggleGroup = useCallback((s: Status) => {
    setCollapsed((c) => {
      const next = new Set(c);
      if (!next.delete(s)) next.add(s);
      return next;
    });
  }, []);
  const toggleAll = useCallback(() => {
    setCollapsed((c) => (c.size ? new Set() : new Set(ORDER)));
  }, []);

  useEffect(() => {
    document.title = current ? `${current.title} · spview` : 'spview';
  }, [current]);

  // "Open plan" jumps like a link: clear the filter, switch to the list, reveal the doc.
  const ctx = useMemo<Ctx>(
    () => ({
      docs,
      root,
      notify,
      dismissToast: () => setToast(null),
      openDoc: (d) => {
        setQuery('');
        setView('list');
        select(d);
      },
    }),
    [docs, root, notify, select],
  );

  // Same keys as the TUI: j/k or arrows select, / filters, esc clears, 1/2 switch views.
  // useEffectEvent reads the latest state, so the listener is attached once instead of every render.
  const onKey = useEffectEvent((e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (document.querySelector('[role="dialog"], [role="menu"]')) return; // the side panel and menus handle their own keys
    if (isTyping(e)) {
      if (e.key === 'Escape') {
        setQuery('');
        (e.target as HTMLElement).blur();
      }
      return;
    }
    const i = shownDocs.findIndex(({ doc }) => doc === current);
    // j/k step over collapsed groups without expanding them (select() would expand).
    const move = (n: number) => {
      if (n !== i) selectPath(shownDocs[n].doc.path);
    };
    if (e.key === '/') {
      e.preventDefault();
      search.current?.focus();
    } else if (e.key === 'Escape') setQuery('');
    else if (e.key === 'm') setRaw((r) => !r);
    else if (e.key === '1') setView('list');
    else if (e.key === '2') setView('kanban');
    else if (view === 'list' && (e.key === 'j' || e.key === 'ArrowDown')) {
      e.preventDefault();
      move(stepVisible(shownDocs, i, 1, hidden));
    } else if (view === 'list' && (e.key === 'k' || e.key === 'ArrowUp')) {
      e.preventDefault();
      move(stepVisible(shownDocs, i, -1, hidden));
    } else if (view === 'list' && e.key === 'c' && currentGroup) toggleGroup(currentGroup.status);
    else if (view === 'list' && e.key === 'C') toggleAll();
    else if (view === 'list' && e.key === 'a' && current) {
      e.preventDefault();
      setMenuOpen(true);
    } else if (view === 'list' && e.key === 'x' && current)
      actions(current, ctx)
        .find((a) => a.key === 'x')
        ?.run();
  });
  useEffect(() => {
    const listener = (e: KeyboardEvent) => onKey(e);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, []);

  // Follow relative links between plans and specs inside the viewer.
  const openLink = useCallback(
    (href: string, repo: string | undefined) => {
      const base = href.split('#')[0].split('/').pop();
      const target = docs.find((d) => d.name === base && d.repo === repo);
      if (!target) return false;
      setQuery('');
      setView('list');
      select(target);
      return true;
    },
    [docs, select],
  );

  const counts = useMemo(() => {
    const c: Partial<Record<Status, number>> = {};
    for (const d of docs) c[d.status] = (c[d.status] ?? 0) + 1;
    return c;
  }, [docs]);

  return (
    <div className="flex h-screen flex-col">
      <header className="flex flex-wrap items-center gap-3 border-b px-4 py-2.5">
        <div className="flex items-center gap-2">
          <FileText className="size-5" />
          <span className="font-semibold tracking-tight">spview</span>
        </div>
        <span className="hidden truncate text-sm text-muted-foreground md:block" title={root}>
          {root}
        </span>
        <div className="hidden items-center gap-1.5 lg:flex">
          {ORDER.filter((s) => counts[s]).map((s) => (
            <span key={s} className="flex items-center gap-1 text-xs text-muted-foreground">
              <span className={cn('size-2 rounded-full', DOT[s])} />
              {counts[s]} {LABELS[s]}
            </span>
          ))}
        </div>
        <div className="ml-auto flex items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              ref={search}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter…"
              aria-label="Filter docs by title or filename"
              className="h-8 w-44 pl-8 sm:w-60"
            />
            <kbd className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 rounded border px-1 font-mono text-[10px] text-muted-foreground">
              /
            </kbd>
          </div>
          <Tabs value={view} onValueChange={(v) => setView(v as View)}>
            <TabsList className="h-8">
              <TabsTrigger value="list" className="gap-1.5 text-xs">
                <List className="size-3.5" />
                List
              </TabsTrigger>
              <TabsTrigger value="kanban" className="gap-1.5 text-xs">
                <Kanban className="size-3.5" />
                Kanban
              </TabsTrigger>
            </TabsList>
          </Tabs>
          <IconButton label="Reload docs" onClick={load}>
            <RefreshCw className={cn('size-4', loading && 'animate-spin')} />
          </IconButton>
          <IconButton label={dark ? 'Light theme' : 'Dark theme'} onClick={() => setDark(!dark)}>
            {dark ? <Sun className="size-4" /> : <Moon className="size-4" />}
          </IconButton>
        </div>
      </header>

      {error && (
        <div role="alert" className="border-b bg-destructive/10 px-4 py-2 text-sm text-destructive">
          {error}
        </div>
      )}

      <RawMode value={rawMode}>
        <main className="min-h-0 flex-1 overflow-hidden">
          {view === 'list' ? (
            <ListView
              shown={matches}
              current={current}
              currentGroup={currentGroup}
              finished={allDone(docs)}
              query={query}
              select={select}
              openLink={openLink}
              hidden={hidden}
              toggleGroup={toggleGroup}
              toggleAll={toggleAll}
              actions={current && <DocActions doc={current} ctx={ctx} open={menuOpen} onOpenChange={setMenuOpen} />}
            />
          ) : (
            <KanbanView
              groups={groups}
              shown={matches}
              openFull={(d) => {
                select(d);
                setView('list');
              }}
              openLink={openLink}
              ctx={ctx}
              focusFilter={() => search.current?.focus()}
            />
          )}
        </main>
      </RawMode>
      <Toast toast={toast} close={() => setToast(null)} />
    </div>
  );
}

function IconButton({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant="ghost" size="icon" className="size-8" onClick={onClick} aria-label={label}>
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

function MarkdownPre({ node, children, ...props }: ComponentPropsWithoutRef<'pre'> & ExtraProps) {
  if (
    node &&
    isValidElement<{ className?: string; children?: string }>(children) &&
    children.type === 'code' &&
    children.props.className?.split(/\s+/).includes('language-mermaid')
  ) {
    const source = children.props.children?.replace(/\n$/, '') ?? '';
    return <MermaidDiagram key={source} source={source} />;
  }
  return <pre {...props}>{children}</pre>;
}

function DocBody({ doc, openLink }: { doc: Doc; openLink: (href: string, repo: string | undefined) => boolean }) {
  const [raw, setRaw] = useContext(RawMode);
  const toggle = (
    <div className="mb-3 flex justify-end">
      <Button
        variant="outline"
        size="sm"
        className="h-7 gap-1.5 text-xs"
        aria-pressed={raw}
        title="Switch between rendered preview and raw Markdown (m)"
        onClick={() => setRaw(!raw)}
      >
        {raw ? <Eye className="size-3.5" /> : <Code className="size-3.5" />}
        {raw ? 'Preview' : 'Raw'}
      </Button>
    </div>
  );
  if (raw)
    return (
      <>
        {toggle}
        <pre className="font-mono text-sm break-words whitespace-pre-wrap">{doc.body}</pre>
      </>
    );
  return (
    <>
      {toggle}
      <div className="prose prose-neutral max-w-none prose-table:block prose-table:overflow-x-auto dark:prose-invert prose-headings:scroll-mt-4 prose-pre:bg-muted prose-pre:text-foreground prose-code:before:content-none prose-code:after:content-none prose-blockquote:not-italic [&_blockquote_p]:before:content-none [&_blockquote_p]:after:content-none">
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          components={{
            pre: MarkdownPre,
            a: ({ href = '', children }) => {
              const external = /^[a-z]+:/i.test(href);
              return (
                <a
                  href={href}
                  target={external ? '_blank' : undefined}
                  rel={external ? 'noreferrer' : undefined}
                  onClick={(e) => {
                    if (!external && /\.md(#|$)/.test(href) && openLink(href, doc.repo)) e.preventDefault();
                  }}
                >
                  {children}
                </a>
              );
            },
          }}
        >
          {doc.body}
        </ReactMarkdown>
      </div>
    </>
  );
}

function Progress({ body }: { body: string }) {
  const { done, total } = progress(body);
  if (!total) return null;
  return (
    <span
      className="flex items-center gap-1.5 text-[11px] text-muted-foreground tabular-nums"
      title={`${done} of ${total} tasks done`}
    >
      <ListChecks className="size-3.5" />
      {done}/{total}
      <span className="h-1 w-12 overflow-hidden rounded-full bg-muted">
        <span className="block h-full rounded-full bg-emerald-500" style={{ width: `${(100 * done) / total}%` }} />
      </span>
    </span>
  );
}

function ListView({
  shown,
  current,
  currentGroup,
  finished,
  query,
  select,
  openLink,
  hidden,
  toggleGroup,
  toggleAll,
  actions,
}: {
  shown: DocGroup[];
  current?: Doc;
  currentGroup?: DocGroup;
  finished: boolean;
  query: string;
  select: (d: Doc) => void;
  openLink: (href: string, repo: string | undefined) => boolean;
  hidden: ReadonlySet<Status>;
  toggleGroup: (s: Status) => void;
  toggleAll: () => void;
  actions: ReactNode;
}) {
  const groups = ORDER.filter((s) => shown.some((d) => d.status === s));
  const allCollapsed = groups.length > 0 && groups.every((s) => hidden.has(s));
  const linked = (currentGroup?.docs.length ?? 0) > 1;
  const [completion, setCompletion] = useState({ finished, linked, keepPreview: false });
  // A live completion can fold Done while someone is reading a linked group.
  const keepPreview = finished && (completion.finished ? completion.keepPreview : completion.linked && !!current);
  if (completion.finished !== finished || completion.linked !== linked) {
    setCompletion({ finished, linked, keepPreview });
  }
  const party = finished && !query && hidden.has('done') && !keepPreview;
  const active = useRef<HTMLButtonElement>(null);
  const previewScroll = usePreviewScroll(current?.path);
  // Braces matter: Chrome's scrollIntoView returns a Promise, and an effect must not return one
  // (React would call it as the cleanup on the next selection and crash the app).
  useEffect(() => {
    active.current?.scrollIntoView({ block: 'nearest' });
  }, [current]);

  // minmax(0,1fr) row: the panels take the screen height and scroll on their own instead of growing the page.
  return (
    <div className="grid h-full grid-cols-[minmax(240px,320px)_1fr] grid-rows-[minmax(0,1fr)]">
      <div className="flex min-h-0 flex-col border-r">
        <div className="flex items-center gap-1 border-b px-3 py-1.5">
          <span className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">Docs</span>
          <span className="text-xs text-muted-foreground tabular-nums">
            {shown.reduce((count, group) => count + group.docs.length, 0)}
          </span>
          <div className="ml-auto">
            <IconButton label={allCollapsed ? 'Expand all (C)' : 'Collapse all (C)'} onClick={toggleAll}>
              {allCollapsed ? <ChevronsUpDown className="size-4" /> : <ChevronsDownUp className="size-4" />}
            </IconButton>
          </div>
        </div>
        <ScrollArea className="min-h-0 flex-1">
          <nav className="p-2" aria-label="Docs">
            {!shown.length && (
              <p className="px-2 py-6 text-center text-sm text-muted-foreground">No docs match “{query}”</p>
            )}
            {ORDER.map((status) => {
              const group = shown.filter((d) => d.status === status);
              if (!group.length) return null;
              const open = !hidden.has(status);
              const holdsCurrent = !open && currentGroup?.status === status;
              return (
                <section key={status} className="mb-1">
                  <h2>
                    <button
                      type="button"
                      onClick={() => toggleGroup(status)}
                      aria-expanded={open}
                      className={cn(
                        'flex w-full items-center gap-2 rounded-md px-1 py-1.5 text-xs font-semibold tracking-wide text-muted-foreground uppercase transition-colors hover:bg-accent hover:text-foreground',
                        holdsCurrent && 'bg-accent/60 text-foreground',
                      )}
                    >
                      <ChevronRight className={cn('size-3.5 transition-transform', open && 'rotate-90')} />
                      <span className={cn('size-2 rounded-full', DOT[status])} />
                      {LABELS[status]}
                      <span className="ml-auto font-normal tabular-nums">{group.length}</span>
                    </button>
                  </h2>
                  {open &&
                    group.map((linked) => {
                      const multiple = linked.docs.length > 1;
                      return (
                        <div
                          key={linked.id}
                          role={multiple ? 'group' : undefined}
                          aria-label={multiple ? linked.docs[0].title : undefined}
                          className={cn(multiple && 'mb-1 rounded-md border')}
                        >
                          {linked.docs.map((d, i) => {
                            const on = d === current;
                            return (
                              <button
                                key={d.path}
                                ref={on ? active : undefined}
                                type="button"
                                onClick={() => select(d)}
                                aria-current={on ? 'page' : undefined}
                                className={cn(
                                  'flex w-full flex-col gap-0.5 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-accent',
                                  i > 0 && 'pl-4',
                                  on && 'bg-accent',
                                )}
                              >
                                <span className="flex w-full items-center gap-2">
                                  <KindBadge kind={d.kind} />
                                  <span className="truncate text-sm font-medium" title={d.title}>
                                    {d.title}
                                  </span>
                                  {d.status !== status && <StatusBadge doc={d} />}
                                </span>
                                <span className="max-w-full truncate pl-0.5 font-mono text-[11px] text-muted-foreground">
                                  {d.name}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      );
                    })}
                </section>
              );
            })}
          </nav>
        </ScrollArea>
      </div>

      <ScrollArea ref={previewScroll} className="h-full">
        {party ? (
          <AllDone onShow={() => toggleGroup('done')} />
        ) : current ? (
          <article className="mx-auto max-w-3xl px-8 py-6">
            <div className="mb-6 flex flex-col gap-2 border-b pb-4">
              <div className="flex flex-wrap items-center gap-2">
                <KindBadge kind={current.kind} />
                <StatusBadge doc={current} />
                <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground" title={current.path}>
                  {current.path}
                </span>
                {actions}
              </div>
              {currentGroup && <LinkedDocuments group={currentGroup} selected={current} select={select} />}
            </div>
            <DocBody doc={current} openLink={openLink} />
          </article>
        ) : (
          <p className="p-8 text-sm text-muted-foreground">Select a doc.</p>
        )}
      </ScrollArea>
    </div>
  );
}

// Cards open in a side panel (GitHub Projects / Linear peek): the board stays in view,
// ↑↓ or j/k step through the column, "Open in list" leaves the board, Esc closes.
function KanbanView({
  groups,
  shown,
  openFull,
  openLink,
  ctx,
  focusFilter,
}: {
  groups: DocGroup[];
  shown: DocGroup[];
  openFull: (d: Doc) => void;
  openLink: (href: string, repo: string | undefined) => boolean;
  ctx: Ctx;
  focusFilter: () => void;
}) {
  const [peekPath, setPeekPath] = usePeekPath(groups, shown);
  const [menuOpen, setMenuOpen] = useState(false);
  if (!peekPath && menuOpen) setMenuOpen(false);
  const columns = KANBAN.filter((s) => s !== 'unknown' || shown.some((d) => d.status === s));
  const finished = shown.length > 0 && shown.every((group) => allDone(group.docs));
  const peekGroup = findGroup(groups, peekPath);
  const peek = peekGroup?.docs.find((doc) => doc.path === peekPath);
  const column = shown.filter((group) => group.status === peekGroup?.status);
  const at = column.findIndex((group) => group.id === peekGroup?.id);
  const previewScroll = usePreviewScroll(peek?.path);
  const returnFocus = useRef<HTMLElement | null>(null);
  const currentCard = useRef<HTMLButtonElement>(null);
  const step = (delta: number) => {
    const next = column[at + delta];
    if (at >= 0 && next) setPeekPath(next.docs[0].path);
  };

  // Attached only while the panel is open; useEffectEvent sees the current card without re-subscribing.
  const onKey = useEffectEvent((e: KeyboardEvent) => {
    if (!peek || e.metaKey || e.ctrlKey || e.altKey || isTyping(e) || document.querySelector('[role="menu"]')) return;
    if (e.key === 'j' || e.key === 'ArrowDown') {
      e.preventDefault();
      step(1);
    } else if (e.key === 'k' || e.key === 'ArrowUp') {
      e.preventDefault();
      step(-1);
    } else if (e.key === 'o') openFull(peek);
    else if (e.key === 'a') {
      e.preventDefault();
      setMenuOpen(true);
    } else if (e.key === 'x')
      actions(peek, ctx)
        .find((a) => a.key === 'x')
        ?.run();
  });
  const open = !!peek;
  useEffect(() => {
    if (!open) return;
    const listener = (e: KeyboardEvent) => onKey(e);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, [open]);

  return (
    <>
      <div className="grid h-full auto-cols-[minmax(260px,1fr)] grid-flow-col grid-rows-[minmax(0,1fr)] gap-4 overflow-x-auto p-4">
        {columns.map((status) => {
          const cards = shown.filter((d) => d.status === status);
          return (
            <section key={status} className="flex min-h-0 flex-col rounded-xl bg-muted/50">
              <h2 className="flex items-center gap-2 px-3 py-2.5 text-sm font-semibold">
                <span className={cn('size-2 rounded-full', DOT[status])} />
                {LABELS[status]}
                <Badge variant="secondary" className="ml-auto tabular-nums">
                  {cards.length}
                </Badge>
              </h2>
              <ScrollArea className="min-h-0 flex-1">
                <div className="flex flex-col gap-2 px-2 pb-2">
                  {!cards.length &&
                    (finished && status !== 'done' ? (
                      <p className="flex flex-col gap-1 rounded-lg border border-dashed p-4 text-center text-sm">
                        <span className="text-2xl" aria-hidden="true">
                          {status === 'todo' ? '🎉' : '🦸'}
                        </span>
                        <span className="font-medium">
                          {status === 'todo' ? 'Nothing left to do!' : 'All Superpowers shipped!'}
                        </span>
                        {status === 'todo' && (
                          <span className="text-xs text-muted-foreground">
                            Let's work on another Superpowers project 🚀
                          </span>
                        )}
                      </p>
                    ) : (
                      <p className="rounded-lg border border-dashed p-4 text-center text-xs text-muted-foreground">
                        Empty
                      </p>
                    ))}
                  {cards.map((group) => {
                    const d = group.docs[0];
                    const standalone = group.docs.length === 1;
                    return (
                      <Card
                        key={group.id}
                        onClick={() => setPeekPath(d.path)}
                        className={cn(
                          'cursor-pointer gap-2 py-3 transition-shadow hover:shadow-md',
                          group.id === peekGroup?.id && 'ring-2 ring-primary',
                        )}
                      >
                        <CardHeader className="flex items-start gap-1 px-3">
                          <CardTitle className="flex-1 text-sm leading-snug">
                            <button
                              ref={group.id === peekGroup?.id ? currentCard : undefined}
                              type="button"
                              aria-label={`Preview ${d.title}`}
                              className="w-full cursor-pointer rounded text-left focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                            >
                              {d.title}
                            </button>
                          </CardTitle>
                          {standalone && <DocActions doc={d} ctx={ctx} compact />}
                        </CardHeader>
                        <CardContent className="flex flex-col gap-2 px-3">
                          {standalone ? (
                            <>
                              <div className="flex items-center gap-2">
                                <KindBadge kind={d.kind} />
                                <span className="truncate font-mono text-[11px] text-muted-foreground">{d.name}</span>
                              </div>
                              <Progress body={d.body} />
                              <CopyExecutePrompt doc={d} ctx={ctx} />
                            </>
                          ) : (
                            <LinkedDocuments group={group} select={(doc) => setPeekPath(doc.path)} />
                          )}
                        </CardContent>
                      </Card>
                    );
                  })}
                </div>
              </ScrollArea>
            </section>
          );
        })}
      </div>

      <Sheet
        open={!!peek}
        onOpenChange={(open) => {
          if (open) return;
          if (!returnFocus.current?.isConnected) returnFocus.current = currentCard.current;
          setPeekPath('');
          ctx.dismissToast(); // the toast lives inside the panel, which is about to go
        }}
      >
        <SheetContent
          side="right"
          className="w-full gap-0 p-0 sm:max-w-2xl"
          // Radix focuses the first button, "Previous card", whose tooltip opens on focus. Focus the panel instead.
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            const active = document.activeElement;
            returnFocus.current = active instanceof HTMLElement && active !== document.body ? active : null;
            (e.currentTarget as HTMLElement).focus();
          }}
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            if (returnFocus.current?.isConnected) returnFocus.current.focus();
            else focusFilter();
          }}
        >
          {peek && peekGroup && (
            <>
              <SheetHeader className="gap-3 border-b p-4 pr-12">
                <div className="flex flex-wrap items-center gap-2">
                  <KindBadge kind={peek.kind} />
                  <StatusBadge doc={peek} />
                  <Progress body={peek.body} />
                </div>
                <SheetTitle className="text-lg leading-snug">{peek.title}</SheetTitle>
                <SheetDescription className="font-mono text-xs">{peek.path}</SheetDescription>
                <LinkedDocuments group={peekGroup} selected={peek} select={(doc) => setPeekPath(doc.path)} />
                <div className="flex items-center gap-1">
                  <IconButton label="Previous card (k)" onClick={() => step(-1)}>
                    <ChevronUp className="size-4" />
                  </IconButton>
                  <IconButton label="Next card (j)" onClick={() => step(1)}>
                    <ChevronDown className="size-4" />
                  </IconButton>
                  {at >= 0 && (
                    <span className="text-xs text-muted-foreground tabular-nums">
                      {at + 1} of {column.length} in {LABELS[peekGroup.status]}
                    </span>
                  )}
                  <div className="ml-auto flex items-center gap-1">
                    <DocActions doc={peek} ctx={ctx} open={menuOpen} onOpenChange={setMenuOpen} />
                    <Button variant="outline" size="sm" className="h-8 gap-1.5" onClick={() => openFull(peek)}>
                      <Maximize2 className="size-3.5" />
                      Open in list
                    </Button>
                  </div>
                </div>
              </SheetHeader>
              <ScrollArea ref={previewScroll} className="min-h-0 flex-1">
                <div className="px-6 py-5">
                  <DocBody doc={peek} openLink={openLink} />
                </div>
              </ScrollArea>
            </>
          )}
        </SheetContent>
      </Sheet>
    </>
  );
}
