// The collection run and a source that answers "slow down": docs/decisions/0012, rules 3 and 4,
// acceptance criteria 3 to 8 (C08, C13, C16, C17). A source whose fetch fails with
// `rate_limited` has the outcome `failed`: health `failing`, nothing of it stored, stored evidence
// untouched, counted in `failed`, and its `source_failed` line carries `error_class:
// "rate_limited"`. Unlike every other failure, its `checked` is set to the start of the run's
// tick, with its stored `etag` and `last_modified` kept (both null when it had no entry), so by
// docs/decisions/0009 it is not asked again until its next cadence slot. A paged source is all or
// nothing (0010), whichever page was answered 429.
//
// Layers come from tests/support/run-layers.ts (recording fetcher, in-memory store, collecting
// sink); one dry-run case uses StoreDryRun over a temporary folder. The clock is the test clock.
//
// Configuration: tests/fixtures/run/config/sources.json, a 30-minute tick in Etc/GMT-10 with
// src-news (feed, 30-minute cadence) and src-bulletin (feed, 60-minute cadence), in that order.
// DAY_1 is 2026-03-14T20:00:00Z (2026-03-15 06:00 in the configured zone); DAY_2 is one day later.
// The paged cases use their own configuration, as in run.paged.test.ts. Every name, place and
// host is invented; hosts are under .example.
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

import { describe, expect, it } from '@effect/vitest';
import { Effect, Layer } from 'effect';
import { TestClock } from 'effect/testing';

import { StoreDryRun } from '../../src/layers/store-live.js';
import { run } from '../../src/pipeline/run.js';
import { isRecord } from '../support/config-checks.js';
import {
  allowListViolation,
  collectingSink,
  fetched,
  fetchFailure,
  linesOf,
  memoryStore,
  NOT_MODIFIED,
  testFetcher,
  type FetchAnswer,
  type FetchRequestShape,
} from '../support/run-layers.js';

interface RunSummaryShape {
  readonly sources: number;
  readonly failed: number;
  readonly items: number;
  readonly matched: number;
  readonly stored: number;
}

type RunEffect = Effect.Effect<RunSummaryShape, unknown>;
type FileEntry = readonly [path: string, text: string];
type JsonObject = Record<string, unknown>;

const fixture = (name: string): string =>
  readFileSync(new URL(`../fixtures/run/${name}`, import.meta.url), 'utf8');

const canonicalText = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

const listOf = (value: unknown): ReadonlyArray<unknown> => (Array.isArray(value) ? value : []);

const textOf = (value: unknown): string => (typeof value === 'string' ? value : '?');

const MINUTE = 60_000;
const DAY_1 = Date.UTC(2026, 2, 14, 20, 0, 0, 0);
const DAY_2 = DAY_1 + 86_400_000;
const DAY_1_TICK = '2026-03-14T20:00:00.000Z';
const DAY_2_TICK = '2026-03-15T20:00:00.000Z';
const DAY_2_NEXT_TICK = '2026-03-15T20:30:00.000Z';

const NEWS_URL = 'https://ledger.harborvale.example/feed.xml';
const BULLETIN_URL = 'https://bulletin.saltmarsh.example/atom.xml';
const NEWS_ETAG = '"ledger-5102"';
const NEWER_ETAG = '"ledger-5200"';
const BULLETIN_MODIFIED = 'Sat, 14 Mar 2026 12:00:00 GMT';
const QUILL_ETAG = '"bulletin-411"';
const QUILL_MODIFIED = 'Sun, 15 Mar 2026 09:00:00 GMT';
const QUILL_KEY = 'tag:bulletin.saltmarsh.example,2026:411';

const SOURCES = 'config/sources.json';
const SUBJECT = 'config/subject.json';
const EVIDENCE = 'state/evidence.json';
const HEALTH = 'state/health.json';
const MARKERS = 'state/markers.json';
const README = 'README.md';
const DIGEST_2 = 'digest/2026-03-16.md';

const NEWS_BODY = fixture('feeds/news.xml.txt');
const BULLETIN_BODY = fixture('feeds/bulletin.xml.txt');
const QUILL_BODY = fixture('feeds/bulletin-quill.xml.txt');
const EXPECTED_EVIDENCE = fixture('expected/evidence.json.txt');

const V1_MARKERS = readFileSync(
  new URL('../fixtures/state/markers.v1.json', import.meta.url),
  'utf8',
);

const RATE_LIMITED = fetchFailure('rate_limited');

const configFiles = (): Array<FileEntry> => [
  [SOURCES, fixture('config/sources.json')],
  [SUBJECT, fixture('config/subject.json')],
];

/** The private repository as the DAY_1 fixture run of 0006 leaves it (markers version 2). */
const afterDay1 = (): Array<FileEntry> => [
  ...configFiles(),
  [EVIDENCE, EXPECTED_EVIDENCE],
  [HEALTH, fixture('expected/health.json.txt')],
  [MARKERS, fixture('expected/markers.json.txt')],
  ['digest/2026-03-15.md', fixture('expected/digest-2026-03-15.md.txt')],
  [README, fixture('expected/README.md.txt')],
];

const withFile = (files: ReadonlyArray<FileEntry>, path: string, text: string): FileEntry[] => [
  ...files.filter(([name]) => name !== path),
  [path, text],
];

interface MarkersEntry {
  readonly checked: string | null;
  readonly etag: string | null;
  readonly last_modified: string | null;
  readonly source: string;
}

/** One entry of the markers file, keys in canonical order. */
const entry = (
  source: string,
  checked: string | null,
  etag: string | null,
  lastModified: string | null,
): MarkersEntry => ({ checked, etag, last_modified: lastModified, source });

