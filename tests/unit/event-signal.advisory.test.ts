// Criteria 1 to 7 and 9 of docs/decisions/0024 (the wording of advisories), an amendment to
// the event-signal reader of docs/decisions/0018, with the rules "Added after the review".
// Contracts C02 and C10. Criterion 8 is the existing event-signal tests passing unchanged.
//
// The context is the fixed one of tests/support/signal-checks.ts: the run is Monday
// 7 December 2026, 12:00 in Los Angeles, with a window of 120 days (last day inside
// 2027-04-06), an ordinary source (not first party, not a listing). Every expected date is
// written out by hand. Every person, place and organization is invented.
//
// Each sentence below is built so that the word under test is its only word for an occasion:
// none holds a word of 0018's list (rule 2) or another new word of 0024's rule 1, so that a
// pair of rows (the word gives a signal; the same sentence with a neutral word gives none)
// shows the word itself is what counts.
import { describe, expect, it } from '@effect/vitest';

import {
  addDays,
  CONTEXT,
  dateOf,
  dayIn,
  entry,
  PUBLISHED_DEC_2,
  PUBLISHED_DEC_7,
  read,
  RUN_NOW,
  signalOf,
  type SignalContext,
} from '../support/signal-checks.js';

const at = (iso: string): number => Date.parse(iso);

/** An entry with this text under a neutral title, as most news entries are. */
const withText = (text: string, publishedAt: string | null = null) => entry({ text, publishedAt });

/** An advisory: the whole entry is its title, and the text is empty, as such feeds give it. */
const advisory = (title: string, publishedAt: string | null = PUBLISHED_DEC_7) =>
  entry({ title, text: '', publishedAt });

/** A title with no date and no word for an occasion, in 0018's list or 0024's. */
const NEUTRAL_REST = 'Ferry board reviews the harbor budget';

/** The rest of a title whose only word for an occasion is the new phrase "to announce". */
const ANNOUNCE = 'Mara Quillon to announce the harbor plan';

const WIDE: SignalContext = { ...CONTEXT, windowDays: 730 };

/** The date of an advisory with this title and no publication instant. */
const titled = (title: string): string | null => dateOf(advisory(title, null));

describe('the fixed context itself', () => {
  it('has the days the expectations are written from', () => {
    // A check of the hand-written constants, not of the reader.
    expect(dayIn(RUN_NOW, 'America/Los_Angeles')).toBe('2026-12-07');
    expect(dayIn(at(PUBLISHED_DEC_7), 'America/Los_Angeles')).toBe('2026-12-07');
    expect(dayIn(at(PUBLISHED_DEC_2), 'America/Los_Angeles')).toBe('2026-12-02');
    expect(dayIn(at('2026-12-08T07:30:00.000Z'), 'America/Los_Angeles')).toBe('2026-12-07');
    expect(dayIn(at('2026-12-08T07:45:00.000Z'), 'America/Los_Angeles')).toBe('2026-12-07');
    expect(dayIn(at('2026-12-08T08:30:00.000Z'), 'America/Los_Angeles')).toBe('2026-12-08');
    expect(dayIn(at('2026-12-08T09:00:00.000Z'), 'America/Los_Angeles')).toBe('2026-12-08');
    expect(dayIn(at('2026-12-07T14:30:00.000Z'), 'Asia/Tokyo')).toBe('2026-12-07');
    expect(dayIn(at('2026-12-07T14:45:00.000Z'), 'Asia/Tokyo')).toBe('2026-12-07');
    expect(dayIn(at('2026-12-07T15:30:00.000Z'), 'Asia/Tokyo')).toBe('2026-12-08');
    expect(dayIn(at('2026-12-07T16:00:00.000Z'), 'Asia/Tokyo')).toBe('2026-12-08');
    expect(addDays('2026-02-10', 300)).toBe('2026-12-07');
    expect(dayIn(at('2026-02-10T18:00:00.000Z'), 'America/Los_Angeles')).toBe('2026-02-10');
    expect(addDays('2026-12-07', 120)).toBe('2027-04-06');
  });
});

