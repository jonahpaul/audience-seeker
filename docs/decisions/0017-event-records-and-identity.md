# 0017: Event records and identity

First work item of phase 2 (spec §11, step 8). Contracts C04, C05, C06, C07 and C13, with C02 for unknown values. It builds on 0004 (evidence records and canonical state). The owner asked for phase 2 on 2026-12-07; the rules below follow the private plan's record model and identity sections.

## Why

The collector stores evidence: one record for each entry that mentions the subject. Nothing joins the entries that describe one real-world occasion, and nothing keeps an occasion in view once its announcement is a week old. An occasion that is announced for a month, with the day still to come, has no place to live.

This item adds the event record: one record for one occasion, with its own identity, the evidence that supports it, and a history of what changed. It is the pure part only. Reading facts out of an entry, matching entries to events, scoring, the stored file in a run, and the dashboard are later items.

## Interface

```ts
// src/domain/events.ts (new)

export type AttendanceStatus =
  | 'confirmed' | 'probable' | 'lead_only' | 'cancelled' | 'postponed' | 'past';
export type EventClass =
  | 'official_government' | 'political' | 'book_media' | 'nonprofit_civic'
  | 'conference' | 'media_interview' | 'virtual' | 'unknown';
export type AccessClass =
  | 'open_in_person' | 'ticketed' | 'registration_required'
  | 'livestream_only' | 'press_only' | 'unknown';
export type RegistrationState = 'open' | 'sold_out' | 'closed' | 'not_applicable' | 'unknown';

/** What is known about one occasion. Every value may be unknown. */
export interface EventFacts {
  readonly title: string; // cleaned text, 1 to 300 characters
  readonly date: string | null; // 'YYYY-MM-DD', or 'YYYY-MM' when only the month is known
  readonly startTime: string | null; // 'HH:mm', local; only with a full date
  readonly timeZone: string | null; // IANA name; only with a start time
  readonly city: string | null; // cleaned text, up to 200 characters
  readonly venue: string | null;
  readonly organizer: string | null;
  readonly eventUrl: string | null; // the organizer's page for the occasion
  readonly registrationUrl: string | null;
  readonly livestreamUrl: string | null;
  readonly eventClass: EventClass;
  readonly accessClass: AccessClass;
  readonly registrationState: RegistrationState;
}

export type ChangedField =
  | 'title' | 'date' | 'start_time' | 'time_zone' | 'city' | 'venue' | 'organizer'
  | 'event_url' | 'registration_url' | 'livestream_url'
  | 'event_class' | 'access_class' | 'registration_state' | 'status';

export interface EventChange {
  readonly on: string; // 'YYYY-MM-DD', the run's date
  readonly field: ChangedField;
  readonly from: string | null;
  readonly to: string | null;
}

export interface EventRecord extends EventFacts {
  readonly id: string; // 'evt-' and 24 lowercase hex characters
  readonly createdFrom: string; // the id of the evidence record that created it
  readonly firstSeen: string; // 'YYYY-MM-DD'
  readonly evidence: ReadonlyArray<string>; // evidence ids: at least one, sorted, no repeats
  readonly status: AttendanceStatus;
  readonly score: number; // whole number, 0 to 100
  readonly mergedIds: ReadonlyArray<string>; // ids of events merged into this one, sorted
  readonly possibleDuplicateOf: ReadonlyArray<string>; // ids for a person to decide, sorted
  readonly changeHistory: ReadonlyArray<EventChange>;
}

export const eventId: (source: SourceId, itemKey: string) => string;
export const createEvent: (input: {
  readonly evidence: Evidence;
  readonly facts: EventFacts;
  readonly today: string;
}) => EventRecord;
export const updateEvent: (event: EventRecord, facts: EventFacts, today: string) => EventRecord;
export const attachEvidence: (event: EventRecord, evidenceId: string) => EventRecord;
export const mergeEvents: (a: EventRecord, b: EventRecord) => EventRecord;
export const mergeAll: (events: ReadonlyArray<EventRecord>) => EventRecord | null; // null for an empty list
export const encodeEventsFile: (events: ReadonlyArray<EventRecord>) => string;
export const decodeEventsFile: (
  input: unknown, // the output of JSON.parse, as for the evidence file
) => Result.Result<ReadonlyArray<EventRecord>, StateError>;
// StateError is the error the evidence file's decoder already returns (src/domain/records.ts).
```