const markersText = (latestDigest: string | null, entries: ReadonlyArray<MarkersEntry>): string =>
  canonicalText({ latest_digest: latestDigest, sources: entries, version: 2 });

type HealthRow = readonly [source: string, since: string, state: string];

const healthText = (rows: ReadonlyArray<HealthRow>): string =>
  canonicalText({
    sources: rows.map(([source, since, state]) => ({ since, source, state })),
    version: 1,
  });

/** The DAY_1 entries of the expected markers fixture. */
const DAY_1_NEWS = entry('src-news', DAY_1_TICK, NEWS_ETAG, null);

// ---------------------------------------------------------------------------------------
// Harness.
// ---------------------------------------------------------------------------------------

function setup(files: Iterable<FileEntry>, answers: Map<string, FetchAnswer>) {
  const fetcher = testFetcher(answers);
  const store = memoryStore(files);
  const sink = collectingSink();
  const layer = Layer.mergeAll(fetcher.layer, store.layer, sink.layer);
  return { fetcher, store, sink, layer };
}
type Env = ReturnType<typeof setup>;

const runAt = (env: Env, at: number): RunEffect =>
  Effect.gen(function* () {
    yield* TestClock.setTime(at);
    return yield* Effect.provide(run, env.layer);
  });

const summaryOf = (
  sources: number,
  failed: number,
  items: number,
  matched: number,
  stored: number,
): RunSummaryShape => ({ sources, failed, items, matched, stored });

const request = (
  url: string,
  etag: string | null = null,
  lastModified: string | null = null,
): FetchRequestShape => ({ url, etag, lastModified });

const urlsOf = (env: Env): ReadonlyArray<string> => env.fetcher.requests.map((r) => r.url);

/** A stored JSON file as an object, or an empty object when the file does not exist. */
const fileObject = (env: Env, path: string): JsonObject => {
  const text = env.store.files.get(path);
  if (text === undefined) return {};
  const value: unknown = JSON.parse(text);
  if (!isRecord(value)) throw new Error(`${path} is not a JSON object`);
  return value;
};

/** The parsed markers file. It must exist, be version 2 and be in canonical form. */
const markersFile = (env: Env): JsonObject => {
  const text = env.store.files.get(MARKERS);
  expect(text, 'state/markers.json exists').toBeDefined();
  const parsed = fileObject(env, MARKERS);
  expect(text).toBe(canonicalText(parsed));
  expect(parsed['version']).toBe(2);
  return parsed;
};

const entriesOf = (env: Env): ReadonlyArray<unknown> => listOf(markersFile(env)['sources']);

const entryOf = (env: Env, source: string): unknown =>
  entriesOf(env).find((e) => isRecord(e) && e['source'] === source);

/** The health state of one source, or undefined when it has none. */
const healthOf = (env: Env, source: string): string | undefined => {
  for (const row of listOf(fileObject(env, HEALTH)['sources'])) {
    if (isRecord(row) && row['source'] === source) return textOf(row['state']);
  }
  return undefined;
};

/** The stored evidence records of one source, in stored order. */
const recordsOf = (env: Env, source: string): ReadonlyArray<JsonObject> => {
  const mine: Array<JsonObject> = [];
  for (const record of listOf(fileObject(env, EVIDENCE)['evidence'])) {
    if (isRecord(record) && record['source'] === source) mine.push(record);
  }
  return mine;
};

const keysOf = (env: Env, source: string): ReadonlyArray<string> => {
  const keys = recordsOf(env, source).map((record) => textOf(record['item_key']));
  return keys.sort();
};

/** Each source_failed line as 'source adapter error_class'. */
const failuresOf = (lines: ReadonlyArray<string>): ReadonlyArray<string> => {
  return linesOf(lines, 'source_failed').map((line) => {
    const fields = [line['source'], line['adapter'], line['error_class']];
    return fields.map(textOf).join(' ');
  });
};

/** Text from the fixtures, the configuration and the answer that must never reach a log line. */
const NEEDLES: ReadonlyArray<string> = [
  'harborvale',
  'saltmarsh',
  'thornwick',
  '.example',
  'mara quill',
  'quill',
  'ledger-5',
  'bulletin-411',
  'mar 2026',
  'retry',
  'too many',
  'slow down',
  'etc/gmt-10',
];

const expectSafeLog = (lines: ReadonlyArray<string>): void => {
  expect(lines.length).toBeGreaterThan(0);
  for (const line of lines) {
    expect(allowListViolation(line), line).toBeNull();
    const lower = line.toLowerCase();
    for (const needle of NEEDLES) expect(lower.includes(needle), `log: ${needle}`).toBe(false);
  }
};

/** DAY_2 answers: the news source rate-limited, the bulletin with a new matching item. */
const newsLimitedQuill = (): Map<string, FetchAnswer> =>
  new Map<string, FetchAnswer>([
    [NEWS_URL, RATE_LIMITED],
    [BULLETIN_URL, fetched(QUILL_BODY, QUILL_ETAG, QUILL_MODIFIED)],
  ]);

/** DAY_2 answers: the news source rate-limited, the bulletin not modified. */
const newsLimitedQuiet = (): Map<string, FetchAnswer> =>
  new Map<string, FetchAnswer>([
    [NEWS_URL, RATE_LIMITED],
    [BULLETIN_URL, NOT_MODIFIED],
  ]);

