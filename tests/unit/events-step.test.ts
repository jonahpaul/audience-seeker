// Rules 5 to 8 and 16 of docs/decisions/0021 on the pure step, eventsStep, as amended by "Added
// after the review": a sighting is changed when its entry has no stored signal or the stored
// signal's content hash differs from the record's (eventsStep has no `added` or `changed` input);
// events through applySightings (rule 6); which signals are stored, replaced, kept and dropped
// (rule 7 as amended); and what each event's scored entries are (rule 8). The seeded properties
// of criterion 16 are in tests/property/events-step.property.test.ts; the run around the step is
// in tests/integration/run.events*.
//
// Expected records are built with the real functions of 0017, 0019 and 0020 (createEvent,
// attachEvidence, applySightings, rescore), and each test also states the literal score, status,
// date or stored signal the rule gives.
//
// Every value is invented; hosts are under .example.
import { describe, expect, it, vi } from '@effect/vitest';

import { applySightings, type Sighting } from '../../src/domain/event-match.js';
import { rescore } from '../../src/domain/event-score.js';
import type { EventSignal } from '../../src/domain/event-signal.js';
import type { EventsConfig } from '../../src/domain/events-config.js';
import {
  attachEvidence,
  createEvent,
  eventId,
  type EventFacts,
  type EventRecord,
} from '../../src/domain/events.js';
import type { Evidence } from '../../src/domain/records.js';
import type { StoredSignal } from '../../src/domain/signals.js';
import { eventsStep, type ReadSignal } from '../../src/pipeline/events-step.js';
import { asSourceId } from '../support/config-checks.js';
import { rescoreAll, scoredItemOf } from '../support/events-run.js';
import { byId, facts } from '../support/match-checks.js';
import { evId, hashOf } from '../support/score-checks.js';
import { asUnknown, deepFreeze } from '../support/state-checks.js';

const TODAY = '2026-12-07';
const EVENT_DATE = '2026-12-14';
/** A content hash that no record of these tests has: the hash of an earlier version. */
const OLD_HASH = hashOf(900);

const CONFIG: EventsConfig = deepFreeze({
  windowDays: 120,
  officeEnds: null,
  places: [],
  ticketHosts: [],
  videoHosts: [],
  listingSources: [],
});

/** An evidence record of its own source, host and content: independent of every other n. */
const record = (n: number, fields: Partial<Evidence> = {}): Evidence =>
  deepFreeze({
    id: evId(n),
    source: asSourceId(`src-${String(n)}`),
    authority: 'major_news',
    itemKey: `item-${String(n)}`,
    url: `https://feed${String(n)}.harborvale.example/a`,
    title: `Harbor notice ${String(n)}`,
    publishedAt: '2026-12-01T09:00:00.000Z',
    firstSeen: '2026-12-01',
    match: 'name',
    excerpt: 'Mara Quill will speak at the harbor.',
    contentHash: hashOf(n),
    ...fields,
  });

const signal = (
  change: Partial<EventFacts> = {},
  extra: Partial<Omit<EventSignal, 'facts'>> = {},
): EventSignal =>
  deepFreeze({
    facts: facts({ date: EVENT_DATE, city: 'Harborvale', ...change }),
    wording: 'plain',
    attributed: false,
    notice: null,
    ...extra,
  });

/** A stored signal of `evidence`, read from its present content unless the hash is given. */
const stored = (evidence: Evidence, extra: Partial<Omit<StoredSignal, 'id'>> = {}): StoredSignal =>
  deepFreeze({
    id: evidence.id,
    contentHash: evidence.contentHash,
    wording: 'plain',
    attributed: false,
    livestream: false,
    notice: null,
    ...extra,
  });

/** A stored signal read from an earlier version of the entry. */
const storedOld = (
  evidence: Evidence,
  extra: Partial<Omit<StoredSignal, 'id' | 'contentHash'>> = {},
): StoredSignal => stored(evidence, { ...extra, contentHash: OLD_HASH });

const readOf = (evidence: Evidence, one: EventSignal): ReadSignal =>
  deepFreeze({ evidenceId: evidence.id, signal: one });

