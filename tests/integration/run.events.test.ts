// Events in a run: docs/decisions/0021, acceptance criteria 1, 4 to 11, 15 and 17, with rules 4,
// 7, 8, 9, 10, 14 and 15 seen from the outside. Failures (criteria 12 to 14 and rule 2's refusals)
// are in run.events.failures.test.ts; the pure step is in tests/unit/events-step.test.ts.
//
// The run gets the test fetcher and renderer, a store that records reads and writes, and a
// collecting log sink (tests/support/events-run.ts). Expected events are built there with the
// real functions of 0017 to 0020 (readEventSignal, applySightings, rescore); each test also
// asserts literal facts: the id, the date, the status.
//
// Clock: DAY_1 is 2026-03-14T20:00:00Z, 2026-03-15 06:00 in the configured zone Etc/GMT-10. The
// fixtures: an organizer's feed announces a spring gala on 2026-03-28 at 18:30 at the Lantern
// Hall in Harborvale; a news feed reports it ("Organizers said") with the same title; a third
// feed holds an entry about the subject with no occasion, one with a past date, and an
// announcement that does not mention the subject. Every name, place and host is invented; hosts
// are under .example.
import { describe, expect, it, vi } from '@effect/vitest';
import { Effect } from 'effect';

import { readEventSignal } from '../../src/domain/event-signal.js';
import { eventId, type EventRecord } from '../../src/domain/events.js';
import type { Evidence } from '../../src/domain/records.js';
import { ALERTS } from '../support/alerts-run.js';
import { makeRecord, sectionLines } from '../support/dashboard-data.js';
import { EVENT_ID } from '../support/event-checks.js';
import {
  ACT,
  blockFor,
  CHANGED,
  dashboardWith,
  digestWith,
  EVENT_HEADINGS,
  headingsOf,
  HEADINGS_WITH_EVENTS,
  idSpan,
  idsIn,
  LEADS,
  PAST,
  UPCOMING,
  WAITING,
  withoutEventSections,
} from '../support/event-render-checks.js';
import {
  AFTER,
  asSource,
  BOATHOUSE,
  BOATHOUSE_BODY,
  BOATHOUSE_LINK,
  BOATHOUSE_URL,
  configFiles,
  DAY_1,
  DAY_2,
  DAY_3,
  digestPath,
  ETAGS,
  EVENT_DAY,
  EVENTS,
  EVENTS_CONFIG_SPEC,
  eventSections,
  eventsIn,
  eventsText,
  evidenceIdOf,
  evidenceIn,
  EVIDENCE,
  expectedDigestEvents,
  expectedEvents,
  expectedEventSections,
  expectSafeEventLog,
  feedItems,
  fileOf,
  finishedLines,
  fixture,
  GALA_TITLE,
  HALL,
  HALL_BODY,
  HALL_BODY_CANCELLED,
  HALL_BODY_LATER,
  HALL_KEY,
  HALL_LINK,
  HALL_URL,
  HEALTH,
  healthIn,
  HOUR,
  itemByKey,
  LEDGER,
  LEDGER_BODY,
  LEDGER_BODY_NO_SIGNAL,
  LEDGER_KEY,
  LEDGER_OTHER_KEY,
  LEDGER_URL,
  LISTING,
  LISTING_URL,
  MAIN_SOURCES,
  MARKERS,
  MIRROR,
  MIRROR_URL,
  NOTES,
  NOTES_BODY,
  NOTES_DINNER_KEY,
  NOTES_ORCHARD_KEY,
  NOTES_PARADE_KEY,
  NOTES_URL,
  pageItems,
  PILOTS_BODY,
  PILOTS_KEY,
  PILOTS_LINK,
  README,
  recordOf,
  rescoreAll,
  runAt,
  setupEvents,
  sightingOf,
  signalContextFor,
  signalOf,
  SIGNALS,
  signalsIn,
  signalsText,
  storedSignalOf,
  SUBJECT,
  SOURCES,
  TODAY_1,
  TODAY_2,
  TODAY_3,
  TODAY_AFTER,
  withoutSection,
  writtenPaths,
  ZONE,
  type EventsConfigSpec,
  type EventsEnv,
  type FileEntry,
  type SourceSpec,
  type StoredSignalShape,
} from '../support/events-run.js';
import { fetched, NOT_MODIFIED, type FetchAnswer } from '../support/run-layers.js';

// ---------------------------------------------------------------------------------------
// Ids and expected values of the main fixtures.

const HALL_ID = evidenceIdOf('src-hall', HALL_KEY);
const LEDGER_ID = evidenceIdOf('src-ledger', LEDGER_KEY);
const LEDGER_OTHER_ID = evidenceIdOf('src-ledger', LEDGER_OTHER_KEY);
const ORCHARD_ID = evidenceIdOf('src-notes', NOTES_ORCHARD_KEY);
const PARADE_ID = evidenceIdOf('src-notes', NOTES_PARADE_KEY);
const DINNER_ID = evidenceIdOf('src-notes', NOTES_DINNER_KEY);

/** The gala's id: 0017's eventId of the entry that created it, the hall's (published first). */
const GALA_ID = String(eventId(asSource('src-hall'), HALL_KEY));

const summaryOf = (
  sources: number,
  failed: number,
  items: number,
  matched: number,
  stored: number,
  events?: number,
  eventsChanged?: number,
  alerts?: number,
): Readonly<Record<string, number>> => ({
  sources,
  failed,
  items,
  matched,
  stored,
  ...(events === undefined ? {} : { events }),
  ...(eventsChanged === undefined ? {} : { eventsChanged }),
  ...(alerts === undefined ? {} : { alerts }),
});

const keysOf = (value: object): ReadonlyArray<string> => Object.keys(value).sort();

const hallItem = (body: string = HALL_BODY) => itemByKey(feedItems(body), HALL_KEY);
const ledgerItem = (body: string = LEDGER_BODY) => itemByKey(feedItems(body), LEDGER_KEY);

interface Expected {
  readonly evidence: ReadonlyArray<Evidence>;
  readonly signals: ReadonlyArray<StoredSignalShape>;
  readonly events: ReadonlyArray<EventRecord>;
}

/** What a first run of the main fixtures at DAY_1 stores, from the evidence file it wrote. */
const firstRunExpected = (env: EventsEnv, config: EventsConfigSpec = EVENTS_CONFIG_SPEC) => {
  const evidence = evidenceIn(env);
  const hall = signalOf(hallItem(), HALL, config, DAY_1);
  const ledger = signalOf(ledgerItem(), LEDGER, config, DAY_1);
  const signals = [
    storedSignalOf(recordOf(evidence, HALL_ID), hall),
    storedSignalOf(recordOf(evidence, LEDGER_ID), ledger),
  ];
  const sightings = [
    sightingOf(recordOf(evidence, HALL_ID), hall, true),
    sightingOf(recordOf(evidence, LEDGER_ID), ledger, true),
  ];
  const events = expectedEvents({
    stored: [],
    sightings,
    evidence,
    signals,
    today: TODAY_1,
    officeEnds: config.office_ends,
  });
  const expected: Expected = { evidence, signals, events };
  return expected;
};