/** First-run answers: the news source rate-limited, the bulletin with its usual feed. */
const newsLimitedFirstRun = (): Map<string, FetchAnswer> =>
  new Map<string, FetchAnswer>([
    [NEWS_URL, RATE_LIMITED],
    [BULLETIN_URL, fetched(BULLETIN_BODY, null, BULLETIN_MODIFIED)],
  ]);

// ---------------------------------------------------------------------------------------
// Criterion 3: the outcome of a 429.
// ---------------------------------------------------------------------------------------

describe('criterion 3: one source answered 429 (C08, C16)', () => {
  it.effect('its log line says rate_limited and run_finished counts it in failed', () => {
    const env = setup(afterDay1(), newsLimitedQuill());
    return Effect.gen(function* () {
      const summary = yield* runAt(env, DAY_2);
      expect(summary).toEqual(summaryOf(2, 1, 2, 1, 1));
      expect(failuresOf(env.sink.lines)).toEqual(['src-news feed rate_limited']);
      const [failedLine] = linesOf(env.sink.lines, 'source_failed');
      const keys = Object.keys(failedLine ?? {}).filter((key) => key !== 'duration_ms');
      expect(keys.sort()).toEqual(['adapter', 'error_class', 'event', 'source']);
      const finished = linesOf(env.sink.lines, 'run_finished');
      expect(finished).toHaveLength(1);
      expect(finished[0]).toMatchObject(summaryOf(2, 1, 2, 1, 1));
      expectSafeLog(env.sink.lines);
    });
  });

  it.effect('its health is failing from the run date; the other source stays ok', () => {
    const env = setup(afterDay1(), newsLimitedQuill());
    return Effect.gen(function* () {
      yield* runAt(env, DAY_2);
      expect(env.store.files.get(HEALTH)).toBe(
        healthText([
          ['src-bulletin', '2026-03-15', 'ok'],
          ['src-news', '2026-03-16', 'failing'],
        ]),
      );
      const digest = env.store.files.get(DIGEST_2) ?? '';
      expect(digest.split('\n')).toContain('- ` src-news `: failing since 2026-03-16');
    });
  });

  it.effect('evidence stored before the run is byte-identical after it', () => {
    const env = setup(afterDay1(), newsLimitedQuiet());
    return Effect.gen(function* () {
      const summary = yield* runAt(env, DAY_2);
      expect(summary.failed).toBe(1);
      expect(env.store.files.get(EVIDENCE)).toBe(EXPECTED_EVIDENCE);
    });
  });

  it.effect('its earlier records stay while another source stores a new one', () => {
    const env = setup(afterDay1(), newsLimitedQuill());
    return Effect.gen(function* () {
      const before: unknown = JSON.parse(EXPECTED_EVIDENCE);
      const all = listOf(isRecord(before) ? before['evidence'] : null);
      const newsBefore = all.filter((r) => isRecord(r) && r['source'] === 'src-news');
      expect(newsBefore.length).toBeGreaterThan(0);
      yield* runAt(env, DAY_2);
      expect(recordsOf(env, 'src-news')).toEqual(newsBefore);
    });
  });

  it.effect('the other source is processed as usual: its record, check and validators', () => {
    const env = setup(afterDay1(), newsLimitedQuill());
    return Effect.gen(function* () {
      yield* runAt(env, DAY_2);
      expect(urlsOf(env)).toEqual([NEWS_URL, BULLETIN_URL]);
      expect(keysOf(env, 'src-bulletin')).toContain(QUILL_KEY);
      expect(entryOf(env, 'src-bulletin')).toEqual(
        entry('src-bulletin', DAY_2_TICK, QUILL_ETAG, QUILL_MODIFIED),
      );
    });
  });

  it.effect('all but the markers entry is as after a 500 in the same position', () => {
    // A differential check: the 429 and the 500 differ only in when the source is asked again.
    const limited = setup(afterDay1(), newsLimitedQuill());
    const answers = newsLimitedQuill();
    answers.set(NEWS_URL, fetchFailure('http_server_error'));
    const broken = setup(afterDay1(), answers);
    return Effect.gen(function* () {
      const a = yield* runAt(limited, DAY_2);
      const b = yield* runAt(broken, DAY_2);
      expect(a).toEqual(b);
      expect(limited.fetcher.requests).toEqual(broken.fetcher.requests);
      for (const path of [EVIDENCE, HEALTH, DIGEST_2, README]) {
        expect(limited.store.files.get(path), path).toBe(broken.store.files.get(path));
      }
      expect(entryOf(limited, 'src-bulletin')).toEqual(entryOf(broken, 'src-bulletin'));
      expect(entryOf(broken, 'src-news')).toEqual(DAY_1_NEWS);
      expect(entryOf(limited, 'src-news')).toEqual(entry('src-news', DAY_2_TICK, NEWS_ETAG, null));
    });
  });

  it.effect('the bulletin rate-limited: the news source before it is processed as usual', () => {
    // The bulletin (second in the file) is rate-limited; the news source before it is fetched.
    const answers = new Map<string, FetchAnswer>([
      [NEWS_URL, fetched(NEWS_BODY, NEWER_ETAG, null)],
      [BULLETIN_URL, RATE_LIMITED],
    ]);
    const env = setup(afterDay1(), answers);
    return Effect.gen(function* () {
      const summary = yield* runAt(env, DAY_2);
      expect(summary.sources).toBe(2);
      expect(summary.failed).toBe(1);
      expect(failuresOf(env.sink.lines)).toEqual(['src-bulletin feed rate_limited']);
      expect(entryOf(env, 'src-news')).toEqual(entry('src-news', DAY_2_TICK, NEWER_ETAG, null));
      expect(healthOf(env, 'src-news')).toBe('ok');
      expect(healthOf(env, 'src-bulletin')).toBe('failing');
      expect(entryOf(env, 'src-bulletin')).toEqual(
        entry('src-bulletin', DAY_2_TICK, null, BULLETIN_MODIFIED),
      );
    });
  });

  it.effect('on a first run: failing, no record of it, the other source stored', () => {
    const answers = new Map<string, FetchAnswer>([
      [NEWS_URL, RATE_LIMITED],
      [BULLETIN_URL, fetched(BULLETIN_BODY, null, BULLETIN_MODIFIED)],
    ]);
    const env = setup(configFiles(), answers);
    return Effect.gen(function* () {
      const summary = yield* runAt(env, DAY_1);
      expect(summary.sources).toBe(2);
      expect(summary.failed).toBe(1);
      expect(recordsOf(env, 'src-news')).toEqual([]);
      expect(healthOf(env, 'src-news')).toBe('failing');
      expect(healthOf(env, 'src-bulletin')).toBe('ok');
      expect(failuresOf(env.sink.lines)).toEqual(['src-news feed rate_limited']);
      expectSafeLog(env.sink.lines);
    });
  });
});

