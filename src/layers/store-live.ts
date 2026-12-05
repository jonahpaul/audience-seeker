// The production stores (docs/decisions/0006, "Services"; contracts C11, C14).
//
// `StoreLive(root)` reads and writes text files under `root`. A path is relative, with '/'
// between segments; one that is absolute, empty, or has an empty, '.' or '..' segment is
// refused. The root is resolved through symbolic links, and so is the part of the path that
// already exists: when that leads outside the root, the call is refused before anything is
// created. A write goes to `<target>.tmp` in the same folder, is flushed, and is renamed over
// the target, so a reader sees the old file or the new one and never half of one.
//
// `StoreDryRun(root)` reads the same way and checks a write's path by the same rules, but
// writes nothing (C14).
//
// A failure is `{ _tag: 'StoreFailure' }` alone: no path, no system message.
import { lstat, mkdir, open, readFile, realpath, rename, rm } from 'node:fs/promises';
import { isAbsolute, join, sep } from 'node:path';

import { Effect, Layer } from 'effect';

import { Store, type StoreFailure } from '../services/store.js';

const FAILURE: StoreFailure = { _tag: 'StoreFailure' };

const attempt = <A>(run: () => Promise<A>): Effect.Effect<A, StoreFailure> =>
  Effect.tryPromise({ try: run, catch: () => FAILURE });

const NUL = String.fromCharCode(0);

/** The segments of an acceptable relative path, or null. */
const segmentsOf = (path: string): ReadonlyArray<string> | null => {
  if (path === '' || isAbsolute(path) || path.includes('\\') || path.includes(NUL)) return null;
  const segments = path.split('/');
  for (const segment of segments) {
    if (segment === '' || segment === '.' || segment === '..') return null;
  }
  return segments;
};

const isInside = (realRoot: string, real: string): boolean => {
  if (real === realRoot) return true;
  const prefix = realRoot.endsWith(sep) ? realRoot : `${realRoot}${sep}`;
  return real.startsWith(prefix);
};

const codeOf = (error: unknown): unknown =>
  typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;

/** What exists of a path: its longest prefix that exists (a dangling link counts). */
interface Located {
  /** The full path on disk, under the resolved root. */
  readonly full: string;
  /** True when the whole path exists. */
  readonly exists: boolean;
  /** True when the whole path exists and is a folder (after following links). */
  readonly isFolder: boolean;
}

/**
 * Finds the longest existing prefix of `segments` under the resolved root and checks that it
 * resolves inside the root. Throws (and so fails the call) when it does not, when a link
 * dangles, or when a prefix is something other than a folder.
 */
const locate = async (root: string, segments: ReadonlyArray<string>): Promise<Located> => {
  const realRoot = await realpath(root);
  let existing = realRoot;
  let depth = 0;
  for (const segment of segments) {
    const next = join(existing, segment);
    try {
      await lstat(next);
    } catch (error) {
      if (codeOf(error) === 'ENOENT') break;
      throw error; // ENOTDIR and the like: the path cannot be used
    }
    existing = next;
    depth += 1;
  }
  // realpath follows every link on the way; a dangling one throws.
  const resolved = await realpath(existing);
  if (!isInside(realRoot, resolved)) throw new Error('outside the root');
  const full = join(realRoot, ...segments);
  const exists = depth === segments.length;
  const isFolder = exists && (await lstat(resolved)).isDirectory();
  if (!exists && depth > 0 && !(await lstat(resolved)).isDirectory()) {
    throw new Error('below a file');
  }
  return { full, exists, isFolder };
};

const readAt = (root: string, path: string): Effect.Effect<string | null, StoreFailure> => {
  const segments = segmentsOf(path);
  if (segments === null) return Effect.fail(FAILURE);
  return attempt(async () => {
    const located = await locate(root, segments);
    if (!located.exists) return null;
    if (located.isFolder) throw new Error('a folder');
    return await readFile(located.full, 'utf8');
  });
};

/** Writes `text` to `<full>.tmp`, flushes it, and renames it over `full`. */
const replaceFile = async (full: string, text: string): Promise<void> => {
  const temporary = `${full}.tmp`;
  // A leftover temporary file is removed first (a link is removed, not followed), and the new
  // one is created exclusively, so the write never follows a link planted under that name.
  await rm(temporary, { force: true });
  const handle = await open(temporary, 'wx');
  try {
    await handle.writeFile(text, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await rename(temporary, full);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
};

const writeAt = (
  root: string,
  path: string,
  text: string,
  dryRun: boolean,
): Effect.Effect<void, StoreFailure> => {
  const segments = segmentsOf(path);
  if (segments === null) return Effect.fail(FAILURE);
  return attempt(async () => {
    const located = await locate(root, segments);
    if (located.isFolder) throw new Error('a folder');
    if (dryRun) return;
    const folderSegments = segments.slice(0, -1);
    if (folderSegments.length > 0) {
      await mkdir(join(await realpath(root), ...folderSegments), { recursive: true });
      // Check again now that the folders exist.
      await locate(root, folderSegments);
    }
    await replaceFile(located.full, text);
  });
};

/** Reads and writes text files under `root`. */
export const StoreLive = (root: string): Layer.Layer<Store> =>
  Layer.succeed(Store, {
    read: (path) => readAt(root, path),
    write: (path, text) => writeAt(root, path, text, false),
  });

/** Reads like StoreLive; a write checks its path the same way and changes nothing (C14). */
export const StoreDryRun = (root: string): Layer.Layer<Store> =>
  Layer.succeed(Store, {
    read: (path) => readAt(root, path),
    write: (path, text) => writeAt(root, path, text, true),
  });
