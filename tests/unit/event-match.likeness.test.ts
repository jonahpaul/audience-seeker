// Criteria 1 and 2 of docs/decisions/0019: likeness, row by row for rules 1 to 4, and the
// words a title is compared by (titleWords) and the form an address is compared in
// (comparableUrl). Every row is checked both ways round, since likeness is symmetric; the
// seeded symmetry property is in tests/property/event-match.property.test.ts. Every value is
// invented; hosts are under .example.
import { describe, expect, it } from '@effect/vitest';

import {
  comparableUrl,
  likeness,
  titleWords,
  TITLE_OVERLAP,
  type Likeness,
} from '../../src/domain/event-match.js';
import type { EventFacts } from '../../src/domain/events.js';
import { ADDRESS_LIMIT, facts, FUNCTION_WORDS } from '../support/match-checks.js';

const words = (title: string): string[] => {
  const found: ReadonlySet<string> = titleWords(title);
  return [...found].sort();
};

type Row = readonly [string, Partial<EventFacts>, Partial<EventFacts>, Likeness];

const expectRows = (rows: ReadonlyArray<Row>): void => {
  for (const [name, a, b, expected] of rows) {
    it(name, () => {
      const x = facts(a);
      const y = facts(b);
      expect(likeness(x, y)).toBe(expected);
      expect(likeness(y, x), 'likeness is symmetric').toBe(expected);
    });
  }
};

const TICKETS = 'https://tickets.harborvale.example/festival-talk';
const STREAM = 'https://stream.harborvale.example/live/festival-talk';
const PAGE = 'https://rowing.harborvale.example/events/festival-talk';

// Addresses 0017 could not store as an event's address, or that are not http or https.
const WITH_USER = 'https://guest@tickets.harborvale.example/festival-talk';
const WITH_USER_AND_WORD = 'https://guest:lantern@stream.harborvale.example/festival-talk';
const FTP = 'ftp://files.harborvale.example/festival-talk';
const MAILTO = 'mailto:desk@harborvale.example';
/** An address of exactly n characters, with no trailing slash. */
const addressOf = (n: number): string => {
  const head = 'https://rowing.harborvale.example/';
  return `${head}${'p'.repeat(n - head.length)}`;
};
const LONGEST = addressOf(ADDRESS_LIMIT);
const TOO_LONG = addressOf(ADDRESS_LIMIT + 1);

// Two sets of facts that agree on nothing: unlike titles, other days, other cities. Only an
// address can make them the same.
const HERE: Partial<EventFacts> = {
  title: 'Harbor festival talk',
  date: '2026-12-14',
  city: 'Harborvale',
};
const THERE: Partial<EventFacts> = {
  title: 'Reading circle night',
  date: '2027-01-09',
  city: 'Old Quay',
};

