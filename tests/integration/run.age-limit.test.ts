// Criteria 2 to 8 of docs/decisions/0016 (C02, C08, C09, C13, C16, C18): an age limit for a
// source's items, in the collection run.
//
// On a source with `max_age_days`, an entry is too old when its publication instant is known and
// lies more than max_age_days x 24 h before the run's start, read from the injected Clock. An
// entry exactly that old is kept, an entry dated after the start is kept, and an entry with no
// date or a date that cannot be read is kept (rules 2 and 3). A too-old entry is discarded before
// the subject match: no record, not on the dashboard or in the digest, not in `matched`; it is
// counted in `items` and in `tooOld` (rule 4). A stored record is never touched by the limit
// (rule 5). An answer whose entries are all too old is an ordinary ok answer (rule 6). A check
// that refuses the whole answer still sees every entry (rule 7). `tooOld` and `too_old` appear
// only when above zero, summed over the run (rule 8). The limit is the same for every adapter
// (criterion 8).
//
// "Cannot be read" is read as the evidence record reads a date (docs/decisions/0004, criterion
// 5): a date without a time, a time without an offset, an unreal day and free text are unknown.
//
// Clock as in run.json-api.test.ts: DAY_1 is 2026-03-14T20:00:00Z, which is 2026-03-15 06:00 in
// the configured zone Etc/GMT-10; DAY_2 is one day later. With a 30-day limit at DAY_1 the edge
// is 2026-02-12T20:00:00.000Z. Every name, place and host is invented; hosts are under .example.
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
  fetched,
  linesOf,
  memoryStore,
  testCredentials,
  testFetcher,
  type FetchAnswer,
} from '../support/run-layers.js';

interface RunSummaryShape {
  readonly sources: number;
  readonly failed: number;
  readonly items: number;
  readonly matched: number;
  readonly stored: number;
  readonly tooOld?: number;
}

type JsonObject = Record<string, unknown>;

const read = (path: string): string =>
  readFileSync(new URL(`../fixtures/${path}`, import.meta.url), 'utf8');

const canonicalText = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

const listOf = (value: unknown): ReadonlyArray<unknown> => (Array.isArray(value) ? value : []);

const textOf = (value: unknown): string => (typeof value === 'string' ? value : '?');

const MINUTE = 60_000;
const DAY = 86_400_000;
const DAY_1 = Date.UTC(2026, 2, 14, 20, 0, 0, 0);
const DAY_2 = DAY_1 + DAY;
const DAY_1_TICK = '2026-03-14T20:00:00.000Z';
const DAY_2_TICK = '2026-03-15T20:00:00.000Z';

const SOURCES = 'config/sources.json';
const SUBJECT = 'config/subject.json';
const EVIDENCE = 'state/evidence.json';
const HEALTH = 'state/health.json';
const MARKERS = 'state/markers.json';
const README = 'README.md';
const DIGEST_1 = 'digest/2026-03-15.md';

// ---------------------------------------------------------------------------------------
// Entries. The same table is served as an Atom feed and as a JSON listing.
// ---------------------------------------------------------------------------------------

interface Entry {
  readonly n: string;
  readonly title: string;
  readonly text: string;
  /** The date as written by the source, or null for an entry that carries none. */
  readonly date: string | null;
}

const keyOf = (n: string): string => `tag:notes.wrenhollow.example,2026:${n}`;
const linkOf = (n: string): string => `https://notes.wrenhollow.example/2026/${n}`;

const entry = (n: string, date: string | null, title: string, text: string): Entry => ({
  n,
  title,
  text,
  date,
});

/** The run at DAY_1 with a 30-day limit: what each entry is, and what becomes of it. */
const A01 = entry('a01', '2026-03-10T09:00:00Z', 'Mara Quill opens the tide gauge', 'By the quay.');
const A02 = entry('a02', '2026-01-05T09:00:00Z', 'Mara Quill at the frost fair', 'Stalls out.');
// Exactly 30 x 24 h before the start: kept.
const A03 = entry('a03', '2026-02-12T20:00:00.000Z', 'Mara Quill plants the orchard', 'Pears.');
// One millisecond older: too old.
const A04 = entry('a04', '2026-02-12T19:59:59.999Z', 'Mara Quill opens the kiln museum', 'Pots.');
// The edge written with an offset (seconds only): kept; one second older: too old.
const A05 = entry('a05', '2026-02-13T06:00:00+10:00', 'Mara Quill rings the harbour bell', 'Six.');
const A06 = entry('a06', '2026-02-13T05:59:59+10:00', 'Mara Quill walks the sea wall', 'Charity.');
// After the start: kept.
const A07 = entry('a07', '2026-04-02T10:00:00Z', 'Mara Quill to start the spring race', 'Mill.');
// No date: kept.
const A08 = entry('a08', null, 'Mara Quill visits the rope walk', 'Ropes made by hand.');
// Dates that cannot be read (all far older than the limit if they were misread): kept.
const A09 = entry('a09', 'sometime last winter', 'Mara Quill and the choir', 'Carols.');
const A10 = entry('a10', '2025-02-30T10:00:00Z', 'Mara Quill unveils the sundial', 'A gift.');
const A11 = entry('a11', '2019-06-01T10:00:00', 'Mara Quill and the bell ringers', 'Tuesdays.');
const A12 = entry('a12', '2019-06-01', 'Mara Quill at the lantern workshop', 'Willow.');
// Too old and not about the subject: counted in tooOld, not in matched.
const A13 = entry('a13', '2025-12-01T00:00:00Z', 'Hedge trimming on Copse Lane', 'From eight.');
// Recent and not about the subject: neither.
const A14 = entry('a14', '2026-03-12T00:00:00Z', 'Bus stop moved to Kiln Street', 'From Monday.');

const ENTRIES: ReadonlyArray<Entry> = [
  A01,
  A02,
  A03,
  A04,
  A05,
  A06,
  A07,
  A08,
  A09,
  A10,
  A11,
  A12,
  A13,
  A14,
];

const keysFor = (entries: ReadonlyArray<Entry>): ReadonlyArray<string> =>
  entries.map((e) => keyOf(e.n)).sort();

