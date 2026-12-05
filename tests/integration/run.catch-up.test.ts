// The collection run with catch-up for due sources: docs/decisions/0009, acceptance criteria 5
// to 11 (C11, C13, C14, C17). The run reads `state/markers.json` before it selects, selects
// with each source's stored `checked`, and sets `checked` to the start of the run's tick only
// for a source whose outcome is `ok`. A failure or a malformed answer leaves the whole entry
// as it was, so the next run, even in the same slot, tries again.
//
// Layers come from tests/support/run-layers.ts (recording fetcher, in-memory store, collecting
// sink); criterion 10 uses StoreDryRun over a temporary folder. The clock is the test clock.
//
// Configuration: tests/fixtures/run/config/sources.json, a 30-minute tick in Etc/GMT-10 with
// src-news (30-minute cadence) and src-bulletin (60-minute cadence). DAY_1 is
// 2026-03-14T20:00:00Z (2026-03-15 06:00 in the configured zone), DAY_2 is one day later.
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

import { StoreDryRun } from '../../src/layers/store-live.js';
import { run } from '../../src/pipeline/run.js';
import { isRecord } from '../support/config-checks.js';
import {
  collectingSink,
  FETCH_ERROR_CLASSES,
  fetched,
  fetchFailure,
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

interface RunFailureShape {
  readonly _tag: 'RunFailure';
  readonly errorClass: 'config' | 'storage' | 'internal';
}

type RunEffect = Effect.Effect<RunSummaryShape, RunFailureShape>;
type FileEntry = readonly [path: string, text: string];

const fixture = (name: string): string =>
  readFileSync(new URL(`../fixtures/run/${name}`, import.meta.url), 'utf8');

const canonicalText = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

/** The instant as the markers file writes it. */
const iso = (millis: number): string => new Date(millis).toISOString();

const MINUTE = 60_000;
const DAY_1 = Date.UTC(2026, 2, 14, 20, 0, 0, 0);
const DAY_2 = DAY_1 + 86_400_000;

const NEWS_URL = 'https://ledger.harborvale.example/feed.xml';
const BULLETIN_URL = 'https://bulletin.saltmarsh.example/atom.xml';
const DAILY_URL = 'https://almanac.fernbridge.example/daily.xml';
const NEWS_ETAG = '"ledger-5102"';
const BULLETIN_MODIFIED = 'Sat, 14 Mar 2026 12:00:00 GMT';

const SOURCES = 'config/sources.json';
const SUBJECT = 'config/subject.json';
const EVIDENCE = 'state/evidence.json';
const HEALTH = 'state/health.json';
const MARKERS = 'state/markers.json';
const README = 'README.md';
const DIGEST_1 = 'digest/2026-03-15.md';

const NEWS_BODY = fixture('feeds/news.xml.txt');
const BULLETIN_BODY = fixture('feeds/bulletin.xml.txt');
const EMPTY_RSS = '<rss version="2.0"><channel><title>Fernbridge Almanac</title></channel></rss>';
const HTML_PAGE = '<!DOCTYPE html><html><body>The feed moved</body></html>';

/** The version 1 markers file as the encoder wrote it before 0009: kept on purpose. */
const V1_MARKERS = readFileSync(
  new URL('../fixtures/state/markers.v1.json', import.meta.url),
  'utf8',
);

/** The files of the DAY_1 fixture run (criterion 3 of 0006), markers now version 2. */
const EXPECTED: ReadonlyArray<FileEntry> = [
  [EVIDENCE, fixture('expected/evidence.json.txt')],
  [HEALTH, fixture('expected/health.json.txt')],
  [MARKERS, fixture('expected/markers.json.txt')],
  [DIGEST_1, fixture('expected/digest-2026-03-15.md.txt')],
  [README, fixture('expected/README.md.txt')],
];

const configFiles = (): Array<FileEntry> => [
  [SOURCES, fixture('config/sources.json')],
  [SUBJECT, fixture('config/subject.json')],
];

const afterDay1 = (): Array<FileEntry> => [...configFiles(), ...EXPECTED];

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

const standardAnswers = (): Map<string, FetchAnswer> =>
  new Map<string, FetchAnswer>([
    [NEWS_URL, fetched(NEWS_BODY, NEWS_ETAG, null)],
    [BULLETIN_URL, fetched(BULLETIN_BODY, null, BULLETIN_MODIFIED)],
  ]);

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

const runAt = (env: Env, at: number): RunEffect =>
  Effect.gen(function* () {
    yield* TestClock.setTime(at);
    return yield* Effect.provide(run, env.layer);
  });

/** The requests made since the `from`-th one. */
const requestsSince = (env: Env, from: number): ReadonlyArray<FetchRequestShape> =>
  env.fetcher.requests.slice(from);

const urlsSince = (env: Env, from: number): ReadonlyArray<string> =>
  requestsSince(env, from).map((request) => request.url);

/** The parsed markers file. It must exist, be version 2 and be in canonical form. */
const markersFile = (env: Env): Record<string, unknown> => {
  const text = env.store.files.get(MARKERS);
  expect(text, 'state/markers.json exists').toBeDefined();
  const parsed: unknown = JSON.parse(text ?? 'null');
  if (!isRecord(parsed)) throw new Error('state/markers.json is not a JSON object');
  expect(text).toBe(canonicalText(parsed));
  expect(parsed['version']).toBe(2);
  return parsed;
};

/** The entries of the markers file, as written. */
const entriesOf = (env: Env): ReadonlyArray<unknown> => {
  const list = markersFile(env)['sources'];
  return Array.isArray(list) ? list : [];
};

const entryOf = (env: Env, source: string): unknown =>
  entriesOf(env).find((e) => isRecord(e) && e['source'] === source);

// ---------------------------------------------------------------------------------------
// Criterion 5: a late or shifted run.
// ---------------------------------------------------------------------------------------

describe('criterion 5: a run that starts late in the hour', () => {
  // Checked by earlier runs at the starts of their ticks: the 60-minute source at 19:00Z, the
  // 30-minute source at 19:30Z. The next run lands 40 minutes into the 20:00Z hour.
  const state = markersText(null, [
    entry('src-bulletin', iso(Date.UTC(2026, 2, 14, 19, 0)), null, BULLETIN_MODIFIED),
    entry('src-news', iso(Date.UTC(2026, 2, 14, 19, 30)), NEWS_ETAG, null),
  ]);
  const files = (): FileEntry[] => withFile(configFiles(), MARKERS, state);

  it.effect('at 20:40Z both are requested; at 20:55Z neither is', () => {
    const env = setup(files());
    return Effect.gen(function* () {
      const first = yield* runAt(env, DAY_1 + 40 * MINUTE);
      expect(first.sources).toBe(2);
      expect(env.fetcher.requests).toEqual([
        { url: NEWS_URL, etag: NEWS_ETAG, lastModified: null },
        { url: BULLETIN_URL, etag: null, lastModified: BULLETIN_MODIFIED },
      ]);
      // `checked` is the start of the tick that holds 20:40Z: 20:30Z, not 20:40Z and not 20:00Z.
      expect(entriesOf(env)).toEqual([
        entry('src-bulletin', '2026-03-14T20:30:00.000Z', null, BULLETIN_MODIFIED),
        entry('src-news', '2026-03-14T20:30:00.000Z', NEWS_ETAG, null),
      ]);

      const markersBefore = env.store.files.get(MARKERS);
      const writes = env.store.writes.length;
      const second = yield* runAt(env, DAY_1 + 55 * MINUTE);
      expect(second.sources).toBe(0);
      expect(urlsSince(env, 2)).toEqual([]);
      expect(env.store.files.get(MARKERS)).toBe(markersBefore);
      expect(env.store.writes.slice(writes).map((w) => w.path)).not.toContain(MARKERS);
    });
  });

  it.effect('the hourly source alone: requested at 20:40Z, not at 20:55Z, again at 21:05Z', () => {
    const env = setup(files());
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1 + 40 * MINUTE);
      yield* runAt(env, DAY_1 + 55 * MINUTE);
      yield* runAt(env, DAY_1 + 65 * MINUTE);
      const bulletin = env.fetcher.requests.filter((r) => r.url === BULLETIN_URL);
      expect(bulletin).toHaveLength(2);
      expect(entryOf(env, 'src-bulletin')).toEqual(
        entry('src-bulletin', '2026-03-14T21:00:00.000Z', null, BULLETIN_MODIFIED),
      );
    });
  });

  it.effect('a run one millisecond before the hour does not fetch the hourly source again', () => {
    // Checked at 20:30Z by the first run; 20:59:59.999Z is still in the 20:00Z hour.
    const env = setup(files());
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1 + 40 * MINUTE);
      yield* runAt(env, DAY_1 + 60 * MINUTE - 1);
      expect(env.fetcher.requests.filter((r) => r.url === BULLETIN_URL)).toHaveLength(1);
      yield* runAt(env, DAY_1 + 60 * MINUTE);
      expect(env.fetcher.requests.filter((r) => r.url === BULLETIN_URL)).toHaveLength(2);
    });
  });
});

