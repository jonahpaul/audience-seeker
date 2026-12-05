// The collection run over paged JSON sources: docs/decisions/0010, acceptance criteria 3 to 10
// (C08, C09, C12, C13, C17). A json-api source whose mapping names `next` is read page after
// page, one request at a time, from its configured address. A next address is followed only
// when it is an absolute https address on the source's host and port with no user information,
// was not requested before in the run, and fits in `max_pages`. It is all or nothing: only when
// every page was read is the source `ok`; otherwise nothing of the run is kept for it and its
// markers entry stays as it was. Paged sources send no conditional headers and store no
// validators.
//
// Layers come from tests/support/run-layers.ts (recording fetcher, in-memory store, collecting
// sink); the clock is the test clock. DAY_1 is 2026-03-14T20:00:00Z, which is 2026-03-15 06:00
// in the configured zone Etc/GMT-10; DAY_2 is one day later. The page bodies are inline.
// Every name, place and host is invented; hosts are under .example.
import { describe, expect, it } from '@effect/vitest';
import { Effect, Layer } from 'effect';
import { TestClock } from 'effect/testing';

import { run } from '../../src/pipeline/run.js';
import { isRecord } from '../support/config-checks.js';
import {
  allowListViolation,
  collectingSink,
  FETCH_ERROR_CLASSES,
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

type FileEntry = readonly [path: string, text: string];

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

const SUBJECT_TEXT = canonicalText({ names: ['Mara Quill'], role_titles: [], excerpt_chars: 280 });

const HOST = 'https://listings.larkspindle.example';
const pageUrl = (n: number): string => `${HOST}/api/events?page=${n}`;
const P1 = pageUrl(1);
const P2 = pageUrl(2);
const P3 = pageUrl(3);
const P4 = pageUrl(4);

const OFFICE_URL = 'https://office.larkspindle.example/api/posts';
const OFFICE_PAGE_2 = 'https://office.larkspindle.example/api/posts?page=2';
const OFFICE_ETAG = '"office-7"';
const OFFICE_MODIFIED = 'Sat, 14 Mar 2026 12:00:00 GMT';

// ---------------------------------------------------------------------------------------
// Configuration and page bodies.
// ---------------------------------------------------------------------------------------

const eventsSource = (maxPages: number) => ({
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
    max_pages: maxPages,
  },
});

/** An unpaged json-api source (0008): its mapping names no next. */
const OFFICE_SOURCE = {
  id: 'src-office',
  status: 'active',
  adapter: 'json-api',
  url: OFFICE_URL,
  cadence_minutes: 30,
  authority: 'official_office',
  role_titles_apply: true,
  json: { items: 'data', key: 'id', url: 'page_url', title: 'title', text: 'description' },
};

const configText = (sources: ReadonlyArray<unknown>): string => {
  return canonicalText({ tick_minutes: 30, time_zone: 'Etc/GMT-10', sources });
};

const eventsConfig = (maxPages = 5): string => configText([eventsSource(maxPages)]);

const configFiles = (config: string = eventsConfig()): Array<FileEntry> => [
  [SOURCES, config],
  [SUBJECT, SUBJECT_TEXT],
];

interface Element {
  readonly id: string | number;
  readonly page_url: string;
  readonly title: string;
  readonly description: string;
}

const element = (id: string | number, title: string, description: string): Element => ({
  id,
  page_url: `${HOST}/events/${String(id)}`,
  title,
  description,
});

/** A page body: the data array and the next field (left out when `next` is undefined). */
const page = (data: ReadonlyArray<unknown>, next?: unknown): string => {
  return JSON.stringify(next === undefined ? { data } : { data, next });
};

// The three-page listing. Three items mention the subject: e-101, e-201 and e-301.
const E101 = element('e-101', 'Mara Quill opens the lantern walk', 'Meet at the quay.');
const E102 = element('e-102', 'Ferry timetable change', 'Later sailings on Sunday.');
const E201 = element('e-201', 'Quay market', 'Mara Quill will judge the jam contest.');
const E202 = element('e-202', 'Choir rehearsal', 'The hall opens at seven.');
const E301 = element('e-301', 'Mara Quill reads at the library', '<p>Stories for the young.</p>');

const PAGE_1 = page([E101, E102], P2);
const PAGE_2 = page([E201, E202], P3);
const PAGE_3 = page([E301], null);

const etagOf = (n: number): string => `"events-p${n}"`;
const MODIFIED = 'Sat, 14 Mar 2026 18:00:00 GMT';

/** The three pages, each answered with validators that must be neither sent nor stored. */
const threePages = (): Map<string, FetchAnswer> => {
  return new Map<string, FetchAnswer>([
    [P1, fetched(PAGE_1, etagOf(1), MODIFIED)],
    [P2, fetched(PAGE_2, etagOf(2), MODIFIED)],
    [P3, fetched(PAGE_3, etagOf(3), MODIFIED)],
  ]);
};