/** The keys stored with a 30-day limit at DAY_1, sorted. */
const KEPT_30 = keysFor([A01, A03, A05, A07, A08, A09, A10, A11, A12]);
/** The keys stored without a limit, sorted. */
const KEPT_ALL = keysFor([A01, A02, A03, A04, A05, A06, A07, A08, A09, A10, A11, A12]);
/** Text of the four too-old entries, which must be written nowhere. */
const DROPPED_TEXT: ReadonlyArray<string> = [
  'frost fair',
  'kiln museum',
  'sea wall',
  'Hedge trimming',
  'Copse Lane',
  keyOf('a02'),
  keyOf('a04'),
  keyOf('a06'),
  keyOf('a13'),
  linkOf('a02'),
  linkOf('a04'),
  linkOf('a06'),
  linkOf('a13'),
];

const atomBody = (entries: ReadonlyArray<Entry>): string =>
  [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<feed xmlns="http://www.w3.org/2005/Atom">',
    '<title>Wrenhollow Notes</title>',
    '<id>tag:notes.wrenhollow.example,2026:feed</id>',
    '<updated>2026-03-14T00:00:00Z</updated>',
    ...entries.map((e) =>
      [
        '<entry>',
        `<id>${keyOf(e.n)}</id>`,
        `<link rel="alternate" href="${linkOf(e.n)}"/>`,
        `<title>${e.title}</title>`,
        ...(e.date === null ? [] : [`<updated>${e.date}</updated>`]),
        `<summary>${e.text}</summary>`,
        '</entry>',
      ].join('\n'),
    ),
    '</feed>',
    '',
  ].join('\n');

const jsonBody = (entries: ReadonlyArray<Entry>, extra: JsonObject = {}): string =>
  JSON.stringify({
    entries: entries.map((e) => ({
      id: keyOf(e.n),
      link: linkOf(e.n),
      title: e.title,
      text: e.text,
      ...(e.date === null ? {} : { published: e.date }),
    })),
    total: entries.length,
    ...extra,
  });

/** An RSS item for the boundary tables: RFC 822 dates carry whole seconds only. */
const rssBody = (entries: ReadonlyArray<Entry>): string =>
  [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0"><channel><title>Wrenhollow Notes</title>',
    ...entries.map((e) =>
      [
        '<item>',
        `<title>${e.title}</title>`,
        `<link>${linkOf(e.n)}</link>`,
        `<guid isPermaLink="false">${keyOf(e.n)}</guid>`,
        ...(e.date === null ? [] : [`<pubDate>${e.date}</pubDate>`]),
        `<description>${e.text}</description>`,
        '</item>',
      ].join('\n'),
    ),
    '</channel></rss>',
    '',
  ].join('\n');

// The RSS fixture of tests/fixtures/age-limit: nine items, seconds only.
const GAZETTE_BODY = read('age-limit/gazette.rss.xml.txt');
const gazetteKey = (n: string): string => `tag:gazette.wrenhollow.example,2026:${n}`;
const GAZETTE_KEPT_30 = ['r01', 'r03', 'r05', 'r06', 'r07'].map(gazetteKey).sort();
const GAZETTE_KEPT_ALL = ['r01', 'r02', 'r03', 'r04', 'r05', 'r06', 'r07'].map(gazetteKey).sort();
const GAZETTE_DROPPED_TEXT: ReadonlyArray<string> = [
  'winter fair',
  'lifeboat crew',
  'Gorse clearing',
  'Beacon Hill',
  gazetteKey('r02'),
  gazetteKey('r04'),
  gazetteKey('r08'),
];

// ---------------------------------------------------------------------------------------
// Sources.
// ---------------------------------------------------------------------------------------

const ATOM_URL = 'https://notes.wrenhollow.example/feed.atom';
const JSON_URL = 'https://notes.wrenhollow.example/api/entries?per_page=50';
const RSS_URL = 'https://gazette.wrenhollow.example/rss.xml';
const PAGE_URL = 'https://club.varrowick.example/events/';

const MAPPING = {
  items: 'entries',
  key: 'id',
  url: 'link',
  title: 'title',
  text: 'text',
  published_at: 'published',
  published_at_is_utc: false,
};

const PAGE_MAPPING = {
  container: 'main .event-list',
  item: 'article.event',
  title: 'h3',
  link: 'a.more',
};

type Adapter = 'feed' | 'json-api' | 'page';

const sourceOf = (
  id: string,
  adapter: Adapter,
  url: string,
  limit: number | null,
  extra: JsonObject = {},
): JsonObject => ({
  id,
  status: 'active',
  adapter,
  url,
  cadence_minutes: 30,
  authority: 'major_news',
  role_titles_apply: false,
  ...(adapter === 'json-api' ? { json: MAPPING } : {}),
  ...(adapter === 'page' ? { page: PAGE_MAPPING } : {}),
  ...(limit === null ? {} : { max_age_days: limit }),
  ...extra,
});

const configText = (sources: ReadonlyArray<unknown>): string =>
  canonicalText({ tick_minutes: 30, time_zone: 'Etc/GMT-10', sources });

// ---------------------------------------------------------------------------------------
// Harness.
// ---------------------------------------------------------------------------------------

function setup(
  sources: ReadonlyArray<unknown>,
  answers: ReadonlyArray<readonly [string, FetchAnswer]>,
  initial: ReadonlyArray<readonly [string, string]> = [],
) {
  const fetcher = testFetcher(new Map<string, FetchAnswer>(answers));
  const store = memoryStore([
    [SOURCES, configText(sources)],
    [SUBJECT, read('run/config/subject.json')],
    ...initial,
  ]);
  const sink = collectingSink();
  const layer = Layer.mergeAll(fetcher.layer, store.layer, sink.layer);
  return { fetcher, store, sink, layer };
}
type Env = ReturnType<typeof setup>;

const runOver = (at: number, layer: Env['layer']): Effect.Effect<RunSummaryShape, unknown> =>
  Effect.gen(function* () {
    yield* TestClock.setTime(at);
    return yield* Effect.provide(run, layer);
  });

const runAt = (env: Env, at: number): Effect.Effect<RunSummaryShape, unknown> =>
  runOver(at, env.layer);

const fileObject = (env: Env, path: string): JsonObject => {
  const text = env.store.files.get(path);
  if (text === undefined) return {};
  const value: unknown = JSON.parse(text);
  if (!isRecord(value)) throw new Error(`${path} is not a JSON object`);
  return value;
};

