# 0020: An event's score and status

Fourth work item of phase 2 (spec §11, step 8). Contracts C02 and C03, with C13 for determinism. It builds on 0017 (event records). The table and the thresholds are the private plan's.

## Why

An event record starts as a lead with a score of 0. This item gives each piece of evidence a number from who published it and how it is worded, turns the numbers into the event's score, and turns the score into a status. It is pure: it reads no text and stores nothing.

## Interface

```ts
// src/domain/event-score.ts (new)
import type { SourceAuthority, SourceId } from './config.js';
import type { AttendanceStatus, EventRecord } from './events.js';

/** What scoring needs to know about one piece of an event's evidence. */
export interface ScoredItem {
  readonly id: string; // evidence id
  readonly source: SourceId;
  readonly authority: SourceAuthority;
  readonly host: string | null; // host of the entry's address, lower case
  readonly contentHash: string;
  readonly publishedAt: string | null; // an instant
  readonly firstSeen: string; // 'YYYY-MM-DD'
  readonly wording: 'plain' | 'hedged' | 'hypothetical';
  readonly attributed: boolean; // the entry says the organizer announced it
  readonly livestream: boolean; // the entry is a scheduled stream
  readonly notice: 'cancelled' | 'postponed' | null;
}

export interface ScoreContext {
  readonly today: string; // 'YYYY-MM-DD', the run's day
  readonly officeEnds: string | null; // 'YYYY-MM-DD': the first day the office's word no longer counts, or null
}

export const itemScore: (item: ScoredItem, eventDate: string | null, context: ScoreContext) => number;
export const independent: (a: ScoredItem, b: ScoredItem) => boolean;
export const eventScore: (items: ReadonlyArray<ScoredItem>, eventDate: string | null, context: ScoreContext) => number;
export const statusFor: (input: {
  readonly score: number;
  readonly items: ReadonlyArray<ScoredItem>;
  readonly date: string | null;
  readonly today: string;
}) => AttendanceStatus;

/** The event with its score and status brought up to date; a change of status is recorded in its history. */
export const rescore: (event: EventRecord, items: ReadonlyArray<ScoredItem>, context: ScoreContext) => EventRecord;

/** True when a person can act on the event now. */
export const isActionable: (event: EventRecord) => boolean;
```

## Rules

1. **Base score, by who published the entry.**

   | Authority               | Base                                                            |
   | ----------------------- | --------------------------------------------------------------- |
   | `official_office`       | 100 while the office's word counts (rule 2), otherwise 55       |
   | `subject_first_party`   | 95, or 90 for a scheduled stream                                |
   | `organizer_first_party` | 95, or 90 for a scheduled stream                                |
   | `wire`                  | 75                                                              |
   | `major_news`            | 75 when the entry says the organizer announced it, otherwise 55 |
   | `permit`                | 20                                                              |
   | `secondary`             | 15                                                              |

2. **While the office's word counts.** With no `officeEnds`, always. Otherwise only when the event's date is known and lies before `officeEnds`; a date known to the month counts when the whole month lies before it. An unknown date does not count.
3. **Wording.** `hedged` takes 30 off an entry's score and `hypothetical` takes 50 off. A score is never below 0.
4. **The event's score** is the highest entry score, with one exception (rule 5). An event with no entries scores 0.
5. **Corroboration.** When two independent entries each score at least 55 and the highest is below 70, the event scores 70. Two entries are independent when they come from different sources, from different hosts (both known), and do not have the same content hash.
6. **A permit is never enough (C03).** Entries with authority `permit` never count toward rule 5, and an event whose entries are all permits is `lead_only` whatever its score.
7. **Status from the score.** `confirmed` at 85 or more, `probable` from 60 to 84, `lead_only` below 60.
8. **A first-party notice wins.** Among the entries with authority `official_office`, `subject_first_party` or `organizer_first_party`, take the latest: by publication instant, or the first-seen day at its start when the instant is unknown, then by evidence id. When that entry carries a notice, the status is `cancelled` or `postponed` as the notice says. A later first-party entry without a notice puts the event back under rule 7.
9. **Past.** An event whose full day is before `today` is `past`. An event known to the month is `past` when the whole month is before `today`. An event with no date is never `past`. Past wins over every other status.
10. **`rescore`** sets `score` and `status`. When the status changes it adds one history entry with field `status`, dated `today`. A change of score alone adds none. Nothing else on the record changes, and rescoring an up-to-date record returns an equal record.
11. **Actionable.** The status is `confirmed` or `probable`, the access class is `open_in_person`, `ticketed` or `registration_required`, and the registration state is not `sold_out` or `closed`.
12. **Unknowns (C02).** Nothing in these rules fills in a date, a place or a class. An entry with an unknown host is independent of nothing.
13. **Pure and deterministic (C13).** No clock, environment or network. The order of the entries does not change any result.