describe('more words for an occasion, in a title only (criterion 1, rule 1)', () => {
  // Nouns. Rows: the noun, and the date the same sentence gives as text under a neutral title.
  // "press conference" and "news conference" hold 0018's "conference", which still counts in
  // text; "media briefing" holds only the new "briefing", which does not.
  const NOUN = (noun: string) => `The ferry board set the ${noun} on December 14, 2026`;
  const NEUTRAL_NOUN = 'fare table';
  const NOUNS: ReadonlyArray<readonly [string, string | null]> = [
    ['announcement', null],
    ['press conference', '2026-12-14'],
    ['news conference', '2026-12-14'],
    ['media briefing', null],
    ['briefing', null],
    ['media availability', null],
  ];
  for (const [noun, asText] of NOUNS) {
    it(`counts "${noun}" in a title`, () => {
      expect(dateOf(advisory(NOUN(noun), null))).toBe('2026-12-14');
    });
    it(`gives no signal when "${noun}" is replaced by a neutral noun in the title`, () => {
      expect(read(advisory(NOUN(NEUTRAL_NOUN), null))).toBeNull();
    });
    it(`reads "${noun}" in text as ${asText ?? 'no signal'}`, () => {
      expect(dateOf(withText(`${NOUN(noun)}.`))).toBe(asText);
    });
  }

  // Phrases. Rows: [the lead, the verb, what follows it]. The neutral row keeps "to" or "will"
  // and replaces only the verb. As text, every phrase gives no signal.
  const PHRASE = (lead: string, verb: string, rest: string) =>
    `Mara Quillon ${lead} ${verb} ${rest} on December 14, 2026`;
  const NEUTRAL_VERB = 'review';
  const PHRASES: ReadonlyArray<readonly [string, string, string]> = [
    ['to', 'announce', 'the harbor plan'],
    ['to', 'sign', 'the harbor plan'],
    ['to', 'deliver', 'the harbor plan'],
    ['to', 'discuss', 'the harbor plan'],
    ['to', 'hold', 'a session on the harbor plan'],
    ['to', 'join', 'the ferry board'],
    ['to', 'attend', 'the ferry board meeting'],
    ['to', 'appear', 'before the ferry board'],
    ['to', 'visit', 'the ferry yard'],
    ['to', 'tour', 'the ferry yard'],
    ['will', 'announce', 'the harbor plan'],
    ['will', 'sign', 'the harbor plan'],
    ['will', 'discuss', 'the harbor plan'],
    ['will', 'hold', 'a session on the harbor plan'],
    ['will', 'visit', 'the ferry yard'],
    ['will', 'tour', 'the ferry yard'],
  ];
  for (const [lead, verb, rest] of PHRASES) {
    it(`counts "${lead} ${verb}" in a title`, () => {
      expect(dateOf(advisory(PHRASE(lead, verb, rest), null))).toBe('2026-12-14');
    });
    it(`gives no signal when "${lead} ${verb}" is replaced by "${lead} ${NEUTRAL_VERB}"`, () => {
      expect(read(advisory(PHRASE(lead, NEUTRAL_VERB, rest), null))).toBeNull();
    });
    it(`gives no signal for "${lead} ${verb}" in text under a neutral title`, () => {
      expect(read(withText(`${PHRASE(lead, verb, rest)}.`))).toBeNull();
    });
  }

  it('still counts a word of 0018’s own list in text', () => {
    const text = 'The ferry board set the gala on December 14, 2026.';
    expect(dateOf(withText(text))).toBe('2026-12-14');
  });

  it('matches the new words without regard to letter case', () => {
    expect(titled(PHRASE('TO', 'ANNOUNCE', 'the harbor plan'))).toBe('2026-12-14');
    expect(titled(PHRASE('Will', 'Tour', 'the ferry yard'))).toBe('2026-12-14');
    expect(titled(NOUN('Media Availability'))).toBe('2026-12-14');
  });

  it('matches the new words as whole words only', () => {
    expect(read(advisory(NOUN('debriefing'), null))).toBeNull();
    expect(read(advisory(PHRASE('to', 'signal', 'the harbor plan'), null))).toBeNull();
  });

  // The three sentences the note quotes, as text under a neutral title, with names changed.
  const EVERYDAY = [
    'Residents have until January 31 to sign up for coverage.',
    'Residents are encouraged to visit the website before the December 31 deadline.',
    'The announcement builds on the program, which takes effect January 1.',
  ];
  for (const sentence of EVERYDAY) {
    it(`gives no signal for the everyday text "${sentence}"`, () => {
      expect(read(withText(sentence))).toBeNull();
      expect(read(withText(sentence, PUBLISHED_DEC_7))).toBeNull();
    });
  }

  it('gives the date ahead of a titled new word even when it is not the occasion’s', () => {
    // Left as it is (added after the review): the same limit as 0018's own words.
    const title = 'Mara Quillon to sign bill before January 1 deadline';
    expect(dateOf(advisory(title, PUBLISHED_DEC_7))).toBe('2027-01-01');
  });
});

