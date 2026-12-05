// The collection run and a 429 on two more paths: docs/decisions/0012, rules 3 and 4 (C08, C16,
// C17). Added after review, beside run.rate-limit.test.ts.
//
// A. A page source (docs/decisions/0011) answered 429 after a first run stored its validators:
//    health `failing`, evidence unchanged, its markers entry keeps the stored `etag` and
//    `last_modified` with `checked` at the run's tick start, a `source_failed` line with adapter
//    `page` and `rate_limited`, and no request in a second run in the same cadence slot.
// B. A paged json-api source (docs/decisions/0010) whose stored entry carries validators,
//    answered 429 on its second page: the entry keeps those validators with `checked` moved,
//    nothing of the listing is stored and no further page is requested.
//
// Layers come from tests/support/run-layers.ts; the clock is the test clock. DAY_1 is
// 2026-03-14T20:00:00Z (2026-03-15 06:00 in Etc/GMT-10); DAY_2 is one day later. Every name,
// place and host is invented; hosts are under .example.
import { readFileSync } from 'node:fs';

import { describe, expect, it } from '@effect/vitest';
import { Effect, Layer } from 'effect';
import { TestClock } from 'effect/testing';

import { run } from '../../src/pipeline/run.js';
import { isRecord } from '../support/config-checks.js';
import {
  allowListViolation,
  collectingSink,
  fetched,
  fetchFailure,
  linesOf,
  memoryStore,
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

type FileEntry = readonly [path: string, text: string];
type JsonObject = Record<string, unknown>;

const read = (path: string): string =>
  readFileSync(new URL(`../fixtures/${path}`, import.meta.url), 'utf8');

const canonicalText = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

const listOf = (value: unknown): ReadonlyArray<unknown> => (Array.isArray(value) ? value : []);

const textOf = (value: unknown): string => (typeof value === 'string' ? value : '?');

const MINUTE = 60_000;
const DAY_1 = Date.UTC(2026, 2, 14, 20, 0, 0, 0);
const DAY_2 = DAY_1 + 86_400_000;
const DAY_1_TICK = '2026-03-14T20:00:00.000Z';
const DAY_2_TICK = '2026-03-15T20:00:00.000Z';

const SOURCES = 'config/sources.json';
const SUBJECT = 'config/subject.json';
const EVIDENCE = 'state/evidence.json';
const HEALTH = 'state/health.json';
const MARKERS = 'state/markers.json';

const RATE_LIMITED = fetchFailure('rate_limited');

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

const runAt = (env: Env, at: number): Effect.Effect<RunSummaryShape, unknown> =>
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

const parsedFile = (env: Env, path: string): JsonObject => {
  const value: unknown = JSON.parse(env.store.files.get(path) ?? 'null');
  if (!isRecord(value)) throw new Error(`${path} is not a JSON object`);
  return value;
};

/** One source's markers entry; the file must be version 2 and in canonical form. */
const entryOf = (env: Env, source: string): unknown => {
  const file = parsedFile(env, MARKERS);
  expect(env.store.files.get(MARKERS)).toBe(canonicalText(file));
  expect(file['version']).toBe(2);
  return listOf(file['sources']).find((e) => isRecord(e) && e['source'] === source);
};

interface MarkersEntry {
  readonly checked: string | null;
  readonly etag: string | null;
  readonly last_modified: string | null;
  readonly source: string;
}

const entry = (
  source: string,
  checked: string | null,
  etag: string | null,
  lastModified: string | null,
): MarkersEntry => ({ checked, etag, last_modified: lastModified, source });

/** The item keys of one source's stored records, sorted. */
const keysOf = (env: Env, source: string): ReadonlyArray<string> =>
  listOf(parsedFile(env, EVIDENCE)['evidence'])
    .filter(isRecord)
    .filter((record) => record['source'] === source)
    .map((record) => textOf(record['item_key']))
    .sort();

/** Each source_failed line as 'source adapter error_class'. */
const failuresOf = (lines: ReadonlyArray<string>): ReadonlyArray<string> =>
  linesOf(lines, 'source_failed').map((line) =>
    [line['source'], line['adapter'], line['error_class']].map(textOf).join(' '),
  );

const healthText = (source: string, since: string, state: string): string =>
  canonicalText({ sources: [{ since, source, state }], version: 1 });

/** Text from the fixtures and the configuration that must never reach a log line. */
const NEEDLES: ReadonlyArray<string> = [
  'varrowick',
  'thornwick',
  '.example',
  'mara quill',
  'quill',
  'club-41',
  'listing-77',
  'mar 2026',
  'main .event-list',
  'article.event',
];

const expectSafeLog = (lines: ReadonlyArray<string>): void => {
  expect(lines.length).toBeGreaterThan(0);
  for (const line of lines) {
    expect(allowListViolation(line), line).toBeNull();
    const lower = line.toLowerCase();
    for (const needle of NEEDLES) expect(lower.includes(needle), `log: ${needle}`).toBe(false);
  }
};

// ---------------------------------------------------------------------------------------
// A. A page source answered 429.
// ---------------------------------------------------------------------------------------

const PAGE_URL = 'https://club.varrowick.example/events/';
const CLUB_ETAG = '"club-41"';
const CLUB_MODIFIED = 'Sat, 14 Mar 2026 18:00:00 GMT';
const PAGE_BODY = read('page/club-events.html.txt');

const PAGE_CONFIG = canonicalText({
  tick_minutes: 30,
  time_zone: 'Etc/GMT-10',
  sources: [
    {
      id: 'src-club',
      status: 'active',
      adapter: 'page',
      url: PAGE_URL,
      cadence_minutes: 30,
      authority: 'organizer_first_party',
      role_titles_apply: false,
      page: { container: 'main .event-list', item: 'article.event', title: 'h3', link: 'a.more' },
    },
  ],
});

const pageSetup = () =>
  setup(
    [
      [SOURCES, PAGE_CONFIG],
      [SUBJECT, read('run/config/subject.json')],
    ],
    new Map<string, FetchAnswer>([[PAGE_URL, fetched(PAGE_BODY, CLUB_ETAG, CLUB_MODIFIED)]]),
  );

describe('A: a page source answered 429 (0012 rules 3 and 4, on the 0011 path)', () => {
  it.effect('failing, evidence unchanged, validators kept, checked moved, logged', () => {
    const env = pageSetup();
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      expect(entryOf(env, 'src-club')).toEqual(
        entry('src-club', DAY_1_TICK, CLUB_ETAG, CLUB_MODIFIED),
      );
      const evidenceBefore = env.store.files.get(EVIDENCE);
      expect(keysOf(env, 'src-club').length).toBeGreaterThan(0);

      env.fetcher.answers.set(PAGE_URL, RATE_LIMITED);
      const linesBefore = env.sink.lines.length;
      // 20:12Z on DAY_2: in the tick that starts at 20:00Z.
      const summary = yield* runAt(env, DAY_2 + 12 * MINUTE);
      expect(summary).toEqual(summaryOf(1, 1, 0, 0, 0));
      expect(env.fetcher.requests.slice(1)).toEqual([request(PAGE_URL, CLUB_ETAG, CLUB_MODIFIED)]);
      expect(env.store.files.get(HEALTH)).toBe(healthText('src-club', '2026-03-16', 'failing'));
      expect(env.store.files.get(EVIDENCE)).toBe(evidenceBefore);
      expect(entryOf(env, 'src-club')).toEqual(
        entry('src-club', DAY_2_TICK, CLUB_ETAG, CLUB_MODIFIED),
      );
      const newLines = env.sink.lines.slice(linesBefore);
      expect(failuresOf(newLines)).toEqual(['src-club page rate_limited']);
      expectSafeLog(env.sink.lines);
    });
  });

  it.effect('a second run in the same cadence slot makes no request to the page', () => {
    const env = pageSetup();
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      env.fetcher.answers.set(PAGE_URL, RATE_LIMITED);
      yield* runAt(env, DAY_2);
      expect(env.fetcher.requests).toHaveLength(2);
      const files = new Map(env.store.files);
      const second = yield* runAt(env, DAY_2 + 30 * MINUTE - 1);
      expect(second).toEqual(summaryOf(0, 0, 0, 0, 0));
      expect(env.fetcher.requests).toHaveLength(2);
      expect(env.store.files).toEqual(files);
    });
  });
});

