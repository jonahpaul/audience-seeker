// Cases of docs/decisions/0015 that tests/integration/run.credential.test.ts leaves open:
// - `url_template` together with `next` paging on a source without a key: every page's entries
//   get built addresses;
// - a keyed source sends and stores ETag and Last-Modified like any other ("Settled"), and a
//   "not modified" answer keeps its state;
// - other ways an answer can repeat the value (rule 5): in a validator, which would otherwise
//   be stored in markers.json; percent-encoded in the body; and in a field only after the JSON
//   parser or the plain-text step decodes it. Each is `malformed` and nothing of it is kept;
// - an empty value from the service is `credential_missing` (rule 3: an empty value is unusable);
// - since "Added after the review": a value that cleaning (NFKC, invisible characters removed)
//   would store as the value, and a value found after up to three rounds of percent-decoding in
//   either letter case of the hex digits, in the body, an entry's address or a validator.
//
// Clock and subject as in run.credential.test.ts. Every name, place and host is invented; hosts
// are under .example. Values are assembled at run time.
import { readFileSync } from 'node:fs';

import { describe, expect, it } from '@effect/vitest';
import { Effect, Layer } from 'effect';
import { TestClock } from 'effect/testing';

import { run } from '../../src/pipeline/run.js';
import { Credentials } from '../../src/services/credentials.js';
import { inventToken, isRecord } from '../support/config-checks.js';
import {
  collectingSink,
  fetched,
  linesOf,
  memoryStore,
  NOT_MODIFIED,
  testCredentials,
  testFetcher,
  type FetchAnswer,
} from '../support/run-layers.js';

type JsonObject = Record<string, unknown>;

const read = (path: string): string =>
  readFileSync(new URL(`../fixtures/${path}`, import.meta.url), 'utf8');

const canonicalText = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

const listOf = (value: unknown): ReadonlyArray<unknown> => (Array.isArray(value) ? value : []);

const DAY_1 = Date.UTC(2026, 2, 14, 20, 0, 0, 0);
const DAY_2 = DAY_1 + 86_400_000;
const DAY_1_TICK = '2026-03-14T20:00:00.000Z';
const DAY_2_TICK = '2026-03-15T20:00:00.000Z';

const EVIDENCE = 'state/evidence.json';
const MARKERS = 'state/markers.json';
const HEALTH = 'state/health.json';

const VARIABLE = 'LARKFIELD_TICKETS_KEY';
const PARAM = 'apikey';
const VALUE = inventToken(1591, 40);

const TICKETS_URL = 'https://tickets.larkfield.example/api/v2/events?keyword=quill';
const TICKETS = {
  id: 'src-tickets',
  status: 'active',
  adapter: 'json-api',
  url: TICKETS_URL,
  cadence_minutes: 60,
  authority: 'organizer_first_party',
  role_titles_apply: false,
  credential_env: VARIABLE,
  credential_param: PARAM,
  json: { items: 'results', key: 'id', url: 'link', title: 'name', text: 'info' },
};

const ticketsBody = (items: ReadonlyArray<JsonObject>, extra: JsonObject = {}): string =>
  JSON.stringify({ results: items, ...extra });

const EVENT = {
  id: 't-101',
  link: 'https://tickets.larkfield.example/e/t-101',
  name: 'Mara Quill at the Corn Hall',
  info: 'An evening of readings.',
};
const BODY = ticketsBody([EVENT]);

function setup(sources: ReadonlyArray<unknown>, answers: ReadonlyArray<[string, FetchAnswer]>) {
  const fetcher = testFetcher(new Map(answers));
  const credentials = testCredentials(new Map([[VARIABLE, VALUE]]));
  const store = memoryStore([
    ['config/sources.json', canonicalText({ tick_minutes: 30, time_zone: 'Etc/GMT-10', sources })],
    ['config/subject.json', read('run/config/subject.json')],
  ]);
  const sink = collectingSink();
  const layer = Layer.mergeAll(
    fetcher.layer,
    store.layer,
    sink.layer,
    Layer.succeed(Credentials, { get: credentials.get }),
  );
  return { fetcher, credentials, store, sink, layer };
}
type Env = ReturnType<typeof setup>;

const runAt = (env: Env, at: number) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(at);
    return yield* Effect.provide(run, env.layer);
  });

