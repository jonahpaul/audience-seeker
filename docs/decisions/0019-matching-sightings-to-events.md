# 0019: Matching sightings to events

Third work item of phase 2 (spec §11, step 8). Contracts C04, C05 and C06, with C02 for unknowns. It builds on 0017 (event records). The rules follow the private plan's sections on identity and matching.

## Why

Several entries can announce one occasion: the organizer's page, a release, a report. Each entry that carries a signal is a sighting of an occasion. This item decides which sightings belong to which stored event, creates an event when none fits, and marks the pairs a person has to decide. It is one pure function over stored events and a run's sightings. It does not read text, score anything or touch a file.

## Interface

```ts
// src/domain/event-match.ts (new)
import type { EventFacts, EventRecord } from './events.js';
import type { Evidence } from './records.js';

/** One entry that announces an occasion: its stored evidence record and the facts read from it. */
export interface Sighting {
  readonly evidence: Evidence;
  readonly facts: EventFacts;
  readonly changed: boolean; // the entry is new, or its content differs from what was stored for it
}

export const TITLE_OVERLAP = 0.6;

/** The words of a title that count when two titles are compared. */
export const titleWords: (title: string) => ReadonlySet<string>;

/** The form in which two addresses are compared, or null for one that cannot be compared. */
export const comparableUrl: (url: string | null) => string | null;

export type Likeness = 'same' | 'possible' | 'different';
export const likeness: (a: EventFacts, b: EventFacts) => Likeness;

export const applySightings: (input: {
  readonly events: ReadonlyArray<EventRecord>;
  readonly sightings: ReadonlyArray<Sighting>;
  readonly today: string; // 'YYYY-MM-DD', the run's day
}) => ReadonlyArray<EventRecord>;
```

## Rules

1. **Same by address.** Two sets of facts are the same occasion when they share a registration address, a livestream address or an event address. Addresses are compared kind with kind, in comparable form: scheme and host in lower case, no fragment, no trailing slash on the path, the query kept. An unknown address matches nothing, and neither does one that could not be stored as an event's address (0017): one with a user name or a password, or one that is too long.
2. **Same by day, city and title.** Otherwise they are the same when both have a full day, both have a city, the days are equal, the cities are equal without regard to letter case, and the titles are alike (rule 4).
3. **Possible.** Otherwise they are a possible pair when the titles are alike, and neither the dates nor the cities contradict each other, and at least one date is not a full day or at least one city is unknown.
   - Two full days contradict when they differ. A full day and a month contradict when the day is not in that month. Two months contradict when they differ. An unknown date contradicts nothing.
   - Two known cities contradict when they differ. An unknown city contradicts nothing.
   - Everything else is `different`.
4. **Titles alike.** `titleWords` puts the title in compatibility form and lower case, splits it at anything that is not a letter, a combining mark or a digit, and drops a fixed list of English function words (a, an, and, at, by, for, from, in, of, on, the, to, with). Two titles are alike when they share at least two words and the shared words are at least `TITLE_OVERLAP` of the smaller set.
5. **Groups (C06).** `applySightings` forms groups over the stored events and the run's sightings together.
   - A sighting whose evidence id is already in a stored event's evidence belongs with that event.
   - A sighting is **live** when it is not yet in any stored event's evidence, or is marked `changed`. Only live sightings are compared. A sighting that is attached and unchanged is not compared with anything: what it said is already in its event and may since have been replaced, so its facts must not cause a merge.
   - A live sighting belongs with every stored event it is `same` with, and with every other live sighting it is `same` with.
   - Two stored events are never joined because they look the same to each other. They are joined only through a live sighting that belongs with both.
   - Belonging is followed through: if A belongs with B and B with C, all three are one group.
6. **What a group becomes.**
   - The group's stored events are merged with `mergeAll`. A group with no stored event gets a new event from its first live sighting, with `createEvent`.
   - Then each live sighting of the group is taken in order: it is attached with `attachEvidence` if it is not attached yet, and its facts are applied with `updateEvent`. A sighting that is attached and unchanged changes nothing.
   - The order of sightings is fixed: by publication instant with unknown last, then by the evidence record's address with unknown last, then by evidence id.
   - There is one round. An event that only now looks the same as another event, because it learned its day from one sighting and its city from another, is not merged with it: rule 7 lists the pair for a person.
   - After a merge, a listing in `possibleDuplicateOf` that names an event that was merged away names the surviving event instead, and an event never lists itself.