/** The stored evidence records of one source, sorted by item key. */
const recordsOf = (env: Env, source: string): ReadonlyArray<JsonObject> => {
  const all = listOf(fileObject(env, EVIDENCE)['evidence']).filter(isRecord);
  const mine = all.filter((record) => record['source'] === source);
  return [...mine].sort((a, b) => textOf(a['item_key']).localeCompare(textOf(b['item_key'])));
};

const keysOf = (env: Env, source: string): ReadonlyArray<string> =>
  recordsOf(env, source).map((record) => textOf(record['item_key']));

const recordWithKey = (env: Env, source: string, key: string): JsonObject | undefined =>
  recordsOf(env, source).find((record) => record['item_key'] === key);

const entryOf = (env: Env, source: string): unknown =>
  listOf(fileObject(env, MARKERS)['sources']).find(
    (row) => isRecord(row) && row['source'] === source,
  );

const healthRowOf = (env: Env, source: string): unknown =>
  listOf(fileObject(env, HEALTH)['sources']).find(
    (row) => isRecord(row) && row['source'] === source,
  );

/** Each source_failed line as 'source adapter error_class'. */
const failuresOf = (lines: ReadonlyArray<string>): ReadonlyArray<string> =>
  linesOf(lines, 'source_failed').map((line) =>
    [line['source'], line['adapter'], line['error_class']].map(textOf).join(' '),
  );

/** The one run_finished line among `lines`. */
const finishedLine = (lines: ReadonlyArray<string>): Readonly<Record<string, unknown>> => {
  const found = linesOf(lines, 'run_finished');
  expect(found).toHaveLength(1);
  return found[0] ?? {};
};

/** Every text written to the store other than the configuration, as one string. */
const writtenText = (env: Env): string =>
  env.store.writes
    .filter((write) => !write.path.startsWith('config/'))
    .map((write) => write.text)
    .join('\n');

const counts = (
  sources: number,
  failed: number,
  items: number,
  matched: number,
  stored: number,
): RunSummaryShape => ({ sources, failed, items, matched, stored });

/** The summary with tooOld, the keys pinned exactly (toEqual would let an undefined pass). */
const expectSummary = (
  summary: RunSummaryShape,
  expected: RunSummaryShape,
  tooOld: number | null,
): void => {
  const keys = ['failed', 'items', 'matched', 'sources', 'stored'];
  if (tooOld === null) {
    expect(Object.keys(summary).sort()).toEqual(keys);
    expect(summary).toEqual(expected);
  } else {
    expect(Object.keys(summary).sort()).toEqual([...keys, 'tooOld']);
    expect(summary).toEqual({ ...expected, tooOld });
  }
};

/** The run_finished line of `lines` carries `too_old` equal to tooOld, or no such key at all. */
const expectFinished = (
  lines: ReadonlyArray<string>,
  expected: RunSummaryShape,
  tooOld: number | null,
): void => {
  const line = finishedLine(lines);
  expect(line).toMatchObject({ ...expected });
  if (tooOld === null) expect(Object.keys(line)).not.toContain('too_old');
  else expect(line['too_old']).toBe(tooOld);
};

/** Text from the configuration and the entries that must never reach a log line, lower case. */
const NEEDLES: ReadonlyArray<string> = [
  'wrenhollow',
  'varrowick',
  'quill',
  'tag:',
  '.example',
  'a01',
  'a02',
  'r02',
  '2026-',
  '2025-',
  '2019-',
  '2016-',
  ' gmt',
  'max_age',
  'maxage',
  'frost',
  'hedge',
  'gorse',
  'sometime',
];

const expectSafeLog = (lines: ReadonlyArray<string>): void => {
  expect(lines.length).toBeGreaterThan(0);
  for (const line of lines) {
    expect(allowListViolation(line), line).toBeNull();
    const lower = line.toLowerCase();
    for (const needle of NEEDLES) expect(lower.includes(needle), `log: ${needle}`).toBe(false);
  }
};

const expectNoneWritten = (env: Env, texts: ReadonlyArray<string>): void => {
  const written = writtenText(env);
  expect(written.length).toBeGreaterThan(0);
  for (const text of texts) expect(written.includes(text), text).toBe(false);
};

// ---------------------------------------------------------------------------------------
// The edges used below: hand-written, and checked against the arithmetic once.
// ---------------------------------------------------------------------------------------

/** [limit, the edge limit x 24 h before DAY_1, 1 ms older, the RFC 822 edge, 1 s older]. */
const EDGES: ReadonlyArray<readonly [number, string, string, string, string]> = [
  [
    1,
    '2026-03-13T20:00:00.000Z',
    '2026-03-13T19:59:59.999Z',
    'Fri, 13 Mar 2026 20:00:00 GMT',
    'Fri, 13 Mar 2026 19:59:59 GMT',
  ],
  [
    30,
    '2026-02-12T20:00:00.000Z',
    '2026-02-12T19:59:59.999Z',
    'Thu, 12 Feb 2026 20:00:00 GMT',
    'Thu, 12 Feb 2026 19:59:59 GMT',
  ],
  [
    3650,
    '2016-03-16T20:00:00.000Z',
    '2016-03-16T19:59:59.999Z',
    'Wed, 16 Mar 2016 20:00:00 GMT',
    'Wed, 16 Mar 2016 19:59:59 GMT',
  ],
];

describe('the hand-written edges', () => {
  it('are exactly limit x 24 h before DAY_1, and one millisecond or second older', () => {
    for (const [limit, edge, older, rfcEdge, rfcOlder] of EDGES) {
      const at = DAY_1 - limit * DAY;
      expect(new Date(at).toISOString(), String(limit)).toBe(edge);
      expect(new Date(at - 1).toISOString(), String(limit)).toBe(older);
      expect(new Date(at).toUTCString(), String(limit)).toBe(rfcEdge);
      expect(new Date(at - 1000).toUTCString(), String(limit)).toBe(rfcOlder);
    }
    expect(Date.parse(A03.date ?? '')).toBe(DAY_1 - 30 * DAY);
    expect(Date.parse(A04.date ?? '')).toBe(DAY_1 - 30 * DAY - 1);
    expect(Date.parse(A05.date ?? '')).toBe(DAY_1 - 30 * DAY);
    expect(Date.parse(A06.date ?? '')).toBe(DAY_1 - 30 * DAY - 1000);
  });
});

// ---------------------------------------------------------------------------------------
// Criterion 2: what is kept and what is dropped.
// ---------------------------------------------------------------------------------------

type Served = 'atom' | 'json';
const SERVED: ReadonlyArray<Served> = ['atom', 'json'];

