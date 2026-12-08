// Criteria 1, 2, 3 and 8 of docs/decisions/0018: which dates are read (rule 4), which is
// chosen (rule 5, C10), where a date counts (rules 1 to 3), and the day a reader in the
// configured zone would mean around midnight and a daylight-saving change. Rule 14 (C13): no
// clock, environment or network. "What is pinned and what is not": every form that must
// never be read as a date has its own test; no test requires an unlisted form to be read or
// to be ignored.
//
// Every expected date is worked out by hand from the fixed context in
// tests/support/signal-checks.ts: the run is Monday 7 December 2026, 12:00 in Los Angeles,
// with a window of 120 days (last day inside 2027-04-06). Weekdays used: 2 December 2026 is a
// Wednesday, 7 December a Monday, 10 December a Thursday. Every name is invented.
import { afterEach, describe, expect, it, vi } from '@effect/vitest';

import {
  addDays,
  CONTEXT,
  dateOf,
  dayIn,
  entry,
  LISTING,
  NEUTRAL_SENTENCE,
  NEUTRAL_TITLE,
  PUBLISHED_DEC_2,
  PUBLISHED_DEC_7,
  read,
  RUN_NOW,
  signalOf,
  type SignalContext,
} from '../support/signal-checks.js';

/** An entry whose date is in its title, next to a word for an occasion. */
const inTitle = (phrase: string, publishedAt: string | null = null) =>
  entry({ title: `Harbor gala ${phrase}`, text: NEUTRAL_SENTENCE, publishedAt });

/** An entry whose date is in a sentence of its text that holds a word for an occasion. */
const inText = (phrase: string, publishedAt: string | null = null) =>
  entry({
    title: NEUTRAL_TITLE,
    text: `Ilse Varrow will speak at the gala ${phrase}. ${NEUTRAL_SENTENCE}`,
    publishedAt,
  });

/** An entry with this text and nothing dated in its title. */
const withText = (text: string, publishedAt: string | null = null) =>
  entry({ title: NEUTRAL_TITLE, text, publishedAt });

const at = (iso: string): number => Date.parse(iso);

const WIDE: SignalContext = { ...CONTEXT, windowDays: 730 };

describe('the fixed context itself', () => {
  it('has the run day, window end and weekdays the expectations are written from', () => {
    // A check of the hand-written constants, not of the reader.
    expect(dayIn(RUN_NOW, 'America/Los_Angeles')).toBe('2026-12-07');
    expect(addDays('2026-12-07', 120)).toBe('2027-04-06');
    expect(addDays('2026-12-07', 730)).toBe('2028-12-06');
    expect(addDays('2026-12-07', 25)).toBe('2027-01-01');
    expect(new Date(Date.UTC(2026, 11, 7)).getUTCDay()).toBe(1);
    expect(new Date(Date.UTC(2026, 11, 2)).getUTCDay()).toBe(3);
    expect(dayIn(at(PUBLISHED_DEC_2), 'America/Los_Angeles')).toBe('2026-12-02');
    expect(dayIn(at(PUBLISHED_DEC_7), 'America/Los_Angeles')).toBe('2026-12-07');
  });
});

// Rows: [the date as written, after a preposition where one belongs; the date it means].
const ABSOLUTE: ReadonlyArray<readonly [string, string]> = [
  ['on December 14, 2026', '2026-12-14'],
  ['on Dec. 14', '2026-12-14'],
  ['on 14 December 2026', '2026-12-14'],
  ['on 12/14/2026', '2026-12-14'],
  ['on 2026-12-14', '2026-12-14'],
  ['on December 14th', '2026-12-14'],
  ['on December 21st', '2026-12-21'],
  ['on December 22nd', '2026-12-22'],
  ['on February 3rd', '2027-02-03'],
  ['on Monday, December 14', '2026-12-14'],
  // The weekday is not checked against the calendar: 14 December 2026 is a Monday.
  ['on Saturday, December 14', '2026-12-14'],
  ['on December 14-16', '2026-12-14'],
  // Without a year: the first such day on or after the reference day, here in 2027.
  ['on January 9', '2027-01-09'],
  ['on Jan. 9', '2027-01-09'],
  ['on 9 January 2027', '2027-01-09'],
  ['on January 9, 2027', '2027-01-09'],
  // Numeric dates are read month first.
  ['on 01/02/2027', '2027-01-02'],
  // A month without a day.
  ['in January', '2027-01'],
  ['this January', '2027-01'],
  ['in January 2027', '2027-01'],
  ['in February', '2027-02'],
];

