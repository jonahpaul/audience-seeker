# 0022: Events on the dashboard and in the digest

Phase 2 (spec §11, step 8). Contract C24, with the rendering parts of C02 and C12. It builds on 0005 (dashboard and digest), 0017 (event records) and 0020 (score and status). The sections are the private plan's.

## Why

The dashboard lists mentions. A person who opens it wants occasions: what can be attended, what is coming, what is only a lead, and what needs a decision. This item adds those sections to the two renderers. It is pure rendering: the run does not pass events yet, and with no events given both files are byte for byte what they are today.

## Interface

```ts
// src/notify/dashboard.ts
export interface DashboardInput {
  readonly today: string;
  readonly evidence: ReadonlyArray<Evidence>;
  readonly health: ReadonlyArray<SourceHealth>;
  readonly latestDigest: string | null;
  readonly events?: ReadonlyArray<EventRecord> | null; // new; absent or null: no event sections
}
export const renderDashboard: (input: DashboardInput) => string;

// src/notify/digest.ts
export const renderDigest: (input: {
  readonly today: string;
  readonly evidence: ReadonlyArray<Evidence>;
  readonly health: ReadonlyArray<SourceHealth>;
  readonly events?: ReadonlyArray<EventRecord> | null; // new
}) => string | null;
```

Shared rendering of an event goes in a new file, `src/notify/event-entries.ts`.

## Rules

1. **Without events, nothing changes.** When `events` is absent or null, both renderers return exactly what they return today. An empty list is not absent: the event sections are written, each saying `None.`.
2. **Order of the dashboard** when events are given: the notice, the title and the "As of" line as today; then `## Act now`, `## Upcoming appearances`, `## Leads`, `## Waiting for you`, `## Changed in the last seven days`; then today's `## New in the last seven days` and `## Earlier leads`, unchanged; then `## Source health`, unchanged; then `## Recently past`.
3. **An event block** is:

   ```
   - **DATE** · TIME · STATUS · score N · ACCESS · REGISTRATION · `evt-…`
     - Title: `…`
     - Venue: `…`
     - City: `…`
     - Links: [event](…) · [registration](…) · [livestream](…)
     - Evidence: [source](…) · [source](…) · [source](…) and 2 more
   ```

   - DATE is the full day, or `YYYY-MM, day unknown`, or `date unknown`.
   - TIME is `HH:mm` and the zone name, or `HH:mm, zone unknown`, or `time unknown`.
   - STATUS is the status word with spaces for underscores (`lead only`).
   - ACCESS is the access class with spaces for underscores, or `access unknown`.
   - REGISTRATION is `registration open`, `registration sold out`, `registration closed` or `registration unknown`. It is left out, with its separator, when the state is `not_applicable`.
   - Venue and city are `unknown` when not known (C02). Nothing is filled in.
   - Links lists the addresses the event knows, in that order, or `no link`.
   - Evidence lists the first three of the event's evidence records that are among the given evidence and have a usable address, in the order of the evidence list rule (rule 9), then `and N more` for the rest of the event's evidence ids. An event none of whose evidence has a usable address shows the count alone: `3 records`.

4. **Act now** holds the events for which `isActionable` (0020) is true. **Upcoming appearances** holds the events whose status is `confirmed`, `probable`, `cancelled` or `postponed`. **Leads** holds the events whose status is `lead_only`; each block there ends with one more line, `  - To confirm: …`, which reads `any announcement besides the permit` when every one of its given evidence records has authority `permit`, and otherwise `a first-party announcement, or a second independent report`. An actionable event is in the first two sections.
5. **Waiting for you** lists each pair of given events of which one names the other in `possibleDuplicateOf`, once: `` - Possible duplicates: `evt-a` and `evt-b` `` followed by two lines, ` - A:` and ` - B:`, each with that event's date and title. A listed id that is not among the given events is skipped.
6. **Changed in the last seven days** lists every history entry whose day is today or one of the six days before: ``- **DAY** · `evt-…` · FIELD: FROM → TO``, where FIELD is the field's name with spaces for underscores and FROM and TO are code spans, or `unknown` for null.
7. **Recently past** holds the events whose status is `past` and whose date ended within the last fourteen days: a full day from fourteen days before today, or a month whose last day is in that span.
8. **Limits.** Each section shows at most 100 blocks or lines and then `And N more.`. An empty section says `None.`.
9. **Order inside a section (C24).** It never depends on the order of the input lists.
   - Act now, Upcoming appearances and Leads: soonest first. A full day sorts by that day; a month sorts after every day of that month; an unknown date sorts last. Ties by event id.
   - Recently past: latest first, ties by event id.
   - Waiting for you: by the first id, then the second.
   - Changed: latest day first, then event id, then field name, then FROM, then TO.
   - Evidence links inside a block: as evidence entries are sorted today (newest first seen, then newest published, then id).