// ---------------------------------------------------------------------------------------
// Criterion 4: the markers entry after a 429.
// ---------------------------------------------------------------------------------------

describe('criterion 4: checked moves to the tick start, the validators stay (C17)', () => {
  it.effect('after the run the markers file is exactly this', () => {
    // 20:17Z is in the tick that starts at 20:00Z.
    const env = setup(afterDay1(), newsLimitedQuiet());
    return Effect.gen(function* () {
      yield* runAt(env, DAY_2 + 17 * MINUTE);
      expect(env.store.files.get(MARKERS)).toBe(
        markersText('2026-03-16', [
          entry('src-bulletin', DAY_2_TICK, null, BULLETIN_MODIFIED),
          entry('src-news', DAY_2_TICK, NEWS_ETAG, null),
        ]),
      );
    });
  });

  it.effect('the request carried the stored validators', () => {
    const env = setup(afterDay1(), newsLimitedQuiet());
    return Effect.gen(function* () {
      yield* runAt(env, DAY_2);
      expect(env.fetcher.requests[0]).toEqual(request(NEWS_URL, NEWS_ETAG, null));
    });
  });

  it.effect('both stored validators are kept; checked is the tick start, not the instant', () => {
    const both = markersText('2026-03-15', [
      entry('src-bulletin', '2026-03-15T19:00:00.000Z', null, BULLETIN_MODIFIED),
      entry('src-news', '2026-03-15T19:30:00.000Z', NEWER_ETAG, QUILL_MODIFIED),
    ]);
    const env = setup(withFile(afterDay1(), MARKERS, both), newsLimitedQuiet());
    return Effect.gen(function* () {
      // 20:45Z: the tick starts at 20:30Z.
      yield* runAt(env, DAY_2 + 45 * MINUTE);
      expect(env.fetcher.requests[0]).toEqual(request(NEWS_URL, NEWER_ETAG, QUILL_MODIFIED));
      expect(entryOf(env, 'src-news')).toEqual(
        entry('src-news', DAY_2_NEXT_TICK, NEWER_ETAG, QUILL_MODIFIED),
      );
    });
  });

  it.effect('a source with no entry gets one with checked and both validators null', () => {
    const answers = new Map<string, FetchAnswer>([
      [NEWS_URL, RATE_LIMITED],
      [BULLETIN_URL, fetched(BULLETIN_BODY, null, BULLETIN_MODIFIED)],
    ]);
    const env = setup(configFiles(), answers);
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1 + 7 * MINUTE);
      expect(env.fetcher.requests[0]).toEqual(request(NEWS_URL));
      expect(env.store.files.get(MARKERS)).toBe(
        markersText('2026-03-15', [
          entry('src-bulletin', DAY_1_TICK, null, BULLETIN_MODIFIED),
          entry('src-news', DAY_1_TICK, null, null),
        ]),
      );
    });
  });

  it.effect('every source rate-limited on a first run: each gets an entry with checked', () => {
    const answers = new Map<string, FetchAnswer>([
      [NEWS_URL, RATE_LIMITED],
      [BULLETIN_URL, RATE_LIMITED],
    ]);
    const env = setup(configFiles(), answers);
    return Effect.gen(function* () {
      const summary = yield* runAt(env, DAY_1);
      expect(summary.failed).toBe(2);
      expect(entriesOf(env)).toEqual([
        entry('src-bulletin', DAY_1_TICK, null, null),
        entry('src-news', DAY_1_TICK, null, null),
      ]);
    });
  });

  it.effect('version 1 state: the entry is written as version 2 with its validators kept', () => {
    const env = setup(withFile(afterDay1(), MARKERS, V1_MARKERS), newsLimitedQuiet());
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1 + 10 * MINUTE);
      expect(env.fetcher.requests[0]).toEqual(request(NEWS_URL, NEWS_ETAG, null));
      expect(entryOf(env, 'src-news')).toEqual(entry('src-news', DAY_1_TICK, NEWS_ETAG, null));
    });
  });

  it.effect('a source not selected keeps its entry beside the rate-limited one', () => {
    // At 20:30Z on DAY_2, both checked at 20:00Z: only the 30-minute source is due.
    const state = markersText('2026-03-15', [
      entry('src-bulletin', DAY_2_TICK, null, BULLETIN_MODIFIED),
      entry('src-news', DAY_2_TICK, NEWS_ETAG, null),
    ]);
    const env = setup(withFile(afterDay1(), MARKERS, state), newsLimitedQuiet());
    return Effect.gen(function* () {
      yield* runAt(env, DAY_2 + 30 * MINUTE);
      expect(urlsOf(env)).toEqual([NEWS_URL]);
      expect(entriesOf(env)).toEqual([
        entry('src-bulletin', DAY_2_TICK, null, BULLETIN_MODIFIED),
        entry('src-news', DAY_2_NEXT_TICK, NEWS_ETAG, null),
      ]);
    });
  });
});