// ---------------------------------------------------------------------------------------
// Criterion 6: missing runs.
// ---------------------------------------------------------------------------------------

const DAILY_ETAG = '"almanac-4"';

const dailyConfig = (): string =>
  canonicalText({
    tick_minutes: 30,
    time_zone: 'Etc/GMT-10',
    sources: [
      {
        id: 'src-daily',
        status: 'active',
        adapter: 'feed',
        url: DAILY_URL,
        cadence_minutes: 1440,
        authority: 'secondary',
        role_titles_apply: false,
      },
    ],
  });

describe('criterion 6: a daily source after three days without a run', () => {
  // Last checked by the run of 2026-03-11 at 20:00Z; no run happened since.
  const state = markersText(null, [
    entry('src-daily', '2026-03-11T20:00:00.000Z', DAILY_ETAG, null),
  ]);
  const files = (): FileEntry[] => [
    [SOURCES, dailyConfig()],
    [SUBJECT, fixture('config/subject.json')],
    [MARKERS, state],
  ];
  const answers = (): Map<string, FetchAnswer> =>
    new Map<string, FetchAnswer>([[DAILY_URL, NOT_MODIFIED]]);

  const times: ReadonlyArray<readonly [label: string, at: number, tick: string]> = [
    ['00:00:00.000Z', Date.UTC(2026, 2, 14, 0, 0, 0, 0), '2026-03-14T00:00:00.000Z'],
    ['06:30:00.000Z', Date.UTC(2026, 2, 14, 6, 30, 0, 0), '2026-03-14T06:30:00.000Z'],
    ['13:15:00.000Z', Date.UTC(2026, 2, 14, 13, 15, 0, 0), '2026-03-14T13:00:00.000Z'],
    ['23:59:59.999Z', Date.UTC(2026, 2, 14, 23, 59, 59, 999), '2026-03-14T23:30:00.000Z'],
  ];

  for (const [label, at, tick] of times) {
    it.effect(`a run at ${label} on 2026-03-14 requests it once, and the next that day not`, () => {
      const env = setup(files(), answers());
      const lastOfDay = Date.UTC(2026, 2, 14, 23, 59, 59, 999);
      return Effect.gen(function* () {
        const summary = yield* runAt(env, at);
        expect(summary.sources).toBe(1);
        expect(env.fetcher.requests).toEqual([
          { url: DAILY_URL, etag: DAILY_ETAG, lastModified: null },
        ]);
        expect(entriesOf(env)).toEqual([entry('src-daily', tick, DAILY_ETAG, null)]);

        yield* runAt(env, lastOfDay);
        expect(env.fetcher.requests).toHaveLength(1);
      });
    });
  }

  it.effect('after the late run, the next UTC day requests it again', () => {
    const env = setup(files(), answers());
    return Effect.gen(function* () {
      yield* runAt(env, Date.UTC(2026, 2, 14, 13, 15));
      yield* runAt(env, Date.UTC(2026, 2, 15, 0, 0, 0, 0));
      expect(env.fetcher.requests).toHaveLength(2);
      expect(entriesOf(env)).toEqual([
        entry('src-daily', '2026-03-15T00:00:00.000Z', DAILY_ETAG, null),
      ]);
    });
  });
});

