// fetcherLayer and a request that carries a credential: docs/decisions/0015, rule 4 and acceptance
// criterion 3 (C22, C23). The fetcher adds the parameter, percent-encoded, to the address at the
// moment of the request; a request with a credential follows no redirect (a redirect answer is
// `network` and its target is never asked for); and the address with the credential is never
// returned or carried by a failure. Without a credential, redirects behave exactly as in 0006.
//
// Pattern of tests/unit/fetcher-live.test.ts: a hand-written stand-in for fetch returns real
// Response objects and records each call as a Request, so the address the fetcher really used
// can be read back. Nothing here reaches the network; the 20-second limit runs on the test clock.
// Every host is invented and under .example. The credential values are assembled at run time.
import { describe, expect, it } from '@effect/vitest';
import { Effect, Fiber } from 'effect';
import { TestClock } from 'effect/testing';

import { fetcherLayer } from '../../src/layers/fetcher-live.js';
import { Fetcher } from '../../src/services/fetcher.js';
import { inventToken, renderingsOf } from '../support/config-checks.js';
import {
  fetched,
  type FetchErrorClass,
  type FetchFailureShape,
  type FetchRequestShape,
  type FetchResponseShape,
} from '../support/run-layers.js';

type FetchFn = typeof globalThis.fetch;

interface Call {
  readonly url: string;
  readonly method: string;
  readonly headers: Headers;
  readonly signal: AbortSignal;
}

/** A stand-in for fetch that records each call and answers through `answer`. */
function fakeFetch(answer: (call: Call) => Response | Promise<Response>) {
  const calls: Array<Call> = [];
  const fn: FetchFn = (input, init) => {
    const request = new Request(input, init);
    const call: Call = {
      url: request.url,
      method: request.method,
      headers: request.headers,
      signal: request.signal,
    };
    calls.push(call);
    try {
      return Promise.resolve(answer(call));
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error('stand-in failed'));
    }
  };
  return { calls, fn };
}

/** A stand-in that answers by the address without its query; an unknown one is a rejected call. */
function router(routes: ReadonlyMap<string, () => Response>) {
  return fakeFetch((call) => {
    const url = new URL(call.url);
    const route = routes.get(`${url.origin}${url.pathname}`);
    return route === undefined ? Promise.reject(new TypeError('fetch failed')) : route();
  });
}

const fetchWith = (
  fn: FetchFn,
  request: FetchRequestShape,
): Effect.Effect<FetchResponseShape, FetchFailureShape> => {
  const program = Effect.gen(function* () {
    const fetcher = yield* Fetcher;
    return yield* fetcher.fetch(request);
  });
  return program.pipe(Effect.provide(fetcherLayer(fn)));
};

const BASE = 'https://search.larkfield.example/api/v2/events';
const KEYED_URL = `${BASE}?keyword=quill&size=20`;
const MOVED_SAME_HOST = 'https://search.larkfield.example/api/v3/events';
const MOVED_OTHER_HOST = 'https://mirror.saltmarsh.example/api/v2/events';
const BODY = '{"results":[{"id":"t-101","name":"Brass on the green"}],"total":1}';
const PARAM = 'apikey';

/**
 * A value made of letters and digits with `&`, `=`, `+`, `%41`, `/`, `?`, `#`, `:`, `@`, `;`, `,`
 * and `$` between them: each one changes the address unless it is percent-encoded. Printable
 * ASCII, no space, assembled at run time.
 */
const VALUE = [
  inventToken(1521, 12),
  '&',
  inventToken(1522, 6),
  '=',
  inventToken(1523, 6),
  '+',
  inventToken(1524, 6),
  '%41',
  '/',
  '?',
  '#',
  ':',
  '@',
  ';',
  ',',
  '$',
  inventToken(1525, 4),
].join('');

/** The value as both standard encoders write it: every special character above as %XX. */
const ENCODED = encodeURIComponent(VALUE);

const CREDENTIAL = { param: PARAM, value: VALUE } as const;

const KEYED: FetchRequestShape = {
  url: KEYED_URL,
  etag: null,
  lastModified: null,
  credential: CREDENTIAL,
};

const PLAIN: FetchRequestShape = { url: KEYED_URL, etag: null, lastModified: null };

const ok = (body: BodyInit | null, headers: Record<string, string> = {}) =>
  new Response(body, { status: 200, headers });

const redirectTo = (status: number, location: string): Response =>
  new Response(null, { status, headers: { Location: location } });