describe('rule 1: the same by a shared address, kind with kind (criterion 1)', () => {
  expectRows([
    [
      'a shared registration address',
      { ...HERE, registrationUrl: TICKETS },
      { ...THERE, registrationUrl: TICKETS },
      'same',
    ],
    [
      'a shared livestream address',
      { ...HERE, livestreamUrl: STREAM },
      { ...THERE, livestreamUrl: STREAM },
      'same',
    ],
    ['a shared event address', { ...HERE, eventUrl: PAGE }, { ...THERE, eventUrl: PAGE }, 'same'],
    [
      'one shared address among others that differ',
      { ...HERE, eventUrl: PAGE, registrationUrl: TICKETS },
      {
        ...THERE,
        eventUrl: 'https://rowing.harborvale.example/events/other-talk',
        registrationUrl: TICKETS,
      },
      'same',
    ],
    [
      'scheme and host in another letter case',
      { ...HERE, registrationUrl: 'HTTPS://Tickets.Harborvale.EXAMPLE/festival-talk' },
      { ...THERE, registrationUrl: TICKETS },
      'same',
    ],
    [
      'a fragment on one side',
      { ...HERE, eventUrl: `${PAGE}#seats` },
      { ...THERE, eventUrl: PAGE },
      'same',
    ],
    [
      'a trailing slash on one side',
      { ...HERE, livestreamUrl: `${STREAM}/` },
      { ...THERE, livestreamUrl: STREAM },
      'same',
    ],
    [
      'a trailing slash before the same query',
      { ...HERE, eventUrl: `${PAGE}/?day=2` },
      { ...THERE, eventUrl: `${PAGE}?day=2` },
      'same',
    ],
    [
      'all the cleaning at once',
      { ...HERE, eventUrl: 'HTTPS://ROWING.harborvale.example/events/festival-talk/?day=2#map' },
      { ...THERE, eventUrl: `${PAGE}?day=2` },
      'same',
    ],
    [
      'a host with no path, with and without the slash',
      { ...HERE, eventUrl: 'https://talk.harborvale.example/' },
      { ...THERE, eventUrl: 'https://talk.harborvale.example' },
      'same',
    ],
    [
      'another query is another address',
      { ...HERE, eventUrl: `${PAGE}?day=1` },
      { ...THERE, eventUrl: `${PAGE}?day=2` },
      'different',
    ],
    [
      'a query on one side only is another address',
      { ...HERE, eventUrl: `${PAGE}?day=1` },
      { ...THERE, eventUrl: PAGE },
      'different',
    ],
    [
      'the path keeps its letter case',
      { ...HERE, eventUrl: 'https://rowing.harborvale.example/events/Festival-Talk' },
      { ...THERE, eventUrl: PAGE },
      'different',
    ],
    [
      'the scheme is part of the address',
      { ...HERE, registrationUrl: 'http://tickets.harborvale.example/festival-talk' },
      { ...THERE, registrationUrl: TICKETS },
      'different',
    ],
    [
      'another host is another address',
      { ...HERE, registrationUrl: 'https://tickets.oldquay.example/festival-talk' },
      { ...THERE, registrationUrl: TICKETS },
      'different',
    ],
    [
      'an event address against a registration address: not kind with kind',
      { ...HERE, eventUrl: TICKETS },
      { ...THERE, registrationUrl: TICKETS },
      'different',
    ],
    [
      'a livestream address against an event address: not kind with kind',
      { ...HERE, livestreamUrl: PAGE },
      { ...THERE, eventUrl: PAGE },
      'different',
    ],
    [
      'an address known on one side only matches nothing',
      { ...HERE, registrationUrl: TICKETS },
      { ...THERE, registrationUrl: null },
      'different',
    ],
    ['no address on either side', { ...HERE }, { ...THERE }, 'different'],
    [
      'equal text that is not an address matches nothing',
      { ...HERE, eventUrl: 'not an address' },
      { ...THERE, eventUrl: 'not an address' },
      'different',
    ],
    [
      'equal addresses with a user name match nothing',
      { ...HERE, registrationUrl: WITH_USER },
      { ...THERE, registrationUrl: WITH_USER },
      'different',
    ],
    [
      'equal addresses with a user name and password match nothing',
      { ...HERE, livestreamUrl: WITH_USER_AND_WORD },
      { ...THERE, livestreamUrl: WITH_USER_AND_WORD },
      'different',
    ],
    [
      'equal addresses longer than an event can store match nothing',
      { ...HERE, eventUrl: TOO_LONG },
      { ...THERE, eventUrl: TOO_LONG },
      'different',
    ],
    [
      'equal ftp addresses match nothing',
      { ...HERE, eventUrl: FTP },
      { ...THERE, eventUrl: FTP },
      'different',
    ],
    [
      'equal mail addresses match nothing',
      { ...HERE, registrationUrl: MAILTO },
      { ...THERE, registrationUrl: MAILTO },
      'different',
    ],
  ]);
});

/** A combining tilde. After q it has no composed form, in NFC or NFKC. */
const TILDE = '̃';

const ALIKE_A = 'Harbor festival talk';
const ALIKE_B = 'The harbor festival: a talk!';
const UNLIKE = 'Reading circle night';

describe('rule 2: the same by day, city and title (criterion 1)', () => {
  expectRows([
    [
      'the same day, the same city, the same title',
      { title: ALIKE_A, date: '2026-12-14', city: 'Harborvale' },
      { title: ALIKE_A, date: '2026-12-14', city: 'Harborvale' },
      'same',
    ],
    [
      'the same day and city, titles alike in other words',
      { title: ALIKE_A, date: '2026-12-14', city: 'Harborvale' },
      { title: ALIKE_B, date: '2026-12-14', city: 'Harborvale' },
      'same',
    ],
    [
      'cities equal without regard to letter case',
      { title: ALIKE_A, date: '2026-12-14', city: 'Harborvale' },
      { title: ALIKE_A, date: '2026-12-14', city: 'HARBORVALE' },
      'same',
    ],
    [
      'the same day and city, with every other value differing',
      {
        title: ALIKE_A,
        date: '2026-12-14',
        startTime: '19:00',
        city: 'Harborvale',
        venue: 'Lantern Hall',
        organizer: 'Harborvale Rowing Club',
      },
      {
        title: ALIKE_B,
        date: '2026-12-14',
        startTime: '11:30',
        city: 'Harborvale',
        venue: 'Boathouse Gallery',
        organizer: 'Old Quay Reading Circle',
      },
      'same',
    ],
    [
      'the same day and city, titles not alike',
      { title: ALIKE_A, date: '2026-12-14', city: 'Harborvale' },
      { title: UNLIKE, date: '2026-12-14', city: 'Harborvale' },
      'different',
    ],
  ]);
});

