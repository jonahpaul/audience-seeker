// StoreLive and StoreDryRun on a real file system: docs/decisions/0006, "Services", acceptance
// criterion 10 and the second half of criterion 8 (C11, C14). Each test works in its own
// temporary folder under os.tmpdir(), holding `root` (the store's root) and `outside` (a
// neighbour the store must never reach), and removes it afterwards.
import {
  existsSync,
  type Dirent,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from '@effect/vitest';
import { Effect, type Layer } from 'effect';

import { StoreDryRun, StoreLive } from '../../src/layers/store-live.js';
import { Store } from '../../src/services/store.js';
import type { StoreFailureShape } from '../support/run-layers.js';

interface StoreShape {
  readonly read: (path: string) => Effect.Effect<string | null, StoreFailureShape>;
  readonly write: (path: string, text: string) => Effect.Effect<void, StoreFailureShape>;
}

interface Folders {
  readonly root: string;
  readonly outside: string;
}

const OUTSIDE_TEXT = 'Outside note for the Wrenfield archive.\n';

type InFolders<A, E> = (folders: Folders) => Effect.Effect<A, E>;

/** Runs `body` with a fresh root and outside folder, then removes both. */
const inFolders = <A, E>(body: InFolders<A, E>): Effect.Effect<A, E> => {
  const base = mkdtempSync(join(tmpdir(), 'store-live-'));
  const root = join(base, 'root');
  const outside = join(base, 'outside');
  mkdirSync(root);
  mkdirSync(outside);
  writeFileSync(join(outside, 'note.txt'), OUTSIDE_TEXT);
  const cleanUp = Effect.sync(() => {
    rmSync(base, { recursive: true, force: true });
  });
  return body({ root, outside }).pipe(Effect.ensuring(cleanUp));
};

/** The store of `layer`, handed to `use`. */
const withStore = <A, E>(
  layer: Layer.Layer<Store>,
  use: (store: StoreShape) => Effect.Effect<A, E>,
) => {
  const program = Effect.gen(function* () {
    const store: StoreShape = yield* Store;
    return yield* use(store);
  });
  return program.pipe(Effect.provide(layer));
};

const live = (root: string): Layer.Layer<Store> => StoreLive(root);
const dryRun = (root: string): Layer.Layer<Store> => StoreDryRun(root);

const byName = (a: Dirent, b: Dirent): number => (a.name < b.name ? -1 : 1);

/** Every file and folder under `dir`, relative, sorted; folders end with '/'. */
const tree = (dir: string, prefix = ''): Array<string> => {
  const entries = readdirSync(join(dir, prefix), { withFileTypes: true }).sort(byName);
  return entries.flatMap((entry) => {
    const path = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
    return entry.isDirectory() ? [`${path}/`, ...tree(dir, path)] : [path];
  });
};

const put = (root: string, path: string, text: string): void => {
  mkdirSync(join(root, path, '..'), { recursive: true });
  writeFileSync(join(root, path), text);
};

const expectStoreFailure = (failure: StoreFailureShape): void => {
  expect(failure._tag).toBe('StoreFailure');
  expect(JSON.stringify(failure)).not.toContain('Wrenfield');
};

describe('StoreLive reads and writes whole files (criterion 8, C11)', () => {
  it.effect('write creates missing folders, and read returns the exact text', () =>
    inFolders(({ root }) =>
      withStore(live(root), (store) =>
        Effect.gen(function* () {
          const text = 'Caf\u{E9} at Gull Point \u{2014} Mara Quill\n';
          yield* store.write('digest/2026-03-15.md', text);
          expect(readFileSync(join(root, 'digest/2026-03-15.md'), 'utf8')).toBe(text);
          expect(yield* store.read('digest/2026-03-15.md')).toBe(text);
          expect(tree(root)).toEqual(['digest/', 'digest/2026-03-15.md']);
        }),
      ),
    ),
  );

  it.effect('read gives null for a missing file and for a file in a missing folder', () =>
    inFolders(({ root }) =>
      withStore(live(root), (store) =>
        Effect.gen(function* () {
          expect(yield* store.read('README.md')).toBeNull();
          expect(yield* store.read('state/evidence.json')).toBeNull();
          expect(tree(root)).toEqual([]);
        }),
      ),
    ),
  );

  it.effect('a write replaces the file and leaves no .tmp file', () =>
    inFolders(({ root }) =>
      withStore(live(root), (store) =>
        Effect.gen(function* () {
          yield* store.write('state/evidence.json', '{"first":true}\n');
          yield* store.write('state/evidence.json', '{"second":true}\n');
          expect(yield* store.read('state/evidence.json')).toBe('{"second":true}\n');
          expect(tree(root)).toEqual(['state/', 'state/evidence.json']);
        }),
      ),
    ),
  );

  it.effect('a leftover .tmp file is never read, and the next write replaces it', () =>
    inFolders(({ root }) =>
      withStore(live(root), (store) =>
        Effect.gen(function* () {
          put(root, 'state/health.json', 'complete old text\n');
          put(root, 'state/health.json.tmp', '{"sources": [{"since": "2026-');
          put(root, 'state/markers.json.tmp', 'half of a markers file');
          expect(yield* store.read('state/health.json')).toBe('complete old text\n');
          expect(yield* store.read('state/markers.json')).toBeNull();
          yield* store.write('state/health.json', 'complete new text\n');
          expect(yield* store.read('state/health.json')).toBe('complete new text\n');
          expect(readFileSync(join(root, 'state/health.json'), 'utf8')).toBe('complete new text\n');
          expect(existsSync(join(root, 'state/health.json.tmp'))).toBe(false);
          yield* store.write('state/markers.json', 'whole markers file\n');
          expect(tree(root)).toEqual(['state/', 'state/health.json', 'state/markers.json']);
        }),
      ),
    ),
  );

  it.effect('a write onto a folder fails, and the folder and its content stay', () =>
    inFolders(({ root }) =>
      withStore(live(root), (store) =>
        Effect.gen(function* () {
          put(root, 'state/evidence.json/keep.txt', 'kept\n');
          const failure = yield* Effect.flip(store.write('state/evidence.json', 'new text\n'));
          expectStoreFailure(failure);
          expect(readFileSync(join(root, 'state/evidence.json/keep.txt'), 'utf8')).toBe('kept\n');
        }),
      ),
    ),
  );

  it.effect('a write below a regular file fails, and the file is unchanged', () =>
    inFolders(({ root }) =>
      withStore(live(root), (store) =>
        Effect.gen(function* () {
          put(root, 'README.md', 'dashboard text\n');
          const failure = yield* Effect.flip(store.write('README.md/inner.md', 'new text\n'));
          expectStoreFailure(failure);
          expect(readFileSync(join(root, 'README.md'), 'utf8')).toBe('dashboard text\n');
          expect(yield* store.read('README.md')).toBe('dashboard text\n');
        }),
      ),
    ),
  );
});

describe('StoreLive stays inside its root (criterion 10)', () => {
  it.effect('an absolute path fails for read and write, even one inside the root', () =>
    inFolders(({ root, outside }) =>
      withStore(live(root), (store) =>
        Effect.gen(function* () {
          expectStoreFailure(yield* Effect.flip(store.read(join(outside, 'note.txt'))));
          expectStoreFailure(yield* Effect.flip(store.write(join(outside, 'note.txt'), 'x\n')));
          expectStoreFailure(yield* Effect.flip(store.write(join(outside, 'new.txt'), 'x\n')));
          put(root, 'README.md', 'inside\n');
          expectStoreFailure(yield* Effect.flip(store.read(join(root, 'README.md'))));
          expectStoreFailure(yield* Effect.flip(store.write(join(root, 'state/a.json'), 'x\n')));
          expect(readFileSync(join(outside, 'note.txt'), 'utf8')).toBe(OUTSIDE_TEXT);
          expect(tree(outside)).toEqual(['note.txt']);
          expect(tree(root)).toEqual(['README.md']);
        }),
      ),
    ),
  );

  it.effect('a path that leaves the root through .. fails for read and write', () =>
    inFolders(({ root, outside }) =>
      withStore(live(root), (store) =>
        Effect.gen(function* () {
          expectStoreFailure(yield* Effect.flip(store.read('../outside/note.txt')));
          expectStoreFailure(yield* Effect.flip(store.write('../outside/note.txt', 'x\n')));
          expectStoreFailure(yield* Effect.flip(store.write('state/../../outside/new.txt', 'x\n')));
          expectStoreFailure(yield* Effect.flip(store.write('../root-sibling.txt', 'x\n')));
          expect(readFileSync(join(outside, 'note.txt'), 'utf8')).toBe(OUTSIDE_TEXT);
          expect(tree(outside)).toEqual(['note.txt']);
          expect(tree(join(root, '..'))).toEqual(['outside/', 'outside/note.txt', 'root/']);
        }),
      ),
    ),
  );

  it.effect('a path through a symlinked folder that leaves the root fails', () =>
    inFolders(({ root, outside }) =>
      withStore(live(root), (store) =>
        Effect.gen(function* () {
          symlinkSync(outside, join(root, 'linked'), 'dir');
          expectStoreFailure(yield* Effect.flip(store.read('linked/note.txt')));
          expectStoreFailure(yield* Effect.flip(store.write('linked/note.txt', 'x\n')));
          expectStoreFailure(yield* Effect.flip(store.write('linked/new.txt', 'x\n')));
          expectStoreFailure(yield* Effect.flip(store.write('linked/deeper/new.txt', 'x\n')));
          expect(readFileSync(join(outside, 'note.txt'), 'utf8')).toBe(OUTSIDE_TEXT);
          expect(tree(outside)).toEqual(['note.txt']);
        }),
      ),
    ),
  );

  it.effect('a symlinked file that points outside the root fails for read and write', () =>
    inFolders(({ root, outside }) =>
      withStore(live(root), (store) =>
        Effect.gen(function* () {
          mkdirSync(join(root, 'state'));
          symlinkSync(join(outside, 'note.txt'), join(root, 'state/evidence.json'), 'file');
          expectStoreFailure(yield* Effect.flip(store.read('state/evidence.json')));
          expectStoreFailure(yield* Effect.flip(store.write('state/evidence.json', 'x\n')));
          expect(readFileSync(join(outside, 'note.txt'), 'utf8')).toBe(OUTSIDE_TEXT);
          expect(tree(outside)).toEqual(['note.txt']);
        }),
      ),
    ),
  );
});

describe('StoreDryRun reads like StoreLive and writes nothing (C14)', () => {
  it.effect('read returns the file text, or null when the file is missing', () =>
    inFolders(({ root }) =>
      withStore(dryRun(root), (store) =>
        Effect.gen(function* () {
          put(root, 'config/sources.json', '{"tick_minutes":30}\n');
          expect(yield* store.read('config/sources.json')).toBe('{"tick_minutes":30}\n');
          expect(yield* store.read('state/evidence.json')).toBeNull();
        }),
      ),
    ),
  );

  it.effect('write succeeds and changes nothing on disk, for new and existing files', () =>
    inFolders(({ root }) =>
      withStore(dryRun(root), (store) =>
        Effect.gen(function* () {
          put(root, 'README.md', 'old dashboard\n');
          const before = tree(root);
          yield* store.write('README.md', 'new dashboard\n');
          yield* store.write('state/evidence.json', '{"evidence":[],"version":1}\n');
          yield* store.write('digest/2026-03-15.md', 'digest\n');
          expect(tree(root)).toEqual(before);
          expect(readFileSync(join(root, 'README.md'), 'utf8')).toBe('old dashboard\n');
          expect(yield* store.read('README.md')).toBe('old dashboard\n');
          expect(yield* store.read('state/evidence.json')).toBeNull();
        }),
      ),
    ),
  );

  it.effect('read keeps the same limits: an absolute or .. path fails', () =>
    inFolders(({ root, outside }) =>
      withStore(dryRun(root), (store) =>
        Effect.gen(function* () {
          expectStoreFailure(yield* Effect.flip(store.read(join(outside, 'note.txt'))));
          expectStoreFailure(yield* Effect.flip(store.read('../outside/note.txt')));
        }),
      ),
    ),
  );
});
