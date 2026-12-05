// fetcherLayer, beyond tests/unit/fetcher-live.test.ts: docs/decisions/0006, "Redirects",
// "Limits" and "Details settled with the tests". A relative Location is resolved against the
// address that answered; the request is aborted and the body cancelled when the call ends early;
// a stored marker the platform refuses as a header is a failed call, not a defect. Every host is
// invented and under .example; no test reaches the network.
import { describe, expect, it } from '@effect/vitest';
import { Effect, Fiber } from 'effect';
import { TestClock } from 'effect/testing';

import { fetcherLayer } from '../../src/layers/fetcher-live.js';
import { Fetcher } from '../../src/services/fetcher.js';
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
  readonly headers: Headers;
  readonly signal: AbortSignal;
}

function fakeFetch(answer: (call: Call) => Response | Promise<Response>) {
  const calls: Array<Call> = [];
  const fn: FetchFn = (input, init) => {
    const request = new Request(input, init);
    const call: Call = { url: request.url, headers: request.headers, signal: request.signal };
    calls.push(call);
    try {
      return Promise.resolve(answer(call));
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error('stand-in failed'));
    }
  };
  return { calls, fn };
}

function router(routes: ReadonlyMap<string, () => Response>) {
  return fakeFetch((call) => {
    const route = routes.get(call.url);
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

const FEED = 'https://ledger.harborvale.example/news/feed.xml';
const BODY = '<rss version="2.0"><channel><title>Harborvale Ledger</title></channel></rss>';
const PLAIN: FetchRequestShape = { url: FEED, etag: null, lastModified: null };

const ok = (body: BodyInit | null, headers: Record<string, string> = {}) =>
  new Response(body, { status: 200, headers });

const redirectTo = (location: string): Response =>
  new Response(null, { status: 302, headers: { Location: location } });

const expectFailure = (failure: FetchFailureShape, errorClass: FetchErrorClass): void => {
  expect(failure).toEqual({ _tag: 'FetchFailure', errorClass });
};

describe('a relative Location is resolved against the address that answered', () => {
  const cases: ReadonlyArray<readonly [label: string, location: string, target: string]> = [
    ['an absolute path', '/feeds/main.xml', 'https://ledger.harborvale.example/feeds/main.xml'],
    ['a sibling', 'main.xml', 'https://ledger.harborvale.example/news/main.xml'],
    ['a parent', '../archive/feed.xml', 'https://ledger.harborvale.example/archive/feed.xml'],
    [
      'a scheme-relative',
      '//mirror.harborvale.example/f.xml',
      'https://mirror.harborvale.example/f.xml',
    ],
  ];
  for (const [label, location, target] of cases) {
    it.effect(`${label} Location`, () => {
      const fake = router(
        new Map([
          [FEED, () => redirectTo(location)],
          [target, () => ok(BODY)],
        ]),
      );
      return Effect.gen(function* () {
        expect(yield* fetchWith(fake.fn, PLAIN)).toEqual(fetched(BODY, null, null));
        expect(fake.calls.map((call) => call.url)).toEqual([FEED, target]);
      });
    });
  }

  it.effect('a second relative Location is resolved against the first redirect target', () => {
    const fake = router(
      new Map([
        [FEED, () => redirectTo('https://mirror.harborvale.example/a/one.xml')],
        ['https://mirror.harborvale.example/a/one.xml', () => redirectTo('two.xml')],
        ['https://mirror.harborvale.example/a/two.xml', () => ok(BODY)],
      ]),
    );
    return Effect.gen(function* () {
      expect(yield* fetchWith(fake.fn, PLAIN)).toEqual(fetched(BODY, null, null));
      expect(fake.calls).toHaveLength(3);
    });
  });
});

describe('addresses that are never requested', () => {
  it.effect('a redirect to an address with a user name is network', () => {
    const fake = router(
      new Map([[FEED, () => redirectTo('https://reader@mirror.harborvale.example/f.xml')]]),
    );
    return Effect.gen(function* () {
      expectFailure(yield* Effect.flip(fetchWith(fake.fn, PLAIN)), 'network');
      expect(fake.calls.map((call) => call.url)).toEqual([FEED]);
    });
  });

  it.effect('a first address that is not http or https is network, with no call', () => {
    const fake = fakeFetch(() => ok(BODY));
    return Effect.gen(function* () {
      const request = { url: 'data:text/xml,%3Crss%2F%3E', etag: null, lastModified: null };
      expectFailure(yield* Effect.flip(fetchWith(fake.fn, request)), 'network');
      expect(fake.calls).toEqual([]);
    });
  });
});

describe('the request is cancelled when the call ends early', () => {
  it.effect('a timeout aborts the request signal', () => {
    const fake = fakeFetch(() => new Promise<Response>(() => undefined));
    return Effect.gen(function* () {
      const fiber = yield* Effect.flip(fetchWith(fake.fn, PLAIN)).pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      expect(fake.calls[0]?.signal.aborted).toBe(false);
      yield* TestClock.adjust(20_000);
      expectFailure(yield* Fiber.join(fiber), 'timeout');
      expect(fake.calls[0]?.signal.aborted).toBe(true);
    });
  });

  it.effect('a body that stalls is cancelled at the timeout', () => {
    const state = { cancelled: false };
    const stalled = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('<rss>'));
      },
      cancel() {
        state.cancelled = true;
      },
    });
    const fake = fakeFetch(() => ok(stalled));
    return Effect.gen(function* () {
      const fiber = yield* Effect.flip(fetchWith(fake.fn, PLAIN)).pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      yield* TestClock.adjust(20_000);
      expectFailure(yield* Fiber.join(fiber), 'timeout');
      expect(state.cancelled).toBe(true);
      expect(fake.calls[0]?.signal.aborted).toBe(true);
    });
  });

  it.effect('a body over the limit is cancelled and the request aborted', () => {
    const state = { cancelled: false };
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new Uint8Array(500_000).fill(0x61));
      },
      cancel() {
        state.cancelled = true;
      },
    });
    const fake = fakeFetch(() => ok(endless));
    return Effect.gen(function* () {
      expectFailure(yield* Effect.flip(fetchWith(fake.fn, PLAIN)), 'too_large');
      expect(state.cancelled).toBe(true);
      expect(fake.calls[0]?.signal.aborted).toBe(true);
    });
  });
});