// ---------------------------------------------------------------------------------------
// Criterion 5: when the source is asked again.
// ---------------------------------------------------------------------------------------

describe('criterion 5: not again in the slot, again in the next (C17)', () => {
  it.effect('later runs in the same slot make no request and change no file', () => {
    const env = setup(afterDay1(), newsLimitedQuiet());
    return Effect.gen(function* () {
      yield* runAt(env, DAY_2);
      expect(env.fetcher.requests).toHaveLength(2);
      const files = new Map(env.store.files);
      const writes = env.store.writes.length;
      for (const at of [DAY_2 + 10 * MINUTE, DAY_2 + 30 * MINUTE - 1]) {
        const summary = yield* runAt(env, at);
        expect(summary).toEqual(summaryOf(0, 0, 0, 0, 0));
      }
      expect(urlsOf(env).slice(2)).toEqual([]);
      expect(env.store.files).toEqual(files);
      expect(env.store.writes.length).toBe(writes);
    });
  });

  it.effect('the next slot asks it again with the kept validators; ok makes it healthy', () => {
    const env = setup(afterDay1(), newsLimitedQuiet());
    return Effect.gen(function* () {
      yield* runAt(env, DAY_2);
      expect(healthOf(env, 'src-news')).toBe('failing');
      env.fetcher.answers.set(NEWS_URL, NOT_MODIFIED);
      yield* runAt(env, DAY_2 + 15 * MINUTE);
      expect(env.fetcher.requests).toHaveLength(2);
      expect(healthOf(env, 'src-news')).toBe('failing');
      const summary = yield* runAt(env, DAY_2 + 30 * MINUTE);
      expect(summary.sources).toBe(1);
      expect(summary.failed).toBe(0);
      // The 60-minute bulletin is still in its slot; only the news source is asked.
      expect(env.fetcher.requests.slice(2)).toEqual([request(NEWS_URL, NEWS_ETAG, null)]);
      expect(env.store.files.get(HEALTH)).toBe(
        healthText([
          ['src-bulletin', '2026-03-15', 'ok'],
          ['src-news', '2026-03-16', 'ok'],
        ]),
      );
      expect(entryOf(env, 'src-news')).toEqual(entry('src-news', DAY_2_NEXT_TICK, NEWS_ETAG, null));
    });
  });

  it.effect('the next slot with a new answer: stored as usual, validators replaced', () => {
    const env = setup(afterDay1(), newsLimitedQuiet());
    return Effect.gen(function* () {
      yield* runAt(env, DAY_2);
      env.fetcher.answers.set(NEWS_URL, fetched(NEWS_BODY, NEWER_ETAG, null));
      const summary = yield* runAt(env, DAY_2 + 40 * MINUTE);
      expect(summary.failed).toBe(0);
      expect(env.fetcher.requests.slice(2)).toEqual([request(NEWS_URL, NEWS_ETAG, null)]);
      expect(healthOf(env, 'src-news')).toBe('ok');
      expect(entryOf(env, 'src-news')).toEqual(
        entry('src-news', DAY_2_NEXT_TICK, NEWER_ETAG, null),
      );
      expect(failuresOf(env.sink.lines)).toEqual(['src-news feed rate_limited']);
    });
  });

  it.effect('the next slot answered 429 again: still failing, checked moves on again', () => {
    const env = setup(afterDay1(), newsLimitedQuiet());
    return Effect.gen(function* () {
      yield* runAt(env, DAY_2);
      yield* runAt(env, DAY_2 + 30 * MINUTE);
      expect(env.fetcher.requests.slice(2)).toEqual([request(NEWS_URL, NEWS_ETAG, null)]);
      expect(healthOf(env, 'src-news')).toBe('failing');
      expect(entryOf(env, 'src-news')).toEqual(entry('src-news', DAY_2_NEXT_TICK, NEWS_ETAG, null));
      yield* runAt(env, DAY_2 + 50 * MINUTE);
      expect(env.fetcher.requests).toHaveLength(3);
    });
  });

  it.effect('after several missed slots it is asked once, by the next run', () => {
    const env = setup(afterDay1(), newsLimitedQuiet());
    return Effect.gen(function* () {
      yield* runAt(env, DAY_2);
      env.fetcher.answers.set(NEWS_URL, NOT_MODIFIED);
      env.fetcher.answers.set(BULLETIN_URL, NOT_MODIFIED);
      yield* runAt(env, DAY_2 + 25 * MINUTE);
      expect(env.fetcher.requests).toHaveLength(2);
      yield* runAt(env, DAY_2 + 3 * 60 * MINUTE + 5 * MINUTE);
      expect(urlsOf(env).slice(2)).toEqual([NEWS_URL, BULLETIN_URL]);
      expect(healthOf(env, 'src-news')).toBe('ok');
    });
  });

  it.effect('a rate-limited 60-minute source is not asked again within its hour', () => {
    const answers = new Map<string, FetchAnswer>([
      [NEWS_URL, NOT_MODIFIED],
      [BULLETIN_URL, RATE_LIMITED],
    ]);
    const env = setup(afterDay1(), answers);
    return Effect.gen(function* () {
      yield* runAt(env, DAY_2);
      yield* runAt(env, DAY_2 + 30 * MINUTE);
      expect(urlsOf(env)).toEqual([NEWS_URL, BULLETIN_URL, NEWS_URL]);
      env.fetcher.answers.set(BULLETIN_URL, NOT_MODIFIED);
      yield* runAt(env, DAY_2 + 60 * MINUTE);
      expect(env.fetcher.requests.slice(3)).toEqual([
        request(NEWS_URL, NEWS_ETAG, null),
        request(BULLETIN_URL, null, BULLETIN_MODIFIED),
      ]);
      expect(healthOf(env, 'src-bulletin')).toBe('ok');
    });
  });

  it.effect('with no earlier entry: not again in the slot, then asked without validators', () => {
    const answers = new Map<string, FetchAnswer>([
      [NEWS_URL, RATE_LIMITED],
      [BULLETIN_URL, fetched(BULLETIN_BODY, null, BULLETIN_MODIFIED)],
    ]);
    const env = setup(configFiles(), answers);
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      yield* runAt(env, DAY_1 + 20 * MINUTE);
      expect(env.fetcher.requests).toHaveLength(2);
      env.fetcher.answers.set(NEWS_URL, fetched(NEWS_BODY, NEWS_ETAG, null));
      yield* runAt(env, DAY_1 + 30 * MINUTE);
      expect(env.fetcher.requests.slice(2)).toEqual([request(NEWS_URL)]);
      expect(healthOf(env, 'src-news')).toBe('ok');
      expect(entryOf(env, 'src-news')).toEqual(
        entry('src-news', '2026-03-14T20:30:00.000Z', NEWS_ETAG, null),
      );
    });
  });
});