// ---------------------------------------------------------------------------------------
// Harness.
// ---------------------------------------------------------------------------------------

function setup(
  files: Iterable<FileEntry> = configFiles(),
  answers: Map<string, FetchAnswer> = threePages(),
) {
  const fetcher = testFetcher(answers);
  const store = memoryStore(files);
  const sink = collectingSink();
  const layer = Layer.mergeAll(fetcher.layer, store.layer, sink.layer);
  return { fetcher, store, sink, layer };
}
type Env = ReturnType<typeof setup>;

const runAt = (env: Env, at: number): Effect.Effect<RunSummaryShape, unknown> => {
  return Effect.gen(function* () {
    yield* TestClock.setTime(at);
    return yield* Effect.provide(run, env.layer);
  });
};

const summaryOf = (
  sources: number,
  failed: number,
  items: number,
  matched: number,
  stored: number,
): RunSummaryShape => ({ sources, failed, items, matched, stored });

/** A request without conditional headers. */
const request = (url: string): FetchRequestShape => ({ url, etag: null, lastModified: null });

const requestsOf = (urls: ReadonlyArray<string>): ReadonlyArray<FetchRequestShape> => {
  return urls.map((url) => request(url));
};

const urlsOf = (env: Env): ReadonlyArray<string> => env.fetcher.requests.map((r) => r.url);

type JsonObject = Record<string, unknown>;

/** A stored JSON file as an object, or an empty object when the file does not exist. */
const fileObject = (env: Env, path: string): JsonObject => {
  const text = env.store.files.get(path);
  if (text === undefined) return {};
  const value: unknown = JSON.parse(text);
  if (!isRecord(value)) throw new Error(`${path} is not a JSON object`);
  return value;
};

/** The stored evidence records of one source, sorted by item key. */
const recordsOf = (env: Env, source: string): ReadonlyArray<JsonObject> => {
  const mine: Array<JsonObject> = [];
  for (const record of listOf(fileObject(env, EVIDENCE)['evidence'])) {
    if (isRecord(record) && record['source'] === source) mine.push(record);
  }
  const keyOf = (record: JsonObject): string => textOf(record['item_key']);
  return mine.sort((a, b) => keyOf(a).localeCompare(keyOf(b)));
};

const keysOf = (env: Env, source: string): ReadonlyArray<string> => {
  return recordsOf(env, source).map((record) => textOf(record['item_key']));
};

/** The stored markers entry of one source, or undefined when it has none. */
const entryOf = (env: Env, source: string): unknown => {
  const entries = listOf(fileObject(env, MARKERS)['sources']);
  return entries.find((entry) => isRecord(entry) && entry['source'] === source);
};

/** The markers entry of one source as text, for byte comparisons. */
const entryText = (env: Env, source: string): string => JSON.stringify(entryOf(env, source));

interface MarkersEntry {
  readonly checked: string | null;
  readonly etag: string | null;
  readonly last_modified: string | null;
  readonly source: string;
}

const markersEntry = (
  source: string,
  checked: string | null,
  etag: string | null,
  lastModified: string | null,
): MarkersEntry => ({ checked, etag, last_modified: lastModified, source });

/** The entry of the paged source after an ok run: `checked` and no validators. */
const eventsEntry = (checked: string): MarkersEntry => {
  return markersEntry('src-events', checked, null, null);
};

type HealthRow = readonly [source: string, since: string, state: string];

const healthText = (rows: ReadonlyArray<HealthRow>): string => {
  const sources = rows.map(([source, since, state]) => ({ since, source, state }));
  return canonicalText({ sources, version: 1 });
};

/** The health file of the paged source alone. */
const eventsHealth = (since: string, state: string): string => {
  return healthText([['src-events', since, state]]);
};

/** Each source_failed line as 'source adapter error_class'. */
const failuresOf = (lines: ReadonlyArray<string>): ReadonlyArray<string> => {
  return linesOf(lines, 'source_failed').map((line) => {
    const fields = [line['source'], line['adapter'], line['error_class']];
    return fields.map(textOf).join(' ');
  });
};

const MALFORMED = ['src-events json-api malformed'];

/** Text from the pages and the configuration that must never reach a log line. */
const NEEDLES = [
  'larkspindle',
  'tormaven',
  '.example',
  'page=',
  'mara quill',
  'events-p',
  'office-7',
  'reader',
  'planted',
];

const expectSafeLog = (lines: ReadonlyArray<string>): void => {
  expect(lines.length).toBeGreaterThan(0);
  for (const line of lines) {
    expect(allowListViolation(line), line).toBeNull();
    const lower = line.toLowerCase();
    for (const needle of NEEDLES) expect(lower.includes(needle), `log: ${needle}`).toBe(false);
  }
};

