// Gaps in the matching suite (docs/decisions/0019) found while implementing it: the cost of a
// run's few hundred sightings and stored events in one round (rule 12), linear handling of long
// fetched text (C12), an event that only looks the same as another once built (rules 6 and 7),
// and the broken preconditions the module handles safely: two sightings with one evidence id,
// an evidence id of the wrong form, and a `today` that is not a date. The cost tests rely on the
// default 5-second test timeout, as tests/unit/subject.keywords-cost.extra.test.ts does. Every
// value is invented; hosts are under .example.
import { describe, expect, it } from '@effect/vitest';

import {
  comparableUrl,
  likeness,
  titleWords,
  type Sighting,
} from '../../src/domain/event-match.js';
import { encodeEventsFile, type EventRecord } from '../../src/domain/events.js';
import { decodeEventsSuccess } from '../support/event-checks.js';
import {
  expectedResult,
  facts,
  run,
  sighting,
  stored,
  unchanged,
  type EvidenceSpec,
} from '../support/match-checks.js';

const TODAY = '2026-12-07';
const LATER = '2026-12-21';

/** An evidence id of the right form, distinct for each tag and number. */
const evidenceIdOf = (tag: string, n: number): string =>
  `ev-${tag}${n.toString(16).padStart(24 - tag.length, '0')}`;

const spec = (
  id: string,
  source: string,
  itemKey: string,
  more: Partial<EvidenceSpec> = {},
): EvidenceSpec => ({ id, source, itemKey, ...more });

const roundTrips = (result: ReadonlyArray<EventRecord>): void => {
  expect(decodeEventsSuccess(JSON.parse(encodeEventsFile(result)))).toEqual(result);
};

// ---------------------------------------------------------------------------------------

const WORDS = ['harbor', 'lantern', 'quay', 'regatta', 'reading', 'rowing', 'boathouse', 'circle'];
const CITIES = ['Harborvale', 'Old Quay', 'Lantern Point'];

/** Titles of three pool words, so that alike titles, possible pairs and merges are common. */
const titleOf = (n: number): string =>
  `${WORDS[n % 8] ?? ''} ${WORDS[(n * 3 + 1) % 8] ?? ''} ${WORDS[(n * 5 + 2) % 8] ?? ''} talk`;

const dayOf = (n: number): string | null =>
  n % 5 === 0 ? null : n % 7 === 0 ? '2026-12' : `2026-12-${String(10 + (n % 9))}`;

describe('a run of a few hundred sightings and stored events, in one round (rule 12)', () => {
  const events = Array.from({ length: 300 }, (_, n) =>
    stored(
      spec(evidenceIdOf('e', n), `src-e${String(n)}`, `old-${String(n)}`),
      {
        title: titleOf(n),
        date: dayOf(n),
        city: n % 4 === 0 ? null : (CITIES[n % 3] ?? null),
        eventUrl: n % 6 === 0 ? `https://club${String(n % 40)}.harborvale.example/e` : null,
      },
      '2026-11-02',
    ),
  );
  const sightings = Array.from({ length: 300 }, (_, n) =>
    sighting(
      spec(evidenceIdOf('a', n), `src-s${String(n)}`, `item-${String(n)}`, {
        publishedAt: `2026-12-01T${String(n % 24).padStart(2, '0')}:00:00.000Z`,
      }),
      {
        title: titleOf(n + 3),
        date: dayOf(n + 1),
        city: n % 3 === 0 ? null : (CITIES[n % 3] ?? null),
        registrationUrl:
          n % 4 === 0 ? `https://tickets${String(n % 50)}.harborvale.example/t` : null,
        eventUrl: n % 9 === 0 ? `https://club${String(n % 40)}.harborvale.example/e` : null,
      },
    ),
  );

  it('300 stored events and 300 sightings finish inside the test timeout, and the result decodes', () => {
    const result = run(events, sightings, TODAY);
    roundTrips(result);
    const held = new Set(result.flatMap((event) => event.evidence));
    for (const one of sightings) expect(held.has(one.evidence.id)).toBe(true);
    // The scenario merges and lists, so the cost measured is the cost of real work.
    expect(result.length).toBeLessThan(events.length + sightings.length);
    expect(result.some((event) => event.possibleDuplicateOf.length > 0)).toBe(true);
  });

  it('is one round: events that only look the same once built are listed, not merged', () => {
    const result = run(events, sightings, TODAY);
    expect(result).toEqual(expectedResult(events, sightings, TODAY));
    const sameButApart = result.flatMap((a) =>
      result.filter((b) => a.id < b.id && likeness(a, b) === 'same').map((b) => [a, b] as const),
    );
    // The one-round model above is matched exactly, so no event built in this call was merged
    // again. Pairs that are the same but apart remain, each listed for a person (rule 7).
    expect(sameButApart.length).toBeGreaterThan(0);
    for (const [a, b] of sameButApart) {
      expect(a.possibleDuplicateOf).toContain(b.id);
      expect(b.possibleDuplicateOf).toContain(a.id);
    }
    // The second run compares no sighting (each is attached and unchanged) and changes nothing.
    expect(run(result, unchanged(sightings), LATER)).toEqual(result);
  });
});

