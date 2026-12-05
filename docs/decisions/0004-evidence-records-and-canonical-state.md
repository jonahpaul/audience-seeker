# 0004: Evidence records, source health and canonical state

Work item for build step 5 (spec §11). Contracts: C01 (for stored records), C02, the pure parts of C18, and the stored-state part of C09. Spec sections: §3 (the paragraph on stored records and canonical JSON), §3.1.

An adapter turns a source's response into items. An item that mentions the subject becomes one evidence record; any other item is dropped and nothing about it is kept. Evidence records are the only collected data the first phase stores. Events, identity across sources and scoring come in the second phase and will be built on these records.

## Modules

All pure: no IO, no clock, no environment access.

### `src/domain/dates.ts`

```ts
/** The calendar date of an instant in an IANA time zone, as 'YYYY-MM-DD'. Null when it cannot be computed. */
export declare const localDate: (millis: number, timeZone: string) => string | null;

/** True for a real calendar date written 'YYYY-MM-DD'. */
export declare const isRealDate: (value: string) => boolean;
```

`src/domain/config.ts` already has this logic privately. Move it here and have `config.ts` use it; its behavior must not change.

### `src/domain/canonical.ts`

```ts
/** JSON text with a fixed layout, so equal values always give equal bytes. Throws on a value JSON cannot represent. */
export declare const encodeCanonical: (value: unknown) => string;
```

- Object keys in ascending order by code unit, at every depth. Arrays keep their order.
- Two-space indentation, `\n` line ends, one `\n` at the end of the text, no other trailing whitespace.
- Strings as `JSON.stringify` writes them. Numbers must be finite. `undefined`, functions, symbols, bigints and non-finite numbers throw a `TypeError` whose message names no value. A key whose value is `undefined` throws too: absent fields are left out by the caller.
- `JSON.parse(encodeCanonical(v))` deep-equals `v` for any JSON value `v`.
- Inputs are never changed in place, here or in any other function of this note.

### `src/domain/records.ts`

```ts
import type { Result } from 'effect';
import type { Source, SourceAuthority, SourceId } from './config.js';
import type { SubjectConfig } from './subject.js';

/** What an adapter produces for one entry of a source. Never stored. */
export interface FeedItem {
  readonly key: string; // the source's own id for the entry, or its link when it has no id
  readonly url: string | null;
  readonly title: string;
  readonly text: string; // plain text; adapters remove markup before this point
  readonly publishedAt: string | null; // an instant, as written by the source
}

export interface Evidence {
  readonly id: string;
  readonly source: SourceId;
  readonly authority: SourceAuthority;
  readonly itemKey: string;
  readonly url: string | null;
  readonly title: string;
  readonly publishedAt: string | null; // 'YYYY-MM-DDTHH:mm:ss.sssZ', or null when unknown
  readonly firstSeen: string; // 'YYYY-MM-DD'
  readonly match: 'name' | 'role_title';
  readonly excerpt: string;
  readonly contentHash: string; // 64 lowercase hex characters
}

export type StateIssueCode =
  | 'missing'
  | 'wrong_type'
  | 'unknown_key'
  | 'invalid_value'
  | 'duplicate_id';

export interface StateError {
  readonly _tag: 'StateError';
  readonly issues: ReadonlyArray<{ readonly path: string; readonly code: StateIssueCode }>;
}

export interface MergeResult {
  readonly evidence: ReadonlyArray<Evidence>; // sorted by id
  readonly added: ReadonlyArray<string>; // ids, sorted
  readonly changed: ReadonlyArray<string>; // ids, sorted
}

/** 'ev-' followed by the first 24 hex characters of SHA-256 over the source id, a line feed, and the item key. */
export declare const evidenceId: (source: SourceId, itemKey: string) => string;

/**
 * The evidence record for an item, or null when the item does not mention the subject
 * or has no usable key. `today` is the current date in the configured time zone.
 */
export declare const makeEvidence: (input: {
  readonly item: FeedItem;
  readonly source: Source;
  readonly subject: SubjectConfig;
  readonly timeZone: string;
  readonly today: string;
}) => Evidence | null;

/** Adds incoming records to the stored ones. Never drops a stored record. */
export declare const mergeEvidence: (
  stored: ReadonlyArray<Evidence>,
  incoming: ReadonlyArray<Evidence>,
) => MergeResult;

/** The canonical text of the evidence file. */
export declare const encodeEvidenceFile: (evidence: ReadonlyArray<Evidence>) => string;

/** Decodes the parsed JSON of the evidence file. Never throws. */
export declare const decodeEvidenceFile: (
  input: unknown,
) => Result.Result<ReadonlyArray<Evidence>, StateError>;
```

### `src/domain/health.ts`