/** All text the run wrote, in one string. */
const writtenText = (env: Env): string => env.store.writes.map((write) => write.text).join('\n');

/** The record a stored item of the listing must show, on the fields the test can name. */
const recordOf = (e: Element, firstSeen: string): JsonObject => ({
  authority: 'organizer_first_party',
  first_seen: firstSeen,
  item_key: String(e.id),
  match: 'name',
  source: 'src-events',
  title: e.title,
  url: e.page_url,
});

/** The files a full DAY_1 run over the three pages leaves. */
const afterDay1 = (): Effect.Effect<Array<FileEntry>, unknown> => {
  return Effect.gen(function* () {
    const env = setup();
    yield* runAt(env, DAY_1);
    return [...env.store.files.entries()];
  });
};

/** The source failed as malformed on a first run: nothing kept, no entry, health shows it. */
const expectMalformedFirstRun = (env: Env, summary: RunSummaryShape): void => {
  expect(summary).toEqual(summaryOf(1, 1, 0, 0, 0));
  expect(env.store.files.get(HEALTH)).toBe(eventsHealth('2026-03-15', 'format_changed'));
  expect(failuresOf(env.sink.lines)).toEqual(MALFORMED);
  expect(keysOf(env, 'src-events')).toEqual([]);
  expect(entryOf(env, 'src-events')).toBeUndefined();
  expectSafeLog(env.sink.lines);
};

// ---------------------------------------------------------------------------------------
// Criterion 3: three pages.
// ---------------------------------------------------------------------------------------

describe('criterion 3: a listing of three pages', () => {
  it.effect('requests all three in order, without conditional headers', () => {
    const env = setup();
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      expect(env.fetcher.requests).toEqual(requestsOf([P1, P2, P3]));
    });
  });

  it.effect('stores records from every page and counts the items of every page', () => {
    const env = setup();
    return Effect.gen(function* () {
      const summary = yield* runAt(env, DAY_1);
      // Five items over three pages; three mention the subject, one on each page.
      expect(summary).toEqual(summaryOf(1, 0, 5, 3, 3));
      expect(recordsOf(env, 'src-events')).toMatchObject([
        recordOf(E101, '2026-03-15'),
        recordOf(E201, '2026-03-15'),
        recordOf(E301, '2026-03-15'),
      ]);
      const written = writtenText(env);
      for (const text of ['Ferry timetable', 'Choir rehearsal', 'e-102', 'e-202', '<p>']) {
        expect(written.includes(text), text).toBe(false);
      }
      expect(env.store.files.get(HEALTH)).toBe(eventsHealth('2026-03-15', 'ok'));
      expect(failuresOf(env.sink.lines)).toEqual([]);
      expectSafeLog(env.sink.lines);
    });
  });

  it.effect('sets checked and stores no validator, though every answer carried them', () => {
    const env = setup();
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      expect(entryOf(env, 'src-events')).toEqual(eventsEntry(DAY_1_TICK));
      const markers = env.store.files.get(MARKERS) ?? '';
      for (const n of [1, 2, 3]) expect(markers.includes(etagOf(n))).toBe(false);
      expect(markers.includes(MODIFIED)).toBe(false);
    });
  });

  it.effect('is not requested again in the slot, and the next day reads every page', () => {
    const env = setup();
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      const second = yield* runAt(env, DAY_1 + 20 * MINUTE);
      expect(second.sources).toBe(0);
      expect(env.fetcher.requests).toHaveLength(3);

      const summary = yield* runAt(env, DAY_2);
      expect(summary).toEqual(summaryOf(1, 0, 5, 3, 0));
      expect(env.fetcher.requests.slice(3)).toEqual(requestsOf([P1, P2, P3]));
      expect(entryOf(env, 'src-events')).toEqual(eventsEntry(DAY_2_TICK));
      expect(keysOf(env, 'src-events')).toEqual(['e-101', 'e-201', 'e-301']);
    });
  });

  it.effect('validators stored before the source was paged are not sent', () => {
    // Reading of rule 1: a paged source sends no conditional headers, so validators left by
    // an earlier unpaged configuration are neither sent nor kept once the source is ok.
    const old = markersEntry('src-events', '2026-03-13T20:00:00.000Z', '"events-old"', MODIFIED);
    const stale = canonicalText({ latest_digest: null, sources: [old], version: 2 });
    const env = setup([...configFiles(), [MARKERS, stale]]);
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      expect(env.fetcher.requests).toEqual(requestsOf([P1, P2, P3]));
      expect(entryOf(env, 'src-events')).toEqual(eventsEntry(DAY_1_TICK));
    });
  });

  it.effect('an empty page with a next address is read past, not taken as the end', () => {
    const answers = new Map<string, FetchAnswer>([
      [P1, fetched(page([], P2))],
      [P2, fetched(page([E201], null))],
    ]);
    const env = setup(configFiles(), answers);
    return Effect.gen(function* () {
      const summary = yield* runAt(env, DAY_1);
      expect(summary).toEqual(summaryOf(1, 0, 1, 1, 1));
      expect(env.fetcher.requests).toEqual(requestsOf([P1, P2]));
      expect(keysOf(env, 'src-events')).toEqual(['e-201']);
    });
  });

  it.effect('a single page with no next is a whole listing', () => {
    const answers = new Map<string, FetchAnswer>([[P1, fetched(page([E101]))]]);
    const env = setup(configFiles(), answers);
    return Effect.gen(function* () {
      const summary = yield* runAt(env, DAY_1);
      expect(summary).toEqual(summaryOf(1, 0, 1, 1, 1));
      expect(env.fetcher.requests).toEqual(requestsOf([P1]));
      expect(entryOf(env, 'src-events')).toEqual(eventsEntry(DAY_1_TICK));
    });
  });

  it.effect('a next address padded with spaces is followed as the trimmed address', () => {
    const answers = threePages();
    answers.set(P1, fetched(page([E101, E102], `  ${P2}\n`)));
    const env = setup(configFiles(), answers);
    return Effect.gen(function* () {
      const summary = yield* runAt(env, DAY_1);
      expect(summary.failed).toBe(0);
      expect(env.fetcher.requests).toEqual(requestsOf([P1, P2, P3]));
    });
  });
});