// ---------------------------------------------------------------------------------------
// Criterion 6: a 403 in the same position.
// ---------------------------------------------------------------------------------------

describe('criterion 6: a 403 keeps the whole entry and is asked again in the slot', () => {
  const forbidden = (): Map<string, FetchAnswer> =>
    new Map<string, FetchAnswer>([
      [NEWS_URL, fetchFailure('http_client_error')],
      [BULLETIN_URL, NOT_MODIFIED],
    ]);

  it.effect('the entry is byte-identical and the next run in the slot asks again', () => {
    const env = setup(afterDay1(), forbidden());
    return Effect.gen(function* () {
      const summary = yield* runAt(env, DAY_2);
      expect(summary.failed).toBe(1);
      expect(failuresOf(env.sink.lines)).toEqual(['src-news feed http_client_error']);
      expect(healthOf(env, 'src-news')).toBe('failing');
      expect(env.store.files.get(MARKERS)).toBe(
        markersText('2026-03-16', [
          entry('src-bulletin', DAY_2_TICK, null, BULLETIN_MODIFIED),
          DAY_1_NEWS,
        ]),
      );
      const second = yield* runAt(env, DAY_2 + 10 * MINUTE);
      expect(second.sources).toBe(1);
      expect(env.fetcher.requests.slice(2)).toEqual([request(NEWS_URL, NEWS_ETAG, null)]);
      expect(entryOf(env, 'src-news')).toEqual(DAY_1_NEWS);
    });
  });

  it.effect('side by side: the 429 waits for the next slot, the 403 does not', () => {
    const limited = setup(afterDay1(), newsLimitedQuiet());
    const refused = setup(afterDay1(), forbidden());
    return Effect.gen(function* () {
      yield* runAt(limited, DAY_2);
      yield* runAt(refused, DAY_2);
      expect(limited.store.files.get(EVIDENCE)).toBe(refused.store.files.get(EVIDENCE));
      expect(limited.store.files.get(HEALTH)).toBe(refused.store.files.get(HEALTH));
      yield* runAt(limited, DAY_2 + 10 * MINUTE);
      yield* runAt(refused, DAY_2 + 10 * MINUTE);
      expect(urlsOf(limited)).toEqual([NEWS_URL, BULLETIN_URL]);
      expect(urlsOf(refused)).toEqual([NEWS_URL, BULLETIN_URL, NEWS_URL]);
    });
  });

  it.effect('a 403 on a source with no entry leaves no entry, and it is asked again', () => {
    const answers = new Map<string, FetchAnswer>([
      [NEWS_URL, fetchFailure('http_client_error')],
      [BULLETIN_URL, fetched(BULLETIN_BODY, null, BULLETIN_MODIFIED)],
    ]);
    const env = setup(configFiles(), answers);
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      expect(entryOf(env, 'src-news')).toBeUndefined();
      yield* runAt(env, DAY_1 + 5 * MINUTE);
      expect(env.fetcher.requests.slice(2)).toEqual([request(NEWS_URL)]);
    });
  });
});

// ---------------------------------------------------------------------------------------
// Criterion 7: a paged source answered 429 on a later page.
// ---------------------------------------------------------------------------------------

const HOST = 'https://listings.thornwick.example';
const pageUrl = (n: number): string => `${HOST}/api/events?page=${n}`;
const P1 = pageUrl(1);
const P2 = pageUrl(2);
const P3 = pageUrl(3);

const SUBJECT_TEXT = canonicalText({ names: ['Mara Quill'], role_titles: [], excerpt_chars: 280 });