const PLACINGS = [
  ['title', inTitle],
  ['text', inText],
] as const;

describe('each kind of date of rule 4 (criterion 1)', () => {
  for (const [phrase, expected] of ABSOLUTE) {
    for (const [where, build] of PLACINGS) {
      it(`reads "${phrase}" in the ${where}, reference day from the publication instant`, () => {
        expect(dateOf(build(phrase, PUBLISHED_DEC_2))).toBe(expected);
      });
      it(`reads "${phrase}" in the ${where}, reference day from the run's instant`, () => {
        expect(dateOf(build(phrase, null))).toBe(expected);
      });
    }
  }

  it('gives a month without a day as YYYY-MM, with no time and no zone', () => {
    const { facts } = signalOf(inText('in January', PUBLISHED_DEC_2));
    expect([facts.date, facts.startTime, facts.timeZone]).toEqual(['2027-01', null, null]);
  });

  // Published Monday 7 December 2026, 08:00 in Los Angeles. "today" is not read (added after
  // the review); its rows are in the section for that.
  const RELATIVE: ReadonlyArray<readonly [string, string]> = [
    ['tonight', '2026-12-07'],
    ['tomorrow', '2026-12-08'],
    ['this Thursday', '2026-12-10'],
  ];
  for (const [phrase, expected] of RELATIVE) {
    it(`reads "${phrase}" in the title and in the text from the publication instant`, () => {
      expect(dateOf(inTitle(phrase, PUBLISHED_DEC_7))).toBe(expected);
      expect(dateOf(inText(phrase, PUBLISHED_DEC_7))).toBe(expected);
    });
  }

  it('reads "next Thursday" as a Thursday after the publication day', () => {
    // The note does not say whether "next Thursday" on a Monday is the 10th or the 17th.
    const thursdays = ['2026-12-10', '2026-12-17'];
    expect(thursdays).toContain(dateOf(inTitle('next Thursday', PUBLISHED_DEC_7)));
    expect(thursdays).toContain(dateOf(inText('next Thursday', PUBLISHED_DEC_7)));
  });

  for (const phrase of ['tonight', 'tomorrow', 'this Thursday', 'next Thursday']) {
    it(`does not read "${phrase}" when the publication instant is unknown`, () => {
      expect(read(inTitle(phrase, null))).toBeNull();
      expect(read(inText(phrase, null))).toBeNull();
      expect(read(withText(`The gala is ${phrase}.`), LISTING)).toBeNull();
    });
  }

  it('reads a relative day from the publication day, not from the run’s day', () => {
    // Published Wednesday 2 December: "tomorrow" is 3 December, before the run's day.
    expect(read(inText('tomorrow', PUBLISHED_DEC_2))).toBeNull();
    expect(dateOf(inText('tomorrow', PUBLISHED_DEC_7))).toBe('2026-12-08');
  });
});

describe('the reference day (criterion 1, rule 4)', () => {
  it('is the publication day when it is known, even after the run’s day', () => {
    // Published Wednesday 9 December in Los Angeles; the run's day is 7 December.
    const published = '2026-12-09T18:00:00.000Z';
    expect(dateOf(inText('on December 8', published), WIDE)).toBe('2027-12-08');
    expect(dateOf(inText('on December 8', null), WIDE)).toBe('2026-12-08');
  });

  it('is the run’s day when the publication instant is unknown', () => {
    // From 2 December, "December 6" is 2026-12-06, before the run's day: no signal.
    // From the run's day, 7 December, it is the next 6 December.
    expect(read(inText('on December 6', PUBLISHED_DEC_2), WIDE)).toBeNull();
    expect(dateOf(inText('on December 6', null), WIDE)).toBe('2027-12-06');
  });

  it('counts a date equal to the reference day as on or after it', () => {
    expect(dateOf(inText('on December 7', PUBLISHED_DEC_7), WIDE)).toBe('2026-12-07');
    expect(dateOf(inText('on December 7', null), WIDE)).toBe('2026-12-07');
  });

  it('treats a publication instant it cannot read as unknown', () => {
    for (const publishedAt of ['', 'not a date', 'yesterday']) {
      expect(dateOf(inText('on December 6', publishedAt), WIDE)).toBe('2027-12-06');
      expect(read(inText('tomorrow', publishedAt), WIDE)).toBeNull();
    }
  });
});