/** One source of the configuration, answered at `url` with `body`. */
const single = (source: JsonObject, url: string, body: string): Env =>
  setup([source], [[url, fetched(body)]]);

/** One source serving `entries` as an Atom feed or a JSON listing, with or without a limit. */
function servedSetup(served: Served, entries: ReadonlyArray<Entry>, limit: number | null): Env {
  if (served === 'atom') {
    return single(sourceOf('src-wren', 'feed', ATOM_URL, limit), ATOM_URL, atomBody(entries));
  }
  return single(sourceOf('src-wren', 'json-api', JSON_URL, limit), JSON_URL, jsonBody(entries));
}

for (const served of SERVED) {
  describe(`criterion 2, ${served}: a 30-day limit with the Clock fixed`, () => {
    it.effect('stores the entries inside, at the edge, in the future and without a date', () => {
      const env = servedSetup(served, ENTRIES, 30);
      return Effect.gen(function* () {
        const summary = yield* runAt(env, DAY_1);
        // 14 parsed; 4 too old (a02, a04, a06, a13); 9 of the other 10 mention the subject.
        expectSummary(summary, counts(1, 0, 14, 9, 9), 4);
        expect(keysOf(env, 'src-wren')).toEqual(KEPT_30);
        expect(failuresOf(env.sink.lines)).toEqual([]);
        expectFinished(env.sink.lines, counts(1, 0, 14, 9, 9), 4);
        expectSafeLog(env.sink.lines);
      });
    });

    it.effect('the kept records carry their dates as the record reads them', () => {
      const env = servedSetup(served, ENTRIES, 30);
      return Effect.gen(function* () {
        yield* runAt(env, DAY_1);
        const publishedOf = (e: Entry): unknown =>
          recordWithKey(env, 'src-wren', keyOf(e.n))?.['published_at'];
        expect(publishedOf(A01)).toBe('2026-03-10T09:00:00.000Z');
        expect(publishedOf(A03)).toBe('2026-02-12T20:00:00.000Z');
        expect(publishedOf(A05)).toBe('2026-02-12T20:00:00.000Z');
        expect(publishedOf(A07)).toBe('2026-04-02T10:00:00.000Z');
        // Unknown stays unknown (C02): kept, and stored without a date.
        for (const e of [A08, A09, A10, A11, A12]) {
          expect(recordWithKey(env, 'src-wren', keyOf(e.n)), e.n).toBeDefined();
          expect(publishedOf(e), e.n).toBeNull();
        }
      });
    });

    it.effect('a too-old entry is written nowhere: evidence, dashboard and digest', () => {
      const env = servedSetup(served, ENTRIES, 30);
      return Effect.gen(function* () {
        yield* runAt(env, DAY_1);
        expect(env.store.files.has(README)).toBe(true);
        expect(env.store.files.has(DIGEST_1)).toBe(true);
        expectNoneWritten(env, DROPPED_TEXT);
        for (const path of [EVIDENCE, README, DIGEST_1]) {
          const text = env.store.files.get(path) ?? '';
          for (const dropped of DROPPED_TEXT) expect(text.includes(dropped), path).toBe(false);
        }
      });
    });

    it.effect('a too-old entry that does not mention the subject is counted in tooOld', () => {
      const env = servedSetup(served, [A13, A14], 30);
      return Effect.gen(function* () {
        const summary = yield* runAt(env, DAY_1);
        expectSummary(summary, counts(1, 0, 2, 0, 0), 1);
        expectFinished(env.sink.lines, counts(1, 0, 2, 0, 0), 1);
        expect(recordsOf(env, 'src-wren')).toEqual([]);
      });
    });
  });

  // -------------------------------------------------------------------------------------
  // Criterion 3: the same answer from a source without the key.
  // -------------------------------------------------------------------------------------

  describe(`criterion 3, ${served}: without max_age_days nothing changes`, () => {
    it.effect('every matching entry is stored; no tooOld, no too_old', () => {
      const env = servedSetup(served, ENTRIES, null);
      return Effect.gen(function* () {
        const summary = yield* runAt(env, DAY_1);
        expectSummary(summary, counts(1, 0, 14, 12, 12), null);
        expect(keysOf(env, 'src-wren')).toEqual(KEPT_ALL);
        expectFinished(env.sink.lines, counts(1, 0, 14, 12, 12), null);
        expectSafeLog(env.sink.lines);
      });
    });

    it.effect('a limit that drops nothing leaves the summary and the line as before', () => {
      const recent = [A01, A07, A08, A14];
      const limited = servedSetup(served, recent, 30);
      const plain = servedSetup(served, recent, null);
      return Effect.gen(function* () {
        const a = yield* runAt(limited, DAY_1);
        const b = yield* runAt(plain, DAY_1);
        expectSummary(a, counts(1, 0, 4, 3, 3), null);
        expect(a).toStrictEqual(b);
        expect(limited.sink.lines).toEqual(plain.sink.lines);
        expectFinished(limited.sink.lines, counts(1, 0, 4, 3, 3), null);
        for (const path of [EVIDENCE, HEALTH, MARKERS, README, DIGEST_1]) {
          expect(limited.store.files.get(path), path).toBe(plain.store.files.get(path));
        }
      });
    });
  });
}

describe('criterion 2, RSS: dates with whole seconds', () => {
  it.effect('the fixture with a 30-day limit: the edge kept, one second older dropped', () => {
    const env = single(sourceOf('src-gazette', 'feed', RSS_URL, 30), RSS_URL, GAZETTE_BODY);
    const publishedOf = (n: string): unknown =>
      recordWithKey(env, 'src-gazette', gazetteKey(n))?.['published_at'];
    return Effect.gen(function* () {
      const summary = yield* runAt(env, DAY_1);
      // 9 items; r02, r04 and r08 too old; r01, r03, r05, r06 and r07 mention the subject.
      expectSummary(summary, counts(1, 0, 9, 5, 5), 3);
      expect(keysOf(env, 'src-gazette')).toEqual(GAZETTE_KEPT_30);
      expect(publishedOf('r03')).toBe('2026-02-12T20:00:00.000Z');
      expect(publishedOf('r06')).toBeNull();
      expect(publishedOf('r07')).toBeNull();
      expectNoneWritten(env, GAZETTE_DROPPED_TEXT);
      expectFinished(env.sink.lines, counts(1, 0, 9, 5, 5), 3);
      expectSafeLog(env.sink.lines);
    });
  });

  it.effect('the fixture without a limit stores all seven matching items', () => {
    const env = single(sourceOf('src-gazette', 'feed', RSS_URL, null), RSS_URL, GAZETTE_BODY);
    return Effect.gen(function* () {
      const summary = yield* runAt(env, DAY_1);
      expectSummary(summary, counts(1, 0, 9, 7, 7), null);
      expect(keysOf(env, 'src-gazette')).toEqual(GAZETTE_KEPT_ALL);
      expectFinished(env.sink.lines, counts(1, 0, 9, 7, 7), null);
    });
  });
});

