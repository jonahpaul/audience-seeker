// The entry point, beyond tests/integration/main.test.ts (docs/decisions/0007, "Entry point";
// C14, C16).
//
// 1. Defects through `programWith`: a store whose read or write dies with a planted phrase is
//    exit code 4, and nothing is printed; a log sink that dies does not stop the run.
// 2. The file run as a child process, started the way the `collect` script in package.json
//    starts it, against a temporary folder whose configuration has no sources, so no request is
//    made. The child's environment is built here: CIVIC_PRIVATE_DIR and CIVIC_DRY_RUN are always
//    removed from what this process has and set only by the case, so a developer's own private
//    checkout is never the one used.
//
// Every value is invented.
import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspect } from 'node:util';

import { describe, expect, it } from '@effect/vitest';
import { Effect, Layer } from 'effect';
import { TestClock } from 'effect/testing';

import { program, programWith } from '../../src/main.js';
import { Fetcher } from '../../src/services/fetcher.js';
import { LogSink } from '../../src/services/logger.js';
import { Store } from '../../src/services/store.js';
import {
  allowListViolation,
  collectingSink,
  fetched,
  type FetchAnswer,
  memoryStore,
  testFetcher,
} from '../support/run-layers.js';

const REPO = fileURLToPath(new URL('../../', import.meta.url));
const fixture = (name: string): string =>
  readFileSync(new URL(`../fixtures/run/${name}`, import.meta.url), 'utf8');

const DAY_1 = Date.UTC(2026, 2, 14, 20, 0, 0, 0);
const PLANTED_WORDS: ReadonlyArray<string> = ['quillorn', 'brackenmoor'];
const PLANTED_DEFECT = 'the store said Quillorn Brackenmoor at https://quillorn.example/x';

type FileEntry = readonly [path: string, text: string];

const fixtureConfig = (): Array<FileEntry> => [
  ['config/sources.json', fixture('config/sources.json')],
  ['config/subject.json', fixture('config/subject.json')],
];

/** A configuration with no sources: a run reads it and makes no request. */
const emptyConfig = (): Array<FileEntry> => [
  ['config/sources.json', '{"tick_minutes": 30, "time_zone": "Etc/UTC", "sources": []}\n'],
  ['config/subject.json', fixture('config/subject.json')],
];

const makeRoot = (files: ReadonlyArray<FileEntry>): string => {
  const root = mkdtempSync(join(tmpdir(), 'main-extra-'));
  for (const [path, text] of files) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
};

const removeRoot = (root: string): void => {
  rmSync(root, { recursive: true, force: true });
};

/** Every folder and file under `root`, with modification times and file text, sorted. */
const tree = (root: string, prefix = ''): Array<string> => {
  const names = readdirSync(join(root, prefix)).sort();
  return names.flatMap((name) => {
    const path = prefix === '' ? name : `${prefix}/${name}`;
    const stat = statSync(join(root, path));
    if (stat.isDirectory()) return [`${path}/ ${stat.mtimeMs}`, ...tree(root, path)];
    return [`${path} ${stat.mtimeMs}: ${readFileSync(join(root, path), 'utf8')}`];
  });
};

const chunkText = (chunk: unknown): string => {
  if (typeof chunk === 'string') return chunk;
  if (chunk instanceof Uint8Array) return new TextDecoder().decode(chunk);
  return inspect(chunk, { depth: 6 });
};

const CONSOLE_METHODS = ['log', 'info', 'warn', 'error', 'debug', 'trace', 'dir'];

/** Replaces the process's output functions with recorders until `stop` is called. */
const startCapture = () => {
  const printed: Array<string> = [];
  const saved: Array<readonly [target: object, name: string, original: unknown]> = [];
  const record = (...args: ReadonlyArray<unknown>): boolean => {
    printed.push(args.map(chunkText).join(' '));
    return true;
  };
  const replace = (target: object, name: string): void => {
    saved.push([target, name, Reflect.get(target, name)]);
    Reflect.set(target, name, record);
  };
  replace(process.stdout, 'write');
  replace(process.stderr, 'write');
  for (const name of CONSOLE_METHODS) replace(console, name);
  const stop = (): void => {
    for (const [target, name, original] of saved.reverse()) Reflect.set(target, name, original);
  };
  return { printed, stop };
};

interface Outcome {
  readonly code: number;
  readonly lines: ReadonlyArray<string>;
  readonly printed: ReadonlyArray<string>;
}

