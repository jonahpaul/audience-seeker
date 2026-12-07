// Cases of docs/decisions/0015, rule 4 that tests/unit/fetcher-live.credential.test.ts leaves
// open: an address with a fragment or an empty query still gets the parameter in its query, once;
// a value that cannot be encoded (a lone surrogate, which the live Credentials layer never gives)
// is `network` with no request made; the request object is never changed; and a keyed request
// carries the source's validators, so a 304 to it is "not modified" ("Settled"). Since "Added
// after the review": a keyed request to an address that is not https fails `network` before any
// request is made.
//
// A stand-in for fetch records each call; nothing reaches the network. Hosts are invented and
// under .example; values are assembled at run time.
import { describe, expect, it } from '@effect/vitest';
import { Effect } from 'effect';

import { fetcherLayer } from '../../src/layers/fetcher-live.js';
import { Fetcher } from '../../src/services/fetcher.js';
import { inventToken, renderingsOf } from '../support/config-checks.js';
import type {
  FetchFailureShape,
  FetchRequestShape,
  FetchResponseShape,
} from '../support/run-layers.js';

type FetchFn = typeof globalThis.fetch;

interface Call {
  readonly url: string;
  readonly headers: Headers;
}

function fakeFetch(answer: () => Response) {
  const calls: Array<Call> = [];
  const fn: FetchFn = (input, init) => {
    const request = new Request(input, init);
    calls.push({ url: request.url, headers: request.headers });
    return Promise.resolve(answer());
  };
  return { calls, fn };
}

const fetchWith = (
  fn: FetchFn,
  request: FetchRequestShape,
): Effect.Effect<FetchResponseShape, FetchFailureShape> =>
  Effect.gen(function* () {
    const fetcher = yield* Fetcher;
    return yield* fetcher.fetch(request);
  }).pipe(Effect.provide(fetcherLayer(fn)));

const BASE = 'https://search.larkfield.example/api/v2/events';
const PARAM = 'apikey';
const VALUE = `${inventToken(1595, 20)}/${inventToken(1596, 8)}`;
const ENCODED = encodeURIComponent(VALUE);
const ok = (): Response => new Response('{"results":[]}', { status: 200 });

describe('where the parameter goes (rule 4)', () => {
  const cases: ReadonlyArray<readonly [string, string, string]> = [
    ['a fragment and a query', `${BASE}?size=5#list`, `${BASE}?size=5&${PARAM}=${ENCODED}`],
    ['a fragment and no query', `${BASE}#list`, `${BASE}?${PARAM}=${ENCODED}`],
    ['an empty query', `${BASE}?`, `${BASE}?${PARAM}=${ENCODED}`],
    ['an empty query and a fragment', `${BASE}?#list`, `${BASE}?${PARAM}=${ENCODED}`],
  ];
  for (const [name, url, sent] of cases) {
    it.effect(`an address with ${name}: in the query, once, with no fragment`, () => {
      const fake = fakeFetch(ok);
      return Effect.gen(function* () {
        yield* fetchWith(fake.fn, {
          url,
          etag: null,
          lastModified: null,
          credential: { param: PARAM, value: VALUE },
        });
        expect(fake.calls.map((call) => call.url)).toEqual([sent]);
        expect(new URL(fake.calls[0]?.url ?? '').searchParams.getAll(PARAM)).toEqual([VALUE]);
      });
    });
  }
});

describe('a value that cannot be encoded (rule 4)', () => {
  it.effect('is network, with no request and nothing of it in the failure', () => {
    const fake = fakeFetch(ok);
    const value = `${inventToken(1597, 12)}\u{D800}`;
    return Effect.gen(function* () {
      const failure = yield* Effect.flip(
        fetchWith(fake.fn, {
          url: BASE,
          etag: null,
          lastModified: null,
          credential: { param: PARAM, value },
        }),
      );
      expect(failure).toEqual({ _tag: 'FetchFailure', errorClass: 'network' });
      expect(fake.calls).toEqual([]);
      expect(renderingsOf(failure).some((text) => text.includes(value.slice(0, 12)))).toBe(false);
    });
  });
});

describe('the request object is never changed (rule 4)', () => {
  it.effect('a frozen request is sent, and stays as it was', () => {
    const fake = fakeFetch(ok);
    const credential = Object.freeze({ param: PARAM, value: VALUE });
    const request = Object.freeze({ url: BASE, etag: null, lastModified: null, credential });
    const before = JSON.stringify(request);
    return Effect.gen(function* () {
      yield* fetchWith(fake.fn, request);
      expect(JSON.stringify(request)).toBe(before);
      expect(fake.calls).toHaveLength(1);
    });
  });
});

describe('a keyed request carries the validators ("Settled")', () => {
  it.effect('sends If-None-Match and If-Modified-Since, and a 304 is not modified', () => {
    const fake = fakeFetch(() => new Response(null, { status: 304 }));
    const modified = 'Sat, 14 Mar 2026 12:00:00 GMT';
    return Effect.gen(function* () {
      const response = yield* fetchWith(fake.fn, {
        url: BASE,
        etag: '"ev-9"',
        lastModified: modified,
        credential: { param: PARAM, value: VALUE },
      });
      expect(response).toEqual({ _tag: 'NotModified' });
      expect(fake.calls[0]?.headers.get('if-none-match')).toBe('"ev-9"');
      expect(fake.calls[0]?.headers.get('if-modified-since')).toBe(modified);
    });
  });
});

describe('a keyed request goes only over https (0015, added after the review)', () => {
  const addresses: ReadonlyArray<readonly [string, string]> = [
    ['an http address', 'http://search.larkfield.example/api/v2/events'],
    ['an http address with a port', 'http://search.larkfield.example:8080/api/v2/events?size=5'],
    ['an upper-case HTTP scheme', 'HTTP://search.larkfield.example/api/v2/events'],
  ];
  for (const [name, url] of addresses) {
    it.effect(`${name}: network, and no request is made`, () => {
      const fake = fakeFetch(ok);
      return Effect.gen(function* () {
        const failure = yield* Effect.flip(
          fetchWith(fake.fn, {
            url,
            etag: null,
            lastModified: null,
            credential: { param: PARAM, value: VALUE },
          }),
        );
        expect(failure).toEqual({ _tag: 'FetchFailure', errorClass: 'network' });
        expect(fake.calls).toEqual([]);
      });
    });
  }

  it.effect('the same http address without a credential is still requested', () => {
    const fake = fakeFetch(ok);
    const url = 'http://search.larkfield.example/api/v2/events';
    return Effect.gen(function* () {
      yield* fetchWith(fake.fn, { url, etag: null, lastModified: null });
      expect(fake.calls.map((call) => call.url)).toEqual([url]);
    });
  });
});
