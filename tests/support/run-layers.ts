// Test layers for the collection run (docs/decisions/0006, "Services"): a fetcher that answers
// from a map of address to response or failure and records every request, an in-memory store
// that records its writes in order and can be told to fail a read or a write, and a log sink
// that collects lines; and, since 0013, a renderer that answers from a map of address to finished
// HTML or failure. Nothing here touches the network, the file system or the real clock.
//
// The shapes below repeat the note's declarations, so these helpers keep their types while the
// service modules are missing; the layers are checked against the real services once they exist.
import { Effect, Layer } from 'effect';

import { Fetcher } from '../../src/services/fetcher.js';
import { LogSink } from '../../src/services/logger.js';
import { Store } from '../../src/services/store.js';
import { isRecord } from './config-checks.js';

export interface FetchRequestShape {
  readonly url: string;
  readonly etag: string | null;
  readonly lastModified: string | null;
  // Since docs/decisions/0015: added to the query by the fetcher at the moment of the request.
  readonly credential?: { readonly param: string; readonly value: string };
}

export type FetchResponseShape =
  | {
      readonly _tag: 'Fetched';
      readonly body: string;
      readonly etag: string | null;
      readonly lastModified: string | null;
    }
  | { readonly _tag: 'NotModified' };

export type FetchErrorClass =
  | 'network'
  | 'timeout'
  | 'http_client_error'
  | 'rate_limited'
  | 'http_server_error'
  | 'too_large';

export interface FetchFailureShape {
  readonly _tag: 'FetchFailure';
  readonly errorClass: FetchErrorClass;
}

export interface StoreFailureShape {
  readonly _tag: 'StoreFailure';
}

export type FetchAnswer = FetchResponseShape | FetchFailureShape;

export const FETCH_ERROR_CLASSES: ReadonlyArray<FetchErrorClass> = [
  'network',
  'timeout',
  'http_client_error',
  'rate_limited',
  'http_server_error',
  'too_large',
];

export const fetched = (
  body: string,
  etag: string | null = null,
  lastModified: string | null = null,
): FetchResponseShape => ({ _tag: 'Fetched', body, etag, lastModified });

export const NOT_MODIFIED: FetchResponseShape = { _tag: 'NotModified' };

export const fetchFailure = (errorClass: FetchErrorClass): FetchFailureShape => ({
  _tag: 'FetchFailure',
  errorClass,
});

/** A plain copy of a request; `credential` (docs/decisions/0015) only when the request has one. */
const copyRequest = (request: FetchRequestShape): FetchRequestShape => {
  const plain = { url: request.url, etag: request.etag, lastModified: request.lastModified };
  const credential = request.credential;
  if (credential === undefined) return plain;
  return { ...plain, credential: { param: credential.param, value: credential.value } };
};

/**
 * A fetcher that answers from `answers`, looked up by the exact address. An address that is
 * not in the map fails with `network`. The map is read on every call, so a test may change it
 * between runs. Every request is recorded, in order, as a plain copy; a request without a
 * credential is recorded with exactly the three fields it had before docs/decisions/0015.
 */
export function testFetcher(answers: Map<string, FetchAnswer> = new Map()) {
  const requests: Array<FetchRequestShape> = [];
  const answer = (request: FetchRequestShape): FetchEffect => {
    requests.push(copyRequest(request));
    const found = answers.get(request.url);
    if (found === undefined) return Effect.fail(fetchFailure('network'));
    if (found._tag === 'FetchFailure') return Effect.fail(found);
    return Effect.succeed(found);
  };
  const fetch = (request: FetchRequestShape): FetchEffect => {
    return Effect.suspend(() => answer(request));
  };
  const layer = Layer.succeed(Fetcher, { fetch });
  return { answers, requests, layer };
}

type FetchEffect = Effect.Effect<FetchResponseShape, FetchFailureShape>;