describe('which date is chosen (criterion 2, rule 5, C10)', () => {
  it('gives no signal for a date before the reference day', () => {
    expect(read(inText('on December 1, 2026', PUBLISHED_DEC_2))).toBeNull();
    expect(dateOf(inText('on December 9, 2026', PUBLISHED_DEC_2))).toBe('2026-12-09');
  });

  it('gives no signal for a date after the publication day but before the run’s day', () => {
    // An entry of 20 November about an occasion on 1 December, read on 7 December.
    const published = '2026-11-20T18:00:00.000Z';
    expect(read(inText('on December 1', published))).toBeNull();
    expect(read(inText('on December 1, 2026', published))).toBeNull();
    expect(read(inText('tomorrow', published))).toBeNull();
    expect(dateOf(inText('on December 9', published))).toBe('2026-12-09');
  });

  it('gives no signal for a date after the run’s day but before the reference day', () => {
    // Published 9 December; 8 December 2026 is after the run's day.
    const published = '2026-12-09T18:00:00.000Z';
    expect(read(inText('on December 8, 2026', published))).toBeNull();
  });

  it('keeps the last day inside the window and drops the first day outside it', () => {
    expect(dateOf(inText('on April 6, 2027'))).toBe('2027-04-06');
    expect(dateOf(inText('on April 6'))).toBe('2027-04-06');
    expect(read(inText('on April 7, 2027'))).toBeNull();
    expect(read(inText('on April 7'))).toBeNull();
  });

  it('counts the window from the run’s day, not the publication day', () => {
    expect(dateOf(inText('on April 6, 2027', PUBLISHED_DEC_2))).toBe('2027-04-06');
    expect(read(inText('on April 7, 2027', PUBLISHED_DEC_2))).toBeNull();
  });

  it('applies a window of one day and one of 730 days, across a leap day', () => {
    const one: SignalContext = { ...CONTEXT, windowDays: 1 };
    expect(dateOf(inText('on December 8, 2026'), one)).toBe('2026-12-08');
    expect(read(inText('on December 9, 2026'), one)).toBeNull();
    expect(dateOf(inText('tonight', PUBLISHED_DEC_7), one)).toBe('2026-12-07');
    // 7 December 2026 + 730 days is 6 December 2028: 2028 has a 29 February.
    expect(dateOf(inText('on December 6, 2028'), WIDE)).toBe('2028-12-06');
    expect(read(inText('on December 7, 2028'), WIDE)).toBeNull();
  });

  it('keeps the month that holds the run’s day', () => {
    // Its last day is not before the run's day or the reference day.
    expect(dateOf(inText('in December 2026'))).toBe('2026-12');
    expect(dateOf(inText('in December 2026', PUBLISHED_DEC_2))).toBe('2026-12');
    expect(dateOf(inText('in December 2026', PUBLISHED_DEC_7))).toBe('2026-12');
  });

  it('keeps the month that holds the reference day only when it also reaches the run’s day', () => {
    // Published 20 November: November 2026 holds the reference day, and ends before the run.
    expect(read(inText('in November 2026', '2026-11-20T18:00:00.000Z'))).toBeNull();
  });

  it('keeps a month whose first day is the window’s last day, and drops the next one', () => {
    // 7 December 2026 + 25 days is 1 January 2027.
    const toJanuary: SignalContext = { ...CONTEXT, windowDays: 25 };
    expect(dateOf(inText('in January 2027'), toJanuary)).toBe('2027-01');
    expect(dateOf(inText('in January'), toJanuary)).toBe('2027-01');
    expect(read(inText('in February 2027'), toJanuary)).toBeNull();
    // With 24 days the last day is 31 December, and January lies wholly beyond.
    const toDecember: SignalContext = { ...CONTEXT, windowDays: 24 };
    expect(read(inText('in January 2027'), toDecember)).toBeNull();
  });

  it('keeps a month wholly inside the window and drops one wholly outside or past', () => {
    expect(dateOf(inText('in March'))).toBe('2027-03');
    expect(read(inText('in June'))).toBeNull();
    expect(read(inText('in June 2027'))).toBeNull();
    expect(read(inText('in November 2026', PUBLISHED_DEC_2))).toBeNull();
  });

  it('chooses the earliest of several dates in one sentence', () => {
    const text =
      'Ilse Varrow will speak at the gala on January 9, 2027 and at the reception on December 20.';
    expect(dateOf(withText(text))).toBe('2026-12-20');
  });

  it('chooses the earliest across sentences and across the title and the text', () => {
    const sentences = 'The gala is on January 9. The reception is on December 20.';
    expect(dateOf(withText(sentences))).toBe('2026-12-20');
    const title = 'Harbor gala on January 9';
    const split = entry({ title, text: 'The reception is on December 20.' });
    expect(dateOf(split)).toBe('2026-12-20');
  });

  it('chooses the earliest of the dates left after past and distant ones are dropped', () => {
    const text =
      'The dinner was on December 1, 2026. The gala is on December 20, 2026. ' +
      'The summit is on June 1, 2027.';
    expect(dateOf(withText(text))).toBe('2026-12-20');
  });

  it('keeps the day when a day and its own month both appear, in either order', () => {
    const monthFirst = 'The gala is in January. Ilse Varrow will speak at the gala on January 9.';
    expect(dateOf(withText(monthFirst))).toBe('2027-01-09');
    const dayFirst = 'Ilse Varrow will speak at the gala on January 20. The gala is in January.';
    expect(dateOf(withText(dayFirst))).toBe('2027-01-20');
    const oneSentence = 'The forum in January opens with a keynote on January 20.';
    expect(dateOf(withText(oneSentence))).toBe('2027-01-20');
  });

  it('chooses an earlier month over a later day, and an earlier day over a later month', () => {
    const monthFirst = 'The summit is in January. The gala is on February 3.';
    expect(dateOf(withText(monthFirst))).toBe('2027-01');
    const dayFirst = 'The gala is on December 20. The summit is in February.';
    expect(dateOf(withText(dayFirst))).toBe('2026-12-20');
  });

  it('chooses the earlier of two different months', () => {
    const text = 'The forum is in February. The summit is in January.';
    expect(dateOf(withText(text))).toBe('2027-01');
  });

  it('rolls a date without a year over to the next year (December says January 5)', () => {
    expect(dateOf(inText('on January 5', PUBLISHED_DEC_2))).toBe('2027-01-05');
    expect(dateOf(inTitle('on January 5', PUBLISHED_DEC_2))).toBe('2027-01-05');
    // Published 5 December: "December 3" is the next 3 December, a year later.
    const published = '2026-12-05T18:00:00.000Z';
    expect(dateOf(inText('on December 3', published), WIDE)).toBe('2027-12-03');
    expect(read(inText('on December 3', published))).toBeNull();
  });

  it('rolls a month without a year over to the next year', () => {
    expect(dateOf(inText('in November', PUBLISHED_DEC_2), WIDE)).toBe('2027-11');
    expect(read(inText('in November', PUBLISHED_DEC_2))).toBeNull();
  });
});