describe('a phrasal verb is not the verb (added after the review)', () => {
  // Titles with a date ahead, where the phrasal verb is the only candidate word.
  const PHRASAL = [
    'Mara Quillon to sign up volunteers on December 14, 2026',
    'Mara Quillon to sign on with the ferry board on December 14, 2026',
    'Mara Quillon to sign off on the harbor plan on December 14, 2026',
    'Mara Quillon to hold off on the harbor plan until December 14, 2026',
    'Mara Quillon to hold on to the harbor plan until December 14, 2026',
    'Mara Quillon to hold out for the harbor plan until December 14, 2026',
    'Mara Quillon to hold up the harbor plan until December 14, 2026',
    'Mara Quillon to appear to back the harbor plan on December 14, 2026',
    'Mara Quillon to deliver on the harbor plan by December 14, 2026',
    'Mara Quillon will sign up volunteers on December 14, 2026',
    'Mara Quillon will hold off on the harbor plan until December 14, 2026',
  ];
  for (const title of PHRASAL) {
    it(`gives no signal for "${title}"`, () => {
      expect(read(advisory(title, null))).toBeNull();
    });
  }

  it('still counts the verb followed by another word', () => {
    expect(titled('Mara Quillon to sign the bill on December 14, 2026')).toBe('2026-12-14');
    expect(titled('Mara Quillon to hold a session until December 14, 2026')).toBe('2026-12-14');
  });
});

describe('reported speech is still not an occasion (criterion 2, rule 2)', () => {
  // Rows: [the present or past form, what follows it]. A title with a date ahead.
  const FORMS: ReadonlyArray<readonly [string, string]> = [
    ['announces', 'the harbor plan'],
    ['announced', 'the harbor plan'],
    ['signs', 'the harbor plan'],
    ['signed', 'the harbor plan'],
    ['delivers', 'the harbor plan'],
    ['discussed', 'the harbor plan'],
    ['holds', 'a session on the harbor plan'],
    ['visited', 'the ferry yard'],
  ];
  for (const [form, rest] of FORMS) {
    it(`gives no signal for "${form}" with a date ahead in the title`, () => {
      expect(titled(`Mara Quillon ${form} ${rest} on December 14, 2026`)).toBeNull();
    });
  }

  it('gives no signal for a title that reports something done', () => {
    expect(read(advisory('Mara Quillon announces appointments on December 14'))).toBeNull();
  });
});

