# 0006: Feed adapter and the collection run

Work item for build steps 5 and 6 (spec §11). Contracts: C08, C09, C11, C13, C14, and the second halves of C16 and C17. Spec sections: §3, §3.2, §3.4. Builds on 0001 to 0005.

This is the first end-to-end run: read the private configuration and state, fetch the sources that are due, keep what mentions the subject, and write the new state. It is deliberately thin. Alerts, events and scoring come in phase 2; the JSON-API adapter and the scheduled workflow are the next item.

## New dependencies

`fast-xml-parser` and `cheerio`, both already named in the spec's stack, each pinned to an exact version and recorded in `docs/toolchain.md`. Nothing else.

## Services (`src/services/`)

Each is an Effect service, so tests replace it with a Layer.

```ts
// fetcher.ts
export interface FetchRequest {
  readonly url: string;
  readonly etag: string | null;
  readonly lastModified: string | null;
}
export type FetchResponse =
  | {
      readonly _tag: 'Fetched';
      readonly body: string;
      readonly etag: string | null;
      readonly lastModified: string | null;
    }
  | { readonly _tag: 'NotModified' };
export interface FetchFailure {
  readonly _tag: 'FetchFailure';
  readonly errorClass:
    | 'network'
    | 'timeout'
    | 'http_client_error'
    | 'http_server_error'
    | 'too_large';
}
export class Fetcher extends Context.Service<
  Fetcher,
  {
    readonly fetch: (request: FetchRequest) => Effect.Effect<FetchResponse, FetchFailure>;
  }
>()('services/Fetcher') {}

// store.ts: text files under the private repository's root, addressed by relative path
export interface StoreFailure {
  readonly _tag: 'StoreFailure';
}
export class Store extends Context.Service<
  Store,
  {
    readonly read: (path: string) => Effect.Effect<string | null, StoreFailure>; // null when the file does not exist
    readonly write: (path: string, text: string) => Effect.Effect<void, StoreFailure>; // whole file, atomically
  }
>()('services/Store') {}
```

The clock is Effect's own `Clock`. The logger is 0002's.

Layers (`src/layers/`):

- `FetcherLive`: the platform `fetch`. Sends `If-None-Match` / `If-Modified-Since` when given, a generic `User-Agent`, and no credentials or cookies. Follows at most 3 redirects, to `http`/`https` only. Stops at 20 seconds and at a body of 2 MB. Status 304 is `NotModified`; other statuses outside 200–299 are failures by class. It never retries: the next due tick is the retry.
- `StoreLive(root)`: reads and writes under `root`. A path that is absolute, or leaves `root` through `..` or a symlink, is a `StoreFailure`. `write` writes a temporary file in the same folder and renames it over the target, so a reader never sees half a file (C11).
- `StoreDryRun(root)`: reads like `StoreLive`; `write` does nothing (C14).
- Test layers under `tests/support/`: a fetcher that answers from a map of address to response or failure and records every request, and an in-memory store that can be told to fail a given write.

No test uses `FetcherLive` against the network. One test proves the test fetcher fails any address that is not in its map, and one proves that with outbound HTTP blocked at the boundary a real request fails (spec §4.4).

## Feed adapter (`src/adapters/feed.ts`)

```ts
export interface Malformed {
  readonly _tag: 'Malformed';
}
/** RSS 2.0 or Atom text to items. Pure. */
export declare const parseFeed: (body: string) => Result.Result<ReadonlyArray<FeedItem>, Malformed>;
/** HTML or text to plain text: tags removed, character references decoded. Pure. */
export declare const toPlainText: (markup: string) => string;
```

- A body that is not well-formed XML, or whose root is neither `rss` holding a `channel` nor an Atom `feed`, is `Malformed`. A well-formed feed with no entries is a success with an empty list. These two must never be confused (C08).
- A document that declares a `DOCTYPE` is `Malformed`. No entity other than the five XML ones and numeric character references is expanded, and the parser never reads a file or makes a request (C12).
- Entries are read in document order, at most 500 of them. A body over 2 MB never reaches the parser (the fetcher stops it).
- Per RSS `item`: `key` is the trimmed `guid` text, else the trimmed `link`; `url` is the `link` or null; `title` is `toPlainText` of `title`; `text` is `toPlainText` of `content:encoded` when it is present and not empty, else of `description`; `publishedAt` is `pubDate` as written, or null.
- Per Atom `entry`: `key` is the trimmed `id`, else the link; `url` is the `href` of the first `link` whose `rel` is absent or `alternate`, or null; `title` is `toPlainText` of `title`; `text` is `toPlainText` of `content` when it is present and not empty, else of `summary`; `publishedAt` is `published`, else `updated`, as written, or null. Content of type `xhtml` contributes the text of its elements.
- Atom text constructs (`title`, `summary`, `content`) follow their `type`: absent or `text` is literal text, so nothing in it is read as a tag and only the whitespace rule applies (`Oakmere&lt;Thornbury` gives `Oakmere<Thornbury`); `html` goes through `toPlainText`; `xhtml` contributes the text of its elements. RSS has no such attribute, so its fields always go through `toPlainText`.
- Every step is linear in the size of the body: a field made of a megabyte of spaces must not slow the parse.
- A missing title or text is the empty string. An entry with no key and no link is skipped; for Atom, "link" here means the same link `url` is taken from, so an entry with no `id` and only a `rel="self"` link is skipped. Nothing in an entry is executed, fetched or followed.
- Keys, links and dates are taken as text, trimmed, and never read as numbers: a `guid` of `00731` stays `00731`.
- The root is recognized by its name (`rss`, or `feed` for Atom); the namespace is not checked.
- Strictness is deliberate: an undeclared named entity (`&eacute;`) or a bare `&` makes the document not well-formed, so it is `Malformed`. A real feed that does this shows up in source health as a format change instead of being read on a guess.

