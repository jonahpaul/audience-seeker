// Seeded properties for docs/decisions/0018, criterion 9 (C02, C10, C13), with rule 14.
// Seed and run count come from tests/support/pbt.ts. The hand-worked tables these pair with
// are in tests/unit/event-signal.*.test.ts.
//
// Entries are assembled from fragments: every listed kind of date phrase (with impossible
// days among them), words for an occasion, times with and without zone abbreviations,
// configured and unconfigured places, the phrases of rules 8 to 11, the forms that must
// never be read as a date, filler, and addresses. Days just inside and just outside the
// window are planted often, so an off-by-one at either edge is met. The oracle does not read
// dates itself: it checks only the invariants the criterion names, using the platform's zone
// data to find the run's day. Every name is invented; hosts are under .example.
import { describe, expect, it } from '@effect/vitest';
import fc from 'fast-check';

import type { FeedItem } from '../../src/domain/records.js';
import { pbtParams, pbtSeed } from '../support/pbt.js';
import {
  addDays,
  dayIn,
  expectStorable,
  firstDayOfMonth,
  isRealDay,
  isRealMonth,
  isZoneName,
  lastDayOfMonth,
  read,
  type EventSignal,
  type Place,
  type SignalContext,
} from '../support/signal-checks.js';

// ---------------------------------------------------------------------------------------
// Fragments.

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];
const SHORT_MONTHS = [
  'Jan.',
  'Feb.',
  'Mar.',
  'Apr.',
  'May',
  'Jun.',
  'Jul.',
  'Aug.',
  'Sept.',
  'Oct.',
  'Nov.',
  'Dec.',
];
const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

const pick = <T>(values: ReadonlyArray<T>, index: number): T => {
  const value = values[index];
  if (value === undefined) throw new Error('index out of range');
  return value;
};

const month = fc.integer({ min: 0, max: 11 }).map((m) => pick(MONTHS, m));
const shortMonth = fc.integer({ min: 0, max: 11 }).map((m) => pick(SHORT_MONTHS, m));
const weekday = fc.integer({ min: 0, max: 6 }).map((w) => pick(WEEKDAYS, w));
// Days up to 31 in every month, so impossible days such as 30 February are common.
const day = fc.integer({ min: 1, max: 31 });
const monthNumber = fc.integer({ min: 1, max: 12 });
const year = fc.integer({ min: 2025, max: 2030 });
const two = (n: number): string => String(n).padStart(2, '0');
const ordinal = fc.constantFrom('st', 'nd', 'rd', 'th');

const datePhrase: fc.Arbitrary<string> = fc.oneof(
  fc.tuple(month, day, year).map(([m, d, y]) => `on ${m} ${d}, ${y}`),
  fc.tuple(shortMonth, day).map(([m, d]) => `on ${m} ${d}`),
  fc.tuple(day, month, year).map(([d, m, y]) => `on ${d} ${m} ${y}`),
  fc.tuple(monthNumber, day, year).map(([m, d, y]) => `on ${two(m)}/${two(d)}/${y}`),
  fc.tuple(year, monthNumber, day).map(([y, m, d]) => `on ${y}-${two(m)}-${two(d)}`),
  fc.tuple(month, day, ordinal).map(([m, d, o]) => `on ${m} ${d}${o}`),
  fc.tuple(weekday, month, day).map(([w, m, d]) => `on ${w}, ${m} ${d}`),
  fc.tuple(month, day).map(([m, d]) => `on ${m} ${d}-${d + 2}`),
  fc.tuple(month, day).map(([m, d]) => `on ${m} ${d}`),
  month.map((m) => `in ${m}`),
  month.map((m) => `this ${m}`),
  fc.tuple(month, year).map(([m, y]) => `${m} ${y}`),
  // "today" is not read after the review; it is among the traps.
  fc.constantFrom('tonight', 'tomorrow'),
  weekday.map((w) => `this ${w}`),
  weekday.map((w) => `next ${w}`),
);

const OCCASIONS = [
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
  'GALA',
  'Town Hall',
];

const ZONE_ABBREVIATIONS = [
  'PT',
  'PST',
  'PDT',
  'MT',
  'MST',
  'MDT',
  'CT',
  'CST',
  'CDT',
  'ET',
  'EST',
  'EDT',
];

const timePhrase: fc.Arbitrary<string> = fc
  .tuple(
    fc.constantFrom(
      'at 6:30 p.m.',
      'at 7 pm',
      'at 18:00',
      'at noon',
      'at 11:59 p.m.',
      'at 12 am',
      'at 0:00',
      // Not times: an impossible hour or minute must not become a start time.
      'at 25:00',
      'at 13 pm',
      'at 7:61 pm',
      'at 24:30',
    ),
    fc.option(fc.constantFrom(...ZONE_ABBREVIATIONS), { nil: null }),
  )
  .map(([time, zone]) => (zone === null ? time : `${time} ${zone}`));