// ---------------------------------------------------------------------------------------
// Rule 2 at limits of 1, 30 and 3650 days.
// ---------------------------------------------------------------------------------------

/** [name, adapter, address, body, items parsed, keys kept]. */
type EdgeCase = readonly [string, Adapter, string, string, number, ReadonlyArray<string>];

describe('rule 2: the edge at limits of 1, 30 and 3650 days', () => {
  for (const [limit, edge, older, rfcEdge, rfcOlder] of EDGES) {
    const inside = new Date(DAY_1 - limit * DAY + 1).toISOString();
    const far = '2001-01-01T00:00:00Z';
    const future = new Date(DAY_1 + 1).toISOString();
    const iso: ReadonlyArray<Entry> = [
      entry('e01', edge, 'Mara Quill at the edge', 'Exactly the limit.'),
      entry('e02', older, 'Mara Quill just past the edge', 'One millisecond older.'),
      entry('e03', inside, 'Mara Quill just inside', 'One millisecond younger.'),
      entry('e04', far, 'Mara Quill long ago', 'Far older.'),
      entry('e05', future, 'Mara Quill a moment later', 'After the start.'),
      entry('e06', null, 'Mara Quill undated', 'No date.'),
    ];
    const rfc: ReadonlyArray<Entry> = [
      entry('e01', rfcEdge, 'Mara Quill at the edge', 'Exactly the limit.'),
      entry('e02', rfcOlder, 'Mara Quill just past the edge', 'One second older.'),
      entry('e04', 'Mon, 01 Jan 2001 00:00:00 GMT', 'Mara Quill long ago', 'Far older.'),
      entry('e05', 'Sat, 14 Mar 2026 20:00:01 GMT', 'Mara Quill a moment later', 'After.'),
      entry('e06', null, 'Mara Quill undated', 'No date.'),
    ];
    const isoKept = ['e01', 'e03', 'e05', 'e06'].map(keyOf).sort();
    const rfcKept = ['e01', 'e05', 'e06'].map(keyOf).sort();

    const cases: ReadonlyArray<EdgeCase> = [
      ['an Atom feed', 'feed', ATOM_URL, atomBody(iso), iso.length, isoKept],
      ['a JSON listing', 'json-api', JSON_URL, jsonBody(iso), iso.length, isoKept],
      ['an RSS feed', 'feed', RSS_URL, rssBody(rfc), rfc.length, rfcKept],
    ];
    for (const [name, adapter, url, body, items, kept] of cases) {
      it.effect(`${String(limit)} days, ${name}: the edge kept, older dropped`, () => {
        const env = single(sourceOf('src-wren', adapter, url, limit), url, body);
        return Effect.gen(function* () {
          const summary = yield* runAt(env, DAY_1);
          const dropped = items - kept.length;
          expectSummary(summary, counts(1, 0, items, kept.length, kept.length), dropped);
          expect(keysOf(env, 'src-wren')).toEqual(kept);
          expectFinished(env.sink.lines, counts(1, 0, items, kept.length, kept.length), dropped);
        });
      });
    }
  }

  it.effect('the start is read from the Clock: one millisecond later drops the edge', () => {
    const body = jsonBody([entry('e01', '2026-02-12T20:00:00.000Z', 'Mara Quill edge', 'Edge.')]);
    const first = single(sourceOf('src-wren', 'json-api', JSON_URL, 30), JSON_URL, body);
    const second = single(sourceOf('src-wren', 'json-api', JSON_URL, 30), JSON_URL, body);
    return Effect.gen(function* () {
      expectSummary(yield* runAt(first, DAY_1), counts(1, 0, 1, 1, 1), null);
      expectSummary(yield* runAt(second, DAY_1 + 1), counts(1, 0, 1, 0, 0), 1);
      expect(recordsOf(second, 'src-wren')).toEqual([]);
    });
  });
});

// ---------------------------------------------------------------------------------------
// Rule 5 and criterion 4: a stored record stays as it is.
// ---------------------------------------------------------------------------------------