/** The calls' addresses without their query, for comparing where the fetcher went. */
const pathsOf = (calls: ReadonlyArray<Call>): ReadonlyArray<string> =>
  calls.map((call) => {
    const url = new URL(call.url);
    return `${url.origin}${url.pathname}`;
  });

/** Every piece of the credential that must not appear in a failure or a response. */
const SECRETS: ReadonlyArray<string> = [
  VALUE,
  ENCODED,
  inventToken(1521, 12),
  `${PARAM}=`,
  `${KEYED_URL}&`,
];

const expectNoSecret = (value: unknown): void => {
  const renderings = renderingsOf(value);
  for (const secret of SECRETS) {
    const found = renderings.some((rendering) => rendering.includes(secret));
    expect(found, 'a credential piece appears in the result').toBe(false);
  }
};

const expectOnlyClass = (failure: FetchFailureShape, errorClass: FetchErrorClass): void => {
  expect(failure).toEqual({ _tag: 'FetchFailure', errorClass });
  expect(Object.keys(failure).sort()).toEqual(['_tag', 'errorClass']);
  expectNoSecret(failure);
};

const hangUntilAborted = (call: Call): Promise<Response> =>
  new Promise<Response>((_resolve, reject) => {
    call.signal.addEventListener('abort', () => {
      reject(new DOMException('The operation was aborted.', 'AbortError'));
    });
  });

describe('the parameter arrives percent-encoded, exactly once (criterion 3)', () => {
  it('builds its value at run time, and every special character needs encoding', () => {
    expect(VALUE).toMatch(/^[\x21-\x7e]+$/u);
    for (const c of ['&', '=', '+', '%', '/', '?', '#', ':', '@', ';', ',', '$']) {
      expect(VALUE.includes(c), c).toBe(true);
      expect(ENCODED.includes(c === '%' ? '%25' : encodeURIComponent(c)), c).toBe(true);
    }
    expect(ENCODED.includes('&')).toBe(false);
    expect(ENCODED.includes('=')).toBe(false);
  });

  it.effect('the value is the parameter, once, beside the address query', () => {
    const fake = fakeFetch(() => ok(BODY));
    return Effect.gen(function* () {
      yield* fetchWith(fake.fn, KEYED);
      expect(fake.calls).toHaveLength(1);
      const sent = new URL(fake.calls[0]?.url ?? '');
      expect(`${sent.origin}${sent.pathname}`).toBe(BASE);
      expect(sent.searchParams.getAll(PARAM)).toEqual([VALUE]);
      expect(sent.searchParams.getAll('keyword')).toEqual(['quill']);
      expect(sent.searchParams.getAll('size')).toEqual(['20']);
      expect([...sent.searchParams.keys()].sort()).toEqual([PARAM, 'keyword', 'size'].sort());
      expect(sent.hash).toBe('');
      expect(fake.calls[0]?.method).toBe('GET');
    });
  });

  it.effect('the query holds the percent-encoded value once, and the raw value nowhere', () => {
    const fake = fakeFetch(() => ok(BODY));
    return Effect.gen(function* () {
      yield* fetchWith(fake.fn, KEYED);
      const sent = fake.calls[0]?.url ?? '';
      expect(sent.split(`${PARAM}=`)).toHaveLength(2);
      expect(sent.split(`${PARAM}=${ENCODED}`)).toHaveLength(2);
      expect(sent.includes(VALUE)).toBe(false);
    });
  });

  it.effect('an address without a query gets exactly ?param=value', () => {
    const fake = fakeFetch(() => ok(BODY));
    return Effect.gen(function* () {
      yield* fetchWith(fake.fn, { ...KEYED, url: BASE });
      expect(fake.calls.map((call) => call.url)).toEqual([`${BASE}?${PARAM}=${ENCODED}`]);
    });
  });

  it.effect('an existing encoded query keeps its meaning', () => {
    const fake = fakeFetch(() => ok(BODY));
    const url = `${BASE}?q=mara%20quill&tag=a%26b&size=20`;
    return Effect.gen(function* () {
      yield* fetchWith(fake.fn, { ...KEYED, url });
      const sent = new URL(fake.calls[0]?.url ?? '');
      expect(sent.searchParams.getAll('q')).toEqual(['mara quill']);
      expect(sent.searchParams.getAll('tag')).toEqual(['a&b']);
      expect(sent.searchParams.getAll('size')).toEqual(['20']);
      expect(sent.searchParams.getAll(PARAM)).toEqual([VALUE]);
    });
  });

  it.effect('the same request made twice carries the parameter once each time', () => {
    const fake = fakeFetch(() => ok(BODY));
    return Effect.gen(function* () {
      yield* fetchWith(fake.fn, KEYED);
      yield* fetchWith(fake.fn, KEYED);
      expect(fake.calls).toHaveLength(2);
      for (const call of fake.calls) {
        expect(new URL(call.url).searchParams.getAll(PARAM)).toEqual([VALUE]);
      }
      expect(KEYED.url).toBe(KEYED_URL);
    });
  });

  it.effect('a hyphenated parameter name is sent as written', () => {
    const fake = fakeFetch(() => ok(BODY));
    const request = { ...KEYED, credential: { param: 'X-Lookup_2', value: VALUE } };
    return Effect.gen(function* () {
      yield* fetchWith(fake.fn, request);
      const sent = new URL(fake.calls[0]?.url ?? '');
      expect(sent.searchParams.getAll('X-Lookup_2')).toEqual([VALUE]);
      expect(sent.searchParams.getAll(PARAM)).toEqual([]);
    });
  });

  it.effect('the value goes in no header, and there is no Authorization or Cookie', () => {
    const fake = fakeFetch(() => ok(BODY));
    return Effect.gen(function* () {
      yield* fetchWith(fake.fn, KEYED);
      const headers = fake.calls[0]?.headers ?? new Headers();
      expect(headers.has('authorization')).toBe(false);
      expect(headers.has('cookie')).toBe(false);
      expect(headers.get('user-agent') ?? '').not.toBe('');
      headers.forEach((value, name) => {
        for (const secret of [VALUE, ENCODED, inventToken(1521, 12)]) {
          expect(value.includes(secret), name).toBe(false);
          expect(name.includes(secret)).toBe(false);
        }
      });
    });
  });

  it.effect('a request without a credential sends the address exactly as given', () => {
    const fake = fakeFetch(() => ok(BODY));
    return Effect.gen(function* () {
      yield* fetchWith(fake.fn, PLAIN);
      expect(fake.calls.map((call) => call.url)).toEqual([KEYED_URL]);
    });
  });
});