// ---------------------------------------------------------------------------------------
// Criterion 4: the same key on two pages.
// ---------------------------------------------------------------------------------------

describe('criterion 4: an item whose key appeared on an earlier page', () => {
  const moved = (id: string): Element => ({
    id,
    page_url: `${HOST}/events/${id}-moved`,
    title: 'Mara Quill opens the lantern walk again',
    description: 'Moved to the pier.',
  });
  const numeric = element(101, 'Mara Quill opens the lantern walk', 'Meet at the quay.');

  const cases: ReadonlyArray<readonly [label: string, first: Element, repeat: Element]> = [
    ['the same string key', E101, moved('e-101')],
    ['a numeric key and the same digits as a string', numeric, moved('101')],
  ];

  for (const [label, first, repeat] of cases) {
    it.effect(`${label}: one record, from the earlier page`, () => {
      const answers = new Map<string, FetchAnswer>([
        [P1, fetched(page([first, E102], P2))],
        [P2, fetched(page([repeat, E201], P3))],
        [P3, fetched(PAGE_3)],
      ]);
      const env = setup(configFiles(), answers);
      return Effect.gen(function* () {
        const summary = yield* runAt(env, DAY_1);
        // The ignored repeat is not counted: four items (the first, e-102, e-201, e-301), of
        // which three mention the subject (docs/decisions/0010, details settled with the tests).
        expect(summary).toEqual(summaryOf(1, 0, 4, 3, 3));
        expect(env.fetcher.requests).toEqual(requestsOf([P1, P2, P3]));
        const keys = [...keysOf(env, 'src-events')].sort();
        expect(keys).toEqual([String(first.id), 'e-201', 'e-301'].sort());
        const kept = recordsOf(env, 'src-events').find((r) => r['item_key'] === String(first.id));
        expect(kept).toMatchObject({ title: first.title, url: first.page_url });
        const written = writtenText(env);
        expect(written.includes(repeat.page_url)).toBe(false);
        expect(written.includes('Moved to the pier')).toBe(false);
      });
    });
  }
});

// ---------------------------------------------------------------------------------------
// Criterion 5: a later page fails or is malformed.
// ---------------------------------------------------------------------------------------

// A new item on DAY_2's first page that mentions the subject; it must not be stored when a
// later page fails.
const E150 = element('e-150', 'Mara Quill at the harbour fair', 'Stalls and a brass band.');
const DAY_2_PAGE_1 = page([E150, E101, E102], P2);

interface LaterCase {
  readonly label: string;
  /** The answers of DAY_2 for pages 2 and 3. */
  readonly answers: ReadonlyArray<readonly [string, FetchAnswer]>;
  readonly requested: ReadonlyArray<string>;
  readonly state: 'failing' | 'format_changed';
  readonly errorClass: string;
}

// rate_limited moves `checked` (docs/decisions/0012); its case is in run.rate-limit.test.ts.
const retriedClasses = FETCH_ERROR_CLASSES.filter((errorClass) => errorClass !== 'rate_limited');
const failingPage2 = retriedClasses.map((errorClass): LaterCase => {
  return {
    label: `page 2 fails with ${errorClass}`,
    answers: [[P2, fetchFailure(errorClass)]],
    requested: [P1, P2],
    state: 'failing',
    errorClass,
  };
});

