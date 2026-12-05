// The run's adapter selection: docs/decisions/0013, part A, acceptance criterion 4 and the
// "Selection" detail (C14, C17). A source is read only when its adapter is in the run's set;
// `null` (and `run`, which equals runWith({ adapters: null })) is every adapter except
// `rendered-page`. A source that is not selected is left exactly as it is: no request, no log
// line, its markers entry, health row and stored evidence untouched.
//
// No Renderer is provided anywhere in this file, and src/services/renderer.ts is not imported:
// a default run must not need one. The rendered source's earlier state is made by a DAY_1 run in
// which the same source (same id, address and mapping) was a `page` source fetched with the
// rendered fixture page; 0013 says a rendered source stores exactly what a page source stores for
// the same HTML. Then the configuration is switched to `rendered-page`.
//
// Clock as in run.page.test.ts: DAY_1 is 2026-03-14T20:00:00Z (2026-03-15 in Etc/GMT-10); DAY_2 is
// one day later, a later slot for every source. Every name, place and host is invented; hosts are
// under .example.
import { readFileSync } from 'node:fs';

import { describe, expect, it } from '@effect/vitest';
import { Effect, Layer } from 'effect';
import { TestClock } from 'effect/testing';

import type { AdapterType } from '../../src/domain/config.js';
import { run, runWith } from '../../src/pipeline/run.js';
import { isRecord } from '../support/config-checks.js';
import {
  allowListViolation,
  collectingSink,
  fetched,
  linesOf,
  memoryStore,
  testFetcher,
  type FetchAnswer,
} from '../support/run-layers.js';

interface RunSummaryShape {
  readonly sources: number;
  readonly failed: number;
  readonly items: number;
  readonly matched: number;
  readonly stored: number;
}

type Selection = ReadonlyArray<AdapterType> | null;
type JsonObject = Record<string, unknown>;

const read = (path: string): string =>
  readFileSync(new URL(`../fixtures/${path}`, import.meta.url), 'utf8');

const canonicalText = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

const listOf = (value: unknown): ReadonlyArray<unknown> => (Array.isArray(value) ? value : []);

const textOf = (value: unknown): string => (typeof value === 'string' ? value : '?');

const DAY_1 = Date.UTC(2026, 2, 14, 20, 0, 0, 0);
const DAY_2 = DAY_1 + 86_400_000;

const SOURCES = 'config/sources.json';
const SUBJECT = 'config/subject.json';
const EVIDENCE = 'state/evidence.json';
const HEALTH = 'state/health.json';
const MARKERS = 'state/markers.json';

const PERMITS_URL = 'https://permits.harborvale.example/list';
const CLUB_URL = 'https://club.varrowick.example/events/';
const NEWS_URL = 'https://ledger.harborvale.example/feed.xml';

const PERMITS_MAPPING = { container: 'table.list', item: 'tr.entry', title: 'td.title', link: 'a' };

const PAGED_PERMITS = {
  id: 'src-permits',
  status: 'active',
  adapter: 'page',
  url: PERMITS_URL,
  cadence_minutes: 360,
  authority: 'permit',
  role_titles_apply: true,
  page: PERMITS_MAPPING,
};

const RENDERED_PERMITS = {
  ...PAGED_PERMITS,
  adapter: 'rendered-page',
  render: { wait_for: 'table.list tr.entry' },
};

const CLUB = {
  id: 'src-club',
  status: 'active',
  adapter: 'page',
  url: CLUB_URL,
  cadence_minutes: 30,
  authority: 'organizer_first_party',
  role_titles_apply: false,
  page: { container: 'main .event-list', item: 'article.event', title: 'h3', link: 'a.more' },
};

const NEWS = {
  id: 'src-news',
  status: 'active',
  adapter: 'feed',
  url: NEWS_URL,
  cadence_minutes: 30,
  authority: 'major_news',
  role_titles_apply: false,
};

const configText = (permits: unknown): string =>
  canonicalText({ tick_minutes: 30, time_zone: 'Etc/GMT-10', sources: [NEWS, CLUB, permits] });

const RENDERED_CONFIG = configText(RENDERED_PERMITS);

// ---------------------------------------------------------------------------------------
// Harness.
// ---------------------------------------------------------------------------------------

