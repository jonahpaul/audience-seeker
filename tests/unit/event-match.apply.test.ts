// Criteria 3 to 8 and 10 of docs/decisions/0019: applySightings, rules 5 to 12, scenario by
// scenario. Each expected result names the records of each group and the order of its
// sightings; what that makes is 0017's (createEvent, attachEvidence, updateEvent, mergeAll),
// built in tests/support/match-checks.ts. The seeded properties are in
// tests/property/event-match.property.test.ts. Every value is invented; hosts are under
// .example.
import { afterEach, describe, expect, it, vi } from '@effect/vitest';

import type { Sighting } from '../../src/domain/event-match.js';
import {
  encodeEventsFile,
  eventId,
  updateEvent,
  type EventRecord,
} from '../../src/domain/events.js';
import { asSourceId } from '../support/config-checks.js';
import { EVENT_ID, historySet } from '../support/event-checks.js';
import {
  byId,
  fresh,
  joined,
  listing,
  run,
  sighting,
  likenessByNote,
  stored,
  unchanged,
  type EvidenceSpec,
} from '../support/match-checks.js';
import { asUnknown } from '../support/state-checks.js';

const TODAY = '2026-12-07';
const LATER = '2026-12-21';

// Evidence ids of sightings, ascending by code unit: EV1 < EV2 < EV3 < EV4 < EV5.
const EV1 = 'ev-1000000000000000000000a1';
const EV2 = 'ev-2000000000000000000000b2';
const EV3 = 'ev-3000000000000000000000c3';
const EV4 = 'ev-4000000000000000000000d4';
const EV5 = 'ev-5000000000000000000000e5';
// Evidence ids of stored events.
const SEV1 = 'ev-e100000000000000000000f1';
const SEV2 = 'ev-e200000000000000000000f2';
const SEV3 = 'ev-e300000000000000000000f3';

// Publication instants, ascending.
const AT_6 = '2026-12-01T06:00:00.000Z';
const AT_9 = '2026-12-01T09:00:00.000Z';
const AT_18 = '2026-12-01T18:30:00.000Z';

// Entry addresses, ascending by code unit.
const URL_A = 'https://news.harborvale.example/a';
const URL_B = 'https://news.harborvale.example/b';

// Occasion addresses.
const TICKETS = 'https://tickets.harborvale.example/festival-talk';
const STREAM = 'https://stream.harborvale.example/festival-talk';
const PAGE = 'https://rowing.harborvale.example/events/festival-talk';
const OTHER_PAGE = 'https://readers.oldquay.example/events/reading-night';

const idOf = (source: string, itemKey: string): string =>
  String(asUnknown(eventId(asSourceId(source), itemKey)));

const spec = (
  id: string,
  source: string,
  itemKey: string,
  more: Partial<EvidenceSpec> = {},
): EvidenceSpec => ({ id, source, itemKey, ...more });

