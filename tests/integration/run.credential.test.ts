// The collection run and JSON sources that need a key: docs/decisions/0015, rules 1 to 7 and
// acceptance criteria 2, 4, 5 and 6 (C08, C09, C16, C22, C23).
//
// The run asks the Credentials service for a keyed source's value, once per source per run, and
// gives it to the fetcher beside the address: the request's `credential` holds the configured
// parameter and the value, and its `url` holds neither (rule 4). Null means `credential_missing`:
// no request, stored state and markers kept, `checked` not moved, health `failing`. With no
// Credentials service provided the source fails `internal`, as a rendered source does without a
// Renderer (0013). An answer whose body contains the value is `malformed` and nothing of it is
// stored (rule 5). `url_template` builds an entry's address from its key (rule 6). The value
// reaches no log line, no write, no error text, no dashboard and no digest; the names of the
// variable and of the parameter reach no log line (rules 1 and 7).
//
// The test fetcher records each request's `credential`; the test Credentials service answers
// from a map of variable name to value (tests/support/run-layers.ts). A value the service gives
// is used as it is, except that one shorter than 8 characters counts as no value (0015, added
// after the review); every other judgement of a value is the live layer's business.
//
// Clock as in run.json-api.test.ts: DAY_1 is 2026-03-14T20:00:00Z, which is 2026-03-15 06:00 in
// the configured zone Etc/GMT-10; DAY_2 is one day later. The keyed sources have a 60-minute
// cadence, so DAY_2 and DAY_2 + 30 minutes are in one slot. Every name, place and host is
// invented; hosts are under .example. The values are assembled at run time.
import { readFileSync } from 'node:fs';

import { describe, expect, it } from '@effect/vitest';
import { Effect, Layer } from 'effect';
import { TestClock } from 'effect/testing';