const onlyEvent = (events: ReadonlyArray<EventRecord>): EventRecord => {
  expect(events).toHaveLength(1);
  const [event] = events;
  if (event === undefined) throw new Error('expected one event');
  return event;
};

/** Text of the fixtures that must never reach a log line (criterion 15), in lower case. */
const NEEDLES: ReadonlyArray<string> = [
  GALA_TITLE,
  'spring gala',
  'gala',
  'lantern',
  'harborvale',
  'harbourvale',
  'saltmarsh',
  'pilots',
  'boathouse',
  'reception',
  'orchard',
  'parade',
  'mara quill',
  'quill',
  'march 2',
  EVENT_DAY,
  '2026-03-2',
  '2026-03',
  '18:30',
  '19:30',
  '18:00',
  '6:30',
  'etc/gmt',
  'evt-',
  'ev-',
  'confirmed',
  'probable',
  'lead_only',
  'cancelled',
  'ticketed',
  'seatline',
  'streamhall',
  '.example',
];

// ---------------------------------------------------------------------------------------
// Criterion 1 (rule 1): off without configuration.

const RUN_NEWS_URL = 'https://ledger.harborvale.example/feed.xml';
const RUN_BULLETIN_URL = 'https://bulletin.saltmarsh.example/atom.xml';
const MALFORMED_EVENTS = '{"events": [{"id": "evt-PLANTED"';
const MALFORMED_SIGNALS = 'not json at all';

const runFixtureFiles = (): FileEntry[] => [
  [SOURCES, fixture('run/config/sources.json')],
  [SUBJECT, fixture('run/config/subject.json')],
  [EVENTS, MALFORMED_EVENTS],
  [SIGNALS, MALFORMED_SIGNALS],
];

const runFixtureAnswers = (): Map<string, FetchAnswer> =>
  new Map<string, FetchAnswer>([
    [RUN_NEWS_URL, fetched(fixture('run/feeds/news.xml.txt'), '"ledger-5102"', null)],
    [
      RUN_BULLETIN_URL,
      fetched(fixture('run/feeds/bulletin.xml.txt'), null, 'Sat, 14 Mar 2026 12:00:00 GMT'),
    ],
  ]);

const RUN_EXPECTED: ReadonlyArray<FileEntry> = [
  [EVIDENCE, fixture('run/expected/evidence.json.txt')],
  [HEALTH, fixture('run/expected/health.json.txt')],
  [MARKERS, fixture('run/expected/markers.json.txt')],
  [digestPath(TODAY_1), fixture('run/expected/digest-2026-03-15.md.txt')],
  [README, fixture('run/expected/README.md.txt')],
];

describe('criterion 1: without config/events.json the run is as today (rule 1)', () => {
  it.effect(
    'the 0006 fixture: same files, summary and log; event files neither read nor written',
    () => {
      const env = setupEvents(runFixtureFiles(), runFixtureAnswers());
      return Effect.gen(function* () {
        const summary = yield* runAt(env, DAY_1);
        expect(summary).toEqual(summaryOf(2, 0, 3, 1, 1));
        expect(keysOf(summary)).toEqual(['failed', 'items', 'matched', 'sources', 'stored']);
        for (const [path, text] of RUN_EXPECTED) expect(fileOf(env, path), path).toBe(text);
        expect(writtenPaths(env)).toEqual(RUN_EXPECTED.map(([path]) => path));
        expect(env.sink.lines).toEqual(fixture('run/expected/log-lines.txt').trimEnd().split('\n'));
        expect(env.store.reads).not.toContain(EVENTS);
        expect(env.store.reads).not.toContain(SIGNALS);
        expect(env.store.files.get(EVENTS)).toBe(MALFORMED_EVENTS);
        expect(env.store.files.get(SIGNALS)).toBe(MALFORMED_SIGNALS);
      });
    },
  );

  it.effect('a store that cannot read either event file: the run still succeeds', () => {
    const env = setupEvents(runFixtureFiles(), runFixtureAnswers());
    env.store.failReads.add(EVENTS);
    env.store.failReads.add(SIGNALS);
    return Effect.gen(function* () {
      const summary = yield* runAt(env, DAY_1);
      expect(summary).toEqual(summaryOf(2, 0, 3, 1, 1));
      for (const [path, text] of RUN_EXPECTED) expect(fileOf(env, path), path).toBe(text);
    });
  });

  it.effect('the event fixtures without the file: no event file, section or count', () => {
    const env = setupEvents(configFiles(MAIN_SOURCES, null));
    return Effect.gen(function* () {
      const summary = yield* runAt(env, DAY_1);
      expect(keysOf(summary)).toEqual(['failed', 'items', 'matched', 'sources', 'stored']);
      expect(env.store.files.has(EVENTS)).toBe(false);
      expect(env.store.files.has(SIGNALS)).toBe(false);
      expect(env.store.reads).not.toContain(EVENTS);
      expect(env.store.reads).not.toContain(SIGNALS);
      const headings = headingsOf(fileOf(env, README));
      for (const heading of EVENT_HEADINGS) expect(headings).not.toContain(heading);
      expect(headingsOf(fileOf(env, digestPath(TODAY_1)))).not.toContain('Events');
      for (const line of finishedLines(env.sink.lines)) {
        expect(keysOf(line)).not.toContain('events');
        expect(keysOf(line)).not.toContain('events_changed');
      }
      expectSafeEventLog(env.sink.lines, NEEDLES);
    });
  });
});

// ---------------------------------------------------------------------------------------
// Criterion 4: a first run.

