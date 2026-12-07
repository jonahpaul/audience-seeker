// Cases of docs/decisions/0014 (the run) that tests/integration/run.keywords.test.ts leaves open:
// the terms of a permit source reach the feed path and both json-api paths (single answer and
// paged), not only the page and rendered-page paths. On each, an entry that mentions only a term
// is stored with `match: "keyword"` from a source with the terms and discarded from the same
// source without them, and an entry that names the subject is still a `name` record.
//
// Every name, term, place and host is invented; hosts are under .example.
import { describe, expect, it } from '@effect/vitest';
import { Effect, Layer } from 'effect';
import { TestClock } from 'effect/testing';

import { run } from '../../src/pipeline/run.js';
import { isRecord } from '../support/config-checks.js';
import {
  collectingSink,
  fetched,
  memoryStore,
  testFetcher,
  type FetchAnswer,
} from '../support/run-layers.js';

const canonicalText = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

const AT = Date.UTC(2026, 4, 9, 9, 0, 0, 0);
const EVIDENCE = 'state/evidence.json';
const TERMS: ReadonlyArray<string> = ['quayside lantern walk', 'Ferrow Gala'];

const SUBJECT = canonicalText({ names: ['Tobin Ashgrove'], role_titles: [], excerpt_chars: 280 });

// ---------------------------------------------------------------------------------------
// The three bodies, each with one entry per kind: the subject, a term only, neither.
// ---------------------------------------------------------------------------------------

const FEED_URL = 'https://permits.brackenford.example/feed.xml';
const FEED_BODY = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Invented permit notices</title>
    <item>
      <title>Tobin Ashgrove applies for a stall</title>
      <link>https://permits.brackenford.example/n/1</link>
      <description>Market stall on the green.</description>
    </item>
    <item>
      <title>Road closure</title>
      <link>https://permits.brackenford.example/n/2</link>
      <description>For the Quayside Lantern Walk on Friday.</description>
    </item>
    <item>
      <title>Bench repair</title>
      <link>https://permits.brackenford.example/n/3</link>
      <description>On the east path.</description>
    </item>
  </channel>
</rss>
`;

const JSON_URL = 'https://permits.brackenford.example/api/applications';
const JSON_BODY = JSON.stringify({
  data: [
    { id: 'j-1', title: 'Tobin Ashgrove applies for a stall' },
    { id: 'j-2', title: 'Marquee for the FERROW GALA' },
    { id: 'j-3', title: 'Bench repair' },
  ],
});

const P1 = 'https://permits.brackenford.example/v1/applications?page=1';
const P2 = 'https://permits.brackenford.example/v1/applications?page=2';
const PAGE_1 = JSON.stringify({
  data: [{ id: 'p-1', title: 'Tobin Ashgrove applies for a stall' }],
  next: P2,
});
const PAGE_2 = JSON.stringify({
  data: [
    { id: 'p-2', title: 'Road closure for the quayside lantern walk' },
    { id: 'p-3', title: 'Bench repair' },
  ],
  next: null,
});

interface PathCase {
  readonly label: string;
  readonly source: Readonly<Record<string, unknown>>;
  readonly answers: ReadonlyArray<readonly [string, FetchAnswer]>;
  /** The title of the entry that mentions only a term. */
  readonly termTitle: string;
}

const base = {
  id: 'src-permits',
  status: 'active',
  cadence_minutes: 60,
  authority: 'permit',
  role_titles_apply: false,
};

const CASES: ReadonlyArray<PathCase> = [
  {
    label: 'feed',
    source: { ...base, adapter: 'feed', url: FEED_URL },
    answers: [[FEED_URL, fetched(FEED_BODY)]],
    termTitle: 'Road closure',
  },
  {
    label: 'json-api, one answer',
    source: {
      ...base,
      adapter: 'json-api',
      url: JSON_URL,
      json: { items: 'data', key: 'id', title: 'title' },
    },
    answers: [[JSON_URL, fetched(JSON_BODY)]],
    termTitle: 'Marquee for the FERROW GALA',
  },
  {
    label: 'json-api, paged',
    source: {
      ...base,
      adapter: 'json-api',
      url: P1,
      json: { items: 'data', key: 'id', title: 'title', next: 'next', max_pages: 3 },
    },
    answers: [
      [P1, fetched(PAGE_1)],
      [P2, fetched(PAGE_2)],
    ],
    termTitle: 'Road closure for the quayside lantern walk',
  },
];

function setup(path: PathCase, terms: ReadonlyArray<string> | null) {
  const source = terms === null ? path.source : { ...path.source, also_match: terms };
  const fetcher = testFetcher(new Map<string, FetchAnswer>(path.answers));
  const store = memoryStore([
    [
      'config/sources.json',
      canonicalText({ tick_minutes: 30, time_zone: 'Etc/UTC', sources: [source] }),
    ],
    ['config/subject.json', SUBJECT],
  ]);
  const sink = collectingSink();
  return { fetcher, store, sink, layer: Layer.mergeAll(fetcher.layer, store.layer, sink.layer) };
}
type Env = ReturnType<typeof setup>;

const runOnce = (env: Env) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(AT);
    return yield* Effect.provide(run, env.layer);
  });

/** Each stored record as 'match title', sorted. */
const matchesOf = (env: Env): ReadonlyArray<string> => {
  const text = env.store.files.get(EVIDENCE);
  if (text === undefined) return [];
  const value: unknown = JSON.parse(text);
  const list: ReadonlyArray<unknown> =
    isRecord(value) && Array.isArray(value['evidence']) ? value['evidence'] : [];
  return list
    .filter(isRecord)
    .map((record) => `${String(record['match'])} ${String(record['title'])}`)
    .sort();
};

for (const path of CASES) {
  describe(`the terms reach the ${path.label} path (0014, criterion 3)`, () => {
    it.effect(
      'an entry that mentions only a term is a keyword record with the terms, and discarded without them',
      () => {
        const withTerms = setup(path, TERMS);
        const without = setup(path, null);
        return Effect.gen(function* () {
          const kept = yield* runOnce(withTerms);
          expect(kept).toEqual({ sources: 1, failed: 0, items: 3, matched: 2, stored: 2 });
          expect(matchesOf(withTerms)).toEqual([
            `keyword ${path.termTitle}`,
            'name Tobin Ashgrove applies for a stall',
          ]);

          const discarded = yield* runOnce(without);
          expect(discarded).toEqual({ sources: 1, failed: 0, items: 3, matched: 1, stored: 1 });
          expect(matchesOf(without)).toEqual(['name Tobin Ashgrove applies for a stall']);
          const written = without.store.writes.map((write) => write.text).join('\n');
          expect(written.includes(path.termTitle)).toBe(false);
        });
      },
    );
  });
}