import { run } from '../../src/pipeline/run.js';
import { Credentials } from '../../src/services/credentials.js';
import { inventToken, isRecord, renderingsOf } from '../support/config-checks.js';
import {
  allowListViolation,
  collectingSink,
  FETCH_ERROR_CLASSES,
  fetched,
  fetchFailure,
  linesOf,
  memoryStore,
  testCredentials,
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

type JsonObject = Record<string, unknown>;

const read = (path: string): string =>
  readFileSync(new URL(`../fixtures/${path}`, import.meta.url), 'utf8');

const canonicalText = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

const listOf = (value: unknown): ReadonlyArray<unknown> => (Array.isArray(value) ? value : []);

const textOf = (value: unknown): string => (typeof value === 'string' ? value : '?');

const MINUTE = 60_000;
const DAY_1 = Date.UTC(2026, 2, 14, 20, 0, 0, 0);
const DAY_2 = DAY_1 + 86_400_000;
const DAY_2_HALF = DAY_2 + 30 * MINUTE;
const DAY_1_TICK = '2026-03-14T20:00:00.000Z';

const SOURCES = 'config/sources.json';
const SUBJECT = 'config/subject.json';
const EVIDENCE = 'state/evidence.json';
const HEALTH = 'state/health.json';
const MARKERS = 'state/markers.json';
const DIGEST_2 = 'digest/2026-03-16.md';

// ---------------------------------------------------------------------------------------
// Names and values.
// ---------------------------------------------------------------------------------------

const TICKETS_VAR = 'LARKFIELD_TICKETS_KEY';
const TICKETS_PARAM = 'apikey';
const CLIPS_VAR = 'LARKFIELD_CLIPS_KEY';
const CLIPS_PARAM = 'search_pass';

/** The tickets source's value: 40 letters and digits, distinctive, assembled at run time. */
const VALUE = inventToken(1551, 40);
/** The clip search's value. */
const CLIPS_VALUE = inventToken(1552, 40);

// ---------------------------------------------------------------------------------------
// Sources and answers.
// ---------------------------------------------------------------------------------------

const NEWS_URL = 'https://ledger.harborvale.example/feed.xml';
const NEWS_BODY = read('run/feeds/news.xml.txt');
const TICKETS_URL = 'https://tickets.larkfield.example/api/v2/events?keyword=quill&size=20';
const CLIPS_URL = 'https://search.video.example/v1/clips?q=quill';
const PATH_CLIPS_URL = 'https://search.video.example/v1/shorts?q=quill';
const TEMPLATE = 'https://video.example/watch?v={key}';
const PATH_TEMPLATE = 'https://video.example/c/{key}/about';

const NEWS = {
  id: 'src-news',
  status: 'active',
  adapter: 'feed',
  url: NEWS_URL,
  cadence_minutes: 30,
  authority: 'major_news',
  role_titles_apply: false,
};

const TICKETS_MAPPING = { items: 'results', key: 'id', url: 'link', title: 'name', text: 'info' };

/** The same source without a credential: what a keyed source must store the same as. */
const PLAIN_TICKETS = {
  id: 'src-tickets',
  status: 'active',
  adapter: 'json-api',
  url: TICKETS_URL,
  cadence_minutes: 60,
  authority: 'organizer_first_party',
  role_titles_apply: false,
  json: TICKETS_MAPPING,
};

const TICKETS = { ...PLAIN_TICKETS, credential_env: TICKETS_VAR, credential_param: TICKETS_PARAM };

const CLIPS = {
  id: 'src-clips',
  status: 'active',
  adapter: 'json-api',
  url: CLIPS_URL,
  cadence_minutes: 60,
  authority: 'secondary',
  role_titles_apply: false,
  credential_env: CLIPS_VAR,
  credential_param: CLIPS_PARAM,
  json: {
    items: 'items',
    key: 'clip_id',
    title: 'heading',
    text: 'summary',
    url_template: TEMPLATE,
  },
};

const PATH_CLIPS = {
  ...CLIPS,
  id: 'src-shorts',
  url: PATH_CLIPS_URL,
  json: { ...CLIPS.json, url_template: PATH_TEMPLATE },
};

const ticketLink = (id: string): string => `https://tickets.larkfield.example/e/${id}`;

interface Ticket {
  readonly id: string;
  readonly link: string;
  readonly name: string;
  readonly info: string;
}

const ticket = (id: string, name: string, info: string): Ticket => ({
  id,
  link: ticketLink(id),
  name,
  info,
});

/** Three events, two of which mention the subject (t-101 by its name, t-103 in its text). */
const TICKETS_ITEMS: ReadonlyArray<Ticket> = [
  ticket('t-101', 'Mara Quill at the Corn Hall', 'An evening of readings.'),
  ticket('t-102', 'Brass on the green', 'The town band plays.'),
  ticket('t-103', 'Harbour lights evening', 'Mara Quill switches on the lights.'),
];

const ticketsBody = (items: ReadonlyArray<unknown> = TICKETS_ITEMS, extra: JsonObject = {}) =>
  JSON.stringify({ results: items, total: items.length, ...extra });

const TICKETS_BODY = ticketsBody();

/** A key that needs encoding in a query, and how encodeURIComponent writes it. */
const AWKWARD_KEY = 'Q 7&x=1/2?y#z+w%\u{E9}';
const AWKWARD_ENCODED = 'Q%207%26x%3D1%2F2%3Fy%23z%2Bw%25%C3%A9';

const CLIPS_ITEMS: ReadonlyArray<JsonObject> = [
  { clip_id: 'c-2041', heading: 'Mara Quill on the harbour wall', summary: 'A short film.' },
  { clip_id: 7301, heading: 'Lantern walk', summary: 'Mara Quill leads the lantern walk.' },
  { clip_id: AWKWARD_KEY, heading: 'Mara Quill answers questions', summary: '' },
  { clip_id: 'c-2044', heading: 'Gulls at dawn', summary: 'No people at all.' },
];

const clipsBody = (items: ReadonlyArray<unknown> = CLIPS_ITEMS): string =>
  JSON.stringify({ items, page_info: { total: items.length } });

const configText = (sources: ReadonlyArray<unknown>): string =>
  canonicalText({ tick_minutes: 30, time_zone: 'Etc/GMT-10', sources });

// ---------------------------------------------------------------------------------------
// Harness.
// ---------------------------------------------------------------------------------------

/** What the test Credentials service answers: variable name to value, or null. */
type Values = ReadonlyArray<readonly [string, string | null]>;

const DEFAULT_VALUES: Values = [
  [TICKETS_VAR, VALUE],
  [CLIPS_VAR, CLIPS_VALUE],
];

/**
 * A store with the configuration of `sources` and the fixture subject; a fetcher that answers
 * every source address of these tests; a Credentials service that answers from `values`.
 * `outputs` collects every summary and failure a run gives, for the sweep of criterion 6.
 */
function setup(sources: ReadonlyArray<unknown> = [NEWS, TICKETS], values: Values = DEFAULT_VALUES) {
  const fetcher = testFetcher(
    new Map<string, FetchAnswer>([
      [NEWS_URL, fetched(NEWS_BODY)],
      [TICKETS_URL, fetched(TICKETS_BODY)],
      [CLIPS_URL, fetched(clipsBody())],
      [PATH_CLIPS_URL, fetched(clipsBody())],
    ]),
  );
  const credentials = testCredentials(new Map(values));
  const store = memoryStore([
    [SOURCES, configText(sources)],
    [SUBJECT, read('run/config/subject.json')],
  ]);
  const sink = collectingSink();
  const base = Layer.mergeAll(fetcher.layer, store.layer, sink.layer);
  const credentialsLayer = Layer.succeed(Credentials, { get: credentials.get });
  const layer = Layer.mergeAll(base, credentialsLayer);
  const outputs: Array<unknown> = [];
  return { fetcher, credentials, store, sink, base, layer, outputs };
}
type Env = ReturnType<typeof setup>;

/** A run at `at` over `layer`: the env's services, with or without a Credentials service. */
const runOver = (
  env: Env,
  at: number,
  layer: Env['base'],
): Effect.Effect<RunSummaryShape, unknown> =>
  Effect.gen(function* () {
    yield* TestClock.setTime(at);
    const summary = yield* Effect.provide(run, layer);
    env.outputs.push(summary);
    return summary;
  }).pipe(
    Effect.tapError((failure) =>
      Effect.sync(() => {
        env.outputs.push(failure);
      }),
    ),
  );

const runAt = (env: Env, at: number): Effect.Effect<RunSummaryShape, unknown> =>
  runOver(env, at, env.layer);

/** As runAt, with no Credentials service provided at all. */
const runWithoutCredentials = (env: Env, at: number): Effect.Effect<RunSummaryShape, unknown> =>
  runOver(env, at, env.base);

const summaryOf = (
  sources: number,
  failed: number,
  items: number,
  matched: number,
  stored: number,
): RunSummaryShape => ({ sources, failed, items, matched, stored });

const fileObject = (env: Env, path: string): JsonObject => {
  const text = env.store.files.get(path);
  if (text === undefined) return {};
  const value: unknown = JSON.parse(text);
  if (!isRecord(value)) throw new Error(`${path} is not a JSON object`);
  return value;
};

/** The stored evidence records of one source, in stored order. */
const recordsOf = (env: Env, source: string): ReadonlyArray<JsonObject> =>
  listOf(fileObject(env, EVIDENCE)['evidence'])
    .filter(isRecord)
    .filter((record) => record['source'] === source);

const recordWithKey = (env: Env, source: string, key: string): JsonObject | undefined =>
  recordsOf(env, source).find((record) => record['item_key'] === key);

/** The markers entry of one source, or undefined when it has none. */
const entryOf = (env: Env, source: string): unknown =>
  listOf(fileObject(env, MARKERS)['sources']).find(
    (entry) => isRecord(entry) && entry['source'] === source,
  );

/** The health row of one source, or undefined when it has none. */
const healthRowOf = (env: Env, source: string): unknown =>
  listOf(fileObject(env, HEALTH)['sources']).find(
    (row) => isRecord(row) && row['source'] === source,
  );

const healthRow = (source: string, since: string, state: string) => ({ since, source, state });

const markersEntry = (source: string, checked: string) => ({
  checked,
  etag: null,
  last_modified: null,
  source,
});

/** Each source_failed line as 'source adapter error_class'. */
const failuresOf = (lines: ReadonlyArray<string>): ReadonlyArray<string> =>
  linesOf(lines, 'source_failed').map((line) =>
    [line['source'], line['adapter'], line['error_class']].map(textOf).join(' '),
  );

const requestsTo = (env: Env, url: string): ReadonlyArray<FetchRequestShape> =>
  env.fetcher.requests.filter((request) => request.url === url);

/** Text from the configuration and the answers that must never reach a log line. */
const LOG_NEEDLES: ReadonlyArray<string> = [
  TICKETS_VAR,
  CLIPS_VAR,
  TICKETS_PARAM,
  CLIPS_PARAM,
  'larkfield',
  'harborvale',
  'video.',
  '.example',
  'quill',
  'corn hall',
  't-101',
  'c-2041',
  '{key}',
];

const expectSafeLog = (lines: ReadonlyArray<string>): void => {
  expect(lines.length).toBeGreaterThan(0);
  for (const line of lines) {
    expect(allowListViolation(line), line).toBeNull();
    const lower = line.toLowerCase();
    for (const needle of LOG_NEEDLES) {
      expect(lower.includes(needle.toLowerCase()), `log: ${needle}`).toBe(false);
    }
  }
};

/** The value, its encoded form and long pieces of it: none may appear anywhere. */
const piecesOf = (value: string): ReadonlyArray<string> => [
  value,
  encodeURIComponent(value),
  value.slice(0, 16),
  value.slice(-16),
];

/**
 * Criterion 6: no piece of a value is in a log line, a write (its path or its text), a stored
 * file (dashboard and digest included), or any rendering of a summary or failure a run gave.
 * The log also keeps to the allow-list and names neither variable nor parameter.
 */
const expectNoValueAnywhere = (
  env: Env,
  values: ReadonlyArray<string> = [VALUE, CLIPS_VALUE],
): void => {
  const texts: Array<string> = [
    ...env.sink.lines,
    ...env.store.writes.flatMap((write) => [write.path, write.text]),
    ...env.store.files.keys(),
    ...env.store.files.values(),
    ...env.outputs.flatMap((output) => renderingsOf(output)),
  ];
  for (const value of values) {
    for (const piece of piecesOf(value)) {
      const found = texts.some((text) => text.includes(piece));
      expect(found, 'a piece of a credential value was written, logged or returned').toBe(false);
    }
  }
  if (env.sink.lines.length > 0) expectSafeLog(env.sink.lines);
};

/** Runs `body` with process.env[name] set to `value`, and restores it afterwards. */
const withEnvironment = <A, E>(
  name: string,
  value: string,
  body: Effect.Effect<A, E>,
): Effect.Effect<A, E> =>
  Effect.suspend(() => {
    const previous = process.env[name];
    process.env[name] = value;
    const restore = Effect.sync(() => {
      if (previous === undefined) Reflect.deleteProperty(process.env, name);
      else process.env[name] = previous;
    });
    return Effect.ensuring(body, restore);
  });

// ---------------------------------------------------------------------------------------
// Criterion 2: a keyed source with a value.
// ---------------------------------------------------------------------------------------

describe('criterion 2: a keyed source with a value makes one request with its credential', () => {
  it.effect('one request, its credential the parameter and value, its url plain', () => {
    const env = setup();
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      expect(env.fetcher.requests).toEqual([
        { url: NEWS_URL, etag: null, lastModified: null },
        {
          url: TICKETS_URL,
          etag: null,
          lastModified: null,
          credential: { param: TICKETS_PARAM, value: VALUE },
        },
      ]);
      for (const request of env.fetcher.requests) {
        expect(request.url.includes(VALUE)).toBe(false);
        expect(request.url.includes(TICKETS_PARAM)).toBe(false);
      }
      expect(env.credentials.calls).toEqual([TICKETS_VAR]);
      expectNoValueAnywhere(env);
    });
  });

  it.effect('records, health, markers, dashboard, digest and log equal an unkeyed source', () => {
    const keyed = setup([NEWS, TICKETS]);
    const plain = setup([NEWS, PLAIN_TICKETS], []);
    return Effect.gen(function* () {
      const a = yield* runAt(keyed, DAY_1);
      const b = yield* runWithoutCredentials(plain, DAY_1);
      // News: 2 items, 1 match. Tickets: 3 events, 2 mention the subject.
      expect(b).toEqual(summaryOf(2, 0, 5, 3, 3));
      expect(a).toEqual(b);
      const paths = [...plain.store.files.keys()].filter((path) => path !== SOURCES).sort();
      expect([...keyed.store.files.keys()].filter((path) => path !== SOURCES).sort()).toEqual(
        paths,
      );
      for (const path of paths) {
        expect(keyed.store.files.get(path), path).toBe(plain.store.files.get(path));
      }
      expect(keyed.sink.lines).toEqual(plain.sink.lines);
      expectNoValueAnywhere(keyed);
    });
  });

  it.effect('the same holds on the next day, with one more event', () => {
    const keyed = setup([NEWS, TICKETS]);
    const plain = setup([NEWS, PLAIN_TICKETS], []);
    const more = ticketsBody([
      ...TICKETS_ITEMS,
      ticket('t-104', 'Quay market', 'Mara Quill opens the quay market.'),
    ]);
    return Effect.gen(function* () {
      yield* runAt(keyed, DAY_1);
      yield* runWithoutCredentials(plain, DAY_1);
      keyed.fetcher.answers.set(TICKETS_URL, fetched(more));
      plain.fetcher.answers.set(TICKETS_URL, fetched(more));
      const a = yield* runAt(keyed, DAY_2);
      const b = yield* runWithoutCredentials(plain, DAY_2);
      expect(a).toEqual(b);
      expect(a.stored).toBe(1);
      for (const path of [EVIDENCE, HEALTH, MARKERS, DIGEST_2, 'README.md']) {
        expect(keyed.store.files.get(path), path).toBe(plain.store.files.get(path));
      }
      expectNoValueAnywhere(keyed);
    });
  });

  it.effect('its records carry the key, link, title and authority of the source', () => {
    const env = setup();
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      const records = recordsOf(env, 'src-tickets');
      expect(records).toHaveLength(2);
      expect(recordWithKey(env, 'src-tickets', 't-101')).toMatchObject({
        authority: 'organizer_first_party',
        first_seen: '2026-03-15',
        item_key: 't-101',
        source: 'src-tickets',
        title: 'Mara Quill at the Corn Hall',
        url: ticketLink('t-101'),
      });
      expect(recordWithKey(env, 'src-tickets', 't-103')).toMatchObject({
        item_key: 't-103',
        title: 'Harbour lights evening',
        url: ticketLink('t-103'),
      });
      expect(recordWithKey(env, 'src-tickets', 't-102')).toBeUndefined();
      expect(entryOf(env, 'src-tickets')).toEqual(markersEntry('src-tickets', DAY_1_TICK));
      expect(healthRowOf(env, 'src-tickets')).toEqual(healthRow('src-tickets', '2026-03-15', 'ok'));
      expect(failuresOf(env.sink.lines)).toEqual([]);
      expectNoValueAnywhere(env);
    });
  });

  it.effect('asks once per keyed source per run, and never for a source without a key', () => {
    const env = setup([NEWS, TICKETS, CLIPS]);
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      expect([...env.credentials.calls].sort()).toEqual([CLIPS_VAR, TICKETS_VAR]);
      yield* runAt(env, DAY_2);
      expect([...env.credentials.calls].sort()).toEqual([
        CLIPS_VAR,
        CLIPS_VAR,
        TICKETS_VAR,
        TICKETS_VAR,
      ]);
      const keyed = env.fetcher.requests.filter((request) => request.credential !== undefined);
      expect(keyed.map((request) => request.credential)).toEqual([
        { param: TICKETS_PARAM, value: VALUE },
        { param: CLIPS_PARAM, value: CLIPS_VALUE },
        { param: TICKETS_PARAM, value: VALUE },
        { param: CLIPS_PARAM, value: CLIPS_VALUE },
      ]);
      expect(requestsTo(env, NEWS_URL).every((r) => r.credential === undefined)).toBe(true);
      expectNoValueAnywhere(env);
    });
  });

  it.effect('a run with no keyed source asks nothing, with or without the service', () => {
    const env = setup([NEWS]);
    return Effect.gen(function* () {
      expect(yield* runAt(env, DAY_1)).toEqual(summaryOf(1, 0, 2, 1, 1));
      expect(env.credentials.calls).toEqual([]);
      expect(yield* runWithoutCredentials(env, DAY_2)).toEqual(summaryOf(1, 0, 2, 1, 0));
      expect(failuresOf(env.sink.lines)).toEqual([]);
    });
  });

  it.effect('a candidate or retired keyed source is not asked for, requested or reported', () => {
    const candidate = { ...TICKETS, status: 'candidate' };
    const retired = { ...CLIPS, status: 'retired' };
    const env = setup([NEWS, candidate, retired], []);
    return Effect.gen(function* () {
      const summary = yield* runAt(env, DAY_1);
      expect(summary).toEqual(summaryOf(1, 0, 2, 1, 1));
      expect(env.fetcher.requests.map((request) => request.url)).toEqual([NEWS_URL]);
      expect(env.credentials.calls).toEqual([]);
      expect(healthRowOf(env, 'src-tickets')).toBeUndefined();
      expect(healthRowOf(env, 'src-clips')).toBeUndefined();
      expect(failuresOf(env.sink.lines)).toEqual([]);
    });
  });

  it.effect('whatever the service gives that is not null is sent as it is', () => {
    // The live layer would refuse this value (it holds a space); the run judges only its
    // length (at least 8, 0015 added after the review), and this one has 26 characters.
    const odd = `${inventToken(1553, 12)} &=+%/?#${inventToken(1554, 6)}`;
    const env = setup([NEWS, TICKETS], [[TICKETS_VAR, odd]]);
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      expect(requestsTo(env, TICKETS_URL)).toEqual([
        {
          url: TICKETS_URL,
          etag: null,
          lastModified: null,
          credential: { param: TICKETS_PARAM, value: odd },
        },
      ]);
      expect(recordsOf(env, 'src-tickets')).toHaveLength(2);
      expectNoValueAnywhere(env, [odd]);
    });
  });

  it.effect('a later slot asks again and sends the value again', () => {
    const env = setup();
    const changed = inventToken(1555, 40);
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      env.credentials.values.set(TICKETS_VAR, changed);
      yield* runAt(env, DAY_2);
      const sent = requestsTo(env, TICKETS_URL).map((request) => request.credential);
      expect(sent).toEqual([
        { param: TICKETS_PARAM, value: VALUE },
        { param: TICKETS_PARAM, value: changed },
      ]);
      expectNoValueAnywhere(env, [VALUE, changed]);
    });
  });
});