describe('criterion 4: a first run makes one event from an announcement and a report', () => {
  it.effect('fixture check: the evidence the run stores today, and which entries are read', () => {
    // Passes before the feature: the fixtures do what the tests below assume.
    const env = setupEvents();
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      const ids = evidenceIn(env).map((record) => record.id);
      expect([...ids].sort()).toEqual([HALL_ID, LEDGER_ID, ORCHARD_ID, DINNER_ID].sort());
      expect(ids).not.toContain(PARADE_ID);
      expect(ids).not.toContain(LEDGER_OTHER_ID);
      const config = EVENTS_CONFIG_SPEC;
      const notes = feedItems(NOTES_BODY);
      const context = signalContextFor(NOTES, config, DAY_1);
      expect(readEventSignal(itemByKey(notes, NOTES_ORCHARD_KEY), context)).toBeNull();
      expect(readEventSignal(itemByKey(notes, NOTES_DINNER_KEY), context)).toBeNull();
      expect(readEventSignal(itemByKey(notes, NOTES_PARADE_KEY), context)).not.toBeNull();
      expect(signalOf(hallItem(), HALL, config, DAY_1).facts.date).toBe(EVENT_DAY);
      expect(signalOf(ledgerItem(), LEDGER, config, DAY_1).attributed).toBe(true);
    });
  });

  it.effect(
    'one event with both records, the organizer’s date and place, a score and a status',
    () => {
      const env = setupEvents();
      return Effect.gen(function* () {
        yield* runAt(env, DAY_1);
        const expected = firstRunExpected(env);
        const event = onlyEvent(eventsIn(env));
        expect(event.id).toBe(GALA_ID);
        expect(event.id).toMatch(EVENT_ID);
        expect(event.createdFrom).toBe(HALL_ID);
        expect(event.firstSeen).toBe(TODAY_1);
        expect(event.evidence).toEqual([HALL_ID, LEDGER_ID].sort());
        expect(event.title).toBe(GALA_TITLE);
        expect(event.date).toBe('2026-03-28');
        expect(event.startTime).toBe('18:30');
        expect(event.timeZone).toBe(ZONE);
        expect(event.city).toBe('Harborvale');
        expect(event.venue).toBe('Lantern Hall');
        expect(event.eventUrl).toBe(HALL_LINK);
        expect(event.accessClass).toBe('ticketed');
        expect(event.registrationState).toBe('open');
        // 0020: an organizer's plain entry scores 95, which is confirmed.
        expect(event.score).toBe(95);
        expect(event.status).toBe('confirmed');
        expect(event.changeHistory).toEqual([
          { on: TODAY_1, field: 'status', from: 'lead_only', to: 'confirmed' },
        ]);
        expect(fileOf(env, EVENTS)).toBe(eventsText(expected.events));
      });
    },
  );

  it.effect('the signals file holds what scoring needs of both entries, and no text', () => {
    const env = setupEvents();
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      const expected = firstRunExpected(env);
      expect(fileOf(env, SIGNALS)).toBe(signalsText(expected.signals));
      const hashOf = (id: string): string => recordOf(expected.evidence, id).contentHash;
      expect(signalsIn(env)).toEqual(
        [
          {
            id: HALL_ID,
            contentHash: hashOf(HALL_ID),
            wording: 'plain',
            attributed: false,
            livestream: false,
            notice: null,
          },
          {
            id: LEDGER_ID,
            contentHash: hashOf(LEDGER_ID),
            wording: 'plain',
            attributed: true,
            livestream: false,
            notice: null,
          },
        ].sort((a, b) => (a.id < b.id ? -1 : 1)),
      );
      for (const one of signalsIn(env)) expect(one.contentHash).toMatch(/^[0-9a-f]{64}$/);
      const text = fileOf(env, SIGNALS);
      for (const planted of ['gala', 'Harborvale', 'March', 'Organizers', HALL_LINK]) {
        expect(text.includes(planted), planted).toBe(false);
      }
    });
  });

  it.effect('writes evidence, health, events, signals, alerts, markers, digest, README', () => {
    const env = setupEvents();
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      expect(writtenPaths(env)).toEqual([
        EVIDENCE,
        HEALTH,
        EVENTS,
        SIGNALS,
        ALERTS,
        MARKERS,
        digestPath(TODAY_1),
        README,
      ]);
    });
  });

  it.effect(
    'the event is on the dashboard and in the digest; the rest of both is as before',
    () => {
      const on = setupEvents();
      const off = setupEvents(configFiles(MAIN_SOURCES, null));
      return Effect.gen(function* () {
        yield* runAt(on, DAY_1);
        yield* runAt(off, DAY_1);
        const expected = firstRunExpected(on);
        const readme = fileOf(on, README);
        expect(headingsOf(readme)).toEqual(HEADINGS_WITH_EVENTS);
        // Confirmed, ticketed and open: actionable, so in Act now and in Upcoming appearances.
        expect(idsIn(readme, ACT)).toEqual([GALA_ID]);
        expect(idsIn(readme, UPCOMING)).toEqual([GALA_ID]);
        expect(blockFor(readme, UPCOMING, GALA_ID)?.[0]).toContain('**2026-03-28**');
        const input = { today: TODAY_1, evidence: expected.evidence, health: healthIn(on) };
        expect(eventSections(readme)).toEqual(
          expectedEventSections({ ...input, events: expected.events }),
        );
        expect(withoutEventSections(readme)).toBe(fileOf(off, README));

        const digest = fileOf(on, digestPath(TODAY_1));
        const events = sectionLines(digest, 'Events');
        expect(events).toEqual(expectedDigestEvents({ ...input, events: expected.events }));
        expect(events.some((line) => line.endsWith(idSpan(GALA_ID)))).toBe(true);
        expect(withoutSection(digest, 'Events')).toBe(fileOf(off, digestPath(TODAY_1)));
      });
    },
  );

  it.effect('the summary and run_finished carry the two counts', () => {
    const env = setupEvents();
    return Effect.gen(function* () {
      const summary = yield* runAt(env, DAY_1);
      expect(summary).toEqual(summaryOf(3, 0, 6, 4, 4, 1, 1, 1));
      const [finished] = finishedLines(env.sink.lines);
      expect(finished).toMatchObject({ events: 1, events_changed: 1 });
      expectSafeEventLog(env.sink.lines, NEEDLES);
    });
  });

  it('helper check: removing the event sections gives what the renderers give without events', () => {
    // Passes before the feature: the comparisons above are fair to the renderers of 0022.
    const record = makeRecord('a1', TODAY_1, { url: HALL_LINK, title: GALA_TITLE });
    const input = { today: TODAY_1, evidence: [record], health: [] };
    const withEvents = digestWith({ ...input, events: [] });
    expect(withEvents).not.toBeNull();
    expect(sectionLines(withEvents ?? '', 'Events')).toEqual(['None.']);
    expect(withoutSection(withEvents ?? '', 'Events')).toBe(digestWith({ ...input, events: null }));
    const board = dashboardWith({ ...input, latestDigest: null, events: [] });
    const plain = dashboardWith({ ...input, latestDigest: null, events: null });
    expect(withoutEventSections(board)).toBe(plain);
  });
});

// ---------------------------------------------------------------------------------------
// Criterion 5 (rule 12): repeating a run changes nothing.

