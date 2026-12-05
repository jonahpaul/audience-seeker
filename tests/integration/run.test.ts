// The collection run end to end: docs/decisions/0006, "The run", acceptance criteria 3 to 7,
// 9, 11, 12, the first half of 8 and the first half of 13 (C08, C09, C11, C13, C14, C16, C17).
// The run gets the test fetcher, the in-memory store and a collecting log sink from
// tests/support/run-layers.ts; criterion 9 uses StoreDryRun and StoreLive in temporary folders.
//
// Clock: DAY_1 is 2026-03-14T20:00:00Z, the start of a 30-minute tick. Since docs/decisions/0009
// a source is due when it was never checked or its stored `checked` is in an earlier slot of its
// cadence, so a source without a stored check is due on any tick, and a run in the same slot as
// the last one does not fetch it again. The configured zone is Etc/GMT-10 (UTC+10:00), where
// DAY_1 is 2026-03-15 06:00, so `today` is 2026-03-15 while the UTC date is still 2026-03-14.
// DAY_2 is one day later. The markers file is version 2 (0009); the expected one has `checked`
// at 2026-03-14T20:00:00.000Z for both sources. Catch-up cases are in run.catch-up.test.ts.
//
// Every name, place and host is invented; hosts are under .example.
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

import { StoreDryRun, StoreLive } from '../../src/layers/store-live.js';
import { run } from '../../src/pipeline/run.js';
import { Fetcher } from '../../src/services/fetcher.js';
import { isRecord, renderingsOf } from '../support/config-checks.js';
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
  type FetchErrorClass,
  type FetchFailureShape,
  type FetchRequestShape,
  type FetchResponseShape,
} from '../support/run-layers.js';

interface RunSummaryShape {
  readonly sources: number;
  readonly failed: number;
  readonly items: number;
  readonly matched: number;
  readonly stored: number;
}

interface RunFailureShape {
  readonly _tag: 'RunFailure';
  readonly errorClass: 'config' | 'storage' | 'internal';
}

interface FetcherShape {
  readonly fetch: (request: FetchRequestShape) => FetchEffect;
}

type FetchEffect = Effect.Effect<FetchResponseShape, FetchFailureShape>;
type RunEffect = Effect.Effect<RunSummaryShape, RunFailureShape>;
type FileEntry = readonly [path: string, text: string];

const fixture = (name: string): string =>
  readFileSync(new URL(`../fixtures/run/${name}`, import.meta.url), 'utf8');

/** A fixture file parsed as a JSON object. */
const fixtureObject = (name: string): Record<string, unknown> => {
  const value: unknown = JSON.parse(fixture(name));
  if (!isRecord(value)) throw new Error(`${name} is not a JSON object`);
  return value;
};

const listOf = (value: unknown): ReadonlyArray<unknown> => (Array.isArray(value) ? value : []);

/** JSON text in the canonical layout, for values whose keys are already written in order. */
const canonicalText = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

const DAY_1 = Date.UTC(2026, 2, 14, 20, 0, 0, 0);
const DAY_2 = DAY_1 + 86_400_000;

const NEWS_URL = 'https://ledger.harborvale.example/feed.xml';
const BULLETIN_URL = 'https://bulletin.saltmarsh.example/atom.xml';
const NEWS_ETAG = '"ledger-5102"';
const BULLETIN_MODIFIED = 'Sat, 14 Mar 2026 12:00:00 GMT';

const SOURCES = 'config/sources.json';
const SUBJECT = 'config/subject.json';
const EVIDENCE = 'state/evidence.json';
const HEALTH = 'state/health.json';
const MARKERS = 'state/markers.json';
const README = 'README.md';
const DIGEST_1 = 'digest/2026-03-15.md';
const DIGEST_2 = 'digest/2026-03-16.md';
const STATE_FILES: ReadonlyArray<string> = [EVIDENCE, HEALTH, MARKERS];
const WRITE_ORDER: ReadonlyArray<string> = [...STATE_FILES, DIGEST_1, README];

const NEWS_BODY = fixture('feeds/news.xml.txt');
const BULLETIN_BODY = fixture('feeds/bulletin.xml.txt');
const QUILL_BODY = fixture('feeds/bulletin-quill.xml.txt');
const EXPECTED_EVIDENCE = fixture('expected/evidence.json.txt');
const EXPECTED_HEALTH = fixture('expected/health.json.txt');
const EXPECTED_DIGEST = fixture('expected/digest-2026-03-15.md.txt');
const EXPECTED_README = fixture('expected/README.md.txt');
const EXPECTED_LOG = fixture('expected/log-lines.txt').trimEnd().split('\n');