// The renderer of docs/decisions/0013, part A. Its shapes repeat the note's declarations and this
// file does not import src/services/renderer.ts, so the tests that do not render keep loading
// while that module is missing. A test provides `render` as the Renderer service itself.

export interface RenderRequestShape {
  readonly url: string;
  readonly waitFor: string;
}

export type RenderErrorClass = 'network' | 'timeout' | 'too_large' | 'internal';

export interface RenderFailureShape {
  readonly _tag: 'RenderFailure';
  readonly errorClass: RenderErrorClass;
}

/** The finished HTML of the page, or the failure the renderer gives for it. */
export type RenderAnswer = string | RenderFailureShape;

export const RENDER_ERROR_CLASSES: ReadonlyArray<RenderErrorClass> = [
  'network',
  'timeout',
  'too_large',
  'internal',
];

export const renderFailure = (errorClass: RenderErrorClass): RenderFailureShape => ({
  _tag: 'RenderFailure',
  errorClass,
});

type RenderEffect = Effect.Effect<string, RenderFailureShape>;

/**
 * A renderer that answers from `answers`, looked up by the exact address. An address that is
 * not in the map fails with `network`. The map is read on every call, so a test may change it
 * between runs. Every request is recorded, in order, as a plain copy of its two fields.
 */
export function testRenderer(answers: Map<string, RenderAnswer> = new Map()) {
  const requests: Array<RenderRequestShape> = [];
  const answer = (request: RenderRequestShape): RenderEffect => {
    requests.push({ url: request.url, waitFor: request.waitFor });
    const found = answers.get(request.url);
    if (found === undefined) return Effect.fail(renderFailure('network'));
    if (typeof found !== 'string') return Effect.fail(found);
    return Effect.succeed(found);
  };
  const render = (request: RenderRequestShape): RenderEffect => {
    return Effect.suspend(() => answer(request));
  };
  return { answers, requests, render };
}

// The Credentials service of docs/decisions/0015. As with the renderer, this file does not import
// src/services/credentials.ts, so the tests that use no credential keep loading while that module
// is missing. A test provides `get` as the Credentials service itself.

/**
 * A credentials service that answers from `values`, looked up by the variable's name. A name
 * that is not in the map, or maps to null, gives null. The map is read on every call, so a test
 * may change it between runs. Every name asked for is recorded, in order.
 */
export function testCredentials(values: Map<string, string | null> = new Map()) {
  const calls: Array<string> = [];
  const get = (name: string): Effect.Effect<string | null> => {
    return Effect.sync(() => {
      calls.push(name);
      return values.get(name) ?? null;
    });
  };
  return { values, calls, get };
}

type StoreEffect<A> = Effect.Effect<A, StoreFailureShape>;

export interface WriteRecord {
  readonly path: string;
  readonly text: string;
}

/**
 * A store over a Map of relative path to text. Successful writes are recorded in order; a write
 * to a path in `failWrites` (or a read of a path in `failReads`) fails with a StoreFailure and
 * leaves the map unchanged, as an atomic write would.
 */
export function memoryStore(initial: Iterable<readonly [string, string]> = []) {
  const files = new Map<string, string>(initial);
  const writes: Array<WriteRecord> = [];
  const failedWrites: Array<string> = [];
  const failWrites = new Set<string>();
  const failReads = new Set<string>();
  const failure: StoreFailureShape = { _tag: 'StoreFailure' };
  const readNow = (path: string): StoreEffect<string | null> => {
    if (failReads.has(path)) return Effect.fail(failure);
    return Effect.succeed(files.get(path) ?? null);
  };
  const writeNow = (path: string, text: string): StoreEffect<void> => {
    if (failWrites.has(path)) {
      failedWrites.push(path);
      return Effect.fail(failure);
    }
    files.set(path, text);
    writes.push({ path, text });
    return Effect.void;
  };
  const read = (path: string): StoreEffect<string | null> => {
    return Effect.suspend(() => readNow(path));
  };
  const write = (path: string, text: string): StoreEffect<void> => {
    return Effect.suspend(() => writeNow(path, text));
  };
  const layer = Layer.succeed(Store, { read, write });
  return { files, writes, failedWrites, failWrites, failReads, layer };
}

