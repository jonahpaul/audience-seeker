// The production fetcher (docs/decisions/0006, "Services", "Redirects" and "Limits").
//
// `fetcherLayer(fetchFn)` builds the Fetcher from a function with the platform `fetch`
// signature, so tests hand in their own and never reach the network. One call is one GET with
// at most three redirects, followed here (never by the platform) and only to http or https.
// The 20-second limit is timed with the Clock and covers the body as well as the headers; when
// it ends, or the body passes 2,000,000 bytes, the request is aborted and the body cancelled.
// Nothing is retried: the next due tick is the retry.
//
// A failure is only its class. No address, status text, header or body text leaves this file
// except the body and the two markers of a successful answer.
import { Duration, Effect, Layer } from 'effect';

import {
  Fetcher,
  type FetchFailure,
  type FetchRequest,
  type FetchResponse,
} from '../services/fetcher.js';

export type FetchFn = typeof globalThis.fetch;

const TIME_LIMIT = Duration.seconds(20);
const MAX_BODY_BYTES = 2_000_000;
const MAX_REDIRECTS = 3;
/** Generic: it names no project, person or purpose. */
const USER_AGENT = 'feed-reader/1.0';
const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);

const failure = (errorClass: FetchFailure['errorClass']): FetchFailure => ({
  _tag: 'FetchFailure',
  errorClass,
});

/**
 * The class of a final status that is neither 2xx, 304 nor a redirect. A 429 is "slow down"
 * (docs/decisions/0012); its body, `Retry-After` and any `Location` are never read.
 */
const classOf = (status: number): FetchFailure['errorClass'] => {
  if (status === 429) return 'rate_limited';
  if (status >= 400 && status <= 499) return 'http_client_error';
  if (status >= 500 && status <= 599) return 'http_server_error';
  return 'network'; // 1xx, or a 3xx that is not a redirect: no usable answer
};

/** The address as a URL when it may be requested: http or https, with no user or password. */
const allowedTarget = (text: string, base?: string): URL | null => {
  const url = URL.parse(text, base);
  if (url === null) return null;
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.username !== '' || url.password !== '') return null;
  return url;
};

/** A response header as a marker: null when it is absent or empty. */
const markerOf = (response: Response, name: string): string | null => {
  const value = response.headers.get(name);
  return value === null || value === '' ? null : value;
};

/** Lets go of a body that will not be read. Never throws. */
const discardBody = (response: Response): void => {
  const body = response.body;
  if (body === null) return;
  try {
    body.cancel().catch(() => undefined);
  } catch {
    // A locked or already errored stream: the abort at the end of the call releases it.
  }
};

const cancelReader = (reader: ReadableStreamDefaultReader<Uint8Array>): void => {
  try {
    reader.cancel().catch(() => undefined);
  } catch {
    // Nothing more to release.
  }
};

/**
 * The body as UTF-8 text, read piece by piece. Fails with `too_large` as soon as more than
 * MAX_BODY_BYTES have arrived, whatever Content-Length said. The streaming decoder keeps a
 * character that is split between two pieces whole.
 */
const readBody = (body: ReadableStream<Uint8Array> | null): Effect.Effect<string, FetchFailure> => {
  if (body === null) return Effect.succeed('');
  const readAll = (reader: ReadableStreamDefaultReader<Uint8Array>) =>
    Effect.gen(function* () {
      const decoder = new TextDecoder('utf-8');
      const parts: Array<string> = [];
      let total = 0;
      for (;;) {
        const chunk = yield* Effect.tryPromise({
          try: () => reader.read(),
          catch: () => failure('network'),
        });
        if (chunk.done) break;
        total += chunk.value.byteLength;
        if (total > MAX_BODY_BYTES) return yield* Effect.fail(failure('too_large'));
        parts.push(decoder.decode(chunk.value, { stream: true }));
      }
      parts.push(decoder.decode());
      return parts.join('');
    });
  return Effect.acquireUseRelease(
    Effect.try({ try: () => body.getReader(), catch: () => failure('network') }),
    readAll,
    (reader) =>
      Effect.sync(() => {
        cancelReader(reader);
      }),
  );
};

const send = (
  fetchFn: FetchFn,
  url: string,
  headers: Readonly<Record<string, string>>,
  signal: AbortSignal,
): Effect.Effect<Response, FetchFailure> =>
  Effect.tryPromise({
    // Built inside `try`, so that a header value the platform refuses is a rejected call.
    try: () =>
      fetchFn(url, {
        method: 'GET',
        headers: { ...headers },
        redirect: 'manual',
        credentials: 'omit',
        signal,
      }),
    catch: () => failure('network'),
  });

const attempt = (
  fetchFn: FetchFn,
  request: FetchRequest,
  signal: AbortSignal,
): Effect.Effect<FetchResponse, FetchFailure> =>
  Effect.gen(function* () {
    const first = allowedTarget(request.url);
    if (first === null) return yield* Effect.fail(failure('network'));
    const plain: Record<string, string> = { 'User-Agent': USER_AGENT };
    const conditional: Record<string, string> = { ...plain };
    if (request.etag !== null) conditional['If-None-Match'] = request.etag;
    if (request.lastModified !== null) conditional['If-Modified-Since'] = request.lastModified;

    let url = first.href;
    let headers = conditional; // the conditional headers go on the first request only
    // A 304 means "not modified" only as the answer to a request that carried a validator.
    // Otherwise a source with no stored markers would look healthy and empty.
    let conditionalSent = request.etag !== null || request.lastModified !== null;
    for (let redirects = 0; ; redirects++) {
      const response = yield* send(fetchFn, url, headers, signal);
      const status = response.status;
      if (REDIRECT_STATUSES.has(status)) {
        const location = response.headers.get('location');
        discardBody(response);
        if (redirects >= MAX_REDIRECTS || location === null) {
          return yield* Effect.fail(failure('network'));
        }
        const next = allowedTarget(location, url); // relative to the address that answered
        if (next === null) return yield* Effect.fail(failure('network'));
        url = next.href;
        headers = plain;
        conditionalSent = false;
        continue;
      }
      if (status === 304) {
        discardBody(response);
        if (!conditionalSent) return yield* Effect.fail(failure('network'));
        return { _tag: 'NotModified' } as const;
      }
      if (status < 200 || status > 299) {
        discardBody(response);
        return yield* Effect.fail(failure(classOf(status)));
      }
      const body = yield* readBody(response.body);
      return {
        _tag: 'Fetched',
        body,
        etag: markerOf(response, 'etag'),
        lastModified: markerOf(response, 'last-modified'),
      } as const;
    }
  });

/** One fetch: every request of it shares one AbortController, aborted when the call ends. */
const fetchOne = (
  fetchFn: FetchFn,
  request: FetchRequest,
): Effect.Effect<FetchResponse, FetchFailure> =>
  Effect.acquireUseRelease(
    Effect.sync(() => new AbortController()),
    (controller) => attempt(fetchFn, request, controller.signal),
    (controller) =>
      Effect.sync(() => {
        controller.abort();
      }),
  ).pipe(
    Effect.timeoutOrElse({
      duration: TIME_LIMIT,
      orElse: () => Effect.fail(failure('timeout')),
    }),
  );

export const fetcherLayer = (fetchFn: FetchFn): Layer.Layer<Fetcher> =>
  Layer.succeed(Fetcher, { fetch: (request) => fetchOne(fetchFn, request) });

/** The platform fetch, looked up at each call. */
export const FetcherLive: Layer.Layer<Fetcher> = fetcherLayer((input, init) =>
  globalThis.fetch(input, init),
);