const EXPECTED: ReadonlyArray<FileEntry> = [
  [EVIDENCE, EXPECTED_EVIDENCE],
  [HEALTH, EXPECTED_HEALTH],
  [MARKERS, fixture('expected/markers.json.txt')],
  [DIGEST_1, EXPECTED_DIGEST],
  [README, EXPECTED_README],
];

const configFiles = (): Array<FileEntry> => [
  [SOURCES, fixture('config/sources.json')],
  [SUBJECT, fixture('config/subject.json')],
];

/** The private repository as the criterion 3 run leaves it. */
const afterDay1 = (): Array<FileEntry> => [...configFiles(), ...EXPECTED];

/** The files with `path` given new text, or removed when the text is null. */
const withFile = (
  files: ReadonlyArray<FileEntry>,
  path: string,
  text: string | null,
): Array<FileEntry> => {
  const others = files.filter(([name]) => name !== path);
  if (text === null) return others;
  const entry: FileEntry = [path, text];
  return [...others, entry];
};

const standardAnswers = (): Map<string, FetchAnswer> => {
  return new Map<string, FetchAnswer>([
    [NEWS_URL, fetched(NEWS_BODY, NEWS_ETAG, null)],
    [BULLETIN_URL, fetched(BULLETIN_BODY, null, BULLETIN_MODIFIED)],
  ]);
};

function setup(
  files: Iterable<FileEntry> = configFiles(),
  answers: Map<string, FetchAnswer> = standardAnswers(),
) {
  const fetcher = testFetcher(answers);
  const store = memoryStore(files);
  const sink = collectingSink();
  const layer = Layer.mergeAll(fetcher.layer, store.layer, sink.layer);
  return { fetcher, store, sink, layer };
}
type Env = ReturnType<typeof setup>;

/** A store layer, typed as the in-memory one so that the merged layers have one type. */
type StoreLayer = ReturnType<typeof memoryStore>['layer'];
const asStoreLayer = (layer: StoreLayer): StoreLayer => layer;

const provideRun = (layer: Env['layer']): RunEffect => Effect.provide(run, layer);

const runAt = (env: Env, at: number): RunEffect => {
  return Effect.gen(function* () {
    yield* TestClock.setTime(at);
    return yield* provideRun(env.layer);
  });
};

/** The typed failure of a run that must fail. A run that succeeds fails the test. */
const failAt = (env: Env, at: number): Effect.Effect<RunFailureShape, RunSummaryShape> => {
  return Effect.gen(function* () {
    yield* TestClock.setTime(at);
    return yield* Effect.flip(provideRun(env.layer));
  });
};

const summaryOf = (
  sources: number,
  failed: number,
  items: number,
  matched: number,
  stored: number,
): RunSummaryShape => ({ sources, failed, items, matched, stored });

const urlsOf = (env: Env): ReadonlyArray<string> => env.fetcher.requests.map((r) => r.url);

const textOf = (value: unknown): string => (typeof value === 'string' ? value : '?');

/** Each source_failed line as 'source adapter error_class'. */
const failuresOf = (lines: ReadonlyArray<string>): ReadonlyArray<string> => {
  return linesOf(lines, 'source_failed').map((line) => {
    const fields = [line['source'], line['adapter'], line['error_class']];
    return fields.map(textOf).join(' ');
  });
};

/** Text from the fixtures and configuration that must never reach a log line or an error. */
const NEEDLES: ReadonlyArray<string> = [
  NEWS_URL,
  BULLETIN_URL,
  'harborvale',
  'saltmarsh',
  '.example',
  'mara quill',
  'quill',
  'lantern hall',
  'ferry timetable',
  'gull point',
  'oakmere',
  'wrenfield',
  'brindlecombe',
  'apples',
  'ledger-5102',
  'bulletin-411',
  'mar 2026',
  '2026:5101',
  'etc/gmt-10',
  'major_news',
  'secondary',
];

/** Every line keeps to the allow-list, and no line holds fixture or configuration text. */
const expectSafeLog = (lines: ReadonlyArray<string>): void => {
  expect(lines.length).toBeGreaterThan(0);
  for (const line of lines) {
    expect(allowListViolation(line), line).toBeNull();
    const lower = line.toLowerCase();
    for (const needle of NEEDLES) expect(lower.includes(needle), `log: ${needle}`).toBe(false);
  }
};

const expectSafeFailure = (failure: RunFailureShape): void => {
  const text = renderingsOf(failure).join('\n').toLowerCase();
  for (const needle of NEEDLES) expect(text.includes(needle), `error: ${needle}`).toBe(false);
};