describe('criterion 5: a second run with the same answers writes nothing (C05, C24)', () => {
  it.effect('in the same slot: nothing fetched, nothing written; the counts are 1 and 0', () => {
    const env = setupEvents();
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      const files = new Map(env.store.files);
      const writes = env.store.writes.length;
      const summary = yield* runAt(env, DAY_1 + 10 * 60_000);
      expect(summary).toEqual(summaryOf(0, 0, 0, 0, 0, 1, 0, 1));
      expect(env.store.writes.length).toBe(writes);
      expect(env.store.files).toEqual(files);
    });
  });

  it.effect(
    'in a later slot, the same bodies: only the markers move; events stay byte-identical',
    () => {
      const env = setupEvents();
      return Effect.gen(function* () {
        yield* runAt(env, DAY_1);
        const events = fileOf(env, EVENTS);
        const signals = fileOf(env, SIGNALS);
        const writes = env.store.writes.length;
        const summary = yield* runAt(env, DAY_1 + HOUR);
        expect(summary).toEqual(summaryOf(3, 0, 6, 4, 0, 1, 0, 1));
        expect(writtenPaths(env, writes)).toEqual([MARKERS]);
        expect(fileOf(env, EVENTS)).toBe(events);
        expect(fileOf(env, SIGNALS)).toBe(signals);
        const [, second] = finishedLines(env.sink.lines);
        expect(second).toMatchObject({ events: 1, events_changed: 0 });
      });
    },
  );

  it.effect(
    'the next day with the same bodies: the events and signals files are not written',
    () => {
      const env = setupEvents();
      return Effect.gen(function* () {
        yield* runAt(env, DAY_1);
        const events = fileOf(env, EVENTS);
        const writes = env.store.writes.length;
        yield* runAt(env, DAY_2);
        const later = writtenPaths(env, writes);
        expect(later).not.toContain(EVENTS);
        expect(later).not.toContain(SIGNALS);
        expect(fileOf(env, EVENTS)).toBe(events);
      });
    },
  );

  it.effect('a run over hand-written state equal to a first run’s writes nothing', () => {
    const first = setupEvents();
    return Effect.gen(function* () {
      yield* runAt(first, DAY_1);
      expect(first.store.files.has(EVENTS)).toBe(true);
      const again = setupEvents([...first.store.files.entries()]);
      yield* runAt(again, DAY_1);
      expect(again.store.writes).toEqual([]);
    });
  });
});

// ---------------------------------------------------------------------------------------
// Criteria 6 and 7: a later run changes the announcement.

/** The expected result of a DAY_2 run in which the hall answers with `hallBody`. */
const secondRunExpected = (env: EventsEnv, first: Expected, hallBody: string): Expected => {
  const evidence = evidenceIn(env);
  const hall = signalOf(hallItem(hallBody), HALL, EVENTS_CONFIG_SPEC, DAY_2);
  const ledger = signalOf(ledgerItem(), LEDGER, EVENTS_CONFIG_SPEC, DAY_2);
  // Rule 7 as amended: the hall's content hash differs from its stored signal's, so the read
  // signal replaces it with the new hash; the ledger's hash is equal, so its stored one stays.
  const kept = first.signals.filter((one) => one.id !== HALL_ID);
  const signals = [storedSignalOf(recordOf(evidence, HALL_ID), hall), ...kept];
  const sightings = [
    sightingOf(recordOf(evidence, HALL_ID), hall, true),
    sightingOf(recordOf(evidence, LEDGER_ID), ledger, false),
  ];
  const events = expectedEvents({
    stored: first.events,
    sightings,
    evidence,
    signals,
    today: TODAY_2,
  });
  return { evidence, signals, events };
};

describe('criterion 6: the announcement changes its time in a later run', () => {
  it.effect('fixture check: the changed entry has a new content hash', () => {
    const env = setupEvents();
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      const before = recordOf(evidenceIn(env), HALL_ID).contentHash;
      env.fetcher.answers.set(HALL_URL, fetched(HALL_BODY_LATER, '"hall-2"', null));
      yield* runAt(env, DAY_2);
      expect(recordOf(evidenceIn(env), HALL_ID).contentHash).not.toBe(before);
    });
  });

  it.effect('same id; the change is in its history, on the dashboard and in the digest', () => {
    const env = setupEvents();
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      const first = firstRunExpected(env);
      env.fetcher.answers.set(HALL_URL, fetched(HALL_BODY_LATER, '"hall-2"', null));
      const summary = yield* runAt(env, DAY_2);
      const expected = secondRunExpected(env, first, HALL_BODY_LATER);

      const event = onlyEvent(eventsIn(env));
      expect(event.id).toBe(GALA_ID);
      expect(event.startTime).toBe('19:30');
      expect(event.date).toBe('2026-03-28');
      expect(event.changeHistory).toContainEqual({
        on: TODAY_2,
        field: 'start_time',
        from: '18:30',
        to: '19:30',
      });
      expect(fileOf(env, EVENTS)).toBe(eventsText(expected.events));
      expect(fileOf(env, SIGNALS)).toBe(signalsText(expected.signals));
      expect(summary.events).toBe(1);
      expect(summary.eventsChanged).toBe(1);

      const readme = fileOf(env, README);
      const changed = sectionLines(readme, CHANGED);
      const line = changed.find((one) => one.includes(idSpan(GALA_ID)) && one.includes('19:30'));
      expect(line).toBeDefined();
      expect(line).toContain('**2026-03-16**');
      expect(line).toContain('start time');
      expect(line).toContain('18:30');
      const input = { today: TODAY_2, evidence: expected.evidence, health: healthIn(env) };
      expect(eventSections(readme)).toEqual(
        expectedEventSections({ ...input, events: expected.events }),
      );

      const digest = fileOf(env, digestPath(TODAY_2));
      const lines = sectionLines(digest, 'Events');
      expect(lines).toEqual(expectedDigestEvents({ ...input, events: expected.events }));
      expect(lines.some((one) => one.includes('start time') && one.includes('19:30'))).toBe(true);
    });
  });
});

describe('criterion 7: a first-party notice of cancellation in a later run', () => {
  it.effect('status cancelled, recorded in the history; the notice is stored', () => {
    const env = setupEvents();
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      const first = firstRunExpected(env);
      env.fetcher.answers.set(HALL_URL, fetched(HALL_BODY_CANCELLED, '"hall-3"', null));
      yield* runAt(env, DAY_2);
      const expected = secondRunExpected(env, first, HALL_BODY_CANCELLED);

      const event = onlyEvent(eventsIn(env));
      expect(event.id).toBe(GALA_ID);
      expect(event.status).toBe('cancelled');
      expect(event.changeHistory).toContainEqual({
        on: TODAY_2,
        field: 'status',
        from: 'confirmed',
        to: 'cancelled',
      });
      expect(fileOf(env, EVENTS)).toBe(eventsText(expected.events));
      const hall = signalsIn(env).find((one) => one.id === HALL_ID);
      expect(hall?.notice).toBe('cancelled');
      const readme = fileOf(env, README);
      expect(idsIn(readme, UPCOMING)).toEqual([GALA_ID]);
      expect(idsIn(readme, ACT)).toEqual([]);
    });
  });
});