describe('the answer does not carry the address (rule 4)', () => {
  it.effect('200 gives the body and markers only, as for any request', () => {
    const modified = 'Sat, 14 Mar 2026 12:00:00 GMT';
    const fake = fakeFetch(() => ok(BODY, { ETag: '"ev-77"', 'Last-Modified': modified }));
    return Effect.gen(function* () {
      const response = yield* fetchWith(fake.fn, KEYED);
      expect(response).toEqual(fetched(BODY, '"ev-77"', modified));
      expect(Object.keys(response).sort()).toEqual(['_tag', 'body', 'etag', 'lastModified']);
      expectNoSecret(response);
    });
  });
});

describe('a request with a credential follows no redirect (criterion 3)', () => {
  const statuses = [301, 302, 303, 307, 308] as const;
  const targets: ReadonlyArray<readonly [string, string]> = [
    ['the same host', MOVED_SAME_HOST],
    ['another host', MOVED_OTHER_HOST],
    ['a relative address', '/api/v3/events'],
    ['the same address', KEYED_URL],
  ];
  for (const status of statuses) {
    for (const [name, location] of targets) {
      it.effect(`${String(status)} to ${name} is network; the target is never asked`, () => {
        const routes = new Map<string, () => Response>([
          [BASE, () => redirectTo(status, location)],
          [MOVED_SAME_HOST, () => ok(BODY)],
          [MOVED_OTHER_HOST, () => ok(BODY)],
        ]);
        const fake = router(routes);
        return Effect.gen(function* () {
          const failure = yield* Effect.flip(fetchWith(fake.fn, KEYED));
          expectOnlyClass(failure, 'network');
          expect(pathsOf(fake.calls)).toEqual([BASE]);
        });
      });
    }
  }

  it.effect('a redirect whose Location repeats the credential is still only network', () => {
    const location = `${MOVED_OTHER_HOST}?${PARAM}=${ENCODED}`;
    const fake = router(new Map([[BASE, () => redirectTo(302, location)]]));
    return Effect.gen(function* () {
      const failure = yield* Effect.flip(fetchWith(fake.fn, KEYED));
      expectOnlyClass(failure, 'network');
      expect(fake.calls).toHaveLength(1);
    });
  });
});