// ---------------------------------------------------------------------------------------
// Criterion 7: the first run on version 1 state.
// ---------------------------------------------------------------------------------------

describe('criterion 7: the first run on version 1 state', () => {
  it.effect('every fetchable source is requested, and version 2 is written', () => {
    // 20:45Z: on 0001's rule neither the 60-minute source (an odd tick) nor a 1440-minute one
    // (not 00:00Z) would be due. The version 1 file has no `checked`, so every fetchable
    // source is due. The candidate is never requested.
    const base: unknown = JSON.parse(fixture('config/sources.json'));
    if (!isRecord(base) || !Array.isArray(base['sources'])) throw new Error('bad fixture');
    const extra = (id: string, status: string, cadence: number, url: string) => ({
      id,
      status,
      adapter: 'feed',
      url,
      cadence_minutes: cadence,
      authority: 'secondary',
      role_titles_apply: false,
    });
    const list: ReadonlyArray<unknown> = base['sources'];
    const config = {
      ...base,
      sources: [
        ...list,
        extra('src-later', 'candidate', 30, 'https://later.harborvale.example/feed.xml'),
        extra('src-daily', 'active', 1440, DAILY_URL),
      ],
    };
    const configured = withFile(afterDay1(), SOURCES, canonicalText(config));
    const files = withFile(configured, MARKERS, V1_MARKERS);
    const answers = standardAnswers();
    answers.set(DAILY_URL, fetched(EMPTY_RSS, null, null));
    answers.set('https://later.harborvale.example/feed.xml', fetched(EMPTY_RSS, null, null));
    const env = setup(files, answers);
    return Effect.gen(function* () {
      const summary = yield* runAt(env, DAY_1 + 45 * MINUTE);
      expect(summary.sources).toBe(3);
      expect(env.fetcher.requests).toEqual([
        { url: NEWS_URL, etag: NEWS_ETAG, lastModified: null },
        { url: BULLETIN_URL, etag: null, lastModified: BULLETIN_MODIFIED },
        { url: DAILY_URL, etag: null, lastModified: null },
      ]);
      expect(entriesOf(env)).toEqual([
        entry('src-bulletin', '2026-03-14T20:30:00.000Z', null, BULLETIN_MODIFIED),
        entry('src-daily', '2026-03-14T20:30:00.000Z', null, null),
        entry('src-news', '2026-03-14T20:30:00.000Z', NEWS_ETAG, null),
      ]);
    });
  });

  it.effect('with the fixture configuration, the file written is the expected text', () => {
    // 20:15Z is in the tick that starts at 20:00Z, so the result is the DAY_1 fixture file.
    const env = setup(withFile(afterDay1(), MARKERS, V1_MARKERS));
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1 + 15 * MINUTE);
      expect(env.fetcher.requests).toEqual([
        { url: NEWS_URL, etag: NEWS_ETAG, lastModified: null },
        { url: BULLETIN_URL, etag: null, lastModified: BULLETIN_MODIFIED },
      ]);
      expect(env.store.files.get(MARKERS)).toBe(fixture('expected/markers.json.txt'));
      // Nothing else changed: same items, same health, same day.
      for (const [path, text] of EXPECTED) expect(env.store.files.get(path), path).toBe(text);
    });
  });

  it.effect('a second run in the same tick, now on version 2 state, requests nothing', () => {
    const env = setup(withFile(afterDay1(), MARKERS, V1_MARKERS));
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1 + 15 * MINUTE);
      const writes = env.store.writes.length;
      yield* runAt(env, DAY_1 + 25 * MINUTE);
      expect(env.fetcher.requests).toHaveLength(2);
      expect(env.store.writes.length).toBe(writes);
    });
  });
});