/** Every order of a short list. */
const orders = <T>(items: ReadonlyArray<T>): T[][] => {
  if (items.length <= 1) return [[...items]];
  return items.flatMap((item, index) =>
    orders([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [item, ...rest]),
  );
};

/** The result is the same for every order of both inputs (rule 10). */
const expectEveryOrder = (
  events: ReadonlyArray<EventRecord>,
  sightings: ReadonlyArray<Sighting>,
  expected: ReadonlyArray<EventRecord>,
  today = TODAY,
): void => {
  for (const eventOrder of orders(events)) {
    for (const sightingOrder of orders(sightings)) {
      expect(run(eventOrder, sightingOrder, today)).toEqual(expected);
    }
  }
};

const ids = (events: ReadonlyArray<EventRecord>): string[] => events.map((event) => event.id);

// Facts of one occasion, and of one that is nothing like it.
const TALK = {
  title: 'Harbor festival talk',
  date: '2026-12-14',
  startTime: '19:00',
  timeZone: 'Etc/GMT-10',
  city: 'Harborvale',
  venue: 'Lantern Hall',
} as const;
const READING = {
  title: 'Reading circle night',
  date: '2027-01-09',
  city: 'Old Quay',
  eventUrl: OTHER_PAGE,
} as const;

describe('a run with nothing to match (criterion 3, rules 8 and 10)', () => {
  it('no events and no sightings give no events', () => {
    expect(run([], [], TODAY)).toEqual([]);
  });

  it('one sighting and no events give one new event, with the id of its source and item key', () => {
    const one = sighting(spec(EV1, 'src-001', 'item-77', { publishedAt: AT_9 }), {
      ...TALK,
      eventUrl: PAGE,
    });
    const result = run([], [one], TODAY);
    expect(result).toEqual([fresh([one], TODAY)]);
    const [event] = result;
    expect(event?.id).toBe(idOf('src-001', 'item-77'));
    expect(event?.id).toMatch(EVENT_ID);
    expect(event?.createdFrom).toBe(EV1);
    expect(event?.firstSeen).toBe(TODAY);
    expect(event?.evidence).toEqual([EV1]);
    expect(event?.changeHistory).toEqual([]);
    expect(event?.status).toBe('lead_only');
  });

  it('the new event holds the sighting’s facts, with unknowns still unknown (C02)', () => {
    const one = sighting(spec(EV1, 'src-001', 'item-77'), { title: 'Quay lantern walk' });
    const [event] = run([], [one], TODAY);
    expect(event).toMatchObject({
      title: 'Quay lantern walk',
      date: null,
      startTime: null,
      city: null,
      venue: null,
      eventUrl: null,
      eventClass: 'unknown',
      accessClass: 'unknown',
      registrationState: 'unknown',
    });
  });

  it('stored events and no sightings come back as they were, sorted by id', () => {
    const first = stored(spec(SEV1, 'src-101', 'old-1'), { ...TALK, eventUrl: PAGE }, '2026-11-02');
    const second = stored(spec(SEV2, 'src-102', 'old-2'), READING, '2026-11-03');
    const expected = byId([first, second]);
    expectEveryOrder([first, second], [], expected);
  });

  it('two sightings that are different give two events, sorted by id (rule 11)', () => {
    const talk = sighting(spec(EV1, 'src-001', 'item-1'), { ...TALK, eventUrl: PAGE });
    const reading = sighting(spec(EV2, 'src-002', 'item-2'), READING);
    const result = run([], [talk, reading], TODAY);
    expect(result).toEqual(byId([fresh([talk], TODAY), fresh([reading], TODAY)]));
    expect(ids(result)).toEqual([...ids(result)].sort());
    expectEveryOrder([], [talk, reading], result);
  });
});

describe('sightings of one occasion from two sources (criterion 4, rule 6)', () => {
  // Both carry the organizer's page. The later one moves the venue.
  const early = sighting(spec(EV2, 'src-002', 'item-2', { publishedAt: AT_6, url: URL_B }), {
    ...TALK,
    eventUrl: PAGE,
  });
  const late = sighting(spec(EV1, 'src-001', 'item-1', { publishedAt: AT_18, url: URL_A }), {
    ...TALK,
    eventUrl: PAGE,
    venue: 'Boathouse Gallery',
  });

  it('give one event with both evidence ids, made from the earliest sighting', () => {
    const result = run([], [late, early], TODAY);
    expect(result).toEqual([fresh([early, late], TODAY)]);
    const [event] = result;
    expect(event?.id).toBe(idOf('src-002', 'item-2'));
    expect(event?.createdFrom).toBe(EV2);
    expect(event?.evidence).toEqual([EV1, EV2]);
    expect(event?.firstSeen).toBe(TODAY);
  });

  it('apply the later sighting’s facts last, with the change in the history', () => {
    const [event] = run([], [late, early], TODAY);
    expect(event?.venue).toBe('Boathouse Gallery');
    expect(event?.changeHistory).toEqual([
      { on: TODAY, field: 'venue', from: 'Lantern Hall', to: 'Boathouse Gallery' },
    ]);
  });

  it('give the same event in either order', () => {
    expectEveryOrder([], [early, late], [fresh([early, late], TODAY)]);
  });

  it('give the same event again when the run is repeated, though they disagree (rule 9)', () => {
    const once = run([], [early, late], TODAY);
    expect(run(once, unchanged([early, late]), TODAY)).toEqual(once);
    expect(run(once, unchanged([late, early]), LATER)).toEqual(once);
    expect(once[0]?.venue).toBe('Boathouse Gallery');
  });
});

describe('the changed mark (rules 6 and 9)', () => {
  const event = stored(
    spec(SEV1, 'src-101', 'old-1'),
    { ...TALK, eventUrl: PAGE, organizer: 'Harborvale Rowing Club' },
    '2026-11-20',
  );
  const lantern = sighting(spec(EV1, 'src-001', 'item-1', { publishedAt: AT_6 }), {
    eventUrl: PAGE,
    venue: 'Quay Annex',
  });
  const boathouse = sighting(spec(EV2, 'src-002', 'item-2', { publishedAt: AT_18 }), {
    eventUrl: PAGE,
    venue: 'Boathouse Gallery',
  });

  it('two new sightings that disagree are both applied, in order, each step once', () => {
    const result = run([event], [boathouse, lantern], TODAY);
    expect(result).toEqual([joined([event], [lantern, boathouse], TODAY)]);
    const venue = result[0]?.changeHistory.filter((change) => change.field === 'venue');
    expect(historySet(venue ?? [])).toEqual(
      historySet([
        { on: TODAY, field: 'venue', from: 'Lantern Hall', to: 'Quay Annex' },
        { on: TODAY, field: 'venue', from: 'Quay Annex', to: 'Boathouse Gallery' },
      ]),
    );
    expect(result[0]?.venue).toBe('Boathouse Gallery');
  });

  it('a repeated run with the sightings marked not changed changes nothing', () => {
    const once = run([event], [lantern, boathouse], TODAY);
    expect(run(once, unchanged([lantern, boathouse]), TODAY)).toEqual(once);
    expect(run(once, unchanged([boathouse, lantern]), LATER)).toEqual(once);
  });

  it('a new sighting is attached and applied though it is marked not changed', () => {
    const quiet = unchanged([boathouse]);
    const result = run([event], quiet, TODAY);
    expect(result).toEqual([joined([event], [boathouse], TODAY)]);
    expect(result[0]?.evidence).toEqual([EV2, SEV1]);
    expect(result[0]?.venue).toBe('Boathouse Gallery');
  });

  it('a sighting already attached and marked changed is applied again, with history', () => {
    const once = run([event], [lantern], TODAY);
    const edited = sighting(
      spec(EV1, 'src-001', 'item-1', { publishedAt: AT_6 }),
      { eventUrl: PAGE, venue: 'Old Quay Pavilion' },
      true,
    );
    const [after] = run(once, [edited], LATER);
    expect(after?.venue).toBe('Old Quay Pavilion');
    expect(after?.evidence).toEqual([EV1, SEV1]);
    expect(after?.changeHistory).toContainEqual({
      on: LATER,
      field: 'venue',
      from: 'Quay Annex',
      to: 'Old Quay Pavilion',
    });
  });

  it('a sighting already attached and not changed is not applied, whatever its facts', () => {
    const once = run([event], [lantern], TODAY);
    const edited = sighting(
      spec(EV1, 'src-001', 'item-1', { publishedAt: AT_6 }),
      { eventUrl: PAGE, venue: 'Old Quay Pavilion' },
      false,
    );
    expect(run(once, [edited], LATER)).toEqual(once);
  });

  it('a sighting already attached and not changed joins no other stored event (rule 5)', () => {
    // It belongs to `event` by its evidence id, and shares a registration address with
    // `other`; it is not live, so it is compared with nothing and merges nothing.
    const other = stored(
      spec(SEV2, 'src-102', 'old-2'),
      { title: 'Reading circle night', registrationUrl: TICKETS },
      '2026-11-25',
    );
    const again = sighting(
      spec(SEV1, 'src-101', 'old-1'),
      { title: 'Lantern evening', registrationUrl: TICKETS, venue: 'Quay Annex' },
      false,
    );
    expectEveryOrder([event, other], [again], byId([event, other]));
  });

  it('a sighting already attached and not changed joins no new sighting (rule 5)', () => {
    const again = sighting(
      spec(SEV1, 'src-101', 'old-1'),
      { title: 'Lantern evening', registrationUrl: TICKETS },
      false,
    );
    const seen = sighting(spec(EV3, 'src-003', 'item-3'), {
      title: 'Reading circle night',
      registrationUrl: TICKETS,
    });
    expectEveryOrder([event], [again, seen], byId([event, fresh([seen], TODAY)]));
  });
});

describe('an entry that still says an event’s old day (the review’s case, rule 5)', () => {
  // E1 was moved from the 14th to the 15th. Its own entry, attached and unchanged, still says
  // the 14th in Harborvale with an alike title. E2 is on the 14th in Harborvale.
  const D1 = '2026-12-14';
  const D2 = '2026-12-15';
  const first = stored(
    spec(SEV1, 'src-101', 'old-1'),
    { title: 'Harbor festival talk', date: D1, city: 'Harborvale', venue: 'Lantern Hall' },
    '2026-11-02',
  );
  const moved = updateEvent(first, { ...first, date: D2 }, '2026-11-20');
  const second = stored(
    spec(SEV2, 'src-102', 'old-2'),
    { title: 'The harbor festival talk', date: D1, city: 'Harborvale' },
    '2026-11-05',
  );
  const ownEntry = sighting(
    spec(SEV1, 'src-101', 'old-1'),
    { title: 'Harbor festival talk', date: D1, city: 'Harborvale', venue: 'Lantern Hall' },
    false,
  );

  it('does not merge the moved event with the event on the old day', () => {
    expect(moved.date).toBe(D2);
    // The pair is judged for a listing on the events' own facts: two days, so not listed.
    expectEveryOrder([moved, second], [ownEntry], byId([moved, second]));
  });

  it('does not merge them on any later run either', () => {
    const once = run([moved, second], [ownEntry], TODAY);
    expect(run(once, [ownEntry], LATER)).toEqual(once);
  });

  it('does not take a new sighting of the old day into the moved event', () => {
    const oldDay = sighting(spec(EV1, 'src-001', 'item-1'), {
      title: 'Harbor festival talk',
      date: D1,
      city: 'Harborvale',
    });
    const expected = byId([moved, joined([second], [oldDay], TODAY)]);
    expectEveryOrder([moved, second], [ownEntry, oldDay], expected);
  });
});

// Rule 6's order, one tie-break at a time. In each row the sighting named first must create
// the event, though the other wins every later tie-break; both share the organizer's page.
type OrderRow = readonly [string, Partial<EvidenceSpec>, Partial<EvidenceSpec>];

const ORDER_ROWS: ReadonlyArray<OrderRow> = [
  [
    'the earlier publication instant comes first',
    { id: EV5, publishedAt: AT_6, url: URL_B },
    { id: EV1, publishedAt: AT_9, url: URL_A },
  ],
  [
    'a known publication instant comes before an unknown one',
    { id: EV5, publishedAt: AT_18, url: URL_B },
    { id: EV1, publishedAt: null, url: URL_A },
  ],
  [
    'with equal instants, the address that sorts first comes first',
    { id: EV5, publishedAt: AT_9, url: URL_A },
    { id: EV1, publishedAt: AT_9, url: URL_B },
  ],
  [
    'with equal instants, a known address comes before an unknown one',
    { id: EV5, publishedAt: AT_9, url: URL_B },
    { id: EV1, publishedAt: AT_9, url: null },
  ],
  [
    'with both instants unknown, the address that sorts first comes first',
    { id: EV5, publishedAt: null, url: URL_A },
    { id: EV1, publishedAt: null, url: URL_B },
  ],
  [
    'with both instants unknown, a known address comes before an unknown one',
    { id: EV5, publishedAt: null, url: URL_B },
    { id: EV1, publishedAt: null, url: null },
  ],
  [
    'with equal instants and addresses, the evidence id that sorts first comes first',
    { id: EV1, publishedAt: AT_9, url: URL_A },
    { id: EV5, publishedAt: AT_9, url: URL_A },
  ],
  [
    'with nothing else known, the evidence id that sorts first comes first',
    { id: EV1, publishedAt: null, url: null },
    { id: EV5, publishedAt: null, url: null },
  ],
];

describe('the order of sightings decides which creates the event (criterion 4, rule 6)', () => {
  for (const [name, firstMore, secondMore] of ORDER_ROWS) {
    it(name, () => {
      const first = sighting(
        { ...spec('', 'src-first', 'item-first'), ...firstMore } as EvidenceSpec,
        { ...TALK, eventUrl: PAGE, venue: 'Lantern Hall' },
      );
      const second = sighting(
        { ...spec('', 'src-second', 'item-second'), ...secondMore } as EvidenceSpec,
        { ...TALK, eventUrl: PAGE, venue: 'Boathouse Gallery' },
      );
      const expected = fresh([first, second], TODAY);
      expect(expected.id).toBe(idOf('src-first', 'item-first'));
      expectEveryOrder([], [first, second], [expected]);
      // The second is applied last, so its venue is the one kept.
      expect(run([], [second, first], TODAY)[0]?.venue).toBe('Boathouse Gallery');
    });
  }

  it('applies three sightings in order, the one with no publication instant last', () => {
    const facts = { ...TALK, registrationUrl: TICKETS };
    const a = sighting(spec(EV3, 'src-a', 'item-a', { publishedAt: AT_6 }), {
      ...facts,
      venue: 'Lantern Hall',
    });
    const b = sighting(spec(EV2, 'src-b', 'item-b', { publishedAt: AT_18 }), {
      ...facts,
      venue: 'Boathouse Gallery',
    });
    const c = sighting(spec(EV1, 'src-c', 'item-c', { publishedAt: null }), {
      ...facts,
      venue: 'Quay Annex',
    });
    const expected = fresh([a, b, c], TODAY);
    expectEveryOrder([], [a, b, c], [expected]);
    expect(expected.venue).toBe('Quay Annex');
    expect(expected.id).toBe(idOf('src-a', 'item-a'));
  });
});

describe('a sighting that matches a stored event (criterion 5, rules 5 and 11)', () => {
  const event = stored(
    spec(SEV1, 'src-101', 'old-1'),
    { ...TALK, eventUrl: PAGE, organizer: 'Harborvale Rowing Club' },
    '2026-11-20',
  );

  it('is attached to it by a shared address; a changed time and venue are in its history', () => {
    const moved = sighting(spec(EV1, 'src-001', 'item-1', { publishedAt: AT_9 }), {
      title: 'Harbor festival talk moves to the boathouse',
      eventUrl: PAGE,
      date: '2026-12-14',
      startTime: '18:30',
      venue: 'Boathouse Gallery',
    });
    const result = run([event], [moved], TODAY);
    expect(result).toEqual([joined([event], [moved], TODAY)]);
    const [after] = result;
    expect(after?.id).toBe(event.id);
    expect(after?.createdFrom).toBe(SEV1);
    expect(after?.firstSeen).toBe('2026-11-20');
    expect(after?.evidence).toEqual([EV1, SEV1]);
    expect(after?.changeHistory).toContainEqual({
      on: TODAY,
      field: 'start_time',
      from: '19:00',
      to: '18:30',
    });
    expect(after?.changeHistory).toContainEqual({
      on: TODAY,
      field: 'venue',
      from: 'Lantern Hall',
      to: 'Boathouse Gallery',
    });
    // Unknown values in the sighting replace nothing.
    expect(after?.organizer).toBe('Harborvale Rowing Club');
    expect(after?.city).toBe('Harborvale');
  });

  it('is attached to it by the same day, city and alike title', () => {
    const seen = sighting(spec(EV1, 'src-001', 'item-1'), {
      title: 'The harbor festival: a talk',
      date: '2026-12-14',
      city: 'Harborvale',
      venue: 'Boathouse Gallery',
    });
    const result = run([event], [seen], TODAY);
    expect(result).toEqual([joined([event], [seen], TODAY)]);
    expect(result[0]?.id).toBe(event.id);
  });

  const MOVED = {
    title: 'Reading circle night',
    date: '2027-01-09',
    city: 'Old Quay',
    eventUrl: OTHER_PAGE,
  } as const;

  it('belongs with it when its evidence id is already there; not changed, it changes nothing', () => {
    const again = sighting(spec(SEV1, 'src-101', 'old-1'), MOVED, false);
    expect(run([event], [again], TODAY)).toEqual([event]);
  });

  it('belongs with it when its evidence id is already there; changed, its facts are applied', () => {
    const again = sighting(spec(SEV1, 'src-101', 'old-1'), MOVED, true);
    const result = run([event], [again], TODAY);
    expect(result).toEqual([joined([event], [again], TODAY)]);
    const [after] = result;
    expect(after?.id).toBe(event.id);
    expect(after?.evidence).toEqual([SEV1]);
    expect(after?.date).toBe('2027-01-09');
    expect(after?.changeHistory).toContainEqual({
      on: TODAY,
      field: 'date',
      from: '2026-12-14',
      to: '2027-01-09',
    });
  });

  it('keeps the stored id, created-from and first-seen day when sightings come before it', () => {
    const earlier = sighting(spec(EV1, 'src-001', 'item-1', { publishedAt: AT_6 }), {
      ...TALK,
      eventUrl: PAGE,
    });
    const [after] = run([event], [earlier], TODAY);
    expect([after?.id, after?.createdFrom, after?.firstSeen]).toEqual([
      event.id,
      SEV1,
      '2026-11-20',
    ]);
  });

  it('leaves another stored event that no sighting belongs with as it was (rule 8)', () => {
    const other = stored(spec(SEV2, 'src-102', 'old-2'), READING, '2026-11-03');
    const seen = sighting(spec(EV1, 'src-001', 'item-1'), { eventUrl: PAGE, venue: 'Quay Annex' });
    const expected = byId([joined([event], [seen], TODAY), other]);
    expectEveryOrder([event, other], [seen], expected);
  });
});

describe('a sighting that is the same as two stored events (criterion 6, rules 5 and 6)', () => {
  const byTickets = stored(
    spec(SEV1, 'src-101', 'old-1'),
    { ...TALK, registrationUrl: TICKETS },
    '2026-11-05',
  );
  const byPage = stored(
    spec(SEV2, 'src-102', 'old-2'),
    { title: 'Talk at the harbor festival', eventUrl: PAGE, organizer: 'Harborvale Rowing Club' },
    '2026-11-02',
  );
  const both = sighting(spec(EV1, 'src-001', 'item-1'), {
    title: 'Harbor festival talk',
    registrationUrl: TICKETS,
    eventUrl: PAGE,
  });

  it('merges them, the survivor 0017’s: the earlier first-seen day', () => {
    const expected = joined([byTickets, byPage], [both], TODAY);
    expectEveryOrder([byTickets, byPage], [both], [expected]);
    expect(expected.id).toBe(byPage.id);
    expect(expected.mergedIds).toEqual([byTickets.id]);
    expect(expected.evidence).toEqual([EV1, SEV1, SEV2]);
  });

  it('on equal first-seen days, the survivor is the one whose id sorts first', () => {
    const one = stored(spec(SEV1, 'src-101', 'old-1'), { registrationUrl: TICKETS }, '2026-11-02');
    const two = stored(spec(SEV2, 'src-102', 'old-2'), { eventUrl: PAGE }, '2026-11-02');
    const expected = joined([one, two], [both], TODAY);
    expectEveryOrder([one, two], [both], [expected]);
    expect(expected.id).toBe([one.id, two.id].sort()[0]);
  });

  it('merges them when a changed entry of one is the same as the other, though different from its own event', () => {
    // byTickets' own entry, changed: it now names the organizer's page and another title.
    // Its new facts are `different` from byTickets' stored facts; it still belongs with
    // byTickets by its evidence id, and with byPage by the page.
    const again = sighting(
      spec(SEV1, 'src-101', 'old-1'),
      { title: 'Reading circle night', date: '2027-01-09', eventUrl: PAGE },
      true,
    );
    expect(likenessByNote(again.facts, byTickets)).toBe('different');
    const expected = joined([byTickets, byPage], [again], TODAY);
    expectEveryOrder([byTickets, byPage], [again], [expected]);
    expect(expected.mergedIds).toEqual([byTickets.id]);
    expect(expected.title).toBe('Reading circle night');
  });

  it('does not merge them when that entry of one is not changed', () => {
    const again = sighting(
      spec(SEV1, 'src-101', 'old-1'),
      { title: 'Reading circle night', date: '2027-01-09', eventUrl: PAGE },
      false,
    );
    // Alike titles, and byPage knows no day or city: a possible pair, listed (rule 7).
    const expected = byId([listing(byTickets, byPage.id), listing(byPage, byTickets.id)]);
    expectEveryOrder([byTickets, byPage], [again], expected);
  });

  it('merges them through a chain of sightings (A with B, B with C)', () => {
    // near is the same as byTickets and as far; far is the same as byPage. Neither sighting
    // is the same as the other stored event.
    const near = sighting(spec(EV1, 'src-001', 'item-1', { publishedAt: AT_6 }), {
      title: 'Lantern talk',
      registrationUrl: TICKETS,
      livestreamUrl: STREAM,
    });
    const far = sighting(spec(EV2, 'src-002', 'item-2', { publishedAt: AT_9 }), {
      title: 'Rowing club evening',
      livestreamUrl: STREAM,
      eventUrl: PAGE,
    });
    const expected = joined([byTickets, byPage], [near, far], TODAY);
    expectEveryOrder([byTickets, byPage], [near, far], [expected]);
    expect(expected.id).toBe(byPage.id);
    expect(expected.evidence).toEqual([EV1, EV2, SEV1, SEV2]);
  });

  it('a group with three stored events is merged with mergeAll', () => {
    const third = stored(
      spec(SEV3, 'src-103', 'old-3'),
      { title: 'Festival talk', livestreamUrl: STREAM, venue: 'Quay Annex' },
      '2026-11-02',
    );
    const all = sighting(spec(EV1, 'src-001', 'item-1'), {
      registrationUrl: TICKETS,
      eventUrl: PAGE,
      livestreamUrl: STREAM,
    });
    const expected = joined([byTickets, byPage, third], [all], TODAY);
    expectEveryOrder([byTickets, byPage, third], [all], [expected]);
    expect(expected.mergedIds).toHaveLength(2);
  });
});

describe('sightings joined only through one another (rules 5 and 11)', () => {
  it('A with B and B with C make one event, though A and C are different', () => {
    const a = sighting(spec(EV1, 'src-001', 'item-1', { publishedAt: AT_6 }), {
      title: 'Harbor festival talk',
      date: '2026-12-14',
      city: 'Harborvale',
      registrationUrl: TICKETS,
    });
    const b = sighting(spec(EV2, 'src-002', 'item-2', { publishedAt: AT_9 }), {
      title: 'Lantern evening',
      registrationUrl: TICKETS,
      livestreamUrl: STREAM,
    });
    const c = sighting(spec(EV3, 'src-003', 'item-3', { publishedAt: AT_18 }), {
      title: 'Reading circle night',
      date: '2027-01-09',
      city: 'Old Quay',
      livestreamUrl: STREAM,
    });
    const expected = fresh([a, b, c], TODAY);
    expectEveryOrder([], [a, b, c], [expected]);
    expect(expected.evidence).toEqual([EV1, EV2, EV3]);
    expect(expected.id).toBe(idOf('src-001', 'item-1'));
  });

  it('without B, A and C stay two events', () => {
    const a = sighting(spec(EV1, 'src-001', 'item-1'), {
      title: 'Harbor festival talk',
      registrationUrl: TICKETS,
    });
    const c = sighting(spec(EV3, 'src-003', 'item-3'), {
      title: 'Reading circle night',
      livestreamUrl: STREAM,
    });
    const result = run([], [a, c], TODAY);
    expect(result).toHaveLength(2);
    expect(result).toEqual(byId([fresh([a], TODAY), fresh([c], TODAY)]));
  });
});

describe('two stored events that are the same as each other (criterion 7, rule 5)', () => {
  const first = stored(
    spec(SEV1, 'src-101', 'old-1'),
    { ...TALK, registrationUrl: TICKETS, livestreamUrl: STREAM },
    '2026-11-02',
  );
  const second = stored(
    spec(SEV2, 'src-102', 'old-2'),
    { ...TALK, registrationUrl: TICKETS },
    '2026-11-05',
  );

  /** The two, unmerged, each listing the other (rule 7: `same` and not merged). */
  const pair = (a: EventRecord, b: EventRecord): EventRecord[] =>
    byId([listing(a, b.id), listing(b, a.id)]);

  it('are left as two, listed on each other, when there is no sighting', () => {
    expectEveryOrder([first, second], [], pair(first, second));
  });

  it('are left as two when the sightings are not the same as either', () => {
    const reading = sighting(spec(EV1, 'src-001', 'item-1'), READING);
    const expected = byId([...pair(first, second), fresh([reading], TODAY)]);
    expectEveryOrder([first, second], [reading], expected);
  });

  it('are left as two when a sighting is the same as one of them only', () => {
    const one = sighting(spec(EV1, 'src-001', 'item-1'), {
      title: 'Reading circle night',
      livestreamUrl: STREAM,
    });
    const expected = pair(joined([first], [one], TODAY), second);
    expectEveryOrder([first, second], [one], expected);
  });

  it('are left as two when a sighting is only a possible pair with both', () => {
    const vague = sighting(spec(EV1, 'src-001', 'item-1'), {
      title: 'Harbor festival talk',
      date: '2026-12',
    });
    const result = run([first, second], [vague], TODAY);
    expect(result).toHaveLength(3);
    expect(ids(result)).toContain(first.id);
    expect(ids(result)).toContain(second.id);
    for (const event of result) expect(event.mergedIds).toEqual([]);
    const created = fresh([vague], TODAY);
    const all = byId([
      listing(first, second.id, created.id),
      listing(second, first.id, created.id),
      listing(created, first.id, second.id),
    ]);
    expect(result).toEqual(all);
  });

  it('stay two on a second run: the listing is the person’s to decide', () => {
    const once = run([first, second], [], TODAY);
    expect(run(once, [], LATER)).toEqual(once);
  });
});

describe('one round (rules 6 and 7)', () => {
  // dayOnly and cityOnly share the ticket address: their event learns the day from one and
  // the city from the other. full knows day and city with an alike title, no address: it is
  // only a possible pair with each of the two, and the same as the event they make. That
  // event is not merged with full's: the pair is listed for a person.
  const dayOnly = sighting(spec(EV1, 'src-001', 'item-1', { publishedAt: AT_6 }), {
    title: 'Harbor festival talk',
    date: '2026-12-14',
    registrationUrl: TICKETS,
  });
  const cityOnly = sighting(spec(EV2, 'src-002', 'item-2', { publishedAt: AT_9 }), {
    title: 'Harbor festival talk',
    city: 'Harborvale',
    registrationUrl: TICKETS,
  });
  const full = sighting(spec(EV3, 'src-003', 'item-3', { publishedAt: AT_18 }), {
    title: 'The harbor festival talk',
    date: '2026-12-14',
    city: 'Harborvale',
    venue: 'Lantern Hall',
  });

  it('does not merge the event that learned its day and city with the one it now matches', () => {
    const combined = fresh([dayOnly, cityOnly], TODAY);
    const alone = fresh([full], TODAY);
    expect(likenessByNote(combined, alone)).toBe('same');
    const expected = byId([listing(combined, alone.id), listing(alone, combined.id)]);
    expectEveryOrder([], [dayOnly, cityOnly, full], expected);
    expect(combined.evidence).toEqual([EV1, EV2]);
    expect(alone.evidence).toEqual([EV3]);
  });

  it('does not merge them in a later call either', () => {
    const once = run([], [dayOnly, cityOnly, full], TODAY);
    expect(once).toHaveLength(2);
    expect(run(once, unchanged([dayOnly, cityOnly, full]), TODAY)).toEqual(once);
    expect(run(once, unchanged([full, cityOnly, dayOnly]), LATER)).toEqual(once);
    expect(run(once, [], LATER)).toEqual(once);
  });

  it('does not merge it with a stored event whose own unchanged entry matches it', () => {
    const storedFull = stored(
      spec(EV3, 'src-003', 'item-3'),
      { title: 'The harbor festival talk', date: '2026-12-14', city: 'Harborvale' },
      '2026-11-20',
    );
    const quietFull = unchanged([full]);
    const combined = fresh([dayOnly, cityOnly], TODAY);
    const expected = byId([listing(storedFull, combined.id), listing(combined, storedFull.id)]);
    expectEveryOrder([storedFull], [dayOnly, cityOnly, ...quietFull], expected);
  });
});

describe('listings after a merge (rule 6)', () => {
  const later = stored(
    spec(SEV1, 'src-101', 'old-1'),
    { ...TALK, registrationUrl: TICKETS },
    '2026-11-05',
  );
  const earlier = stored(
    spec(SEV2, 'src-102', 'old-2'),
    { title: 'Talk at the harbor festival', eventUrl: PAGE },
    '2026-11-02',
  );
  const bystander = stored(spec(SEV3, 'src-103', 'old-3'), READING, '2026-11-03');
  const both = sighting(spec(EV1, 'src-001', 'item-1'), {
    registrationUrl: TICKETS,
    eventUrl: PAGE,
  });

  it('a listing that names the merged-away event names the survivor instead', () => {
    const listedLater = listing(later, bystander.id);
    const listedBystander = listing(bystander, later.id);
    const survivor = joined([listedLater, earlier], [both], TODAY);
    expect(survivor.id).toBe(earlier.id);
    const expected = byId([survivor, { ...bystander, possibleDuplicateOf: [earlier.id] }]);
    expectEveryOrder([listedLater, earlier, listedBystander], [both], expected);
    expect(survivor.possibleDuplicateOf).toEqual([bystander.id]);
  });

  it('a listing of both merged events becomes one listing of the survivor', () => {
    const listedBystander = listing(bystander, later.id, earlier.id);
    const result = run([later, earlier, listedBystander], [both], TODAY);
    const after = result.find((event) => event.id === bystander.id);
    expect(after?.possibleDuplicateOf).toEqual([earlier.id]);
  });

  it('an event never lists itself after a merge', () => {
    const listedLater = listing(later, earlier.id);
    const listedEarlier = listing(earlier, later.id);
    const [merged] = run([listedLater, listedEarlier], [both], TODAY);
    expect(merged?.id).toBe(earlier.id);
    expect(merged?.possibleDuplicateOf).toEqual([]);
  });

  it('an event never lists itself when three are merged and one listed another', () => {
    const streamed = stored(
      spec(SEV3, 'src-103', 'old-3'),
      { title: 'Reading circle night', livestreamUrl: STREAM },
      '2026-11-08',
    );
    const listedStreamed = listing(streamed, later.id);
    const viaStream = sighting(spec(EV2, 'src-002', 'item-2'), {
      livestreamUrl: STREAM,
      eventUrl: PAGE,
    });
    const result = run([later, earlier, listedStreamed], [both, viaStream], TODAY);
    expect(result).toHaveLength(1);
    expect(result[0]?.id).toBe(earlier.id);
    expect(result[0]?.possibleDuplicateOf).toEqual([]);
  });
});

describe('possible pairs (criterion 8, rule 7)', () => {
  // Alike titles in the same month, no address: a possible pair, never the same.
  const december = sighting(spec(EV1, 'src-001', 'item-1'), {
    title: 'Harbor festival talk',
    date: '2026-12',
    city: 'Harborvale',
  });
  const decemberToo = sighting(spec(EV2, 'src-002', 'item-2'), {
    title: 'Talk at the harbor festival',
    date: '2026-12',
  });

  it('are listed on both events and are not merged', () => {
    const one = fresh([december], TODAY);
    const two = fresh([decemberToo], TODAY);
    const expected = byId([listing(one, two.id), listing(two, one.id)]);
    expectEveryOrder([], [december, decemberToo], expected);
    const result = run([], [december, decemberToo], TODAY);
    expect(result).toHaveLength(2);
    for (const event of result) {
      expect(event.mergedIds).toEqual([]);
      expect(event.evidence).toHaveLength(1);
    }
  });

  it('survive a second run, and the second run changes nothing', () => {
    const once = run([], [december, decemberToo], TODAY);
    expect(run(once, unchanged([december, decemberToo]), TODAY)).toEqual(once);
    expect(run(once, unchanged([decemberToo, december]), LATER)).toEqual(once);
    expect(run(once, [], LATER)).toEqual(once);
  });

  it('are listed between a new event and a stored event no sighting belongs with', () => {
    const old = stored(
      spec(SEV1, 'src-101', 'old-1'),
      { title: 'Harbor festival talk', date: '2026-12-14', eventUrl: PAGE },
      '2026-11-02',
    );
    const created = fresh([december], TODAY);
    const expected = byId([listing(old, created.id), listing(created, old.id)]);
    expectEveryOrder([old], [december], expected);
  });

  it('are listed between two stored events, with or without sightings', () => {
    const one = stored(
      spec(SEV1, 'src-101', 'old-1'),
      { title: 'Harbor festival talk', date: '2026-12-14' },
      '2026-11-02',
    );
    const two = stored(
      spec(SEV2, 'src-102', 'old-2'),
      { title: 'Harbor festival talk', date: '2026-12' },
      '2026-11-03',
    );
    const expected = byId([listing(one, two.id), listing(two, one.id)]);
    expectEveryOrder([one, two], [], expected);
  });

  it('are worked out on the events after the sightings are applied', () => {
    // The stored event says January. A sighting moves it to a December day; the new December
    // event is a possible pair with the updated event, though not with what was stored.
    const old = stored(
      spec(SEV1, 'src-101', 'old-1'),
      { title: 'Harbor festival talk', date: '2027-01', eventUrl: PAGE },
      '2026-11-02',
    );
    const move = sighting(spec(EV3, 'src-003', 'item-3'), { eventUrl: PAGE, date: '2026-12-14' });
    const updated = joined([old], [move], TODAY);
    const created = fresh([december], TODAY);
    const expected = byId([listing(updated, created.id), listing(created, updated.id)]);
    expectEveryOrder([old], [move, december], expected);
  });

  it('a listing already there stays, though the facts are no longer a possible pair', () => {
    const one = stored(spec(SEV1, 'src-101', 'old-1'), { ...TALK, eventUrl: PAGE }, '2026-11-02');
    const two = stored(spec(SEV2, 'src-102', 'old-2'), READING, '2026-11-03');
    const listedOne = listing(one, two.id);
    const listedTwo = listing(two, one.id);
    const seen = sighting(spec(EV1, 'src-001', 'item-1'), { eventUrl: PAGE, venue: 'Quay Annex' });
    const expected = byId([joined([listedOne], [seen], TODAY), listedTwo]);
    expectEveryOrder([listedOne, listedTwo], [seen], expected);
    for (const event of expected) expect(event.possibleDuplicateOf).toHaveLength(1);
  });

  it('a same pair is not listed as possible', () => {
    const one = sighting(spec(EV1, 'src-001', 'item-1'), { ...TALK, eventUrl: PAGE });
    const two = sighting(spec(EV2, 'src-002', 'item-2'), { ...TALK, eventUrl: PAGE });
    const [event] = run([], [one, two], TODAY);
    expect(event?.possibleDuplicateOf).toEqual([]);
  });
});

describe('nothing depends on a clock (criterion 10, rule 12)', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  const scenario = (): string => {
    const old = stored(spec(SEV1, 'src-101', 'old-1'), { ...TALK, eventUrl: PAGE }, '2026-11-02');
    const other = stored(spec(SEV2, 'src-102', 'old-2'), READING, '2026-11-03');
    const sightings = [
      sighting(spec(EV1, 'src-001', 'item-1', { publishedAt: AT_9 }), {
        eventUrl: PAGE,
        startTime: '18:30',
        date: '2026-12-14',
      }),
      sighting(spec(EV2, 'src-002', 'item-2'), { title: 'Harbor festival talk', date: '2026-12' }),
      sighting(spec(EV4, 'src-004', 'item-4', { publishedAt: AT_6 }), {
        title: 'Quay lantern walk',
        registrationUrl: TICKETS,
      }),
    ];
    return encodeEventsFile(run([old, other], sightings, TODAY));
  };

  it('gives the same bytes under a fake clock set far away and a changed environment', () => {
    vi.useFakeTimers({ now: new Date('2099-06-30T23:59:59.000Z') });
    const far = scenario();
    vi.setSystemTime(new Date('1971-01-01T00:00:00.000Z'));
    vi.stubEnv('TZ', 'Etc/GMT-14');
    vi.stubEnv('CIVIC_DRY_RUN', '1');
    vi.stubGlobal('fetch', () => {
      throw new Error('matching must not use the network');
    });
    const near = scenario();
    expect(near).toBe(far);
    expect(near).not.toContain('2099');
    expect(near).not.toContain('1971');
  });

  it('dates new events and history with the given today, not the clock', () => {
    vi.useFakeTimers({ now: new Date('2099-06-30T23:59:59.000Z') });
    const old = stored(spec(SEV1, 'src-101', 'old-1'), { ...TALK, eventUrl: PAGE }, '2026-11-02');
    const move = sighting(spec(EV1, 'src-001', 'item-1'), { eventUrl: PAGE, venue: 'Quay Annex' });
    const reading = sighting(spec(EV2, 'src-002', 'item-2'), READING);
    const result = run([old], [move, reading], LATER);
    const created = result.find((event) => event.id === idOf('src-002', 'item-2'));
    expect(created?.firstSeen).toBe(LATER);
    const updated = result.find((event) => event.id === old.id);
    expect(updated?.changeHistory.map((change) => change.on)).toEqual([LATER]);
  });
});