describe('without a credential, redirects behave as before (0006)', () => {
  const statuses = [301, 302, 303, 307, 308] as const;
  for (const status of statuses) {
    it.effect(`${String(status)} is followed to the same host and to another host`, () => {
      const sameHost = router(
        new Map<string, () => Response>([
          [BASE, () => redirectTo(status, MOVED_SAME_HOST)],
          [MOVED_SAME_HOST, () => ok(BODY)],
        ]),
      );
      const otherHost = router(
        new Map<string, () => Response>([
          [BASE, () => redirectTo(status, MOVED_OTHER_HOST)],
          [MOVED_OTHER_HOST, () => ok(BODY)],
        ]),
      );
      return Effect.gen(function* () {
        expect(yield* fetchWith(sameHost.fn, PLAIN)).toEqual(fetched(BODY, null, null));
        expect(sameHost.calls.map((call) => call.url)).toEqual([KEYED_URL, MOVED_SAME_HOST]);
        expect(yield* fetchWith(otherHost.fn, PLAIN)).toEqual(fetched(BODY, null, null));
        expect(otherHost.calls.map((call) => call.url)).toEqual([KEYED_URL, MOVED_OTHER_HOST]);
      });
    });
  }

  it.effect('three redirects are followed and a fourth is network, as before', () => {
    const hops = [1, 2, 3, 4].map((n) => `https://hop${String(n)}.larkfield.example/events`);
    const routes = new Map<string, () => Response>([[BASE, () => redirectTo(302, hops[0] ?? '')]]);
    hops.forEach((hop, index) => {
      const next = hops[index + 1];
      routes.set(hop, () => (next === undefined ? ok(BODY) : redirectTo(301, next)));
    });
    const fake = router(routes);
    return Effect.gen(function* () {
      expectOnlyClass(yield* Effect.flip(fetchWith(fake.fn, PLAIN)), 'network');
      expect(pathsOf(fake.calls)).toEqual([BASE, ...hops.slice(0, 3)]);
    });
  });
});

describe('every failure of a credentialed request carries only its class (criterion 3)', () => {
  const statuses: ReadonlyArray<readonly [number, FetchErrorClass]> = [
    [400, 'http_client_error'],
    [401, 'http_client_error'],
    [403, 'http_client_error'],
    [404, 'http_client_error'],
    [429, 'rate_limited'],
    [500, 'http_server_error'],
    [503, 'http_server_error'],
  ];
  for (const [status, errorClass] of statuses) {
    it.effect(`${String(status)} is ${errorClass}, even when the body repeats the request`, () => {
      const fake = fakeFetch(
        (call) => new Response(`bad request: ${call.url} ${VALUE}`, { status }),
      );
      return Effect.gen(function* () {
        expectOnlyClass(yield* Effect.flip(fetchWith(fake.fn, KEYED)), errorClass);
        expect(fake.calls).toHaveLength(1);
      });
    });
  }

  it.effect('a rejected call whose message holds the address is network only', () => {
    const fake = fakeFetch((call) => Promise.reject(new TypeError(`fetch failed: ${call.url}`)));
    return Effect.gen(function* () {
      expectOnlyClass(yield* Effect.flip(fetchWith(fake.fn, KEYED)), 'network');
    });
  });

  it.effect('a stand-in that throws with the address is network only', () => {
    const fake = fakeFetch((call) => {
      throw new Error(`refused ${call.url}`);
    });
    return Effect.gen(function* () {
      expectOnlyClass(yield* Effect.flip(fetchWith(fake.fn, KEYED)), 'network');
    });
  });

  it.effect('a 304 to a request without markers is network only', () => {
    const fake = fakeFetch(() => new Response(null, { status: 304 }));
    return Effect.gen(function* () {
      expectOnlyClass(yield* Effect.flip(fetchWith(fake.fn, KEYED)), 'network');
    });
  });

  it.effect('no answer within 20 seconds is timeout only', () => {
    const fake = fakeFetch(hangUntilAborted);
    return Effect.gen(function* () {
      const fiber = yield* Effect.flip(fetchWith(fake.fn, KEYED)).pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      yield* TestClock.adjust(20_000);
      expectOnlyClass(yield* Fiber.join(fiber), 'timeout');
      expect(fake.calls).toHaveLength(1);
    });
  });

  it.effect('a body over 2,000,000 bytes is too_large only', () => {
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new Uint8Array(500_000).fill(0x61));
      },
    });
    const fake = fakeFetch(() => ok(endless));
    return Effect.gen(function* () {
      expectOnlyClass(yield* Effect.flip(fetchWith(fake.fn, KEYED)), 'too_large');
    });
  });
});