// ---------------------------------------------------------------------------------------
// Criterion 8: outcomes.
// ---------------------------------------------------------------------------------------

/** The DAY_1 entries of the expected fixture, as parsed. */
const DAY_1_NEWS = entry('src-news', '2026-03-14T20:00:00.000Z', NEWS_ETAG, null);
const DAY_2_TICK = '2026-03-15T20:00:00.000Z';
const NEWER_ETAG = '"ledger-5200"';
const NEWER_MODIFIED = 'Sun, 15 Mar 2026 19:00:00 GMT';

type OkCase = readonly [label: string, answer: FetchAnswer, after: MarkersEntry];

describe('criterion 8: checked moves only after ok', () => {
  const okCases: ReadonlyArray<OkCase> = [
    [
      'fetched with new validators: they replace the stored ones',
      fetched(NEWS_BODY, NEWER_ETAG, NEWER_MODIFIED),
      entry('src-news', DAY_2_TICK, NEWER_ETAG, NEWER_MODIFIED),
    ],
    [
      'fetched with only Last-Modified: the stored ETag goes',
      fetched(NEWS_BODY, null, NEWER_MODIFIED),
      entry('src-news', DAY_2_TICK, null, NEWER_MODIFIED),
    ],
    [
      'NotModified: the validators stay',
      NOT_MODIFIED,
      entry('src-news', DAY_2_TICK, NEWS_ETAG, null),
    ],
  ];

  for (const [label, answer, after] of okCases) {
    it.effect(`${label}; checked moves, and the same slot does not request it again`, () => {
      const answers = new Map<string, FetchAnswer>([
        [NEWS_URL, answer],
        [BULLETIN_URL, NOT_MODIFIED],
      ]);
      const env = setup(afterDay1(), answers);
      return Effect.gen(function* () {
        const summary = yield* runAt(env, DAY_2);
        expect(summary.failed).toBe(0);
        expect(env.fetcher.requests[0]).toEqual({
          url: NEWS_URL,
          etag: NEWS_ETAG,
          lastModified: null,
        });
        expect(entryOf(env, 'src-news')).toEqual(after);
        expect(entryOf(env, 'src-bulletin')).toEqual(
          entry('src-bulletin', DAY_2_TICK, null, BULLETIN_MODIFIED),
        );

        yield* runAt(env, DAY_2 + 10 * MINUTE);
        expect(urlsSince(env, 2)).toEqual([]);
      });
    });
  }

  const failures: ReadonlyArray<readonly [label: string, answer: FetchAnswer]> = [
    // rate_limited moves `checked` (docs/decisions/0012); its case is in run.rate-limit.test.ts.
    ...FETCH_ERROR_CLASSES.filter((e) => e !== 'rate_limited').map(
      (errorClass) => [errorClass, fetchFailure(errorClass)] as const,
    ),
    ['malformed, with new validators', fetched(HTML_PAGE, '"moved-1"', NEWER_MODIFIED)],
  ];

  for (const [label, answer] of failures) {
    it.effect(`${label}: the entry is unchanged and the next run in the slot tries again`, () => {
      const answers = new Map<string, FetchAnswer>([
        [NEWS_URL, answer],
        [BULLETIN_URL, NOT_MODIFIED],
      ]);
      const env = setup(afterDay1(), answers);
      return Effect.gen(function* () {
        const summary = yield* runAt(env, DAY_2);
        expect(summary.failed).toBe(1);
        expect(entryOf(env, 'src-news')).toEqual(DAY_1_NEWS);
        expect(entryOf(env, 'src-bulletin')).toEqual(
          entry('src-bulletin', DAY_2_TICK, null, BULLETIN_MODIFIED),
        );

        // Ten minutes later, the same 30-minute slot: only the failed source is requested,
        // with its stored validators.
        const second = yield* runAt(env, DAY_2 + 10 * MINUTE);
        expect(second.sources).toBe(1);
        expect(requestsSince(env, 2)).toEqual([
          { url: NEWS_URL, etag: NEWS_ETAG, lastModified: null },
        ]);
        expect(entryOf(env, 'src-news')).toEqual(DAY_1_NEWS);
      });
    });
  }

  it.effect('a failure, then ok in the same slot: checked moves to the start of that tick', () => {
    const answers = new Map<string, FetchAnswer>([
      [NEWS_URL, fetchFailure('timeout')],
      [BULLETIN_URL, NOT_MODIFIED],
    ]);
    const env = setup(afterDay1(), answers);
    return Effect.gen(function* () {
      yield* runAt(env, DAY_2);
      env.fetcher.answers.set(NEWS_URL, NOT_MODIFIED);
      yield* runAt(env, DAY_2 + 20 * MINUTE);
      expect(entryOf(env, 'src-news')).toEqual(entry('src-news', DAY_2_TICK, NEWS_ETAG, null));
      yield* runAt(env, DAY_2 + 25 * MINUTE);
      expect(urlsSince(env, 3)).toEqual([]);
    });
  });

  it.effect('a source that never had an entry and fails gets none, and is tried again', () => {
    const answers = new Map<string, FetchAnswer>([
      [NEWS_URL, fetchFailure('http_server_error')],
      [BULLETIN_URL, fetched(BULLETIN_BODY, null, BULLETIN_MODIFIED)],
    ]);
    const env = setup(configFiles(), answers);
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      expect(entriesOf(env)).toEqual([
        entry('src-bulletin', '2026-03-14T20:00:00.000Z', null, BULLETIN_MODIFIED),
      ]);
      yield* runAt(env, DAY_1 + 5 * MINUTE);
      expect(requestsSince(env, 2)).toEqual([{ url: NEWS_URL, etag: null, lastModified: null }]);
    });
  });
});