```ts
import type { Result } from 'effect';
import type { SourceId } from './config.js';
import type { StateError } from './records.js';

export type HealthState = 'ok' | 'failing' | 'format_changed';

export interface SourceHealth {
  readonly source: SourceId;
  readonly state: HealthState;
  readonly since: string; // 'YYYY-MM-DD': the day the source entered this state
}

/** What one run found for one source. A response that was not modified counts as 'ok'. */
export type RunOutcome = 'ok' | 'failed' | 'malformed';

export declare const updateHealth: (input: {
  readonly stored: ReadonlyArray<SourceHealth>;
  readonly outcomes: ReadonlyArray<{ readonly source: SourceId; readonly outcome: RunOutcome }>;
  readonly activeSources: ReadonlyArray<SourceId>;
  readonly today: string;
}) => ReadonlyArray<SourceHealth>;

export declare const encodeHealthFile: (health: ReadonlyArray<SourceHealth>) => string;

export declare const decodeHealthFile: (
  input: unknown,
) => Result.Result<ReadonlyArray<SourceHealth>, StateError>;
```

## The evidence file

`state/evidence.json` in the private repository:

```json
{
  "evidence": [
    {
      "authority": "major_news",
      "content_hash": "…64 hex…",
      "excerpt": "… Mara Quill will speak at the Lantern Hall on Friday …",
      "first_seen": "2026-03-14",
      "id": "ev-0123456789abcdef01234567",
      "item_key": "tag:news.harborvale.example,2026:4471",
      "match": "name",
      "published_at": "2026-03-13T18:30:00.000Z",
      "source": "src-001",
      "title": "Council sets date for harbor festival",
      "url": "https://news.harborvale.example/2026/03/harbor-festival"
    }
  ],
  "version": 1
}
```

Keys are snake_case in the file and camelCase in memory. `encodeEvidenceFile` writes records sorted by `id` through `encodeCanonical`. `url` and `published_at` are always present and may be `null`.

## Rules

**From item to record (`makeEvidence`).**

- The item key is trimmed. An empty key, one longer than 500 characters, or one holding an unpaired surrogate gives null: without a stable key the record could not be recognized on the next run. A key that parses as an absolute URL with a user name or password is used with both removed, so a credential in a link never reaches the state file.
- The text searched is the title, a line feed, and the text. The subject is looked for with `findSubject` (0003), with `roleTitlesApply` taken from the source and `referenceDate` set to the local date of `publishedAt` in `timeZone`, or null when `publishedAt` is unknown. No hit gives null.
- `publishedAt` is kept only when it is an instant in one of two written forms, read strictly by the module's own parser and never by the platform's lenient date parsing. It is then written in UTC as `YYYY-MM-DDTHH:mm:ss.sssZ`.
  - ISO 8601 with a time and an explicit offset or `Z`: `2026-03-13T18:30:00Z`, `2026-03-13T10:30:00.250-08:00`.
  - The RFC 822 / RFC 1123 form that RSS uses: `Fri, 13 Mar 2026 18:30:00 GMT`, `13 Mar 2026 10:30 -0800`. The day name is optional and not checked against the date; seconds are optional; the zone is a numeric offset, `GMT`, `UT`, `Z`, or one of `EST EDT CST CDT MST MDT PST PDT` with the fixed offsets RFC 822 gives them.
  - Anything else is unknown and stored as null: a date without a time, a time without a zone, a day or time that does not exist (30 February, hour 25), or any other text. An unknown value is never replaced by the fetch time or by `today` (C02).
- `url` is kept only when it is an absolute `http` or `https` URL without a user name or password and at most 2000 characters; otherwise it is null. It is stored as written.
- `title` is the cleaned title (`cleanText`), cut to 200 code points with `…` as the last one when it was cut.
- `excerpt` and `match` come from the hit. `contentHash` is SHA-256, in lowercase hex, of the cleaned searched text encoded as UTF-8.
- `firstSeen` is `today`. `source` and `authority` come from the source. `id` is `evidenceId(source.id, key)`.
- Nothing else from the item is kept. The text itself is never stored (C18).

**Merging (`mergeEvidence`).**

- A stored record whose id is not in the incoming list is kept unchanged. A failed or skipped source therefore cannot remove anything.
- An incoming record with a new id is added.
- An incoming record whose id is already stored and whose `contentHash` is the same changes nothing: the stored record is kept as it is, including its `firstSeen`.
- When the `contentHash` differs, the stored record takes the incoming `authority`, `url`, `title`, `publishedAt`, `match`, `excerpt` and `contentHash`, and keeps its own `firstSeen`. Its id is listed under `changed`.
- If the incoming list holds the same id twice, the last one wins.
- The result is sorted by id, so the order in which sources were fetched cannot change the output. Merging the same incoming list a second time adds and changes nothing.

**Decoding (`decodeEvidenceFile`).**