// ---------------------------------------------------------------------------------------
// Criterion 2: no value.
// ---------------------------------------------------------------------------------------

describe('criterion 2: a null value is credential_missing, with no request', () => {
  const nullCases: ReadonlyArray<readonly [string, Values]> = [
    ['the service gives null', [[TICKETS_VAR, null]]],
    ['the service knows no such variable', []],
  ];
  for (const [name, values] of nullCases) {
    it.effect(`after an ok run, ${name}: state and markers untouched, health failing`, () => {
      const env = setup();
      return Effect.gen(function* () {
        yield* runAt(env, DAY_1);
        const evidenceBefore = env.store.files.get(EVIDENCE);
        const recordsBefore = recordsOf(env, 'src-tickets');
        const markersBefore = entryOf(env, 'src-tickets');
        const newsHealthBefore = healthRowOf(env, 'src-news');
        expect(recordsBefore).toHaveLength(2);
        env.credentials.values.clear();
        for (const [variable, value] of values) env.credentials.values.set(variable, value);
        const requestsBefore = env.fetcher.requests.length;
        const linesBefore = env.sink.lines.length;

        const summary = yield* runAt(env, DAY_2);
        expect(summary).toEqual(summaryOf(2, 1, 2, 1, 0));
        expect(env.fetcher.requests.slice(requestsBefore).map((r) => r.url)).toEqual([NEWS_URL]);
        expect(env.credentials.calls).toEqual([TICKETS_VAR, TICKETS_VAR]);
        expect(env.store.files.get(EVIDENCE)).toBe(evidenceBefore);
        expect(recordsOf(env, 'src-tickets')).toEqual(recordsBefore);
        expect(entryOf(env, 'src-tickets')).toEqual(markersBefore);
        expect(entryOf(env, 'src-tickets')).toEqual(markersEntry('src-tickets', DAY_1_TICK));
        expect(healthRowOf(env, 'src-tickets')).toEqual(
          healthRow('src-tickets', '2026-03-16', 'failing'),
        );
        expect(healthRowOf(env, 'src-news')).toEqual(newsHealthBefore);
        const digest = env.store.files.get(DIGEST_2) ?? '';
        expect(digest.split('\n')).toContain('- ` src-tickets `: failing since 2026-03-16');
        const lines = env.sink.lines.slice(linesBefore);
        expect(failuresOf(lines)).toEqual(['src-tickets json-api credential_missing']);
        const [line] = linesOf(lines, 'source_failed');
        const keys = Object.keys(line ?? {}).filter((key) => key !== 'duration_ms');
        expect(keys.sort()).toEqual(['adapter', 'error_class', 'event', 'source']);
        const finished = linesOf(lines, 'run_finished');
        expect(finished).toHaveLength(1);
        expect(finished[0]).toMatchObject(summaryOf(2, 1, 2, 1, 0));
        expectNoValueAnywhere(env);
      });
    });
  }

  it.effect('on a first run: no record, no markers entry, failing; the other is stored', () => {
    const env = setup([NEWS, TICKETS], [[TICKETS_VAR, null]]);
    return Effect.gen(function* () {
      const summary = yield* runAt(env, DAY_1);
      expect(summary).toEqual(summaryOf(2, 1, 2, 1, 1));
      expect(env.fetcher.requests.map((request) => request.url)).toEqual([NEWS_URL]);
      expect(recordsOf(env, 'src-tickets')).toEqual([]);
      expect(recordsOf(env, 'src-news')).toHaveLength(1);
      expect(entryOf(env, 'src-tickets')).toBeUndefined();
      expect(healthRowOf(env, 'src-tickets')).toEqual(
        healthRow('src-tickets', '2026-03-15', 'failing'),
      );
      expect(healthRowOf(env, 'src-news')).toEqual(healthRow('src-news', '2026-03-15', 'ok'));
      expect(failuresOf(env.sink.lines)).toEqual(['src-tickets json-api credential_missing']);
      expectNoValueAnywhere(env);
    });
  });

  it.effect('checked stays: the next run in the same slot asks again and succeeds', () => {
    const env = setup();
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      env.credentials.values.set(TICKETS_VAR, null);
      yield* runAt(env, DAY_2);
      expect(requestsTo(env, TICKETS_URL)).toHaveLength(1);
      env.credentials.values.set(TICKETS_VAR, VALUE);
      const summary = yield* runAt(env, DAY_2_HALF);
      expect(summary.failed).toBe(0);
      expect(requestsTo(env, TICKETS_URL)).toHaveLength(2);
      expect(requestsTo(env, TICKETS_URL)[1]?.credential).toEqual({
        param: TICKETS_PARAM,
        value: VALUE,
      });
      expect(healthRowOf(env, 'src-tickets')).toEqual(healthRow('src-tickets', '2026-03-16', 'ok'));
      expect(entryOf(env, 'src-tickets')).toEqual(
        markersEntry('src-tickets', '2026-03-15T20:30:00.000Z'),
      );
      expect(recordsOf(env, 'src-tickets')).toHaveLength(2);
      expectNoValueAnywhere(env);
    });
  });

  it.effect('still null in the same slot: asked again, still failing since the same day', () => {
    const env = setup();
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      env.credentials.values.set(TICKETS_VAR, null);
      yield* runAt(env, DAY_2);
      const health = env.store.files.get(HEALTH);
      const summary = yield* runAt(env, DAY_2_HALF);
      expect(summary.failed).toBe(1);
      expect(env.credentials.calls).toEqual([TICKETS_VAR, TICKETS_VAR, TICKETS_VAR]);
      expect(requestsTo(env, TICKETS_URL)).toHaveLength(1);
      expect(env.store.files.get(HEALTH)).toBe(health);
      expect(entryOf(env, 'src-tickets')).toEqual(markersEntry('src-tickets', DAY_1_TICK));
      expectNoValueAnywhere(env);
    });
  });

  it.effect('a variable set in the environment changes nothing: only the service counts', () => {
    const env = setup([NEWS, TICKETS], [[TICKETS_VAR, null]]);
    return withEnvironment(
      TICKETS_VAR,
      VALUE,
      Effect.gen(function* () {
        const summary = yield* runAt(env, DAY_1);
        expect(summary.failed).toBe(1);
        expect(requestsTo(env, TICKETS_URL)).toEqual([]);
        expect(failuresOf(env.sink.lines)).toEqual(['src-tickets json-api credential_missing']);
        expectNoValueAnywhere(env);
      }),
    );
  });

  it.effect('two keyed sources: the one without a value fails, the other is stored', () => {
    const env = setup([NEWS, TICKETS, CLIPS], [[CLIPS_VAR, CLIPS_VALUE]]);
    return Effect.gen(function* () {
      const summary = yield* runAt(env, DAY_1);
      expect(summary.sources).toBe(3);
      expect(summary.failed).toBe(1);
      expect(requestsTo(env, TICKETS_URL)).toEqual([]);
      expect(requestsTo(env, CLIPS_URL)).toHaveLength(1);
      expect(recordsOf(env, 'src-clips')).toHaveLength(3);
      expect(healthRowOf(env, 'src-clips')).toEqual(healthRow('src-clips', '2026-03-15', 'ok'));
      expect(healthRowOf(env, 'src-tickets')).toEqual(
        healthRow('src-tickets', '2026-03-15', 'failing'),
      );
      expect(failuresOf(env.sink.lines)).toEqual(['src-tickets json-api credential_missing']);
      expectNoValueAnywhere(env);
    });
  });

  // 0015, added after the review: a value is at least 8 characters, whatever service gives it.
  for (const length of [1, 7]) {
    it.effect(`a ${length}-character value is credential_missing, with no request`, () => {
      const short = inventToken(1557, length);
      const env = setup([NEWS, TICKETS], [[TICKETS_VAR, short]]);
      return Effect.gen(function* () {
        const summary = yield* runAt(env, DAY_1);
        expect(summary).toEqual(summaryOf(2, 1, 2, 1, 1));
        expect(env.fetcher.requests.map((request) => request.url)).toEqual([NEWS_URL]);
        expect(env.fetcher.requests.every((r) => r.credential === undefined)).toBe(true);
        expect(recordsOf(env, 'src-tickets')).toEqual([]);
        expect(entryOf(env, 'src-tickets')).toBeUndefined();
        expect(healthRowOf(env, 'src-tickets')).toEqual(
          healthRow('src-tickets', '2026-03-15', 'failing'),
        );
        expect(failuresOf(env.sink.lines)).toEqual(['src-tickets json-api credential_missing']);
        expectNoValueAnywhere(env);
      });
    });
  }

  it.effect('a value of exactly 8 characters is used', () => {
    const eight = inventToken(1558, 8);
    const env = setup([NEWS, TICKETS], [[TICKETS_VAR, eight]]);
    return Effect.gen(function* () {
      const summary = yield* runAt(env, DAY_1);
      expect(summary).toEqual(summaryOf(2, 0, 5, 3, 3));
      expect(requestsTo(env, TICKETS_URL)).toEqual([
        {
          url: TICKETS_URL,
          etag: null,
          lastModified: null,
          credential: { param: TICKETS_PARAM, value: eight },
        },
      ]);
      expect(recordsOf(env, 'src-tickets')).toHaveLength(2);
      expect(failuresOf(env.sink.lines)).toEqual([]);
      expectNoValueAnywhere(env, [eight]);
    });
  });
});

