// Events in a run: the points of docs/decisions/0021's "Added after the review", seen from the
// outside. A change to an entry must not be lost when a run fails after the evidence file is
// written, or while the feature is switched off (changed means the stored signal's content hash
// differs from the record's); a lost signals file is rebuilt; rule 4's context (the source's own
// address, a first-party office); the counts of a normal run; the one read of config/events.json
// with the feature off.
//
// The harness and fixtures are in tests/support/events-run.ts. Clock: DAY_1 is
// 2026-03-14T20:00:00Z, 2026-03-15 06:00 in the configured zone Etc/GMT-10. Every name, place and
// host is invented; hosts are under .example.
import { describe, expect, it } from '@effect/vitest';
import { Effect } from 'effect';

import { readEventSignal } from '../../src/domain/event-signal.js';
import { eventId } from '../../src/domain/events.js';
import {
  asSource,
  configFiles,
  DAY_1,
  DAY_2,
  DAY_3,
  digestPath,
  EVENTS,
  EVENTS_CONFIG,
  EVENTS_CONFIG_SPEC,
  eventsConfigText,
  eventsIn,
  eventsText,
  EVIDENCE,
  evidenceIdOf,
  evidenceIn,
  expectedEvents,
  failAt,
  feedItems,
  fileOf,
  finishedLines,
  fixture,
  HALL,
  HALL_BODY,
  HALL_BODY_CANCELLED,
  HALL_BODY_LATER,
  HALL_KEY,
  HALL_URL,
  HEALTH,
  HOUR,
  itemByKey,
  LEDGER,
  LEDGER_BODY,
  LEDGER_KEY,
  MARKERS,
  NOTES_URL,
  recordOf,
  runAt,
  setupEvents,
  sightingOf,
  signalContextFor,
  signalOf,
  SIGNALS,
  signalsIn,
  SOURCES,
  SUBJECT,
  TODAY_1,
  TODAY_2,
  writtenPaths,
  type EventsEnv,
  type FileEntry,
  type SourceSpec,
} from '../support/events-run.js';
import { fetched, fetchFailure, type FetchAnswer } from '../support/run-layers.js';

const HALL_ID = evidenceIdOf('src-hall', HALL_KEY);
const LEDGER_ID = evidenceIdOf('src-ledger', LEDGER_KEY);
const GALA_ID = String(eventId(asSource('src-hall'), HALL_KEY));

const keysOf = (value: object): ReadonlyArray<string> => Object.keys(value).sort();

const onlyEvent = (env: EventsEnv) => {
  const events = eventsIn(env);
  expect(events).toHaveLength(1);
  const [event] = events;
  if (event === undefined) throw new Error('expected one event');
  return event;
};

/**
 * The answers of a later run: the hall with `hallBody`, and the notes source failing, so that the
 * health file changes in that run (it holds each source's state and the day it began, and is
 * written only when that changes).
 */
const laterAnswers = (env: EventsEnv, hallBody: string): void => {
  env.fetcher.answers.set(HALL_URL, fetched(hallBody, '"hall-2"', null));
  env.fetcher.answers.set(NOTES_URL, fetchFailure('http_server_error'));
};

/** A clean env that saw the first run, then the later answers at `at`: what healing must give. */
const cleanAfter = (hallBody: string, at: number) =>
  Effect.gen(function* () {
    const clean = setupEvents();
    yield* runAt(clean, DAY_1);
    laterAnswers(clean, hallBody);
    yield* runAt(clean, at);
    return clean;
  });

// ---------------------------------------------------------------------------------------
// The bug the review found: a change lost when a run fails after the evidence file is written.

const CHANGES: ReadonlyArray<readonly [string, string]> = [
  ['a later time', HALL_BODY_LATER],
  ['a cancellation', HALL_BODY_CANCELLED],
];

/** What the healed event must show for each change. */
const expectChange = (env: EventsEnv, body: string): void => {
  const event = onlyEvent(env);
  expect(event.id).toBe(GALA_ID);
  if (body === HALL_BODY_LATER) {
    expect(event.startTime).toBe('19:30');
    expect(event.changeHistory.filter((entry) => entry.field === 'start_time')).toEqual([
      { on: TODAY_2, field: 'start_time', from: '18:30', to: '19:30' },
    ]);
  } else {
    expect(event.status).toBe('cancelled');
    expect(event.changeHistory.filter((entry) => entry.to === 'cancelled')).toEqual([
      { on: TODAY_2, field: 'status', from: 'confirmed', to: 'cancelled' },
    ]);
  }
};

