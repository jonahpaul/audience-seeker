// The entry point: docs/decisions/0007-entry-point-and-schedule.md, acceptance criteria 1 to 4
// (C14, C16). `program` gets the test fetcher and a collecting log sink from
// tests/support/run-layers.ts and builds its own store over a temporary folder that holds the
// fixture configuration of tests/fixtures/run/.
//
// Standard output and standard error are public logs. Around every call, process.stdout.write,
// process.stderr.write and the console methods are captured, and nothing may go through them:
// the test sink is the only place lines may go.
//
// Clock: DAY_1 is 2026-03-14T20:00:00Z, as in tests/integration/run.test.ts. Every value is
// invented.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { inspect } from 'node:util';

import { describe, expect, it } from '@effect/vitest';
import { Effect, Layer } from 'effect';
import { TestClock } from 'effect/testing';

import { program, type MainOptions } from '../../src/main.js';
import { Fetcher } from '../../src/services/fetcher.js';
import { LogSink } from '../../src/services/logger.js';
import { isRecord } from '../support/config-checks.js';
import {
  allowListViolation,
  collectingSink,
  fetched,
  linesOf,
  testFetcher,
  type FetchAnswer,
} from '../support/run-layers.js';

// The note's declarations, repeated so the test keeps its types while src/main.ts is missing.
interface MainOptionsShape {
  readonly root: string | undefined;
  readonly dryRun: boolean;
}
type MainEffect = Effect.Effect<number, never, Fetcher | LogSink>;

const runMain = (options: MainOptionsShape): MainEffect => {
  const typed: MainOptions = options;
  return program(typed);
};

type FileEntry = readonly [path: string, text: string];

const fixture = (name: string): string =>
  readFileSync(new URL(`../fixtures/run/${name}`, import.meta.url), 'utf8');

const DAY_1 = Date.UTC(2026, 2, 14, 20, 0, 0, 0);
const NEWS_URL = 'https://ledger.harborvale.example/feed.xml';
const BULLETIN_URL = 'https://bulletin.saltmarsh.example/atom.xml';
const BULLETIN_MODIFIED = 'Sat, 14 Mar 2026 12:00:00 GMT';
const SOURCES = 'config/sources.json';
const SUBJECT = 'config/subject.json';
const HEALTH = 'state/health.json';
const RUN_STARTED = '{"event":"run_started"}';
const EXPECTED_LOG = fixture('expected/log-lines.txt').trimEnd().split('\n');
const EXPECTED: ReadonlyArray<FileEntry> = [
  ['state/evidence.json', fixture('expected/evidence.json.txt')],
  [HEALTH, fixture('expected/health.json.txt')],
  ['state/markers.json', fixture('expected/markers.json.txt')],
  ['digest/2026-03-15.md', fixture('expected/digest-2026-03-15.md.txt')],
  ['README.md', fixture('expected/README.md.txt')],
];

// A phrase planted in configuration, state and defect messages. It must reach no output.
const PLANTED_WORDS: ReadonlyArray<string> = ['marrowpine', 'thistlewick'];
const PLANTED_NAME = 'Marrowpine Thistlewick';
const PLANTED_URL = 'https://marrowpine.thistlewick.example/feed.xml';
const PLANTED_DEFECT = `the source said ${PLANTED_NAME} at ${PLANTED_URL}`;

const configFiles = (): Array<FileEntry> => [
  [SOURCES, fixture('config/sources.json')],
  [SUBJECT, fixture('config/subject.json')],
];

const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

/** The fixture configuration with the planted phrase as the subject and a source's address. */
const plantedConfig = (tickMinutes = 30): Array<FileEntry> => {
  const parsed: unknown = JSON.parse(fixture('config/sources.json'));
  const list: unknown = isRecord(parsed) ? parsed['sources'] : [];
  const [news, bulletin]: ReadonlyArray<unknown> = Array.isArray(list) ? list : [];
  const planted = { ...(isRecord(news) ? news : {}), url: PLANTED_URL };
  const sources = [planted, bulletin];
  const config = { tick_minutes: tickMinutes, time_zone: 'Etc/GMT-10', sources };
  const subject = { names: [PLANTED_NAME], role_titles: [], excerpt_chars: 280 };
  return [
    [SOURCES, json(config)],
    [SUBJECT, json(subject)],
  ];
};

const standardAnswers = (): Map<string, FetchAnswer> => {
  const news = fetched(fixture('feeds/news.xml.txt'), '"ledger-5102"', null);
  const bulletin = fetched(fixture('feeds/bulletin.xml.txt'), null, BULLETIN_MODIFIED);
  return new Map<string, FetchAnswer>([
    [NEWS_URL, news],
    [BULLETIN_URL, bulletin],
  ]);
};