const PLACE_POOL: ReadonlyArray<Place> = [
  {
    city: 'Harborvale',
    aliases: ['Harbourvale', 'Harbor Vale'],
    venues: ['Lantern Hall', 'Boathouse Gallery'],
    timeZone: 'America/Chicago',
  },
  {
    city: 'Old Quay',
    aliases: ['Oldquay'],
    venues: ['Tide Pavilion'],
    timeZone: 'America/New_York',
  },
  { city: 'Fernmouth', aliases: [], venues: ['Kelp Court'], timeZone: 'Asia/Kathmandu' },
  { city: 'Saltmere', aliases: ['Salt Mere'], venues: [], timeZone: 'Australia/Adelaide' },
];

const PLACE_WORDS = [
  'in Harborvale',
  'in HARBORVALE',
  'in Harbor Vale',
  'at Lantern Hall',
  'at boathouse gallery',
  'in Old Quay',
  'in Oldquayside',
  'at Tide Pavilion',
  'in Fernmouth',
  'at Kelp Court',
  'in Salt Mere',
  'in Greywick',
  'at the Pier Theatre',
  'in NewHarborvale',
];

const PHRASES = [
  // Rule 8.
  'would',
  'could',
  'if he',
  'if she',
  'if they',
  'should he',
  'should she',
  'rumored',
  'speculation',
  'potential visit',
  'invited',
  'expected to',
  'may appear',
  'may attend',
  'may speak',
  'has been asked',
  'requested',
  'tentative',
  'tentatively',
  'possibly',
  // Rule 9.
  'press only',
  'credentialed media',
  'media only',
  'livestream only',
  'virtual event',
  'online only',
  'webinar',
  'tickets',
  'ticketed',
  'sold out',
  'RSVP',
  'register',
  'registration',
  'open to the public',
  'free and open',
  'registration closed',
  'registration has closed',
  'tickets available',
  'tickets on sale',
  'register now',
  'RSVP now',
  // Rule 11.
  'announced',
  'organizers said',
  'according to organizers',
  'said in a statement',
  'in a news release',
  'in a press release',
  'cancelled',
  'canceled',
  'called off',
  'postponed',
  'rescheduled',
];

// Forms that must never be read as a date, and other numbers.
const TRAPS = [
  'march to',
  'sat down',
  'the sun',
  '14 guests',
  '$12.14',
  '$25',
  '555-212-1214',
  'version 3.12.14',
  '2027',
  'at 7 pm',
  'at noon',
  '12/14',
  '3.12',
  '(ET)',
  // Added after the review: forms the first version misread.
  '24/7',
  '1/2',
  'version 12.14.26',
  'march 3 miles',
  'this May',
  'today',
  'runs 10-2 pm',
  'at 7 pm GMT',
  '2026-12-14T18:00Z',
  'at 19:00+01:00',
  // Added after the second review.
  'a rehearsal is Saturday at 2 p.m.',
  'announced today at 9 a.m.',
  '12/13 at 5 p.m.',
  'at 19:00 +01:00',
  'at 19:00 -0500',
  'at 7 p.m. Eastern Time',
  'at 7 pm Central European Time',
  "Dec. 14, '27",
  'December 14, 27',
  'Matthew 18:20',
  'the 21:14 win',
  'the noon whistle',
  'at noon GMT',
  // Added after the fixes were confirmed.
  'at 19:00 -05:00',
  '2026-12-14T18:00:00-05:00',
  'a rehearsal is Sat. at 2 p.m.',
  'announced yesterday at 9 a.m.',
  'at 7 p.m. (Eastern)',
  'at 7 pm eastern time',
];

// Filler, with names that begin like a month to tempt a careless pattern.
const FILLER = [
  'Ilse Varrow',
  'the club',
  'the rowing club',
  'boats rest by the pier',
  'the ferry timetable',
  'a volunteer',
  'with friends',
  'and',
  'the',
  'of the harbor',
  'Mara',
  'Junie',
  'Augustin',
];

const fragment: fc.Arbitrary<string> = fc.oneof(
  { weight: 4, arbitrary: datePhrase },
  { weight: 3, arbitrary: fc.constantFrom(...OCCASIONS) },
  { weight: 2, arbitrary: timePhrase },
  { weight: 2, arbitrary: fc.constantFrom(...PLACE_WORDS) },
  { weight: 2, arbitrary: fc.constantFrom(...PHRASES) },
  { weight: 1, arbitrary: fc.constantFrom(...TRAPS) },
  { weight: 3, arbitrary: fc.constantFrom(...FILLER) },
);