describe('where a date counts (criterion 3, rules 1 to 3)', () => {
  // No word for an occasion: the note's list is open ("such as"), so these sentences use
  // words no reasonable list would hold.
  const PLAIN = 'The ferry timetable changes on December 14, 2026.';
  const WITH_OCCASION = 'The ferry timetable changes with a ceremony on December 14, 2026.';
  const ELSEWHERE = 'Ilse Varrow will speak at the gala.';

  it('ignores a date in a sentence without a word for an occasion on an ordinary source', () => {
    expect(read(withText(PLAIN))).toBeNull();
    expect(read(withText(`${ELSEWHERE} ${PLAIN}`))).toBeNull();
    expect(read(withText(`${PLAIN} ${ELSEWHERE}`))).toBeNull();
  });

  it('reads the same sentence on a listing of occasions', () => {
    expect(dateOf(withText(PLAIN), LISTING)).toBe('2026-12-14');
    expect(dateOf(withText(`${ELSEWHERE} ${PLAIN}`), LISTING)).toBe('2026-12-14');
  });

  it('reads the date when the sentence holds a word for an occasion, on either source', () => {
    expect(dateOf(withText(WITH_OCCASION))).toBe('2026-12-14');
    expect(dateOf(withText(WITH_OCCASION), LISTING)).toBe('2026-12-14');
  });

  it('reads a date in the title when the entry holds a word for an occasion', () => {
    const title = 'Ferry timetable, December 14';
    const item = entry({ title, text: 'Ilse Varrow will speak at the ceremony.' });
    expect(dateOf(item)).toBe('2026-12-14');
    expect(dateOf(entry({ title: 'Ferry gala, December 14' }))).toBe('2026-12-14');
  });

  it('gives no signal for a dated entry with no word for an occasion, except on a listing', () => {
    const item = entry({ title: 'Ferry timetable, December 14' });
    expect(read(item)).toBeNull();
    expect(dateOf(item, LISTING)).toBe('2026-12-14');
  });

  it('gives no signal for an entry with no date at all, on either source', () => {
    const item = entry({ title: 'Harbor gala', text: ELSEWHERE });
    expect(read(item)).toBeNull();
    expect(read(item, LISTING)).toBeNull();
  });

  const NOUNS = [
    'ceremony',
    'induction',
    'reception',
    'luncheon',
    'dinner',
    'gala',
    'rally',
    'town hall',
    'summit',
    'conference',
    'forum',
    'panel',
    'keynote',
    'lecture',
    'commencement',
    'signing',
    'book tour',
    'livestream',
    'taping',
    'premiere',
    'fundraiser',
    'parade',
    'memorial',
    'dedication',
    'unveiling',
  ];
  for (const noun of NOUNS) {
    it(`counts "${noun}" as a word for an occasion`, () => {
      expect(dateOf(withText(`There is a ${noun} on December 14, 2026.`))).toBe('2026-12-14');
    });
  }

  const PHRASES = [
    'will speak',
    'will host',
    'will join',
    'will attend',
    'will deliver',
    'will headline',
    'will appear',
    'will induct',
    'to speak',
    'to host',
    'to headline',
    'in conversation with',
    'special guest',
  ];
  for (const phrase of PHRASES) {
    it(`counts "${phrase}" as saying someone will take part`, () => {
      const text = `Ilse Varrow ${phrase} the club on December 14, 2026.`;
      expect(dateOf(withText(text))).toBe('2026-12-14');
    });
  }

  it('matches words for an occasion without regard to letter case', () => {
    for (const text of [
      'There is a GALA on December 14, 2026.',
      'There is a Town Hall on December 14, 2026.',
      'Ilse Varrow Will Speak on December 14, 2026.',
    ]) {
      expect(dateOf(withText(text))).toBe('2026-12-14');
    }
  });

  it('matches words for an occasion as whole words only', () => {
    expect(read(withText('The galaxy chart changes on December 14, 2026.'))).toBeNull();
    expect(read(withText('The dinnerware sale changes on December 14, 2026.'))).toBeNull();
  });
});