describe('a day label at the start of a title (criterion 3, rule 3)', () => {
  // Rows: [name, zone, the run's instant, the publication instant, the day TOMORROW: gives,
  // the day TONIGHT: and TODAY: give]. Each publication lies just before or just after local
  // midnight. In the "before" rows of Los Angeles and the "after" rows of Tokyo the UTC day
  // differs from the local one. In the last two rows the run is on the next local day: a
  // reader that counted from the run's instant would give the 9th and the 8th.
  type Midnight = readonly [string, string, string, string, string, string | null];
  const MIDNIGHTS: ReadonlyArray<Midnight> = [
    [
      'before midnight in Los Angeles',
      'America/Los_Angeles',
      '2026-12-08T07:45:00.000Z',
      '2026-12-08T07:30:00.000Z',
      '2026-12-08',
      '2026-12-07',
    ],
    [
      'after midnight in Los Angeles',
      'America/Los_Angeles',
      '2026-12-08T09:00:00.000Z',
      '2026-12-08T08:30:00.000Z',
      '2026-12-09',
      '2026-12-08',
    ],
    [
      'before midnight in Tokyo',
      'Asia/Tokyo',
      '2026-12-07T14:45:00.000Z',
      '2026-12-07T14:30:00.000Z',
      '2026-12-08',
      '2026-12-07',
    ],
    [
      'after midnight in Tokyo',
      'Asia/Tokyo',
      '2026-12-07T16:00:00.000Z',
      '2026-12-07T15:30:00.000Z',
      '2026-12-09',
      '2026-12-08',
    ],
    // Published 23:30 on the 7th, run at 01:00 on the 8th: the 7th is past by then.
    [
      'published before and run after midnight in Los Angeles',
      'America/Los_Angeles',
      '2026-12-08T09:00:00.000Z',
      '2026-12-08T07:30:00.000Z',
      '2026-12-08',
      null,
    ],
    [
      'published before and run after midnight in Tokyo',
      'Asia/Tokyo',
      '2026-12-07T16:00:00.000Z',
      '2026-12-07T14:30:00.000Z',
      '2026-12-08',
      null,
    ],
  ];
  for (const [name, timeZone, now, published, tomorrow, sameDay] of MIDNIGHTS) {
    it(`counts the label's day from the publication in the configured zone, ${name}`, () => {
      const context: SignalContext = { ...CONTEXT, timeZone, now: at(now) };
      expect(dateOf(advisory(`TOMORROW: ${NEUTRAL_REST}`, published), context)).toBe(tomorrow);
      expect(dateOf(advisory(`TONIGHT: ${NEUTRAL_REST}`, published), context)).toBe(sameDay);
      expect(dateOf(advisory(`TODAY: ${NEUTRAL_REST}`, published), context)).toBe(sameDay);
    });
  }

  for (const label of ['TOMORROW:', 'TONIGHT:', 'TODAY:']) {
    it(`gives no signal from "${label}" when the publication instant is unknown`, () => {
      expect(read(advisory(`${label} ${NEUTRAL_REST}`, null))).toBeNull();
      expect(read(advisory(`${label} ${NEUTRAL_REST}`, 'not a date'))).toBeNull();
      // With a word for an occasion, there is still no day.
      expect(read(advisory(`${label} ${ANNOUNCE}`, null))).toBeNull();
    });
  }

  // Published Monday 7 December 2026, 08:00 in Los Angeles.
  const LABEL_DAYS: ReadonlyArray<readonly [string, string]> = [
    ['TOMORROW:', '2026-12-08'],
    ['TONIGHT:', '2026-12-07'],
    ['TODAY:', '2026-12-07'],
  ];
  for (const [label, day] of LABEL_DAYS) {
    it(`reads no time and no place from "${label}" (rule 5)`, () => {
      const { facts } = signalOf(advisory(`${label} ${NEUTRAL_REST}`));
      const got = [facts.date, facts.startTime, facts.timeZone, facts.city, facts.venue];
      expect(got).toEqual([day, null, null, null, null]);
    });
  }

  it('reads a label after spaces at the start of the title, as cleaning drops them', () => {
    expect(dateOf(advisory(`   TOMORROW: ${NEUTRAL_REST}`))).toBe('2026-12-08');
  });
});