// ---------------------------------------------------------------------------------------
// Criterion 8: the day after.

describe('criterion 8: the day after the event, with no source read', () => {
  it.effect('every source answers "not modified": status past, one history entry', () => {
    const env = setupEvents();
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      const first = firstRunExpected(env);
      const before = onlyEvent(first.events);
      for (const url of [HALL_URL, LEDGER_URL, NOTES_URL])
        env.fetcher.answers.set(url, NOT_MODIFIED);
      const requests = env.fetcher.requests.length;
      const summary = yield* runAt(env, AFTER);

      expect(summary).toEqual(summaryOf(3, 0, 0, 0, 0, 1, 1, 0));
      // Each request is a conditional one, answered "not modified": no content is read.
      const later = env.fetcher.requests.slice(requests);
      expect(later).toHaveLength(3);
      for (const request of later) expect(request.etag).toBe(ETAGS.get(request.url));

      const event = onlyEvent(eventsIn(env));
      expect(event.id).toBe(GALA_ID);
      expect(event.status).toBe('past');
      expect(event.changeHistory).toEqual([
        ...before.changeHistory,
        { on: TODAY_AFTER, field: 'status', from: 'confirmed', to: 'past' },
      ]);
      const expected = rescoreAll(first.events, first.evidence, first.signals, TODAY_AFTER, null);
      expect(fileOf(env, EVENTS)).toBe(eventsText(expected));
      expect(fileOf(env, SIGNALS)).toBe(signalsText(first.signals));
      expect(idsIn(fileOf(env, README), PAST)).toEqual([GALA_ID]);
      expect(idsIn(fileOf(env, README), UPCOMING)).toEqual([]);
    });
  });
});

// ---------------------------------------------------------------------------------------
// Criterion 9.

describe('criterion 9: evidence without an event, and a signal without the subject', () => {
  it.effect('an entry about the subject with no occasion is evidence in no event', () => {
    const env = setupEvents();
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      const ids = evidenceIn(env).map((record) => record.id);
      expect(ids).toContain(ORCHARD_ID);
      expect(ids).toContain(DINNER_ID);
      const events = eventsIn(env);
      expect(events).toHaveLength(1);
      const held = events.flatMap((event) => event.evidence);
      expect(held).not.toContain(ORCHARD_ID);
      expect(held).not.toContain(DINNER_ID);
      const stored = signalsIn(env).map((one) => one.id);
      expect(stored).not.toContain(ORCHARD_ID);
      expect(stored).not.toContain(DINNER_ID);
    });
  });

  it.effect(
    'an announcement that does not mention the subject is neither evidence nor event',
    () => {
      const env = setupEvents();
      return Effect.gen(function* () {
        yield* runAt(env, DAY_1);
        expect(evidenceIn(env).map((record) => record.id)).not.toContain(PARADE_ID);
        const events = eventsIn(env);
        expect(events).toHaveLength(1);
        expect(events.map((event) => event.title)).not.toContain('Lantern parade route set');
        expect(events.map((event) => event.date)).not.toContain('2026-03-21');
        expect(signalsIn(env).map((one) => one.id)).not.toContain(PARADE_ID);
      });
    },
  );
});

// ---------------------------------------------------------------------------------------
// Criterion 10: a listing source.

const LISTING_ID = evidenceIdOf('src-listing', PILOTS_KEY);
const MIRROR_ID = evidenceIdOf('src-mirror', PILOTS_KEY);

describe('criterion 10: a listing source (rule 4, entriesAreEvents)', () => {
  const config: EventsConfigSpec = { ...EVENTS_CONFIG_SPEC, listing_sources: ['src-listing'] };
  const answers = (): Map<string, FetchAnswer> =>
    new Map<string, FetchAnswer>([
      [LISTING_URL, fetched(PILOTS_BODY, ETAGS.get(LISTING_URL) ?? null, null)],
      [MIRROR_URL, fetched(PILOTS_BODY, ETAGS.get(MIRROR_URL) ?? null, null)],
    ]);

  it.effect('the entry with a date and no occasion word is an event on the listing only', () => {
    const env = setupEvents(configFiles([LISTING, MIRROR], config), answers());
    return Effect.gen(function* () {
      const summary = yield* runAt(env, DAY_1);
      const evidence = evidenceIn(env);
      expect(evidence.map((record) => record.id).sort()).toEqual([LISTING_ID, MIRROR_ID].sort());
      const item = itemByKey(feedItems(PILOTS_BODY), PILOTS_KEY);
      expect(readEventSignal(item, signalContextFor(MIRROR, config, DAY_1))).toBeNull();
      const signal = signalOf(item, LISTING, config, DAY_1);

      const event = onlyEvent(eventsIn(env));
      expect(event.id).toBe(String(eventId(asSource('src-listing'), PILOTS_KEY)));
      expect(event.evidence).toEqual([LISTING_ID]);
      expect(event.date).toBe('2026-03-25');
      expect(event.city).toBe('Harborvale');
      expect(event.eventUrl).toBe(PILOTS_LINK);
      expect(event.status).toBe('confirmed');
      const signals = [storedSignalOf(recordOf(evidence, LISTING_ID), signal)];
      const sightings = [sightingOf(recordOf(evidence, LISTING_ID), signal, true)];
      const expected = expectedEvents({ stored: [], sightings, evidence, signals, today: TODAY_1 });
      expect(fileOf(env, EVENTS)).toBe(eventsText(expected));
      expect(fileOf(env, SIGNALS)).toBe(signalsText(signals));
      expect(summary.events).toBe(1);
    });
  });
});

// ---------------------------------------------------------------------------------------
// Rule 4: which entries are read.

const ARCHIVE_URL = 'https://archive.harborvale.example/feed.atom';
const BOARD_URL = 'https://board.harborvale.example/feed.atom';

interface AtomEntry {
  readonly key: string;
  readonly link: string;
  readonly title: string;
  readonly text: string;
  readonly updated: string;
}

/** An invented Atom feed of the given entries. */
const atom = (entries: ReadonlyArray<AtomEntry>): string =>
  [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<feed xmlns="http://www.w3.org/2005/Atom">',
    '<title>Invented feed</title>',
    '<id>tag:feeds.harborvale.example,2026:invented</id>',
    '<updated>2026-03-14T00:00:00Z</updated>',
    ...entries.map((entry) =>
      [
        '<entry>',
        `<id>${entry.key}</id>`,
        `<link rel="alternate" href="${entry.link}"/>`,
        `<title>${entry.title}</title>`,
        `<updated>${entry.updated}</updated>`,
        `<summary>${entry.text}</summary>`,
        '</entry>',
      ].join('\n'),
    ),
    '</feed>',
    '',
  ].join('\n');