const fileObject = (env: Env, path: string): JsonObject => {
  const value: unknown = JSON.parse(env.store.files.get(path) ?? '{}');
  return isRecord(value) ? value : {};
};

const recordsOf = (env: Env): ReadonlyArray<JsonObject> =>
  listOf(fileObject(env, EVIDENCE)['evidence']).filter(isRecord);

const markersOf = (env: Env, source: string): unknown =>
  listOf(fileObject(env, MARKERS)['sources']).find(
    (entry) => isRecord(entry) && entry['source'] === source,
  );

const failuresOf = (env: Env): ReadonlyArray<string> =>
  linesOf(env.sink.lines, 'source_failed').map((line) =>
    [line['source'], line['error_class']].map(String).join(' '),
  );

/** No piece of the value in any stored file, write or log line. */
const expectValueNowhere = (env: Env): void => {
  const texts = [
    ...env.sink.lines,
    ...env.store.writes.map((write) => write.text),
    ...env.store.files.values(),
  ];
  for (const piece of [VALUE, encodeURIComponent(VALUE), VALUE.slice(0, 16), VALUE.slice(-16)]) {
    expect(texts.some((text) => text.includes(piece))).toBe(false);
  }
};

describe('url_template with next paging, on a source without a key', () => {
  const FIRST = 'https://search.video.example/v1/clips?q=quill';
  const SECOND = 'https://search.video.example/v1/clips?q=quill&page=2';
  const CLIPS = {
    id: 'src-clips',
    status: 'active',
    adapter: 'json-api',
    url: FIRST,
    cadence_minutes: 60,
    authority: 'secondary',
    role_titles_apply: false,
    json: {
      items: 'items',
      key: 'clip_id',
      title: 'heading',
      next: 'next',
      max_pages: 3,
      url_template: 'https://video.example/watch?v={key}',
    },
  };

  it.effect('every page gives built addresses, and no built address is requested', () => {
    const env = setup(
      [CLIPS],
      [
        [
          FIRST,
          fetched(
            JSON.stringify({
              items: [{ clip_id: 'c 1', heading: 'Mara Quill on the quay' }],
              next: SECOND,
            }),
          ),
        ],
        [
          SECOND,
          fetched(
            JSON.stringify({
              items: [{ clip_id: 42, heading: 'Mara Quill at dawn' }],
              next: null,
            }),
          ),
        ],
      ],
    );
    return Effect.gen(function* () {
      const summary = yield* runAt(env, DAY_1);
      expect(summary.failed).toBe(0);
      expect(env.fetcher.requests.map((request) => request.url)).toEqual([FIRST, SECOND]);
      const urls = new Set(recordsOf(env).map((record) => record['url']));
      expect(urls).toEqual(
        new Set(['https://video.example/watch?v=42', 'https://video.example/watch?v=c%201']),
      );
      expect(env.credentials.calls).toEqual([]);
    });
  });
});

describe('a keyed source sends and stores validators like any other ("Settled")', () => {
  const MODIFIED = 'Sat, 14 Mar 2026 12:00:00 GMT';

  it.effect('stores them, sends them with the credential, and keeps state on not modified', () => {
    const env = setup([TICKETS], [[TICKETS_URL, fetched(BODY, '"tk-1"', MODIFIED)]]);
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      expect(markersOf(env, 'src-tickets')).toEqual({
        checked: DAY_1_TICK,
        etag: '"tk-1"',
        last_modified: MODIFIED,
        source: 'src-tickets',
      });
      const evidence = env.store.files.get(EVIDENCE);
      env.fetcher.answers.set(TICKETS_URL, NOT_MODIFIED);

      const summary = yield* runAt(env, DAY_2);
      expect(summary.failed).toBe(0);
      expect(env.fetcher.requests[1]).toEqual({
        url: TICKETS_URL,
        etag: '"tk-1"',
        lastModified: MODIFIED,
        credential: { param: PARAM, value: VALUE },
      });
      expect(env.store.files.get(EVIDENCE)).toBe(evidence);
      expect(markersOf(env, 'src-tickets')).toEqual({
        checked: DAY_2_TICK,
        etag: '"tk-1"',
        last_modified: MODIFIED,
        source: 'src-tickets',
      });
      expectValueNowhere(env);
    });
  });
});

