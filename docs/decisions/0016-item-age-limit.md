# 0016: An age limit for a source's items

Work item for contract C18. It extends 0001 (source configuration), 0002 (the logger), 0004 (evidence records) and 0006 (the run). Approved by the owner on 2026-12-07.

## Why

A source that is added today answers with everything it holds, not only with what is new. The first run of a search source stored 21 entries that were published months and years earlier, and they filled the top of the dashboard as "new". A feed of 94 older entries would do the same. Nothing in the run looks at how old an entry is.

The owner wants a source to be able to ignore entries that were published too long ago, so that a new source starts from the present.

## Interface

```ts
// src/domain/config.ts
// Source gains:
//   readonly maxAgeDays?: number;   "max_age_days": 30
// Allowed on a source of any adapter and any authority.

// src/pipeline/run.ts
export interface RunSummary {
  readonly sources: number;
  readonly failed: number;
  readonly items: number; // parsed
  readonly matched: number; // mentioned the subject
  readonly stored: number; // added or changed
  readonly tooOld?: number; // new: dropped by an age limit; present only when above zero
}

// src/services/logger.ts
// The `run_finished` event gains the optional count `too_old`, written only when above zero.
```

## Rules

1. **The key.** `max_age_days` is optional. Its value is a whole number from 1 to 3650. A value that is not a number (text, `null`, a boolean, a list, an object) is `wrong_type`; a number outside the range or with a fraction is `invalid_value`. Both are reported at `sources[i].max_age_days`, as for `cadence_minutes`. A source without the key behaves exactly as before.
2. **The test.** An entry is too old when its publication instant is known and lies more than `max_age_days` × 24 hours before the run's start instant, read from the injected Clock. An entry published exactly that long ago is kept. An entry dated after the run's start is kept.
3. **Unknown stays unknown (C02).** An entry with no publication instant, or with one that cannot be read, is never too old. The limit therefore does nothing on a source that gives no dates.
4. **Dropped unsaved (C18).** An entry that is too old is discarded before the subject match. It is not stored, not shown and not counted in `matched`. It is still counted in `items`, and it is counted in `tooOld`.
5. **Stored records stay.** The limit never removes or changes a record that is already stored. A stored record whose entry has since passed the limit stays exactly as it is, even when the source's entry has changed.
6. **The source's health is not affected.** An answer whose entries are all too old is a usable answer: the outcome is `ok`, the check time moves and the validators are stored as usual. It is not `malformed` and not a failure.
7. **Other checks come first.** A check that refuses the whole answer (a malformed body, an answer that repeats a credential's value under 0015 rule 5) looks at every entry, too old or not, exactly as before.
8. **The log.** When at least one entry was dropped, `run_finished` carries `too_old`, a count for the whole run, and the run's summary carries `tooOld`. When none was dropped, both are absent, so a run in which no limit applies gives the same summary and the same line as before this change. The count is written like the other counts and joins the logger's allow-list. No entry, date or source is named.

## Acceptance criteria

1. Configuration: `max_age_days` is accepted on a source of each adapter; the limits of rule 1 with the stated code and path; `maxAgeDays` holds the number; a source without the key decodes as before; the example configuration decodes.
2. Run, with the Clock fixed: on a source with a limit, a matching entry published inside the limit is stored; one published before it is not stored and is counted in `tooOld`; one exactly at the limit is stored; one dated in the future is stored; one with no date or an unreadable date is stored.
3. The same answer from a source without the key stores every matching entry; the summary has no `tooOld` and the line has no `too_old`.
4. A record stored by an earlier run is byte-identical after a later run in which its entry is too old, including when the entry's text has changed.
5. A source whose entries are all too old ends `ok`: its check time moves, nothing is stored, and its health is unchanged.
6. An answer that repeats a credential's value only inside an entry that is too old is still `malformed`.
7. `run_finished` carries `too_old` with the run's count when it is above zero and omits it otherwise; the logger accepts the field as a count on that event only and rejects it elsewhere.
8. The limit is one rule for every adapter: the same entries give the same result through a feed, a JSON listing and a page.

## Settled while the tests were written

- **"Cannot be read"** means what the evidence record already means by it (0004): a date without a time, a time without an offset, a day that does not exist and free text are all unknown, so the entry is kept.
- **A refused answer counts nothing.** When the whole answer is refused (rule 7), none of its entries is counted in `tooOld`, as none is counted in `items`.
- **The logger and zero.** The logger accepts `too_old` as any count, zero included. Only the run decides to leave it out at zero.
- **Not a finite number.** A `max_age_days` that is not a finite number is refused at the same path; the code may be either of the two in rule 1.
- **The example configuration** carries `"max_age_days": 30` on its first source only.

## Out of scope

- A limit for the whole configuration, or a default.
- An age measured from an event's date rather than from publication (phase 2).
- Removing stored records by age.

## Added after the review

- **Paged listings.** The limit is applied once, after the pages are joined and repeated keys are removed. When a key appears on two pages, its first copy decides, as before.
- **The credential check sees every entry.** The check of 0015 rule 5 on the stored forms now builds its records from every parsed entry, kept or not, and only then is the limit applied. A value inside an entry that is too old still refuses the answer.
- **An unusable limit drops nothing.** A limit that did not come through the decoder (not whole, or outside 1 to 3650) is treated as no limit.

## Note for configuration

The limit suits a source of posts, where the publication date says when the entry appeared. On a calendar it can hide an event that was announced long ago and has not happened yet, so calendars should be left without it.

Raising or removing a limit later does not bring back what it dropped. A source that answers "not modified" is not read again until its content changes, and by then an older entry may have left the feed. The same is already true when the match terms change.