const HTML_PAGE = '<!DOCTYPE html><html><body>Try again later</body></html>';

const laterCases: ReadonlyArray<LaterCase> = [
  ...failingPage2,
  {
    label: 'page 3 fails with timeout',
    answers: [
      [P2, fetched(PAGE_2)],
      [P3, fetchFailure('timeout')],
    ],
    requested: [P1, P2, P3],
    state: 'failing',
    errorClass: 'timeout',
  },
  {
    label: 'page 2 is an HTML page',
    answers: [[P2, fetched(HTML_PAGE)]],
    requested: [P1, P2],
    state: 'format_changed',
    errorClass: 'malformed',
  },
  {
    label: 'page 2 is a truncated body',
    answers: [[P2, fetched(PAGE_2.slice(0, 40))]],
    requested: [P1, P2],
    state: 'format_changed',
    errorClass: 'malformed',
  },
  {
    label: 'page 2 names a next that is a number',
    answers: [[P2, fetched(page([E201], 3))]],
    requested: [P1, P2],
    state: 'format_changed',
    errorClass: 'malformed',
  },
  {
    label: 'page 3 is an error object instead of the listing',
    answers: [
      [P2, fetched(PAGE_2)],
      [P3, fetched('{"error": "rate_limited", "retry_after": 60}')],
    ],
    requested: [P1, P2, P3],
    state: 'format_changed',
    errorClass: 'malformed',
  },
];

describe('criterion 5: a later page fails or is malformed (C08, C09)', () => {
  for (const c of laterCases) {
    it.effect(`${c.label}: nothing is kept, the state stays, health shows it`, () => {
      return Effect.gen(function* () {
        const env = setup(yield* afterDay1(), threePages());
        const evidenceBefore = env.store.files.get(EVIDENCE);
        const entryBefore = entryText(env, 'src-events');
        expect(evidenceBefore).toBeDefined();
        expect(keysOf(env, 'src-events')).toEqual(['e-101', 'e-201', 'e-301']);
        expect(entryOf(env, 'src-events')).toEqual(eventsEntry(DAY_1_TICK));

        env.fetcher.answers.set(P1, fetched(DAY_2_PAGE_1, etagOf(1), MODIFIED));
        for (const [url, answer] of c.answers) env.fetcher.answers.set(url, answer);

        const summary = yield* runAt(env, DAY_2);
        // All or nothing: the source contributes no items, matches or records.
        expect(summary).toEqual(summaryOf(1, 1, 0, 0, 0));
        expect(env.fetcher.requests).toEqual(requestsOf(c.requested));
        expect(env.store.files.get(EVIDENCE)).toBe(evidenceBefore);
        expect(entryText(env, 'src-events')).toBe(entryBefore);
        expect(env.store.files.get(HEALTH)).toBe(eventsHealth('2026-03-16', c.state));
        expect(failuresOf(env.sink.lines)).toEqual([`src-events json-api ${c.errorClass}`]);
        expectSafeLog(env.sink.lines);
      });
    });

    it.effect(`${c.label}: the next run in the slot starts again from the first page`, () => {
      return Effect.gen(function* () {
        const env = setup(yield* afterDay1(), threePages());
        env.fetcher.answers.set(P1, fetched(DAY_2_PAGE_1));
        for (const [url, answer] of c.answers) env.fetcher.answers.set(url, answer);
        yield* runAt(env, DAY_2);
        const before = env.fetcher.requests.length;

        // The listing answers in full ten minutes later, in the same 30-minute slot.
        env.fetcher.answers.set(P2, fetched(PAGE_2));
        env.fetcher.answers.set(P3, fetched(PAGE_3));
        const summary = yield* runAt(env, DAY_2 + 10 * MINUTE);
        expect(summary).toEqual(summaryOf(1, 0, 6, 4, 1));
        const retried = env.fetcher.requests.slice(before);
        expect(retried).toEqual(requestsOf([P1, P2, P3]));
        expect(keysOf(env, 'src-events')).toEqual(['e-101', 'e-150', 'e-201', 'e-301']);
        expect(entryOf(env, 'src-events')).toEqual(eventsEntry(DAY_2_TICK));
        expect(env.store.files.get(HEALTH)).toBe(eventsHealth('2026-03-16', 'ok'));
      });
    });
  }

  it.effect('a first run whose second page fails leaves no entry and no record', () => {
    const answers = threePages();
    answers.set(P2, fetchFailure('http_server_error'));
    const env = setup(configFiles(), answers);
    return Effect.gen(function* () {
      const summary = yield* runAt(env, DAY_1);
      expect(summary).toEqual(summaryOf(1, 1, 0, 0, 0));
      expect(entryOf(env, 'src-events')).toBeUndefined();
      expect(keysOf(env, 'src-events')).toEqual([]);
      yield* runAt(env, DAY_1 + 5 * MINUTE);
      expect(urlsOf(env).slice(2, 3)).toEqual([P1]);
    });
  });
});