describe('review: a change is not lost when the run fails after the evidence file', () => {
  for (const [change, body] of CHANGES) {
    for (const path of [HEALTH, EVENTS, SIGNALS]) {
      it.effect(`${change}, the write of ${path} fails: the next run applies it`, () => {
        const env = setupEvents();
        return Effect.gen(function* () {
          yield* runAt(env, DAY_1);
          const first = onlyEvent(env);
          expect(first.startTime).toBe('18:30');
          expect(first.status).toBe('confirmed');
          const markers = fileOf(env, MARKERS);
          const oldHash = recordOf(evidenceIn(env), HALL_ID).contentHash;

          laterAnswers(env, body);
          env.store.failWrites.add(path);
          const writes = env.store.writes.length;
          const failure = yield* failAt(env, DAY_2);
          expect(failure).toEqual({ _tag: 'RunFailure', errorClass: 'storage' });
          expect(env.store.failedWrites).toEqual([path]);
          expect(writtenPaths(env, writes)).not.toContain(MARKERS);
          expect(fileOf(env, MARKERS)).toBe(markers);
          // The evidence file already holds the entry's new content: the merge sees it as old.
          expect(writtenPaths(env, writes)).toContain(EVIDENCE);
          expect(recordOf(evidenceIn(env), HALL_ID).contentHash).not.toBe(oldHash);
          // Rule 10 as corrected: the events file is written before the signals file, so a failed
          // signals write leaves the events file holding the change already, and the old hash
          // stored, so that the next run applies the change once more (which changes nothing).
          if (path === SIGNALS) {
            expect(writtenPaths(env, writes)).toContain(EVENTS);
            expectChange(env, body);
            const stored = signalsIn(env).find((one) => one.id === HALL_ID);
            expect(stored?.contentHash).toBe(oldHash);
          }

          env.store.failWrites.clear();
          yield* runAt(env, DAY_2 + HOUR);
          expectChange(env, body);

          const clean = yield* cleanAfter(body, DAY_2 + HOUR);
          expect(fileOf(env, EVENTS)).toBe(fileOf(clean, EVENTS));
          expect(fileOf(env, SIGNALS)).toBe(fileOf(clean, SIGNALS));
        });
      });
    }
  }
});

// ---------------------------------------------------------------------------------------
// After the reviewer confirmed the fixes: a stale signal freezes its event's score and status.

describe('review: a stale signal freezes its event (no status flip)', () => {
  it.effect(
    'cancelled in run 2, signals write failed; a run that does not read the hall keeps it',
    () => {
      const env = setupEvents();
      return Effect.gen(function* () {
        yield* runAt(env, DAY_1);
        expect(onlyEvent(env).status).toBe('confirmed');
        const oldHash = recordOf(evidenceIn(env), HALL_ID).contentHash;

        // Run 2: the cancellation is read; the events file is written; the signals write fails.
        env.fetcher.answers.set(HALL_URL, fetched(HALL_BODY_CANCELLED, '"hall-2"', null));
        env.store.failWrites.add(SIGNALS);
        const failure = yield* failAt(env, DAY_2);
        expect(failure).toEqual({ _tag: 'RunFailure', errorClass: 'storage' });
        expect(env.store.failedWrites).toEqual([SIGNALS]);
        const afterRun2 = fileOf(env, EVENTS);
        const cancelled = onlyEvent(env);
        expect(cancelled.status).toBe('cancelled');
        expect(signalsIn(env).find((one) => one.id === HALL_ID)?.contentHash).toBe(oldHash);
        env.store.failWrites.clear();

        // Run 3: the hall fails (500), so its entry is not read; the ledger is read as before.
        env.fetcher.answers.set(HALL_URL, fetchFailure('http_server_error'));
        const writes = env.store.writes.length;
        const summary = yield* runAt(env, DAY_2 + HOUR);
        expect(summary.failed).toBe(1);
        expect(fileOf(env, EVENTS)).toBe(afterRun2);
        expect(writtenPaths(env, writes)).not.toContain(EVENTS);
        const frozen = onlyEvent(env);
        expect(frozen.status).toBe('cancelled');
        expect(frozen.score).toBe(cancelled.score);
        expect(frozen.changeHistory).toEqual(cancelled.changeHistory);

        // Run 4: the hall is read again: the same as a clean run, one history entry for it.
        env.fetcher.answers.set(HALL_URL, fetched(HALL_BODY_CANCELLED, '"hall-2"', null));
        yield* runAt(env, DAY_3);
        const healed = onlyEvent(env);
        expect(healed.status).toBe('cancelled');
        expect(healed.changeHistory.filter((entry) => entry.to === 'cancelled')).toEqual([
          { on: TODAY_2, field: 'status', from: 'confirmed', to: 'cancelled' },
        ]);
        expect(healed.changeHistory.filter((entry) => entry.from === 'cancelled')).toEqual([]);

        const clean = setupEvents();
        yield* runAt(clean, DAY_1);
        clean.fetcher.answers.set(HALL_URL, fetched(HALL_BODY_CANCELLED, '"hall-2"', null));
        yield* runAt(clean, DAY_2);
        yield* runAt(clean, DAY_3);
        expect(fileOf(env, EVENTS)).toBe(fileOf(clean, EVENTS));
        expect(fileOf(env, SIGNALS)).toBe(fileOf(clean, SIGNALS));
      });
    },
  );
});