describe('what must never be read as a date (what is pinned)', () => {
  // Wednesday 10 February 2027, 12:00 in Los Angeles, a window of 730 days, published the same
  // morning: a misread May, March, Saturday, Sunday, 14th or 12/14 would lie inside the window.
  const NEVER: SignalContext = { ...CONTEXT, now: Date.UTC(2027, 1, 10, 20), windowDays: 730 };
  const NEVER_LISTING: SignalContext = { ...NEVER, entriesAreEvents: true };
  const PUBLISHED = '2027-02-10T18:00:00.000Z';
  const ordinary = (text: string) => withText(text, PUBLISHED);

  it('reads a listed date in this context, so a null below is not a dead context', () => {
    const item = ordinary('Ilse Varrow will speak at the gala on February 20.');
    expect(dateOf(item, NEVER)).toBe('2027-02-20');
    expect(dateOf(ordinary('Seats on February 20.'), NEVER_LISTING)).toBe('2027-02-20');
    expect(dateOf(ordinary('The gala is in May.'), NEVER)).toBe('2027-05');
  });

  // Rows: [what it is, a sentence with a word for an occasion, a sentence for a listing].
  const TRAPS: ReadonlyArray<readonly [string, string, string]> = [
    ['"may appear"', 'Ilse Varrow may appear at the gala.', 'Ilse Varrow may appear.'],
    ['"may attend"', 'Ilse Varrow may attend the gala.', 'Ilse Varrow may attend.'],
    ['"march to"', 'The parade will march to the hall.', 'The band will march to the hall.'],
    ['"sat down"', 'Ilse Varrow sat down with the panel.', 'Ilse Varrow sat down.'],
    ['"the sun"', 'The rally ends under the sun.', 'Seats face the sun.'],
    ['a bare number', 'The panel drew 14 guests.', 'Seats: 14.'],
    ['a time alone (pm)', 'The gala starts at 7 pm.', 'Doors open at 7 pm.'],
    ['a time alone (p.m.)', 'The gala starts at 6:30 p.m. sharp.', 'Open at 6:30 p.m. sharp.'],
    ['a time alone (24 hours)', 'The gala starts at 18:00.', 'Doors open at 18:00.'],
    ['a time alone (noon)', 'The gala starts at noon.', 'Doors open at noon.'],
    ['a price', 'Seats at the gala cost $12.14 each.', 'Seats cost $12.14 each.'],
    ['a round price', 'Seats at the gala cost $25.', 'Seats cost $25.'],
    ['a telephone number', 'Call 555-212-1214 about the gala.', 'Call 555-212-1214.'],
    ['a version number', 'The keynote covers version 3.12.14.', 'Version 3.12.14 ships.'],
    ['a year alone', 'The 2027 gala returns.', 'Season 2027.'],
  ];
  for (const [name, withOccasion, bare] of TRAPS) {
    it(`does not read ${name} as a date`, () => {
      expect(read(ordinary(withOccasion), NEVER)).toBeNull();
      expect(read(ordinary(bare), NEVER_LISTING)).toBeNull();
      const titled = entry({ title: bare, text: NEUTRAL_SENTENCE, publishedAt: PUBLISHED });
      expect(read(titled, NEVER_LISTING)).toBeNull();
    });
  }

  it('does not let "may appear" move a chosen date', () => {
    const item = ordinary('Ilse Varrow may appear at the gala on February 20.');
    expect(dateOf(item, NEVER)).toBe('2027-02-20');
  });
});