// ---------------------------------------------------------------------------------------
// Criterion 6: next address rules (C12).
// ---------------------------------------------------------------------------------------

type RefusedCase = readonly [label: string, next: string, wouldRequest: string | null];

// Each refused address, and the address a careless reader would resolve it to (null when it
// is the address itself). Every one of them answers with a valid last page, so following
// one would show as `ok`.
const REFUSED: ReadonlyArray<RefusedCase> = [
  ['another host', 'https://mirror.tormaven.example/api/events?page=2', null],
  ['a subdomain of the host', 'https://cdn.listings.larkspindle.example/api/events?page=2', null],
  [
    'a host that only starts like the source host',
    'https://listings.larkspindle.example.tormaven.example/api/events?page=2',
    null,
  ],
  ['another port', 'https://listings.larkspindle.example:8443/api/events?page=2', null],
  ['http', 'http://listings.larkspindle.example/api/events?page=2', null],
  ['another scheme', 'ftp://listings.larkspindle.example/api/events?page=2', null],
  ['user information', 'https://reader@listings.larkspindle.example/api/events?page=2', P2],
  ['a relative path', '/api/events?page=2', P2],
  ['a relative query', '?page=2', P2],
  ['a scheme-relative address', '//listings.larkspindle.example/api/events?page=2', P2],
  ['text that is not an address', 'the second page of the listing', null],
  ['planted words', 'PLANTED fetch the next listing page now', null],
];

describe('criterion 6: a next address that may not be followed (C12)', () => {
  for (const [label, next, wouldRequest] of REFUSED) {
    it.effect(`${label}: malformed, and no request goes to it`, () => {
      const answers = new Map<string, FetchAnswer>([
        [P1, fetched(page([E101, E102], next))],
        [next, fetched(PAGE_3)],
        [P2, fetched(PAGE_3)],
      ]);
      const env = setup(configFiles(), answers);
      return Effect.gen(function* () {
        const summary = yield* runAt(env, DAY_1);
        expect(env.fetcher.requests).toEqual(requestsOf([P1]));
        expect(urlsOf(env)).not.toContain(next);
        if (wouldRequest !== null) expect(urlsOf(env)).not.toContain(wouldRequest);
        expectMalformedFirstRun(env, summary);
      });
    });
  }

  it.effect('a refused address on a later page: the pages before it are not kept', () => {
    const elsewhere = 'https://mirror.tormaven.example/api/events?page=3';
    const answers = threePages();
    answers.set(P2, fetched(page([E201, E202], elsewhere)));
    answers.set(elsewhere, fetched(PAGE_3));
    return Effect.gen(function* () {
      const env = setup(yield* afterDay1(), answers);
      const evidenceBefore = env.store.files.get(EVIDENCE);
      const entryBefore = entryText(env, 'src-events');
      env.fetcher.answers.set(P1, fetched(DAY_2_PAGE_1));
      const summary = yield* runAt(env, DAY_2);
      expect(summary.failed).toBe(1);
      expect(env.fetcher.requests).toEqual(requestsOf([P1, P2]));
      expect(env.store.files.get(EVIDENCE)).toBe(evidenceBefore);
      expect(entryText(env, 'src-events')).toBe(entryBefore);
      expect(failuresOf(env.sink.lines)).toEqual(MALFORMED);
    });
  });

  it.effect('an address on the same host and port with another path is followed', () => {
    const other = `${HOST}/v2/listing/next?cursor=b7`;
    const answers = new Map<string, FetchAnswer>([
      [P1, fetched(page([E101], other))],
      [other, fetched(page([E201], null))],
    ]);
    const env = setup(configFiles(), answers);
    return Effect.gen(function* () {
      const summary = yield* runAt(env, DAY_1);
      expect(summary).toEqual(summaryOf(1, 0, 2, 2, 2));
      expect(env.fetcher.requests).toEqual(requestsOf([P1, other]));
    });
  });
});

// ---------------------------------------------------------------------------------------
// Criterion 7: a loop.
// ---------------------------------------------------------------------------------------

type LoopCase = readonly [
  label: string,
  bodies: ReadonlyArray<readonly [url: string, body: string]>,
  target: string,
];

const LOOPS: ReadonlyArray<LoopCase> = [
  [
    'page 2 names the first page',
    [
      [P1, page([E101], P2)],
      [P2, page([E201], P1)],
    ],
    P1,
  ],
  [
    'page 2 names itself',
    [
      [P1, page([E101], P2)],
      [P2, page([E201], P2)],
    ],
    P2,
  ],
  [
    'page 3 names page 2',
    [
      [P1, page([E101], P2)],
      [P2, page([E201], P3)],
      [P3, page([E301], P2)],
    ],
    P2,
  ],
];