const PAGED_CONFIG = canonicalText({
  tick_minutes: 30,
  time_zone: 'Etc/GMT-10',
  sources: [
    {
      id: 'src-events',
      status: 'active',
      adapter: 'json-api',
      url: P1,
      cadence_minutes: 30,
      authority: 'organizer_first_party',
      role_titles_apply: false,
      json: {
        items: 'data',
        key: 'id',
        url: 'page_url',
        title: 'title',
        text: 'description',
        next: 'next',
        max_pages: 5,
      },
    },
  ],
});

const pagedFiles = (): Array<FileEntry> => [
  [SOURCES, PAGED_CONFIG],
  [SUBJECT, SUBJECT_TEXT],
];

const element = (id: string, title: string, description: string) => ({
  id,
  page_url: `${HOST}/events/${id}`,
  title,
  description,
});

const page = (data: ReadonlyArray<unknown>, next: string | null): string =>
  JSON.stringify({ data, next });

const E101 = element('e-101', 'Mara Quill opens the lantern walk', 'Meet at the quay.');
const E102 = element('e-102', 'Ferry timetable change', 'Later sailings on Sunday.');
const E150 = element('e-150', 'Mara Quill at the harbour fair', 'Stalls and a brass band.');
const E201 = element('e-201', 'Quay market', 'Mara Quill will judge the jam contest.');
const E301 = element('e-301', 'Mara Quill reads at the library', 'Stories for the young.');

const threePages = (): Map<string, FetchAnswer> =>
  new Map<string, FetchAnswer>([
    [P1, fetched(page([E101, E102], P2))],
    [P2, fetched(page([E201], P3))],
    [P3, fetched(page([E301], null))],
  ]);

/** DAY_2: a new matching item on page 1, and page `limited` answered 429. */
const limitedOn = (limited: string): Map<string, FetchAnswer> => {
  const answers = threePages();
  answers.set(P1, fetched(page([E150, E101, E102], P2)));
  answers.set(limited, RATE_LIMITED);
  return answers;
};

/** The files a full DAY_1 run over the three pages leaves. */
const pagedAfterDay1 = (): Effect.Effect<Array<FileEntry>, unknown> =>
  Effect.gen(function* () {
    const env = setup(pagedFiles(), threePages());
    yield* runAt(env, DAY_1);
    expect(keysOf(env, 'src-events')).toEqual(['e-101', 'e-201', 'e-301']);
    return [...env.store.files.entries()];
  });

const eventsHealth = (since: string, state: string): string =>
  healthText([['src-events', since, state]]);

type PagedCase = readonly [label: string, limited: string, requested: ReadonlyArray<string>];

const PAGED_CASES: ReadonlyArray<PagedCase> = [
  ['the second page', P2, [P1, P2]],
  ['the first page', P1, [P1]],
  ['the third page', P3, [P1, P2, P3]],
];

describe('criterion 7: a paged source answered 429 (C08, all or nothing)', () => {
  for (const [label, limited, requested] of PAGED_CASES) {
    it.effect(`429 on ${label}: rate_limited, nothing stored, checked set, no page after`, () => {
      return Effect.gen(function* () {
        const env = setup(yield* pagedAfterDay1(), limitedOn(limited));
        const evidenceBefore = env.store.files.get(EVIDENCE);
        expect(evidenceBefore).toBeDefined();
        const summary = yield* runAt(env, DAY_2);
        expect(summary).toEqual(summaryOf(1, 1, 0, 0, 0));
        expect(env.fetcher.requests).toEqual(requested.map((url) => request(url)));
        expect(env.store.files.get(EVIDENCE)).toBe(evidenceBefore);
        expect(keysOf(env, 'src-events')).toEqual(['e-101', 'e-201', 'e-301']);
        expect(entryOf(env, 'src-events')).toEqual(entry('src-events', DAY_2_TICK, null, null));
        expect(env.store.files.get(HEALTH)).toBe(eventsHealth('2026-03-16', 'failing'));
        expect(failuresOf(env.sink.lines)).toEqual(['src-events json-api rate_limited']);
        expectSafeLog(env.sink.lines);
      });
    });
  }

  it.effect('429 on the second page: nothing of the first page is kept', () => {
    return Effect.gen(function* () {
      const env = setup(yield* pagedAfterDay1(), limitedOn(P2));
      yield* runAt(env, DAY_2);
      const written = env.store.writes.map((write) => write.text).join('\n');
      expect(written.includes('e-150')).toBe(false);
      expect(written.includes('harbour fair')).toBe(false);
    });
  });

  it.effect('not asked again in the slot; the next slot reads every page from the first', () => {
    return Effect.gen(function* () {
      const env = setup(yield* pagedAfterDay1(), limitedOn(P2));
      yield* runAt(env, DAY_2);
      const second = yield* runAt(env, DAY_2 + 20 * MINUTE);
      expect(second.sources).toBe(0);
      expect(urlsOf(env)).toEqual([P1, P2]);

      env.fetcher.answers.set(P2, fetched(page([E201], P3)));
      const summary = yield* runAt(env, DAY_2 + 30 * MINUTE);
      expect(summary.failed).toBe(0);
      expect(env.fetcher.requests.slice(2)).toEqual([request(P1), request(P2), request(P3)]);
      expect(keysOf(env, 'src-events')).toEqual(['e-101', 'e-150', 'e-201', 'e-301']);
      expect(entryOf(env, 'src-events')).toEqual(entry('src-events', DAY_2_NEXT_TICK, null, null));
      expect(env.store.files.get(HEALTH)).toBe(eventsHealth('2026-03-16', 'ok'));
    });
  });

  it.effect('a first run with 429 on the second page: an entry with checked, no record', () => {
    const answers = threePages();
    answers.set(P2, RATE_LIMITED);
    const env = setup(pagedFiles(), answers);
    return Effect.gen(function* () {
      const summary = yield* runAt(env, DAY_1);
      expect(summary).toEqual(summaryOf(1, 1, 0, 0, 0));
      expect(urlsOf(env)).toEqual([P1, P2]);
      expect(keysOf(env, 'src-events')).toEqual([]);
      expect(entriesOf(env)).toEqual([entry('src-events', DAY_1_TICK, null, null)]);
      expect(env.store.files.get(HEALTH)).toBe(eventsHealth('2026-03-15', 'failing'));
      yield* runAt(env, DAY_1 + 10 * MINUTE);
      expect(urlsOf(env)).toEqual([P1, P2]);
    });
  });
});