const expectFiles = (env: Env, expected: ReadonlyArray<FileEntry>): void => {
  for (const [path, text] of expected) expect(env.store.files.get(path), path).toBe(text);
};

describe('criterion 3: the fixture run (C13, C18)', () => {
  it.effect('writes five files equal to the expected files, and the expected log lines', () => {
    const env = setup();
    return Effect.gen(function* () {
      const summary = yield* runAt(env, DAY_1);
      expect(summary).toEqual(summaryOf(2, 0, 3, 1, 1));
      expectFiles(env, EXPECTED);
      const paths = [SOURCES, SUBJECT, ...WRITE_ORDER].sort();
      expect([...env.store.files.keys()].sort()).toEqual(paths);
      expect(env.sink.lines).toEqual(EXPECTED_LOG);
      expectSafeLog(env.sink.lines);
    });
  });

  it.effect('fetches each due source once, without markers, in configuration order', () => {
    const env = setup();
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      expect(env.fetcher.requests).toEqual([
        { url: NEWS_URL, etag: null, lastModified: null },
        { url: BULLETIN_URL, etag: null, lastModified: null },
      ]);
    });
  });

  it.effect('writes the three state files, then the digest, then README.md, each once', () => {
    const env = setup();
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      const paths = env.store.writes.map((write) => write.path);
      expect(paths).toHaveLength(5);
      expect(paths.slice(0, 3).sort()).toEqual([...STATE_FILES].sort());
      expect(paths.slice(3)).toEqual([DIGEST_1, README]);
    });
  });

  it.effect('keeps nothing of the item that does not mention the subject, nor page text', () => {
    const env = setup();
    const absent = [
      'Ferry timetable',
      'Brindlecombe',
      'ferry-timetable',
      'tag:ledger.harborvale.example,2026:5102',
      'Oakmere',
      'Wrenfield',
      'Saltmarsh County Bulletin',
      '<p>',
      '&lt;',
    ];
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      const written = env.store.writes.map((write) => write.text).join('\n');
      for (const text of absent) expect(written.includes(text), text).toBe(false);
    });
  });
});

describe('criterion 4: the same inputs again (C13, C24)', () => {
  it.effect('a second run in the same slot fetches nothing and writes nothing', () => {
    // Since 0009 both sources were checked in this slot by the first run, so the second run
    // selects neither. Byte-identical output after a run that fetches again is criterion 11
    // of 0009, in run.catch-up.test.ts.
    const env = setup();
    const finished = JSON.stringify({
      duration_ms: 0,
      event: 'run_finished',
      failed: 0,
      items: 0,
      matched: 0,
      sources: 0,
      stored: 0,
    });
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      const files = new Map(env.store.files);
      const writes = env.store.writes.length;
      const linesBefore = env.sink.lines.length;
      const summary = yield* runAt(env, DAY_1);
      expect(summary).toEqual(summaryOf(0, 0, 0, 0, 0));
      expect(env.fetcher.requests).toHaveLength(2);
      expect(env.store.writes.length).toBe(writes);
      expect(env.store.files).toEqual(files);
      expect(env.sink.lines.slice(linesBefore)).toEqual(['{"event":"run_started"}', finished]);
    });
  });

  it.effect('a run over hand-written state equal to the expected files writes nothing', () => {
    const env = setup(afterDay1());
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      expect(env.store.writes).toEqual([]);
      expectFiles(env, EXPECTED);
    });
  });
});

interface FailureCase {
  readonly label: string;
  readonly answer: FetchAnswer;
  readonly state: string;
  readonly shown: string;
  readonly errorClass: string;
}

const failedCase = (errorClass: FetchErrorClass): FailureCase => ({
  label: errorClass,
  answer: fetchFailure(errorClass),
  state: 'failing',
  shown: 'failing',
  errorClass,
});

