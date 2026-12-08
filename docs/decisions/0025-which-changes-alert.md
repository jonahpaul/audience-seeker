# 0025: Which changes become alerts

First of two work items for spec §11, step 9 (§3.3, "Alerts"). Contracts C12 and C24 for the text, C13 for determinism. It is pure: it decides which alerts are due and writes their text. Sending them, and the rule that a dry run sends nothing (C14), is the second item.

## Why

The dashboard is read when someone opens it. An alert is for the few changes that should not wait for that: something the public can attend has appeared, or something already expected was cancelled, postponed or moved. This item says which changes those are, gives each a key so that it is sent once, and writes a title and a body that are safe to hand to another service.

## Interface

```ts
// src/notify/alerts.ts (new)
import type { EventRecord } from '../domain/events.js';
import type { Evidence } from '../domain/records.js';

export type AlertKind = 'actionable' | 'cancelled' | 'postponed' | 'moved';

export interface Alert {
  readonly key: string; // 'alert-' and 24 lower-case hex characters
  readonly kind: AlertKind;
  readonly eventId: string;
  readonly day: string; // 'YYYY-MM-DD', the day of the change
  readonly title: string;
  readonly body: string; // Markdown
}

export const alertKey: (
  kind: AlertKind,
  eventId: string,
  day: string,
  changes: ReadonlyArray<string>, // rule 7
) => string;

export const alertsFor: (input: {
  readonly today: string; // 'YYYY-MM-DD'
  readonly events: ReadonlyArray<EventRecord>;
  readonly evidence: ReadonlyArray<Evidence>;
}) => ReadonlyArray<Alert>;
```

## Rules

1. **The span.** A change counts when its day is today or the day before. Two days, so that a change stored just before midnight is still found by a sender that runs just after. The key (rule 7) keeps it from being sent twice.
2. **Actionable.** An event gives an `actionable` alert for a day in the span when it is actionable now (`isActionable`, 0020) and, on that day, it was first seen or its history has an entry for `status`, `access_class` or `registration_state`. The latest such day is the alert's day.
3. **Cancelled or postponed.** An event whose status is now `cancelled` gives that alert for the day in the span on which its history has a `status` entry to `cancelled` from `confirmed`, `probable` or `postponed`; and likewise `postponed`, from `confirmed`, `probable` or `cancelled`. A `from` of `postponed` or `cancelled` counts only when the event was `confirmed` or `probable` before it was called off: going back through the event's `status` entries from that one, the first `from` that is neither `cancelled` nor `postponed` must be `confirmed` or `probable`. A lead that is cancelled gives none, and neither does a lead that is postponed and then cancelled.
4. **Moved.** An event whose status is now `confirmed` or `probable` gives a `moved` alert for a day in the span on which its history has an entry for `date`, `start_time`, `time_zone`, `city` or `venue`, or a `status` entry from `cancelled` or `postponed` to `confirmed` or `probable`. It gives none for a day that has a trigger for `actionable` when the event is actionable now: that alert carries the same lines (rule 9).
5. **Nothing else alerts.** Not a lead, not a past event, not a change of score alone, not a possible duplicate, not a source's health.
6. **At most one alert per event, kind and day.** Several entries of one kind on one day give one alert.
7. **The key** is `alert-` and the first 24 hex characters of SHA-256 over `alert:<kind>`, a line feed, the event id, a line feed, the day, and then, each after a line feed, the alert's changes in sorted order. The changes are the history entries of that day that the alert is about, each written as the JSON of the list `[field, from, to]` with `null` for a value that is not text; for `actionable`, the text `"first_seen"` is one more change when the event was first seen that day. So the key names the change, not the day: a further change on the same day gives another key, and so another alert. It does not depend on the title, the body or any other field of the event.
   - `actionable`: the day's entries for `status`, `access_class`, `registration_state`, `date`, `start_time`, `time_zone`, `city` and `venue`.
   - `cancelled` and `postponed`: the day's entries for `status`.
   - `moved`: the day's entries for `date`, `start_time`, `time_zone`, `city` and `venue`, and the day's `status` entries from `cancelled` or `postponed` to `confirmed` or `probable`.
8. **The title** holds only this item's own words and checked values, never fetched text: `Open to attend: DATE`, `Cancelled: DATE`, `Postponed: DATE`, `Changed: DATE`, where DATE is the event's day, or `YYYY-MM, day unknown`, or `date unknown`, as the dashboard writes it.
9. **The body** is, in this order: one line of this item's own words that says what happened; the event's block exactly as the dashboard writes it (0022, rule 3), with its evidence links; the change lines of that day for that event, as the dashboard's Changed section writes them, when the day has any; and a last line with the key in a code span. Blocks are separated by one blank line and the body ends with one line feed.
10. **Fetched text stays inert (C12, C24).** Everything from a record reaches the title and the body only through the functions the dashboard uses, so nothing can start a link, an image, a mention, a heading or HTML. A value without its stored form is written as unknown. An event whose id does not have its stored form gives no alert.
11. **Order.** By day, then kind (actionable, cancelled, postponed, moved), then event id. The order of the input lists never matters.
12. **Pure (C13).** No clock, environment or IO. The same input gives the same bytes. A `today` that is not a real date gives no alerts.

## Acceptance criteria