// ---------------------------------------------------------------------------------------
// Criterion 9: an answer without validators.
// ---------------------------------------------------------------------------------------

describe('criterion 9: an ok answer with neither ETag nor Last-Modified', () => {
  it.effect('leaves an entry with only checked, and the slot does not request it again', () => {
    const answers = new Map<string, FetchAnswer>([
      [NEWS_URL, fetched(NEWS_BODY, null, null)],
      [BULLETIN_URL, NOT_MODIFIED],
    ]);
    const env = setup(afterDay1(), answers);
    return Effect.gen(function* () {
      yield* runAt(env, DAY_2);
      expect(entryOf(env, 'src-news')).toEqual(entry('src-news', DAY_2_TICK, null, null));
      yield* runAt(env, DAY_2 + 20 * MINUTE);
      expect(urlsSince(env, 2)).toEqual([]);
    });
  });

  it.effect('on a first run, both sources get an entry with only checked', () => {
    const answers = new Map<string, FetchAnswer>([
      [NEWS_URL, fetched(NEWS_BODY, null, null)],
      [BULLETIN_URL, fetched(BULLETIN_BODY, null, null)],
    ]);
    const env = setup(configFiles(), answers);
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1 + 7 * MINUTE);
      expect(env.store.files.get(MARKERS)).toBe(
        markersText('2026-03-15', [
          entry('src-bulletin', '2026-03-14T20:00:00.000Z', null, null),
          entry('src-news', '2026-03-14T20:00:00.000Z', null, null),
        ]),
      );
      const writes = env.store.writes.length;
      yield* runAt(env, DAY_1 + 29 * MINUTE);
      expect(env.fetcher.requests).toHaveLength(2);
      expect(env.store.writes.length).toBe(writes);
    });
  });
});

