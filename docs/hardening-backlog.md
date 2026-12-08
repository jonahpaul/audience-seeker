# Hardening backlog

Findings from reviews that do not affect the first working collector and are deferred to phase 2 (spec §11). Each entry says where it came from and what to do. Remove an entry when it is done.

## Tests

- **Hostile-text property checks whole field values only** (`tests/support/markdown-scan.ts`, `tests/property/dashboard.property.test.ts`; review of 0005). A renderer that altered a field before writing it raw (for example by cleaning it) would pass, because only the exact planted value is searched for and tokens such as an issue shorthand or a bare hash hold no forbidden character. Check each planted token against the remainder as well.
- **The test scanner removes code spans before link groups** (`tests/support/markdown-scan.ts`; review of 0005). In CommonMark a link destination is read before any backticks inside it. Strip the fixed link groups first, or flag a backtick inside a destination.

## Rules

- **Stored item keys are not held to the rules `makeEvidence` applies** (`src/domain/records.ts`; 0004). The state-file decoder accepts a key with an unpaired surrogate or with user info in a link. Nothing the collector writes has either; a hand-edited file could.
- **Names in scripts written without spaces** (0003). A name directly followed by a letter of such a script is not found.
- **Feeds that are not quite well-formed** (0006). The adapter rejects a feed with an undeclared named entity or a bare `&`. If a configured source does this, decide whether to read such feeds leniently.
- **Other strict cases in the feed adapter** (0006): whitespace before the XML declaration, a control character, a reference without its semicolon, a prefixed root such as `atom:feed`, and nesting deeper than 100 levels are all rejected. Review against the configured sources once they run.
- **Deeply nested HTML is slow to turn into text** (`src/adapters/feed.ts`; 0006). The HTML parser takes seconds on tens of thousands of nested elements. The 2 MB body limit bounds it; add a depth or time limit.
- **Block elements beyond the listed ones** (0006): `caption`, `tbody`, `nav` and others are treated as inline, so text on each side is joined without a space.
- **Linear-time tests for the feed adapter fail slowly** (`tests/unit/feed.extra.test.ts`; review of 0006). They use a million spaces, so a quadratic regression would take minutes to report. Size them so a regression fails within seconds.
- **Atom `content` with a media type** (0006): a `type` such as `text/html` is read as literal text, so its tags stay in the stored text.
- **`latest_digest` can name a digest that was never written** (`src/pipeline/run.ts`; 0006). State is written before the digest, so a failed digest write followed by a run on a later day leaves the dashboard's digest link pointing at a missing file.
- **The network block covers `fetch`, `node:http` and `node:https` only** (`tests/support/block-network.ts`; 0006). `net`, `tls` and `WebSocket` are not blocked, and a worker thread started by a test gets an unblocked `fetch`.
- **No test for a planted `.tmp` symbolic link in `StoreLive`** (0006). The behavior was checked by hand: the link is removed, not followed.

- **A key made only of U+FEFF loses the item** (`src/adapters/json-api.ts`, `src/adapters/feed.ts`, `src/domain/records.ts`; review of 0008). The adapters do not count U+FEFF as blank, the evidence step does, so the item is dropped instead of falling back to its link.
- **A feed whose entries all lack a key and a link is an empty success** (0006). The JSON adapter treats the same situation as a format change (0008); the feed adapter should follow.

- **`Source.json` is optional in the type** (`src/domain/config.ts`, `src/pipeline/run.ts`; 0008). The decoder always supplies it for a `json-api` source, so the run's branch for a missing mapping cannot be reached or tested. Making the mapping part of the `json-api` variant of `Source` removes the branch.

- **A source that keeps failing is requested on every run** (`src/pipeline/run.ts`; review of 0009). `checked` moves only after a usable answer, so a daily source that returns an error is tried 48 times a day, and a paged source (0010) up to its page limit each time. A host may answer that with a block. Direction: record the tick of the last attempt and wait longer after repeated failures.

- **The run has no time budget of its own** (`src/pipeline/run.ts`, `.github/workflows/collect.yml`; review of 0010). A paged source is limited to 180 seconds, but many slow sources together could still pass the job's time limit, and a job that is ended writes nothing. Direction: a budget for the whole run, after which the remaining sources are left for the next run and what was read is written.
- **A paged source whose host has moved shows a format change** (`src/pipeline/run.ts`; review of 0010). The first page follows the redirect, the next address then names the new host and is refused. The label points at the page format when the configured address is what is out of date.

- **A page with more than 500 entries is cut without a sign** (`src/adapters/page.ts`, and `src/adapters/json-api.ts` for one page of JSON; review of 0011). The first 500 are read and the source looks healthy. Direction: treat a listing over the limit as a format change, as a paged listing over its page limit already is (0010).
- **Relative links on a page resolve against the configured address, not the final one** (`src/layers/fetcher-live.ts`, `src/pipeline/run.ts`; review of 0011). After a redirect that changes the folder, a relative link is stored wrong. Direction: the fetcher reports the final address and the run passes it on.