describe('criterion 5: one source fails while the other succeeds (C08, C09)', () => {
  const QUILL_ETAG = '"bulletin-411"';
  const QUILL_MODIFIED = 'Sun, 15 Mar 2026 09:00:00 GMT';
  const NEWS_RECORDS = listOf(fixtureObject('expected/evidence.json.txt')['evidence']);
  const QUILL_RECORD = {
    authority: 'secondary',
    content_hash: '60a240ab3bb9eeccadae448d731607603eaca1fbb5b0b4ae02a89ace22a7c060',
    excerpt: 'Mara Quill visits the Oakmere market She bought apples from the Wrenfield growers.',
    first_seen: '2026-03-16',
    id: 'ev-46b9eb74b40f3145aadaa223',
    item_key: 'tag:bulletin.saltmarsh.example,2026:411',
    match: 'name',
    published_at: '2026-03-15T08:00:00.000Z',
    source: 'src-bulletin',
    title: 'Mara Quill visits the Oakmere market',
    url: 'https://bulletin.saltmarsh.example/notices/quill-market-visit',
  };
  const HTML_PAGE = '<!DOCTYPE html><html><body>Mara Quill: the feed moved</body></html>';
  const MOVED_MODIFIED = 'Sun, 15 Mar 2026 07:00:00 GMT';

  const cases: ReadonlyArray<FailureCase> = [
    // rate_limited moves `checked` (docs/decisions/0012); its case is in run.rate-limit.test.ts.
    ...FETCH_ERROR_CLASSES.filter((e) => e !== 'rate_limited').map(failedCase),
    {
      label: 'malformed (an HTML page with new markers)',
      answer: fetched(HTML_PAGE, '"moved-1"', MOVED_MODIFIED),
      state: 'format_changed',
      shown: 'format changed',
      errorClass: 'malformed',
    },
  ];

  for (const c of cases) {
    it.effect(`news ${c.label}: the bulletin record is stored and nothing is lost`, () => {
      const answers = new Map<string, FetchAnswer>([
        [NEWS_URL, c.answer],
        [BULLETIN_URL, fetched(QUILL_BODY, QUILL_ETAG, QUILL_MODIFIED)],
      ]);
      const env = setup(afterDay1(), answers);
      const evidence = { evidence: [QUILL_RECORD, ...NEWS_RECORDS], version: 1 };
      const health = canonicalText({
        sources: [
          { since: '2026-03-15', source: 'src-bulletin', state: 'ok' },
          { since: '2026-03-16', source: 'src-news', state: c.state },
        ],
        version: 1,
      });
      // The bulletin's check moves to DAY_2's tick; the failed source keeps its DAY_1 entry.
      const markers = canonicalText({
        latest_digest: '2026-03-16',
        sources: [
          {
            checked: '2026-03-15T20:00:00.000Z',
            etag: QUILL_ETAG,
            last_modified: QUILL_MODIFIED,
            source: 'src-bulletin',
          },
          {
            checked: '2026-03-14T20:00:00.000Z',
            etag: NEWS_ETAG,
            last_modified: null,
            source: 'src-news',
          },
        ],
        version: 2,
      });
      return Effect.gen(function* () {
        const summary = yield* runAt(env, DAY_2);
        expect(summary).toEqual(summaryOf(2, 1, 2, 1, 1));
        expect(urlsOf(env)).toEqual([NEWS_URL, BULLETIN_URL]);
        expect(JSON.parse(env.store.files.get(EVIDENCE) ?? 'null')).toEqual(evidence);
        expect(env.store.files.get(HEALTH)).toBe(health);
        expect(env.store.files.get(MARKERS)).toBe(markers);

        const digest = env.store.files.get(DIGEST_2) ?? '';
        expect(digest.split('\n')).toContain(`- \` src-news \`: ${c.shown} since 2026-03-16`);
        expect(digest).toContain('Title: ` Mara Quill visits the Oakmere market `');
        expect(env.store.files.get(DIGEST_1)).toBe(EXPECTED_DIGEST);
        const readme = env.store.files.get(README) ?? '';
        expect(readme).toContain('Title: ` Mara Quill to open the Lantern Hall garden `');

        expect(failuresOf(env.sink.lines)).toEqual([`src-news feed ${c.errorClass}`]);
        const [failedLine] = linesOf(env.sink.lines, 'source_failed');
        const keys = Object.keys(failedLine ?? {}).filter((key) => key !== 'duration_ms');
        expect(keys.sort()).toEqual(['adapter', 'error_class', 'event', 'source']);
        const finished = linesOf(env.sink.lines, 'run_finished');
        expect(finished).toHaveLength(1);
        expect(finished[0]).toMatchObject(summaryOf(2, 1, 2, 1, 1));
        expectSafeLog(env.sink.lines);
      });
    });
  }

  it.effect('a well-formed feed with no entries is a success, not a failure', () => {
    const empty = '<rss version="2.0"><channel><title>Harborvale Ledger</title></channel></rss>';
    const answers = new Map<string, FetchAnswer>([
      [NEWS_URL, fetched(empty, NEWS_ETAG, null)],
      [BULLETIN_URL, fetched(BULLETIN_BODY, null, BULLETIN_MODIFIED)],
    ]);
    const env = setup(afterDay1(), answers);
    return Effect.gen(function* () {
      const summary = yield* runAt(env, DAY_2);
      expect(summary).toEqual(summaryOf(2, 0, 1, 0, 0));
      expect(failuresOf(env.sink.lines)).toEqual([]);
      expect(env.store.files.get(HEALTH)).toBe(EXPECTED_HEALTH);
      expect(env.store.files.get(EVIDENCE)).toBe(EXPECTED_EVIDENCE);
    });
  });

  // The json-api source is fetched and parsed since docs/decisions/0008; its end-to-end case
  // is in tests/integration/run.json-api.test.ts.
});

