// fetcherLayer with a hand-written stand-in for fetch: docs/decisions/0006, "Services",
// "Redirects" and "Limits", acceptance criterion 14. The stand-in returns real Response objects
// and records every call as a Request, so the headers, the redirect mode and the address the
// fetcher used can be read back. The 20-second limit is driven with the test clock. No test here
// reaches the network. Every host is invented and under .example.
import { describe, expect, it } from '@effect/vitest';
import { Effect, Fiber } from 'effect';
import { TestClock } from 'effect/testing';

import { fetcherLayer } from '../../src/layers/fetcher-live.js';
import { Fetcher } from '../../src/services/fetcher.js';
import {
  fetched,
  NOT_MODIFIED,
  type FetchErrorClass,
  type FetchFailureShape,
  type FetchRequestShape,
  type FetchResponseShape,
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
  readonly signal: AbortSignal;
}

/** A stand-in for fetch that records each call and answers through `answer`. */
function fakeFetch(answer: (call: Call) => Response | Promise<Response>) {
  const calls: Array<Call> = [];
  const fn: FetchFn = (input, init) => {
    const request = new Request(input, init);
    const call: Call = {
      url: request.url,
      headers: request.headers,
      redirect: request.redirect,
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

const FEED = 'https://ledger.harborvale.example/feed.xml';
const MOVED = 'https://ledger.harborvale.example/feeds/main.xml';
const ETAG = '"ledger-5102"';
const MODIFIED = 'Sat, 14 Mar 2026 12:00:00 GMT';
const BODY = '<rss version="2.0"><channel><title>Harborvale Ledger</title></channel></rss>';

const PLAIN: FetchRequestShape = { url: FEED, etag: null, lastModified: null };
const CONDITIONAL: FetchRequestShape = { url: FEED, etag: ETAG, lastModified: MODIFIED };

const ok = (body: string | ReadableStream<Uint8Array>, headers: Record<string, string> = {}) =>
  new Response(body, { status: 200, headers });

const redirectTo = (status: number, location: string | null): Response =>
  new Response(null, { status, headers: location === null ? {} : { Location: location } });

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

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

/** A promise that settles only when the call is aborted, as a real fetch would. */
const hangUntilAborted = (call: Call): Promise<Response> => {
  return new Promise<Response>((_resolve, reject) => {
    call.signal.addEventListener('abort', () => {
      reject(new DOMException('The operation was aborted.', 'AbortError'));
    });
  });
};

const expectFailure = (failure: FetchFailureShape, errorClass: FetchErrorClass): void => {
  expect(failure._tag).toBe('FetchFailure');
  expect(failure.errorClass).toBe(errorClass);
};

describe('answers by status (criterion 14)', () => {
  it.effect('200 gives the body and the response markers', () => {
    const fake = fakeFetch(() => ok(BODY, { ETag: '"ledger-5103"', 'Last-Modified': MODIFIED }));
    return Effect.gen(function* () {
      const response = yield* fetchWith(fake.fn, PLAIN);
      expect(response).toEqual(fetched(BODY, '"ledger-5103"', MODIFIED));
      expect(fake.calls.map((call) => call.url)).toEqual([FEED]);
    });
  });

  it.effect('200 without markers gives null markers; another 2xx status is a success too', () => {
    const plain = fakeFetch(() => ok(BODY));
    const other = fakeFetch(() => new Response(BODY, { status: 203 }));
    return Effect.gen(function* () {
      expect(yield* fetchWith(plain.fn, PLAIN)).toEqual(fetched(BODY, null, null));
      expect(yield* fetchWith(other.fn, PLAIN)).toEqual(fetched(BODY, null, null));
    });
  });

  it.effect('304 is NotModified', () => {
    const fake = fakeFetch(() => new Response(null, { status: 304, headers: { ETag: ETAG } }));
    return Effect.gen(function* () {
      expect(yield* fetchWith(fake.fn, CONDITIONAL)).toEqual(NOT_MODIFIED);
    });
  });

  const statuses: ReadonlyArray<readonly [number, FetchErrorClass]> = [
    [400, 'http_client_error'],
    [403, 'http_client_error'],
    [404, 'http_client_error'],
    [410, 'http_client_error'],
    // 429 is rate_limited since docs/decisions/0012: tests/unit/fetcher-live.rate-limit.test.ts.
    [500, 'http_server_error'],
    [502, 'http_server_error'],
    [503, 'http_server_error'],
  ];
  for (const [status, errorClass] of statuses) {
    it.effect(`${String(status)} is ${errorClass}, and it is not retried`, () => {
      const fake = fakeFetch(() => new Response('Mara Quill page error', { status }));
      return Effect.gen(function* () {
        expectFailure(yield* Effect.flip(fetchWith(fake.fn, PLAIN)), errorClass);
        expect(fake.calls).toHaveLength(1);
      });
    });
  }

  it.effect('a rejected call is network, and it is not retried', () => {
    const fake = fakeFetch(() => Promise.reject(new TypeError('fetch failed')));
    return Effect.gen(function* () {
      expectFailure(yield* Effect.flip(fetchWith(fake.fn, PLAIN)), 'network');
      expect(fake.calls).toHaveLength(1);
    });
  });
});

describe('the 20-second limit on the test clock (criterion 14)', () => {
  it.effect('no answer within 20 seconds is timeout, and not before', () => {
    const fake = fakeFetch(hangUntilAborted);
    return Effect.gen(function* () {
      let settled = false;
      const markSettled = Effect.sync(() => {
        settled = true;
      });
      const attempt = Effect.flip(fetchWith(fake.fn, PLAIN));
      const fiber = yield* attempt.pipe(
        Effect.tap(() => markSettled),
        Effect.forkChild,
      );
      yield* Effect.yieldNow;
      yield* TestClock.adjust(19_999);
      expect(fake.calls).toHaveLength(1);
      expect(settled).toBe(false);
      yield* TestClock.adjust(1);
      expectFailure(yield* Fiber.join(fiber), 'timeout');
    });
  });

  it.effect('an answer after 19 seconds is a success', () => {
    const pending: { resolve?: (response: Response) => void } = {};
    const waitForAnswer = (): Promise<Response> => {
      return new Promise<Response>((resolve) => {
        pending.resolve = resolve;
      });
    };
    const fake = fakeFetch(waitForAnswer);
    return Effect.gen(function* () {
      const fiber = yield* fetchWith(fake.fn, PLAIN).pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      yield* TestClock.adjust(19_000);
      expect(fake.calls).toHaveLength(1);
      const resolve = pending.resolve;
      if (resolve === undefined) throw new Error('the stand-in was not called');
      resolve(ok(BODY));
      expect(yield* Fiber.join(fiber)).toEqual(fetched(BODY, null, null));
    });
  });

  it.effect('a body that stops arriving is timeout at 20 seconds', () => {
    const stalled = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes('<rss version="2.0"><channel>'));
      },
    });
    const fake = fakeFetch(() => ok(stalled));
    return Effect.gen(function* () {
      let settled = false;
      const markSettled = Effect.sync(() => {
        settled = true;
      });
      const attempt = Effect.flip(fetchWith(fake.fn, PLAIN));
      const fiber = yield* attempt.pipe(
        Effect.tap(() => markSettled),
        Effect.forkChild,
      );
      yield* Effect.yieldNow;
      yield* TestClock.adjust(19_999);
      expect(settled).toBe(false);
      yield* TestClock.adjust(1);
      expectFailure(yield* Fiber.join(fiber), 'timeout');
    });
  });
});