- Unknown keys are rejected at both levels. `version` must be 1.
- Every field is required and checked: `id` is `ev-` plus 24 lowercase hex characters; `source` has the source id shape; `authority` and `match` are one of their values; `item_key` is a non-empty string of at most 500 characters; `url` is null or an address `makeEvidence` would keep (absolute `http`/`https`, no user name or password, at most 2000 characters); `title` and `excerpt` are strings; `published_at` is null or exactly `YYYY-MM-DDTHH:mm:ss.sssZ` naming a real instant; `first_seen` is a real date; `content_hash` is 64 lowercase hex characters.
- A repeated id is `duplicate_id` on the later record.
- Errors hold a path (for example `evidence[3].first_seen`) and a code, and never a value from the file, exactly as in 0001: input that is not an object reports path `''` with `wrong_type`, an unknown key reports `<unknown>` under its parent, and issues are unique and sorted by path, then code. A bad address, date or instant is `invalid_value`. Every issue is reported.
- A file that fails to decode is never treated as empty. The caller must stop and keep the file as it is (C08, C11).

**Source health.**

- An outcome maps to a state: `ok` to `ok`, `failed` to `failing`, `malformed` to `format_changed`.
- A source whose new state equals its stored state keeps its stored entry, including `since`. A source with a different state, or with no stored entry, gets `since = today`.
- A source with no outcome in this run (it was not due) keeps its stored entry unchanged.
- A stored entry whose source is not in `activeSources` is dropped. An outcome for a source not in `activeSources` is ignored.
- If a source has two outcomes, the last one wins.
- The result is sorted by source id. Running `updateHealth` again with the same outcomes and date changes nothing.
- `state/health.json` is `{ "sources": [{ "since", "source", "state" }], "version": 1 }` through `encodeCanonical`, sorted by source. Decoding follows 0004: unknown keys rejected, every field checked, a repeated source is `duplicate_id`, errors hold a path and a code only, and a file that fails to decode is never treated as empty.

## Acceptance criteria

1. `encodeCanonical`: a nested value with keys out of order equals a hand-written expected text, byte for byte. Equal values with different key order give equal text. Each unrepresentable value throws. Seeded property: for arbitrary JSON values, parsing the output gives back the value, and encoding the parsed output gives the same text.
2. `localDate` and `isRealDate`: the tables already in `tests/unit/config.lifecycle.test.ts` keep passing through `config.ts`; add direct cases for a zone ahead of UTC, one behind, a daylight-saving change in `Pacific/Auckland`, an unusable zone and a non-finite instant, and for real and unreal dates including 29 February in leap and non-leap years.
3. `makeEvidence` with a hand-built item, source and subject equals a hand-written expected record with every field, including the hash and id written out as literals worked out independently of the module.
4. No match gives null, for an item that does not mention the subject and for one that mentions only a role title when the source does not apply titles or the date is unknown or outside the range (C18, C19).
5. Unknowns stay unknown (C02), as a table: a `publishedAt` that is absent, date-only, without offset or garbage gives `publishedAt: null`, and `firstSeen` never leaks into it; a `url` that is relative, not `http`/`https`, has credentials or is too long gives `url: null`.
6. `publishedAt` normalization: instants with `Z`, with a positive and a negative offset, and with no milliseconds each equal a hand-written UTC string.
7. Keys: empty, whitespace-only and over-long keys give null; a key with surrounding spaces gives the same id as the trimmed key.
8. `mergeEvidence` table, each row worked out by hand: add to empty; add a new id; same id and same hash; same id and different hash; stored record absent from incoming; the same id twice in incoming. Check `evidence`, `added` and `changed` exactly.
9. Seeded properties for `mergeEvidence`: every stored id is in the result; the result is sorted by id with no repeats; merging is unchanged by shuffling the incoming list when its ids are distinct; merging the same incoming list twice equals merging it once, with nothing added or changed the second time. Pair these with the table in 8, since an implementation that returns the stored list unchanged would pass some of them.
10. The file: `encodeEvidenceFile` of two records in the wrong order equals a hand-written expected text; `decodeEvidenceFile(JSON.parse(text))` gives the records back. Each decode rule has a rejected input with its exact path and code and an accepted neighbour, and no failure repeats a value from the input.
11. Stable bytes: encoding, decoding and encoding again gives identical text.
12. `updateHealth` table, each row worked out by hand: first run; ok stays ok and keeps `since`; ok to failing; failing stays failing and keeps `since`; failing to format changed; back to ok; a source that was not due; a retired source dropped; an outcome for an inactive source ignored; two outcomes for one source. Seeded property: applying the same outcomes and date twice equals applying them once, and the result is sorted with one entry per active source at most.
13. Health file: encode equals a hand-written text; decode gives the entries back; each decode rule has a rejected input with its exact path and code; no failure repeats a value from the input.