const feedSourceOf = (
  id: string,
  url: string,
  authority: SourceSpec['authority'],
  extra: Readonly<Record<string, unknown>> = {},
): SourceSpec => ({
  id,
  status: 'active',
  adapter: 'feed',
  url,
  cadence_minutes: 30,
  authority,
  role_titles_apply: false,
  ...extra,
});

describe('rule 4: an entry too old for its source is never read (0016)', () => {
  const FORUM: AtomEntry = {
    key: 'tag:archive.harborvale.example,2026:a1',
    link: 'https://archive.harborvale.example/2026/02/harbour-forum',
    title: 'Mara Quill to speak at the harbour forum',
    text: 'Mara Quill will speak at the harbour forum on March 30 in Harborvale.',
    updated: '2026-02-20T09:00:00Z',
  };
  const answers = (): Map<string, FetchAnswer> =>
    new Map<string, FetchAnswer>([[ARCHIVE_URL, fetched(atom([FORUM]))]]);

  it.effect('without an age limit the entry is an event (the control)', () => {
    const archive = feedSourceOf('src-archive', ARCHIVE_URL, 'major_news');
    const env = setupEvents(configFiles([archive]), answers());
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      const event = onlyEvent(eventsIn(env));
      expect(event.date).toBe('2026-03-30');
    });
  });

  it.effect('with max_age_days 10 it is dropped: no record, no signal, no event', () => {
    const archive = feedSourceOf('src-archive', ARCHIVE_URL, 'major_news', { max_age_days: 10 });
    const env = setupEvents(configFiles([archive]), answers());
    return Effect.gen(function* () {
      const summary = yield* runAt(env, DAY_1);
      expect(summary).toMatchObject({ items: 1, matched: 0, stored: 0, tooOld: 1, events: 0 });
      expect(eventsIn(env)).toEqual([]);
      expect(signalsIn(env)).toEqual([]);
    });
  });
});

describe('rule 4: an evidence id twice in one run, the last one counts', () => {
  const first: AtomEntry = {
    key: 'tag:board.harborvale.example,2026:b1',
    link: 'https://board.harborvale.example/2026/forum',
    title: 'Harbour forum with Mara Quill',
    text: 'The harbour forum with Mara Quill is March 20 in Harborvale.',
    updated: '2026-03-14T06:00:00Z',
  };
  const last: AtomEntry = {
    ...first,
    text: 'The harbour forum with Mara Quill is March 22 in Harborvale.',
  };
  const board = feedSourceOf('src-board', BOARD_URL, 'organizer_first_party');

  it.effect('fixture check: the stored record is the last entry’s', () => {
    const env = setupEvents(
      configFiles([board]),
      new Map<string, FetchAnswer>([[BOARD_URL, fetched(atom([first, last]))]]),
    );
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      const [record] = evidenceIn(env);
      expect(record?.excerpt).toContain('March 22');
    });
  });

  it.effect('the event has the last entry’s date', () => {
    const env = setupEvents(
      configFiles([board]),
      new Map<string, FetchAnswer>([[BOARD_URL, fetched(atom([first, last]))]]),
    );
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      const event = onlyEvent(eventsIn(env));
      expect(event.date).toBe('2026-03-22');
      expect(signalsIn(env)).toHaveLength(1);
    });
  });
});

// ---------------------------------------------------------------------------------------
// Criterion 11: a changed entry that no longer carries a signal.

describe('criterion 11: a changed entry that no longer carries a signal', () => {
  const answers = (): Map<string, FetchAnswer> =>
    new Map<string, FetchAnswer>([[LEDGER_URL, fetched(LEDGER_BODY, '"ledger-1"', null)]]);

  it.effect('fixture check: still about the subject, a new content hash, no signal', () => {
    const env = setupEvents(configFiles([LEDGER]), answers());
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      const before = recordOf(evidenceIn(env), LEDGER_ID).contentHash;
      env.fetcher.answers.set(LEDGER_URL, fetched(LEDGER_BODY_NO_SIGNAL, '"ledger-2"', null));
      yield* runAt(env, DAY_2);
      expect(recordOf(evidenceIn(env), LEDGER_ID).contentHash).not.toBe(before);
      const item = ledgerItem(LEDGER_BODY_NO_SIGNAL);
      const context = signalContextFor(LEDGER, EVENTS_CONFIG_SPEC, DAY_2);
      expect(readEventSignal(item, context)).toBeNull();
    });
  });

  it.effect('its stored signal is gone, the record stays in the event, the score follows', () => {
    const env = setupEvents(configFiles([LEDGER]), answers());
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      const day1 = onlyEvent(eventsIn(env));
      // 0020: a major_news entry that says the organizer announced it scores 75: probable.
      expect(day1.score).toBe(75);
      expect(day1.status).toBe('probable');
      expect(day1.evidence).toEqual([LEDGER_ID]);

      env.fetcher.answers.set(LEDGER_URL, fetched(LEDGER_BODY_NO_SIGNAL, '"ledger-2"', null));
      yield* runAt(env, DAY_2);
      expect(signalsIn(env)).toEqual([]);
      expect(fileOf(env, SIGNALS)).toBe(signalsText([]));
      const event = onlyEvent(eventsIn(env));
      expect(event.id).toBe(day1.id);
      expect(event.evidence).toEqual([LEDGER_ID]);
      expect(event.score).toBe(0);
      expect(event.status).toBe('lead_only');
      expect(event.changeHistory).toContainEqual({
        on: TODAY_2,
        field: 'status',
        from: 'probable',
        to: 'lead_only',
      });
      const expected = rescoreAll([day1], evidenceIn(env), [], TODAY_2, null);
      expect(fileOf(env, EVENTS)).toBe(eventsText(expected));
    });
  });
});

// ---------------------------------------------------------------------------------------
// The configuration reaches the reader (rule 4) and the score (rule 8).