// ---------------------------------------------------------------------------------------

describe('review: a change made while the feature was off is applied when it is on again', () => {
  for (const [change, body] of CHANGES) {
    it.effect(`${change} while config/events.json is absent`, () => {
      const env = setupEvents();
      return Effect.gen(function* () {
        yield* runAt(env, DAY_1);
        const events = fileOf(env, EVENTS);
        const signals = fileOf(env, SIGNALS);

        env.store.files.delete(EVENTS_CONFIG);
        env.fetcher.answers.set(HALL_URL, fetched(body, '"hall-2"', null));
        const writes = env.store.writes.length;
        const off = yield* runAt(env, DAY_2);
        expect(keysOf(off)).not.toContain('events');
        expect(writtenPaths(env, writes)).toContain(EVIDENCE);
        expect(writtenPaths(env, writes)).not.toContain(EVENTS);
        expect(writtenPaths(env, writes)).not.toContain(SIGNALS);
        expect(fileOf(env, EVENTS)).toBe(events);
        expect(fileOf(env, SIGNALS)).toBe(signals);

        env.store.files.set(EVENTS_CONFIG, eventsConfigText(EVENTS_CONFIG_SPEC));
        const on = yield* runAt(env, DAY_2 + HOUR);
        expect(on.events).toBe(1);
        expect(on.eventsChanged).toBe(1);
        expectChange(env, body);
      });
    });
  }
});

// ---------------------------------------------------------------------------------------

describe('review: a lost signals file is rebuilt once, and then all is stable', () => {
  it.effect(
    'signals rebuilt with the hashes; events byte-identical; the next run writes only markers',
    () => {
      const env = setupEvents();
      return Effect.gen(function* () {
        yield* runAt(env, DAY_1);
        const events = fileOf(env, EVENTS);
        const signals = fileOf(env, SIGNALS);
        const evidence = evidenceIn(env);

        // Applying both entries again as changed sightings gives the same events (0019, 0020).
        const hall = signalOf(
          itemByKey(feedItems(HALL_BODY), HALL_KEY),
          HALL,
          EVENTS_CONFIG_SPEC,
          DAY_1,
        );
        const ledger = signalOf(
          itemByKey(feedItems(LEDGER_BODY), LEDGER_KEY),
          LEDGER,
          EVENTS_CONFIG_SPEC,
          DAY_1,
        );
        const again = expectedEvents({
          stored: eventsIn(env),
          sightings: [
            sightingOf(recordOf(evidence, HALL_ID), hall, true),
            sightingOf(recordOf(evidence, LEDGER_ID), ledger, true),
          ],
          evidence,
          signals: signalsIn(env),
          today: TODAY_1,
        });
        expect(eventsText(again)).toBe(events);

        env.store.files.delete(SIGNALS);
        const before = env.store.writes.length;
        const rebuilt = yield* runAt(env, DAY_1 + HOUR);
        expect(fileOf(env, SIGNALS)).toBe(signals);
        for (const one of signalsIn(env)) {
          expect(one.contentHash).toBe(recordOf(evidence, one.id).contentHash);
        }
        expect(fileOf(env, EVENTS)).toBe(events);
        expect(writtenPaths(env, before)).toEqual([SIGNALS, MARKERS]);
        expect(rebuilt.events).toBe(1);

        const after = env.store.writes.length;
        yield* runAt(env, DAY_1 + 2 * HOUR);
        expect(writtenPaths(env, after)).toEqual([MARKERS]);
        expect(fileOf(env, EVENTS)).toBe(events);
        expect(fileOf(env, SIGNALS)).toBe(signals);
      });
    },
  );
});

// ---------------------------------------------------------------------------------------
// Rule 4's context: the source's own address, and an office as a first party (0018, rule 10).

const CIVIC_URL = 'https://civic.harborvale.example/events.atom';
const CIVIC_KEY = 'tag:civic.harborvale.example,2026:c1';

const atom = (link: string, title: string, text: string): string =>
  [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<feed xmlns="http://www.w3.org/2005/Atom">',
    '<title>Invented feed</title>',
    '<id>tag:civic.harborvale.example,2026:feed</id>',
    '<updated>2026-03-14T00:00:00Z</updated>',
    '<entry>',
    `<id>${CIVIC_KEY}</id>`,
    `<link rel="alternate" href="${link}"/>`,
    `<title>${title}</title>`,
    '<updated>2026-03-14T06:00:00Z</updated>',
    `<summary>${text}</summary>`,
    '</entry>',
    '</feed>',
    '',
  ].join('\n');