describe('the 2 MB body limit (criterion 14)', () => {
  it.effect('a body of exactly 2,000,000 bytes is read whole', () => {
    const body = countingBody(2_000_000);
    const fake = fakeFetch(() => ok(body.stream));
    return Effect.gen(function* () {
      const response = yield* fetchWith(fake.fn, PLAIN);
      expect(response._tag).toBe('Fetched');
      expect(response._tag === 'Fetched' ? response.body.length : -1).toBe(2_000_000);
    });
  });

  it.effect('a body of 2,000,001 bytes is too_large', () => {
    const body = countingBody(2_000_001);
    const fake = fakeFetch(() => ok(body.stream));
    return Effect.gen(function* () {
      expectFailure(yield* Effect.flip(fetchWith(fake.fn, PLAIN)), 'too_large');
    });
  });

  it.effect('a long body with a small Content-Length is too_large and is abandoned early', () => {
    const body = countingBody(50_000_000);
    const fake = fakeFetch(() => ok(body.stream, { 'Content-Length': '100' }));
    return Effect.gen(function* () {
      expectFailure(yield* Effect.flip(fetchWith(fake.fn, PLAIN)), 'too_large');
      expect(body.state.sent).toBeGreaterThan(2_000_000);
      expect(body.state.sent).toBeLessThan(3_000_000);
    });
  });

  it.effect('the body is decoded as UTF-8, even with a character split between pieces', () => {
    const text = 'Caf\u{E9} Quill \u{2014} Gull Point \u{1F30A}';
    const encoded = bytes(text);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoded.slice(0, 4));
        controller.enqueue(encoded.slice(4, encoded.length - 2));
        controller.enqueue(encoded.slice(encoded.length - 2));
        controller.close();
      },
    });
    const fake = fakeFetch(() => ok(stream));
    return Effect.gen(function* () {
      expect(yield* fetchWith(fake.fn, PLAIN)).toEqual(fetched(text, null, null));
    });
  });
});