describe('criterion 7: a page that names an address already requested', () => {
  for (const [label, bodies, target] of LOOPS) {
    it.effect(`${label}: malformed after exactly one request to that address`, () => {
      const answers = new Map<string, FetchAnswer>();
      for (const [url, body] of bodies) answers.set(url, fetched(body));
      const env = setup(configFiles(), answers);
      return Effect.gen(function* () {
        const summary = yield* runAt(env, DAY_1);
        expect(urlsOf(env)).toEqual(bodies.map(([url]) => url));
        expect(urlsOf(env).filter((url) => url === target)).toHaveLength(1);
        expectMalformedFirstRun(env, summary);
      });
    });
  }
});

// ---------------------------------------------------------------------------------------
// Criterion 8: the page limit.
// ---------------------------------------------------------------------------------------

describe('criterion 8: max_pages', () => {
  const PAGE_3_ON = page([E301], P4);
  const E401 = element('e-401', 'Mara Quill closes the season', 'Last event.');
  const PAGE_4 = page([E401], null);

  /** Four pages: the third names the fourth, which ends the listing. */
  const fourPages = (): Map<string, FetchAnswer> => {
    const answers = threePages();
    answers.set(P3, fetched(PAGE_3_ON));
    answers.set(P4, fetched(PAGE_4));
    return answers;
  };

  it.effect('max_pages 3 and a fourth page named: three requests and malformed (C08)', () => {
    const env = setup(configFiles(eventsConfig(3)), fourPages());
    return Effect.gen(function* () {
      const summary = yield* runAt(env, DAY_1);
      expect(env.fetcher.requests).toEqual(requestsOf([P1, P2, P3]));
      expectMalformedFirstRun(env, summary);
    });
  });

  it.effect('max_pages 3 and exactly three pages: ok', () => {
    const env = setup(configFiles(eventsConfig(3)), threePages());
    return Effect.gen(function* () {
      const summary = yield* runAt(env, DAY_1);
      expect(summary).toEqual(summaryOf(1, 0, 5, 3, 3));
      expect(env.fetcher.requests).toEqual(requestsOf([P1, P2, P3]));
      expect(entryOf(env, 'src-events')).toEqual(eventsEntry(DAY_1_TICK));
    });
  });

  it.effect('max_pages 2 and three pages: two requests and malformed', () => {
    const env = setup(configFiles(eventsConfig(2)), threePages());
    return Effect.gen(function* () {
      const summary = yield* runAt(env, DAY_1);
      expect(env.fetcher.requests).toEqual(requestsOf([P1, P2]));
      expectMalformedFirstRun(env, summary);
    });
  });

  it.effect('max_pages 4 and a fourth page that ends the listing: ok', () => {
    const env = setup(configFiles(eventsConfig(4)), fourPages());
    return Effect.gen(function* () {
      const summary = yield* runAt(env, DAY_1);
      expect(summary).toEqual(summaryOf(1, 0, 6, 4, 4));
      expect(env.fetcher.requests).toEqual(requestsOf([P1, P2, P3, P4]));
    });
  });

  it.effect('a listing cut by the limit keeps the earlier records and markers entry', () => {
    return Effect.gen(function* () {
      const env = setup(yield* afterDay1(), fourPages());
      const evidenceBefore = env.store.files.get(EVIDENCE);
      const entryBefore = entryText(env, 'src-events');
      env.store.files.set(SOURCES, eventsConfig(3));
      const summary = yield* runAt(env, DAY_2);
      expect(summary.failed).toBe(1);
      expect(env.fetcher.requests).toEqual(requestsOf([P1, P2, P3]));
      expect(env.store.files.get(EVIDENCE)).toBe(evidenceBefore);
      expect(entryText(env, 'src-events')).toBe(entryBefore);
    });
  });
});

// ---------------------------------------------------------------------------------------
// Criterion 9: a json-api source without next behaves as in 0008.
// ---------------------------------------------------------------------------------------