describe('other ways an answer can repeat the value are malformed (rule 5)', () => {
  /** A value with characters that change when percent-encoded. */
  const ODD = `${VALUE.slice(0, 20)}/&=${VALUE.slice(20)}`;
  const escapedFirst = `\\u${VALUE.charCodeAt(0).toString(16).padStart(4, '0')}${VALUE.slice(1)}`;
  const entityFirst = `&#${String(VALUE.charCodeAt(0))};${VALUE.slice(1)}`;
  const answers: ReadonlyArray<readonly [name: string, value: string, answer: FetchAnswer]> = [
    ['the value as the ETag', VALUE, fetched(BODY, `"${VALUE}"`, null)],
    ['the value inside Last-Modified', VALUE, fetched(BODY, null, `x ${VALUE}`)],
    [
      'the value percent-encoded in the body',
      ODD,
      fetched(ticketsBody([{ ...EVENT, link: `${EVENT.link}?k=${encodeURIComponent(ODD)}` }])),
    ],
    [
      'the value behind a JSON escape in the title',
      VALUE,
      fetched(ticketsBody([EVENT]).replace('Corn Hall', `Corn Hall ${escapedFirst}`)),
    ],
    [
      'the value behind an HTML entity in the text',
      VALUE,
      fetched(ticketsBody([{ ...EVENT, info: `Ref ${entityFirst}` }])),
    ],
  ];

  for (const [name, value, answer] of answers) {
    it.effect(`${name}: malformed, nothing stored`, () => {
      const env = setup([TICKETS], [[TICKETS_URL, answer]]);
      env.credentials.values.set(VARIABLE, value);
      return Effect.gen(function* () {
        const summary = yield* runAt(env, DAY_1);
        expect(summary.failed).toBe(1);
        expect(failuresOf(env)).toEqual(['src-tickets malformed']);
        expect(recordsOf(env)).toEqual([]);
        expect(markersOf(env, 'src-tickets')).toBeUndefined();
        expectValueNowhere(env);
      });
    });
  }

  it.effect('the same answers without the value are stored as usual', () => {
    const env = setup([TICKETS], [[TICKETS_URL, fetched(BODY, '"tk-2"', null)]]);
    return Effect.gen(function* () {
      const summary = yield* runAt(env, DAY_1);
      expect(summary.failed).toBe(0);
      expect(recordsOf(env)).toHaveLength(1);
    });
  });
});

describe('an empty value is credential_missing (rule 3)', () => {
  it.effect('no request, no state, failing', () => {
    const env = setup([TICKETS], [[TICKETS_URL, fetched(BODY)]]);
    env.credentials.values.set(VARIABLE, '');
    return Effect.gen(function* () {
      const summary = yield* runAt(env, DAY_1);
      expect(summary.failed).toBe(1);
      expect(env.fetcher.requests).toEqual([]);
      expect(failuresOf(env)).toEqual(['src-tickets credential_missing']);
      expect(markersOf(env, 'src-tickets')).toBeUndefined();
      expect(env.store.files.get(HEALTH)).toContain('"failing"');
    });
  });
});

// ---------------------------------------------------------------------------------------
// 0015, "Added after the review": the value in a form that cleaning or percent-decoding turns
// back into the value.
// ---------------------------------------------------------------------------------------

/** Full-width forms (U+FF01 to U+FF5E) of printable ASCII; NFKC folds them back. */
const fullWidth = (text: string): string =>
  Array.from(text, (c) => String.fromCodePoint(c.codePointAt(0)! + 0xfee0)).join('');

/** Mathematical bold letters and digits: compatibility forms that NFKC folds to ASCII. */
const mathBold = (text: string): string =>
  Array.from(text, (c) => {
    const code = c.codePointAt(0)!;
    if (code >= 0x41 && code <= 0x5a) return String.fromCodePoint(0x1d400 + code - 0x41);
    if (code >= 0x61 && code <= 0x7a) return String.fromCodePoint(0x1d41a + code - 0x61);
    if (code >= 0x30 && code <= 0x39) return String.fromCodePoint(0x1d7ce + code - 0x30);
    return c;
  }).join('');

/** The text with a zero-width space and a soft hyphen between its characters. */
const zeroWidth = (text: string): string => Array.from(text).join('​­');

/** Percent-encoded with lower-case hex digits. */
const lowerHex = (text: string): string =>
  encodeURIComponent(text).replace(/%[0-9A-F]{2}/g, (escape) => escape.toLowerCase());

