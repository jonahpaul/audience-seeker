# 0005: The dashboard and the digest

Work item for build steps 5 and 7 (spec §11). Contracts: C24 and the rendering parts of C12 and C02. Spec section: §3.3. Builds on 0003 (`cleanText`) and 0004 (evidence records and source health).

The dashboard is one generated Markdown file at the root of the private repository. In phase 1 it shows the evidence records and the health of each source. The event sections of spec §3.3 arrive with events in phase 2.

## Modules

All pure: no IO, no clock, no environment access.

### `src/notify/markdown.ts`

```ts
/** Untrusted text as an inert Markdown code span, or the plain word `unknown` when nothing is left after cleaning. */
export declare const codeSpan: (text: string) => string;

/** A link destination that cannot leave its parentheses, or null when the address is not an acceptable http(s) URL. */
export declare const linkDestination: (url: string) => string | null;
```

### `src/notify/dashboard.ts`

```ts
import type { Evidence } from '../domain/records.js';
import type { SourceHealth } from '../domain/health.js';

export interface DashboardInput {
  readonly today: string; // 'YYYY-MM-DD' in the configured time zone
  readonly evidence: ReadonlyArray<Evidence>;
  readonly health: ReadonlyArray<SourceHealth>;
  readonly latestDigest: string | null; // 'YYYY-MM-DD' of the newest digest file
}

export declare const renderDashboard: (input: DashboardInput) => string;
```

### `src/notify/digest.ts`

```ts
/** The day's digest, or null when nothing changed that day. */
export declare const renderDigest: (input: {
  readonly today: string;
  readonly evidence: ReadonlyArray<Evidence>;
  readonly health: ReadonlyArray<SourceHealth>;
}) => string | null;
```

## Rules

### Fetched text in Markdown (C12, C24)

This was checked against the hosting service's own Markdown renderer on 2026-12-04, with invented text. Backslash escapes, character references and both together stop links, images, emphasis and HTML, but they do **not** stop a mention, an issue reference or a commit reference: the service adds those after the Markdown is rendered. A code span stops all of them. So:

- **Every piece of fetched text is written as a code span, and nowhere else.** Titles and excerpts therefore show in a fixed-width face.
- `codeSpan(text)`: clean the text with `cleanText`; cut it to 1200 code points with `…` as the last one when it was longer; if nothing is left, return the plain word `unknown`. Otherwise return a fence, a space, the text, a space, and the same fence, where the fence is a run of backticks one longer than the longest run of backticks in the text. Cleaning leaves no line break in the text, so a span is always one line.
- Fetched text is never written into a table. A `|` inside a code span still ends a table cell.
- 51 hostile texts as a paragraph, a list item and a table cell (with `|` escaped) all rendered as one code element holding the original text, with no link, image, mention or HTML.

### Links (C24)

- A link is written only as `[source](DEST)`, with that fixed link text, and only when `linkDestination` returns a value. Otherwise the entry says `no link`.
- `linkDestination(url)`: parse with the platform's URL parser. Reject (null) when it does not parse, is not `http` or `https`, has a user name or password, has an IPv6 address as its host (its brackets could not be kept), or its serialized form is longer than 2000 characters. Otherwise take the serialized form and go through it one code point at a time: keep `A–Z a–z 0–9` and `- . _ ~ / ? # = % : + , ; @`; write `&` as `&amp;`; write anything else as its UTF-8 bytes, percent-encoded in upper-case hex.
- Ten hostile addresses (closing parentheses and brackets, backticks, quotes, angle brackets, an image inside the address, non-ASCII text) each rendered as exactly one link to the same address and nothing else.

### Layout

```markdown
> Generated file. Hand edits are overwritten. Notes go in `docs/`.

# Dashboard

As of 2026-03-14. [Latest digest](digest/2026-03-14.md)

## New in the last seven days

- **First seen 2026-03-14** · published 2026-03-13 18:30 UTC · major_news · name · `src-001` · [source](https://news.harborvale.example/2026/03/harbor-festival)
  - Title: `Council sets date for harbor festival`
  - Excerpt: `… Mara Quill will speak at the Lantern Hall on Friday …`

## Earlier leads

None.

## Source health

2 sources ok.

- `src-002`: failing since 2026-03-12
- `src-003`: format changed since 2026-03-10
```

- The first line is always the generated-file notice.
- `latestDigest` null, or not a real date, gives `No digest yet.` in place of the link.
- **New in the last seven days:** records whose `firstSeen` is on or after six days before `today` (a `firstSeen` after `today` counts as new). **Earlier leads:** records whose `firstSeen` is from 89 days before `today` to seven days before it. Older records are not listed; when there are any, the section ends with the line `N older records are in state/evidence.json.` (`1 older record is in state/evidence.json.` for one)
- Order inside a section: `firstSeen` newest first, then `publishedAt` newest first with unknown last, then `id` ascending. A section lists at most 100 records and then the line `And N more.` An empty section says `None.`
- `publishedAt` is shown as `published YYYY-MM-DD HH:mm UTC`, or `published unknown` (C02). No other time of day appears anywhere in the file.
- Every field is checked again at render time, whatever the types say: a date that is not a real date, an authority or match kind outside its set, or a source id that does not have the id shape is shown as `unknown`. The match kind `role_title` is shown as `role title`.
- **Source health:** one line with the number of sources that are ok (`1 source ok.`, `N sources ok.`), then one list line per source that is not ok, sorted by id. With no health entries the section says `No source has run yet.`
- The output ends with exactly one line feed and has no trailing spaces.

