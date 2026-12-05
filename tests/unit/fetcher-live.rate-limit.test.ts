// fetcherLayer and the status 429: docs/decisions/0012, rule 1 and acceptance criterion 1.
// A final status of 429 is `rate_limited`; every other final status from 400 to 499 stays
// `http_client_error`. "Final" means after redirects. The body of a 429 answer is not read, and
// `Retry-After` is not read: no wait, no second attempt.
//
// The stand-in for fetch follows tests/unit/fetcher-live.test.ts: it returns real Response
// objects and records every call. The clock is the test clock and is never advanced, so a
// fetcher that waited would never settle. No test here reaches the network. Every host is
// invented and under .example.
import { describe, expect, it } from '@effect/vitest';
import { Effect } from 'effect';

import { fetcherLayer } from '../../src/layers/fetcher-live.js';
import { Fetcher } from '../../src/services/fetcher.js';
import type {
  FetchErrorClass,
  FetchFailureShape,
  FetchRequestShape,
  FetchResponseShape,
} from '../support/run-layers.js';

type FetchFn = typeof globalThis.fetch;

type FetchEffect = Effect.Effect<FetchResponseShape, FetchFailureShape>;

interface FetcherShape {
  readonly fetch: (request: FetchRequestShape) => FetchEffect;
}

interface Call {
  readonly url: string;
  readonly headers: Headers;
  readonly redirect: RequestRedirect;
}

/** A stand-in for fetch that records each call and answers through `answer`. */
function fakeFetch(answer: (call: Call) => Response | Promise<Response>) {
  const calls: Array<Call> = [];
  const fn: FetchFn = (input, init) => {
    const request = new Request(input, init);
    const call: Call = { url: request.url, headers: request.headers, redirect: request.redirect };
    calls.push(call);
    try {
      return Promise.resolve(answer(call));
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error('stand-in failed'));
    }
  };
  return { calls, fn };
}

/** A stand-in that answers by address; an address it does not know is a rejected call. */
function router(routes: ReadonlyMap<string, () => Response>) {
  return fakeFetch((call) => {
    const route = routes.get(call.url);
    return route === undefined ? Promise.reject(new TypeError('fetch failed')) : route();
  });
}

const fetchWith = (fn: FetchFn, request: FetchRequestShape) => {
  const program = Effect.gen(function* () {
    const fetcher: FetcherShape = yield* Fetcher;
    return yield* fetcher.fetch(request);
  });
  return program.pipe(Effect.provide(fetcherLayer(fn)));
};

const FEED = 'https://almanac.quillmere.example/feed.xml';
const MOVED = 'https://almanac.quillmere.example/feeds/main.xml';
const ETAG = '"almanac-881"';
const MODIFIED = 'Mon, 16 Mar 2026 08:00:00 GMT';
const BODY = '<rss version="2.0"><channel><title>Quillmere Almanac</title></channel></rss>';

const PLAIN: FetchRequestShape = { url: FEED, etag: null, lastModified: null };
const CONDITIONAL: FetchRequestShape = { url: FEED, etag: ETAG, lastModified: MODIFIED };

const ok = (body: string) => new Response(body, { status: 200 });

const status = (code: number, headers: Record<string, string> = {}): Response =>
  new Response('Too many requests from Odile Varrance', { status: code, headers });

const redirectTo = (code: number, location: string): Response =>
  new Response(null, { status: code, headers: { Location: location } });

/** A body of `total` bytes of 'a', sent piece by piece as it is pulled; `sent` counts them. */
function countingBody(total: number, piece = 100_000) {
  const state = { sent: 0 };
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (state.sent >= total) {
        controller.close();
        return;
      }
      const size = Math.min(piece, total - state.sent);
      controller.enqueue(new Uint8Array(size).fill(0x61));
      state.sent += size;
    },
  });
  return { stream, state };
}

const expectFailure = (failure: FetchFailureShape, errorClass: FetchErrorClass): void => {
  expect(failure._tag).toBe('FetchFailure');
  expect(failure.errorClass).toBe(errorClass);
};