/** A fetcher that answers every address here, the rendered one included. */
function setup(config: string = RENDERED_CONFIG) {
  const fetcher = testFetcher(
    new Map<string, FetchAnswer>([
      [NEWS_URL, fetched(read('run/feeds/news.xml.txt'))],
      [CLUB_URL, fetched(read('page/club-events.html.txt'))],
      [PERMITS_URL, fetched(read('rendered/permit-list.html.txt'))],
    ]),
  );
  const store = memoryStore([
    [SOURCES, config],
    [SUBJECT, read('run/config/subject.json')],
  ]);
  const sink = collectingSink();
  const layer = Layer.mergeAll(fetcher.layer, store.layer, sink.layer);
  return { fetcher, store, sink, layer };
}
type Env = ReturnType<typeof setup>;

const runAt = (
  env: Env,
  at: number,
  selection: Selection | 'run',
): Effect.Effect<RunSummaryShape, unknown> =>
  Effect.gen(function* () {
    yield* TestClock.setTime(at);
    const program = selection === 'run' ? run : runWith({ adapters: selection });
    return yield* Effect.provide(program, env.layer);
  });

/**
 * An environment whose state is that of a DAY_1 run in which every source was read, the
 * permits source as a page source; its configuration then names that source rendered-page.
 */
const afterDay1 = (): Effect.Effect<Env, unknown> =>
  Effect.gen(function* () {
    const env = setup(configText(PAGED_PERMITS));
    const summary = yield* runAt(env, DAY_1, 'run');
    expect(summary.sources).toBe(3);
    expect(summary.failed).toBe(0);
    env.store.files.set(SOURCES, RENDERED_CONFIG);
    env.fetcher.requests.length = 0;
    env.sink.lines.length = 0;
    return env;
  });

const fileObject = (env: Env, path: string): JsonObject => {
  const text = env.store.files.get(path);
  if (text === undefined) return {};
  const value: unknown = JSON.parse(text);
  if (!isRecord(value)) throw new Error(`${path} is not a JSON object`);
  return value;
};

const recordsOf = (env: Env, source: string): ReadonlyArray<unknown> =>
  listOf(fileObject(env, EVIDENCE)['evidence']).filter(
    (record) => isRecord(record) && record['source'] === source,
  );

const entryOf = (env: Env, source: string): unknown =>
  listOf(fileObject(env, MARKERS)['sources']).find(
    (entry) => isRecord(entry) && entry['source'] === source,
  );

const healthRowOf = (env: Env, source: string): unknown =>
  listOf(fileObject(env, HEALTH)['sources']).find(
    (row) => isRecord(row) && row['source'] === source,
  );

interface SourceState {
  readonly entry: unknown;
  readonly health: unknown;
  readonly records: ReadonlyArray<unknown>;
}

const stateOf = (env: Env, source: string): SourceState => ({
  entry: entryOf(env, source),
  health: healthRowOf(env, source),
  records: recordsOf(env, source),
});

const urlsOf = (env: Env): ReadonlyArray<string> => env.fetcher.requests.map((r) => r.url);

/** The log lines that name `source`. */
const linesNaming = (env: Env, source: string): ReadonlyArray<string> =>
  env.sink.lines.filter((line) => line.includes(`"${source}"`));

const failuresOf = (lines: ReadonlyArray<string>): ReadonlyArray<string> =>
  linesOf(lines, 'source_failed').map((line) =>
    [line['source'], line['adapter'], line['error_class']].map(textOf).join(' '),
  );

const expectSameFiles = (a: Env, b: Env): void => {
  const paths = [...a.store.files.keys()].sort();
  expect([...b.store.files.keys()].sort()).toEqual(paths);
  for (const path of paths) expect(b.store.files.get(path), path).toBe(a.store.files.get(path));
  expect(b.store.writes).toEqual(a.store.writes);
  expect(b.sink.lines).toEqual(a.sink.lines);
  expect(b.fetcher.requests).toEqual(a.fetcher.requests);
};

// ---------------------------------------------------------------------------------------
// The starting state is what the comments say.
// ---------------------------------------------------------------------------------------

describe('the starting state', () => {
  it.effect('every source has a markers entry, a health row and records after DAY_1', () => {
    return Effect.gen(function* () {
      const env = yield* afterDay1();
      for (const source of ['src-news', 'src-club', 'src-permits']) {
        const state = stateOf(env, source);
        expect(state.entry, source).toBeDefined();
        expect(state.health, source).toMatchObject({ state: 'ok' });
        expect(state.records.length, source).toBeGreaterThan(0);
      }
    });
  });
});

