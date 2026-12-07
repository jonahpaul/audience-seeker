// docs/decisions/0016, rule 7, at the last of the keyed checks: a credential's value that appears
// only in a record as it would be stored (the title and the text joined and cleaned into the
// excerpt) is refused whole, even when that record's entry is too old and would be dropped. The
// fields as read, and the body, do not hold the value, so only the record check can see it.
//
// And the limit on a paged JSON listing (0010): entries are dropped by age on every page, and an
// entry whose key appeared on an earlier page is ignored as before, so its first copy decides.
// Every name and host is invented; hosts are under .example; the value is made up.
import { readFileSync } from 'node:fs';

import { describe, expect, it } from '@effect/vitest';
import { Effect, Layer } from 'effect';
import { TestClock } from 'effect/testing';

import { run } from '../../src/pipeline/run.js';
import { Credentials } from '../../src/services/credentials.js';
import {
  collectingSink,
  fetched,
  linesOf,
  memoryStore,
  testCredentials,
  testFetcher,
  type FetchAnswer,
} from '../support/run-layers.js';

const START = Date.UTC(2026, 2, 14, 20, 0, 0, 0);
const URL_ = 'https://tickets.larkfield.example/api/v2/events?size=20';
const VARIABLE = 'LARKFIELD_TICKETS_KEY';
// Two halves joined by one space: only cleaning `${title}\n${text}` brings them together.
const VALUE = 'Qv7Lw2 Zr9Kt4';
const [FIRST, SECOND] = VALUE.split(' ');

const SUBJECT = readFileSync(
  new URL('../fixtures/run/config/subject.json', import.meta.url),
  'utf8',
);

const CONFIG = `${JSON.stringify(
  {
    tick_minutes: 30,
    time_zone: 'Etc/GMT-10',
    sources: [
      {
        id: 'src-tickets',
        status: 'active',
        adapter: 'json-api',
        url: URL_,
        cadence_minutes: 60,
        authority: 'organizer_first_party',
        role_titles_apply: false,
        credential_env: VARIABLE,
        credential_param: 'apikey',
        max_age_days: 30,
        json: {
          items: 'results',
          key: 'id',
          title: 'name',
          text: 'info',
          published_at: 'published',
          published_at_is_utc: false,
        },
      },
    ],
  },
  null,
  2,
)}\n`;

const RECENT = {
  id: 't-301',
  name: 'Mara Quill at the Corn Hall',
  info: 'Talk.',
  published: '2026-03-10T09:00:00Z',
};

const bodyWith = (published: string): string =>
  JSON.stringify({
    results: [
      RECENT,
      {
        id: 't-302',
        name: `Mara Quill reads code ${FIRST ?? ''}`,
        info: `${SECOND ?? ''} aloud.`,
        published,
      },
    ],
  });

const runWith = (body: string) => {
  const fetcher = testFetcher(new Map<string, FetchAnswer>([[URL_, fetched(body)]]));
  const store = memoryStore([
    ['config/sources.json', CONFIG],
    ['config/subject.json', SUBJECT],
  ]);
  const sink = collectingSink();
  const credentials = testCredentials(new Map([[VARIABLE, VALUE]]));
  const layer = Layer.mergeAll(
    fetcher.layer,
    store.layer,
    sink.layer,
    Layer.succeed(Credentials, { get: credentials.get }),
  );
  return Effect.gen(function* () {
    yield* TestClock.setTime(START);
    const summary = yield* Effect.provide(run, layer);
    return { summary, store, sink };
  });
};

describe('rule 7: the stored-form check still sees a too-old entry', () => {
  it('the body does not hold the value; only the joined, cleaned text does', () => {
    const body = bodyWith('2025-11-01T09:00:00Z');
    expect(body.includes(VALUE)).toBe(false);
    expect(body.includes(encodeURIComponent(VALUE))).toBe(false);
  });

  it.effect('control: the entry inside the limit makes the answer malformed', () =>
    Effect.gen(function* () {
      const { summary } = yield* runWith(bodyWith('2026-03-11T09:00:00Z'));
      expect(summary).toEqual({ sources: 1, failed: 1, items: 0, matched: 0, stored: 0 });
    }),
  );

  it.effect('the same entry too old: still malformed, nothing stored, nothing counted', () =>
    Effect.gen(function* () {
      const { summary, store, sink } = yield* runWith(bodyWith('2025-11-01T09:00:00Z'));
      expect(summary).toEqual({ sources: 1, failed: 1, items: 0, matched: 0, stored: 0 });
      const failed = linesOf(sink.lines, 'source_failed');
      expect(failed.map((line) => line['error_class'])).toEqual(['malformed']);
      expect(linesOf(sink.lines, 'run_finished')[0]).not.toHaveProperty('too_old');
      const written = store.writes.map((write) => write.text).join('\n');
      expect(written.includes('Corn Hall')).toBe(false);
      expect(written.includes(VALUE)).toBe(false);
    }),
  );
});

// ---------------------------------------------------------------------------------------
// A paged JSON listing with an age limit (0010 and 0016).
// ---------------------------------------------------------------------------------------

const PAGED_URL = 'https://notes.thornwick.example/api/notes?page=1';
const PAGE_2_URL = 'https://notes.thornwick.example/api/notes?page=2';