// ---------------------------------------------------------------------------------------
// Criterion 10: the dry run.
// ---------------------------------------------------------------------------------------

/** A store layer, typed as the in-memory one so that the merged layers have one type. */
type StoreLayer = ReturnType<typeof memoryStore>['layer'];
const asStoreLayer = (layer: StoreLayer): StoreLayer => layer;

const makeRoot = (files: ReadonlyArray<FileEntry>): string => {
  const root = mkdtempSync(join(tmpdir(), 'run-catch-up-'));
  for (const [path, text] of files) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
};

/** Every folder and file under `root`, with file text, sorted. */
const tree = (root: string, prefix = ''): Array<string> => {
  const names = readdirSync(join(root, prefix)).sort();
  return names.flatMap((name) => {
    const path = prefix === '' ? name : `${prefix}/${name}`;
    if (statSync(join(root, path)).isDirectory()) return [`${path}/`, ...tree(root, path)];
    return [`${path}: ${readFileSync(join(root, path), 'utf8')}`];
  });
};

describe('criterion 10: a dry run writes nothing, so it requests the same sources again', () => {
  for (const [label, files, at] of [
    ['first run', configFiles(), DAY_1],
    ['state checked the day before', afterDay1(), DAY_2],
    ['version 1 state', withFile(afterDay1(), MARKERS, V1_MARKERS), DAY_1 + 10 * MINUTE],
  ] as const) {
    it.effect(`${label}: two dry runs in one slot each request both sources`, () => {
      const root = makeRoot(files);
      const fetcher = testFetcher(standardAnswers());
      const sink = collectingSink();
      const layer = Layer.mergeAll(fetcher.layer, asStoreLayer(StoreDryRun(root)), sink.layer);
      const before = tree(root);
      const program = Effect.gen(function* () {
        yield* TestClock.setTime(at);
        const first: RunSummaryShape = yield* Effect.provide(run, layer);
        yield* TestClock.setTime(at + 5 * MINUTE);
        const second: RunSummaryShape = yield* Effect.provide(run, layer);
        expect(first.sources).toBe(2);
        expect(second.sources).toBe(2);
        expect(fetcher.requests.map((r) => r.url)).toEqual([
          NEWS_URL,
          BULLETIN_URL,
          NEWS_URL,
          BULLETIN_URL,
        ]);
        expect(fetcher.requests.slice(2)).toEqual(fetcher.requests.slice(0, 2));
        expect(tree(root)).toEqual(before);
      });
      return program.pipe(
        Effect.ensuring(Effect.sync(() => rmSync(root, { recursive: true, force: true }))),
      );
    });
  }
});