/** An event created from the first record on an earlier day, the others attached. */
const eventOf = (
  records: ReadonlyArray<Evidence>,
  change: Partial<EventFacts> = {},
): EventRecord => {
  const [first, ...rest] = records;
  if (first === undefined) throw new Error('an event needs a record');
  const input = {
    evidence: first,
    facts: facts({ date: EVENT_DATE, city: 'Harborvale', ...change }),
    today: '2026-12-01',
  };
  let event = createEvent(deepFreeze(input));
  for (const other of rest) event = attachEvidence(event, other.id);
  return deepFreeze(event);
};

/** The event brought up to date with its stored signals, as a previous run would leave it. */
const upToDate = (
  event: EventRecord,
  evidence: ReadonlyArray<Evidence>,
  signals: ReadonlyArray<StoredSignal>,
  today = '2026-12-01',
): EventRecord => deepFreeze(rescoreAll([event], evidence, signals, today, null)[0] ?? event);

interface StepInput {
  readonly config: EventsConfig;
  readonly today: string;
  readonly events: ReadonlyArray<EventRecord>;
  readonly signals: ReadonlyArray<StoredSignal>;
  readonly evidence: ReadonlyArray<Evidence>;
  readonly read: ReadonlyArray<ReadSignal>;
  readonly unread: ReadonlyArray<string>;
}

interface StepOutput {
  readonly events: ReadonlyArray<EventRecord>;
  readonly signals: ReadonlyArray<StoredSignal>;
}

/** eventsStep on frozen input. */
const step = (input: Partial<StepInput>): StepOutput => {
  const full: StepInput = {
    config: CONFIG,
    today: TODAY,
    events: [],
    signals: [],
    evidence: [],
    read: [],
    unread: [],
    ...input,
  };
  return eventsStep(deepFreeze(full));
};

const only = (events: ReadonlyArray<EventRecord>): EventRecord => {
  expect(events).toHaveLength(1);
  const [event] = events;
  if (event === undefined) throw new Error('expected one event');
  return event;
};

const sightingOf = (evidence: Evidence, one: EventSignal, changed: boolean): Sighting => ({
  evidence,
  facts: one.facts,
  changed,
});

// ---------------------------------------------------------------------------------------