describe('criterion 4: a stored record is byte-identical after its entry is too old', () => {
  const EDITED_A01 = entry(
    'a01',
    A01.date,
    'Mara Quill opens the rebuilt tide gauge',
    'By the quay, with a new dial.',
  );
  const LATER = DAY_1 + 40 * DAY;

  for (const served of SERVED) {
    it.effect(`${served}: forty days later, the entry edited, the evidence unchanged`, () => {
      const env = servedSetup(served, [A01], 30);
      const url = served === 'atom' ? ATOM_URL : JSON_URL;
      const body = served === 'atom' ? atomBody([EDITED_A01]) : jsonBody([EDITED_A01]);
      return Effect.gen(function* () {
        yield* runAt(env, DAY_1);
        const evidence = env.store.files.get(EVIDENCE);
        const record = recordWithKey(env, 'src-wren', keyOf('a01'));
        expect(record).toMatchObject({ title: 'Mara Quill opens the tide gauge' });
        env.fetcher.answers.set(url, fetched(body));
        const evidenceWrites = env.store.writes.filter((w) => w.path === EVIDENCE).length;

        const summary = yield* runAt(env, LATER);
        expectSummary(summary, counts(1, 0, 1, 0, 0), 1);
        expect(env.store.files.get(EVIDENCE)).toBe(evidence);
        expect(env.store.writes.filter((w) => w.path === EVIDENCE)).toHaveLength(evidenceWrites);
        expect(recordWithKey(env, 'src-wren', keyOf('a01'))).toEqual(record);
        expect(writtenText(env).includes('rebuilt tide gauge')).toBe(false);
      });
    });

    it.effect(`${served}: control, without a limit the same edit changes the record`, () => {
      const env = servedSetup(served, [A01], null);
      const url = served === 'atom' ? ATOM_URL : JSON_URL;
      const body = served === 'atom' ? atomBody([EDITED_A01]) : jsonBody([EDITED_A01]);
      return Effect.gen(function* () {
        yield* runAt(env, DAY_1);
        const before = recordWithKey(env, 'src-wren', keyOf('a01'));
        env.fetcher.answers.set(url, fetched(body));
        const summary = yield* runAt(env, LATER);
        expectSummary(summary, counts(1, 0, 1, 1, 1), null);
        const after = recordWithKey(env, 'src-wren', keyOf('a01'));
        expect(after?.['content_hash']).not.toBe(before?.['content_hash']);
        expect(after?.['title']).toBe('Mara Quill opens the rebuilt tide gauge');
      });
    });

    it.effect(`${served}: a limit added later leaves the earlier record as it is`, () => {
      const env = servedSetup(served, [A01, A07], null);
      const url = served === 'atom' ? ATOM_URL : JSON_URL;
      const adapter: Adapter = served === 'atom' ? 'feed' : 'json-api';
      const body = served === 'atom' ? atomBody([EDITED_A01, A07]) : jsonBody([EDITED_A01, A07]);
      return Effect.gen(function* () {
        yield* runAt(env, DAY_1);
        const evidence = env.store.files.get(EVIDENCE);
        expect(keysOf(env, 'src-wren')).toEqual([keyOf('a01'), keyOf('a07')].sort());
        // A one-day limit: a01 (2026-03-10) is too old at DAY_2; a07 is in the future.
        env.store.files.set(SOURCES, configText([sourceOf('src-wren', adapter, url, 1)]));
        env.fetcher.answers.set(url, fetched(body));
        const summary = yield* runAt(env, DAY_2);
        expectSummary(summary, counts(1, 0, 2, 1, 0), 1);
        expect(env.store.files.get(EVIDENCE)).toBe(evidence);
      });
    });
  }
});

// ---------------------------------------------------------------------------------------
// Rule 6 and criterion 5: all entries too old is an ok answer.
// ---------------------------------------------------------------------------------------

describe('criterion 5: a source whose entries are all too old ends ok', () => {
  const OLD_ONLY: ReadonlyArray<Entry> = [A02, A04, A13];
  const LAST_MODIFIED = 'Sun, 15 Mar 2026 10:00:00 GMT';

  for (const served of SERVED) {
    const url = served === 'atom' ? ATOM_URL : JSON_URL;
    const adapter = served === 'atom' ? 'feed' : 'json-api';
    const oldBody = served === 'atom' ? atomBody(OLD_ONLY) : jsonBody(OLD_ONLY);

    it.effect(`${served}: after an ok run: check moved, validators stored, health kept`, () => {
      const env = servedSetup(served, ENTRIES, 30);
      return Effect.gen(function* () {
        yield* runAt(env, DAY_1);
        const evidence = env.store.files.get(EVIDENCE);
        const health = env.store.files.get(HEALTH);
        expect(healthRowOf(env, 'src-wren')).toEqual({
          since: '2026-03-15',
          source: 'src-wren',
          state: 'ok',
        });
        env.fetcher.answers.set(url, fetched(oldBody, '"wren-2"', LAST_MODIFIED));
        const writesBefore = env.store.writes.length;
        const linesBefore = env.sink.lines.length;

        const summary = yield* runAt(env, DAY_2);
        expectSummary(summary, counts(1, 0, 3, 0, 0), 3);
        const lines = env.sink.lines.slice(linesBefore);
        expect(failuresOf(lines)).toEqual([]);
        expectFinished(lines, counts(1, 0, 3, 0, 0), 3);
        expect(entryOf(env, 'src-wren')).toEqual({
          checked: DAY_2_TICK,
          etag: '"wren-2"',
          last_modified: LAST_MODIFIED,
          source: 'src-wren',
        });
        expect(env.store.files.get(HEALTH)).toBe(health);
        expect(env.store.files.get(EVIDENCE)).toBe(evidence);
        const paths = env.store.writes.slice(writesBefore).map((write) => write.path);
        expect(paths).not.toContain(EVIDENCE);

        // The stored validators are sent with the next request.
        yield* runAt(env, DAY_2 + DAY);
        expect(env.fetcher.requests.at(-1)).toEqual({
          url,
          etag: '"wren-2"',
          lastModified: LAST_MODIFIED,
        });
      });
    });

    it.effect(`${served}: on a first run, ok with a markers entry and no record`, () => {
      const env = single(sourceOf('src-wren', adapter, url, 30), url, oldBody);
      env.fetcher.answers.set(url, fetched(oldBody, '"wren-1"', null));
      return Effect.gen(function* () {
        const summary = yield* runAt(env, DAY_1);
        expectSummary(summary, counts(1, 0, 3, 0, 0), 3);
        expect(failuresOf(env.sink.lines)).toEqual([]);
        expect(healthRowOf(env, 'src-wren')).toEqual({
          since: '2026-03-15',
          source: 'src-wren',
          state: 'ok',
        });
        expect(entryOf(env, 'src-wren')).toEqual({
          checked: DAY_1_TICK,
          etag: '"wren-1"',
          last_modified: null,
          source: 'src-wren',
        });
        expect(recordsOf(env, 'src-wren')).toEqual([]);
        expectNoneWritten(env, DROPPED_TEXT);
      });
    });

    it.effect(`${served}: the next run in the same slot does not fetch it again`, () => {
      const env = single(sourceOf('src-wren', adapter, url, 30), url, oldBody);
      return Effect.gen(function* () {
        yield* runAt(env, DAY_1);
        expect(env.fetcher.requests).toHaveLength(1);
        yield* runAt(env, DAY_1 + 10 * MINUTE);
        expect(env.fetcher.requests).toHaveLength(1);
      });
    });
  }
});

// ---------------------------------------------------------------------------------------
// Rule 7 and criterion 6: a credential's value inside a too-old entry.
// ---------------------------------------------------------------------------------------