describe('redirects (criterion 14)', () => {
  it.effect('follows a redirect; conditional headers go on the first request only', () => {
    const routes = new Map<string, () => Response>([
      [FEED, () => redirectTo(301, MOVED)],
      [MOVED, () => ok(BODY, { ETag: '"moved-1"' })],
    ]);
    const fake = router(routes);
    return Effect.gen(function* () {
      expect(yield* fetchWith(fake.fn, CONDITIONAL)).toEqual(fetched(BODY, '"moved-1"', null));
      expect(fake.calls.map((call) => call.url)).toEqual([FEED, MOVED]);
      const [first, second] = fake.calls;
      expect(first?.redirect).toBe('manual');
      expect(first?.headers.get('if-none-match')).toBe(ETAG);
      expect(first?.headers.get('if-modified-since')).toBe(MODIFIED);
      expect(second?.headers.has('if-none-match')).toBe(false);
      expect(second?.headers.has('if-modified-since')).toBe(false);
    });
  });

  it.effect('follows three redirects of each kind, including to http', () => {
    const hops = [
      'https://a.harborvale.example/1',
      'http://b.harborvale.example/2',
      'https://c.harborvale.example/3',
    ] as const;
    const routes = new Map<string, () => Response>([
      [FEED, () => redirectTo(302, hops[0])],
      [hops[0], () => redirectTo(307, hops[1])],
      [hops[1], () => redirectTo(308, hops[2])],
      [hops[2], () => ok(BODY)],
    ]);
    const fake = router(routes);
    return Effect.gen(function* () {
      expect(yield* fetchWith(fake.fn, PLAIN)).toEqual(fetched(BODY, null, null));
      expect(fake.calls.map((call) => call.url)).toEqual([FEED, ...hops]);
    });
  });

  it.effect('a fourth redirect is network, and is not followed', () => {
    const hops = [1, 2, 3, 4].map((n) => `https://hop${String(n)}.harborvale.example/feed.xml`);
    const routes = new Map<string, () => Response>([[FEED, () => redirectTo(303, hops[0] ?? '')]]);
    hops.forEach((hop, index) => {
      const next = hops[index + 1];
      routes.set(hop, () => (next === undefined ? ok(BODY) : redirectTo(301, next)));
    });
    const fake = router(routes);
    return Effect.gen(function* () {
      expectFailure(yield* Effect.flip(fetchWith(fake.fn, PLAIN)), 'network');
      expect(fake.calls.map((call) => call.url)).toEqual([FEED, ...hops.slice(0, 3)]);
    });
  });

  const badTargets: ReadonlyArray<readonly [string, string | null]> = [
    ['ftp', 'ftp://files.harborvale.example/feed.xml'],
    ['file', 'file:///etc/hosts'],
    ['data', 'data:text/xml,%3Crss%2F%3E'],
    ['javascript', 'javascript:alert(1)'],
    ['no Location', null],
  ];
  for (const [label, location] of badTargets) {
    it.effect(`a redirect to ${label} is network, and nothing more is requested`, () => {
      const fake = router(new Map([[FEED, () => redirectTo(302, location)]]));
      return Effect.gen(function* () {
        expectFailure(yield* Effect.flip(fetchWith(fake.fn, PLAIN)), 'network');
        expect(fake.calls.map((call) => call.url)).toEqual([FEED]);
      });
    });
  }
});

describe('request headers (criterion 14)', () => {
  it.effect('sends the conditional headers, a User-Agent, and no Cookie or Authorization', () => {
    const fake = fakeFetch(() => ok(BODY));
    return Effect.gen(function* () {
      yield* fetchWith(fake.fn, CONDITIONAL);
      const [call] = fake.calls;
      expect(call?.headers.get('if-none-match')).toBe(ETAG);
      expect(call?.headers.get('if-modified-since')).toBe(MODIFIED);
      expect(call?.headers.get('user-agent') ?? '').not.toBe('');
      expect(call?.headers.has('cookie')).toBe(false);
      expect(call?.headers.has('authorization')).toBe(false);
    });
  });

  it.effect('sends no conditional header when the markers are null', () => {
    const fake = fakeFetch(() => ok(BODY));
    return Effect.gen(function* () {
      yield* fetchWith(fake.fn, { url: FEED, etag: ETAG, lastModified: null });
      yield* fetchWith(fake.fn, { url: FEED, etag: null, lastModified: MODIFIED });
      yield* fetchWith(fake.fn, PLAIN);
      const [etagOnly, modifiedOnly, plain] = fake.calls;
      expect(etagOnly?.headers.get('if-none-match')).toBe(ETAG);
      expect(etagOnly?.headers.has('if-modified-since')).toBe(false);
      expect(modifiedOnly?.headers.has('if-none-match')).toBe(false);
      expect(modifiedOnly?.headers.get('if-modified-since')).toBe(MODIFIED);
      expect(plain?.headers.has('if-none-match')).toBe(false);
      expect(plain?.headers.has('if-modified-since')).toBe(false);
      for (const call of fake.calls) {
        expect(call.headers.get('user-agent') ?? '').not.toBe('');
        expect(call.headers.has('cookie')).toBe(false);
        expect(call.headers.has('authorization')).toBe(false);
      }
    });
  });
});
