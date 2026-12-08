# 0018: Reading an event signal from an entry

Second work item of phase 2 (spec §11, step 8). Contracts C02, C10 and C12, with C13 for determinism. It builds on 0017 (event records) and 0003 (subject matching). The rules follow the private plan's sections on discovery signals and classification.

## Why

An entry that mentions the subject is evidence. Only some entries announce an occasion that is still to come: they hold a word for an occasion and a date ahead. The rest are news references. Nothing tells the two apart today, and nothing reads the date.

This item adds one pure function that reads an entry while its full text is still at hand and answers either "no occasion announced here" or the facts it can support: a date, perhaps a time and a place, how the entry words the subject's part, and how the public can attend. Matching the result to stored events, scoring it and storing it are later items.

## Interface

```ts
// src/domain/event-signal.ts (new)
import type { EventFacts } from './events.js';
import type { FeedItem } from './records.js';

export type Wording = 'plain' | 'hedged' | 'hypothetical';

export interface EventSignal {
  readonly facts: EventFacts;
  readonly wording: Wording;
  readonly attributed: boolean; // the entry says the organizer announced it
  readonly notice: 'cancelled' | 'postponed' | null;
}

/** A place the owner has configured. Private configuration; decoded by a later item. */
export interface Place {
  readonly city: string; // the name that is stored
  readonly aliases: ReadonlyArray<string>; // other spellings of the city
  readonly venues: ReadonlyArray<string>; // venue names in that city
  readonly timeZone: string; // IANA name
}

export interface SignalContext {
  readonly now: number; // the run's start instant, in milliseconds
  readonly timeZone: string; // the configured zone, used to read "today" and bare dates
  readonly windowDays: number; // how far ahead of the run's day a date may lie, 1 to 730
  readonly places: ReadonlyArray<Place>;
  readonly firstParty: boolean; // the source speaks for the subject, the office or the organizer
  readonly sourceUrl: string | null; // the source's own address
  readonly ticketHosts: ReadonlyArray<string>; // hosts of ticket sellers and registration services
  readonly videoHosts: ReadonlyArray<string>; // hosts of video services
  readonly entriesAreEvents: boolean; // the source is a listing of occasions
}

export const readEventSignal: (item: FeedItem, context: SignalContext) => EventSignal | null;
```

`FeedItem` is the parsed entry of 0004: `key`, `url`, `title`, `text` (plain text) and `publishedAt`.

## Rules

1. **What counts as a signal.** An entry gives a signal when it holds a usable date (rules 3 to 5) and, unless the source is a listing of occasions, a word for an occasion (rule 2). Otherwise the answer is `null` and the entry stays evidence only.
2. **Words for an occasion.** A fixed list in the code, matched as whole words without regard to letter case: nouns such as ceremony, induction, reception, luncheon, dinner, gala, rally, town hall, summit, conference, forum, panel, keynote, lecture, commencement, signing, book tour, livestream, taping, premiere, fundraiser, parade, memorial, dedication and unveiling; and phrases that say someone will take part, such as "will speak", "will host", "will join", "will attend", "will deliver", "will headline", "will appear", "will induct", "to speak", "to host", "to headline", "in conversation with" and "special guest". The list is public and names no person, place or organization.
3. **Where a date counts.** In the title; or in a sentence of the text that also holds a word of rule 2. For a listing of occasions: anywhere in the title or the text.
4. **Which dates are read.**
   - A full day, with or without a year: "December 14, 2026", "Dec. 14", "14 December 2026", "12/14/2026", "2026-12-14". Numeric dates are read month first.
   - A day written with an ordinal ending or after a weekday is the same day: "December 14th", "Saturday, December 14". The weekday is not checked against the calendar. A range gives its first day: "December 14-16" is December 14.
   - A month without a day: "in December", "this December", "December 2026". The result has only the month.
   - A day relative to the entry: "today", "tonight", "tomorrow", "this Thursday", "next Thursday". These are read only when the entry's publication instant is known, and from that instant in the configured zone.
   - A date without a year is the first such day, or month, on or after the reference day.
   - The reference day is the entry's publication day in the configured zone, or the run's day when the publication instant is unknown.