// ---------------------------------------------------------------------------------------
// No Credentials service: internal, as a rendered source without a Renderer.
// ---------------------------------------------------------------------------------------

describe('no Credentials service provided: the keyed source fails internal', () => {
  it.effect('no request for it; the other source is stored', () => {
    const env = setup();
    return Effect.gen(function* () {
      const summary = yield* runWithoutCredentials(env, DAY_1);
      expect(summary).toEqual(summaryOf(2, 1, 2, 1, 1));
      expect(env.fetcher.requests.map((request) => request.url)).toEqual([NEWS_URL]);
      expect(env.credentials.calls).toEqual([]);
      expect(failuresOf(env.sink.lines)).toEqual(['src-tickets json-api internal']);
      expect(recordsOf(env, 'src-news')).toHaveLength(1);
      expect(recordsOf(env, 'src-tickets')).toEqual([]);
      expect(entryOf(env, 'src-tickets')).toBeUndefined();
      expect(healthRowOf(env, 'src-tickets')).toEqual(
        healthRow('src-tickets', '2026-03-15', 'failing'),
      );
      expectNoValueAnywhere(env);
    });
  });

  it.effect('after an earlier ok run: evidence and markers entry kept, failing', () => {
    const env = setup();
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      const before = recordsOf(env, 'src-tickets');
      expect(before).toHaveLength(2);
      const summary = yield* runWithoutCredentials(env, DAY_2);
      expect(summary.failed).toBe(1);
      expect(requestsTo(env, TICKETS_URL)).toHaveLength(1);
      expect(recordsOf(env, 'src-tickets')).toEqual(before);
      expect(entryOf(env, 'src-tickets')).toEqual(markersEntry('src-tickets', DAY_1_TICK));
      expect(healthRowOf(env, 'src-tickets')).toEqual(
        healthRow('src-tickets', '2026-03-16', 'failing'),
      );
      expectNoValueAnywhere(env);
    });
  });

  it.effect('the variable set in the environment is not read in its place', () => {
    const env = setup();
    return withEnvironment(
      TICKETS_VAR,
      VALUE,
      Effect.gen(function* () {
        yield* runWithoutCredentials(env, DAY_1);
        expect(requestsTo(env, TICKETS_URL)).toEqual([]);
        expect(failuresOf(env.sink.lines)).toEqual(['src-tickets json-api internal']);
        expectNoValueAnywhere(env);
      }),
    );
  });

  it.effect('a service that dies fails that source internal; nothing of it is printed', () => {
    const planted = `PLANTEDcredentialdefect ${TICKETS_VAR}=${VALUE}`;
    const env = setup();
    const dying = Layer.succeed(Credentials, { get: () => Effect.die(new Error(planted)) });
    return Effect.gen(function* () {
      const summary = yield* runOver(env, DAY_1, Layer.mergeAll(env.base, dying));
      expect(summary.sources).toBe(2);
      expect(summary.failed).toBe(1);
      expect(failuresOf(env.sink.lines)).toEqual(['src-tickets json-api internal']);
      expect(requestsTo(env, TICKETS_URL)).toEqual([]);
      expect(recordsOf(env, 'src-news')).toHaveLength(1);
      expect(env.sink.lines.join('\n').includes('PLANTED')).toBe(false);
      expectNoValueAnywhere(env);
    });
  });
});