describe('answers and markers', () => {
  it.effect('a 200 without a body is an empty body; empty markers are null', () => {
    const fake = fakeFetch(() => ok(null, { ETag: '', 'Last-Modified': '' }));
    return Effect.gen(function* () {
      expect(yield* fetchWith(fake.fn, PLAIN)).toEqual(fetched('', null, null));
    });
  });

  it.effect('bytes that are not UTF-8 become U+FFFD; a leading BOM is dropped', () => {
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, 0x4d, 0xff, 0x51]);
    const fake = fakeFetch(() => ok(bytes));
    return Effect.gen(function* () {
      expect(yield* fetchWith(fake.fn, PLAIN)).toEqual(fetched('M\u{FFFD}Q', null, null));
    });
  });

  it.effect('a 3xx that is not a redirect is network', () => {
    const fake = fakeFetch(() => new Response(null, { status: 300 }));
    return Effect.gen(function* () {
      expectFailure(yield* Effect.flip(fetchWith(fake.fn, PLAIN)), 'network');
    });
  });

  it.effect('a stored marker the platform refuses as a header is network, not a defect', () => {
    const fake = fakeFetch(() => ok(BODY));
    const request = { url: FEED, etag: '"a"\n"b"', lastModified: null };
    return Effect.gen(function* () {
      expectFailure(yield* Effect.flip(fetchWith(fake.fn, request)), 'network');
    });
  });
});

describe('a 304 counts only as the answer to a conditional request', () => {
  const notModified = (): Response => new Response(null, { status: 304 });

  it.effect('a 304 to a request without markers is network', () => {
    const fake = fakeFetch(notModified);
    return Effect.gen(function* () {
      expectFailure(yield* Effect.flip(fetchWith(fake.fn, PLAIN)), 'network');
      expect(fake.calls[0]?.headers.has('if-none-match')).toBe(false);
      expect(fake.calls[0]?.headers.has('if-modified-since')).toBe(false);
    });
  });

  it.effect('a 304 from a redirect target is network, even when markers were given', () => {
    const moved = 'https://mirror.harborvale.example/feed.xml';
    const fake = router(
      new Map([
        [FEED, () => redirectTo(moved)],
        [moved, notModified],
      ]),
    );
    const request = { url: FEED, etag: '"ledger-5102"', lastModified: null };
    return Effect.gen(function* () {
      expectFailure(yield* Effect.flip(fetchWith(fake.fn, request)), 'network');
      expect(fake.calls.map((call) => call.url)).toEqual([FEED, moved]);
    });
  });

  it.effect('a 304 to a request with either marker is NotModified', () => {
    const fake = fakeFetch(notModified);
    const withEtag = { url: FEED, etag: '"ledger-5102"', lastModified: null };
    const withDate = { url: FEED, etag: null, lastModified: 'Sat, 14 Mar 2026 12:00:00 GMT' };
    return Effect.gen(function* () {
      expect(yield* fetchWith(fake.fn, withEtag)).toEqual({ _tag: 'NotModified' });
      expect(yield* fetchWith(fake.fn, withDate)).toEqual({ _tag: 'NotModified' });
    });
  });
});