describe('the label’s limits (criterion 4, rule 3)', () => {
  // Each row says what 0018's own rules give for the title as ordinary text. Published Monday
  // 7 December 2026, 08:00 in Los Angeles.
  const LIMITS: ReadonlyArray<readonly [string, string, string | null]> = [
    // Lower case: "tomorrow" is a relative day under 0018, but the title has no word for an
    // occasion.
    ['lower case, no occasion word', `tomorrow: ${NEUTRAL_REST}`, null],
    // "today" is never read in running text (0018, added after the review).
    ['lower-case today, occasion word', `today: ${ANNOUNCE}`, null],
    ['title-case Tonight, no occasion word', `Tonight: ${NEUTRAL_REST}`, null],
    // A relative day in the title, and a word for an occasion in the title: 0018 reads it.
    ['lower-case tomorrow, occasion word', `tomorrow: ${ANNOUNCE}`, '2026-12-08'],
    ['no colon, no occasion word', `TOMORROW ${NEUTRAL_REST}`, null],
    ['no colon, TODAY, occasion word', `TODAY ${ANNOUNCE}`, null],
    ['not at the start, no occasion word', 'Ferry board, TOMORROW: budget review', null],
    ['not at the start, TODAY, occasion word', `Update TODAY: ${ANNOUNCE}`, null],
    ['THIS WEEK, no occasion word', `THIS WEEK: ${NEUTRAL_REST}`, null],
    ['NEXT WEEK, no occasion word', `NEXT WEEK: ${NEUTRAL_REST}`, null],
    // "this week" names no day; the word for an occasion has no date to go with.
    ['THIS WEEK, occasion word', `THIS WEEK: ${ANNOUNCE}`, null],
    ['NEXT WEEK, occasion word', `NEXT WEEK: ${ANNOUNCE}`, null],
    // The other words still give a signal: a written date and a word for an occasion.
    ['THIS WEEK, new word and date', `THIS WEEK: ${ANNOUNCE} on December 14`, '2026-12-14'],
    ['NEXT WEEK, old word and date', 'NEXT WEEK: Ferry gala on December 14', '2026-12-14'],
  ];
  for (const [name, title, expected] of LIMITS) {
    it(`reads the title as ordinary text: ${name}`, () => {
      expect(dateOf(advisory(title))).toBe(expected);
    });
  }
});

describe('the label is the entry’s day (criterion 5, added after the review)', () => {
  // Published Monday 7 December 2026, 08:00 in Los Angeles: TOMORROW: is the 8th, TODAY: and
  // TONIGHT: the 7th. Every other date or relative day in the entry is not read.
  const BESIDE: ReadonlyArray<readonly [string, string, string]> = [
    ['a later day and a new word', `TOMORROW: ${ANNOUNCE} on December 14`, '2026-12-08'],
    ['a later day and an old word', 'TOMORROW: Ferry gala on December 14', '2026-12-08'],
    [
      'a later day, no other word',
      'TOMORROW: Ferry board reviews budget on December 14',
      '2026-12-08',
    ],
    ['a later month', 'TODAY: Ferry gala in January', '2026-12-07'],
    // A misread March 3 would be 2027-03-03, inside the window.
    [
      'a past day named in the title',
      'TODAY: Mara Quillon signs law named for a teacher killed on March 3',
      '2026-12-07',
    ],
    [
      'a later day of something else',
      'TODAY: Mara Quillon signs budget; refunds start January 15',
      '2026-12-07',
    ],
    // "tonight" would be the 7th, earlier than the label's day.
    [
      'an earlier relative day',
      'TOMORROW: Mara Quillon to tour areas hit by a storm expected tonight',
      '2026-12-08',
    ],
    ['"today" in the title', 'TOMORROW: Mara Quillon to sign bill passed today', '2026-12-08'],
    ['a past written day', 'TOMORROW: Ferry gala recap of December 1, 2026', '2026-12-08'],
    // 1 June 2027 is beyond the window's last day, 6 April 2027.
    ['a day beyond the window', 'TOMORROW: Ferry gala on June 1, 2027', '2026-12-08'],
  ];
  for (const [name, title, expected] of BESIDE) {
    it(`gives the label's day beside ${name}`, () => {
      expect(dateOf(advisory(title))).toBe(expected);
    });
  }

  it('gives the label’s day when the text holds a gala and a later written date', () => {
    const item = entry({
      title: `TOMORROW: ${NEUTRAL_REST}`,
      text: 'Mara Quillon will speak at the gala on December 14, 2026.',
      publishedAt: PUBLISHED_DEC_7,
    });
    expect(dateOf(item)).toBe('2026-12-08');
  });

  it('gives the label’s day when the text holds a gala and another relative day', () => {
    const item = entry({
      title: `TOMORROW: ${NEUTRAL_REST}`,
      text: 'Mara Quillon will speak at the gala tonight.',
      publishedAt: PUBLISHED_DEC_7,
    });
    expect(dateOf(item)).toBe('2026-12-08');
  });
});