5. **Which date is chosen (C10).** Dates before the reference day are ignored: the entry reports something that has happened. Dates more than `windowDays` after the run's day are ignored. Dates before the run's day are ignored. Of what remains, the earliest is chosen; a full day and a bare month in the same month are one date, and the day is kept. No date left: no signal.
6. **Time.** A clock time in the same sentence as the chosen day ("6:30 p.m.", "7 pm", "18:00", "noon") is the start time. A month without a day has no time. The zone is known only when rule 7 finds a place, or when the time is followed by a United States zone abbreviation (PT, PST, PDT, MT, MST, MDT, CT, CST, CDT, ET, EST, EDT), which gives the matching IANA zone. Otherwise the zone is unknown; it is never taken from the configured zone.
7. **Place (C02).** A place is known only when the title or the sentence of the chosen date holds a configured city, alias or venue as whole words, without regard to letter case. The stored city is the configured name; the venue is stored when a configured venue matched. The first configured place that matches wins. Nothing else is ever read as a place.
8. **Wording.** Read from the title and the sentence of the chosen date. `hypothetical` when it speaks of an occasion that might be ("would", "could", "if he", "if she", "if they", "should he", "should she", "rumored", "speculation", "potential visit"). Otherwise `hedged` when the subject's part is not settled ("invited", "expected to", "may appear", "may attend", "may speak", "has been asked", "requested", "tentative", "tentatively", "possibly"). Otherwise `plain`.
9. **Access.** From the whole entry, first match in this order: `press_only` ("press only", "credentialed media", "media only"); `livestream_only` ("livestream only", "virtual event", "online only", "webinar"); `ticketed` ("tickets", "ticketed", "sold out"); `registration_required` ("RSVP", "register", "registration"); `open_in_person` ("open to the public", "free and open"); else `unknown`. Registration state, only for `ticketed` and `registration_required`: `sold_out` ("sold out"), `closed` ("registration closed", "registration has closed"), `open` ("tickets available", "tickets on sale", "register now", "RSVP now"); else `unknown`. For every other access class it is `not_applicable`, or `unknown` when the class is unknown.
10. **Addresses.** `eventUrl` is the entry's address when the source is first party. `registrationUrl` is the entry's address when its host is one of `ticketHosts` or a subdomain of one; `livestreamUrl` when its host is one of `videoHosts` or a subdomain of one. Both lists are private configuration: a host name is an organization's name, and this repository names none. Otherwise the three are unknown. An address that is not `http` or `https`, or that carries user information, is unknown. So is an entry's address that equals the source's own address: an adapter gives that address to an entry with no link of its own, and it would make every entry of a page look like one occasion.
11. **Attribution and notices.** Read from the title and the sentence of the chosen date. `attributed` is true when it says who announced the occasion ("announced", "organizers said", "according to organizers", "said in a statement", "in a news release", "in a press release"). `notice` is `cancelled` for "cancelled", "canceled" or "called off", otherwise `postponed` for "postponed" or "rescheduled", otherwise `null`.
12. **The rest of the facts.** The title is the entry's title, cleaned and cut as an event title is. The organizer is unknown and the event class is `unknown` in this item.
13. **Inert and bounded (C12).** The entry's text is only read. Reading stops after the first 20,000 characters of the text. The work is linear in the length that is read; no pattern can be made slow by a crafted text.
14. **Deterministic (C13).** The same entry and context give the same answer. Nothing reads a clock, the environment or the network; the zone database is the platform's.

## Acceptance criteria

1. Each kind of date in rule 4, in the title and in the text, with the reference day taken from the publication instant and from the run's instant; a table with a fixed context.
2. Rule 5: a past date gives no signal; a date beyond the window gives none; the earliest of several is chosen; a day wins over its own month; year roll-over (an entry published in December that says "January 5" gives the next year).
3. Rule 3: a date in a sentence without a word of rule 2 is ignored on an ordinary source and read on a listing.
4. Time and zone: each form of rule 6; a zone only from an abbreviation or a place; no time with a bare month.
5. Place: found by city, alias and venue; whole words only; unknown when nothing configured matches, even when the text names a place.
6. Wording, access and registration state: each row of rules 8 and 9, and the stated order of precedence.
7. Addresses: each case of rule 10, including an entry whose address is the source's own. Attribution and notices: each phrase of rule 11.
8. Boundaries around midnight in the configured zone, and around a daylight-saving change, give the day a reader in that zone would mean.
9. A seeded property: the answer never names a date before the run's day or beyond the window, never has a time without a full day, never has a zone without a time, and always passes the event file's own checks when put into an event record.
10. A text of 200,000 characters built to stress the patterns is read within the suite's normal time, and only its first 20,000 characters can change the answer.