// ---------------------------------------------------------------------------------------
// A dry run writes nothing, a rate-limited source included.
// ---------------------------------------------------------------------------------------

type StoreLayer = ReturnType<typeof memoryStore>['layer'];
const asStoreLayer = (layer: StoreLayer): StoreLayer => layer;

const makeRoot = (files: ReadonlyArray<FileEntry>): string => {
  const root = mkdtempSync(join(tmpdir(), 'run-rate-limit-'));
  for (const [path, text] of files) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
};

const tree = (root: string, prefix = ''): Array<string> => {
  const names = readdirSync(join(root, prefix)).sort();
  return names.flatMap((name) => {
    const path = prefix === '' ? name : `${prefix}/${name}`;
    if (statSync(join(root, path)).isDirectory()) return [`${path}/`, ...tree(root, path)];
    return [`${path}: ${readFileSync(join(root, path), 'utf8')}`];
  });
};

describe('a dry run with a rate-limited source (0009, criterion 10)', () => {
  it.effect('writes no checked, so a second dry run in the slot asks the source again', () => {
    const root = makeRoot(afterDay1());
    const fetcher = testFetcher(newsLimitedQuiet());
    const sink = collectingSink();
    const layer = Layer.mergeAll(fetcher.layer, asStoreLayer(StoreDryRun(root)), sink.layer);
    const before = tree(root);
    const program = Effect.gen(function* () {
      yield* TestClock.setTime(DAY_2);
      yield* Effect.provide(run, layer);
      yield* TestClock.setTime(DAY_2 + 5 * MINUTE);
      yield* Effect.provide(run, layer);
      expect(fetcher.requests.map((r) => r.url)).toEqual([
        NEWS_URL,
        BULLETIN_URL,
        NEWS_URL,
        BULLETIN_URL,
      ]);
      expect(tree(root)).toEqual(before);
      expect(failuresOf(sink.lines)).toEqual([
        'src-news feed rate_limited',
        'src-news feed rate_limited',
      ]);
    });
    return program.pipe(
      Effect.ensuring(Effect.sync(() => rmSync(root, { recursive: true, force: true }))),
    );
  });
});

// ---------------------------------------------------------------------------------------
// Criterion 8: determinism (C13).
// ---------------------------------------------------------------------------------------

type Scenario = readonly [
  label: string,
  files: () => Effect.Effect<Array<FileEntry>, unknown>,
  answers: () => Map<string, FetchAnswer>,
  limited: MarkersEntry,
];

const SCENARIOS: ReadonlyArray<Scenario> = [
  [
    'a feed source after a full day',
    () => Effect.succeed(afterDay1()),
    newsLimitedQuill,
    entry('src-news', DAY_2_TICK, NEWS_ETAG, null),
  ],
  [
    'a feed source with no entry',
    () => Effect.succeed(configFiles()),
    newsLimitedFirstRun,
    entry('src-news', DAY_2_TICK, null, null),
  ],
  [
    'version 1 state',
    () => Effect.succeed(withFile(afterDay1(), MARKERS, V1_MARKERS)),
    newsLimitedQuiet,
    entry('src-news', DAY_2_TICK, NEWS_ETAG, null),
  ],
  [
    'a paged source limited on its second page',
    pagedAfterDay1,
    () => limitedOn(P2),
    entry('src-events', DAY_2_TICK, null, null),
  ],
];

describe('criterion 8: the same inputs and Clock give byte-identical state (C13)', () => {
  for (const [label, files, answers, limited] of SCENARIOS) {
    it.effect(`${label}: two separate runs write the same files in the same order`, () => {
      return Effect.gen(function* () {
        const start = yield* files();
        const one = setup(start, answers());
        const two = setup(start, answers());
        const at = DAY_2 + 7 * MINUTE;
        const a = yield* runAt(one, at);
        const b = yield* runAt(two, at);
        expect(b).toEqual(a);
        expect(a.failed).toBeGreaterThan(0);
        expect(entryOf(one, limited.source)).toEqual(limited);
        expect(two.store.writes).toEqual(one.store.writes);
        expect(two.store.files).toEqual(one.store.files);
        expect(two.fetcher.requests).toEqual(one.fetcher.requests);
        expect(two.sink.lines).toEqual(one.sink.lines);
      });
    });

    it.effect(`${label}: the first and last millisecond of a tick give the same files`, () => {
      return Effect.gen(function* () {
        const start = yield* files();
        const early = setup(start, answers());
        const late = setup(start, answers());
        yield* runAt(early, DAY_2);
        yield* runAt(late, DAY_2 + 30 * MINUTE - 1);
        expect(late.store.files).toEqual(early.store.files);
        expect(late.fetcher.requests).toEqual(early.fetcher.requests);
        // Both give the rate-limited source the start of the tick, not the run's instant.
        expect(entryOf(early, limited.source)).toEqual(limited);
      });
    });
  }
});