describe('criterion 6: sources that are not selected are never fetched (C17)', () => {
  it.effect('retired, candidate, outside its dates or not due: never requested', () => {
    const feed = (id: string, extra: Readonly<Record<string, unknown>>) => ({
      id,
      status: 'active',
      adapter: 'feed',
      url: `https://${id}.harborvale.example/feed.xml`,
      cadence_minutes: 30,
      authority: 'secondary',
      role_titles_apply: false,
      ...extra,
    });
    const base = fixtureObject('config/sources.json');
    const [news, bulletin] = listOf(base['sources']);
    const retired = feed('src-retired', { status: 'retired' });
    const candidate = feed('src-candidate', { status: 'candidate' });
    // Ended on 2026-03-14: still inside its dates by the UTC date, outside by the local one.
    const ended = feed('src-ended', { active_until: '2026-03-14' });
    const later = feed('src-later', { active_from: '2026-03-16' });
    // Checked at 00:00Z on the same UTC day (below), so not due again until the next one.
    const daily = feed('src-daily', { cadence_minutes: 1440 });
    const config = {
      ...base,
      sources: [news, retired, candidate, bulletin, ended, later, daily],
    };
    const answers = standardAnswers();
    for (const extra of [retired, candidate, ended, later, daily]) {
      answers.set(extra.url, fetched(NEWS_BODY, null, null));
    }
    const dailyEntry = {
      checked: '2026-03-14T00:00:00.000Z',
      etag: '"daily-7"',
      last_modified: null,
      source: 'src-daily',
    };
    const dailyMarkers = canonicalText({ latest_digest: null, sources: [dailyEntry], version: 2 });
    const files = withFile(configFiles(), SOURCES, canonicalText(config));
    const env = setup(withFile(files, MARKERS, dailyMarkers), answers);
    const markers = canonicalText({
      latest_digest: '2026-03-15',
      sources: [
        {
          checked: '2026-03-14T20:00:00.000Z',
          etag: null,
          last_modified: BULLETIN_MODIFIED,
          source: 'src-bulletin',
        },
        dailyEntry,
        {
          checked: '2026-03-14T20:00:00.000Z',
          etag: NEWS_ETAG,
          last_modified: null,
          source: 'src-news',
        },
      ],
      version: 2,
    });
    return Effect.gen(function* () {
      const summary = yield* runAt(env, DAY_1);
      expect(summary.sources).toBe(2);
      expect(urlsOf(env)).toEqual([NEWS_URL, BULLETIN_URL]);
      expect(env.store.files.get(HEALTH)).toBe(EXPECTED_HEALTH);
      expect(env.store.files.get(MARKERS)).toBe(markers);
    });
  });

  it.effect('markers and health of a source no longer configured are dropped', () => {
    const goneMarkers = canonicalText({
      latest_digest: '2026-03-15',
      sources: [
        {
          checked: '2026-03-14T20:00:00.000Z',
          etag: null,
          last_modified: BULLETIN_MODIFIED,
          source: 'src-bulletin',
        },
        {
          checked: '2026-03-01T00:00:00.000Z',
          etag: '"gone-3"',
          last_modified: null,
          source: 'src-gone',
        },
        {
          checked: '2026-03-14T20:00:00.000Z',
          etag: NEWS_ETAG,
          last_modified: null,
          source: 'src-news',
        },
      ],
      version: 2,
    });
    const goneHealth = canonicalText({
      sources: [
        { since: '2026-03-15', source: 'src-bulletin', state: 'ok' },
        { since: '2026-03-01', source: 'src-gone', state: 'failing' },
        { since: '2026-03-15', source: 'src-news', state: 'ok' },
      ],
      version: 1,
    });
    const files = withFile(withFile(afterDay1(), MARKERS, goneMarkers), HEALTH, goneHealth);
    const env = setup(files);
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      expectFiles(env, EXPECTED);
    });
  });
});