describe('rule 3: a possible pair, and the contradictions (criterion 1)', () => {
  expectRows([
    [
      'the same day, a city known on one side only',
      { title: ALIKE_A, date: '2026-12-14', city: 'Harborvale' },
      { title: ALIKE_B, date: '2026-12-14', city: null },
      'possible',
    ],
    [
      'the same day, no city on either side',
      { title: ALIKE_A, date: '2026-12-14' },
      { title: ALIKE_B, date: '2026-12-14' },
      'possible',
    ],
    [
      'a day against the month it is in, the same city',
      { title: ALIKE_A, date: '2026-12-14', city: 'Harborvale' },
      { title: ALIKE_B, date: '2026-12', city: 'Harborvale' },
      'possible',
    ],
    [
      'a day against another month: a contradiction',
      { title: ALIKE_A, date: '2026-12-14', city: 'Harborvale' },
      { title: ALIKE_B, date: '2027-01', city: 'Harborvale' },
      'different',
    ],
    [
      'a day against the same month of another year: a contradiction',
      { title: ALIKE_A, date: '2026-12-14' },
      { title: ALIKE_B, date: '2025-12' },
      'different',
    ],
    [
      'two equal months with the same city (the note for the owner)',
      { title: ALIKE_A, date: '2026-12', city: 'Harborvale' },
      { title: ALIKE_B, date: '2026-12', city: 'Harborvale' },
      'possible',
    ],
    [
      'two different months: a contradiction',
      { title: ALIKE_A, date: '2026-12' },
      { title: ALIKE_B, date: '2027-01' },
      'different',
    ],
    [
      'a day against an unknown date, the same city',
      { title: ALIKE_A, date: '2026-12-14', city: 'Harborvale' },
      { title: ALIKE_B, date: null, city: 'Harborvale' },
      'possible',
    ],
    [
      'a month against an unknown date',
      { title: ALIKE_A, date: '2026-12' },
      { title: ALIKE_B, date: null },
      'possible',
    ],
    ['nothing known but alike titles', { title: ALIKE_A }, { title: ALIKE_B }, 'possible'],
    [
      'two different days: a contradiction, with the same city',
      { title: ALIKE_A, date: '2026-12-14', city: 'Harborvale' },
      { title: ALIKE_B, date: '2026-12-15', city: 'Harborvale' },
      'different',
    ],
    [
      'two different days: a contradiction, with no city',
      { title: ALIKE_A, date: '2026-12-14' },
      { title: ALIKE_B, date: '2026-12-15' },
      'different',
    ],
    [
      'two different cities: a contradiction, with no date',
      { title: ALIKE_A, city: 'Harborvale' },
      { title: ALIKE_B, city: 'Old Quay' },
      'different',
    ],
    [
      'two different cities: a contradiction, with the same day',
      { title: ALIKE_A, date: '2026-12-14', city: 'Harborvale' },
      { title: ALIKE_B, date: '2026-12-14', city: 'Old Quay' },
      'different',
    ],
    [
      'two different cities: a contradiction, with the same month',
      { title: ALIKE_A, date: '2026-12', city: 'Harborvale' },
      { title: ALIKE_B, date: '2026-12', city: 'Old Quay' },
      'different',
    ],
    [
      'cities that differ only in letter case do not contradict',
      { title: ALIKE_A, date: '2026-12', city: 'Harborvale' },
      { title: ALIKE_B, date: '2026-12', city: 'harborvale' },
      'possible',
    ],
    [
      'an unknown city contradicts nothing, with a day in the month',
      { title: ALIKE_A, date: '2026-12-14', city: null },
      { title: ALIKE_B, date: '2026-12', city: 'Old Quay' },
      'possible',
    ],
    ['titles not alike, nothing else known', { title: ALIKE_A }, { title: UNLIKE }, 'different'],
    [
      'titles not alike, the same month and city',
      { title: ALIKE_A, date: '2026-12', city: 'Harborvale' },
      { title: UNLIKE, date: '2026-12', city: 'Harborvale' },
      'different',
    ],
  ]);
});