/** A value that holds `/`, `+`, `=` and `'`, each of which changes when encoded. */
const SPECIAL = [
  '/',
  inventToken(1592, 12),
  '+',
  inventToken(1593, 8),
  '=',
  inventToken(1594, 8),
  "'",
  inventToken(1598, 8),
].join('');

describe('a disguised value that cleaning would store as the value is malformed', () => {
  const cases: ReadonlyArray<readonly [string, () => string]> = [
    [
      'full-width letters in a matching title',
      () => ticketsBody([{ ...EVENT, name: `${EVENT.name} ${fullWidth(VALUE)}` }]),
    ],
    [
      'zero-width characters inside the value in a matching text',
      () => ticketsBody([{ ...EVENT, info: `Mara Quill reads. Ref ${zeroWidth(VALUE)}` }]),
    ],
    [
      'compatibility (mathematical bold) forms in a matching title',
      () => ticketsBody([{ ...EVENT, name: `${EVENT.name} ${mathBold(VALUE)}` }]),
    ],
  ];
  for (const [name, body] of cases) {
    it.effect(`${name}: malformed, nothing stored`, () => {
      const env = setup([TICKETS], [[TICKETS_URL, fetched(body())]]);
      return Effect.gen(function* () {
        const summary = yield* runAt(env, DAY_1);
        expect(summary.failed).toBe(1);
        expect(failuresOf(env)).toEqual(['src-tickets malformed']);
        expect(recordsOf(env)).toEqual([]);
        expectValueNowhere(env);
      });
    });
  }
});

describe('a value that percent-decoding gives back is malformed', () => {
  const once = encodeURIComponent(SPECIAL);
  const twice = encodeURIComponent(once);
  const thrice = encodeURIComponent(twice);
  /** As the URL parser sends what the fetcher builds: `'` as %27. */
  const sent = once.replaceAll("'", '%27');
  const cases: ReadonlyArray<readonly [string, FetchAnswer]> = [
    [
      'encoded with lower-case hex in the body',
      fetched(ticketsBody([EVENT], { echo: lowerHex(SPECIAL) })),
    ],
    ['encoded twice in the body', fetched(ticketsBody([EVENT], { echo: twice }))],
    ['encoded three times in the body', fetched(ticketsBody([EVENT], { echo: thrice }))],
    [
      'encoded twice with mixed-case hex',
      fetched(ticketsBody([EVENT], { echo: twice.replace('%252F', '%252f') })),
    ],
    ['as the URL parser sends it, in the body', fetched(ticketsBody([EVENT], { echo: sent }))],
    [
      'encoded twice, right after a malformed and a truncated escape',
      fetched(ticketsBody([EVENT], { echo: `%zz%E2%82%C3${twice}%` })),
    ],
    [
      'encoded twice in the address of an entry',
      fetched(ticketsBody([{ ...EVENT, link: `${EVENT.link}?ref=${twice}` }])),
    ],
    ['encoded in the ETag', fetched(BODY, `"${lowerHex(SPECIAL)}"`, null)],
    ['encoded twice in Last-Modified', fetched(BODY, null, `x ${twice}`)],
  ];
  for (const [name, answer] of cases) {
    it.effect(`${name}: malformed, nothing stored`, () => {
      const env = setup([TICKETS], [[TICKETS_URL, answer]]);
      env.credentials.values.set(VARIABLE, SPECIAL);
      return Effect.gen(function* () {
        const summary = yield* runAt(env, DAY_1);
        expect(summary.failed).toBe(1);
        expect(failuresOf(env)).toEqual(['src-tickets malformed']);
        expect(recordsOf(env)).toEqual([]);
        expect(markersOf(env, 'src-tickets')).toBeUndefined();
      });
    });
  }

  it.effect(
    'encoded five times is beyond the rounds and the encoded form, and is read as usual',
    () => {
      const env = setup(
        [TICKETS],
        [
          [
            TICKETS_URL,
            fetched(ticketsBody([EVENT], { echo: encodeURIComponent(encodeURIComponent(thrice)) })),
          ],
        ],
      );
      env.credentials.values.set(VARIABLE, SPECIAL);
      return Effect.gen(function* () {
        const summary = yield* runAt(env, DAY_1);
        expect(summary.failed).toBe(0);
        expect(recordsOf(env)).toHaveLength(1);
      });
    },
  );
});
