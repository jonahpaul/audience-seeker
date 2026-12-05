# 0012: A separate class for rate limits

Work item for contracts C08, C16 and C17. It extends 0002 (the logger's allow-list), 0006 (the run) and 0009 (when a source is due).

## Why

Every final status from 400 to 499 is one class, `http_client_error`. In the first run with listing and page sources, two sources that answer normally from another network were refused from the scheduled job, and the public log could not say whether the answer was "slow down" (status 429) or a standing refusal. The two call for different actions: wait, or stop asking. The status class is not private, so the log may carry it.

A source that says "slow down" must also not be asked again 30 minutes later. Today every failed source is retried on the next run (0009).

## Interface

```ts
// src/services/fetcher.ts
export interface FetchFailure {
  readonly _tag: 'FetchFailure';
  readonly errorClass:
    | 'network'
    | 'timeout'
    | 'http_client_error'
    | 'rate_limited'
    | 'http_server_error'
    | 'too_large';
}

// src/services/logger.ts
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
  | 'internal';
```

Nothing else in a public signature changes. The markers file keeps version 2 and its fields.

## Rules

1. **Fetcher.** A final status of 429 is `rate_limited`. Every other status from 400 to 499 stays `http_client_error`. "Final" means after redirects, as for every other status. The body of a 429 answer is not read. `Retry-After` is not read.
2. **Logger.** `rate_limited` joins the allow-list of `error_class` values. Nothing else about the logger changes: a value outside the list is still rejected.
3. **Run, outcome.** A source whose fetch fails with `rate_limited` has the outcome `failed`: its health is `failing`, nothing of it is stored, stored evidence is untouched, it counts in `failed` of `run_finished`, and its `source_failed` line carries `error_class: "rate_limited"`. For a paged source this holds whichever page was answered 429 (all or nothing, as in 0010).
4. **Run, when it is asked again.** A rate-limited source's `checked` is set to the start of this run's tick, exactly as for an `ok` answer. Its stored `etag` and `last_modified` are kept as they were; a source with no stored entry gets one with both `null`. By 0009 the source is therefore not due again until its next cadence slot. This is the only failure that moves `checked`: every other failed or malformed source keeps its whole entry and is retried on the next run.

## Acceptance criteria

1. The live fetcher answers `rate_limited` for a final 429, including a 429 reached through a redirect, and `http_client_error` for 400, 401, 403, 404, 428, 430 and 499.
2. The logger prints a `source_failed` line with `error_class: "rate_limited"`, and still rejects an unknown class.
3. A run in which one source is answered 429: the log has that source's line with `rate_limited`; `run_finished` counts it in `failed`; its health is `failing`; evidence stored before the run is byte-identical after it; the other sources of the run are processed as usual.
4. After that run the markers file gives the source `checked` equal to the tick start, with the `etag` and `last_modified` it had before (or `null` for both when it had no entry).
5. A second run in the same cadence slot makes no request to that source. A run in the next slot requests it again, with the kept validators, and an `ok` answer then returns its health to `ok`.
6. A source answered 403 in the same position keeps its markers entry unchanged and is requested again by the next run in the same slot.
7. A paged source answered 429 on its second page: `rate_limited`, nothing stored, `checked` set, no further page requested.
8. The same inputs and Clock give byte-identical state files.

## Out of scope

- Reading `Retry-After`.
- Backing off sources that fail in other ways (on the hardening list).
- A per-source response size limit (on the hardening list).