describe('dates narrowed after the review (added after the review)', () => {
  // Published on the run's day with a window of 730 days, so that a misread July 24, January 2,
  // December 14, November 3, March or May would lie inside the window.
  const REVIEW: SignalContext = { ...CONTEXT, windowDays: 730 };
  const at7 = (text: string) => withText(text, PUBLISHED_DEC_7);
  // Wednesday 10 February 2027, where "this December" can only mean December 2027.
  const FEBRUARY: SignalContext = { ...WIDE, now: Date.UTC(2027, 1, 10, 20) };
  const atFeb = (text: string) => withText(text, '2027-02-10T18:00:00.000Z');

  const NOT_NUMERIC_DATES: ReadonlyArray<readonly [string, string]> = [
    ['24/7', 'The gala help desk runs 24/7.'],
    ['1/2', 'The gala fills 1/2 of the seats.'],
    ['12/14 without a year', 'The gala is on 12/14.'],
    ['12.14.2026', 'The gala is on 12.14.2026.'],
    ['version 12.14.26', 'The keynote shows version 12.14.26 of the app.'],
    ['version 11.3.27', 'The keynote shows version 11.3.27 of the app.'],
    ['13/14/2026, a month above 12', 'The gala is on 13/14/2026.'],
  ];
  for (const [name, text] of NOT_NUMERIC_DATES) {
    it(`does not read ${name} as a date`, () => {
      expect(read(at7(text), REVIEW)).toBeNull();
    });
  }

  it('still reads a numeric date with a four-digit year, slashed month first or ISO', () => {
    expect(dateOf(at7('The gala is on 12/14/2026.'), REVIEW)).toBe('2026-12-14');
    expect(dateOf(at7('The gala is on 2026-12-14.'), REVIEW)).toBe('2026-12-14');
  });

  it('reads a month name only when it starts with a capital letter', () => {
    expect(read(at7('The parade will march 3 miles.'), REVIEW)).toBeNull();
    expect(read(at7('At the gala they may 14 times sing.'), REVIEW)).toBeNull();
    expect(dateOf(at7('The gala is on DECEMBER 14.'), REVIEW)).toBe('2026-12-14');
    expect(dateOf(at7('The gala is on December 14.'), REVIEW)).toBe('2026-12-14');
  });

  it('reads May and March without a day only after "in" or before a year', () => {
    expect(dateOf(at7('The gala is in May.'), REVIEW)).toBe('2027-05');
    expect(dateOf(at7('The gala returns May 2027.'), REVIEW)).toBe('2027-05');
    expect(dateOf(at7('The gala is in March.'), REVIEW)).toBe('2027-03');
  });

  const NOT_MONTHS: ReadonlyArray<readonly [string, string]> = [
    ['text', 'The gala returns this May.'],
    ['text', 'This May the gala returns.'],
    ['text', 'The gala returns this March.'],
    ['title', 'THE GALA THIS MAY BE POSTPONED'],
    ['title', 'Gala This May Draw Crowds'],
  ];
  for (const [where, words] of NOT_MONTHS) {
    it(`does not read "${words}" in the ${where} as a month`, () => {
      const titled = entry({ title: words, publishedAt: PUBLISHED_DEC_7 });
      expect(read(where === 'title' ? titled : at7(words), REVIEW)).toBeNull();
    });
  }

  it('reads "this" with another month', () => {
    expect(dateOf(atFeb('The gala returns this December.'), FEBRUARY)).toBe('2027-12');
    expect(dateOf(at7('The gala returns this January.'), REVIEW)).toBe('2027-01');
  });

  it('does not read "today" as a date', () => {
    const text = 'Organizers announced today that the gala will be on December 14.';
    expect(dateOf(at7(text), REVIEW)).toBe('2026-12-14');
    for (const only of ['The gala is today.', 'Today the gala opens.']) {
      expect(read(at7(only), REVIEW)).toBeNull();
      expect(read(at7(only), { ...REVIEW, entriesAreEvents: true })).toBeNull();
    }
    const paper = entry({ title: 'Harbor Today covers the gala', publishedAt: PUBLISHED_DEC_7 });
    expect(read(paper, REVIEW)).toBeNull();
  });

  it('lets a written date win over a relative one, even an earlier one', () => {
    const text = 'Tickets for the December 14 gala go on sale tomorrow.';
    expect(dateOf(at7(text), REVIEW)).toBe('2026-12-14');
    const month = 'The gala is tomorrow, and the summit is in January.';
    expect(dateOf(at7(month), REVIEW)).toBe('2027-01');
    expect(dateOf(at7('The gala is tomorrow.'), REVIEW)).toBe('2026-12-08');
  });
});

