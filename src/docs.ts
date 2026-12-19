import fs from 'node:fs';
import path from 'node:path';
import { linkSpecs, parseStatus, sortDocs, type Doc } from './status.js';

export * from './status.js';

export function loadDocs(root: string): Doc[] {
  const base = path.join(root, 'docs/superpowers');
  if (!fs.existsSync(base)) {
    let children: fs.Dirent[];
    try {
      children = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      return [];
    }
    return sortDocs(
      children
        .filter((entry) => entry.isDirectory())
        .flatMap((entry) => {
          try {
            const child = path.join(root, entry.name);
            if (!fs.existsSync(path.join(child, 'docs/superpowers'))) return [];
            return loadDocs(child).map((doc) => ({ ...doc, repo: entry.name, title: `[${entry.name}] ${doc.title}` }));
          } catch {
            return [];
          }
        }),
    );
  }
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

// Calls onChange (debounced: editors and agents write in bursts) when a plan or spec changes. Returns a stop function.
// One recursive watcher on docs/superpowers covers plans/ and specs/, including ones created later (writing-plans
// makes plans/ after the spec). While that folder is missing, a 1 s poll waits for it: a poll cannot miss the folder
// appearing, where a parent watcher can (macOS drops events while a watcher starts).
export function watchDocs(root: string, onChange: () => void): () => void {
  const base = path.join(root, 'docs/superpowers');
  if (!fs.existsSync(base)) {
    const watchers = new Map<string, () => void>();
    const syncChildren = () => {
      let entries: fs.Dirent[] = [];
      try {
        entries = fs.readdirSync(root, { withFileTypes: true });
      } catch {
        /* root disappeared */
      }
      const names = new Set(entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name));
      for (const [name, stop] of watchers)
        if (!names.has(name)) {
          stop();
          watchers.delete(name);
          onChange();
        }
      for (const name of names)
        if (!watchers.has(name)) {
          watchers.set(name, watchSingle(path.join(root, name), onChange));
          onChange();
        }
    };
    syncChildren();
    const poll = setInterval(syncChildren, 1000).unref();
    const stopRoot = watchSingle(root, onChange);
    return () => {
      clearInterval(poll);
      stopRoot();
      for (const stop of watchers.values()) stop();
    };
  }
  return watchSingle(root, onChange);
}

function watchSingle(root: string, onChange: () => void): () => void {
  const base = path.join(root, 'docs/superpowers');
  let watcher: fs.FSWatcher | undefined;
  let poll: NodeJS.Timeout | undefined;
  let timer: NodeJS.Timeout | undefined;
  let ino = 0; // identity of the watched folder: git checkout can delete and recreate it under the same path
  const inode = () => {
    try {
      return fs.statSync(base).ino;
    } catch {
      return 0;
    }
  };
  const changed = () => {
    clearTimeout(timer);
    timer = setTimeout(onChange, 150);
    timer.unref();
  };
  const close = () => {
    watcher?.close();
    watcher = undefined;
    clearInterval(poll);
  };
  // Rewatches from scratch, then reloads: that reload also covers writes made while the new watcher was starting.
  const resync = () => {
    sync();
    changed();
  };
  function sync() {
    close();
    ino = inode();
    if (ino) {
      try {
        watcher = fs.watch(base, { recursive: true }, () => (inode() === ino ? changed() : resync()));
      } catch {
        /* removed between the stat and the watch: poll below */
      }
    }
    if (watcher) {
      // Separate calls: on Linux a recursive watcher's unref() returns undefined, so chaining off it throws.
      watcher.on('error', resync); // Windows reports a deleted folder as EPERM; unhandled, it would crash the process
      watcher.unref();
      return;
    }
    poll = setInterval(() => inode() && resync(), 1000).unref();
  }
  sync();
  return () => {
    clearTimeout(timer);
    close();
  };
}