describe('rule 4: titles alike (criterion 1)', () => {
  it('TITLE_OVERLAP is 0.6', () => {
    expect(TITLE_OVERLAP).toBe(0.6);
  });

  // Nothing but the titles is known, so alike titles make a possible pair and others do not.
  expectRows([
    [
      'two shared words of a smaller set of three',
      { title: 'Harbor festival talk' },
      { title: 'Harbor festival parade' },
      'possible',
    ],
    [
      'two shared words of a smaller set of four: below 0.6',
      { title: 'Harbor festival talk evening' },
      { title: 'Harbor festival boat race' },
      'different',
    ],
    [
      'three shared words of a smaller set of five: exactly 0.6',
      { title: 'Harbor festival talk evening quay' },
      { title: 'Harbor festival talk boat race lanterns' },
      'possible',
    ],
    [
      'two shared words of a smaller set of two',
      { title: 'Festival talk' },
      { title: 'Harbor festival talk evening' },
      'possible',
    ],
    [
      'the smaller set is the base: two of three, though two of nine on the other side',
      { title: 'Harbor festival talk' },
      { title: 'Harbor festival boat race regatta lanterns quay night parade' },
      'possible',
    ],
    [
      'one shared word is below the floor, though it is all of the smaller set',
      { title: 'Harbor' },
      { title: 'Harbor festival talk' },
      'different',
    ],
    [
      'two equal titles of one word are below the floor',
      { title: 'Regatta' },
      { title: 'The regatta' },
      'different',
    ],
    [
      'one shared word of two each is below the floor',
      { title: 'Harbor talk' },
      { title: 'Harbor walk' },
      'different',
    ],
    [
      'function words do not count toward the shared words',
      { title: 'Talk on the harbor' },
      { title: 'The talk of the town' },
      'different',
    ],
    [
      'function words do not count toward the set either',
      { title: 'The talk of the harbor' },
      { title: 'A talk at a harbor, with the club and by the pier for the town' },
      'possible',
    ],
    [
      'letter case and punctuation do not separate words',
      { title: 'HARBOR-FESTIVAL: TALK' },
      { title: 'harbor festival talk' },
      'possible',
    ],
    [
      'titles made only of function words are never alike',
      { title: 'The and of' },
      { title: 'The and of' },
      'different',
    ],
    ['an empty title is never alike', { title: '' }, { title: '' }, 'different'],
    [
      // q with a combining tilde has no composed form. Split at the mark, the first title
      // would be "barq" and the function word "a", and the titles alike.
      'a combining mark is part of its word, so one shared word is below the floor',
      { title: `Barq${TILDE}a talk` },
      { title: 'Barq talk' },
      'different',
    ],
    [
      'a word with a combining mark is shared when both titles have it',
      { title: `Barq${TILDE}a talk` },
      { title: `The barq${TILDE}a talk` },
      'possible',
    ],
  ]);
});

describe('titleWords (criterion 2)', () => {
  it('puts the title in lower case', () => {
    expect(words('Harbor Festival TALK')).toEqual(['festival', 'harbor', 'talk']);
  });

  it('keeps a combining mark in its word, with or without a composed form', () => {
    expect(words(`Barq${TILDE}a talk`)).toEqual([`barq${TILDE}a`, 'talk']);
    expect(words(`Night of the X${TILDE}${TILDE}`)).toEqual(['night', `x${TILDE}${TILDE}`]);
    // An e and a combining acute have a composed form: one word, composed.
    expect(words('Café talk')).toEqual(['café', 'talk']);
  });

  it('drops a run made only of combining marks: a word needs a letter or a digit', () => {
    expect(words(TILDE)).toEqual([]);
    expect(words(`Talk ${TILDE}${TILDE} night`)).toEqual(['night', 'talk']);
    expect(words(`Talk -${TILDE}- 2${TILDE}`)).toEqual([`2${TILDE}`, 'talk']);
  });

  it('drops exactly the listed function words', () => {
    expect(FUNCTION_WORDS).toHaveLength(13);
    for (const word of FUNCTION_WORDS) expect(words(word), word).toEqual([]);
    expect(words(FUNCTION_WORDS.join(' '))).toEqual([]);
  });

  it('keeps near words that are not on the list', () => {
    expect(words('into onto upon as or but about via')).toEqual([
      'about',
      'as',
      'but',
      'into',
      'onto',
      'or',
      'upon',
      'via',
    ]);
  });

  it('splits at anything that is not a letter, a combining mark or a digit', () => {
    expect(words('Harbor-festival: talk! (2026) quay_walk / 2nd...night')).toEqual([
      '2026',
      '2nd',
      'festival',
      'harbor',
      'night',
      'quay',
      'talk',
      'walk',
    ]);
  });

  it('splits at white space of every kind', () => {
    expect(words('Harbor\tfestival\nTalk quay　walk')).toEqual([
      'festival',
      'harbor',
      'quay',
      'talk',
      'walk',
    ]);
  });

  it('keeps letters with accents as letters, in one composed form', () => {
    const composed = 'Café talk at the Ünion hall';
    const decomposed = 'Café talk at the Ünion hall';
    expect(words(composed)).toEqual(['café', 'hall', 'talk', 'ünion']);
    expect(words(decomposed)).toEqual(words(composed));
  });

  it('puts compatibility characters in their plain form', () => {
    // A ligature, full-width letters and a superscript digit.
    expect(words('ﬁreside talk')).toEqual(['fireside', 'talk']);
    expect(words('Ｈａｒｂｏｒ talk')).toEqual(['harbor', 'talk']);
    expect(words('Room ²')).toEqual(['2', 'room']);
  });

  it('drops each of the function words, in any letter case', () => {
    for (const word of FUNCTION_WORDS) {
      expect(words(`${word} harbor talk`), word).toEqual(['harbor', 'talk']);
      expect(words(`Harbor ${word.toUpperCase()} talk`), word).toEqual(['harbor', 'talk']);
    }
  });

  it('keeps words that only begin like a function word', () => {
    expect(words('Theater talk onward')).toEqual(['onward', 'talk', 'theater']);
  });

  it('gives each word once', () => {
    expect(words('Talk, talk, TALK and harbor talk')).toEqual(['harbor', 'talk']);
  });

  it('gives no words for a title made only of function words', () => {
    expect(words('The and of')).toEqual([]);
    expect(words('A, an; AND at by for from in of on the to with!')).toEqual([]);
    expect(words('')).toEqual([]);
    expect(words(' -- ')).toEqual([]);
  });
});