const sentence: fc.Arbitrary<string> = fc
  .tuple(
    fc.array(fragment, { minLength: 1, maxLength: 7 }),
    fc.constantFrom('.', '.', '!', '?', '', ';', '\n'),
  )
  .map(([parts, end]) => `${parts.join(' ')}${end}`);

const body: fc.Arbitrary<string> = fc
  .array(sentence, { minLength: 0, maxLength: 6 })
  .map((sentences) => sentences.join(' '));

// Blank titles too: the signal's title is then the word untitled, which can be stored.
const title: fc.Arbitrary<string> = fc.oneof(
  { weight: 1, arbitrary: fc.constantFrom('', '   ', '​\n') },
  {
    weight: 6,
    arbitrary: fc
      .array(fragment, { minLength: 0, maxLength: 4 })
      .map((parts) => ['Harbor notes', ...parts].join(' ')),
  },
);

const HOSTS = [
  'seatline.example',
  'streamhall.example',
  'SeatLine.Example',
  'quay.oldquay.example',
];

const URLS = [
  'https://rowing.harborvale.example/events/gala',
  'https://news.harborvale.example/',
  'https://seatline.example/e/1',
  'https://buy.seatline.example/e/1',
  'https://notseatline.example/e/1',
  'https://live.streamhall.example/w/1',
  'https://guest@streamhall.example/w/1',
  `https://seatline.example/${'a'.repeat(2000)}`,
  'http://quay.oldquay.example/a?b=1',
  'https://guest@rowing.harborvale.example/events/gala',
  'ftp://rowing.harborvale.example/events/gala',
  'javascript:alert(1)',
  'not an address',
  `https://rowing.harborvale.example/${'a'.repeat(2000)}`,
];

const ZONES = [
  'America/Los_Angeles',
  'America/New_York',
  'America/Chicago',
  'Asia/Tokyo',
  'Asia/Kathmandu',
  'Australia/Adelaide',
  'Europe/Berlin',
  'Pacific/Auckland',
  'Pacific/Kiritimati',
  'Pacific/Pago_Pago',
  'Etc/UTC',
];

const NOW_MIN = Date.UTC(2025, 0, 1);
const NOW_MAX = Date.UTC(2029, 0, 1);
const DAY_MS = 86_400_000;

/** A day written as "on Month D, YYYY". */
const written = (date: string): string => {
  const name = pick(MONTHS, Number(date.slice(5, 7)) - 1);
  return `on ${name} ${Number(date.slice(8, 10))}, ${date.slice(0, 4)}`;
};

/**
 * Sentences naming days just inside and just outside the window. They are only planted in
 * the text; the oracle does not use them.
 */
const edgeSentences = (now: number, timeZone: string, windowDays: number) => {
  const runDay = dayIn(now, timeZone);
  const lastDay = addDays(runDay, windowDays);
  const edges = [addDays(runDay, -1), runDay, addDays(lastDay, -1), lastDay, addDays(lastDay, 1)];
  const pair = fc.tuple(fc.constantFrom(...edges.map(written)), fc.constantFrom(...OCCASIONS));
  return fc
    .array(pair, { maxLength: 3 })
    .map((pairs) => pairs.map(([date, word]) => `The ${word} is ${date}.`).join(' '));
};

interface Case {
  readonly item: FeedItem;
  readonly context: SignalContext;
}

const settings = fc.record({
  now: fc.integer({ min: NOW_MIN, max: NOW_MAX }),
  timeZone: fc.constantFrom(...ZONES),
  windowDays: fc.oneof(
    fc.integer({ min: 1, max: 730 }),
    fc.constantFrom(1, 2, 7, 30, 365, 366, 730),
  ),
});

const published: fc.Arbitrary<number | string | null> = fc.oneof(
  { weight: 1, arbitrary: fc.constant(null) },
  { weight: 1, arbitrary: fc.constantFrom('', 'not a date') },
  { weight: 5, arbitrary: fc.integer({ min: -90 * DAY_MS, max: 3 * DAY_MS }) },
);

