# 0024: The wording of advisories

An amendment to 0018 (reading an event signal), found by the first trial of events over real configuration on 2026-12-08. Contracts C02 and C10. It changes the reader only.

## Why

The trial made no event. For the entries then in the feeds that was the right answer: none announced a dated occasion ahead. But a probe with texts in the shapes the sources use showed one shape that is never read, and it is the most direct kind of announcement there is: an advisory whose whole text is its title.

```
TOMORROW: Office holder to make major announcement on a new program
TOMORROW: Office holder and the mayor to announce new funding
TOMORROW: Office holder signs legislation on a new industry
Office holder to deliver the annual address next week
THIS WEEK: Finance director to hold media briefing on the budget
```

Such a feed gives no body. The day is in the label at the start, and the words for the occasion are an infinitive ("to announce", "to hold") or a noun ("announcement", "briefing") that 0018's list does not have. Rule 1 of 0018 then finds no word for an occasion and gives no signal.

## Rules

These add to 0018 and change nothing else in it. Every narrowing in 0018's three "Added after…" sections still holds.

1. **More words for an occasion.** Rule 2's list gains the nouns "announcement", "press conference", "news conference", "media briefing", "briefing" and "media availability", and the phrases "to announce", "to sign", "to deliver", "to discuss", "to hold", "to join", "to attend", "to appear", "to visit", "to tour", "will announce", "will sign", "will discuss", "will hold", "will visit" and "will tour". They are matched as whole words without regard to letter case, as the rest of the list is. They count in a title only (see "Added after the review").
2. **Reported speech is still not an occasion.** "announces", "announced", "signs", "signed" and the other present and past forms are not in the list: "Office holder announces appointments" reports something done.
3. **A day label at the start of a title.** When a title begins with `TOMORROW:`, `TONIGHT:` or `TODAY:`, in capitals and followed by a colon, the label gives the day, counted from the entry's publication instant in the configured zone, and the entry needs no other word for an occasion: the label says that something is scheduled. The label is read only when the publication instant is known.
   - `TODAY:` as a label is read, although "today" in running text is not (0018, "Added after the review"): as a label it names the day of the occasion.
   - The label wins over everything else in the entry: no written date and no other relative day is read from an entry whose title has a label (see "Added after the review").
   - Other labels, such as `THIS WEEK:` and `NEXT WEEK:`, give no day. The entry may still give a signal by its other words.
   - A label that is not at the very start, or is not in capitals, or has no colon, is ordinary text.
4. **An old advisory is no signal.** 0018's rule 5 is unchanged: a day before the run's day is ignored, so an advisory read months later gives nothing.
5. **Nothing else is read from the label.** No time, no place.

## Acceptance criteria

1. Each new noun and phrase of rule 1, in a title with a date ahead, gives a signal on an ordinary source; the same title with the word taken out gives none, and so does the same sentence as text under a title with no word for an occasion.
2. The present and past forms of rule 2 give none.
3. The label: `TOMORROW:`, `TONIGHT:` and `TODAY:` with a known publication instant give the day after, the same day and the same day, in the configured zone, across a midnight in that zone; with no publication instant they give no signal; a title with the label and no word of rule 2's list gives a signal.
4. The label's limits: lower case, no colon, not at the start, `THIS WEEK:`, `NEXT WEEK:`.
5. A written date or another relative day beside the label, in the title or in the text, does not change the day the label gives.
6. An advisory published long before the run gives no signal.
7. The five titles above, with invented names, on a first-party source with no text: the first three give the day after publication; the fourth and fifth give no signal ("next week" and "THIS WEEK" name no day).
8. Every existing test of 0018 passes unchanged, the must-never-read table included.
9. The new words in running text that reports the past ("after the announcement on" a past date) give no signal.

## Settled while the tests were written

- **A label and a written date, with no other word for an occasion.** The label still says that something is scheduled, so the entry needs no other word. Which day it gives was settled first one way and then the other: see "Added after the review".
- **Two-word entries that hold an older word.** "press conference" and "news conference" hold "conference", and "media briefing" holds "briefing"; they are listed for the reader of the list and add nothing a test can show.
- **A label in lower case** is ordinary text: "tomorrow" in a title is then a relative day under 0018 and needs a word for an occasion.
- **Not settled here:** "TOMORROW" in capitals with no colon. It is whatever 0018 makes of the word.

## Added after the review

The review found that the first version could state a day that the entry does not give, on a first-party source, where a plain wording scores as confirmed. Three rules change.

- **The label is the entry's day, and nothing else is.** When the title has a day label, the day is the label's. No written date and no other relative day is read from that entry, in the title or in the text. "TODAY: Office holder signs law named for a teacher killed on March 3" is the day of publication, not March 3 of next year; "TODAY: Office holder signs budget; refunds start January 15" is the day of publication; "TOMORROW: Office holder to tour areas hit by a storm expected tonight" is the day after. This replaces the earlier choice that a written date wins. An advisory that says "TOMORROW" and means another day does not exist.
- **The new words count in a title only.** Rule 1's nouns and phrases are the wording of headlines. In running text they are everyday words: "Residents have until January 31 to sign up for coverage", "are encouraged to visit the website before the December 31 deadline", "The announcement builds on the program, which takes effect January 1". A text sentence still needs a word from 0018's own list.
- **A phrasal verb is not the verb.** "to sign up", "to sign on", "to sign off", "to hold off", "to hold on", "to hold out", "to hold up", "to appear to" and "to deliver on" do not count, in a title either, and neither do their "will" forms.
- **A time or a place** is read from a labelled title only as 0018 already reads one beside a relative day; the label adds nothing and takes nothing away.
- **The very start** means the start of the title after 0018's cleaning, which drops surrounding spaces and invisible characters.

Settled with the fix:

- **A label with no publication instant** is ordinary text: 0018's rules read the title as they read any title.
- **A particle is taken as written.** "to sign on December 14" and "to hold on December 14" give no signal, because "sign on" and "hold on" are skipped. A headline that says what is signed or held ("to sign bill on December 14") is read.
- **The text under a labelled title gives nothing**, a notice of cancellation included. These feeds give no text.

Left as it is: a title without a label that holds a new word and a date ahead that is not the occasion's ("Office holder to sign bill before January 1 deadline") gives that date. 0018 has the same limit for its own words.

## Note for the owner

- The new phrases make more leads from news headlines, for example "expected to announce his plans in January". Such an entry is hedged, so it scores low and shows under Leads.
- A title that says only "next week" still gives no date. The entry stays evidence, and the dashboard's mention list shows it.

## Out of scope

- Reading a time or a place from an advisory's body: these feeds give none.
- Languages other than English.
