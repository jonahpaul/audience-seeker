// Allow-listed logger (docs/decisions/0002; contract C16; spec §3.4).
//
// Workflow logs are world-readable, so this is the only place the pipeline prints anything,
// and it can print only a fixed set of fields with fixed kinds of value, each event only its
// own fields. There is no free-text field, no per-source count, and a source is named only
// when it fails.
//
// `formatLogLine` is pure and total. It never serializes its input: it inspects the input's
// own property descriptors (so a getter is detected without being called), reads each allowed
// value once, checks it, and builds the line key by key from checked values in a fixed order.
// Any rule break, and anything thrown along the way (a revoked proxy, a throwing trap), gives
// the rejected line, which holds nothing taken from the input.
import type { Effect } from 'effect';
import { Context } from 'effect';

import type { AdapterType, SourceId } from '../domain/config.js';

export type LogEventName = 'run_started' | 'source_failed' | 'run_finished' | 'log_rejected';

export type ErrorClass =
  | 'network'
  | 'timeout'
  | 'http_client_error'
  | 'rate_limited'
  | 'http_server_error'
  | 'malformed'
  | 'too_large'
  | 'config'
  | 'storage'
  | 'internal'
  | 'credential_missing'; // a keyed source with no usable value (docs/decisions/0015, rule 7)

export interface LogFields {
  readonly event: LogEventName;
  readonly source?: SourceId; // only the configuration decoder can make one (0001)
  readonly adapter?: AdapterType;
  readonly error_class?: ErrorClass;
  readonly sources?: number;
  readonly items?: number;
  readonly matched?: number;
  readonly stored?: number;
  readonly failed?: number;
  readonly duration_ms?: number;
  readonly too_old?: number; // entries dropped by an age limit (docs/decisions/0016, rule 8)
  readonly events?: number; // events stored after the run (docs/decisions/0021, rule 14)
  readonly events_changed?: number; // events new or different from what was stored (0021, rule 14)
  readonly signals_failed?: number; // entries whose signal could not be read (0021, after review)
  readonly alerts?: number; // alerts in state/alerts.json after the run (0026, part A, rule 6)
}

// ---------------------------------------------------------------------------------------
// The allow-list
// ---------------------------------------------------------------------------------------

type FieldKey = Exclude<keyof LogFields, 'event'>;

const EVENTS: ReadonlyArray<LogEventName> = [
  'run_started',
  'source_failed',
  'run_finished',
  'log_rejected',
];
// 'rendered-page' since docs/decisions/0013, rule 7.
const ADAPTERS: ReadonlyArray<AdapterType> = ['json-api', 'feed', 'page', 'rendered-page'];
const ERROR_CLASSES: ReadonlyArray<ErrorClass> = [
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
  // Since docs/decisions/0015, rule 7. The variable's and the parameter's names are never logged.
  'credential_missing',
];

/** The fields each event allows besides `event`: the table in docs/decisions/0002. */
const ROWS: Readonly<
  Record<
    LogEventName,
    { readonly required: ReadonlyArray<FieldKey>; readonly optional: ReadonlyArray<FieldKey> }
  >
> = {
  run_started: { required: [], optional: ['sources'] },
  source_failed: { required: ['source', 'adapter', 'error_class'], optional: ['duration_ms'] },
  run_finished: {
    required: [],
    // 'too_old' since docs/decisions/0016, rule 8; 'events' and 'events_changed' since
    // docs/decisions/0021, rule 14, and 'signals_failed' since its review; 'alerts' since
    // docs/decisions/0026, part A, rule 6. Nothing else about an event, an entry's signal or
    // an alert is ever logged.
    optional: [
      'sources',
      'failed',
      'items',
      'matched',
      'stored',
      'too_old',
      'events',
      'events_changed',
      'signals_failed',
      'alerts',
      'duration_ms',
    ],
  },
  log_rejected: { required: [], optional: [] },
};

const SOURCE_ID_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const SOURCE_ID_MIN = 2;
const SOURCE_ID_MAX = 32;
const MAX_COUNT = 1_000_000_000;

const REJECTED_LINE = '{"event":"log_rejected"}';

/**
 * Checks a value and returns the JSON text to print for it, or `undefined` if the value is
 * not allowed. The text is built from the allow-list or from a value whose shape the check has
 * just fixed (digits, or lowercase letters, digits and hyphens), never copied unchecked.
 */
type Render = (value: unknown) => string | undefined;

const indexIn = (list: ReadonlyArray<string>, value: unknown): number =>
  typeof value === 'string' ? list.indexOf(value) : -1;

const oneOf =
  (list: ReadonlyArray<string>): Render =>
  (value) => {
    const index = indexIn(list, value);
    return index === -1 ? undefined : `"${list[index]}"`;
  };