## Settled while the tests were written

- **A month and the window.** A month is kept when its last day is not before the reference day or the run's day, and its first day is not beyond the window.
- **Sentences.** A sentence ends at a full stop, a question mark or an exclamation mark followed by white space and a capital letter, and at a line break. A full stop that ends a month abbreviation, "a.m." or "p.m." ends nothing, so "6:30 p.m. ET" is one piece.
- **Title and text.** When the chosen date stands in the title and in the text, the time, the place, the wording, the attribution and the notice are read from the title and from the first sentence of the text that holds that date.
- **Abbreviation and place.** When a time has a zone abbreviation and a place also matched, the abbreviation gives the zone.
- **Phrases** of rules 2, 8, 9 and 11 are matched as whole words without regard to letter case.
- **A venue** is stored in its configured spelling, as a city is.
- **An occasion word anywhere.** A date in the title counts when the entry holds an occasion word anywhere in its title or text.
- **A publication instant that cannot be read** is unknown.
- **Storable facts.** A signal's facts are stored by `createEvent` unchanged: the reader gives null for an address over 2000 characters, and the word `untitled` for a title that is blank after cleaning.
- **The 20,000 characters** are counted on the text as given, before cleaning.
- **Not pinned:** "next" with a weekday (the coming one or the one after), and which zone "MST" gives.

## Added after the review

The review found texts for which the first version named a date or a time the text does not say. Each rule below narrows rules 4 to 6 and wins over them. Where a narrowing misses a real date, the entry stays evidence without a date, which is the safe side.

- **A numeric date needs a four-digit year** and is written with slashes, month first, or in the ISO form: "12/14/2026", "2026-12-14". A month above 12 is no date; nothing is swapped. "24/7", "1/2", "12/14" and every dotted form ("12.14.2026", a version number) are not dates.
- **A month name starts with a capital letter** in the text, whoever reads it. "march 3 miles" is not a date; "DECEMBER 14" is.
- **"May" and "March" without a day** are read as a month only after "in" or before a four-digit year. "this May" and "This May" are not read.
- **"today" is not read as a date.** It mostly says when something was announced. "tonight", "tomorrow" and "this" or "next" with a weekday are read, as rule 4 says.
- **A written date wins over a relative one.** A relative day counts only when the entry has no day and no month that counts under rule 3. "On sale tomorrow for the December 14 gala" is December 14.
- **A time needs its own half of the day.** A time counts when its own "a.m." or "p.m." is written, or it is "noon", or it is written with a colon and an hour of 13 or more, or with a leading zero. In "10-2 pm" the first time has none of these: no time. In "10 am-2 pm" the start is 10:00.
- **A time belongs to its date.** The time must stand in the same date expression as the chosen day ("December 14 at 6:30 p.m."), or be the only time in a sentence that holds no other date. "After the December 3 dinner at 6 pm, the gala is December 14" gives no time.
- **A time given in another zone is unknown.** When the text gives the time with an offset, a "Z", or a zone abbreviation that is not one of rule 6's, the time and the zone are both unknown. The day is the day as written.
- **The cut.** The text is cut to its first 20,000 characters before cleaning, and no single sentence handed to the library is longer than 20,000 characters after cleaning.

## Added after the second review

The second review found the first review's points closed, and five more texts that gave a time or a year the text does not say. These rules narrow the ones above and win over them.

- **A time with another day word near it is not the event's time.** The case "the only time in a sentence that holds no other date" also fails when the sentence, outside the chosen date's own expression, holds a weekday name, "today", "tonight", "tomorrow", "yesterday", or a number written with a slash. "The gala is December 14; a rehearsal is Saturday at 2 p.m." gives no time. "Monday, December 14 at 2 p.m." gives 14:00: the weekday is part of the chosen date. A relative day's own word ("tonight at 7 pm") is likewise part of the chosen date.
- **An offset after a space is still an offset.** "19:00 +01:00" and "19:00 -0500" give no time and no zone, as "19:00+01:00" does.
- **A zone written out in words is another zone.** When the time is followed by a word run that ends in "Time" ("Eastern Time", "Central European Time", "Pacific Daylight Time"), or by "Eastern", "Central", "Mountain" or "Pacific" alone, the time and the zone are both unknown. Only rule 6's abbreviations give a zone.
- **A short year is not a year.** A day followed by an apostrophe and two digits, or by a comma and two digits, is no date: "Dec. 14, '27". The text names a year this reader does not read, so choosing one would contradict it.
- **A time without "a.m." or "p.m." needs "at" or "from" before it**, or must follow the chosen day directly ("December 14, 18:00"). "Matthew 18:20" and "the 21:14 win" are not times. "noon" needs the same.
- **Midnight and midday.** "12 a.m." is 00:00 and "12 p.m." is 12:00.