describe('comparableUrl (criterion 1, rule 1)', () => {
  it('gives null for an unknown address and for text that is not an address', () => {
    expect(comparableUrl(null)).toBeNull();
    expect(comparableUrl('not an address')).toBeNull();
    expect(comparableUrl('')).toBeNull();
  });

  it('gives null for any scheme other than http and https', () => {
    expect(comparableUrl(FTP)).toBeNull();
    expect(comparableUrl(MAILTO)).toBeNull();
    expect(comparableUrl('file:///srv/harborvale/festival-talk')).toBeNull();
  });

  it('gives null for an address 0017 could not store: user information', () => {
    expect(comparableUrl(WITH_USER)).toBeNull();
    expect(comparableUrl(WITH_USER_AND_WORD)).toBeNull();
  });

  it('gives null for an address longer than 2000 characters, and a form at 2000', () => {
    expect(LONGEST).toHaveLength(2000);
    expect(TOO_LONG).toHaveLength(2001);
    expect(typeof comparableUrl(LONGEST)).toBe('string');
    expect(comparableUrl(TOO_LONG)).toBeNull();
  });

  it('gives a form for an http or https address', () => {
    expect(typeof comparableUrl(PAGE)).toBe('string');
    expect(typeof comparableUrl('http://tickets.harborvale.example/a')).toBe('string');
  });

  const EQUAL: ReadonlyArray<readonly [string, string]> = [
    ['HTTPS://ROWING.HARBORVALE.EXAMPLE/events/festival-talk', PAGE],
    [`${PAGE}#seats`, PAGE],
    [`${PAGE}/`, PAGE],
    [`${PAGE}/?day=2#map`, `${PAGE}?day=2`],
    ['https://talk.harborvale.example/', 'https://talk.harborvale.example'],
  ];
  for (const [x, y] of EQUAL) {
    it(`gives one form for ${x} and ${y}`, () => {
      expect(comparableUrl(x)).not.toBeNull();
      expect(comparableUrl(x)).toBe(comparableUrl(y));
    });
  }

  const DIFFERENT: ReadonlyArray<readonly [string, string]> = [
    [`${PAGE}?day=1`, `${PAGE}?day=2`],
    [`${PAGE}?day=1`, PAGE],
    ['https://rowing.harborvale.example/events/Festival-Talk', PAGE],
    ['http://rowing.harborvale.example/events/festival-talk', PAGE],
    ['https://rowing.oldquay.example/events/festival-talk', PAGE],
  ];
  for (const [x, y] of DIFFERENT) {
    it(`gives different forms for ${x} and ${y}`, () => {
      expect(comparableUrl(x)).not.toBeNull();
      expect(comparableUrl(y)).not.toBeNull();
      expect(comparableUrl(x)).not.toBe(comparableUrl(y));
    });
  }
});