// ---------------------------------------------------------------------------------------
// Criterion 4: an answer that repeats the value.
// ---------------------------------------------------------------------------------------

describe('criterion 4: an answer containing the value is malformed and nothing of it is kept', () => {
  const returning = ticket('t-109', 'Mara Quill returns to the Corn Hall', 'Second evening.');
  /** Text that only the refused answers hold. */
  const fromAnswer = ['returns to the Corn Hall', 't-109', 'Second evening', '"tickets-9"'];
  const bodies: ReadonlyArray<readonly [string, () => string]> = [
    [
      'the value in a matching title',
      () => ticketsBody([...TICKETS_ITEMS, { ...returning, name: `${returning.name} ${VALUE}` }]),
    ],
    [
      'the value in a matching text',
      () => ticketsBody([...TICKETS_ITEMS, { ...returning, info: `ref ${VALUE}` }]),
    ],
    [
      'the value in an item that does not match',
      () =>
        ticketsBody([
          ...TICKETS_ITEMS,
          returning,
          ticket('t-110', 'Brass again', `Booking code ${VALUE}.`),
        ]),
    ],
    [
      'the value echoed in a field that is not mapped',
      () =>
        ticketsBody([...TICKETS_ITEMS, returning], {
          request: { [TICKETS_PARAM]: VALUE, keyword: 'quill' },
        }),
    ],
    [
      'the value as the key of an item',
      () => ticketsBody([...TICKETS_ITEMS, { ...returning, id: VALUE }]),
    ],
  ];

  for (const [name, body] of bodies) {
    it.effect(`${name}: format_changed, earlier records and markers kept`, () => {
      const env = setup();
      return Effect.gen(function* () {
        yield* runAt(env, DAY_1);
        const evidenceBefore = env.store.files.get(EVIDENCE);
        const markersBefore = entryOf(env, 'src-tickets');
        env.fetcher.answers.set(TICKETS_URL, fetched(body(), '"tickets-9"', null));
        const linesBefore = env.sink.lines.length;

        const summary = yield* runAt(env, DAY_2);
        expect(summary.sources).toBe(2);
        expect(summary.failed).toBe(1);
        expect(summary.stored).toBe(0);
        expect(requestsTo(env, TICKETS_URL)).toHaveLength(2);
        expect(env.store.files.get(EVIDENCE)).toBe(evidenceBefore);
        expect(recordsOf(env, 'src-tickets')).toHaveLength(2);
        expect(entryOf(env, 'src-tickets')).toEqual(markersBefore);
        expect(healthRowOf(env, 'src-tickets')).toEqual(
          healthRow('src-tickets', '2026-03-16', 'format_changed'),
        );
        const lines = env.sink.lines.slice(linesBefore);
        expect(failuresOf(lines)).toEqual(['src-tickets json-api malformed']);
        const written = env.store.writes.map((write) => write.text).join('\n');
        for (const text of fromAnswer) {
          expect(written.includes(text), text).toBe(false);
        }
        expectNoValueAnywhere(env);
      });
    });
  }

  it.effect('on a first run: nothing stored for it, no markers entry, a format change', () => {
    const env = setup();
    const body = ticketsBody([
      { ...TICKETS_ITEMS[0], name: `Mara Quill at the Corn Hall ${VALUE}` },
      ...TICKETS_ITEMS.slice(1),
    ]);
    env.fetcher.answers.set(TICKETS_URL, fetched(body));
    return Effect.gen(function* () {
      const summary = yield* runAt(env, DAY_1);
      expect(summary.failed).toBe(1);
      expect(recordsOf(env, 'src-tickets')).toEqual([]);
      expect(recordsOf(env, 'src-news')).toHaveLength(1);
      expect(entryOf(env, 'src-tickets')).toBeUndefined();
      expect(healthRowOf(env, 'src-tickets')).toEqual(
        healthRow('src-tickets', '2026-03-15', 'format_changed'),
      );
      const written = env.store.writes.map((write) => write.text).join('\n');
      for (const text of ['Corn Hall', 'Harbour lights', 't-101', 't-103']) {
        expect(written.includes(text), text).toBe(false);
      }
      expectNoValueAnywhere(env);
    });
  });

  it.effect('the next run in the slot, with a clean answer, is read as usual', () => {
    const env = setup();
    env.fetcher.answers.set(TICKETS_URL, fetched(ticketsBody([], { echo: VALUE })));
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      expect(healthRowOf(env, 'src-tickets')).toEqual(
        healthRow('src-tickets', '2026-03-15', 'format_changed'),
      );
      env.fetcher.answers.set(TICKETS_URL, fetched(TICKETS_BODY));
      const summary = yield* runAt(env, DAY_1 + 30 * MINUTE);
      expect(summary.failed).toBe(0);
      expect(recordsOf(env, 'src-tickets')).toHaveLength(2);
      expect(healthRowOf(env, 'src-tickets')).toEqual(healthRow('src-tickets', '2026-03-15', 'ok'));
      expectNoValueAnywhere(env);
    });
  });

  it.effect('a body with only the other source value in it is read as usual', () => {
    // Rule 5 is about the value sent with this request; another source's value is just text.
    const env = setup([NEWS, TICKETS], [[TICKETS_VAR, VALUE]]);
    const other = inventToken(1556, 40);
    env.fetcher.answers.set(TICKETS_URL, fetched(ticketsBody(TICKETS_ITEMS, { echo: other })));
    return Effect.gen(function* () {
      const summary = yield* runAt(env, DAY_1);
      expect(summary.failed).toBe(0);
      expect(recordsOf(env, 'src-tickets')).toHaveLength(2);
      expectNoValueAnywhere(env, [VALUE]);
    });
  });
});