describe('long fetched text is handled in time linear in its length (C12)', () => {
  it('titleWords splits a title of 400 000 distinct words', () => {
    // No function word begins with q, so every word counts.
    const many = Array.from({ length: 400_000 }, (_, n) => `q${n.toString(36)}`).join(' ');
    expect(titleWords(many).size).toBe(400_000);
  });

  it('likeness compares two titles of 200 000 distinct words each', () => {
    const one = Array.from({ length: 200_000 }, (_, n) => `q${n.toString(36)}`).join(' ');
    const other = Array.from({ length: 200_000 }, (_, n) => `v${n.toString(36)}`).join(' ');
    expect(likeness(facts({ title: one }), facts({ title: other }))).toBe('different');
    expect(likeness(facts({ title: one }), facts({ title: one }))).toBe('possible');
  });

  it('comparableUrl gives null for an address of a million characters, and cuts slashes at the limit', () => {
    const host = 'https://rowing.harborvale.example';
    expect(comparableUrl(`${host}/talk${'/'.repeat(1_000_000)}`)).toBeNull();
    // 2000 characters in all: a path of slashes, a segment, and slashes again.
    const fill = 2000 - host.length - 'talk'.length;
    const atLimit = `${host}${'/'.repeat(fill - 900)}talk${'/'.repeat(900)}`;
    expect(atLimit).toHaveLength(2000);
    expect(comparableUrl(atLimit)).toBe(`${host}${'/'.repeat(fill - 900)}talk`);
  });
});

// ---------------------------------------------------------------------------------------

describe('an event that only looks the same as another once built (rules 6 and 7)', () => {
  // x1 and x2 share a ticket address and make X, which learns the day from one and the city
  // from the other. `full` knows the day and the city with an alike title and no address: it is
  // only a possible pair with each of x1 and x2, so it makes an event of its own. X and that
  // event are the same, but there is one round: they are listed on each other, not merged.
  const TICKETS = 'https://tickets.harborvale.example/festival-talk';
  const x1 = sighting(
    spec(evidenceIdOf('a1', 1), 'src-001', 'item-1', { publishedAt: '2026-12-01T06:00:00.000Z' }),
    { title: 'Harbor festival talk', date: '2026-12-14', registrationUrl: TICKETS },
  );
  const x2 = sighting(
    spec(evidenceIdOf('a2', 2), 'src-002', 'item-2', { publishedAt: '2026-12-01T09:00:00.000Z' }),
    { title: 'Harbor festival talk', city: 'Harborvale', registrationUrl: TICKETS },
  );
  const full = sighting(
    spec(evidenceIdOf('a3', 3), 'src-003', 'item-3', { publishedAt: '2026-12-01T18:30:00.000Z' }),
    { title: 'The harbor festival talk evening', date: '2026-12-14', city: 'Harborvale' },
  );
  const all = [x1, x2, full];

  it('lists the pair on both events and does not merge it, in any order', () => {
    const result = run([], all, TODAY);
    expect(result).toEqual(expectedResult([], all, TODAY));
    expect(run([], [...all].reverse(), TODAY)).toEqual(result);
    expect(result).toHaveLength(2);
    const [a, b] = result;
    if (a === undefined || b === undefined) throw new Error('two events expected');
    expect(likeness(a, b)).toBe('same');
    expect(a.possibleDuplicateOf).toEqual([b.id]);
    expect(b.possibleDuplicateOf).toEqual([a.id]);
    for (const event of result) expect(event.mergedIds).toEqual([]);
    roundTrips(result);
  });

  it('a second call changes nothing', () => {
    const once = run([], all, TODAY);
    expect(run(once, unchanged(all), TODAY)).toEqual(once);
    expect(run(once, unchanged([...all].reverse()), LATER)).toEqual(once);
  });
});