/** Runs `effect` at DAY_1 with a collecting sink (unless one is given) and output captured. */
const captured = (
  effect: Effect.Effect<number, never, Fetcher | LogSink>,
  sinkLayer?: Layer.Layer<LogSink>,
): Effect.Effect<Outcome> => {
  const sink = collectingSink();
  const layer = Layer.mergeAll(testFetcher().layer, sinkLayer ?? sink.layer);
  return Effect.gen(function* () {
    yield* TestClock.setTime(DAY_1);
    const capture = yield* Effect.sync(startCapture);
    const code = yield* Effect.provide(effect, layer).pipe(
      Effect.ensuring(Effect.sync(capture.stop)),
    );
    return { code, lines: sink.lines, printed: capture.printed };
  });
};

const expectNoPlanted = (outcome: Outcome): void => {
  const text = [...outcome.lines, ...outcome.printed].join('\n').toLowerCase();
  for (const word of PLANTED_WORDS) expect(text.includes(word), `output holds ${word}`).toBe(false);
};

/** A store over the fixture configuration whose read of `path` dies with the planted phrase. */
const storeDyingOn = (operation: 'read' | 'write'): Layer.Layer<Store> => {
  const memory = memoryStore(fixtureConfig());
  return Layer.effect(
    Store,
    Effect.gen(function* () {
      const inner = yield* Store;
      return {
        read: (path: string) =>
          operation === 'read' && path.startsWith('state/')
            ? Effect.die(new Error(PLANTED_DEFECT))
            : inner.read(path),
        write: (path: string, text: string) =>
          operation === 'write' ? Effect.die(new Error(PLANTED_DEFECT)) : inner.write(path, text),
      };
    }),
  ).pipe(Layer.provide(memory.layer));
};

describe('defects through programWith (C16)', () => {
  for (const operation of ['read', 'write'] as const) {
    it.effect(`a store whose ${operation} dies: exit code 4, and nothing is printed`, () => {
      const root = makeRoot([]);
      const test = Effect.gen(function* () {
        const options = { root, dryRun: false };
        const outcome = yield* captured(programWith(options, storeDyingOn(operation)));
        expect(outcome.code).toBe(4);
        expect(outcome.printed).toEqual([]);
        for (const line of outcome.lines) expect(allowListViolation(line), line).toBeNull();
        expect(outcome.lines).not.toContain(expect.stringContaining('run_finished'));
        expectNoPlanted(outcome);
      });
      return test.pipe(Effect.ensuring(Effect.sync(() => removeRoot(root))));
    });
  }

  it.effect('programWith refuses an unusable root before the store is used', () => {
    const store = storeDyingOn('read');
    return Effect.gen(function* () {
      const outcome = yield* captured(programWith({ root: 'relative/root', dryRun: false }, store));
      expect(outcome.code).toBe(2);
      expect(outcome.lines).toEqual([]);
      expect(outcome.printed).toEqual([]);
    });
  });

  it.effect('a log sink that dies does not stop the run: exit code 0 and the files written', () => {
    const root = makeRoot(fixtureConfig());
    const dying = Layer.succeed(LogSink, { write: () => Effect.die(new Error(PLANTED_DEFECT)) });
    const answers = new Map<string, FetchAnswer>([
      ['https://ledger.harborvale.example/feed.xml', fetched(fixture('feeds/news.xml.txt'))],
    ]);
    const test = Effect.gen(function* () {
      yield* TestClock.setTime(DAY_1);
      const capture = yield* Effect.sync(startCapture);
      const layer = Layer.mergeAll(testFetcher(answers).layer, dying);
      const code = yield* Effect.provide(program({ root, dryRun: false }), layer).pipe(
        Effect.ensuring(Effect.sync(capture.stop)),
      );
      expect(code).toBe(0);
      expect(capture.printed).toEqual([]);
      expect(readFileSync(join(root, 'state/health.json'), 'utf8')).not.toBe('');
      expect(readFileSync(join(root, 'README.md'), 'utf8')).not.toBe('');
    });
    return test.pipe(Effect.ensuring(Effect.sync(() => removeRoot(root))));
  });
});

// ---------------------------------------------------------------------------------------
// The file run directly
// ---------------------------------------------------------------------------------------

const COLLECT = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8')).scripts.collect;
// The collect script runs `vpx` from node_modules/.bin; the child does the same.
const VPX = join(REPO, 'node_modules/.bin/vpx');
const CHILD_TIMEOUT = 30_000;