// ---------------------------------------------------------------------------------------
// Criterion 5: url_template.
// ---------------------------------------------------------------------------------------

describe('criterion 5: url_template builds an entry address from its key', () => {
  it.effect('the stored address is the built one, the key encoded', () => {
    const env = setup([CLIPS]);
    return Effect.gen(function* () {
      const summary = yield* runAt(env, DAY_1);
      expect(summary).toEqual(summaryOf(1, 0, 4, 3, 3));
      expect(recordWithKey(env, 'src-clips', 'c-2041')).toMatchObject({
        item_key: 'c-2041',
        title: 'Mara Quill on the harbour wall',
        url: 'https://video.example/watch?v=c-2041',
        authority: 'secondary',
      });
      expect(recordWithKey(env, 'src-clips', '7301')).toMatchObject({
        item_key: '7301',
        title: 'Lantern walk',
        url: 'https://video.example/watch?v=7301',
      });
      expect(recordWithKey(env, 'src-clips', AWKWARD_KEY)).toMatchObject({
        item_key: AWKWARD_KEY,
        title: 'Mara Quill answers questions',
        url: `https://video.example/watch?v=${AWKWARD_ENCODED}`,
      });
      expect(recordWithKey(env, 'src-clips', 'c-2044')).toBeUndefined();
      expectNoValueAnywhere(env);
    });
  });

  it('the hand-written encoding is the one encodeURIComponent gives', () => {
    expect(encodeURIComponent(AWKWARD_KEY)).toBe(AWKWARD_ENCODED);
  });

  it.effect('a key in the path is encoded too, a slash included', () => {
    const env = setup([PATH_CLIPS]);
    const items = [
      { clip_id: 'k/1 2', heading: 'Mara Quill by the slipway', summary: '' },
      { clip_id: 'plain-9', heading: 'Mara Quill again', summary: '' },
    ];
    env.fetcher.answers.set(PATH_CLIPS_URL, fetched(clipsBody(items)));
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      expect(recordWithKey(env, 'src-shorts', 'k/1 2')?.['url']).toBe(
        'https://video.example/c/k%2F1%202/about',
      );
      expect(recordWithKey(env, 'src-shorts', 'plain-9')?.['url']).toBe(
        'https://video.example/c/plain-9/about',
      );
      expectNoValueAnywhere(env);
    });
  });

  it.effect('an entry whose address cannot be built is skipped; the others are kept', () => {
    // A key holding a lone surrogate has no UTF-8 form, so it cannot be percent-encoded and no
    // valid https address can be built from it.
    const env = setup([CLIPS]);
    const items = [
      ...CLIPS_ITEMS,
      { clip_id: 'bad-\u{D800}-key', heading: 'Mara Quill at the boatyard', summary: '' },
    ];
    env.fetcher.answers.set(CLIPS_URL, fetched(clipsBody(items)));
    return Effect.gen(function* () {
      const summary = yield* runAt(env, DAY_1);
      expect(summary).toEqual(summaryOf(1, 0, 4, 3, 3));
      const keys = recordsOf(env, 'src-clips').map((record) => record['item_key']);
      expect(keys).toHaveLength(3);
      expect(keys).toEqual(expect.arrayContaining(['7301', AWKWARD_KEY, 'c-2041']));
      const written = env.store.writes.map((write) => write.text).join('\n');
      expect(written.includes('boatyard')).toBe(false);
      expect(healthRowOf(env, 'src-clips')).toEqual(healthRow('src-clips', '2026-03-15', 'ok'));
      for (const record of recordsOf(env, 'src-clips')) {
        expect(textOf(record['url']).startsWith('https://video.example/')).toBe(true);
      }
      expectNoValueAnywhere(env);
    });
  });

  it.effect('a built address is never requested: only the source address is', () => {
    const env = setup([CLIPS]);
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      expect(env.fetcher.requests).toEqual([
        {
          url: CLIPS_URL,
          etag: null,
          lastModified: null,
          credential: { param: CLIPS_PARAM, value: CLIPS_VALUE },
        },
      ]);
    });
  });

  it.effect('url_template on a source without a key needs no Credentials service', () => {
    const plain = { ...CLIPS, credential_env: undefined, credential_param: undefined };
    const config = JSON.parse(JSON.stringify(plain)) as unknown;
    const env = setup([config], []);
    return Effect.gen(function* () {
      const summary = yield* runWithoutCredentials(env, DAY_1);
      expect(summary).toEqual(summaryOf(1, 0, 4, 3, 3));
      expect(env.fetcher.requests).toEqual([{ url: CLIPS_URL, etag: null, lastModified: null }]);
      expect(recordWithKey(env, 'src-clips', 'c-2041')?.['url']).toBe(
        'https://video.example/watch?v=c-2041',
      );
    });
  });

  it.effect('url together with url_template: the run ends with config, nothing fetched', () => {
    const both = { ...CLIPS, json: { ...CLIPS.json, url: 'link' } };
    const env = setup([NEWS, both]);
    return Effect.gen(function* () {
      const failure = yield* Effect.flip(runAt(env, DAY_1));
      expect(failure).toMatchObject({ _tag: 'RunFailure', errorClass: 'config' });
      expect(env.fetcher.requests).toEqual([]);
      expect(env.store.writes).toEqual([]);
      expectNoValueAnywhere(env);
    });
  });
});