const caseArb: fc.Arbitrary<Case> = settings.chain((s) =>
  fc
    .record({
      published,
      places: fc.shuffledSubarray([...PLACE_POOL]),
      firstParty: fc.boolean(),
      sourceUrl: fc.constantFrom<string | null>(
        null,
        'https://news.harborvale.example/',
        'https://seatline.example/e/1',
      ),
      // One host may be on both lists; what that gives is not pinned, only that it is storable.
      ticketHosts: fc.subarray(HOSTS),
      videoHosts: fc.subarray(HOSTS),
      entriesAreEvents: fc.boolean(),
      url: fc.option(fc.constantFrom(...URLS), { nil: null }),
      title,
      body,
      edges: edgeSentences(s.now, s.timeZone, s.windowDays),
      edgesFirst: fc.boolean(),
    })
    .map((r) => ({
      item: {
        key: 'item-1',
        url: r.url,
        title: r.title,
        text: r.edgesFirst ? `${r.edges} ${r.body}` : `${r.body} ${r.edges}`,
        publishedAt:
          typeof r.published === 'number'
            ? new Date(s.now + r.published).toISOString()
            : r.published,
      },
      context: {
        now: s.now,
        timeZone: s.timeZone,
        windowDays: s.windowDays,
        places: r.places,
        firstParty: r.firstParty,
        sourceUrl: r.sourceUrl,
        ticketHosts: r.ticketHosts,
        videoHosts: r.videoHosts,
        entriesAreEvents: r.entriesAreEvents,
      },
    })),
);

// ---------------------------------------------------------------------------------------
// The oracle: only what criterion 9 names.

const checkInvariants = ({ item, context }: Case, signal: EventSignal): void => {
  const runDay = dayIn(context.now, context.timeZone);
  const lastDay = addDays(runDay, context.windowDays);
  const { date, startTime, timeZone } = signal.facts;

  expect(date, 'a signal always has a date').not.toBeNull();
  if (date === null) return;
  if (date.length === 10) {
    expect(isRealDay(date), `a real day: ${date}`).toBe(true);
    expect(date >= runDay, `${date} is not before the run's day ${runDay}`).toBe(true);
    expect(date <= lastDay, `${date} is not beyond the window's last day ${lastDay}`).toBe(true);
  } else {
    expect(isRealMonth(date), `a real month: ${date}`).toBe(true);
    // A month partly inside is not pinned; a month wholly outside is never named.
    expect(lastDayOfMonth(date) >= runDay, `${date} is not wholly before ${runDay}`).toBe(true);
    expect(firstDayOfMonth(date) <= lastDay, `${date} is not wholly after ${lastDay}`).toBe(true);
  }

  if (startTime !== null) {
    expect(date.length, 'a time only with a full day').toBe(10);
    expect(startTime).toMatch(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
  }
  if (timeZone !== null) {
    expect(startTime, 'a zone only with a time').not.toBeNull();
    expect(isZoneName(timeZone), `${timeZone} is a zone name`).toBe(true);
  }

  // It passes the event file's own checks when put into an event record, unchanged.
  expectStorable(item, signal.facts, runDay);
};

describe('every signal names a usable date and can be stored (criterion 9)', () => {
  it('stays inside the window, keeps time and zone with a day, and is always storable', () => {
    fc.assert(
      fc.property(caseArb, (c) => {
        const signal = read(c.item, c.context);
        if (signal !== null) checkInvariants(c, signal);
      }),
      pbtParams(),
    );
  });

  it('gives the same answer for the same entry and context (rule 14, C13)', () => {
    fc.assert(
      fc.property(caseArb, (c) => {
        const first = read(c.item, c.context);
        const second = read({ ...c.item }, { ...c.context, places: [...c.context.places] });
        expect(second).toEqual(first);
      }),
      pbtParams(),
    );
  });

  it('reaches signals with days, months, times, zones and places, so it is not vacuous', () => {
    // A fixed sample of the generator: an implementation that always answers null, or never
    // reads a time, would pass the properties above and fail here.
    const cases = fc.sample(caseArb, { seed: pbtSeed(), numRuns: 400 });
    const signals = cases
      .map((c) => read(c.item, c.context))
      .filter((signal): signal is EventSignal => signal !== null);
    const facts = signals.map((signal) => signal.facts);
    expect(signals.length).toBeGreaterThan(40);
    expect(facts.some((f) => f.date !== null && f.date.length === 10)).toBe(true);
    expect(facts.some((f) => f.date !== null && f.date.length === 7)).toBe(true);
    expect(facts.some((f) => f.startTime !== null)).toBe(true);
    expect(facts.some((f) => f.timeZone !== null)).toBe(true);
    expect(facts.some((f) => f.city !== null)).toBe(true);
    expect(facts.some((f) => f.registrationUrl !== null)).toBe(true);
    expect(facts.some((f) => f.livestreamUrl !== null)).toBe(true);
  });
});