describe('the configuration reaches the reader and the score', () => {
  it.effect('window_days: a date beyond the window gives no event', () => {
    const config: EventsConfigSpec = { ...EVENTS_CONFIG_SPEC, window_days: 10 };
    const env = setupEvents(configFiles(MAIN_SOURCES, config));
    return Effect.gen(function* () {
      const summary = yield* runAt(env, DAY_1);
      expect(summary.events).toBe(0);
      expect(eventsIn(env)).toEqual([]);
      expect(signalsIn(env)).toEqual([]);
    });
  });

  it.effect('places: with none configured the city stays unknown and two events are listed', () => {
    const config: EventsConfigSpec = { ...EVENTS_CONFIG_SPEC, places: [] };
    const env = setupEvents(configFiles(MAIN_SOURCES, config));
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      const events = eventsIn(env);
      expect(events).toHaveLength(2);
      for (const event of events) {
        expect(event.city).toBeNull();
        expect(event.venue).toBeNull();
        expect(event.timeZone).toBeNull();
        const other = events.find((one) => one.id !== event.id);
        expect(event.possibleDuplicateOf).toEqual([other?.id]);
      }
      const hall = events.find((event) => event.createdFrom === HALL_ID);
      expect(hall?.startTime).toBe('18:30');
      const expected = firstRunExpected(env, config);
      expect(fileOf(env, EVENTS)).toBe(eventsText(expected.events));
      expect(sectionLines(fileOf(env, README), WAITING).length).toBeGreaterThan(0);
    });
  });

  const TICKETS_URL = 'https://tickets.saltmarsh.example/feed.atom';
  const QUILL_URL = 'https://quill.harborvale.example/feed.atom';
  const TICKET_ENTRY: AtomEntry = {
    key: 'tag:tickets.saltmarsh.example,2026:t1',
    link: 'https://www.seatline.example/e/spring-gala',
    title: 'Tickets: the spring gala with Mara Quill',
    text: 'Tickets for the spring gala with Mara Quill on March 28 in Harborvale.',
    updated: '2026-03-14T05:00:00Z',
  };
  const STREAM_ENTRY: AtomEntry = {
    key: 'tag:quill.harborvale.example,2026:q1',
    link: 'https://streamhall.example/live/quill-chat',
    title: 'Mara Quill live',
    text: 'Mara Quill will host a livestream on March 26 at 7 p.m.',
    updated: '2026-03-14T05:30:00Z',
  };
  const tickets = feedSourceOf('src-tickets', TICKETS_URL, 'secondary');
  const quill = feedSourceOf('src-quill', QUILL_URL, 'subject_first_party');

  it.effect('ticket_hosts and video_hosts: the addresses, the stream flag and its score', () => {
    const env = setupEvents(
      configFiles([tickets, quill]),
      new Map<string, FetchAnswer>([
        [TICKETS_URL, fetched(atom([TICKET_ENTRY]))],
        [QUILL_URL, fetched(atom([STREAM_ENTRY]))],
      ]),
    );
    const ticketId = evidenceIdOf('src-tickets', TICKET_ENTRY.key);
    const streamId = evidenceIdOf('src-quill', STREAM_ENTRY.key);
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      const events = eventsIn(env);
      expect(events).toHaveLength(2);
      const gala = events.find((event) => event.createdFrom === ticketId);
      const stream = events.find((event) => event.createdFrom === streamId);
      expect(gala?.registrationUrl).toBe(TICKET_ENTRY.link);
      expect(stream?.livestreamUrl).toBe(STREAM_ENTRY.link);
      // 0020: a subject's own scheduled stream scores 90.
      expect(stream?.score).toBe(90);
      expect(stream?.status).toBe('confirmed');
      const signals = signalsIn(env);
      expect(signals.find((one) => one.id === streamId)?.livestream).toBe(true);
      expect(signals.find((one) => one.id === ticketId)?.livestream).toBe(false);

      const evidence = evidenceIn(env);
      const ticketItem = itemByKey(feedItems(atom([TICKET_ENTRY])), TICKET_ENTRY.key);
      const streamItem = itemByKey(feedItems(atom([STREAM_ENTRY])), STREAM_ENTRY.key);
      const ticketSignal = signalOf(ticketItem, tickets, EVENTS_CONFIG_SPEC, DAY_1);
      const streamSignal = signalOf(streamItem, quill, EVENTS_CONFIG_SPEC, DAY_1);
      const stored = [
        storedSignalOf(recordOf(evidence, ticketId), ticketSignal),
        storedSignalOf(recordOf(evidence, streamId), streamSignal),
      ];
      const expected = expectedEvents({
        stored: [],
        sightings: [
          sightingOf(recordOf(evidence, ticketId), ticketSignal, true),
          sightingOf(recordOf(evidence, streamId), streamSignal, true),
        ],
        evidence,
        signals: stored,
        today: TODAY_1,
      });
      expect(fileOf(env, EVENTS)).toBe(eventsText(expected));
      expect(fileOf(env, SIGNALS)).toBe(signalsText(stored));
    });
  });

  const OFFICE_URL = 'https://office.harborvale.example/feed.atom';
  const SUMMIT: AtomEntry = {
    key: 'tag:office.harborvale.example,2026:s1',
    link: 'https://office.harborvale.example/2026/harbour-summit',
    title: 'Harbour summit keynote',
    text: 'Mara Quill will deliver the keynote at the harbour summit on March 28 in Harborvale.',
    updated: '2026-03-14T04:00:00Z',
  };
  const office = feedSourceOf('src-office', OFFICE_URL, 'official_office');
  const officeAnswers = (): Map<string, FetchAnswer> =>
    new Map<string, FetchAnswer>([[OFFICE_URL, fetched(atom([SUMMIT]))]]);

  for (const [officeEnds, score, status] of [
    [null, 100, 'confirmed'],
    ['2026-03-29', 100, 'confirmed'],
    ['2026-03-28', 55, 'lead_only'],
    ['2026-03-20', 55, 'lead_only'],
  ] as const) {
    it.effect(
      `office_ends ${String(officeEnds)}: the office's entry scores ${String(score)}`,
      () => {
        const config: EventsConfigSpec = { ...EVENTS_CONFIG_SPEC, office_ends: officeEnds };
        const env = setupEvents(configFiles([office], config), officeAnswers());
        return Effect.gen(function* () {
          yield* runAt(env, DAY_1);
          const event = onlyEvent(eventsIn(env));
          expect(event.date).toBe('2026-03-28');
          expect(event.score).toBe(score);
          expect(event.status).toBe(status);
        });
      },
    );
  }
});

// ---------------------------------------------------------------------------------------
// Rule 15: a run over only the rendered-page adapter.