const makeRoot = (files: ReadonlyArray<FileEntry>): string => {
  const root = mkdtempSync(join(tmpdir(), 'main-'));
  for (const [path, text] of files) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
};

const removeRoot = (root: string): Effect.Effect<void> => {
  return Effect.sync(() => {
    rmSync(root, { recursive: true, force: true });
  });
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

/** The paths under `root`, without times or text. */
const pathsOf = (root: string): Array<string> => {
  return tree(root).map((entry) => entry.slice(0, entry.indexOf(' ')).replace(/\/$/, ''));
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

/** Runs `program` at DAY_1 with the output captured. */
const main = (
  options: MainOptionsShape,
  fetcherLayer: Layer.Layer<Fetcher> = testFetcher(standardAnswers()).layer,
  sinkLayer?: Layer.Layer<LogSink>,
): Effect.Effect<Outcome> => {
  const sink = collectingSink();
  const layer = Layer.mergeAll(fetcherLayer, sinkLayer ?? sink.layer);
  return Effect.gen(function* () {
    yield* TestClock.setTime(DAY_1);
    const capture = yield* Effect.sync(startCapture);
    const run = Effect.provide(runMain(options), layer);
    const code = yield* run.pipe(Effect.ensuring(Effect.sync(capture.stop)));
    return { code, lines: sink.lines, printed: capture.printed };
  });
};

/** Nothing printed, and every line is one the logger may write. */
const expectOnlyLoggerLines = (outcome: Outcome): void => {
  expect(outcome.printed, 'output outside the log sink').toEqual([]);
  for (const line of outcome.lines) expect(allowListViolation(line), line).toBeNull();
};

/** A failed run logs at most `run_started` (docs/decisions/0006). */
const expectFailedRunLines = (outcome: Outcome): void => {
  expectOnlyLoggerLines(outcome);
  expect(outcome.lines.length).toBeLessThanOrEqual(1);
  for (const line of outcome.lines) expect(line).toBe(RUN_STARTED);
};

const expectNoPlanted = (outcome: Outcome): void => {
  const text = [...outcome.lines, ...outcome.printed].join('\n').toLowerCase();
  for (const word of PLANTED_WORDS) expect(text.includes(word), `output holds ${word}`).toBe(false);
};

describe('the output capture', () => {
  it('records what goes through standard output, standard error and the console', () => {
    const capture = startCapture();
    try {
      process.stdout.write('one\n');
      process.stderr.write(new TextEncoder().encode('two\n'));
      console.log('three');
      console.error(new Error('four'));
    } finally {
      capture.stop();
    }
    expect(capture.printed.slice(0, 3)).toEqual(['one\n', 'two\n', 'three']);
    expect(capture.printed[3]).toContain('four');
  });
});

describe('criterion 1: a real run (C16)', () => {
  it.effect('exit code 0, the five files written, and only the run lines', () => {
    const root = makeRoot(configFiles());
    const test = Effect.gen(function* () {
      const outcome = yield* main({ root, dryRun: false });
      expect(outcome.code).toBe(0);
      for (const [path, text] of EXPECTED) {
        expect(readFileSync(join(root, path), 'utf8'), path).toBe(text);
      }
      const files = [...configFiles(), ...EXPECTED].map(([path]) => path);
      const folders = ['config', 'digest', 'state'];
      expect(pathsOf(root).sort()).toEqual([...files, ...folders].sort());
      expect(outcome.lines).toEqual(EXPECTED_LOG);
      expectOnlyLoggerLines(outcome);
    });
    return test.pipe(Effect.ensuring(removeRoot(root)));
  });
});

describe('criterion 2: a dry run (C14)', () => {
  it.effect('exit code 0, the same lines, and no file created or changed', () => {
    const root = makeRoot(configFiles());
    const test = Effect.gen(function* () {
      const before = tree(root);
      const outcome = yield* main({ root, dryRun: true });
      expect(outcome.code).toBe(0);
      expect(tree(root)).toEqual(before);
      expect(outcome.lines).toEqual(EXPECTED_LOG);
      expectOnlyLoggerLines(outcome);
    });
    return test.pipe(Effect.ensuring(removeRoot(root)));
  });
});

type RootCase = readonly [label: string, rootOf: (folder: string) => string | undefined];

const rootCases: ReadonlyArray<RootCase> = [
  ['undefined', () => undefined],
  ['empty', () => ''],
  // Relative to the working folder, it names a folder with a valid configuration.
  ['relative', (folder) => relative(process.cwd(), folder)],
  ['missing on disk', (folder) => join(folder, 'absent')],
  ['a file, not a folder', (folder) => join(folder, SOURCES)],
];

type FileCase = readonly [label: string, files: ReadonlyArray<FileEntry>, code: number];

const withoutSubject = plantedConfig().filter(([path]) => path !== SUBJECT);
const withoutSources = plantedConfig().filter(([path]) => path !== SOURCES);
const brokenSubject: FileEntry = [SUBJECT, `{"names": ["${PLANTED_NAME}"`];
const brokenHealth: FileEntry = [HEALTH, `{"sources":[{"source":"${PLANTED_NAME}"`];
const folderState: FileEntry = ['state/evidence.json/inner.json', '{}'];

const fileCases: ReadonlyArray<FileCase> = [
  ['the sources file missing', withoutSources, 2],
  ['the subject file not JSON', [...withoutSubject, brokenSubject], 2],
  ['the sources file invalid', plantedConfig(0), 2],
  ['a state file that does not decode', [...plantedConfig(), brokenHealth], 3],
  ['a state file that is a folder', [...plantedConfig(), folderState], 3],
];

describe('criterion 3: exit codes 2 and 3, nothing written (C14, C16)', () => {
  for (const [label, rootOf] of rootCases) {
    it.effect(`root ${label}: exit code 2, and the folder is left as it was`, () => {
      const folder = makeRoot(configFiles());
      const root = rootOf(folder);
      const test = Effect.gen(function* () {
        const before = tree(folder);
        const outcome = yield* main({ root, dryRun: false });
        expect(outcome.code).toBe(2);
        expect(tree(folder)).toEqual(before);
        expect(existsSync(join(folder, 'absent'))).toBe(false);
        expectFailedRunLines(outcome);
      });
      return test.pipe(Effect.ensuring(removeRoot(folder)));
    });
  }

  it('the relative case is relative and leads to the folder', () => {
    const folder = join(tmpdir(), 'main-relative');
    const root = relative(process.cwd(), folder);
    expect(root.startsWith('/')).toBe(false);
    expect(join(process.cwd(), root)).toBe(folder);
  });

  it('the planted configuration holds the phrase', () => {
    const text = plantedConfig().join('\n');
    expect(text).toContain(PLANTED_URL);
    expect(text).toContain(PLANTED_NAME);
  });

  for (const [label, files, code] of fileCases) {
    it.effect(`${label}: exit code ${code}, nothing written, nothing of it printed`, () => {
      const root = makeRoot(files);
      const test = Effect.gen(function* () {
        const before = tree(root);
        const outcome = yield* main({ root, dryRun: false });
        expect(outcome.code).toBe(code);
        expect(tree(root)).toEqual(before);
        expectFailedRunLines(outcome);
        expectNoPlanted(outcome);
      });
      return test.pipe(Effect.ensuring(removeRoot(root)));
    });
  }
});

describe('criterion 4: a defect prints nothing (C16)', () => {
  it.effect('a defect in every fetch is those sources failing: exit code 0', () => {
    const dying = Layer.succeed(Fetcher, {
      fetch: () => Effect.die(new Error(PLANTED_DEFECT)),
    });
    const root = makeRoot(plantedConfig());
    const test = Effect.gen(function* () {
      const outcome = yield* main({ root, dryRun: false }, dying);
      expect(outcome.code).toBe(0);
      const failures = linesOf(outcome.lines, 'source_failed');
      expect(failures.map((line) => line['error_class'])).toEqual(['internal', 'internal']);
      expectOnlyLoggerLines(outcome);
      expectNoPlanted(outcome);
    });
    return test.pipe(Effect.ensuring(removeRoot(root)));
  });

  // `program` builds its own store, so the defect outside a source comes from the log sink.
  // Whether the logger passes a sink defect on (exit code 4) or drops it and the run finishes
  // (exit code 0) is not settled by the note; either way nothing fails and nothing is printed.
  it.effect('a log sink that dies: an exit code, and the phrase is in no output', () => {
    const dying = Layer.succeed(LogSink, {
      write: () => Effect.die(new Error(PLANTED_DEFECT)),
    });
    const fetcher = testFetcher(standardAnswers()).layer;
    const root = makeRoot(plantedConfig());
    const test = Effect.gen(function* () {
      const outcome = yield* main({ root, dryRun: false }, fetcher, dying);
      expect([0, 4]).toContain(outcome.code);
      expect(outcome.printed).toEqual([]);
      expectNoPlanted(outcome);
    });
    return test.pipe(Effect.ensuring(removeRoot(root)));
  });
});