type FileCase = readonly [label: string, path: string, text: string | null];

describe('criterion 7: unreadable configuration or state (C08, C11)', () => {
  const badTick = canonicalText({ tick_minutes: 0, time_zone: 'Etc/GMT-10', sources: [] });
  const noNames = canonicalText({ names: [], role_titles: [], excerpt_chars: 280 });
  const configCases: ReadonlyArray<FileCase> = [
    ['sources file missing', SOURCES, null],
    ['sources file not JSON', SOURCES, '{"tick_minutes": 30, "time_zone": "Etc/GMT-10",'],
    ['sources file invalid', SOURCES, badTick],
    ['subject file missing', SUBJECT, null],
    ['subject file not JSON', SUBJECT, '{"names": ["Mara Quill"'],
    ['subject file invalid', SUBJECT, noNames],
  ];

  for (const [label, path, text] of configCases) {
    it.effect(`${label}: fails with config, fetches nothing and writes nothing`, () => {
      const env = setup(withFile(afterDay1(), path, text));
      const before = new Map(env.store.files);
      return Effect.gen(function* () {
        const failure = yield* failAt(env, DAY_2);
        expect(failure._tag).toBe('RunFailure');
        expect(failure.errorClass).toBe('config');
        expect(env.fetcher.requests).toEqual([]);
        expect(env.store.writes).toEqual([]);
        expect(env.store.files).toEqual(before);
        expect(env.sink.lines[0]).toBe('{"event":"run_started"}');
        expectSafeLog(env.sink.lines);
        expectSafeFailure(failure);
      });
    });
  }

  const unknownState = canonicalText({
    sources: [{ since: '2026-03-15', source: 'src-news', state: 'down' }],
    version: 1,
  });
  const newsChecked = (checked: unknown) => ({
    checked,
    etag: NEWS_ETAG,
    last_modified: null,
    source: 'src-news',
  });
  const repeatedSource = canonicalText({
    latest_digest: null,
    sources: [newsChecked('2026-03-14T20:00:00.000Z'), newsChecked('2026-03-14T20:00:00.000Z')],
    version: 2,
  });
  const extraKey = canonicalText({ extra: 1, latest_digest: null, sources: [], version: 2 });
  const badDate = canonicalText({ latest_digest: '2026-02-30', sources: [], version: 2 });
  const version3 = canonicalText({ latest_digest: null, sources: [], version: 3 });
  const checkedV1 = canonicalText({
    latest_digest: null,
    sources: [newsChecked('2026-03-14T20:00:00.000Z')],
    version: 1,
  });
  const noChecked = canonicalText({
    latest_digest: null,
    sources: [{ etag: NEWS_ETAG, last_modified: null, source: 'src-news' }],
    version: 2,
  });
  const noSuchInstant = canonicalText({
    latest_digest: null,
    sources: [newsChecked('2026-02-30T20:00:00.000Z')],
    version: 2,
  });
  const stateCases: ReadonlyArray<FileCase> = [
    ['evidence cut off mid-file', EVIDENCE, EXPECTED_EVIDENCE.slice(0, 120)],
    ['evidence of the wrong shape', EVIDENCE, canonicalText({ evidence: {}, version: 1 })],
    ['evidence of another version', EVIDENCE, canonicalText({ evidence: [], version: 2 })],
    ['evidence as a zero-byte file', EVIDENCE, ''],
    ['health cut off mid-file', HEALTH, EXPECTED_HEALTH.slice(0, 40)],
    ['health with an unknown state', HEALTH, unknownState],
    ['markers cut off mid-file', MARKERS, fixture('expected/markers.json.txt').slice(0, 60)],
    ['markers with an unknown key', MARKERS, extraKey],
    ['markers without latest_digest', MARKERS, canonicalText({ sources: [], version: 1 })],
    ['markers with a date that does not exist', MARKERS, badDate],
    ['markers with a repeated source', MARKERS, repeatedSource],
    // docs/decisions/0009: version 2 and its `checked`.
    ['markers of version 3', MARKERS, version3],
    ['markers of version 1 with a checked key', MARKERS, checkedV1],
    ['markers of version 2 without checked', MARKERS, noChecked],
    ['markers with a checked instant that does not exist', MARKERS, noSuchInstant],
  ];

  for (const [label, path, text] of stateCases) {
    it.effect(`${label}: fails with storage and the file is kept as it is`, () => {
      const answers = new Map<string, FetchAnswer>([
        [NEWS_URL, fetched(NEWS_BODY, '"ledger-5199"', null)],
        [BULLETIN_URL, fetched(QUILL_BODY, null, null)],
      ]);
      const env = setup(withFile(afterDay1(), path, text), answers);
      const before = new Map(env.store.files);
      return Effect.gen(function* () {
        const failure = yield* failAt(env, DAY_2);
        expect(failure.errorClass).toBe('storage');
        expect(env.store.writes).toEqual([]);
        expect(env.store.files).toEqual(before);
        expect(env.store.files.get(path)).toBe(text);
        // State is read before any source is fetched (steps 2 to 4).
        expect(env.fetcher.requests).toEqual([]);
        expectSafeLog(env.sink.lines);
        expectSafeFailure(failure);
      });
    });
  }

  for (const path of STATE_FILES) {
    it.effect(`a store that cannot read ${path}: fails with storage, writes nothing`, () => {
      const env = setup(afterDay1());
      env.store.failReads.add(path);
      return Effect.gen(function* () {
        const failure = yield* failAt(env, DAY_2);
        expect(failure.errorClass).toBe('storage');
        expect(env.store.writes).toEqual([]);
        expect(env.fetcher.requests).toEqual([]);
      });
    });
  }
});