describe('an old advisory is no signal (criterion 6, rule 4)', () => {
  it('gives no signal for an advisory published 300 days before the run', () => {
    // 10:00 on 10 February 2026 in Los Angeles, 300 days before the run's day.
    const published = '2026-02-10T18:00:00.000Z';
    for (const title of [
      `TOMORROW: ${NEUTRAL_REST}`,
      `TONIGHT: ${NEUTRAL_REST}`,
      `TODAY: ${NEUTRAL_REST}`,
      'TOMORROW: Mara Quillon to make major announcement on a new program',
      // The label wins, so a later written date does not save it.
      'TOMORROW: Ferry gala on December 14',
    ]) {
      expect(read(advisory(title, published))).toBeNull();
      expect(read(advisory(title, published), WIDE)).toBeNull();
    }
  });
});

describe('the five advisories of the note (criterion 7)', () => {
  // A first-party source; each entry is a title with no text, published 7 December 2026.
  const FIRST_PARTY: SignalContext = { ...CONTEXT, firstParty: true };
  const ADVISORIES: ReadonlyArray<readonly [string, string | null]> = [
    ['TOMORROW: Mara Quillon to make major announcement on a new program', '2026-12-08'],
    ['TOMORROW: Mara Quillon and Mayor Tobin Strell to announce new funding', '2026-12-08'],
    ['TOMORROW: Mara Quillon signs legislation on a new industry', '2026-12-08'],
    // "next week" names no day.
    ['Mara Quillon to deliver the annual address next week', null],
    // "THIS WEEK" names no day.
    ['THIS WEEK: Finance director Odile Brask to hold media briefing on the budget', null],
  ];
  for (const [title, expected] of ADVISORIES) {
    it(`reads "${title}" as ${expected ?? 'no signal'}`, () => {
      const signal = read(advisory(title), FIRST_PARTY);
      expect(signal?.facts.date ?? null).toBe(expected);
      if (signal !== null) {
        const { startTime, timeZone, city, venue } = signal.facts;
        expect([startTime, timeZone, city, venue]).toEqual([null, null, null, null]);
      }
    });
  }
});

describe('the new words in wording that reports the past (criterion 9)', () => {
  // Each sentence names a past day; in a title, where the new words count, it still gives
  // nothing, and so does the same sentence as text.
  const PAST = [
    'Ferry fares rose after the announcement on December 1, 2026',
    'Ferry fares rose on December 1, 2026, following the briefing',
    'Mara Quillon spoke after the press conference on December 3, 2026',
    'The ferry board met after the media availability on December 3, 2026',
  ];
  for (const sentence of PAST) {
    it(`gives no signal for "${sentence}"`, () => {
      expect(read(advisory(sentence, null))).toBeNull();
      expect(read(advisory(sentence, PUBLISHED_DEC_2))).toBeNull();
      expect(read(advisory(sentence, PUBLISHED_DEC_7))).toBeNull();
      expect(read(withText(`${sentence}.`, PUBLISHED_DEC_7))).toBeNull();
    });
  }
});