describe('criterion 6: the value repeated only in a too-old entry is still malformed', () => {
  const TICKETS_URL = 'https://tickets.larkfield.example/api/v2/events?keyword=quill&size=20';
  const TICKETS_VAR = 'WRENHOLLOW_TICKETS_KEY';
  const TICKETS_PARAM = 'apikey';
  const VALUE = inventToken(1661, 40);

  const TICKETS = {
    id: 'src-tickets',
    status: 'active',
    adapter: 'json-api',
    url: TICKETS_URL,
    cadence_minutes: 60,
    authority: 'organizer_first_party',
    role_titles_apply: false,
    credential_env: TICKETS_VAR,
    credential_param: TICKETS_PARAM,
    max_age_days: 30,
    json: {
      items: 'results',
      key: 'id',
      url: 'link',
      title: 'name',
      text: 'info',
      published_at: 'published',
      published_at_is_utc: false,
    },
  };

  const ticket = (id: string, published: string, name: string, info: string): JsonObject => ({
    id,
    link: `https://tickets.larkfield.example/e/${id}`,
    name,
    info,
    published,
  });

  const RECENT = ticket('t-201', '2026-03-10T09:00:00Z', 'Mara Quill at the Corn Hall', 'Talk.');
  const OLD = ticket('t-202', '2025-11-01T09:00:00Z', 'Mara Quill at the autumn fair', 'Apples.');
  const OLD_OTHER = ticket('t-203', '2025-10-01T09:00:00Z', 'Brass on the green', 'Band.');

  const bodyOf = (items: ReadonlyArray<JsonObject>, extra: JsonObject = {}): string =>
    JSON.stringify({ results: items, total: items.length, ...extra });

  const keyedSetup = (body: string) => {
    const env = setup([TICKETS], [[TICKETS_URL, fetched(body)]]);
    const credentials = testCredentials(new Map([[TICKETS_VAR, VALUE]]));
    const layer = Layer.mergeAll(env.layer, Layer.succeed(Credentials, { get: credentials.get }));
    return { env, layer };
  };

  const expectValueNowhere = (env: Env, outputs: ReadonlyArray<unknown>): void => {
    const texts = [
      ...env.sink.lines,
      ...env.store.writes.flatMap((write) => [write.path, write.text]),
      ...outputs.flatMap((output) => renderingsOf(output)),
    ];
    for (const piece of [VALUE, VALUE.slice(0, 16), VALUE.slice(-16)]) {
      expect(texts.some((text) => text.includes(piece))).toBe(false);
    }
  };

  const bodies: ReadonlyArray<readonly [string, string]> = [
    [
      'the value in the text of a matching too-old entry',
      bodyOf([RECENT, { ...OLD, info: `Booking code ${VALUE}.` }]),
    ],
    [
      'the value in the title of a too-old entry that does not match',
      bodyOf([RECENT, { ...OLD_OTHER, name: `Brass ${VALUE}` }]),
    ],
    [
      'the value in a field of a too-old entry that is not mapped',
      bodyOf([RECENT, { ...OLD, echo: VALUE }]),
    ],
  ];

  for (const [name, body] of bodies) {
    it.effect(`${name}: malformed, nothing stored, a format change`, () => {
      const { env, layer } = keyedSetup(body);
      return Effect.gen(function* () {
        const summary = yield* runOver(DAY_1, layer);
        expect(summary.sources).toBe(1);
        expect(summary.failed).toBe(1);
        expect(summary.matched).toBe(0);
        expect(summary.stored).toBe(0);
        expect(failuresOf(env.sink.lines)).toEqual(['src-tickets json-api malformed']);
        expect(recordsOf(env, 'src-tickets')).toEqual([]);
        expect(entryOf(env, 'src-tickets')).toBeUndefined();
        expect(healthRowOf(env, 'src-tickets')).toEqual({
          since: '2026-03-15',
          source: 'src-tickets',
          state: 'format_changed',
        });
        const written = writtenText(env);
        for (const text of ['Corn Hall', 't-201', 'autumn fair', 't-202']) {
          expect(written.includes(text), text).toBe(false);
        }
        expectValueNowhere(env, [summary]);
        for (const line of env.sink.lines) expect(allowListViolation(line), line).toBeNull();
      });
    });
  }

  it.effect('control: the same answer without the value stores the recent entry', () => {
    const { env, layer } = keyedSetup(bodyOf([RECENT, OLD, OLD_OTHER]));
    return Effect.gen(function* () {
      const summary = yield* runOver(DAY_1, layer);
      expectSummary(summary, counts(1, 0, 3, 1, 1), 2);
      expect(keysOf(env, 'src-tickets')).toEqual(['t-201']);
      expect(failuresOf(env.sink.lines)).toEqual([]);
      expectValueNowhere(env, [summary]);
    });
  });
});

// ---------------------------------------------------------------------------------------
// Rule 8 and criterion 7: the count over the whole run, and the log.
// ---------------------------------------------------------------------------------------

describe('criterion 7: tooOld and too_old are summed over the run', () => {
  const sources = [
    sourceOf('src-wren', 'feed', ATOM_URL, 30),
    sourceOf('src-gazette', 'feed', RSS_URL, 30),
    sourceOf('src-wren-json', 'json-api', JSON_URL, null),
  ];
  const answers: ReadonlyArray<readonly [string, FetchAnswer]> = [
    [ATOM_URL, fetched(atomBody(ENTRIES))],
    [RSS_URL, fetched(GAZETTE_BODY)],
    [JSON_URL, fetched(jsonBody(ENTRIES))],
  ];

  it.effect('two limited sources and one without: the sum of the two', () => {
    const env = setup(sources, answers);
    return Effect.gen(function* () {
      const summary = yield* runAt(env, DAY_1);
      // Items 14 + 9 + 14; matched 9 + 5 + 12; too old 4 + 3 + 0.
      expectSummary(summary, counts(3, 0, 37, 26, 26), 7);
      expectFinished(env.sink.lines, counts(3, 0, 37, 26, 26), 7);
      expect(keysOf(env, 'src-wren')).toEqual(KEPT_30);
      expect(keysOf(env, 'src-gazette')).toEqual(GAZETTE_KEPT_30);
      expect(keysOf(env, 'src-wren-json')).toEqual(KEPT_ALL);
      expectSafeLog(env.sink.lines);
    });
  });

  it.effect('a failing source beside them changes failed, not the count', () => {
    const env = setup(
      [...sources, sourceOf('src-down', 'feed', 'https://down.wrenhollow.example/feed', 30)],
      answers,
    );
    return Effect.gen(function* () {
      const summary = yield* runAt(env, DAY_1);
      expectSummary(summary, counts(4, 1, 37, 26, 26), 7);
      expect(failuresOf(env.sink.lines)).toEqual(['src-down feed network']);
      expectFinished(env.sink.lines, counts(4, 1, 37, 26, 26), 7);
      expectSafeLog(env.sink.lines);
    });
  });

  it.effect('a later run that drops nothing has neither tooOld nor too_old', () => {
    const env = setup(sources, answers);
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      env.fetcher.answers.set(ATOM_URL, fetched(atomBody([A01, A07])));
      env.fetcher.answers.set(RSS_URL, fetched(rssBody([])));
      env.fetcher.answers.set(JSON_URL, fetched(jsonBody([A01])));
      const linesBefore = env.sink.lines.length;
      const summary = yield* runAt(env, DAY_2);
      expectSummary(summary, counts(3, 0, 3, 3, 0), null);
      expectFinished(env.sink.lines.slice(linesBefore), counts(3, 0, 3, 3, 0), null);
    });
  });

  it.effect('no line names an entry, a date or the limit', () => {
    const env = setup(sources, answers);
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      env.fetcher.answers.set(ATOM_URL, fetched(atomBody([A02, A04])));
      yield* runAt(env, DAY_2);
      expectSafeLog(env.sink.lines);
      for (const line of env.sink.lines) {
        const parsed: unknown = JSON.parse(line);
        const keys = isRecord(parsed) ? Object.keys(parsed) : [];
        expect(keys.length, line).toBeGreaterThan(0);
        const named = keys.filter((key) => key.includes('age') || key.includes('date'));
        expect(named, line).toEqual([]);
      }
    });
  });
});