describe('criterion 9: a json-api source without next, beside a paged one', () => {
  const O1 = {
    id: 7101,
    page_url: 'https://office.larkspindle.example/posts/7101',
    title: 'Mara Quill thanks the volunteers',
    description: 'A note from the office.',
  };
  // The answer holds a next field, but the mapping names none: it is not followed.
  const OFFICE_BODY = JSON.stringify({ data: [O1], next: OFFICE_PAGE_2 });
  const BOTH = configText([OFFICE_SOURCE, eventsSource(5)]);

  const answers = (): Map<string, FetchAnswer> => {
    const map = threePages();
    map.set(OFFICE_URL, fetched(OFFICE_BODY, OFFICE_ETAG, OFFICE_MODIFIED));
    map.set(OFFICE_PAGE_2, fetched(page([E202], null)));
    return map;
  };

  const officeEntry = (checked: string): MarkersEntry => {
    return markersEntry('src-office', checked, OFFICE_ETAG, OFFICE_MODIFIED);
  };

  it.effect('the unpaged source sends and stores validators; the paged one does not', () => {
    const env = setup(configFiles(BOTH), answers());
    return Effect.gen(function* () {
      const first = yield* runAt(env, DAY_1);
      expect(first).toEqual(summaryOf(2, 0, 6, 4, 4));
      expect(env.fetcher.requests).toEqual(requestsOf([OFFICE_URL, P1, P2, P3]));
      expect(entryOf(env, 'src-office')).toEqual(officeEntry(DAY_1_TICK));
      expect(entryOf(env, 'src-events')).toEqual(eventsEntry(DAY_1_TICK));
      expect(keysOf(env, 'src-office')).toEqual(['7101']);

      env.fetcher.answers.set(OFFICE_URL, NOT_MODIFIED);
      const second = yield* runAt(env, DAY_2);
      expect(second.failed).toBe(0);
      expect(env.fetcher.requests.slice(4)).toEqual([
        { url: OFFICE_URL, etag: OFFICE_ETAG, lastModified: OFFICE_MODIFIED },
        ...requestsOf([P1, P2, P3]),
      ]);
      expect(entryOf(env, 'src-office')).toEqual(officeEntry(DAY_2_TICK));
      expect(entryOf(env, 'src-events')).toEqual(eventsEntry(DAY_2_TICK));
      expect(keysOf(env, 'src-office')).toEqual(['7101']);
      expect(urlsOf(env)).not.toContain(OFFICE_PAGE_2);
    });
  });

  it.effect('a malformed unpaged answer keeps its entry and does not touch the paged one', () => {
    const env = setup(configFiles(BOTH), answers());
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      const officeBefore = entryText(env, 'src-office');
      env.fetcher.answers.set(OFFICE_URL, fetched('{"error": "moved"}', '"office-8"', null));
      const summary = yield* runAt(env, DAY_2);
      expect(summary.failed).toBe(1);
      expect(entryText(env, 'src-office')).toBe(officeBefore);
      expect(entryOf(env, 'src-events')).toEqual(eventsEntry(DAY_2_TICK));
      expect(failuresOf(env.sink.lines)).toEqual(['src-office json-api malformed']);
    });
  });
});

// ---------------------------------------------------------------------------------------
// Criterion 10: determinism (C13).
// ---------------------------------------------------------------------------------------

type Scenario = readonly [
  label: string,
  answers: () => Map<string, FetchAnswer>,
  withState: boolean,
];

const laterFailure = (): Map<string, FetchAnswer> => {
  const map = threePages();
  map.set(P1, fetched(DAY_2_PAGE_1));
  map.set(P2, fetchFailure('timeout'));
  return map;
};

const repeatedKey = (): Map<string, FetchAnswer> => {
  const map = threePages();
  map.set(P2, fetched(page([E101, E201, E150], P3)));
  return map;
};

const SCENARIOS: ReadonlyArray<Scenario> = [
  ['three pages on a first run', threePages, false],
  ['three pages after a full day', threePages, true],
  ['a later page that fails', laterFailure, true],
  ['a repeated key', repeatedKey, false],
];

describe('criterion 10: the same inputs and clock give byte-identical files (C13)', () => {
  for (const [label, answers, withState] of SCENARIOS) {
    it.effect(`${label}: two separate runs write the same files in the same order`, () => {
      return Effect.gen(function* () {
        const files = withState ? yield* afterDay1() : configFiles();
        const one = setup(files, answers());
        const two = setup(files, answers());
        const at = DAY_2 + 7 * MINUTE;
        const a = yield* runAt(one, at);
        const b = yield* runAt(two, at);
        expect(b).toEqual(a);
        expect(two.store.writes).toEqual(one.store.writes);
        expect(two.store.files).toEqual(one.store.files);
        expect(two.fetcher.requests).toEqual(one.fetcher.requests);
        expect(two.sink.lines).toEqual(one.sink.lines);
      });
    });

    it.effect(`${label}: the first and last millisecond of a tick give the same files`, () => {
      return Effect.gen(function* () {
        const files = withState ? yield* afterDay1() : configFiles();
        const early = setup(files, answers());
        const late = setup(files, answers());
        yield* runAt(early, DAY_2);
        yield* runAt(late, DAY_2 + 30 * MINUTE - 1);
        expect(late.store.files).toEqual(early.store.files);
        expect(late.fetcher.requests).toEqual(early.fetcher.requests);
      });
    });
  }
});