7. **Possible duplicates (C02).** After the groups are settled, every two resulting events whose facts are a `possible` pair, or are `same` and were not merged, list each other in `possibleDuplicateOf`. A pair already listed stays listed. Nothing is merged on such a pair, and nothing removes a listing: that is a person's decision.
8. **Unchanged events.** A stored event that no sighting belongs with is returned as it was, apart from rule 7.
9. **Repeating a run changes nothing (C05).** Applying the same sightings to the result, each now marked as not changed, gives the same result. Two sightings of one run that disagree are both applied, in order, and both steps are in the history once.
10. **Order does not matter (C06).** Any order of the stored events and any order of the sightings gives the same result. The result is sorted by id.
11. **Identity is kept (C04).** No event's id, creating evidence or first-seen day changes except by a merge under 0017's rules. Two sightings that are `different` never end in one event unless a third joins them under rule 5.
12. **Pure and bounded.** No clock, environment or network. Comparing is done pair by pair; with a run's few hundred sightings and stored events that is acceptable, and a later item may index by day and address. There is one round, so the cost is that of comparing the live sightings with the stored events and with each other, and the resulting events with each other.

## Acceptance criteria

1. `likeness`: a table for each line of rules 1 to 3, including address forms that are equal after rule 1's cleaning, a day against a month, and the two-word floor of rule 4. It is symmetric.
2. `titleWords`: letter case, punctuation, accents in compatibility form, the function words, and an empty result for a title made only of them.
3. One sighting and no events gives one new event whose id is `eventId` of that sighting's source and item key.
4. Sightings of one occasion from two sources give one event with both evidence ids, and the earliest sighting decides the id.
5. A sighting that matches a stored event is attached to it; a changed time or venue is in its history; its id is unchanged.
6. A sighting that is `same` with two stored events merges them; the survivor is 0017's.
7. Two stored events that are `same` with each other and have no sighting between them are left as two.
8. Possible pairs are listed on both events, are not merged, and survive a second run.
9. Seeded properties: any order of events and sightings gives the same encoded file; applying twice equals applying once; every resulting record survives `encodeEventsFile` and `decodeEventsFile`; every evidence id of every sighting is in exactly one event; no stored event id is lost (each is an event's id or one of its merged ids).
10. Nothing in the result depends on a clock: the same inputs under a changed system time give the same bytes.

## Settled while the tests were written

- **Why `changed` exists.** A run reads the same entries again and again. Without the mark, two entries that disagree would rewrite each other on every run, and an entry that has dropped out of a feed would let an older one win again. The item that puts events into a run sets the mark by comparing the entry's content hash with the stored one.
- **Addresses.** The scheme is part of an address, so `http` and `https` differ; letter case in the path is kept. `comparableUrl` gives null for null, for empty text and for text that is not an `http` or `https` address.
- **Cities** are compared without regard to letter case in rule 3 as in rule 2.
- **Compatibility form keeps accents**; a composed and a decomposed accent are equal.
- **Rule 7 covers every two resulting events**, including two stored events that no sighting touched, and uses the facts after the updates.
- **A new event** is created from its first sighting; every sighting of the group, the first included, is then attached and applied.
- **Evidence ids are unique** among the sightings of one call. That is a precondition.

## Added after the review

- **Attached, unchanged sightings are not compared.** The first version compared every sighting. An entry that still says an event's old day would then have merged that event with whatever else happens on the old day, on every run.
- **One round.** The first version repeated the grouping until nothing changed, so that an event enriched by two sightings could meet a third. Values of the sightings joined that way were lost, and the survivor depended on a hash. Such pairs are now listed for a person instead, and with them every pair of events that look the same and were not merged.
- **A changed entry of an event is that event's.** When an attached entry changes, its new facts are applied to its event even if they differ in every field, and can join it with another event they are `same` with. An entry whose key is reused for another occasion would therefore rewrite the event; telling that apart from a change is in the hardening backlog.
- **Combining marks are part of a word.** A word must contain at least one letter or digit; a run of marks alone is dropped.
- **Only `http` and `https` addresses compare**, and only ones an event could store.

## Note for the owner

- A date known only to the month is not enough for an automatic merge. Two entries that both say "December", with alike titles, become a possible pair for you to decide, unless they share an address.
- The plan's "enough words" is fixed here as: at least two shared words, and at least 0.6 of the shorter title's words. It will be tuned against real pairs.

- Listings are never removed here. A series of occasions with alike titles and no date or city would list every pair with every other, and the list would grow with each new one until you clear it. Clearing a listing, and a rule for series, come with the dashboard's "Waiting for you" section.

## Out of scope

- Reading facts from an entry (0018), scores and status (0020).
- Storing the events file in a run, and removing a possible-duplicate listing after a person decides.
- Splitting an event that was merged wrongly.