describe('rules 5 and 6 as amended: changed means no stored signal or another hash', () => {
  it('a new entry with a signal: one new event, its signal stored with the hash, scored', () => {
    const a = record(1);
    const read = signal({}, { attributed: true });
    const result = step({ evidence: [a], read: [readOf(a, read)] });

    const event = only(result.events);
    expect(event.id).toBe(String(asUnknown(eventId(a.source, a.itemKey))));
    expect(event.evidence).toEqual([a.id]);
    expect(event.firstSeen).toBe(TODAY);
    expect(event.date).toBe(EVENT_DATE);
    // A major_news entry that says the organizer announced it: 75, probable.
    expect(event.score).toBe(75);
    expect(event.status).toBe('probable');
    const signals = [stored(a, { attributed: true })];
    expect(result.signals).toEqual(signals);
    expect(result.signals[0]?.contentHash).toBe(hashOf(1));

    const applied = applySightings({
      events: [],
      sightings: [sightingOf(a, read, true)],
      today: TODAY,
    });
    expect(result.events).toEqual(rescoreAll(applied, [a], signals, TODAY, null));
  });

  it('an entry of a stored event whose stored signal has its hash: not applied', () => {
    const a = record(1);
    const signals = [stored(a)];
    const before = upToDate(eventOf([a]), [a], signals);
    const read = signal({ date: '2026-12-15' });
    const result = step({ events: [before], signals, evidence: [a], read: [readOf(a, read)] });
    expect(only(result.events).date).toBe(EVENT_DATE);
    expect(result.events).toEqual([before]);
    expect(result.signals).toEqual(signals);
  });

  it('the same entry whose stored signal has another hash: applied, the history says so', () => {
    const a = record(1);
    const signals = [storedOld(a)];
    const before = upToDate(eventOf([a]), [a], signals);
    const read = signal({ date: '2026-12-15' });
    const result = step({ events: [before], signals, evidence: [a], read: [readOf(a, read)] });
    const event = only(result.events);
    expect(event.id).toBe(before.id);
    expect(event.date).toBe('2026-12-15');
    expect(event.changeHistory).toContainEqual({
      on: TODAY,
      field: 'date',
      from: EVENT_DATE,
      to: '2026-12-15',
    });
    expect(result.signals).toEqual([stored(a)]);
    const applied = applySightings({
      events: [before],
      sightings: [sightingOf(a, read, true)],
      today: TODAY,
    });
    expect(result.events).toEqual(rescoreAll(applied, [a], [stored(a)], TODAY, null));
  });

  it('an entry of a stored event with no stored signal: applied (a lost signals file)', () => {
    const a = record(1);
    const before = upToDate(eventOf([a]), [a], []);
    const read = signal({ startTime: '19:30', timeZone: 'Etc/UTC' });
    const result = step({ events: [before], evidence: [a], read: [readOf(a, read)] });
    const event = only(result.events);
    expect(event.id).toBe(before.id);
    expect(event.startTime).toBe('19:30');
    expect(result.signals).toEqual([stored(a)]);
  });

  it('a new entry joins the stored event it is the same as', () => {
    const a = record(1);
    const b = record(2);
    const signals = [stored(a)];
    const before = upToDate(eventOf([a]), [a], signals);
    const result = step({
      events: [before],
      signals,
      evidence: [a, b],
      read: [readOf(b, signal())],
    });
    const event = only(result.events);
    expect(event.id).toBe(before.id);
    expect(event.evidence).toEqual([a.id, b.id].sort());
    expect(result.signals).toEqual([stored(a), stored(b)].sort((x, y) => (x.id < y.id ? -1 : 1)));
  });

  it('an entry with no signal of this run is no sighting: no event is made for it', () => {
    const a = record(1);
    const result = step({ evidence: [a], unread: [a.id] });
    expect(result.events).toEqual([]);
    expect(result.signals).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------

describe('rule 7 as amended: which signals are stored', () => {
  const a = record(1);
  const read = signal({}, { attributed: true });
  const fromRead = stored(a, { attributed: true });
  const olderSameHash = stored(a, { wording: 'hedged' });
  const olderOtherHash = storedOld(a, { wording: 'hedged' });
  const inEvent = upToDate(eventOf([a]), [a], [olderSameHash]);

  const ROWS: ReadonlyArray<readonly [string, Partial<StepInput>, StoredSignal]> = [
    ['no stored signal: the read one, with the record’s hash', {}, fromRead],
    [
      'in an event, a stored signal of another hash: replaced, with the record’s hash',
      { events: [inEvent], signals: [olderOtherHash] },
      fromRead,
    ],
    [
      'in no event, a stored signal of another hash: replaced',
      { signals: [olderOtherHash] },
      fromRead,
    ],
    [
      'in an event, a stored signal of the same hash: the stored one stays',
      { events: [inEvent], signals: [olderSameHash] },
      olderSameHash,
    ],
    [
      'in no event, a stored signal of the same hash: the stored one stays',
      { signals: [olderSameHash] },
      olderSameHash,
    ],
  ];
  for (const [label, input, expected] of ROWS) {
    it(label, () => {
      const result = step({ evidence: [a], read: [readOf(a, read)], ...input });
      expect(result.signals).toEqual([expected]);
    });
  }

  it('the kept signal is the one that scores: a hedged report scores 25, not 75', () => {
    const result = step({
      events: [inEvent],
      signals: [olderSameHash],
      evidence: [a],
      read: [readOf(a, read)],
    });
    expect(only(result.events).score).toBe(25);
  });

  it('livestream is true when the read facts hold a livestream address', () => {
    const s = record(3, {
      authority: 'subject_first_party',
      url: 'https://streamhall.example/live/harbor-talk',
    });
    const live = signal({ livestreamUrl: 'https://streamhall.example/live/harbor-talk' });
    const result = step({ evidence: [s], read: [readOf(s, live)] });
    expect(result.signals).toEqual([stored(s, { livestream: true })]);
    // 0020: a subject's own scheduled stream scores 90.
    expect(only(result.events).score).toBe(90);
  });

  it('read with no signal, the hashes differ: the stored signal is lost; the record stays', () => {
    const office = record(1, { authority: 'official_office' });
    const report = record(2);
    const signals = [storedOld(office), stored(report)];
    const before = upToDate(eventOf([office, report]), [office, report], signals);
    expect(before.score).toBe(100);
    expect(before.status).toBe('confirmed');
    const result = step({
      events: [before],
      signals,
      evidence: [office, report],
      unread: [office.id],
    });
    expect(result.signals).toEqual([stored(report)]);
    const event = only(result.events);
    expect(event.evidence).toEqual([office.id, report.id].sort());
    expect(event.score).toBe(55);
    expect(event.status).toBe('lead_only');
    expect(event.changeHistory).toContainEqual({
      on: TODAY,
      field: 'status',
      from: 'confirmed',
      to: 'lead_only',
    });
  });

  it('read with no signal, the hashes are equal: the stored signal stays', () => {
    const office = record(1, { authority: 'official_office' });
    const signals = [stored(office)];
    const before = upToDate(eventOf([office]), [office], signals, TODAY);
    const result = step({ events: [before], signals, evidence: [office], unread: [office.id] });
    expect(result.signals).toEqual(signals);
    expect(result.events).toEqual([before]);
  });

  it('not read in this run: the stored signal stays, even with another hash', () => {
    const office = record(1, { authority: 'official_office' });
    const signals = [storedOld(office)];
    const before = upToDate(eventOf([office]), [office], signals, TODAY);
    const result = step({ events: [before], signals, evidence: [office] });
    expect(result.signals).toEqual(signals);
    expect(only(result.events).score).toBe(100);
    expect(result.events).toEqual([before]);
  });

  it('a stored signal whose id is not in the evidence file is dropped', () => {
    const gone = record(9, { authority: 'official_office' });
    const signals = [stored(a), stored(gone)];
    const result = step({ signals, evidence: [a] });
    expect(result.signals).toEqual([stored(a)]);
  });
});

// ---------------------------------------------------------------------------------------

describe('rule 8: every event is rescored from its evidence that has a stored signal', () => {
  it('an event no sighting touched is rescored: status and its history entry follow', () => {
    const office = record(1, { authority: 'official_office' });
    const stale = eventOf([office]);
    expect(stale.status).toBe('lead_only');
    const result = step({ events: [stale], signals: [stored(office)], evidence: [office] });
    const event = only(result.events);
    expect(event.score).toBe(100);
    expect(event.status).toBe('confirmed');
    expect(event.changeHistory).toEqual([
      { on: TODAY, field: 'status', from: 'lead_only', to: 'confirmed' },
    ]);
  });

  it('an evidence record without a stored signal is left out', () => {
    const office = record(1, { authority: 'official_office' });
    const report = record(2);
    const result = step({
      events: [eventOf([office, report])],
      signals: [stored(report)],
      evidence: [office, report],
    });
    expect(only(result.events).score).toBe(55);
  });

  it('an evidence id that is not in the evidence file is left out, and so is its signal', () => {
    const office = record(1, { authority: 'official_office' });
    const report = record(2);
    const result = step({
      events: [eventOf([report, office])],
      signals: [stored(office), stored(report)],
      evidence: [report],
    });
    expect(only(result.events).score).toBe(55);
    expect(result.signals).toEqual([stored(report)]);
  });

  // Two plain reports of 55 each corroborate to 70 only when independent (0020, rule 5):
  // different sources, different known hosts, different content.
  const first = record(1, { url: 'https://News.Harborvale.example/a' });
  const ROWS: ReadonlyArray<readonly [string, Evidence, number]> = [
    ['independent', record(2), 70],
    ['the same host in another case', record(2, { url: 'https://news.harborvale.example/b' }), 55],
    ['an unknown host (no address)', record(2, { url: null }), 55],
    ['an address that is not one', record(2, { url: 'not an address' }), 55],
    ['the same content hash', record(2, { contentHash: first.contentHash }), 55],
    ['the same source', record(2, { source: first.source }), 55],
  ];
  for (const [label, second, score] of ROWS) {
    it(`source, host and content hash come from the record: ${label} scores ${String(score)}`, () => {
      const result = step({
        events: [eventOf([first, second])],
        signals: [stored(first), stored(second)],
        evidence: [first, second],
      });
      expect(only(result.events).score).toBe(score);
    });
  }

  it('the content hash scored is the record’s, not the one the stored signal was read from', () => {
    // The second stored signal was read from content equal to the first record's, but the record
    // now has its own content and is read in this step (so it is not stale): its signal is
    // replaced with the record's hash, and the two are independent and corroborate.
    const second = record(2);
    const result = step({
      events: [eventOf([first, second])],
      signals: [stored(first), stored(second, { contentHash: first.contentHash })],
      evidence: [first, second],
      read: [readOf(second, signal())],
    });
    expect(result.signals.find((one) => one.id === second.id)?.contentHash).toBe(
      second.contentHash,
    );
    expect(only(result.events).score).toBe(70);
  });

  it('authority comes from the record, the rest of the item from the stored signal', () => {
    const report = record(1, { authority: 'wire' });
    const hedged = step({
      events: [eventOf([report])],
      signals: [stored(report, { wording: 'hypothetical' })],
      evidence: [report],
    });
    // A wire entry scores 75; hypothetical wording takes 50 off.
    expect(only(hedged.events).score).toBe(25);
  });

  for (const [officeLater, status] of [
    [true, 'cancelled'],
    [false, 'confirmed'],
  ] as const) {
    it(`the publication instant decides the latest first-party entry: ${status}`, () => {
      const early = '2026-12-01T09:00:00.000Z';
      const late = '2026-12-03T09:00:00.000Z';
      const office = record(1, {
        authority: 'official_office',
        publishedAt: officeLater ? late : early,
      });
      const organizer = record(2, {
        authority: 'organizer_first_party',
        publishedAt: officeLater ? early : late,
      });
      const result = step({
        events: [eventOf([office, organizer])],
        signals: [stored(office, { notice: 'cancelled' }), stored(organizer)],
        evidence: [office, organizer],
      });
      expect(only(result.events).status).toBe(status);
    });
  }

  for (const [officeEnds, score] of [
    [null, 100],
    ['2026-12-15', 100],
    ['2026-12-14', 55],
    ['2026-12-10', 55],
  ] as const) {
    it(`office_ends ${String(officeEnds)} reaches the score: ${String(score)}`, () => {
      const office = record(1, { authority: 'official_office' });
      const result = step({
        config: { ...CONFIG, officeEnds },
        events: [eventOf([office])],
        signals: [stored(office)],
        evidence: [office],
      });
      expect(only(result.events).score).toBe(score);
    });
  }

  it('the run’s day reaches the status: an event dated before it is past', () => {
    const office = record(1, { authority: 'official_office' });
    const signals = [stored(office)];
    const before = upToDate(eventOf([office], { date: '2026-12-06' }), [office], signals);
    const result = step({ events: [before], signals, evidence: [office] });
    const event = only(result.events);
    expect(event.status).toBe('past');
    const items = [scoredItemOf(office, stored(office))];
    expect(event).toEqual(rescore(before, items, { today: TODAY, officeEnds: null }));
  });
});

// ---------------------------------------------------------------------------------------

describe('the result', () => {
  it('both lists are sorted by id', () => {
    const records = [record(5), record(2), record(7), record(3)];
    const result = step({
      evidence: records,
      read: records.map((one, i) =>
        readOf(one, signal({ date: `2026-12-1${String(i)}`, title: `Harbor talk ${String(i)}` })),
      ),
    });
    const eventIds = result.events.map((event) => event.id);
    expect(eventIds).toEqual([...eventIds].sort());
    const signalIds = result.signals.map((one) => one.id);
    expect(signalIds).toEqual([...signalIds].sort());
    expect(signalIds).toHaveLength(4);
    expect(byId(result.events)).toEqual(result.events);
  });

  it('a second step over the result with the same reads changes nothing', () => {
    const office = record(1, { authority: 'official_office' });
    const report = record(2);
    const input: Partial<StepInput> = {
      events: [eventOf([office])],
      signals: [storedOld(office)],
      evidence: [office, report],
      read: [readOf(office, signal({ startTime: '18:30', timeZone: 'Etc/UTC' }))],
      unread: [report.id],
    };
    const once = step(input);
    const again = step({ ...input, events: once.events, signals: once.signals });
    expect(again).toEqual(once);
  });
});

// After the reviewer confirmed the fixes: while an evidence record of an event has a stored
// signal whose hash differs from the record's (after this run's reads), the event's score and
// status stay as stored, apart from `past` once its date has passed.

describe('a stale signal freezes its event’s score and status', () => {
  const office = record(1, { authority: 'official_office' });
  // Stored as a previous run left it after reading a cancellation whose signal was not stored:
  // cancelled. The stale stored signal (old hash, no notice) alone would give confirmed, 100.
  const cancelled = upToDate(
    eventOf([office]),
    [office],
    [stored(office, { notice: 'cancelled' })],
  );
  const stale = [storedOld(office)];

  it('fixture check: the stored event is cancelled, and its stale signal would give confirmed', () => {
    expect(cancelled.status).toBe('cancelled');
    const fromStale = rescoreAll([cancelled], [office], stale, TODAY, null)[0];
    expect(fromStale?.status).toBe('confirmed');
    expect(fromStale?.score).toBe(100);
  });

  it('nothing read: score, status and history stay as stored', () => {
    const result = step({ events: [cancelled], signals: stale, evidence: [office] });
    expect(result.events).toEqual([cancelled]);
    expect(result.signals).toEqual(stale);
  });

  it('the entry read again: the signal is replaced and the event is scored again', () => {
    const result = step({
      events: [cancelled],
      signals: stale,
      evidence: [office],
      read: [readOf(office, signal())],
    });
    expect(result.signals).toEqual([stored(office)]);
    const event = only(result.events);
    expect(event.status).toBe('confirmed');
    expect(event.score).toBe(100);
  });

  it('the entry read with no signal: the stale signal is lost and the event is scored again', () => {
    const result = step({
      events: [cancelled],
      signals: stale,
      evidence: [office],
      unread: [office.id],
    });
    expect(result.signals).toEqual([]);
    const event = only(result.events);
    expect(event.score).toBe(0);
    expect(event.status).toBe('lead_only');
  });

  it('nothing read and the event’s date passed: status past, the score as stored', () => {
    const earlier = upToDate(eventOf([office], { date: '2026-12-06' }), [office], [stored(office)]);
    expect(earlier.status).toBe('confirmed');
    const result = step({
      events: [earlier],
      signals: [storedOld(office, { notice: 'cancelled' })],
      evidence: [office],
    });
    const event = only(result.events);
    expect(event.status).toBe('past');
    expect(event.score).toBe(earlier.score);
    expect(event.changeHistory).toEqual([
      ...earlier.changeHistory,
      { on: TODAY, field: 'status', from: 'confirmed', to: 'past' },
    ]);
  });

  it('one stale record and one fresh, nothing read: frozen; an event beside it is scored', () => {
    const organizer = record(2, { authority: 'organizer_first_party' });
    // Stored cancelled (the organizer's cancellation); now the organizer's signal is stale.
    const frozen = upToDate(
      eventOf([office, organizer]),
      [office, organizer],
      [stored(office), stored(organizer, { notice: 'cancelled' })],
    );
    expect(frozen.status).toBe('cancelled');
    // Another event, of fresh signals only, stored as a lead before its office entry was scored.
    const other = record(3, { authority: 'official_office' });
    const lead = eventOf([other], { date: '2027-01-09', title: 'Quay lantern walk' });
    expect(lead.status).toBe('lead_only');

    const result = step({
      events: [frozen, lead],
      signals: [stored(office), storedOld(organizer), stored(other)],
      evidence: [office, organizer, other],
    });
    expect(result.events.find((event) => event.id === frozen.id)).toEqual(frozen);
    const scored = result.events.find((event) => event.id === lead.id);
    expect(scored?.score).toBe(100);
    expect(scored?.status).toBe('confirmed');
    expect(scored?.changeHistory).toEqual([
      { on: TODAY, field: 'status', from: 'lead_only', to: 'confirmed' },
    ]);
  });
});

describe('rule 16: pure', () => {
  const office = record(1, { authority: 'official_office' });
  const report = record(2);
  const input: Partial<StepInput> = {
    events: [eventOf([office])],
    signals: [stored(office)],
    evidence: [office, report],
    read: [readOf(report, signal({ title: 'Harbor festival talk' }))],
  };

  it('the same input gives equal output, and the input is not changed (it is frozen)', () => {
    expect(step(input)).toEqual(step(input));
  });

  it('a different system clock changes nothing', () => {
    const plain = step(input);
    try {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date(Date.UTC(2031, 6, 9, 3, 17, 0)));
      expect(step(input)).toEqual(plain);
    } finally {
      vi.useRealTimers();
    }
  });
});