// ---------------------------------------------------------------------------------------
// The default selection.
// ---------------------------------------------------------------------------------------

describe('criterion 4: the default selection never reads a rendered source', () => {
  it.effect('run: the rendered source is not requested and its state is exactly as before', () => {
    return Effect.gen(function* () {
      const env = yield* afterDay1();
      const before = stateOf(env, 'src-permits');
      const summary = yield* runAt(env, DAY_2, 'run');
      expect(summary.sources).toBe(2);
      expect(summary.failed).toBe(0);
      expect(urlsOf(env)).toEqual([NEWS_URL, CLUB_URL]);
      expect(stateOf(env, 'src-permits')).toEqual(before);
      expect(linesNaming(env, 'src-permits')).toEqual([]);
      expect(failuresOf(env.sink.lines)).toEqual([]);
      for (const line of env.sink.lines) expect(allowListViolation(line), line).toBeNull();
    });
  });

  it.effect('runWith({ adapters: null }) is the same run as run, byte for byte', () => {
    return Effect.gen(function* () {
      const a = yield* afterDay1();
      const b = yield* afterDay1();
      const first = yield* runAt(a, DAY_2, 'run');
      const second = yield* runAt(b, DAY_2, null);
      expect(second).toEqual(first);
      expectSameFiles(a, b);
      expect(stateOf(b, 'src-permits')).toEqual(stateOf(a, 'src-permits'));
    });
  });

  it.effect('every adapter but rendered-page, listed, is the same run as null', () => {
    return Effect.gen(function* () {
      const a = yield* afterDay1();
      const b = yield* afterDay1();
      yield* runAt(a, DAY_2, null);
      yield* runAt(b, DAY_2, ['json-api', 'feed', 'page']);
      expectSameFiles(a, b);
    });
  });

  it.effect('a first run with no state gives the rendered source no state at all', () => {
    const env = setup();
    return Effect.gen(function* () {
      const summary = yield* runAt(env, DAY_1, 'run');
      expect(summary.sources).toBe(2);
      expect(urlsOf(env)).toEqual([NEWS_URL, CLUB_URL]);
      expect(entryOf(env, 'src-permits')).toBeUndefined();
      expect(healthRowOf(env, 'src-permits')).toBeUndefined();
      expect(recordsOf(env, 'src-permits')).toEqual([]);
      expect(linesNaming(env, 'src-permits')).toEqual([]);
    });
  });

  it.effect('a run with only a rendered source configured reads nothing and fails nothing', () => {
    const only = canonicalText({
      tick_minutes: 30,
      time_zone: 'Etc/GMT-10',
      sources: [RENDERED_PERMITS],
    });
    const env = setup(only);
    return Effect.gen(function* () {
      const summary = yield* runAt(env, DAY_1, 'run');
      expect(summary).toEqual({ sources: 0, failed: 0, items: 0, matched: 0, stored: 0 });
      expect(env.fetcher.requests).toEqual([]);
      expect(failuresOf(env.sink.lines)).toEqual([]);
    });
  });
});

// ---------------------------------------------------------------------------------------
// A selection that names adapters.
// ---------------------------------------------------------------------------------------