// ---------------------------------------------------------------------------------------

// ---------------------------------------------------------------------------------------

describe('broken preconditions are handled safely and in any order', () => {
  const PAGE = 'https://rowing.harborvale.example/events/festival-talk';
  const DUPLICATE = evidenceIdOf('d', 1);
  const old = stored(
    spec(evidenceIdOf('c', 1), 'src-101', 'old-1'),
    { title: 'Harbor festival talk', date: '2026-12-14', eventUrl: PAGE },
    '2026-11-02',
  );

  it('two sightings with one evidence id, alike in every key of rule 6, are applied in a fixed order', () => {
    // Same instant, same address, same id: only the whole sighting tells them apart.
    const more = {
      publishedAt: '2026-12-01T09:00:00.000Z',
      url: 'https://news.harborvale.example/a',
    };
    const hall = sighting(spec(DUPLICATE, 'src-001', 'item-1', more), {
      eventUrl: PAGE,
      venue: 'Lantern Hall',
    });
    const gallery = sighting(spec(DUPLICATE, 'src-001', 'item-1', more), {
      eventUrl: PAGE,
      venue: 'Boathouse Gallery',
    });
    const forward = run([old], [hall, gallery], TODAY);
    expect(run([old], [gallery, hall], TODAY)).toEqual(forward);
    expect(forward).toHaveLength(1);
    expect(forward[0]?.evidence).toContain(DUPLICATE);
    roundTrips(forward);
  });

  it('two sightings with one evidence id that are not alike end in one event', () => {
    const talk = sighting(spec(DUPLICATE, 'src-001', 'item-1'), {
      title: 'Harbor festival talk',
      eventUrl: PAGE,
    });
    const reading = sighting(spec(DUPLICATE, 'src-001', 'item-1'), {
      title: 'Reading circle night',
      date: '2027-01-09',
      city: 'Old Quay',
    });
    const forward = run([old], [talk, reading], TODAY);
    expect(run([old], [reading, talk], TODAY)).toEqual(forward);
    const holders = forward.filter((event) => event.evidence.includes(DUPLICATE));
    expect(holders).toHaveLength(1);
    // They are one entry, so they join one group with `old` and both are applied to it: the
    // reading's day replaces the stored one, with its history entry.
    const [event] = holders;
    expect(event?.id).toBe(old.id);
    expect([event?.date, event?.city]).toEqual(['2027-01-09', 'Old Quay']);
    expect(event?.changeHistory).toContainEqual({
      on: TODAY,
      field: 'date',
      from: '2026-12-14',
      to: '2027-01-09',
    });
    roundTrips(forward);
  });

  it('a sighting whose evidence id has the wrong form is left out', () => {
    const odd: Sighting = sighting(spec('ev-not-an-id', 'src-001', 'item-1'), {
      title: 'Reading circle night',
    });
    const good = sighting(spec(evidenceIdOf('a', 7), 'src-002', 'item-2'), {
      eventUrl: PAGE,
      venue: 'Quay Annex',
    });
    const result = run([old], [odd, good], TODAY);
    expect(result).toEqual(run([old], [good], TODAY));
    roundTrips(result);
  });

  it('a today that is not a date applies nothing and returns the stored events as they were', () => {
    const other = stored(
      spec(evidenceIdOf('c', 2), 'src-102', 'old-2'),
      { title: 'Harbor festival talk', date: '2026-12' },
      '2026-11-03',
    );
    const move = sighting(spec(evidenceIdOf('a', 8), 'src-003', 'item-3'), {
      eventUrl: PAGE,
      venue: 'Quay Annex',
    });
    const fresh = sighting(spec(evidenceIdOf('a', 9), 'src-004', 'item-4'), {
      title: 'Reading circle night',
    });
    const expected = [old, other].sort((x, z) => (x.id < z.id ? -1 : 1));
    for (const today of ['', 'not a date', '2026-13-01', '2026-12', '07/12/2026']) {
      expect(run([other, old], [move, fresh], today), today).toEqual(expected);
    }
  });
});