1. Each kind, with a table over the conditions of rules 2 to 4: the status, access and registration that make an event actionable; first seen in the span against a history entry in the span; `from` values for cancelled and postponed; each of the five fields for moved.
2. The span: today, the day before, two days before; a change dated after today gives none.
3. Rule 4's exception: an event with both gives only `actionable` for that day, and `moved` for another day in the span.
4. Rule 5: a lead, a past event, a score change, a possible duplicate.
5. Rule 6: several entries of a kind on one day give one alert; the same kind on both days of the span gives two.
6. The key: its form, a pinned value for one input, different for each of kind, id and day, and unchanged when the event's title changes.
7. The title: each form, and no text from the record's title, venue or city in it.
8. The body, pinned byte for byte for one event of each kind against fixtures; the block equals the dashboard's block for the same event and evidence.
9. Hostile text in every text field and history value: the existing scan of rendered output finds nothing in the title or the body.
10. Records that are not well formed never throw; a bad id gives no alert.
11. Seeded properties: any order of events, evidence and each record's lists gives the same bytes; every key is unique in a result; every alert's day is in the span.
12. The same input under a changed system clock and `TZ` gives the same bytes.

## Settled while the tests were written

- **The first line of the body**, by kind: `A confirmed or probable event is open to attend.`, `A confirmed or probable event was cancelled.`, `A confirmed or probable event was postponed.`, `A confirmed or probable event changed.`
- **The last line** is `Key:` and the key as a code span, written with the function the dashboard uses for ids.
- **The title's DATE** is plain text, without the dashboard's bold.
- **The body's parts**: the first line, the block, the change lines as one list, the key line, each separated from the next by one blank line. A body for a day with no history entry has no change lines and no blank line for them. The change lines are every entry of that day for that event, not only the ones that made the alert.
- **One alert per event for `actionable`, `cancelled` and `postponed`**, on the latest day in the span that qualifies. `moved` gives one for each day in the span that qualifies.
- **A day with a trigger for `actionable` gives no `moved` alert**, whether or not the `actionable` alert carries that day. Otherwise an event that opened yesterday and changed again today would send yesterday's move a day late.
- **What makes `actionable`**: any entry for `status`, `access_class` or `registration_state` on the day, whatever its values, as long as the event is actionable now.
- **Order**: the earlier day first.
- **Malformed input**: a first-seen day without its stored form does not count; an entry whose `from` is not text is not `confirmed` or `probable`; an event date without its stored form is `date unknown`; a list that is not a list, an entry that is not a record and a missing field never throw.
- **Two given events with one id** are not defined here: the stored file refuses them (0017).

## Added after the review

The review found that the first rules lost changes. The rules above are already corrected; this is what changed and why.

- **The key names the change (rule 7).** It was the kind, the event and the day. An event whose venue changed in one run and whose date changed in a later run of the same day gave the same key twice, and the second change was never sent. The key now also holds the day's changes, so the second run gives a new alert whose body shows both lines.
- **An `actionable` body shows the day's change lines (rule 9)**, and its key holds the day's entries for date, time and place too. An event already known to be open that becomes confirmed with a new venue on one day gives one "Open to attend" alert that says the venue changed.
- **Postponed, then cancelled** gives the `cancelled` alert, and the other way round (rule 3). A reader who was told "Postponed" is told "Cancelled".
- **Back on.** A `status` entry from `cancelled` or `postponed` to `confirmed` or `probable` gives a `moved` alert, titled `Changed:`, when no `actionable` alert covers that day (rule 4). The first line of a `moved` body is therefore `A confirmed or probable event changed.`
- **Unknown to known is a change.** A date, time or place that becomes known for a confirmed or probable event gives the `moved` alert, as a change of a known value does.

- **`alertKey` sorts the changes it is given and keeps repeats**, so the key never depends on the order of history entries, and a change made, undone and made again on one day is three changes.

## Added after the reviewer confirmed these fixes

- **Repeats count.** The key first counted an exact repeat once. A venue changed from A to B, back to A and to B again on one day then gave the third change the second one's key, and it was never sent. The key now holds every entry.
- **A lead that was called off twice is still a lead.** A lead that is postponed and later cancelled gave the `cancelled` alert; rule 3 now looks back to what the event was before it was called off.
- **Looking back, day by day.** The history has days, not times, so the look-back never relies on the order of entries within a day. It starts with the entry's own day and goes to earlier days, newest first, looking at each day's `status` entries together: a day with an entry whose `from` is `confirmed` or `probable` settles it as yes; otherwise a day with an entry whose `from` is neither `cancelled` nor `postponed` settles it as no; a day whose entries all come from `cancelled` or `postponed` is passed over. With no day left, the answer is no.
- **A `moved` key holds only the status entries that are its own**, the back-on ones. A change from probable to confirmed on a day that already had a move does not send a second alert.

## Added with the alerts file (0026, part A)

- **A body shows at most ten change lines**, in their order, and then a paragraph `And N more.` as the dashboard writes it. The reader of the alerts file refuses a body over 60,000 characters, and one long address in a change line is about 4,000; the event's block is at most about 14,000. The key still holds every change of the day.

Left as they are:

- After a merge (0017) the survivor carries both histories. An occasion that was alerted under one id can be alerted once more under the survivor's id, and a change line taken over from the other event can name a value the survivor does not show.
- The history has days, not times. Two runs on one day that make the same change and undo it give alerts for each state the day's entries pass through, never fewer.

## Note for the owner

These thresholds are choices; say so if any should change.

- An alert goes out only for an event the public can attend (confirmed or probable, open, ticketed or by registration, not sold out or closed), and for a cancellation, postponement or move of a confirmed or probable event.
- A lead never alerts, however interesting. It is on the dashboard.
- An invitation-only or livestream-only event does not give the `actionable` alert, since nobody can go; its cancellation or move does alert.

## Out of scope

- Sending: the `Notifier` service, the issue that carries the alert, the check that a key was already sent, the limit on how many go out in one run, the dry-run rule, the workflow step and the credential. All in the next item.
- Alerts by email.