### Digest

`digest/YYYY-MM-DD.md` records what changed on one day. It is a pure function of the stored state and `today`, so rendering it again on the same day with unchanged state gives the same bytes.

```markdown
> Generated file. Hand edits are overwritten.

# Digest for 2026-03-14

## New records

- **First seen 2026-03-14** · published 2026-03-13 18:30 UTC · major_news · name · `src-001` · [source](https://news.harborvale.example/2026/03/harbor-festival)
  - Title: `Council sets date for harbor festival`
  - Excerpt: `… Mara Quill will speak at the Lantern Hall on Friday …`

## Source changes

- `src-002`: failing since 2026-03-14
```

- **New records:** the records whose `firstSeen` is `today`, in the dashboard's order and entry layout, with the same escaping and the same field checks. No limit on their number.
- **Source changes:** the sources whose health is not `ok` and whose `since` is `today`, sorted by id.
- A section with nothing says `None.` When both are empty, `renderDigest` returns null and no file is written.

### Details settled with the tests

- Cleaning applies NFKC, so an ellipsis inside fetched text shows as three dots. The ellipsis `codeSpan` adds when it cuts is added after cleaning and stays.
- Every span of data has the inner spaces, including source ids in entries and health lines. The notice line is fixed text and is written exactly as in the layout.
- Blocks are separated by one blank line. The entries of a section form one tight list. `And N more.` and the older-records line are paragraphs of their own after the list, the older-records line last; with only older records, the section is `None.` followed by that line.
- A field that fails its check shows as the plain word `unknown`, not as a code span. A record whose `firstSeen` is not a real date is listed under Earlier leads.
- The time shown is cut to the minute, not rounded.

### Stability (C24)

- `renderDashboard` is a pure function of its input. The order of `evidence` and of `health` in the input does not change the output.
- `today` changes the `As of` line and which section a record falls in, and nothing else.

## Acceptance criteria

1. `codeSpan` examples equal hand-written strings: plain text; text with one backtick, with a run of three, and with runs of different lengths; text that starts and ends with a backtick; text with a line break, a tab and repeated spaces; text with a zero-width and a direction-override character; empty and whitespace-only text; text over the length limit.
2. `codeSpan` seeded property over arbitrary strings, including strings built from hostile tokens (a mention, an issue reference, an address, HTML, a Markdown link and image, backtick runs, pipes, backslashes): the result is `unknown`, or it starts and ends with the same backtick run, holds no line break, and its inside holds no run of backticks of that same length. Write the check as a small independent scanner in the test file, not by calling the module.
3. `linkDestination` table: each rejected kind gives null; each accepted address equals a hand-written destination, including one with parentheses, one with a backtick, one with `&`, one with non-ASCII text and one with a closing bracket and parenthesis followed by a second address.
4. `linkDestination` seeded property: every non-null result consists only of the kept characters and `&amp;`, and parsing it (after turning `&amp;` back into `&`) gives the same address as parsing the input.
5. `renderDashboard` on a hand-built input with records in both sections, an old record, a record with unknown `publishedAt` and no link, a `role_title` match, and three health states equals a hand-written expected file in `tests/fixtures/dashboard/`, byte for byte.
6. Section boundaries as a table: `firstSeen` equal to `today`, six days before, seven days before, 89 days before, 90 days before, and after `today`.
7. The 100-record limit and the `And N more.` line; the older-records line; empty sections; no health entries; `latestDigest` null and malformed.
8. Stability: the same input rendered twice is identical; shuffling `evidence` and `health` gives identical output (seeded property); two renders that differ only in `today` within the same section boundaries differ only in the `As of` line.
9. Hostile text (C12, C24), as a seeded property: put generated hostile strings into every text field of the records (title, excerpt, url, item key, and, cast past the types, the id, source, authority, match and dates). Remove every code span with the independent scanner and every `[source](…)` and `[Latest digest](…)` group. What is left must hold no backtick, `@`, `<`, `!`, `&`, `http` or `www.`, no `#` except at the start of a line followed by a space, and none of the planted strings.
10. No time of day: the output of criterion 5 holds no `HH:mm` pattern other than inside a `published … UTC` field, and no field from the input other than `publishedAt` can add one outside a code span.
11. `renderDigest`: a hand-built input with two new records and one source change equals a hand-written expected file in `tests/fixtures/dashboard/`; records and health entries from other days are left out; nothing for the day gives null; the hostile-text property of criterion 9 holds for the digest too.