interface ChildResult {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

/**
 * The environment for the child: this one without CIVIC_*, NODE_OPTIONS, NODE_TEST*, GITHUB_*
 * or RUNNER_*. On an Actions runner the GITHUB_* variables point at the step's own files
 * (GITHUB_OUTPUT, GITHUB_ENV, ...), which a child must not be able to write to, and the result
 * must not depend on which machine runs the test.
 */
const childEnv = (extra: Readonly<Record<string, string>>): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (/^(CIVIC_|NODE_TEST|GITHUB_|RUNNER_)/.test(key) || key === 'NODE_OPTIONS') continue;
    env[key] = value;
  }
  return { ...env, ...extra };
};

/** Runs the collect script's command, with `args` after it, in the repository folder. */
const runChild = (
  args: ReadonlyArray<string>,
  extra: Readonly<Record<string, string>>,
): ChildResult => {
  const words = String(COLLECT).split(' ');
  const result = spawnSync(VPX, [...words.slice(1), ...args], {
    cwd: REPO,
    env: childEnv(extra),
    encoding: 'utf8',
    timeout: CHILD_TIMEOUT,
  });
  if (result.error !== undefined) throw result.error;
  if (result.signal !== null) throw new Error(`the child was stopped by ${result.signal}`);
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
};

const linesIn = (stdout: string): Array<string> => {
  expect(stdout === '' || stdout.endsWith('\n'), 'every line ends with a newline').toBe(true);
  return stdout === '' ? [] : stdout.slice(0, -1).split('\n');
};

/** A finished run of no sources: the two lines, each one the logger may write. */
const expectFinishedEmptyRun = (result: ChildResult): void => {
  expect(result.stderr).toBe('');
  expect(result.status).toBe(0);
  const lines = linesIn(result.stdout);
  for (const line of lines) expect(allowListViolation(line), line).toBeNull();
  expect(lines[0]).toBe('{"event":"run_started"}');
  expect(lines).toHaveLength(2);
  expect(lines[1]).toMatch(
    /^\{"duration_ms":\d+,"event":"run_finished","failed":0,"items":0,"matched":0,"sources":0,"stored":0\}$/,
  );
};

describe('the file run directly, as the collect script runs it (C14, C16)', () => {
  it('the collect script runs src/main.ts with vpx and without Node warnings', () => {
    expect(COLLECT).toBe('vpx --no-warnings src/main.ts');
  });

  const dryRuns: ReadonlyArray<
    readonly [label: string, args: ReadonlyArray<string>, extra: Record<string, string>]
  > = [
    ['--dry-run', ['--dry-run'], {}],
    ['CIVIC_DRY_RUN=1', [], { CIVIC_DRY_RUN: '1' }],
  ];
  for (const [label, args, extra] of dryRuns) {
    it(
      `${label}: exit code 0, the logger's lines only, and nothing written`,
      () => {
        const root = makeRoot(emptyConfig());
        try {
          const before = tree(root);
          const result = runChild(args, { ...extra, CIVIC_PRIVATE_DIR: root });
          expectFinishedEmptyRun(result);
          expect(tree(root)).toEqual(before);
        } finally {
          removeRoot(root);
        }
      },
      CHILD_TIMEOUT,
    );
  }

  it(
    'a real run: exit code 0, the logger lines only, and the state written',
    () => {
      const root = makeRoot(emptyConfig());
      try {
        const result = runChild([], { CIVIC_PRIVATE_DIR: root });
        expectFinishedEmptyRun(result);
        expect(readdirSync(join(root, 'state')).sort()).toEqual([
          'evidence.json',
          'health.json',
          'markers.json',
        ]);
        expect(readFileSync(join(root, 'README.md'), 'utf8')).not.toBe('');
      } finally {
        removeRoot(root);
      }
    },
    CHILD_TIMEOUT,
  );

  const refused: ReadonlyArray<
    readonly [label: string, args: ReadonlyArray<string>, extra: Record<string, string>]
  > = [
    ['an unknown argument', ['--dry-runs'], {}],
    ['a second argument after --dry-run', ['--dry-run', 'now'], {}],
    ['a CIVIC_DRY_RUN other than 0 or 1', [], { CIVIC_DRY_RUN: 'yes' }],
  ];
  for (const [label, args, extra] of refused) {
    it(
      `${label}: exit code 2, nothing printed and nothing written`,
      () => {
        const root = makeRoot(emptyConfig());
        try {
          const before = tree(root);
          const result = runChild(args, { ...extra, CIVIC_PRIVATE_DIR: root });
          expect(result.status).toBe(2);
          expect(result.stdout).toBe('');
          expect(result.stderr).toBe('');
          expect(tree(root)).toEqual(before);
        } finally {
          removeRoot(root);
        }
      },
      CHILD_TIMEOUT,
    );
  }

  it(
    'CIVIC_PRIVATE_DIR missing: exit code 2, nothing printed',
    () => {
      const result = runChild(['--dry-run'], {});
      expect(result.status).toBe(2);
      expect(result.stdout).toBe('');
      expect(result.stderr).toBe('');
    },
    CHILD_TIMEOUT,
  );

  it(
    'a configuration that does not decode: exit code 2, only the first line',
    () => {
      const root = makeRoot([['config/sources.json', '{"sources": "Quillorn Brackenmoor"']]);
      try {
        const result = runChild(['--dry-run'], { CIVIC_PRIVATE_DIR: root });
        expect(result.status).toBe(2);
        expect(result.stdout).toBe('{"event":"run_started"}\n');
        expect(result.stderr).toBe('');
      } finally {
        removeRoot(root);
      }
    },
    CHILD_TIMEOUT,
  );

  it(
    'importing the file starts nothing',
    () => {
      const root = makeRoot(emptyConfig());
      const scratch = mkdtempSync(join(tmpdir(), 'main-import-'));
      try {
        const importer = join(scratch, 'importer.ts');
        const target = JSON.stringify(join(REPO, 'src/main.ts'));
        writeFileSync(importer, `await import(${target});\n`);
        const before = tree(root);
        const result = spawnSync(VPX, ['--no-warnings', importer], {
          cwd: REPO,
          env: childEnv({ CIVIC_PRIVATE_DIR: root }),
          encoding: 'utf8',
          timeout: CHILD_TIMEOUT,
        });
        expect(result.error).toBeUndefined();
        expect(result.status).toBe(0);
        expect(result.stdout).toBe('');
        expect(result.stderr).toBe('');
        expect(tree(root)).toEqual(before);
      } finally {
        removeRoot(root);
        removeRoot(scratch);
      }
    },
    CHILD_TIMEOUT,
  );
});