// ---------------------------------------------------------------------------------------
// B. A paged json-api source with stored validators, answered 429 on its second page.
// ---------------------------------------------------------------------------------------

const HOST = 'https://listings.thornwick.example';
const pageUrl = (n: number): string => `${HOST}/api/events?page=${n}`;
const P1 = pageUrl(1);
const P2 = pageUrl(2);
const P3 = pageUrl(3);
const LISTING_ETAG = '"listing-77"';
const LISTING_MODIFIED = 'Sun, 15 Mar 2026 07:00:00 GMT';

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

const SUBJECT_TEXT = canonicalText({ names: ['Mara Quill'], role_titles: [], excerpt_chars: 280 });

const element = (id: string, title: string, description: string) => ({
  id,
  page_url: `${HOST}/events/${id}`,
  title,
  description,
});

const page = (data: ReadonlyArray<unknown>, next: string | null): string =>
  JSON.stringify({ data, next });

const E101 = element('e-101', 'Mara Quill opens the lantern walk', 'Meet at the quay.');
const E150 = element('e-150', 'Mara Quill at the harbour fair', 'Stalls and a brass band.');
const E201 = element('e-201', 'Quay market', 'Mara Quill will judge the jam contest.');
const E301 = element('e-301', 'Mara Quill reads at the library', 'Stories for the young.');