// ---------------------------------------------------------------------------------------
// Criterion 6: the value is nowhere, across every outcome.
// ---------------------------------------------------------------------------------------

describe('criterion 6: the value reaches no log, write, error, dashboard or digest', () => {
  for (const errorClass of FETCH_ERROR_CLASSES) {
    it.effect(`a keyed request failing with ${errorClass}: logged by class only`, () => {
      const env = setup();
      return Effect.gen(function* () {
        yield* runAt(env, DAY_1);
        const before = recordsOf(env, 'src-tickets');
        env.fetcher.answers.set(TICKETS_URL, fetchFailure(errorClass));
        const linesBefore = env.sink.lines.length;
        const summary = yield* runAt(env, DAY_2);
        expect(summary.failed).toBe(1);
        expect(requestsTo(env, TICKETS_URL)[1]?.credential).toEqual({
          param: TICKETS_PARAM,
          value: VALUE,
        });
        expect(recordsOf(env, 'src-tickets')).toEqual(before);
        expect(failuresOf(env.sink.lines.slice(linesBefore))).toEqual([
          `src-tickets json-api ${errorClass}`,
        ]);
        expectNoValueAnywhere(env);
      });
    });
  }

  it.effect('a failed write ends the run with storage, and the failure holds no value', () => {
    const env = setup();
    env.store.failWrites.add(EVIDENCE);
    return Effect.gen(function* () {
      const failure = yield* Effect.flip(runAt(env, DAY_1));
      expect(failure).toMatchObject({ _tag: 'RunFailure', errorClass: 'storage' });
      expect(requestsTo(env, TICKETS_URL)).toHaveLength(1);
      expectNoValueAnywhere(env);
    });
  });

  it.effect('a full sequence of outcomes over one store leaves no trace of either value', () => {
    const env = setup([NEWS, TICKETS, CLIPS]);
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      env.credentials.values.set(TICKETS_VAR, null);
      yield* runAt(env, DAY_2);
      // The clip search was checked at DAY_2, in this 60-minute slot: only the tickets are due.
      yield* runWithoutCredentials(env, DAY_2_HALF);
      env.credentials.values.set(TICKETS_VAR, VALUE);
      env.fetcher.answers.set(TICKETS_URL, fetched(ticketsBody([], { echo: VALUE })));
      env.fetcher.answers.set(CLIPS_URL, fetchFailure('http_client_error'));
      yield* runAt(env, DAY_2 + 60 * MINUTE);
      env.fetcher.answers.set(TICKETS_URL, fetched(TICKETS_BODY));
      env.fetcher.answers.set(CLIPS_URL, fetched(clipsBody()));
      yield* runAt(env, DAY_2 + 120 * MINUTE);
      expect(env.store.files.has('README.md')).toBe(true);
      expect(env.store.files.has(DIGEST_2)).toBe(true);
      expect(env.store.writes.length).toBeGreaterThan(0);
      expect(failuresOf(env.sink.lines)).toEqual([
        'src-tickets json-api credential_missing',
        'src-tickets json-api internal',
        'src-tickets json-api malformed',
        'src-clips json-api http_client_error',
      ]);
      expectNoValueAnywhere(env);
    });
  });
});