## Rules

1. **Identity is given once (C04).** `eventId` depends only on the creating evidence record's source and item key. The same pair always gives the same id; different pairs give different ids. The id is never computed from a date, a place or a title, so a change of time or venue cannot change it.
2. **Creating.** `createEvent` gives a record with that id, `createdFrom` and `firstSeen` set, the one evidence id, the facts as given, status `lead_only`, score 0, and empty lists. Scoring and status rules are a later item.
3. **Unknown stays unknown (C02).** A date, time, zone, city, venue, organizer or address that is not known is `null`. A class or state that is not known is `unknown`. Nothing fills one in.
4. **Dates.** A date is a real calendar day, or a real month when only the month is known. A start time needs a full date. A time zone needs a start time.
5. **Updating.** `updateEvent` applies newer facts to a record.
   - A known new value that differs replaces the old one and adds one entry to `changeHistory`, dated `today`, with the old and new values as text.
   - An unknown new value never replaces a known one.
   - A month that agrees with the known day's month changes nothing. A month that differs replaces the day and is recorded.
   - Replacing the date with one that has no day clears the start time and the zone, each recorded.
   - Facts equal to what is stored return an equal record with no new history (C05).
6. **Evidence.** `attachEvidence` adds an evidence id and keeps the list sorted without repeats. Adding one that is there changes nothing.
7. **Merging.** `mergeEvents` joins two records that describe one occasion.
   - The record with the earlier `firstSeen` survives; on a tie, the one whose id sorts first. Its id, `createdFrom` and `firstSeen` are kept.
   - The other's id goes into `mergedIds`, with everything in both records' `mergedIds`.
   - The survivor's known values are kept. Where the survivor's value is unknown, the other's is taken. No history is written for a value filled this way.
   - Evidence, history and possible duplicates are joined, sorted and stripped of repeats. The survivor's own id and every merged id are removed from `possibleDuplicateOf`.
   - Status and score are the survivor's; a later item recomputes them.
   - The result does not depend on argument order, and merging a record with itself returns an equal record.
   - Grouping matters only when records disagree. Merging three records gives the same record in any grouping when no two of them hold different known values for one field. When they do disagree, the grouping can decide which value is kept, so a group is always merged with `mergeAll`.
   - `mergeAll` merges a whole group: it sorts the records by `firstSeen` and then by id and merges them from the first to the last. Each value therefore comes from the earliest record that knows it, and the result does not depend on the order of the list (C06).
8. **The file (C07, C13).** `encodeEventsFile` writes canonical JSON, version 1, with the events sorted by id and snake_case keys, like the evidence file. Decoding what was encoded gives equal records; encoding what was decoded gives the same bytes.
9. **Decoding refuses a file that breaks an invariant**, with the same error shape as the evidence file: an unknown key or version, a wrong type, an id of the wrong form, a repeated id, an id that also appears in any `mergedIds`, a record that lists itself as merged or as a possible duplicate, an empty or unsorted evidence list, a date that is not real, a time without a full date, a zone without a time, a score that is not a whole number from 0 to 100, a registration state other than `not_applicable` or `unknown` on an event that is neither `ticketed` nor `registration_required`, text that is empty or too long, or an address that is not `http` or `https` or that carries user information.
10. **Fetched text stays inert (C12).** Title, city, venue and organizer are stored cleaned, as the evidence record's text is, and are never interpreted.

## Acceptance criteria

1. `eventId`: stable for equal inputs, distinct for distinct inputs (seeded property with an explicit oracle, plus independent examples), of the stated form, and unchanged by any update or merge.
2. `createEvent` gives exactly the record of rule 2.
3. `updateEvent`: each case of rule 5, one field at a time and several at once; applying the same facts twice equals applying them once; an update never changes `id`, `createdFrom`, `firstSeen`, `evidence` or `mergedIds`.
4. `attachEvidence`: sorted, no repeats, idempotent.
5. `mergeEvents`: the survivor rule with its tie-break; known values kept and unknown ones filled; lists joined; commutative and associative over seeded records; a record merged with itself is unchanged.
6. The file: round trip in both directions; the same events in any order give the same bytes; the bytes of one small invented file are pinned exactly.
7. Each refusal of rule 9 has a test that names the path and the code.
8. No function reads a clock, the network or the environment; `today` is always an argument.

## Settled while the tests were written