describe('rule 15: a rendered-page run follows the same rules', () => {
  const BOATHOUSE_ID = evidenceIdOf('src-boathouse', BOATHOUSE_LINK);
  const renders = () => new Map([[BOATHOUSE_URL, BOATHOUSE_BODY]]);

  it.effect(
    'the reception on the rendered page is an event; a default run leaves it as it is',
    () => {
      const env = setupEvents(configFiles([BOATHOUSE]), new Map(), renders());
      return Effect.gen(function* () {
        const summary = yield* runAt(env, DAY_1, ['rendered-page']);
        expect(summary).toMatchObject({ sources: 1, events: 1, eventsChanged: 1 });
        expect(env.renderer.requests).toHaveLength(1);
        const evidence = evidenceIn(env);
        const item = itemByKey(pageItems(BOATHOUSE_BODY), BOATHOUSE_LINK);
        const signal = signalOf(item, BOATHOUSE, EVENTS_CONFIG_SPEC, DAY_1);

        const event = onlyEvent(eventsIn(env));
        expect(event.id).toBe(String(eventId(asSource('src-boathouse'), BOATHOUSE_LINK)));
        expect(event.evidence).toEqual([BOATHOUSE_ID]);
        expect(event.date).toBe('2026-03-27');
        expect(event.startTime).toBe('18:00');
        expect(event.accessClass).toBe('open_in_person');
        expect(event.eventUrl).toBe(BOATHOUSE_LINK);
        expect(event.status).toBe('confirmed');
        const signals = [storedSignalOf(recordOf(evidence, BOATHOUSE_ID), signal)];
        const sightings = [sightingOf(recordOf(evidence, BOATHOUSE_ID), signal, true)];
        const expected = expectedEvents({
          stored: [],
          sightings,
          evidence,
          signals,
          today: TODAY_1,
        });
        expect(fileOf(env, EVENTS)).toBe(eventsText(expected));
        expect(fileOf(env, SIGNALS)).toBe(signalsText(signals));

        const events = fileOf(env, EVENTS);
        const writes = env.store.writes.length;
        yield* runAt(env, DAY_2, 'run');
        expect(env.renderer.requests).toHaveLength(1);
        expect(writtenPaths(env, writes)).not.toContain(EVENTS);
        expect(fileOf(env, EVENTS)).toBe(events);
      });
    },
  );
});

// ---------------------------------------------------------------------------------------
// Criterion 15 (rule 14): the log.

/** The main fixtures through five runs: first, repeat, a new time, a cancellation, the day after. */
const sequence = (env: EventsEnv) =>
  Effect.gen(function* () {
    yield* runAt(env, DAY_1);
    yield* runAt(env, DAY_1 + HOUR);
    env.fetcher.answers.set(HALL_URL, fetched(HALL_BODY_LATER, '"hall-2"', null));
    yield* runAt(env, DAY_2);
    env.fetcher.answers.set(HALL_URL, fetched(HALL_BODY_CANCELLED, '"hall-3"', null));
    yield* runAt(env, DAY_3);
    for (const url of [HALL_URL, LEDGER_URL, NOTES_URL]) env.fetcher.answers.set(url, NOT_MODIFIED);
    yield* runAt(env, AFTER);
  });

describe('criterion 15: the log holds the two counts and nothing else about events (C16)', () => {
  it.effect('five runs: the counts on run_finished, and no title, place, date or id', () => {
    const env = setupEvents();
    return Effect.gen(function* () {
      yield* sequence(env);
      const counts = finishedLines(env.sink.lines).map((line) => [
        line['events'],
        line['events_changed'],
      ]);
      expect(counts).toEqual([
        [1, 1],
        [1, 0],
        [1, 1],
        [1, 1],
        [1, 1],
      ]);
      expectSafeEventLog(env.sink.lines, [...NEEDLES, GALA_ID, HALL_ID, LEDGER_ID]);
      expect(eventsIn(env).map((event) => event.status)).toEqual(['past']);
      expect(fileOf(env, digestPath(TODAY_3))).toContain('cancelled');
    });
  });

  it.effect('the same runs with the feature off: no count on any line', () => {
    const env = setupEvents(configFiles(MAIN_SOURCES, null));
    return Effect.gen(function* () {
      yield* sequence(env);
      for (const line of finishedLines(env.sink.lines)) {
        expect(keysOf(line)).not.toContain('events');
        expect(keysOf(line)).not.toContain('events_changed');
      }
      expectSafeEventLog(env.sink.lines, NEEDLES);
    });
  });

  it.effect('the listing, rendered and failing runs log nothing about events either', () => {
    const config: EventsConfigSpec = { ...EVENTS_CONFIG_SPEC, listing_sources: ['src-listing'] };
    const listing = setupEvents(
      configFiles([LISTING, MIRROR, BOATHOUSE], config),
      new Map<string, FetchAnswer>([
        [LISTING_URL, fetched(PILOTS_BODY)],
        [MIRROR_URL, fetched(PILOTS_BODY)],
      ]),
      new Map([[BOATHOUSE_URL, BOATHOUSE_BODY]]),
    );
    return Effect.gen(function* () {
      yield* runAt(listing, DAY_1);
      yield* runAt(listing, DAY_1, ['rendered-page']);
      listing.fetcher.answers.delete(LISTING_URL);
      yield* runAt(listing, DAY_2);
      expect(eventsIn(listing).length).toBeGreaterThan(0);
      const ids = eventsIn(listing).map((event) => event.id);
      expectSafeEventLog(listing.sink.lines, [...NEEDLES, ...ids, LISTING_ID, MIRROR_ID]);
    });
  });
});

// ---------------------------------------------------------------------------------------
// Criterion 17: determinism.

describe('criterion 17: the same runs under another system clock and TZ give the same bytes', () => {
  it.effect('files, writes, log lines and requests are identical', () => {
    const plain = setupEvents();
    const shifted = setupEvents();
    const previous = process.env['TZ'];
    const restore = Effect.sync(() => {
      vi.useRealTimers();
      if (previous === undefined) delete process.env['TZ'];
      else process.env['TZ'] = previous;
    });
    const program = Effect.gen(function* () {
      yield* sequence(plain);
      process.env['TZ'] = 'Etc/GMT+11';
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date(Date.UTC(2031, 6, 9, 3, 17, 0)));
      yield* sequence(shifted);
      const paths = [...plain.store.files.keys()].sort();
      expect([...shifted.store.files.keys()].sort()).toEqual(paths);
      expect(paths).toContain(EVENTS);
      expect(paths).toContain(SIGNALS);
      for (const path of paths) {
        expect(shifted.store.files.get(path), path).toBe(plain.store.files.get(path));
      }
      expect(shifted.store.writes).toEqual(plain.store.writes);
      expect(shifted.sink.lines).toEqual(plain.sink.lines);
      expect(shifted.fetcher.requests).toEqual(plain.fetcher.requests);
    });
    return program.pipe(Effect.ensuring(restore));
  });
});

// ---------------------------------------------------------------------------------------
// Rule 9: the events reach both renderers even when nothing new was found today.

describe('rule 9: the events are passed to the dashboard on a quiet day', () => {
  it.effect('a later day with nothing new: the dashboard still lists the event in Upcoming', () => {
    const env = setupEvents();
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      for (const url of [HALL_URL, LEDGER_URL, NOTES_URL])
        env.fetcher.answers.set(url, NOT_MODIFIED);
      yield* runAt(env, DAY_3);
      const readme = fileOf(env, README);
      expect(readme).toContain(`As of ${TODAY_3}.`);
      expect(idsIn(readme, UPCOMING)).toEqual([GALA_ID]);
      expect(idsIn(readme, LEADS)).toEqual([]);
      // Nothing new and no change today: no digest for the day (0022, rule 12).
      expect(env.store.files.has(digestPath(TODAY_3))).toBe(false);
    });
  });
});