/** The files that may be written before `path`: other state files, or all earlier ones. */
const writtenBefore = (path: string): ReadonlyArray<string> => {
  if (STATE_FILES.includes(path)) return STATE_FILES.filter((name) => name !== path);
  return WRITE_ORDER.slice(0, WRITE_ORDER.indexOf(path));
};

describe('criterion 8, first half: a failing write (C11)', () => {
  for (const path of WRITE_ORDER) {
    it.effect(`a failed write of ${path} keeps earlier files whole; the next run ends it`, () => {
      const env = setup();
      env.store.failWrites.add(path);
      const earlier = writtenBefore(path);
      return Effect.gen(function* () {
        const failure = yield* failAt(env, DAY_1);
        expect(failure.errorClass).toBe('storage');
        expect(env.store.failedWrites).toEqual([path]);
        const written = env.store.writes.map((write) => write.path);
        for (const name of written) expect(earlier, `${name} before ${path}`).toContain(name);
        if (!STATE_FILES.includes(path)) expect(written.sort()).toEqual([...earlier].sort());
        const complete = EXPECTED.filter(([name]) => written.includes(name));
        expectFiles(env, complete);
        expect(env.store.files.has(path)).toBe(false);
        expectSafeLog(env.sink.lines);

        env.store.failWrites.clear();
        yield* runAt(env, DAY_1);
        expectFiles(env, EXPECTED);
      });
    });
  }
});

describe('criterion 9: StoreDryRun (C14)', () => {
  const makeRoot = (): string => {
    const root = mkdtempSync(join(tmpdir(), 'run-dry-'));
    for (const [path, text] of configFiles()) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    }
    return root;
  };

  /** Every folder and file under `root` with its text, sorted. */
  const tree = (root: string, prefix = ''): Array<string> => {
    const names = readdirSync(join(root, prefix)).sort();
    return names.flatMap((name) => {
      const path = prefix === '' ? name : `${prefix}/${name}`;
      if (statSync(join(root, path)).isDirectory()) return [`${path}/`, ...tree(root, path)];
      return [`${path}: ${readFileSync(join(root, path), 'utf8')}`];
    });
  };

  it.effect("a full dry run writes nothing, and its summary equals the real run's", () => {
    const dryRoot = makeRoot();
    const liveRoot = makeRoot();
    const before = tree(dryRoot);
    const dryFetcher = testFetcher(standardAnswers());
    const liveFetcher = testFetcher(standardAnswers());
    const drySink = collectingSink();
    const liveSink = collectingSink();
    const dryStore = asStoreLayer(StoreDryRun(dryRoot));
    const liveStore = asStoreLayer(StoreLive(liveRoot));
    const program = Effect.gen(function* () {
      yield* TestClock.setTime(DAY_1);
      const dry = yield* provideRun(Layer.mergeAll(dryFetcher.layer, dryStore, drySink.layer));
      const live = yield* provideRun(Layer.mergeAll(liveFetcher.layer, liveStore, liveSink.layer));
      expect(tree(dryRoot)).toEqual(before);
      expect(dry).toEqual(live);
      expect(live).toEqual(summaryOf(2, 0, 3, 1, 1));
      expect(drySink.lines).toEqual(liveSink.lines);
      expect(dryFetcher.requests).toEqual(liveFetcher.requests);
      for (const [path, text] of EXPECTED) {
        expect(readFileSync(join(liveRoot, path), 'utf8'), path).toBe(text);
      }
      const leftovers = tree(liveRoot).filter((line) => line.includes('.tmp'));
      expect(leftovers).toEqual([]);
    });
    const cleanUp = Effect.sync(() => {
      rmSync(dryRoot, { recursive: true, force: true });
      rmSync(liveRoot, { recursive: true, force: true });
    });
    return program.pipe(Effect.ensuring(cleanUp));
  });
});