10. **Fetched text stays inert (C12, C24).** Titles, venues, cities and history values are written only as code spans, with the same function as today. Addresses are written only through the same link function as today; an address it refuses is left out. A zone name, a date, a time, an id or a class that does not have its stored form is written as `unknown`. Nothing from a record can start a link, an image, a mention, a heading or HTML.
11. **Pure (C24).** No clock, environment or IO. The output is a function of the input and nothing else: the same state and day give the same bytes, and a day on which nothing changed changes the file only where a date limit moved.
12. **Digest.** When events are given, the digest has a third section after the two it has today, `## Events`: first the blocks of the events first seen today, then the change lines (rule 6) dated today, or `None.`. The digest is written when any of its three sections has something to say.

## Acceptance criteria

1. With `events` absent and with `events: null`, the dashboard and the digest equal today's output byte for byte, for the existing fixtures.
2. A pinned dashboard for a small state with one event in each section, compared byte for byte with a fixture.
3. The block: every form of DATE, TIME, ACCESS and REGISTRATION; unknown venue and city; no link, one, two and three; evidence lines with zero, three and five records, a record without an address, and an evidence id that is not among the given evidence.
4. Section membership: a table over status, access and registration for the first three sections; cancelled and postponed in Upcoming; the two `To confirm` lines.
5. Waiting for you: a pair listed on one side only, on both sides, a missing id, and three events that list each other.
6. Changed: the day limits (six days before, seven days before), every field name, null on either side.
7. Recently past: fourteen and fifteen days, a month that ended in the span, a month that has not ended.
8. Order: any order of the events, the evidence and each record's lists gives the same bytes (a seeded property).
9. Hostile text in every text field and in history values: link and image syntax, HTML, mentions, backticks, headings, line breaks. The existing scan of rendered output finds nothing.
10. Records that are not well formed (a status, class, date, time, zone or id with the wrong form) render as `unknown` and never throw.
11. The digest: no events given; events given with none new and no change (as today); one new event; one change today; a change yesterday is not in today's digest.
12. The 100 limit, with the `And N more.` line.

## Settled while the tests were written

- **Code spans** are written with the function the dashboard already uses, for ids as well as for text.
- **DATE is bold in every form**, and TIME is the time, a space and the zone name.
- **Waiting for you.** The two lines under a pair are `  - A: DATE · TITLE` and `  - B: DATE · TITLE`, with A the event whose id sorts first.
- **Lists.** The blocks of a section form one list; `And N more.` is a paragraph of its own.
- **Values without their stored form** take the slot's own unknown wording: `date unknown`, `time unknown`, `HH:mm, zone unknown`, `access unknown`, `registration unknown`; an id is `unknown`. A status without its stored form is `unknown`, and that event is in no status section. A start time on a record whose date is not a full day is `time unknown`.
- **To confirm** looks only at the event's evidence records that are given. With none given it reads `a first-party announcement, or a second independent report`.
- **Counts.** `1 record`, `2 records`.
- **Dates ahead.** A change dated after today is not listed, and an event first seen after today is not in today's digest.
- **Order.** In Recently past a month counts as its last day. In Changed, an unknown FROM or TO sorts before any text. The digest's new events are in the order of Upcoming appearances.

## Added after the review

- **Two given events with one id.** The stored file never holds them, but the renderer does not rely on that. Every order is settled to the end on the full text written for the block, its `To confirm` line included, so the output never depends on the order of the input. For Waiting for you, the listings of every copy of an id count.
- **The digest's Events section has no limit**, like the digest's other two sections: it holds one day's new events and changes. Rule 8's limit is the dashboard's.

## Out of scope

- Passing events from the run: the item that puts events into a run.
- Proposals and candidate sources in "Waiting for you".
- Alerts.