describe('a final 429 is rate_limited (criterion 1)', () => {
  it.effect('429 is rate_limited, and it is asked once', () => {
    const fake = fakeFetch(() => status(429));
    return Effect.gen(function* () {
      expectFailure(yield* Effect.flip(fetchWith(fake.fn, PLAIN)), 'rate_limited');
      expect(fake.calls.map((call) => call.url)).toEqual([FEED]);
    });
  });

  it.effect('429 to a conditional request is rate_limited', () => {
    const fake = fakeFetch(() => status(429));
    return Effect.gen(function* () {
      expectFailure(yield* Effect.flip(fetchWith(fake.fn, CONDITIONAL)), 'rate_limited');
      expect(fake.calls).toHaveLength(1);
      expect(fake.calls[0]?.headers.get('if-none-match')).toBe(ETAG);
    });
  });

  const retryAfter: ReadonlyArray<readonly [label: string, value: string]> = [
    ['a number of seconds', '120'],
    ['zero seconds', '0'],
    ['an HTTP date', 'Mon, 16 Mar 2026 09:00:00 GMT'],
    ['a value that is not a delay', 'later, please'],
  ];
  for (const [label, value] of retryAfter) {
    it.effect(`429 with Retry-After as ${label}: rate_limited at once, no second attempt`, () => {
      // The test clock is never advanced: a fetcher that honoured the header would not settle.
      const fake = fakeFetch(() => status(429, { 'Retry-After': value }));
      return Effect.gen(function* () {
        expectFailure(yield* Effect.flip(fetchWith(fake.fn, PLAIN)), 'rate_limited');
        expect(fake.calls).toHaveLength(1);
      });
    });
  }

  it.effect('the body of a 429 is not read: a 50 MB body is rate_limited, not too_large', () => {
    const body = countingBody(50_000_000);
    const fake = fakeFetch(() => new Response(body.stream, { status: 429 }));
    return Effect.gen(function* () {
      expectFailure(yield* Effect.flip(fetchWith(fake.fn, PLAIN)), 'rate_limited');
      // A stream may be pulled once ahead of any reader; it is never read to the 2 MB limit.
      expect(body.state.sent).toBeLessThan(2_000_000);
    });
  });

  it.effect('the body of a 429 is not read: a body that never ends is still rate_limited', () => {
    // The test clock does not move, so reading this body would never finish.
    const endless = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('Slow down, '));
      },
    });
    const fake = fakeFetch(() => new Response(endless, { status: 429 }));
    return Effect.gen(function* () {
      expectFailure(yield* Effect.flip(fetchWith(fake.fn, PLAIN)), 'rate_limited');
    });
  });

  it.effect('a 429 that carries a Location is not followed', () => {
    const fake = router(
      new Map<string, () => Response>([
        [FEED, () => status(429, { Location: MOVED })],
        [MOVED, () => ok(BODY)],
      ]),
    );
    return Effect.gen(function* () {
      expectFailure(yield* Effect.flip(fetchWith(fake.fn, PLAIN)), 'rate_limited');
      expect(fake.calls.map((call) => call.url)).toEqual([FEED]);
    });
  });
});

describe('a 429 reached through redirects is rate_limited (criterion 1)', () => {
  it.effect('one redirect, then 429', () => {
    const fake = router(
      new Map<string, () => Response>([
        [FEED, () => redirectTo(301, MOVED)],
        [MOVED, () => status(429)],
      ]),
    );
    return Effect.gen(function* () {
      expectFailure(yield* Effect.flip(fetchWith(fake.fn, CONDITIONAL)), 'rate_limited');
      expect(fake.calls.map((call) => call.url)).toEqual([FEED, MOVED]);
    });
  });

  it.effect('three redirects of different kinds, then 429', () => {
    const hops = [
      'https://a.quillmere.example/1',
      'http://b.quillmere.example/2',
      'https://c.quillmere.example/3',
    ] as const;
    const fake = router(
      new Map<string, () => Response>([
        [FEED, () => redirectTo(302, hops[0])],
        [hops[0], () => redirectTo(307, hops[1])],
        [hops[1], () => redirectTo(308, hops[2])],
        [hops[2], () => status(429, { 'Retry-After': '30' })],
      ]),
    );
    return Effect.gen(function* () {
      expectFailure(yield* Effect.flip(fetchWith(fake.fn, PLAIN)), 'rate_limited');
      expect(fake.calls.map((call) => call.url)).toEqual([FEED, ...hops]);
    });
  });

  it.effect('a 429 on a redirect hop is final: the hop it would lead to is not asked', () => {
    // Only a redirect status is followed; a 429 ends the request where it is.
    const fake = router(
      new Map<string, () => Response>([
        [FEED, () => redirectTo(303, MOVED)],
        [MOVED, () => status(429, { Location: 'https://d.quillmere.example/4' })],
        ['https://d.quillmere.example/4', () => ok(BODY)],
      ]),
    );
    return Effect.gen(function* () {
      expectFailure(yield* Effect.flip(fetchWith(fake.fn, PLAIN)), 'rate_limited');
      expect(fake.calls.map((call) => call.url)).toEqual([FEED, MOVED]);
    });
  });
});

describe('every other final 4xx stays http_client_error (criterion 1)', () => {
  const others = [400, 401, 403, 404, 428, 430, 499] as const;

  for (const code of others) {
    it.effect(`${String(code)} is http_client_error, and it is asked once`, () => {
      const fake = fakeFetch(() => status(code));
      return Effect.gen(function* () {
        expectFailure(yield* Effect.flip(fetchWith(fake.fn, PLAIN)), 'http_client_error');
        expect(fake.calls).toHaveLength(1);
      });
    });

    it.effect(`${String(code)} with Retry-After is still http_client_error`, () => {
      const fake = fakeFetch(() => status(code, { 'Retry-After': '120' }));
      return Effect.gen(function* () {
        expectFailure(yield* Effect.flip(fetchWith(fake.fn, PLAIN)), 'http_client_error');
        expect(fake.calls).toHaveLength(1);
      });
    });

    it.effect(`${String(code)} reached through a redirect is http_client_error`, () => {
      const fake = router(
        new Map<string, () => Response>([
          [FEED, () => redirectTo(301, MOVED)],
          [MOVED, () => status(code)],
        ]),
      );
      return Effect.gen(function* () {
        expectFailure(yield* Effect.flip(fetchWith(fake.fn, PLAIN)), 'http_client_error');
        expect(fake.calls.map((call) => call.url)).toEqual([FEED, MOVED]);
      });
    });
  }

  it.effect('503 with Retry-After is still http_server_error, not rate_limited', () => {
    const fake = fakeFetch(() => status(503, { 'Retry-After': '120' }));
    return Effect.gen(function* () {
      expectFailure(yield* Effect.flip(fetchWith(fake.fn, PLAIN)), 'http_server_error');
      expect(fake.calls).toHaveLength(1);
    });
  });
});