// ---------------------------------------------------------------------------------------
// Determinism (C13).
// ---------------------------------------------------------------------------------------

describe('determinism (C13)', () => {
  const days = (env: Env) =>
    Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      env.credentials.values.set(TICKETS_VAR, null);
      yield* runAt(env, DAY_2);
      env.credentials.values.set(TICKETS_VAR, VALUE);
      yield* runAt(env, DAY_2_HALF);
    });

  it.effect('the same inputs and Clock give the same files, writes, lines and requests', () => {
    const first = setup([NEWS, TICKETS, CLIPS]);
    const second = setup([NEWS, TICKETS, CLIPS]);
    return Effect.gen(function* () {
      yield* days(first);
      yield* days(second);
      const paths = [...first.store.files.keys()].sort();
      expect([...second.store.files.keys()].sort()).toEqual(paths);
      for (const path of paths) {
        expect(second.store.files.get(path), path).toBe(first.store.files.get(path));
      }
      expect(second.store.writes).toEqual(first.store.writes);
      expect(second.sink.lines).toEqual(first.sink.lines);
      expect(second.fetcher.requests).toEqual(first.fetcher.requests);
    });
  });

  it.effect('a run over the state it left, in the same slot, writes and fetches nothing', () => {
    const env = setup([NEWS, TICKETS, CLIPS]);
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      const files = new Map(env.store.files);
      const writes = env.store.writes.length;
      const requests = env.fetcher.requests.length;
      yield* runAt(env, DAY_1);
      expect(env.store.writes.length).toBe(writes);
      expect(env.store.files).toEqual(files);
      expect(env.fetcher.requests.length).toBe(requests);
    });
  });
});