- **Month and day in a merge.** When the survivor knows only the month and the other record knows a day in that month, the day is taken: it is more knowledge, not a conflict. A day is never replaced by a month. Different months: the survivor's date is kept.
- **Time and zone in a merge** are taken from the other record only when its full date equals the merged record's date.
- **`createEvent` sets `firstSeen` to `today`**, not to the evidence record's own first-seen date.
- **An update with a new day and no time** keeps the stored time and zone. Only a date without a day clears them.
- **Text is cleaned before it is compared**, so a change in white space alone is not a change. Text longer than its limit (300 characters for a title, 200 for a city, a venue or an organizer) is cut to the limit and ends in an ellipsis, as an evidence title is. An address is at most 2000 characters.
- **An update leaves `status`, `score` and `possibleDuplicateOf` alone.**
- **A history entry's `from` is `null`** when the old class or state was `unknown`.
- **A time zone must be a real IANA name.** The decoder refuses any other with `invalid_value` at `time_zone`.
- **The decoder refuses unsorted or repeated ids** in `evidence`, `merged_ids` and `possible_duplicate_of`. Events may come in any order; encoding sorts them.
- **Paths.** A time without a full date is reported at `start_time`, a zone without a time at `time_zone`, and the registration rule at `registration_state`.

## Settled while the code was written

- **A fact that cannot be stored becomes unknown.** `createEvent` and `updateEvent` never make a record the decoder would refuse. An unreal date, a malformed time, a time without a full date, a zone without a time or one that is not an IANA name, an address that cannot be stored and blank text are each treated as unknown before anything else is done.
- **A blank title.** `createEvent` falls back to the evidence record's title, and to the word `untitled` when that is blank too. In `updateEvent` a blank title is unknown and replaces nothing.
- **Registration follows access.** A registration state of `open`, `sold_out` or `closed` exists only on an event that is `ticketed` or `registration_required`.
  - In an update, when the access class changes to one that takes no registration, the state becomes `not_applicable`, with its own history entry. When the new facts carry such a state with an access class that takes none, the state is treated as unknown.
  - In a merge, the state is taken from the other record only when the merged access class takes registration.
- **Grouping and registration.** Because the state depends on the access class, three records that do not disagree on any one field can still merge differently in different groupings. This is one more reason a group is always merged with `mergeAll`.
- **Time and zone travel together in a merge.** The zone is taken from the other record only when the merged start time is that record's start time. A survivor that has its own time and no zone keeps no zone unless the other record gives the same time.
- **Three more refusals in the decoder.** `created_from` must be one of the record's evidence ids. An id may appear in the `merged_ids` of one event only. A record's possible duplicates may not include one of its own merged ids. Each is `invalid_value` or `duplicate_id` at the field or the element.
- **Identical records.** `mergeEvents` given two equal records returns that record unchanged.
- **The zone check** accepts the names the platform's zone database accepts in their usual spelling, including its aliases. A few rarely used legacy names are refused. Offsets such as `+05:00` are not zone names.
- **The id recipe** is `evt-` and the first 24 hex characters of a SHA-256 over an input that starts with a fixed word no source id can contain, so an event id's input can never equal an evidence id's.

## Added after the review

- **`attachEvidence` ignores an id that is not an evidence id.** The record is returned unchanged.
- **History text is checked when decoding.** A history entry's `from` and `to` are `null` or text of 1 to 300 characters, or up to 2000 for the three address fields.
- **`today` is a precondition.** It must be a `YYYY-MM-DD` date, as for an evidence record; the functions do not check it.
- **A merge can lose `not_applicable`.** When the survivor knows neither access nor state, and the other record is, say, `open_in_person` and `not_applicable`, the result is `open_in_person` with the state unknown. This follows the settled rule and is harmless.
- **Known limits, recorded in the hardening backlog.** After a merge, the history entries of one field on one day are ordered by their values, not by when they were written, and an exact repeat within a day is dropped. The zone check depends on the zone data of the pinned runtime.

## Out of scope

- Reading a date, a place or an address out of an entry.
- Deciding which entries describe the same occasion.
- Scores and status rules.
- Writing the events file in a run, and the dashboard's event sections.
- Whether the subject holds an office on the event's date: that is derived from the date and private configuration when it is shown, and is not stored.

## Note for the owner

The private plan allows a date to be unknown. This item adds one step between known and unknown: the month is known and the day is not. An occasion announced for a month can then be tracked and shown before its day is published.