describe('criterion 12: conditional requests', () => {
  it.effect('the second run sends the markers the first run stored', () => {
    // An hour later, so both sources are in a later slot of their cadence (0009).
    const env = setup();
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      yield* runAt(env, DAY_1 + 3_600_000);
      expect(env.fetcher.requests.slice(2)).toEqual([
        { url: NEWS_URL, etag: NEWS_ETAG, lastModified: null },
        { url: BULLETIN_URL, etag: null, lastModified: BULLETIN_MODIFIED },
      ]);
    });
  });

  it.effect('NotModified the next day keeps records, validators and health; the date moves', () => {
    const env = setup();
    const readme = EXPECTED_README.replace('As of 2026-03-15.', 'As of 2026-03-16.');
    // Since 0009 the check time moves to DAY_2's tick; the validators stay.
    const markers = canonicalText({
      latest_digest: '2026-03-15',
      sources: [
        {
          checked: '2026-03-15T20:00:00.000Z',
          etag: null,
          last_modified: BULLETIN_MODIFIED,
          source: 'src-bulletin',
        },
        {
          checked: '2026-03-15T20:00:00.000Z',
          etag: NEWS_ETAG,
          last_modified: null,
          source: 'src-news',
        },
      ],
      version: 2,
    });
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      env.fetcher.answers.set(NEWS_URL, NOT_MODIFIED);
      env.fetcher.answers.set(BULLETIN_URL, NOT_MODIFIED);
      const writes = env.store.writes.length;
      const summary = yield* runAt(env, DAY_2);
      expect(summary).toEqual(summaryOf(2, 0, 0, 0, 0));
      expect(env.fetcher.requests.slice(2)).toEqual([
        { url: NEWS_URL, etag: NEWS_ETAG, lastModified: null },
        { url: BULLETIN_URL, etag: null, lastModified: BULLETIN_MODIFIED },
      ]);
      expect(env.store.writes.slice(writes).map((write) => write.path)).toEqual([MARKERS, README]);
      expect(env.store.files.get(MARKERS)).toBe(markers);
      const unchanged = EXPECTED.filter(([path]) => path !== README && path !== MARKERS);
      expectFiles(env, unchanged);
      expect(env.store.files.has(DIGEST_2)).toBe(false);
      expect(env.store.files.get(README)).toBe(readme);
      expect(failuresOf(env.sink.lines)).toEqual([]);
    });
  });
});

describe('criterion 13, first half: the test fetcher', () => {
  it.effect('fails an address that is not in its map with network, and records it', () => {
    const fetcher = testFetcher(new Map<string, FetchAnswer>([[NEWS_URL, fetched('<rss/>')]]));
    const request: FetchRequestShape = {
      url: 'https://unlisted.harborvale.example/feed.xml',
      etag: null,
      lastModified: null,
    };
    const program = Effect.gen(function* () {
      const service: FetcherShape = yield* Fetcher;
      const failure = yield* Effect.flip(service.fetch(request));
      expect(failure).toEqual({ _tag: 'FetchFailure', errorClass: 'network' });
      expect(fetcher.requests).toEqual([request]);
    });
    return program.pipe(Effect.provide(fetcher.layer));
  });

  it.effect('a run with no answers fails every source and stores no record', () => {
    const env = setup(configFiles(), new Map());
    const health = canonicalText({
      sources: [
        { since: '2026-03-15', source: 'src-bulletin', state: 'failing' },
        { since: '2026-03-15', source: 'src-news', state: 'failing' },
      ],
      version: 1,
    });
    return Effect.gen(function* () {
      const summary = yield* runAt(env, DAY_1);
      expect(summary).toEqual(summaryOf(2, 2, 0, 0, 0));
      const failures = failuresOf(env.sink.lines);
      expect(failures).toEqual(['src-news feed network', 'src-bulletin feed network']);
      expect(env.store.files.get(HEALTH)).toBe(health);
      const evidence: unknown = JSON.parse(env.store.files.get(EVIDENCE) ?? '{"evidence":[]}');
      expect(isRecord(evidence) ? evidence['evidence'] : null).toEqual([]);
      expectSafeLog(env.sink.lines);
    });
  });
});