const FORUM_TITLE = 'Harbour forum with Mara Quill';
const FORUM_TEXT = 'Mara Quill will speak at the harbour forum on March 30 in Harborvale.';
const FORUM_LINK = 'https://civic.harborvale.example/events/harbour-forum';

const civicSource = (authority: SourceSpec['authority']): SourceSpec => ({
  id: 'src-civic',
  status: 'active',
  adapter: 'feed',
  url: CIVIC_URL,
  cadence_minutes: 30,
  authority,
  role_titles_apply: false,
});

const civicRun = (authority: SourceSpec['authority'], link: string) => {
  const source = civicSource(authority);
  const body = atom(link, FORUM_TITLE, FORUM_TEXT);
  const env = setupEvents(
    configFiles([source]),
    new Map<string, FetchAnswer>([[CIVIC_URL, fetched(body)]]),
  );
  return { env, source, item: itemByKey(feedItems(body), CIVIC_KEY) };
};

describe('review: the reader gets the source’s own address and its authority (rule 4)', () => {
  it.effect('an entry whose address is its source’s own: the event has no event address', () => {
    const { env, source, item } = civicRun('organizer_first_party', CIVIC_URL);
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      const event = onlyEvent(env);
      expect(event.date).toBe('2026-03-30');
      expect(event.eventUrl).toBeNull();
      expect(signalOf(item, source, EVENTS_CONFIG_SPEC, DAY_1).facts.eventUrl).toBeNull();
    });
  });

  it.effect('the control: an entry with its own address on the same source keeps it', () => {
    const { env } = civicRun('organizer_first_party', FORUM_LINK);
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      expect(onlyEvent(env).eventUrl).toBe(FORUM_LINK);
    });
  });

  it.effect('an official_office source is first party: its entry’s address is the event’s', () => {
    const { env, source, item } = civicRun('official_office', FORUM_LINK);
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      const event = onlyEvent(env);
      expect(event.eventUrl).toBe(FORUM_LINK);
      expect(signalContextFor(source, EVENTS_CONFIG_SPEC, DAY_1).firstParty).toBe(true);
      expect(
        readEventSignal(item, signalContextFor(source, EVENTS_CONFIG_SPEC, DAY_1)),
      ).not.toBeNull();
    });
  });

  it.effect('the control: a major_news source is not first party: no event address', () => {
    const { env } = civicRun('major_news', FORUM_LINK);
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      expect(onlyEvent(env).eventUrl).toBeNull();
    });
  });
});

// ---------------------------------------------------------------------------------------

describe('review: the counts of a normal run, and the one read with the feature off', () => {
  it.effect('no signalsFailed in the summary and no signals_failed on run_finished', () => {
    const env = setupEvents();
    return Effect.gen(function* () {
      const summary = yield* runAt(env, DAY_1);
      expect(keysOf(summary)).toEqual([
        'alerts',
        'events',
        'eventsChanged',
        'failed',
        'items',
        'matched',
        'sources',
        'stored',
      ]);
      const [finished] = finishedLines(env.sink.lines);
      expect(finished).toBeDefined();
      expect(keysOf(finished ?? {})).not.toContain('signals_failed');
    });
  });

  const RUN_FIXTURE: ReadonlyArray<FileEntry> = [
    [SOURCES, fixture('run/config/sources.json')],
    [SUBJECT, fixture('run/config/subject.json')],
  ];
  const runAnswers = (): Map<string, FetchAnswer> =>
    new Map<string, FetchAnswer>([
      [
        'https://ledger.harborvale.example/feed.xml',
        fetched(fixture('run/feeds/news.xml.txt'), '"ledger-5102"', null),
      ],
      [
        'https://bulletin.saltmarsh.example/atom.xml',
        fetched(fixture('run/feeds/bulletin.xml.txt'), null, 'Sat, 14 Mar 2026 12:00:00 GMT'),
      ],
    ]);

  it.effect('with the feature off, config/events.json is read once', () => {
    const env = setupEvents(RUN_FIXTURE, runAnswers());
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      expect(env.store.reads.filter((path) => path === EVENTS_CONFIG)).toHaveLength(1);
    });
  });

  it.effect('a store that cannot answer that read fails the run as storage', () => {
    const env = setupEvents(RUN_FIXTURE, runAnswers());
    env.store.failReads.add(EVENTS_CONFIG);
    return Effect.gen(function* () {
      const failure = yield* failAt(env, DAY_1);
      expect(failure).toEqual({ _tag: 'RunFailure', errorClass: 'storage' });
      expect(env.store.writes).toEqual([]);
      expect(env.store.files.has(digestPath(TODAY_1))).toBe(false);
    });
  });
});