const count: Render = (value) => {
  if (typeof value !== 'number') return undefined;
  if (!Number.isSafeInteger(value) || value < 0 || value > MAX_COUNT) return undefined;
  // `-0` passes the checks above; `String(-0)` is "0".
  return String(value);
};

const sourceId: Render = (value) => {
  if (typeof value !== 'string') return undefined;
  if (value.length < SOURCE_ID_MIN || value.length > SOURCE_ID_MAX) return undefined;
  if (!SOURCE_ID_PATTERN.test(value)) return undefined;
  return `"${value}"`;
};

/** Every field other than `event`, with its check. */
const RENDERERS: ReadonlyMap<string, Render> = new Map<FieldKey, Render>([
  ['adapter', oneOf(ADAPTERS)],
  ['alerts', count],
  ['duration_ms', count],
  ['error_class', oneOf(ERROR_CLASSES)],
  ['events', count],
  ['events_changed', count],
  ['failed', count],
  ['items', count],
  ['matched', count],
  ['signals_failed', count],
  ['source', sourceId],
  ['sources', count],
  ['stored', count],
  ['too_old', count],
]);

/** Every key, `event` included, in ascending order: the order of the output line. */
const KEY_ORDER: ReadonlyArray<string> = [
  'adapter',
  'alerts',
  'duration_ms',
  'error_class',
  'event',
  'events',
  'events_changed',
  'failed',
  'items',
  'matched',
  'signals_failed',
  'source',
  'sources',
  'stored',
  'too_old',
];

// ---------------------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------------------

/**
 * Returns the checked JSON text of each present field, `event` included, or `undefined` on
 * any rule break. May throw when the input is a hostile proxy; the caller turns that into a
 * rejection.
 */
const checkFields = (fields: unknown): ReadonlyMap<string, string> | undefined => {
  if (typeof fields !== 'object' || fields === null) return undefined;
  const proto: unknown = Reflect.getPrototypeOf(fields);
  if (proto !== Object.prototype && proto !== null) return undefined;

  const keys = Reflect.ownKeys(fields);
  if (keys.length > KEY_ORDER.length) return undefined;

  let event: LogEventName | undefined;
  const rendered = new Map<string, string>();
  for (const key of keys) {
    if (typeof key !== 'string') return undefined;
    const render = RENDERERS.get(key);
    if (key !== 'event' && render === undefined) return undefined;
    const descriptor = Reflect.getOwnPropertyDescriptor(fields, key);
    if (descriptor === undefined) return undefined;
    if (!('value' in descriptor)) return undefined; // a getter or setter
    if (descriptor.enumerable !== true) return undefined;
    const value: unknown = descriptor.value; // the one read of this value
    if (render === undefined) {
      const index = indexIn(EVENTS, value);
      if (index === -1) return undefined;
      event = EVENTS[index];
      rendered.set(key, `"${event}"`);
    } else {
      const text = render(value);
      if (text === undefined) return undefined;
      rendered.set(key, text);
    }
  }

  if (event === undefined) return undefined;
  const row = ROWS[event];
  for (const key of rendered.keys()) {
    if (key === 'event') continue;
    if (!row.required.some((k) => k === key) && !row.optional.some((k) => k === key)) {
      return undefined; // a field of another event
    }
  }
  for (const key of row.required) {
    if (!rendered.has(key)) return undefined;
  }
  return rendered;
};

/**
 * Pure. Returns the one line to print for these fields, without a trailing newline.
 * Input that breaks any rule returns the line for `{ event: 'log_rejected' }`.
 * Never throws, whatever it is given.
 */
export const formatLogLine = (fields: unknown): string => {
  let rendered: ReadonlyMap<string, string> | undefined;
  try {
    rendered = checkFields(fields);
  } catch {
    return REJECTED_LINE;
  }
  if (rendered === undefined) return REJECTED_LINE;

  const parts: Array<string> = [];
  for (const key of KEY_ORDER) {
    const text = rendered.get(key);
    if (text !== undefined) parts.push(`"${key}":${text}`);
  }
  return `{${parts.join(',')}}`;
};

// ---------------------------------------------------------------------------------------
// Effectful logging
// ---------------------------------------------------------------------------------------

/** Where lines go. Production writes to standard output; tests collect them. */
export class LogSink extends Context.Service<
  LogSink,
  { readonly write: (line: string) => Effect.Effect<void> }
>()('services/LogSink') {}

/** Formats the fields and writes the line to the sink. Never fails. */
export const log = (fields: LogFields): Effect.Effect<void, never, LogSink> =>
  LogSink.use((sink) => sink.write(formatLogLine(fields)));
