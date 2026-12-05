// Criterion 6 of docs/decisions/0008: a json-api source is fetched like any other selected
// source and parsed with its mapping (replacing 0006's rule that counted it as failed). A
// malformed answer keeps the source's earlier records and shows as a format change (C08, C09);
// a json-api source that is not selected is never requested (C17).
//
// Clock as in run.test.ts: DAY_1 is 2026-03-14T20:00:00Z, which is 2026-03-15 06:00 in the
// configured zone Etc/GMT-10 (UTC+10:00); DAY_2 is one day later. Both sources are due on both:
// never checked on DAY_1, and checked in an earlier slot on DAY_2 (docs/decisions/0009).
// Every name, place and host is invented; hosts are under .example.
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

const read = (path: string): string =>
  readFileSync(new URL(`../fixtures/${path}`, import.meta.url), 'utf8');

const canonicalText = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

const parsed = (text: string | undefined): Record<string, unknown> => {
  const value: unknown = JSON.parse(text ?? 'null');
  if (!isRecord(value)) throw new Error('expected a JSON object');
  return value;
};

const listOf = (value: unknown): ReadonlyArray<unknown> => (Array.isArray(value) ? value : []);

const textOf = (value: unknown): string => (typeof value === 'string' ? value : '?');

const DAY_1 = Date.UTC(2026, 2, 14, 20, 0, 0, 0);
const DAY_2 = DAY_1 + 86_400_000;

const NEWS_URL = 'https://ledger.harborvale.example/feed.xml';
const OFFICE_URL = 'https://office.quellmouth.example/api/posts?per_page=20';
const DESK_URL = 'https://desk.quellmouth.example/api/posts';
const NEWS_ETAG = '"ledger-5102"';
const OFFICE_ETAG = '"posts-7304"';

const EVIDENCE = 'state/evidence.json';
const HEALTH = 'state/health.json';
const MARKERS = 'state/markers.json';

const NEWS_BODY = read('run/feeds/news.xml.txt');
const POSTS_BODY = read('json-api/posts.json.txt');
const NEWS_RECORD = listOf(parsed(read('run/expected/evidence.json.txt'))['evidence'])[0];

const MAPPING = {
  items: '',
  key: 'id',
  url: 'link',
  title: 'title.rendered',
  text: 'content.rendered',
  published_at: 'date_gmt',
  published_at_is_utc: true,
};

const SOURCES = {
  tick_minutes: 30,
  time_zone: 'Etc/GMT-10',
  sources: [
    {
      id: 'src-news',
      status: 'active',
      adapter: 'feed',
      url: NEWS_URL,
      cadence_minutes: 30,
      authority: 'major_news',
      role_titles_apply: false,
    },
    {
      id: 'src-office',
      status: 'active',
      adapter: 'json-api',
      url: OFFICE_URL,
      cadence_minutes: 30,
      authority: 'official_office',
      role_titles_apply: true,
      json: MAPPING,
    },
    {
      id: 'src-desk',
      status: 'candidate',
      adapter: 'json-api',
      url: DESK_URL,
      cadence_minutes: 30,
      authority: 'secondary',
      role_titles_apply: false,
      json: MAPPING,
    },
  ],
};