Added after the reviewer confirmed these fixes:

- **A hyphen and a clock time after a time without "a.m." or "p.m." is ambiguous**, a range or an offset: "19:00-05:00", "19:00 -05:00", "2026-12-14T18:00:00-05:00". The time and the zone are unknown. A range written with "to" or with a dash that is not a hyphen ("18:00–20:00") gives its first time, and so does a range whose times have "a.m." or "p.m.".
- **Abbreviated weekday names are day words too**: "Mon.", "Tue.", "Tues.", "Wed.", "Thu.", "Thur.", "Thurs.", "Fri.", "Sat.", "Sun.", with or without the full stop, with a capital letter.
- **A zone in words is found in any letter case, and after a comma or an opening parenthesis** as well as after a space: "7 p.m. (Eastern)", "7 p.m., Eastern", "7 pm eastern time".

Left as they are, on the safe side: a capitalised word that happens to be a zone abbreviation after a time drops the time; a written date outside the window keeps a relative day out; a numeric range reads neither day.

## The date library and its caveats

The review of the first version showed that the library's proposals cannot be passed through: it swaps day and month in "24/7", reads a lower-case "march 3", gives 22:00 for "10-2 pm", and reads a dotted version number as a date. Every proposal is therefore checked against the rules above before it counts. After the reviews the library is used for one form only: a full day written with a capitalised month name, with its ordinals, weekday prefixes, abbreviations and ranges. Numeric dates, months without a day, relative days and every time are read by the reader's own code.

The owner approved `chrono-node`, pinned at exactly 2.10.3, on 2026-12-07, with its caveats written down and a short list of tests that guard against them. It was chosen over writing the date reading here because a wording nobody listed would otherwise be skipped without a trace. Compared on that day: it is the only widely used library that finds dates inside running text; it has no dependencies and no install scripts; it had 6 releases in 2026.

The library only proposes dates. Every rule above still decides what counts: where a date may stand, the reference day, the window, the choice among several, and what is unknown.

| Caveat                                                                                         | How it is contained                                                                                                                                                         | Guarded by                                                         |
| ---------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| A crafted text once made it very slow (advisory of 2021, fixed in 2.2.4)                       | It is given at most the first 20,000 characters of an entry, one sentence at a time                                                                                         | The 200,000-character stress test                                  |
| It has read ordinary words as dates ("may" as the month, fixed in 2.7.8)                       | Its strict English reader is used, a result counts only when it holds a capitalised month name and a certain day, and a part the library only assumed is treated as unknown | The must-never-read table                                          |
| It fills in what a text does not say (a day for a bare month, noon for a missing time, a year) | Only the parts it marks as certain are kept; the year is ours to choose from the reference day                                                                              | The month-only, time and year roll-over tables                     |
| It reads the system clock and time zone when no reference is given                             | It is always given the reference instant and the configured zone                                                                                                            | The tests under a fake clock and a changed `TZ`                    |
| It ships many languages                                                                        | Only the English reader is imported                                                                                                                                         | A test that the module imports the English entry point only        |
| A new version may read differently                                                             | The version is pinned exactly; an upgrade is its own reviewed change                                                                                                        | A test that the pin is exact, and the whole table on every upgrade |
| It is mostly one person's project, and its package has no build provenance                     | Pin and lockfile; nothing else is asked of it                                                                                                                               | Review at each upgrade                                             |

If the library cannot pass the must-never-read table in its strict form, the date reading is written here instead and this section is replaced.

## What is pinned and what is not

Rule 4 lists the forms that must be read. A form that is not listed may or may not be read, and no test requires either. What must never be read as a date is pinned: a hedge or modal word that is also a month or a weekday name ("may appear", "march to", "sat down", "the sun"), a bare number, a time alone, a price, a telephone number, a version number, and a year alone.

## Out of scope

- Languages other than English.
- An end date or a duration.
- Reading an organizer or an event class.
- Deciding which stored event a signal belongs to, scoring, and storing anything.
- Decoding places, the window and the listing flag from configuration: a later item.