const threePages = (): Map<string, FetchAnswer> =>
  new Map<string, FetchAnswer>([
    [P1, fetched(page([E101], P2))],
    [P2, fetched(page([E201], P3))],
    [P3, fetched(page([E301], null))],
  ]);

/** The files of a full DAY_1 run, with the source's entry replaced by one carrying validators. */
const pagedWithValidators = (): Effect.Effect<Array<FileEntry>, unknown> =>
  Effect.gen(function* () {
    const first = setup(
      [
        [SOURCES, PAGED_CONFIG],
        [SUBJECT, SUBJECT_TEXT],
      ],
      threePages(),
    );
    yield* runAt(first, DAY_1);
    expect(keysOf(first, 'src-events')).toEqual(['e-101', 'e-201', 'e-301']);
    const latest = parsedFile(first, MARKERS)['latest_digest'];
    const seeded = canonicalText({
      latest_digest: latest,
      sources: [entry('src-events', DAY_1_TICK, LISTING_ETAG, LISTING_MODIFIED)],
      version: 2,
    });
    const files = [...first.store.files.entries()].filter(([path]) => path !== MARKERS);
    return [...files, [MARKERS, seeded]];
  });

describe('B: a paged source with stored validators, 429 on page 2 (0012 rule 4, 0010)', () => {
  it.effect('the validators are kept, checked moves, nothing stored, no page after', () => {
    return Effect.gen(function* () {
      const answers = threePages();
      answers.set(P1, fetched(page([E150, E101], P2)));
      answers.set(P2, RATE_LIMITED);
      const env = setup(yield* pagedWithValidators(), answers);
      const evidenceBefore = env.store.files.get(EVIDENCE);
      expect(evidenceBefore).toBeDefined();

      const summary = yield* runAt(env, DAY_2 + 5 * MINUTE);
      expect(summary).toEqual(summaryOf(1, 1, 0, 0, 0));
      expect(env.fetcher.requests).toEqual([request(P1), request(P2)]);
      expect(env.store.files.get(EVIDENCE)).toBe(evidenceBefore);
      expect(keysOf(env, 'src-events')).toEqual(['e-101', 'e-201', 'e-301']);
      const written = env.store.writes.map((write) => write.text).join('\n');
      expect(written.includes('e-150')).toBe(false);
      expect(entryOf(env, 'src-events')).toEqual(
        entry('src-events', DAY_2_TICK, LISTING_ETAG, LISTING_MODIFIED),
      );
      expect(env.store.files.get(HEALTH)).toBe(healthText('src-events', '2026-03-16', 'failing'));
      expect(failuresOf(env.sink.lines)).toEqual(['src-events json-api rate_limited']);
      expectSafeLog(env.sink.lines);
    });
  });
});