describe('criterion 4: a run reads only the adapters it is given', () => {
  it.effect('rendered-page only: no fetch, and every other source is exactly as before', () => {
    return Effect.gen(function* () {
      const env = yield* afterDay1();
      const news = stateOf(env, 'src-news');
      const club = stateOf(env, 'src-club');
      const permits = stateOf(env, 'src-permits');
      // No Renderer is provided, so the one selected source fails with internal (part A).
      const summary = yield* runAt(env, DAY_2, ['rendered-page']);
      expect(summary.sources).toBe(1);
      expect(summary.failed).toBe(1);
      expect(env.fetcher.requests).toEqual([]);
      expect(stateOf(env, 'src-news')).toEqual(news);
      expect(stateOf(env, 'src-club')).toEqual(club);
      expect(linesNaming(env, 'src-news')).toEqual([]);
      expect(linesNaming(env, 'src-club')).toEqual([]);
      expect(failuresOf(env.sink.lines)).toEqual(['src-permits rendered-page internal']);
      // A failed source keeps its evidence and its markers entry.
      expect(recordsOf(env, 'src-permits')).toEqual(permits.records);
      expect(entryOf(env, 'src-permits')).toEqual(permits.entry);
      expect(healthRowOf(env, 'src-permits')).toEqual({
        since: '2026-03-16',
        source: 'src-permits',
        state: 'failing',
      });
    });
  });

  it.effect('feed only: the page source and the rendered source are left as they were', () => {
    return Effect.gen(function* () {
      const env = yield* afterDay1();
      const club = stateOf(env, 'src-club');
      const permits = stateOf(env, 'src-permits');
      const summary = yield* runAt(env, DAY_2, ['feed']);
      expect(summary.sources).toBe(1);
      expect(urlsOf(env)).toEqual([NEWS_URL]);
      expect(stateOf(env, 'src-club')).toEqual(club);
      expect(stateOf(env, 'src-permits')).toEqual(permits);
      expect(linesNaming(env, 'src-club')).toEqual([]);
      expect(linesNaming(env, 'src-permits')).toEqual([]);
    });
  });

  it.effect('page only: neither the feed nor the rendered source is read', () => {
    return Effect.gen(function* () {
      const env = yield* afterDay1();
      const news = stateOf(env, 'src-news');
      const permits = stateOf(env, 'src-permits');
      const summary = yield* runAt(env, DAY_2, ['page']);
      expect(summary.sources).toBe(1);
      expect(urlsOf(env)).toEqual([CLUB_URL]);
      expect(stateOf(env, 'src-news')).toEqual(news);
      expect(stateOf(env, 'src-permits')).toEqual(permits);
    });
  });

  it.effect('feed and page: both read, in configuration order, the rendered source not', () => {
    return Effect.gen(function* () {
      const env = yield* afterDay1();
      const permits = stateOf(env, 'src-permits');
      const summary = yield* runAt(env, DAY_2, ['feed', 'page']);
      expect(summary.sources).toBe(2);
      expect(urlsOf(env)).toEqual([NEWS_URL, CLUB_URL]);
      expect(stateOf(env, 'src-permits')).toEqual(permits);
    });
  });

  it.effect('the order of the list does not matter', () => {
    return Effect.gen(function* () {
      const a = yield* afterDay1();
      const b = yield* afterDay1();
      yield* runAt(a, DAY_2, ['feed', 'page']);
      yield* runAt(b, DAY_2, ['page', 'feed']);
      expectSameFiles(a, b);
    });
  });

  it.effect('a selection with no configured source of its adapter reads nothing', () => {
    return Effect.gen(function* () {
      const env = yield* afterDay1();
      const sources = ['src-news', 'src-club', 'src-permits'];
      const before = sources.map((source) => stateOf(env, source));
      const summary = yield* runAt(env, DAY_2, ['json-api']);
      expect(summary).toEqual({ sources: 0, failed: 0, items: 0, matched: 0, stored: 0 });
      expect(env.fetcher.requests).toEqual([]);
      expect(failuresOf(env.sink.lines)).toEqual([]);
      expect(sources.map((source) => stateOf(env, source))).toEqual(before);
    });
  });

  it.effect('a source not selected keeps its state over several runs and days', () => {
    return Effect.gen(function* () {
      const env = yield* afterDay1();
      const club = stateOf(env, 'src-club');
      for (let day = 1; day <= 3; day++) {
        yield* runAt(env, DAY_1 + day * 86_400_000, ['feed']);
      }
      expect(stateOf(env, 'src-club')).toEqual(club);
      expect(urlsOf(env)).toEqual([NEWS_URL, NEWS_URL, NEWS_URL]);
    });
  });
});

// ---------------------------------------------------------------------------------------
// Determinism (C13).
// ---------------------------------------------------------------------------------------

describe('determinism with a selection (C13)', () => {
  /** A feed-only run, a default run, and a rendered-only run without a Renderer. */
  const runs = (env: Env) =>
    Effect.gen(function* () {
      yield* runAt(env, DAY_2, ['feed']);
      yield* runAt(env, DAY_2 + 30 * 60_000, null);
      yield* runAt(env, DAY_2 + 60 * 60_000, ['rendered-page']);
    });

  it.effect('the same inputs, selections and Clock give byte-identical files and lines', () => {
    return Effect.gen(function* () {
      const a = yield* afterDay1();
      const b = yield* afterDay1();
      yield* runs(a);
      yield* runs(b);
      expectSameFiles(a, b);
    });
  });
});