const pagedConfig = (limit: number | null): string =>
  `${JSON.stringify(
    {
      tick_minutes: 30,
      time_zone: 'Etc/GMT-10',
      sources: [
        {
          id: 'src-paged',
          status: 'active',
          adapter: 'json-api',
          url: PAGED_URL,
          cadence_minutes: 30,
          authority: 'secondary',
          role_titles_apply: false,
          ...(limit === null ? {} : { max_age_days: limit }),
          json: {
            items: 'data',
            key: 'id',
            title: 'title',
            published_at: 'published',
            published_at_is_utc: false,
            next: 'next',
            max_pages: 3,
          },
        },
      ],
    },
    null,
    2,
  )}\n`;

const note = (id: string, title: string, published: string) => ({ id, title, published });

// With a 30-day limit at START the edge is 2026-02-12T20:00:00Z.
const PAGE_1 = JSON.stringify({
  data: [
    note('p-01', 'Mara Quill opens the net loft', '2026-03-10T09:00:00Z'), // inside
    note('p-02', 'Mara Quill at the frost market', '2026-01-05T09:00:00Z'), // too old
  ],
  next: PAGE_2_URL,
});
const PAGE_2 = JSON.stringify({
  data: [
    note('p-03', 'Mara Quill at the harvest supper', '2025-10-01T09:00:00Z'), // too old
    note('p-04', 'Mara Quill rings the quay bell', '2026-03-12T09:00:00Z'), // inside
    // The key of page 1's too-old entry again, now recent and with a new title. processPages
    // skips an item whose key appeared on an earlier page before anything else looks at it,
    // so it is not counted in `items` and the page-1 copy decides: too old, so p-02 is dropped
    // with the limit and stored with the page-1 title without it.
    note('p-02', 'Mara Quill at the spring market', '2026-03-13T09:00:00Z'),
  ],
});

const pagedRun = (limit: number | null) => {
  const fetcher = testFetcher(
    new Map<string, FetchAnswer>([
      [PAGED_URL, fetched(PAGE_1)],
      [PAGE_2_URL, fetched(PAGE_2)],
    ]),
  );
  const store = memoryStore([
    ['config/sources.json', pagedConfig(limit)],
    ['config/subject.json', SUBJECT],
  ]);
  const sink = collectingSink();
  return Effect.gen(function* () {
    yield* TestClock.setTime(START);
    const summary = yield* Effect.provide(
      run,
      Layer.mergeAll(fetcher.layer, store.layer, sink.layer),
    );
    return { summary, store, sink, fetcher };
  });
};

/** The stored records as [item_key, title], sorted by key. */
const storedOf = (text: string | undefined): ReadonlyArray<readonly [unknown, unknown]> => {
  const parsed: unknown = JSON.parse(text ?? '{"evidence":[]}');
  const list: unknown =
    typeof parsed === 'object' && parsed !== null ? Reflect.get(parsed, 'evidence') : [];
  if (!Array.isArray(list)) return [];
  const rows: ReadonlyArray<unknown> = list;
  return rows
    .filter((row): row is Record<string, unknown> => typeof row === 'object' && row !== null)
    .map((row) => [row['item_key'], row['title']] as const)
    .sort((a, b) => String(a[0]).localeCompare(String(b[0])));
};

describe('a paged JSON listing with an age limit', () => {
  it.effect('drops the too-old entries of every page; the first copy of a key decides', () =>
    Effect.gen(function* () {
      const { summary, store, sink, fetcher } = yield* pagedRun(30);
      expect(fetcher.requests.map((request) => request.url)).toEqual([PAGED_URL, PAGE_2_URL]);
      // Items: p-01, p-02 (page 1), p-03, p-04 (page 2); the second p-02 is not counted.
      expect(summary).toStrictEqual({
        sources: 1,
        failed: 0,
        items: 4,
        matched: 2,
        stored: 2,
        tooOld: 2,
      });
      expect(storedOf(store.files.get('state/evidence.json'))).toEqual([
        ['p-01', 'Mara Quill opens the net loft'],
        ['p-04', 'Mara Quill rings the quay bell'],
      ]);
      const finished = linesOf(sink.lines, 'run_finished');
      expect(finished).toHaveLength(1);
      expect(finished[0]).toMatchObject({ items: 4, matched: 2, stored: 2, too_old: 2 });
      expect(linesOf(sink.lines, 'source_failed')).toEqual([]);
      const written = store.writes.map((write) => write.text).join('\n');
      for (const text of ['frost market', 'harvest supper', 'spring market']) {
        expect(written.includes(text), text).toBe(false);
      }
    }),
  );

  it.effect('control: the same pages without the limit store every matching entry', () =>
    Effect.gen(function* () {
      const { summary, store, sink } = yield* pagedRun(null);
      expect(summary).toStrictEqual({ sources: 1, failed: 0, items: 4, matched: 4, stored: 4 });
      // p-02 is stored as page 1 wrote it: the later copy is ignored.
      expect(storedOf(store.files.get('state/evidence.json'))).toEqual([
        ['p-01', 'Mara Quill opens the net loft'],
        ['p-02', 'Mara Quill at the frost market'],
        ['p-03', 'Mara Quill at the harvest supper'],
        ['p-04', 'Mara Quill rings the quay bell'],
      ]);
      const finished = linesOf(sink.lines, 'run_finished');
      expect(finished).toHaveLength(1);
      expect(Object.keys(finished[0] ?? {})).not.toContain('too_old');
    }),
  );
});