## Acceptance criteria

1. `itemScore`: every row of rule 1, rule 2's cases around `officeEnds` (the day before, the day itself, a month that ends before it, a month that contains it, an unknown date, no `officeEnds`), and rule 3 with the floor at 0.
2. `independent`: each of the three conditions alone makes two entries dependent; an unknown host; symmetry.
3. `eventScore`: the highest entry; corroboration raising 55 and 55 to 70; no raise when the highest is already 75; no raise from two entries of one source, one host or one content hash; no entries gives 0.
4. C03: any number of permit entries, alone, never give `probable` or `confirmed`; a permit beside one 55 entry does not corroborate it.
5. `statusFor`: the thresholds at 59, 60, 84 and 85; a first-party notice; a notice from a source that is not first party ignored; a later first-party entry reopening the event; past for a day, for a month, and never for an unknown date; past over cancelled.
6. `rescore`: the history entry on a change of status and none otherwise; idempotence; every other field untouched; the result survives `encodeEventsFile` and `decodeEventsFile`.
7. `isActionable`: a table over status, access class and registration state.
8. Seeded properties: the order of entries never changes a result; a score is a whole number from 0 to 100; adding an entry never lowers the score; an event with only permits is never above `lead_only`.

## Settled while the tests were written

- **Latest entry, on a tie.** When two first-party entries have the same time, the one whose evidence id sorts last is the latest.
- **The start of a first-seen day** is midnight UTC.
- **Permits and the past.** An event whose entries are all permits and whose day has passed is `past`: past wins over every other status.
- **Entries that are not the event's.** `rescore` uses only the entries whose id is in the event's evidence, and ignores the rest.
- **Flags that do not apply change nothing.** A stream changes the score only of a first-party entry, attribution only of a `major_news` entry, and a notice never changes a score.
- **A permit can never corroborate in practice**, because its score is at most 20. Rule 6 keeps the wording so that a later change of the table cannot open it.

## Added after the review

- **Only a plain entry reopens an event.** Rule 8 is narrowed: the entries it looks at are the first-party entries that carry a notice or are plainly worded. A hedged or hypothetical first-party entry is left out of that question, so it can neither reopen a cancelled or postponed event nor hide a notice. It still counts toward the score.
- **`statusFor` trusts the score it is given.** It applies the thresholds to that number. Only `eventScore` and `rescore` guarantee that the number follows from the entries.
- **No entries.** `statusFor` with no entries is `lead_only` whatever the score, or `past`.
- **An `officeEnds` that is not a real date** means the office's word does not count.
- **A `today` that is not a real date** makes `rescore` return the event unchanged.
- **Hosts** are compared in lower case and without a final dot. A blank host is unknown.

## Note for the owner

Three readings of the plan's table are choices made here; say so if any should change.

- **`secondary` scores 15.** The plan gives 55 to "a single reputable report" and 15 to "a social repost". Sources marked `secondary`, such as a video search, are scored as the second.
- **A `major_news` entry scores 75 only when it says the organizer announced it.** Otherwise 55.
- **After the office's word stops counting, an office entry scores 55**, as a report does.
- "Neither cites the other" cannot be checked from stored evidence. Independence here is different source, different host and different content.

## Out of scope

- Reading wording, attribution or a notice from an entry (0018).
- Where a `ScoredItem` is stored between runs: the item that puts events into a run decides.
- Alerts on a change of status.
