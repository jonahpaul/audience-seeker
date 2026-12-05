# 0009: Catch-up for due sources

Work item for C17 (source lifecycle) and the stored-state parts of C11 and C13. It replaces the `isDue` formula and the accepted limitation in 0001, and extends the markers file of 0006.

## Why

0001 made a source due only on the one tick its cadence falls on, with no stored time. A run that is late, early or missing therefore skips the source for a whole cadence, and the hosted scheduler starts runs late and drops some. In the first day of scheduled collection, runs landed in the wrong half hour and three sources were never fetched. A skipped source is lost data, so this is fixed now and not deferred.

## Rule

Each source has **slots** as long as its cadence, counted from the Unix epoch: `slot(t) = floor(t / (cadence_minutes × 60 000))`. A 60-minute source has one slot per UTC hour, a 1440-minute source one per UTC day.

- The markers file records, per source, `checked`: the start of the tick of the last run in which the source gave a usable answer.
- A fetchable source is **due** when it has no `checked`, or when the run's instant is in a later slot than `checked`: `slot(now) > slot(checked)`.
- A `checked` later than the run's instant is not trusted: the source is due.
- A cadence that is not a positive finite number is never due.

So a source is fetched by the first run in each of its slots, whenever that run happens; a second run in the same slot does not fetch it again; and a source nobody fetched for several slots is fetched once, not once per missed slot. Changing a source's cadence needs no migration, because both sides of the comparison use the new cadence.

`checked` is set only when the source's outcome in the run is `ok` (fetched and parsed, or not modified). After a failure or a malformed answer it is left as it was, so the source is tried again by the next run. A dry run writes nothing, as before. One exception was added by 0012: a source answered with status 429 also gets `checked`, with its validators kept, so it waits for its next slot.

## Interface

```ts
// src/domain/config.ts
/** The start, in epoch milliseconds, of the tick that contains this instant. */
export declare const tickStart: (config: SourcesConfig, nowMillis: number) => number;

/** True when the instant is in a later slot of the source's cadence than `checkedMillis`. */
export declare const isDue: (
  source: Source,
  nowMillis: number,
  checkedMillis: number | null,
) => boolean;

/** The sources to fetch in this run: fetchable and due, in configuration order. */
export declare const selectSources: (
  config: SourcesConfig,
  nowMillis: number,
  checked: ReadonlyMap<SourceId, number>, // a source that is absent was never checked
) => ReadonlyArray<Source>;

// src/domain/markers.ts
export interface SourceMarkers {
  readonly source: SourceId;
  readonly etag: string | null;
  readonly lastModified: string | null;
  readonly checked: string | null; // 'YYYY-MM-DDTHH:MM:SS.sssZ'
}
```

`isDue` no longer takes the configuration. `isFetchable`, `encodeMarkersFile`, `decodeMarkersFile` and `run` keep their signatures.

## The markers file

`state/markers.json` becomes version 2: `{ "latest_digest", "sources": [{ "checked", "etag", "last_modified", "source" }], "version": 2 }`.

- `checked` is null or a UTC instant written exactly as `YYYY-MM-DDTHH:MM:SS.sssZ` that exists (the text equals what `new Date(text).toISOString()` gives). Anything else is `invalid_value`; a missing `checked` in a version 2 file is `missing`.
- **Version 1 files are still read.** A version 1 file has no `checked`; each entry decodes with `checked: null`. In a version 1 file a `checked` key is an `unknown_key`, as before. Any other version is refused as before. The stored state in use today is version 1, and a file that cannot be decoded ends the run, so this is a criterion and not a courtesy.
- The encoder always writes version 2.
- A source has an entry when any of `checked`, `etag` and `last_modified` is not null. An answer without validators now leaves an entry with only `checked`.

## The run

- The run reads the markers before selecting, and selects with each source's `checked`.
- A source whose outcome is `ok` gets `checked` set to the start of the tick that contains the run's start instant. With `NotModified`, the validators stay and `checked` moves.
- A failed or malformed source keeps its whole entry, `checked` included (except a rate-limited one, 0012).
- A source that is configured but not selected keeps its entry; entries of sources no longer configured are dropped, as before.
- Write order and "write only if changed" are unchanged. The markers file now changes at most once per tick for a given source.

## Acceptance criteria

1. `isDue`: never checked is due. Checked in the current slot is not due, at the first and at the last millisecond of the slot. Checked in the previous slot is due at the first millisecond of the next. Checked several slots ago is due. Checked later than now is due. Cadences of 30, 60, 120 and 1440 minutes each follow the rule; a cadence of 0, a negative one, `NaN` and `Infinity` are never due.
2. `isDue` ignores status and dates; `selectSources` returns only sources that are fetchable and due, in file order (seeded property over generated configurations and checked times).
3. `tickStart` is the largest multiple of the tick length not after the instant.
4. Markers file: version 2 round-trips; the encoder writes version 2 and sorts by source; a version 1 file with the entries written today decodes with `checked: null`; version 1 with a `checked` key, version 2 without it, a `checked` that is not a string or null, and a `checked` in a wrong format or naming an instant that does not exist are each refused with the fixed path and code. Versions 0 and 3 are refused.
5. Run, late or shifted: a 60-minute source checked in the previous hour is requested by a run that starts 40 minutes into the hour, and not by a second run 15 minutes later.
6. Run, missing runs: a 1440-minute source whose last check was three days ago is requested once by the next run, at any time of day.
7. Run, first run on version 1 state: every fetchable source is requested, and the file written is version 2 with `checked` at the start of the run's tick.
8. Run, outcomes: after `ok` and after `NotModified`, `checked` moves and validators follow the 0006 rules. After a failure of each class and after a malformed answer the entry is byte-identical, and the source is requested again by the next run in the same slot.
9. Run, no validators: an `ok` answer without `ETag` and `Last-Modified` leaves an entry with only `checked`, and the source is not requested again in that slot.
10. Dry run: sources are requested and no file changes, so a second dry run requests them again.
11. Determinism: the same configuration, state, answers and clock give byte-identical files (C13).

## Replaced

- 0001: the `isDue` signature and formula, the 00:00 UTC statement, the accepted limitation, and criterion 7's cadence table.
- 0006: the markers file format line, "an answer with neither validator removes that source's markers", and the reading of criterion 6 for "not due".
