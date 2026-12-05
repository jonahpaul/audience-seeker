# 0002: Allow-listed logger

Work item for build step 5 (spec §11). Contract: C16. Spec sections: §3.4, §7.1 (public-repository workflow safety).

Workflow logs in the public repository are world-readable. Everything the pipeline prints goes through this one logger, and the logger can only print a fixed set of fields with fixed kinds of value. There is no free-text field.

## Module

`src/services/logger.ts`.

```ts
import type { Effect } from 'effect';
import { Context } from 'effect';
import type { AdapterType, SourceId } from '../domain/config.js';

export type LogEventName = 'run_started' | 'source_failed' | 'run_finished' | 'log_rejected';

export type ErrorClass =
  | 'network'
  | 'timeout'
  | 'http_client_error'
  | 'rate_limited' // added by 0012
  | 'http_server_error'
  | 'malformed'
  | 'too_large'
  | 'config'
  | 'storage'
  | 'internal';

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
}

/**
 * Pure. Returns the one line to print for these fields, without a trailing newline.
 * Input that breaks any rule below returns the line for `{ event: 'log_rejected' }`.
 * Never throws, whatever it is given.
 */
export declare const formatLogLine: (fields: unknown) => string;

/** Where lines go. Production writes to standard output; tests collect them. */
export class LogSink extends Context.Service<
  LogSink,
  { readonly write: (line: string) => Effect.Effect<void> }
>()('services/LogSink') {}

/** Formats the fields and writes the line to the sink. Never fails. */
export declare const log: (fields: LogFields) => Effect.Effect<void, never, LogSink>;
```

## Rules

- A line is a JSON object on one line. Keys are in ascending order, there is no whitespace, and absent fields are omitted. Example: `{"adapter":"feed","duration_ms":412,"error_class":"timeout","event":"source_failed","source":"src-001"}`.
- `event` is required and is one of the listed names.
- `source` matches the source id shape from 0001: `^[a-z0-9]+(-[a-z0-9]+)*$`, 2 to 32 characters.
- `adapter` and `error_class` are one of their listed values. _Extended by 0011:_ `adapter` also takes `page`.
- `sources`, `items`, `matched`, `stored`, `failed` and `duration_ms` are safe integers from 0 to 1 000 000 000.
- Each event allows only its own fields, and a field on the wrong event is a rule break:

  | Event           | Required                           | Optional                                                         |
  | --------------- | ---------------------------------- | ---------------------------------------------------------------- |
  | `run_started`   |                                    | `sources`                                                        |
  | `source_failed` | `source`, `adapter`, `error_class` | `duration_ms`                                                    |
  | `run_finished`  |                                    | `sources`, `failed`, `items`, `matched`, `stored`, `duration_ms` |
  | `log_rejected`  |                                    |                                                                  |

- Anything else is a rule break: an unknown key, a wrong type, a value outside its set or range, a non-object input, an object with a prototype other than `Object.prototype` or `null`, or a field defined as a getter. The whole line is then replaced by `{"event":"log_rejected"}`. Nothing from the rejected input is printed, not even its key names.
- Every own property counts, however it is defined: a symbol key or a non-enumerable key is an unknown key, and an allow-listed key that is non-enumerable is a rule break too.
- A key that is present with the value `undefined` is a rule break; an absent field is left out by not having the key. A count of `-0` is accepted and printed as `0`.
- A revoked proxy or one whose traps throw gives the rejected line. Whether a well-behaved proxy around valid fields is accepted is not specified.
- The logger adds nothing of its own: no timestamp, no host name, no message text. The same fields always give the same line.

## Why the list is this narrow

The hosting service stamps every log line with a time, and anyone can read the log run after run. A line per source with its item and match counts would show when the subject is in the news, when each source starts and stops being collected, how often it is polled, and enough about each feed's size and response time to guess which public feed it is. So:

- Counts appear only as totals for the whole run. There is no per-source count.
- A source is named only when it fails. A source that was fetched, was not modified or was not due leaves no line. Its health goes to the private record, where the dashboard reads it.
- `source` has the type `SourceId`, a branded string that only `decodeSourcesConfig` produces. Pipeline code therefore cannot pass a word it derived from fetched text or from another configuration value, even one that has the shape of an id. The runtime shape check stays as the second line of defence.

## Acceptance criteria

1. For each event, a line with every field that event allows equals a hand-written expected string, with keys in order.
2. Each field has an accepted value and a rejected one. Each event rejects every field outside its own row of the table, and `source_failed` rejects a line missing any required field. Rejection always gives exactly `{"event":"log_rejected"}`.
3. Adversarial input (seeded property): for arbitrary JSON-like values, including objects with extra keys and long strings, `formatLogLine` never throws, always returns a single line that parses as JSON, and the parsed object has only allow-listed keys with allow-listed values.
4. No leak (seeded property): when the input holds a planted string of 8 or more characters anywhere (as a value, as a key, nested), the output never contains it. Use planted strings that look like what must never be logged: an address under `.example`, a title, an invented person's name, a configuration value.
5. `source` rejects an address, a string with a space, an uppercase string and a 33-character string.
6. `log` writes exactly one line to the sink per run of the effect, equal to `formatLogLine` of the same fields, and writes the rejected line when called with a broken value cast past the type checker.
7. Two calls with the same fields give byte-identical lines.

8. A value is read once, from its property descriptor. A proxy that passes the prototype check and then throws from its `ownKeys` trap, or from its `getOwnPropertyDescriptor` trap, gives the rejected line. A proxy whose descriptors describe valid fields while its `get` trap returns planted text never has that text printed.

A later item (the pipeline) adds the second half of C16: a fixture run with adversarial source text whose captured output is scanned for the fixture's addresses, names and text.