`toPlainText`:

- Character references are decoded once and tags removed. Markup that was escaped in the input comes out as text and is not stripped again: `&lt;b&gt;` gives `<b>`.
- The content of `script`, `style`, `template` and `noscript` elements is dropped.
- A space is put where a block-level element starts or ends (`p div br li ul ol h1`–`h6 table tr td th blockquote section article header footer pre hr figure figcaption dl dt dd`), so `<p>one</p><p>two</p>` gives `one two`. Inline tags are removed without a space, so `Qu<b>ill</b>` gives `Quill`.
- Runs of whitespace (the Unicode White_Space property, so a no-break space counts) become one space and the result is trimmed.
- Text with no markup comes back unchanged apart from that whitespace rule. A `<` that does not start a tag is kept.

## The run (`src/pipeline/run.ts`)

```ts
export interface RunSummary {
  readonly sources: number; // selected for this tick
  readonly failed: number;
  readonly items: number; // parsed
  readonly matched: number; // mentioned the subject
  readonly stored: number; // added or changed
}
export interface RunFailure {
  readonly _tag: 'RunFailure';
  readonly errorClass: 'config' | 'storage' | 'internal';
}
export declare const run: Effect.Effect<RunSummary, RunFailure, Fetcher | Store | LogSink>;
```

Files, all in the private repository: it reads `config/sources.json` and `config/subject.json`, and reads and writes `state/evidence.json`, `state/health.json`, `state/markers.json`, `README.md` and `digest/YYYY-MM-DD.md`.

Steps:

1. Log `run_started`. Read and decode both configuration files. A missing or invalid one ends the run with `config`, before any fetch and with nothing written.
2. Read and decode the three state files. A missing file is empty state. A file that exists and does not decode ends the run with `storage`, with nothing written: bad state is never replaced by empty state (C08, C11).
3. Take the time from the Clock. `today` is its date in the configured zone. Select sources with `selectSources` (C17): a source that is not selected is never fetched.
4. For each selected source, one at a time: fetch with its stored markers, then:
   - `NotModified`: outcome `ok`, markers unchanged.
   - `Fetched` and parsed: every item goes through `makeEvidence`; outcome `ok`; markers become the response's.
   - `Fetched` but `Malformed`: outcome `malformed`, markers unchanged, log `source_failed` with `malformed`.
   - A fetch failure: outcome `failed`, markers unchanged, log `source_failed` with its class.
   - One source's failure never stops the others or drops their results (C09). A `json-api` source is counted as `failed` with class `internal` until that adapter exists.
5. `mergeEvidence`, `updateHealth` (active sources are those with status `active`), new markers. Markers for sources no longer configured are dropped.
6. Render the dashboard (0005) and the day's digest.
7. Write each of the five files only when its new text differs from what was read. Order: the three state files, then the digest, then `README.md`. If a write fails, the run ends with `storage`; files already written stay, and because every file is a function of state the next run completes the rest.
8. Log `run_finished` with the summary and the duration from the Clock. Only the logger writes to standard output (C16).

`state/markers.json` is `{ "latest_digest": date or null, "sources": [{ "etag", "last_modified", "source" }], "version": 1 }`, canonical, sorted by source, decoded with the same strictness as the other state files.

**Digest.** `renderDigest` (0005) gives the day's digest, or null when nothing changed that day; with null, no digest file is written. The date of the newest digest is kept in `state/markers.json` as `latest_digest` and updated when a digest is written; the dashboard's `latestDigest` is that value.

**Stability (C13).** With the same configuration, state, responses and clock, a second run writes nothing, and its files are byte-identical to the first run's.

## Acceptance criteria

1. `parseFeed`: an RSS 2.0 fixture and an Atom fixture each give hand-written expected items; a feed with no entries gives an empty success; a truncated document, a non-XML body, an HTML page and an XML document of another kind are each `Malformed`; entries without key or link are skipped; markup and character references in titles and content come out as plain text; a document with an external entity or a DTD does not read a file or make a request.
2. `toPlainText` examples: nested tags, a script and a style element (their content is dropped), character references, and text with no markup.
3. End-to-end fixture run with the test layers and a fixed Clock: two feeds, one of which mentions the invented subject. The five written files equal hand-written expected files in `tests/fixtures/run/`, byte for byte, and the log lines equal the expected lines (C13).
4. Running again with the same inputs writes nothing (C13, C24).
5. One source fails (each failure class in turn) or is malformed while the other succeeds: the other's records are stored, the failed source's earlier records are still there, health shows the failure, and `source_failed` is logged once (C08, C09).
6. A source that is retired, a candidate, outside its dates or not due is absent from the fetcher's recorded requests (C17).
7. A state file that does not decode, and each configuration file missing or invalid: the run fails with the right class, the fetcher records no request (for configuration) and the store records no write (C08, C11).
8. A failing write in each position leaves every earlier file complete and never a partial file; with `StoreLive` in a temporary folder, a simulated crash between the temporary file and the rename leaves the old file intact (C11).
9. `StoreDryRun`: a full run writes nothing, and the summary equals the real run's (C14).
10. `StoreLive` rejects an absolute path, a `..` path and a path through a symlink that leaves the root.
11. Log safety (C16): the lines captured from the runs in 3 and 5 hold none of the fixture's addresses, titles, names or item text, and every line parses back to allow-listed fields. A property plants a unique token in every fetched field and in the configuration and finds it in no log line.
12. Conditional requests: the second run sends the stored markers; a `NotModified` answer keeps records, markers and health unchanged.
13. The test fetcher fails an address that is not in its map, and a real outbound request is refused in the test environment.