describe('a short year (added after the second review)', () => {
  // A window of 730 days, so that a misread 14 December 2026 or 2027 would lie inside it.
  const REVIEW: SignalContext = { ...CONTEXT, windowDays: 730 };
  const at7 = (text: string) => withText(text, PUBLISHED_DEC_7);

  for (const text of ["The gala is on Dec. 14, '27.", 'The gala is on December 14, 27.']) {
    it(`gives no signal for "${text}"`, () => {
      expect(read(at7(text), REVIEW)).toBeNull();
    });
  }

  it('still reads a four-digit year', () => {
    expect(dateOf(at7('The gala is on December 14, 2027.'), REVIEW)).toBe('2027-12-14');
  });
});

describe('midnight and daylight saving in the configured zone (criterion 8)', () => {
  describe('a western zone (Los Angeles, UTC-8 in December)', () => {
    // 05:30 UTC on 8 December is 21:30 on 7 December in Los Angeles.
    const context: SignalContext = { ...CONTEXT, now: at('2026-12-08T06:00:00.000Z') };
    const published = '2026-12-08T05:30:00.000Z';

    it('reads a late-evening entry as the previous day there', () => {
      expect(dateOf(inText('tomorrow', published), context)).toBe('2026-12-08');
      expect(dateOf(inText('tonight', published), context)).toBe('2026-12-07');
    });

    it('takes the run’s day in the zone when the publication instant is unknown', () => {
      const wide: SignalContext = { ...context, windowDays: 730 };
      expect(dateOf(inText('on December 7', null), wide)).toBe('2026-12-07');
    });

    it('reads New Year’s Eve evening as 31 December', () => {
      // 06:00 UTC on 1 January 2027 is 22:00 on 31 December in Los Angeles.
      const eve: SignalContext = { ...CONTEXT, now: at('2027-01-01T06:10:00.000Z') };
      const late = '2027-01-01T06:00:00.000Z';
      expect(dateOf(inText('on December 31', late), eve)).toBe('2026-12-31');
      expect(dateOf(inText('tomorrow', late), eve)).toBe('2027-01-01');
    });

    it('starts the day at local midnight exactly', () => {
      // 08:00 UTC on 8 December is 00:00 on 8 December in Los Angeles.
      const after: SignalContext = { ...CONTEXT, now: at('2026-12-08T09:00:00.000Z') };
      expect(dateOf(inText('tomorrow', '2026-12-08T08:00:00.000Z'), after)).toBe('2026-12-09');
      expect(dateOf(inText('tomorrow', '2026-12-08T07:59:59.999Z'), after)).toBe('2026-12-08');
    });
  });

  describe('an eastern zone (Tokyo, UTC+9)', () => {
    // 16:00 UTC on 7 December is 01:00 on 8 December in Tokyo.
    const context: SignalContext = {
      ...CONTEXT,
      timeZone: 'Asia/Tokyo',
      now: at('2026-12-07T16:30:00.000Z'),
    };
    const published = '2026-12-07T16:00:00.000Z';

    it('reads an entry published late in the UTC evening as the next day there', () => {
      expect(dateOf(inText('tomorrow', published), context)).toBe('2026-12-09');
      expect(dateOf(inText('tonight', published), context)).toBe('2026-12-08');
    });

    it('reads a date without a year from that day, for the publication and for the run', () => {
      const wide: SignalContext = { ...context, windowDays: 730 };
      expect(dateOf(inText('on December 7', published), wide)).toBe('2027-12-07');
      expect(dateOf(inText('on December 7', null), wide)).toBe('2027-12-07');
      expect(dateOf(inText('on December 8', null), wide)).toBe('2026-12-08');
    });
  });

  describe('around a daylight-saving change (New York)', () => {
    const NEW_YORK: SignalContext = { ...CONTEXT, timeZone: 'America/New_York' };

    it('uses the offset in force at the publication instant, before clocks go back', () => {
      // 04:30 UTC on 31 October 2026 is 00:30 EDT on 31 October (it would be 23:30 on the
      // 30th at the winter offset). The run is on 1 November, after the change.
      const context: SignalContext = { ...NEW_YORK, now: at('2026-11-01T12:00:00.000Z') };
      const published = '2026-10-31T04:30:00.000Z';
      expect(dateOf(inText('tomorrow', published), context)).toBe('2026-11-01');
    });

    it('uses the offset in force at the run’s instant, on the night clocks go back', () => {
      // 04:30 UTC on 1 November 2026 is 00:30 EDT on 1 November: the run's day is 1 November.
      const now = at('2026-11-01T04:30:00.000Z');
      const context: SignalContext = { ...NEW_YORK, now, windowDays: 730 };
      expect(dateOf(inText('on October 31', null), context)).toBe('2027-10-31');
      expect(dateOf(inText('on November 1', null), context)).toBe('2026-11-01');
    });

    it('uses the offset in force after clocks go forward', () => {
      // 04:30 UTC on 15 March 2027 is 00:30 EDT on 15 March (23:30 on the 14th at EST).
      const context: SignalContext = { ...NEW_YORK, now: at('2027-03-15T05:00:00.000Z') };
      const published = '2027-03-15T04:30:00.000Z';
      expect(dateOf(inText('tomorrow', published), context)).toBe('2027-03-16');
      expect(dateOf(inText('tonight', published), context)).toBe('2027-03-15');
    });
  });
});