/** A log sink that keeps every line in memory. */
export function collectingSink() {
  const lines: Array<string> = [];
  const layer = Layer.succeed(LogSink, {
    write: (line: string) => {
      return Effect.sync(() => {
        lines.push(line);
      });
    },
  });
  return { lines, layer };
}

// The allow-list of docs/decisions/0002 (with `rate_limited` since 0012 and the adapter
// `rendered-page` since 0013), written out again so the check is independent of the logger.
// Each event maps to its required and optional fields.
interface EventFields {
  readonly required: ReadonlyArray<string>;
  readonly optional: ReadonlyArray<string>;
}

const EVENT_FIELDS: Readonly<Record<string, EventFields>> = {
  run_started: { required: [], optional: ['sources'] },
  source_failed: { required: ['source', 'adapter', 'error_class'], optional: ['duration_ms'] },
  run_finished: {
    required: [],
    // 'too_old' since docs/decisions/0016, rule 8.
    optional: ['sources', 'failed', 'items', 'matched', 'stored', 'too_old', 'duration_ms'],
  },
  log_rejected: { required: [], optional: [] },
};

const COUNT_FIELDS = new Set([
  'sources',
  'items',
  'matched',
  'stored',
  'failed',
  'duration_ms',
  // Since docs/decisions/0016, rule 8.
  'too_old',
]);
// 'rendered-page' since docs/decisions/0013, rule 7.
const ADAPTERS = new Set(['json-api', 'feed', 'page', 'rendered-page']);
const ERROR_CLASSES = new Set([
  'network',
  'timeout',
  'http_client_error',
  'rate_limited',
  'http_server_error',
  'malformed',
  'too_large',
  'config',
  'storage',
  'internal',
  // Since docs/decisions/0015, rule 7.
  'credential_missing',
]);
const SOURCE_ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** Why a log line breaks the allow-list, or null when it keeps to it. */
export const allowListViolation = (line: string): string | null => {
  if (line.includes('\n') || line.includes('\r')) return 'the line holds a line break';
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return 'the line is not JSON';
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return 'the line is not a JSON object';
  }
  const fields = new Map<string, unknown>(Object.entries(parsed));
  const event = fields.get('event');
  if (typeof event !== 'string') return 'the line has no event';
  const allowed = EVENT_FIELDS[event];
  if (allowed === undefined) return 'the event is not allow-listed';
  for (const key of allowed.required) {
    if (!fields.has(key)) return 'a required field is missing';
  }
  for (const [key, value] of fields) {
    if (key === 'event') continue;
    if (!allowed.required.includes(key) && !allowed.optional.includes(key)) {
      return 'a field is not allowed on this event';
    }
    if (COUNT_FIELDS.has(key)) {
      if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
        return 'a count is not a non-negative integer';
      }
    } else if (key === 'source') {
      if (typeof value !== 'string' || value.length < 2 || value.length > 32) return 'bad source';
      if (!SOURCE_ID.test(value)) return 'bad source';
    } else if (key === 'adapter') {
      if (typeof value !== 'string' || !ADAPTERS.has(value)) return 'bad adapter';
    } else if (key === 'error_class') {
      if (typeof value !== 'string' || !ERROR_CLASSES.has(value)) return 'bad error class';
    }
  }
  return null;
};

/** The parsed lines whose event is `event`. Assumes the lines are JSON objects. */
export const linesOf = (
  lines: ReadonlyArray<string>,
  event: string,
): ReadonlyArray<Readonly<Record<string, unknown>>> => {
  const out: Array<Readonly<Record<string, unknown>>> = [];
  for (const line of lines) {
    const value: unknown = JSON.parse(line);
    if (isRecord(value) && value['event'] === event) out.push(value);
  }
  return out;
};