// ---------------------------------------------------------------------------------------
// Criterion 11: determinism (C13).
// ---------------------------------------------------------------------------------------

describe('criterion 11: the same inputs and clock give byte-identical files (C13)', () => {
  /** State with one source checked in the previous slot and one never checked. */
  const mixedState = (): FileEntry[] =>
    withFile(
      afterDay1(),
      MARKERS,
      markersText('2026-03-15', [
        entry('src-bulletin', '2026-03-15T19:00:00.000Z', null, BULLETIN_MODIFIED),
      ]),
    );
  const mixedAnswers = (): Map<string, FetchAnswer> =>
    new Map<string, FetchAnswer>([
      [NEWS_URL, fetched(NEWS_BODY, NEWER_ETAG, null)],
      [BULLETIN_URL, fetchFailure('http_client_error')],
    ]);

  for (const [label, files, answers] of [
    ['first run', configFiles, standardAnswers],
    ['version 1 state', () => withFile(afterDay1(), MARKERS, V1_MARKERS), standardAnswers],
    ['a checked source and a failure', mixedState, mixedAnswers],
  ] as const) {
    it.effect(`${label}: two separate runs write the same files in the same order`, () => {
      const one = setup(files(), answers());
      const two = setup(files(), answers());
      const at = DAY_2 + 7 * MINUTE;
      return Effect.gen(function* () {
        const a = yield* runAt(one, at);
        const b = yield* runAt(two, at);
        expect(b).toEqual(a);
        expect(two.store.writes).toEqual(one.store.writes);
        expect(two.store.files).toEqual(one.store.files);
        expect(two.fetcher.requests).toEqual(one.fetcher.requests);
      });
    });

    it.effect(`${label}: the first and last millisecond of a tick give the same files`, () => {
      const early = setup(files(), answers());
      const late = setup(files(), answers());
      return Effect.gen(function* () {
        yield* runAt(early, DAY_2);
        yield* runAt(late, DAY_2 + 30 * MINUTE - 1);
        expect(late.store.files).toEqual(early.store.files);
        expect(late.fetcher.requests).toEqual(early.fetcher.requests);
      });
    });
  }

  it.effect('a second run in the same tick writes nothing and leaves every file as it was', () => {
    const env = setup(withFile(afterDay1(), MARKERS, V1_MARKERS));
    return Effect.gen(function* () {
      yield* runAt(env, DAY_2);
      const files = new Map(env.store.files);
      const writes = env.store.writes.length;
      yield* runAt(env, DAY_2 + 29 * MINUTE);
      expect(env.store.writes.length).toBe(writes);
      expect(env.store.files).toEqual(files);
    });
  });
});