// ---------------------------------------------------------------------------------------
// Criterion 8: one rule for every adapter.
// ---------------------------------------------------------------------------------------

describe('criterion 8: the same entries give the same result through every adapter', () => {
  it.effect('an Atom feed and a JSON listing: equal summaries, lines and evidence bytes', () => {
    const atom = servedSetup('atom', ENTRIES, 30);
    const json = servedSetup('json', ENTRIES, 30);
    return Effect.gen(function* () {
      const a = yield* runAt(atom, DAY_1);
      const b = yield* runAt(json, DAY_1);
      expect(a).toStrictEqual(b);
      expect(atom.sink.lines).toEqual(json.sink.lines);
      expect(atom.store.files.get(EVIDENCE)).toBe(json.store.files.get(EVIDENCE));
      expect(keysOf(atom, 'src-wren')).toEqual(KEPT_30);
    });
  });

  it.effect('an RSS feed and a JSON listing with the same instants: the same keys kept', () => {
    // The RSS fixture's dates, written as the JSON listing writes them.
    const listing: ReadonlyArray<Entry> = [
      entry('r01', '2026-03-13T08:00:00Z', 'Mara Quill opens the seed library', 'Seeds.'),
      entry('r02', '2026-01-05T09:00:00Z', 'Mara Quill at the winter fair', 'Chestnuts.'),
      entry('r03', '2026-02-12T20:00:00Z', 'Mara Quill names the new ferry', 'Heron.'),
      entry('r04', '2026-02-12T19:59:59Z', 'Mara Quill thanks the lifeboat crew', 'Tea.'),
      entry('r05', '2026-04-02T10:00:00Z', 'Mara Quill to judge the April regatta', 'Entries.'),
      entry('r06', null, 'Mara Quill visits the mill', 'The wheel.'),
      entry('r07', 'not long ago', 'Mara Quill reads at the library', 'Stories.'),
      entry('r08', '2025-12-01T07:30:00Z', 'Gorse clearing on Beacon Hill', 'Volunteers.'),
      entry('r09', '2026-03-11T12:00:00Z', 'Bus stop moved to Kiln Street', 'Monday.'),
    ];
    const rss = single(sourceOf('src-gazette', 'feed', RSS_URL, 30), RSS_URL, GAZETTE_BODY);
    const json = single(sourceOf('src-gazette', 'json-api', JSON_URL, 30), JSON_URL, '');
    json.fetcher.answers.set(JSON_URL, fetched(jsonBody(listing)));
    return Effect.gen(function* () {
      const a = yield* runAt(rss, DAY_1);
      const b = yield* runAt(json, DAY_1);
      expect(a).toStrictEqual(b);
      expect(keysOf(rss, 'src-gazette')).toEqual(GAZETTE_KEPT_30);
      expect(keysOf(json, 'src-gazette')).toEqual(['r01', 'r03', 'r05', 'r06', 'r07'].map(keyOf));
    });
  });

  it.effect('a page source with a limit keeps everything: its entries have no date', () => {
    const body = read('page/club-events.html.txt');
    const limited = single(sourceOf('src-club', 'page', PAGE_URL, 1), PAGE_URL, body);
    const plain = single(sourceOf('src-club', 'page', PAGE_URL, null), PAGE_URL, body);
    return Effect.gen(function* () {
      const a = yield* runAt(limited, DAY_1);
      const b = yield* runAt(plain, DAY_1);
      // As in run.page.test.ts: three entries, two mention the subject.
      expectSummary(a, counts(1, 0, 3, 2, 2), null);
      expect(a).toStrictEqual(b);
      expect(limited.sink.lines).toEqual(plain.sink.lines);
      for (const path of [EVIDENCE, HEALTH, MARKERS, README, DIGEST_1]) {
        expect(limited.store.files.get(path), path).toBe(plain.store.files.get(path));
      }
      // Ten years later, with a one-day limit, still nothing is too old.
      const later = yield* runAt(limited, DAY_1 + 3700 * DAY);
      expectSummary(later, counts(1, 0, 3, 2, 0), null);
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
      env.fetcher.answers.set(ATOM_URL, fetched(atomBody([A01, A02, A07, A13])));
      yield* runAt(env, DAY_2);
    });
  const build = () =>
    setup(
      [sourceOf('src-wren', 'feed', ATOM_URL, 30), sourceOf('src-gazette', 'feed', RSS_URL, 1)],
      [
        [ATOM_URL, fetched(atomBody(ENTRIES))],
        [RSS_URL, fetched(GAZETTE_BODY)],
      ],
    );

  it.effect('the same inputs and Clock give the same files, writes and lines', () => {
    const first = build();
    const second = build();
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
    });
  });

  it.effect('a run over the state it left, in the same slot, writes nothing', () => {
    const env = build();
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      const files = new Map(env.store.files);
      const writes = env.store.writes.length;
      yield* runAt(env, DAY_1);
      expect(env.store.writes.length).toBe(writes);
      expect(env.store.files).toEqual(files);
    });
  });
});