- **The nesting scan's count of `svg`/`math` contexts is not compared with the parser in a committed test** (`src/adapters/page.ts`, `tests/property/page.property.test.ts`; review of 0011). The parser keeps that count private, so only tree depth is compared. Before upgrading `cheerio` or its HTML parser, compare both counts by hand (reading the parser's private field) on seeded random documents, as was done once when the scan was written.

- **One oversized entry fails a whole listing** (`src/layers/fetcher-live.ts`, `src/pipeline/run.ts`; same run). A JSON listing had one page of 2.9 MB at 50 entries per page, over the 2 MB response limit, because a few entries are very large. The source fails with `too_large` on every run and no smaller page size avoids it. Direction: decide whether a per-source response limit belongs in configuration, with a tested upper bound.
- **A failing source is still requested on every run** (already listed above) matters more for a source that refuses the job: it is asked again every 30 minutes. Since 0012 a source that answers 429 waits for its next slot; any other refused source is still set to `candidate` by hand.
- **An active source that no job reads still looks healthy** (`src/pipeline/run.ts`, `src/domain/health.ts`; review of 0013 part A). A source whose adapter no run selects, or whose job has stopped, keeps its last health row and is named in no log line. Direction: mark an active source as overdue when its `checked` is older than a few cadence slots, by date only, so the dashboard stays stable.
- **`wait_for` is read by the browser library, not by the page parser** (`src/layers/renderer-live.ts`; review of 0013 part B). A selector that holds `>>` stops being plain CSS there. Only private configuration can set it. Direction: refuse `>>` in `wait_for` when decoding.
- **Whether downloads are off cannot be told apart in a test** (`tests/browser/renderer-live.browser.test.ts`; 0013 part B). The browser's download manager fetches outside the request routing and only ever from the page's own host; the setting is on, but no test fails when it is removed.
- **The cost tests for extra terms catch only very large slowdowns** (`tests/unit/subject.keywords-cost.extra.test.ts`; 0014). Twenty long terms against a megabyte of text must finish inside the default time limit. A term pass that restarts at every position still finishes in under two seconds, so the test would not notice it. Direction: count comparisons instead of measuring time.
- **The browser inherits the process environment** (`src/layers/renderer-live.ts`; review of 0015). A run that selects the rendered-page adapter in a process that also holds a source key would leave the key in the environment of the browser that loads untrusted pages. The workflows never combine the two. Direction: start the browser with a short allow-list of variables, and check on the hosted runner that it still starts.

## Workflows

- **A waiting rendered run can be replaced** (`.github/workflows/collect-rendered.yml`; review of 0013 part B). The two collection workflows share one concurrency group, which keeps only one waiting run. If a rendered run is waiting behind a feed run, the next feed trigger replaces it and that slot's render is lost until the next of the four daily runs.
- **Dependency code and the deploy key share a machine** (`.github/workflows/collect.yml`; 0007). The key is absent while dependency code runs, but that code has administrator rights on a hosted runner and could tamper with the scripts the later keyed step runs, or leave a process behind. Full separation needs a second job on a fresh machine, or a container for the collection step.
- **Workflow rule test, forms it misses** (`tests/tooling/workflows.test.ts`; review of 0007): `vpx`, `node_modules/.bin` and `shell:` are not treated as dependency code; `toJSON(secrets)`, `secrets['NAME']` and `secrets: inherit` are not seen as secret references; `set -e -x`, `bash -x` and `sh -x` are not seen as tracing; `format('{0}', inputs.x)` and `inputs['x']` inside a `run:` are not seen as interpolation.

## Event history order after a merge (0017)

`mergeEvents` sorts the joined history by date, field and values, and drops exact repeats. When one field changed more than once on one day, the entries can read out of order after a merge, and a value that went A, B, A, B loses its last step. The record's current values are right; only the history is affected. A fix needs an order that survives a merge, for example a per-record sequence number.

## Zone names depend on the runtime's zone data (0017)

`isIanaZone` asks the platform. A name accepted under one version of the zone data could be refused under another, and an events file holding it would then fail to decode. The runtime is pinned, so this can only happen on a deliberate upgrade. Check the stored zones when the runtime changes.

## An entry whose key is reused for another occasion (0019)

An event's identity comes from the entry that created it. When that entry changes, its new facts are applied to the event, whatever they are. A listing that reuses one key for a different occasion would rewrite the event into the new occasion, with the change in its history. A guard could refuse an update that changes the day, the city and the title at once and create a new event instead; it needs real examples first.