describe('deterministic, with no clock, environment or network (rule 14, C13)', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  const lateEvening: SignalContext = { ...CONTEXT, now: at('2026-12-08T06:00:00.000Z') };

  /** Several readings on fixed inputs, as one text. */
  const scenario = (): string =>
    JSON.stringify([
      read(inText('tomorrow', PUBLISHED_DEC_7)),
      read(inText('on January 9', PUBLISHED_DEC_2)),
      read(inText('on December 8', null)),
      read(inText('in January at 7 pm', null)),
      read(inText('on December 14, 2026 at 7 pm in Harborvale', null)),
      read(inText('on April 7, 2027', null)),
      read(inText('tonight', '2026-12-08T05:30:00.000Z'), lateEvening),
    ]);

  it('gives the same answers under a fake clock set far away and a changed environment', () => {
    const real = scenario();
    vi.useFakeTimers({ now: new Date('2099-06-30T23:59:59.000Z') });
    const far = scenario();
    vi.setSystemTime(new Date('1971-01-01T00:00:00.000Z'));
    vi.stubEnv('TZ', 'Pacific/Kiritimati');
    vi.stubEnv('CIVIC_DRY_RUN', '1');
    vi.stubGlobal('fetch', () => {
      throw new Error('the reader must not use the network');
    });
    const near = scenario();
    expect(far).toBe(real);
    expect(near).toBe(real);
  });

  it('dates its answers from the context under a fake clock, not from the clock', () => {
    vi.useFakeTimers({ now: new Date('2099-06-30T23:59:59.000Z') });
    vi.stubEnv('TZ', 'Etc/GMT-14');
    expect(dateOf(inText('tomorrow', PUBLISHED_DEC_7))).toBe('2026-12-08');
    expect(dateOf(inText('on December 8', null))).toBe('2026-12-08');
    expect(dateOf(inText('on January 9', null))).toBe('2027-01-09');
  });

  it('gives equal answers for equal inputs, and does not change its inputs', () => {
    // read() freezes both inputs; a reader that wrote to them would throw.
    const item = inText('on December 14, 2026 at 7 pm in Harborvale', PUBLISHED_DEC_2);
    expect(read(item)).toEqual(read({ ...item }));
    expect(read(item)).not.toBeNull();
  });
});