function setup() {
  const fetcher = testFetcher(
    new Map<string, FetchAnswer>([
      [NEWS_URL, fetched(NEWS_BODY, NEWS_ETAG, null)],
      [OFFICE_URL, fetched(POSTS_BODY, OFFICE_ETAG, null)],
      [DESK_URL, fetched(POSTS_BODY, null, null)],
    ]),
  );
  const store = memoryStore([
    ['config/sources.json', canonicalText(SOURCES)],
    ['config/subject.json', read('run/config/subject.json')],
  ]);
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

/** Each source_failed line as 'source adapter error_class'. */
const failuresOf = (lines: ReadonlyArray<string>): ReadonlyArray<string> => {
  return linesOf(lines, 'source_failed').map((line) => {
    const fields = [line['source'], line['adapter'], line['error_class']];
    return fields.map(textOf).join(' ');
  });
};

/** The stored evidence records of one source, sorted by item key. */
const recordsOf = (env: Env, source: string): ReadonlyArray<unknown> => {
  const all = listOf(parsed(env.store.files.get(EVIDENCE))['evidence']);
  const keyOf = (record: unknown): string => (isRecord(record) ? textOf(record['item_key']) : '');
  const mine = all.filter((record) => isRecord(record) && record['source'] === source);
  return [...mine].sort((a, b) => keyOf(a).localeCompare(keyOf(b)));
};

/** The stored markers entry of one source. */
const markersOf = (env: Env, source: string): unknown => {
  const entries = listOf(parsed(env.store.files.get(MARKERS))['sources']);
  return entries.find((entry) => isRecord(entry) && entry['source'] === source);
};

const healthText = (officeSince: string, officeState: string): string => {
  return canonicalText({
    sources: [
      { since: '2026-03-15', source: 'src-news', state: 'ok' },
      { since: officeSince, source: 'src-office', state: officeState },
    ],
    version: 1,
  });
};

const NEEDLES = ['quellmouth', 'harborvale', 'mara quill', 'boathouse', 'posts-'];

const expectSafeLog = (lines: ReadonlyArray<string>): void => {
  for (const line of lines) {
    expect(allowListViolation(line), line).toBeNull();
    for (const needle of NEEDLES) expect(line.toLowerCase().includes(needle), needle).toBe(false);
  }
};

const office = (slug: string): string => `https://office.quellmouth.example/2026/03/${slug}/`;

describe('criterion 6: a feed source and a json-api source in one run', () => {
  it.effect('stores records from both and never fetches the candidate json-api source', () => {
    const env = setup();
    return Effect.gen(function* () {
      const summary = yield* runAt(env, DAY_1);
      // News: 2 items, 1 match. Office: 4 posts, 2 mention the subject (7301 and 7304).
      expect(summary).toEqual(summaryOf(2, 0, 6, 3, 3));
      expect(env.fetcher.requests).toEqual([
        { url: NEWS_URL, etag: null, lastModified: null },
        { url: OFFICE_URL, etag: null, lastModified: null },
      ]);
      expect(recordsOf(env, 'src-news')).toEqual([NEWS_RECORD]);
      expect(recordsOf(env, 'src-office')).toMatchObject([
        {
          authority: 'official_office',
          first_seen: '2026-03-15',
          item_key: '7301',
          match: 'name',
          published_at: '2026-03-14T08:30:00.000Z',
          source: 'src-office',
          title: 'Mara Quill visits the pier \u{2013} and the boathouse',
          url: office('pier-visit'),
        },
        {
          authority: 'official_office',
          first_seen: '2026-03-15',
          item_key: '7304',
          match: 'name',
          published_at: '2026-03-11T16:45:00.000Z',
          source: 'src-office',
          title: '',
          url: office('volunteers'),
        },
      ]);
      const written = env.store.writes.map((write) => write.text).join('\n');
      for (const text of ['<p>', '<strong>', '&#8211;', '&nbsp;', 'Harbour lights', 'Fenwick']) {
        expect(written.includes(text), text).toBe(false);
      }
      expect(env.store.files.get(HEALTH)).toBe(healthText('2026-03-15', 'ok'));
      expect(failuresOf(env.sink.lines)).toEqual([]);
      expectSafeLog(env.sink.lines);
    });
  });

  const malformed: ReadonlyArray<readonly [string, string]> = [
    ['an error object instead of the array', '{"code": "no_route", "message": "moved"}'],
    ['a truncated array', POSTS_BODY.slice(0, 900)],
    ['renamed key and link fields', '[{"ID": 7301, "permalink": "/p/7301", "title": "A"}]'],
  ];
  for (const [name, body] of malformed) {
    it.effect(`${name}: earlier records stay and health shows a format change`, () => {
      const env = setup();
      // Version 2 markers (docs/decisions/0009): checked at DAY_1's tick, and kept as it is
      // after the malformed answer of DAY_2.
      const officeMarkers = {
        checked: '2026-03-14T20:00:00.000Z',
        etag: OFFICE_ETAG,
        last_modified: null,
        source: 'src-office',
      };
      return Effect.gen(function* () {
        yield* runAt(env, DAY_1);
        const evidenceBefore = env.store.files.get(EVIDENCE);
        expect(markersOf(env, 'src-office')).toEqual(officeMarkers);
        env.fetcher.answers.set(OFFICE_URL, fetched(body, '"moved-1"', null));
        const linesBefore = env.sink.lines.length;

        const summary = yield* runAt(env, DAY_2);
        expect(summary).toEqual(summaryOf(2, 1, 2, 1, 0));
        expect(env.fetcher.requests.slice(2)).toEqual([
          { url: NEWS_URL, etag: NEWS_ETAG, lastModified: null },
          { url: OFFICE_URL, etag: OFFICE_ETAG, lastModified: null },
        ]);
        expect(env.store.files.get(EVIDENCE)).toBe(evidenceBefore);
        expect(recordsOf(env, 'src-office')).toHaveLength(2);
        expect(env.store.files.get(HEALTH)).toBe(healthText('2026-03-16', 'format_changed'));
        expect(markersOf(env, 'src-office')).toEqual(officeMarkers);
        const failures = failuresOf(env.sink.lines.slice(linesBefore));
        expect(failures).toEqual(['src-office json-api malformed']);
        expectSafeLog(env.sink.lines);
      });
    });
  }

  it.effect('an empty array the next day is a success with no items, not a failure', () => {
    const env = setup();
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      const evidenceBefore = env.store.files.get(EVIDENCE);
      env.fetcher.answers.set(OFFICE_URL, fetched('[]', '"posts-none"', null));
      const summary = yield* runAt(env, DAY_2);
      expect(summary).toEqual(summaryOf(2, 0, 2, 1, 0));
      expect(env.store.files.get(EVIDENCE)).toBe(evidenceBefore);
      expect(env.store.files.get(HEALTH)).toBe(healthText('2026-03-15', 'ok'));
      expect(failuresOf(env.sink.lines)).toEqual([]);
    });
  });
});
