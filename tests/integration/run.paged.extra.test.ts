// Cases of docs/decisions/0010 (the run) that tests/integration/run.paged.test.ts leaves open:
// - next addresses compared by their parsed scheme, host and port, not by their text: an
//   explicit :443, an upper-case scheme or host is the same host and port;
// - an `@` in the authority with empty user information is still user information;
// - a loop is found on the parsed address: another letter case of the host, or the same
//   address with a fragment, is the address already requested;
// - a "not modified" answer, which no unconditional request should get, keeps nothing;
// - only keys of earlier pages are ignored: a key repeated on one page is read as in 0008;
// - next-address forms judged by the host the URL parser gives (a backslash, a percent-encoded
//   or numeric host, an IPv6 host, a trailing dot), each checked against the platform parser;
// - the time budget of rule 8 (criterion 11), with a fetcher that moves the test clock.
//
// Every name, place and host is invented; hosts are under .example, and the numeric hosts are
// in documentation ranges (192.0.2.0/24, 2001:db8::/32).
import { describe, expect, it } from '@effect/vitest';
import { Duration, Effect, Layer } from 'effect';
import { TestClock } from 'effect/testing';

import { run } from '../../src/pipeline/run.js';
import { Fetcher, type FetchRequest } from '../../src/services/fetcher.js';
import { isRecord } from '../support/config-checks.js';
import {
  collectingSink,
  fetched,
  fetchFailure,
  linesOf,
  memoryStore,
  NOT_MODIFIED,
  testFetcher,
  type FetchAnswer,
} from '../support/run-layers.js';

const canonicalText = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

const AT = Date.UTC(2026, 4, 9, 9, 0, 0, 0);
const HOST = 'https://agenda.brackenford.example';
const P1 = `${HOST}/v1/events?page=1`;
const P2 = `${HOST}/v1/events?page=2`;
const MARKERS = 'state/markers.json';
const EVIDENCE = 'state/evidence.json';

const CONFIG = canonicalText({
  tick_minutes: 30,
  time_zone: 'Etc/UTC',
  sources: [
    {
      id: 'src-agenda',
      status: 'active',
      adapter: 'json-api',
      url: P1,
      cadence_minutes: 60,
      authority: 'organizer_first_party',
      role_titles_apply: false,
      json: { items: 'data', key: 'id', title: 'title', next: 'next', max_pages: 5 },
    },
  ],
});

const SUBJECT = canonicalText({ names: ['Tobin Ashgrove'], role_titles: [], excerpt_chars: 280 });

const page = (data: ReadonlyArray<unknown>, next: string | null): string =>
  JSON.stringify({ data, next });

const A1 = { id: 'a-1', title: 'Tobin Ashgrove opens the orchard fair' };
const A2 = { id: 'a-2', title: 'Tobin Ashgrove at the mill' };