// The workflow's collect step runs `vp run collect`, and the step fails only if that command
// exits non-zero. So the exit code must come through `vp run`, not only through the file.
describe('vp run collect, as the workflow step runs it', () => {
  /** Runs `vp run collect` from the PATH in the repository folder. */
  const runCollect = (extra: Readonly<Record<string, string>>): ChildResult => {
    const result = spawnSync('vp', ['run', 'collect'], {
      cwd: REPO,
      env: childEnv(extra),
      encoding: 'utf8',
      timeout: CHILD_TIMEOUT,
    });
    if (result.error !== undefined) throw result.error;
    if (result.signal !== null) throw new Error(`the child was stopped by ${result.signal}`);
    return { status: result.status, stdout: result.stdout, stderr: result.stderr };
  };

  const unusable: ReadonlyArray<readonly [label: string, extra: Record<string, string>]> = [
    ['a relative root', { CIVIC_PRIVATE_DIR: 'relative/root', CIVIC_DRY_RUN: '1' }],
    ['no root', { CIVIC_DRY_RUN: '1' }],
  ];
  for (const [label, extra] of unusable) {
    it(
      `${label}: the command exits non-zero`,
      () => {
        const result = runCollect(extra);
        expect(result.status).not.toBe(0);
        expect(result.status).not.toBeNull();
        expect(result.stdout).not.toContain('run_finished');
      },
      CHILD_TIMEOUT,
    );
  }

  it(
    'a configuration that does not decode: the command exits non-zero',
    () => {
      const root = makeRoot([['config/sources.json', '{"sources": 7}\n']]);
      try {
        const result = runCollect({ CIVIC_PRIVATE_DIR: root, CIVIC_DRY_RUN: '1' });
        expect(result.status).not.toBe(0);
        expect(result.stdout).toContain('{"event":"run_started"}\n');
        expect(result.stdout).not.toContain('run_finished');
      } finally {
        removeRoot(root);
      }
    },
    CHILD_TIMEOUT,
  );

  it(
    'control: a dry run over a usable folder exits 0',
    () => {
      const root = makeRoot(emptyConfig());
      try {
        const before = tree(root);
        const result = runCollect({ CIVIC_PRIVATE_DIR: root, CIVIC_DRY_RUN: '1' });
        expect(result.status).toBe(0);
        expect(result.stdout).toContain('"event":"run_finished"');
        expect(tree(root)).toEqual(before);
      } finally {
        removeRoot(root);
      }
    },
    CHILD_TIMEOUT,
  );
});