function setup(answers: Map<string, FetchAnswer>) {
  const fetcher = testFetcher(answers);
  const store = memoryStore([
    ['config/sources.json', CONFIG],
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

const urlsOf = (env: Env): ReadonlyArray<string> => env.fetcher.requests.map((r) => r.url);

const failuresOf = (env: Env): ReadonlyArray<string> =>
  linesOf(env.sink.lines, 'source_failed').map((line) => String(line['error_class']));

const markersEntries = (env: Env): ReadonlyArray<unknown> => {
  const text = env.store.files.get(MARKERS);
  if (text === undefined) return [];
  const value: unknown = JSON.parse(text);
  return isRecord(value) && Array.isArray(value['sources']) ? value['sources'] : [];
};

const evidenceCount = (env: Env): number => {
  const text = env.store.files.get(EVIDENCE);
  if (text === undefined) return 0;
  const value: unknown = JSON.parse(text);
  return isRecord(value) && Array.isArray(value['evidence']) ? value['evidence'].length : 0;
};

/** Nothing of the run kept for the source: no record, no markers entry, one failure line. */
const expectNothingKept = (env: Env, errorClass: string): void => {
  expect(failuresOf(env)).toEqual([errorClass]);
  expect(markersEntries(env)).toEqual([]);
  expect(evidenceCount(env)).toBe(0);
};

describe('a next address is compared by its parsed scheme, host and port (0010)', () => {
  const sameHostAndPort: ReadonlyArray<readonly [label: string, next: string, requested: string]> =
    [
      ['an explicit default port', `https://agenda.brackenford.example:443/v1/events?page=2`, P2],
      ['an upper-case scheme', `HTTPS://agenda.brackenford.example/v1/events?page=2`, P2],
      ['an upper-case host', `https://AGENDA.Brackenford.example/v1/events?page=2`, P2],
    ];
  for (const [label, next, requested] of sameHostAndPort) {
    it.effect(`${label}: followed, as the parsed address`, () => {
      const env = setup(
        new Map<string, FetchAnswer>([
          [P1, fetched(page([A1], next))],
          [P2, fetched(page([A2], null))],
        ]),
      );
      return Effect.gen(function* () {
        const summary = yield* runOnce(env);
        expect(summary.failed).toBe(0);
        expect(urlsOf(env)).toEqual([P1, requested]);
        expect(evidenceCount(env)).toBe(2);
      });
    });
  }

  for (const next of [
    `https://@agenda.brackenford.example/v1/events?page=2`,
    `https://:@agenda.brackenford.example/v1/events?page=2`,
  ]) {
    it.effect(`an empty user information is still user information: ${next}`, () => {
      const env = setup(
        new Map<string, FetchAnswer>([
          [P1, fetched(page([A1], next))],
          [P2, fetched(page([A2], null))],
        ]),
      );
      return Effect.gen(function* () {
        yield* runOnce(env);
        expect(urlsOf(env)).toEqual([P1]);
        expectNothingKept(env, 'malformed');
      });
    });
  }
});

describe('a loop is found on the parsed address (0010)', () => {
  const loops: ReadonlyArray<readonly [label: string, next: string]> = [
    [
      'the first page with an upper-case host',
      `https://AGENDA.brackenford.example/v1/events?page=1`,
    ],
    ['the second page with a fragment', `${P2}#more`],
  ];
  for (const [label, next] of loops) {
    it.effect(`${label}: malformed, with no second request to it`, () => {
      const env = setup(
        new Map<string, FetchAnswer>([
          [P1, fetched(page([A1], P2))],
          [P2, fetched(page([A2], next))],
          [`${P2}#more`, fetched(page([], null))],
        ]),
      );
      return Effect.gen(function* () {
        yield* runOnce(env);
        expect(urlsOf(env)).toEqual([P1, P2]);
        expectNothingKept(env, 'malformed');
      });
    });
  }
});

describe('a paged source answered "not modified" (0010)', () => {
  it.effect('keeps nothing: the request carried no validator, so the answer is not usable', () => {
    const env = setup(
      new Map<string, FetchAnswer>([
        [P1, fetched(page([A1], P2))],
        [P2, NOT_MODIFIED],
      ]),
    );
    return Effect.gen(function* () {
      const summary = yield* runOnce(env);
      expect(summary).toMatchObject({ failed: 1, items: 0, matched: 0, stored: 0 });
      expect(urlsOf(env)).toEqual([P1, P2]);
      expectNothingKept(env, 'internal');
    });
  });
});

describe('only keys of earlier pages are ignored (0010)', () => {
  it.effect('a key repeated on one page is counted as in 0008', () => {
    const again = { id: 'a-1', title: 'Tobin Ashgrove opens the orchard fair' };
    const env = setup(
      new Map<string, FetchAnswer>([
        [P1, fetched(page([A1, again], P2))],
        [P2, fetched(page([A1, A2], null))],
      ]),
    );
    return Effect.gen(function* () {
      const summary = yield* runOnce(env);
      // Page 1 gives two items with one key; page 2's a-1 is ignored and a-2 is counted.
      expect(summary).toMatchObject({ failed: 0, items: 3 });
      expect(evidenceCount(env)).toBe(2);
    });
  });
});

// ---------------------------------------------------------------------------------------
// Next-address forms, judged by the host the URL parser gives (0010, criterion 6).
// Each parsed host below was checked with the platform's URL parser.
// ---------------------------------------------------------------------------------------

describe('a next address is judged by the host the parser gives (0010)', () => {
  // [label, next as written, the host the parser gives, the address it parses to]
  const refused: ReadonlyArray<readonly [string, string, string, string]> = [
    [
      'a backslash before an @ (the parser ends the host at the backslash)',
      'https://mirror.tormaven.example\\@agenda.brackenford.example/p2',
      'mirror.tormaven.example',
      'https://mirror.tormaven.example/@agenda.brackenford.example/p2',
    ],
    [
      'a percent-encoded other host',
      'https://mirror%2Etormaven.example/p2',
      'mirror.tormaven.example',
      'https://mirror.tormaven.example/p2',
    ],
    ['a numeric IPv4 host', 'https://192.0.2.7/p2', '192.0.2.7', 'https://192.0.2.7/p2'],
    [
      'an IPv4 host written as one decimal number',
      'https://3221225991/p2',
      '192.0.2.7',
      'https://192.0.2.7/p2',
    ],
    ['an IPv6 host', 'https://[2001:db8::7]/p2', '[2001:db8::7]', 'https://[2001:db8::7]/p2'],
    [
      'the source host with a trailing dot',
      'https://agenda.brackenford.example./p2',
      'agenda.brackenford.example.',
      'https://agenda.brackenford.example./p2',
    ],
    [
      'the source host with a percent-encoded trailing dot',
      'https://agenda.brackenford.example%2E/p2',
      'agenda.brackenford.example.',
      'https://agenda.brackenford.example./p2',
    ],
  ];

  for (const [label, next, host, parsed] of refused) {
    it.effect(`${label}: malformed, with one request, to page 1`, () => {
      // The expectation rests on what the parser gives; this states it.
      expect(URL.parse(next)?.hostname).toBe(host);
      expect(URL.parse(next)?.href).toBe(parsed);
      const env = setup(
        new Map<string, FetchAnswer>([
          [P1, fetched(page([A1], next))],
          [next, fetched(page([A2], null))],
          [parsed, fetched(page([A2], null))],
        ]),
      );
      return Effect.gen(function* () {
        yield* runOnce(env);
        expect(urlsOf(env)).toEqual([P1]);
        expectNothingKept(env, 'malformed');
      });
    });
  }

  // [label, next as written, the address requested: the parsed one, on the source host]
  const followed: ReadonlyArray<readonly [string, string, string]> = [
    [
      'a path that holds an @',
      'https://agenda.brackenford.example/p2@x',
      'https://agenda.brackenford.example/p2@x',
    ],
    [
      'the source host percent-encoded (the parser decodes it to the source host)',
      'https://agenda.brackenford%2Eexample/p2',
      'https://agenda.brackenford.example/p2',
    ],
    [
      'the source host, a backslash, then an @ and another name (the rest is the path)',
      'https://agenda.brackenford.example\\@mirror.tormaven.example/p2',
      'https://agenda.brackenford.example/@mirror.tormaven.example/p2',
    ],
  ];

  for (const [label, next, requested] of followed) {
    it.effect(`${label}: followed, to the parsed address`, () => {
      expect(URL.parse(next)?.hostname).toBe('agenda.brackenford.example');
      expect(URL.parse(next)?.href).toBe(requested);
      const env = setup(
        new Map<string, FetchAnswer>([
          [P1, fetched(page([A1], next))],
          [requested, fetched(page([A2], null))],
        ]),
      );
      return Effect.gen(function* () {
        const summary = yield* runOnce(env);
        expect(summary.failed).toBe(0);
        expect(urlsOf(env)).toEqual([P1, requested]);
        expect(evidenceCount(env)).toBe(2);
      });
    });
  }
});

// ---------------------------------------------------------------------------------------
// The time budget (0010, rule 8 and criterion 11).
// ---------------------------------------------------------------------------------------

const NOTES_URL = 'https://notes.brackenford.example/api/posts';
const pageAt = (n: number): string => `${HOST}/v1/events?page=${n}`;

const PAGED_SOURCE = {
  id: 'src-agenda',
  status: 'active',
  adapter: 'json-api',
  url: pageAt(1),
  cadence_minutes: 60,
  authority: 'organizer_first_party',
  role_titles_apply: false,
  json: { items: 'data', key: 'id', title: 'title', next: 'next', max_pages: 5 },
};

const NOTES_SOURCE = {
  id: 'src-notes',
  status: 'active',
  adapter: 'json-api',
  url: NOTES_URL,
  cadence_minutes: 60,
  authority: 'official_office',
  role_titles_apply: false,
  json: { items: 'data', key: 'id', title: 'title' },
};

const NOTES_BODY = JSON.stringify({ data: [{ id: 'n-1', title: 'Tobin Ashgrove writes' }] });

/** A fetcher that answers from a map and moves the test clock by each address's seconds. */
function timedFetcher(
  answers: ReadonlyMap<string, FetchAnswer>,
  seconds: ReadonlyMap<string, number>,
) {
  const requests: Array<string> = [];
  const fetch = (request: FetchRequest) =>
    Effect.gen(function* () {
      requests.push(request.url);
      yield* TestClock.adjust(Duration.millis((seconds.get(request.url) ?? 0) * 1000));
      const found = answers.get(request.url);
      if (found === undefined) return yield* Effect.fail(fetchFailure('network'));
      if (found._tag === 'FetchFailure') return yield* Effect.fail(found);
      return found;
    });
  return { requests, layer: Layer.succeed(Fetcher, { fetch }) };
}

/**
 * A run over the given sources. `pages` lists the paged listing's pages as the seconds each
 * takes; each names the next, and the last ends the listing. `notesSeconds` is the time the
 * unpaged source's single answer takes.
 */
function timedSetup(
  sources: ReadonlyArray<unknown>,
  pages: ReadonlyArray<number>,
  notesSeconds = 0,
) {
  const answers = new Map<string, FetchAnswer>([[NOTES_URL, fetched(NOTES_BODY)]]);
  const seconds = new Map<string, number>([[NOTES_URL, notesSeconds]]);
  pages.forEach((took, i) => {
    const n = i + 1;
    const next = n < pages.length ? pageAt(n + 1) : null;
    answers.set(
      pageAt(n),
      fetched(page([{ id: `t-${n}`, title: `Tobin Ashgrove, day ${n}` }], next)),
    );
    seconds.set(pageAt(n), took);
  });
  const fetcher = timedFetcher(answers, seconds);
  const config = canonicalText({ tick_minutes: 30, time_zone: 'Etc/UTC', sources });
  const store = memoryStore([
    ['config/sources.json', config],
    ['config/subject.json', SUBJECT],
  ]);
  const sink = collectingSink();
  return { fetcher, store, sink, layer: Layer.mergeAll(fetcher.layer, store.layer, sink.layer) };
}
type TimedEnv = ReturnType<typeof timedSetup>;

const runTimed = (env: TimedEnv) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(AT);
    return yield* Effect.provide(run, env.layer);
  });

const sourcesOf = (
  store: TimedEnv['store'],
  path: string,
  field: string,
): ReadonlyArray<string> => {
  const text = store.files.get(path);
  if (text === undefined) return [];
  const value: unknown = JSON.parse(text);
  const list: ReadonlyArray<unknown> =
    isRecord(value) && Array.isArray(value[field]) ? value[field] : [];
  return list.map((entry) => (isRecord(entry) ? String(entry['source']) : '?'));
};

const healthOf = (env: TimedEnv): ReadonlyArray<string> => {
  const text = env.store.files.get('state/health.json');
  if (text === undefined) return [];
  const value: unknown = JSON.parse(text);
  const list: ReadonlyArray<unknown> =
    isRecord(value) && Array.isArray(value['sources']) ? value['sources'] : [];
  return list.map((row) =>
    isRecord(row) ? `${String(row['source'])} ${String(row['state'])}` : '?',
  );
};

const timedFailures = (env: TimedEnv): ReadonlyArray<string> =>
  linesOf(env.sink.lines, 'source_failed').map(
    (line) => `${String(line['source'])} ${String(line['error_class'])}`,
  );

describe('the time budget of a paged source (0010, rule 8, criterion 11)', () => {
  it.effect('pages of 70 s: the third is requested (140 s), the fourth is not (210 s)', () => {
    const env = timedSetup([PAGED_SOURCE, NOTES_SOURCE], [70, 70, 70, 70]);
    return Effect.gen(function* () {
      const summary = yield* runTimed(env);
      expect(env.fetcher.requests).toEqual([pageAt(1), pageAt(2), pageAt(3), NOTES_URL]);
      // All or nothing: the cut listing counts nothing; the unpaged source is stored.
      expect(summary).toEqual({ sources: 2, failed: 1, items: 1, matched: 1, stored: 1 });
      expect(timedFailures(env)).toEqual(['src-agenda timeout']);
      expect(healthOf(env)).toEqual(['src-agenda failing', 'src-notes ok']);
      expect(sourcesOf(env.store, EVIDENCE, 'evidence')).toEqual(['src-notes']);
      expect(sourcesOf(env.store, MARKERS, 'sources')).toEqual(['src-notes']);
    });
  });

  it.effect('pages that together take 179 s before a further page: ok', () => {
    const env = timedSetup([PAGED_SOURCE], [100, 79, 0]);
    return Effect.gen(function* () {
      const summary = yield* runTimed(env);
      expect(env.fetcher.requests).toEqual([pageAt(1), pageAt(2), pageAt(3)]);
      expect(summary).toEqual({ sources: 1, failed: 0, items: 3, matched: 3, stored: 3 });
      expect(sourcesOf(env.store, MARKERS, 'sources')).toEqual(['src-agenda']);
    });
  });

  it.effect('exactly 180 s used before a further page: cut, with timeout', () => {
    const env = timedSetup([PAGED_SOURCE], [100, 80, 0]);
    return Effect.gen(function* () {
      const summary = yield* runTimed(env);
      expect(env.fetcher.requests).toEqual([pageAt(1), pageAt(2)]);
      expect(summary).toEqual({ sources: 1, failed: 1, items: 0, matched: 0, stored: 0 });
      expect(timedFailures(env)).toEqual(['src-agenda timeout']);
      expect(healthOf(env)).toEqual(['src-agenda failing']);
      expect(sourcesOf(env.store, EVIDENCE, 'evidence')).toEqual([]);
      expect(sourcesOf(env.store, MARKERS, 'sources')).toEqual([]);
    });
  });

  it.effect(
    'an unpaged answer of 300 s is not cut, nor does it count against a paged source',
    () => {
      // The paged source's budget starts just before its own first request, not at the run's start.
      const env = timedSetup([NOTES_SOURCE, PAGED_SOURCE], [70, 70, 0], 300);
      return Effect.gen(function* () {
        const summary = yield* runTimed(env);
        expect(env.fetcher.requests).toEqual([NOTES_URL, pageAt(1), pageAt(2), pageAt(3)]);
        expect(summary).toEqual({ sources: 2, failed: 0, items: 4, matched: 4, stored: 4 });
        expect(timedFailures(env)).toEqual([]);
        expect(sourcesOf(env.store, MARKERS, 'sources')).toEqual(['src-agenda', 'src-notes']);
      });
    },
  );
});
