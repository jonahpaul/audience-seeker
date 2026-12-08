// Events in a run when something fails: docs/decisions/0021, rule 2's refusals of
// config/events.json, and acceptance criteria 12 (malformed stored state, rule 3), 13 (a failed
// write, rules 10 and 11) and 14 (a failed or "not modified" source, rule 13). The harness and
// fixtures are in tests/support/events-run.ts; the happy paths are in run.events.test.ts.
//
// Clock: DAY_1 is 2026-03-14T20:00:00Z, 2026-03-15 06:00 in the configured zone Etc/GMT-10.
// Every name, place and host is invented; hosts are under .example.
import { describe, expect, it } from '@effect/vitest';
import { Effect } from 'effect';

import { createEvent, eventId, type EventRecord } from '../../src/domain/events.js';
import { ALERTS } from '../support/alerts-run.js';
import { renderingsOf } from '../support/config-checks.js';
import {
  asSource,
  canonicalText,
  configFiles,
  DAY_1,
  DAY_2,
  digestPath,
  EVENTS,
  EVENTS_CONFIG,
  EVENTS_CONFIG_SPEC,
  eventsIn,
  eventsText,
  EVIDENCE,
  evidenceIdOf,
  expectSafeEventLog,
  failAt,
  fileOf,
  HALL_KEY,
  HALL_URL,
  HEALTH,
  HOUR,
  LEDGER_URL,
  MAIN_SOURCES,
  MARKERS,
  NOTES_URL,
  objectOf,
  README,
  runAt,
  setupEvents,
  SIGNALS,
  signalsIn,
  TODAY_1,
  withFile,
  writtenPaths,
  type EventsConfigSpec,
  type EventsEnv,
  type FileEntry,
} from '../support/events-run.js';
import { fetched, fetchFailure, NOT_MODIFIED, type FetchAnswer } from '../support/run-layers.js';

const GALA_ID = String(eventId(asSource('src-hall'), HALL_KEY));
const HALL_ID = evidenceIdOf('src-hall', HALL_KEY);

/** Text of the fixtures and configuration that must reach no log line and no error. */
const NEEDLES: ReadonlyArray<string> = [
  'spring gala',
  'lantern',
  'harborvale',
  'harbourvale',
  'saltmarsh',
  'mara quill',
  'seatline',
  'streamhall',
  'etc/gmt',
  '2026-03-28',
  'evt-',
  'ev-',
  '.example',
  'src-elsewhere',
  'planted',
];

const expectSafeFailure = (failure: unknown): void => {
  const text = renderingsOf(failure).join('\n').toLowerCase();
  for (const needle of NEEDLES) expect(text.includes(needle), `error holds ${needle}`).toBe(false);
};

/** The state a clean first run of the main fixtures leaves, from a run in its own env. */
const afterFirstRun = (): Effect.Effect<FileEntry[], unknown> =>
  Effect.gen(function* () {
    const env = setupEvents();
    yield* runAt(env, DAY_1);
    return [...env.store.files.entries()];
  });

// ---------------------------------------------------------------------------------------
// Rule 2: config/events.json that does not decode is a config failure before any request.

const PLACE = EVENTS_CONFIG_SPEC.places[0];

const configCases: ReadonlyArray<readonly [string, string]> = [
  ['not JSON', '{"window_days": 120,'],
  ['an empty file', ''],
  ['an array', '[]\n'],
  ['window_days 0', canonicalText({ ...EVENTS_CONFIG_SPEC, window_days: 0 })],
  ['window_days 731', canonicalText({ ...EVENTS_CONFIG_SPEC, window_days: 731 })],
  ['an unknown key', canonicalText({ ...EVENTS_CONFIG_SPEC, planted_key: 1 })],
  [
    'no listing_sources',
    canonicalText({
      window_days: 120,
      office_ends: null,
      places: EVENTS_CONFIG_SPEC.places,
      ticket_hosts: [],
      video_hosts: [],
    }),
  ],
  [
    'a listing source that is not a configured source',
    canonicalText({ ...EVENTS_CONFIG_SPEC, listing_sources: ['src-elsewhere'] }),
  ],
  [
    'a place in a zone the runtime does not know',
    canonicalText({ ...EVENTS_CONFIG_SPEC, places: [{ ...PLACE, time_zone: 'Planted/Nowhere' }] }),
  ],
  [
    'a ticket host with a scheme',
    canonicalText({ ...EVENTS_CONFIG_SPEC, ticket_hosts: ['https://seatline.example'] }),
  ],
];

describe('rule 2: config/events.json that does not decode fails the run as config', () => {
  for (const [label, text] of configCases) {
    it.effect(`${label}: config, no request, nothing written`, () => {
      const env = setupEvents(withFile(configFiles(), EVENTS_CONFIG, text));
      const before = new Map(env.store.files);
      return Effect.gen(function* () {
        const failure = yield* failAt(env, DAY_1);
        expect(failure).toEqual({ _tag: 'RunFailure', errorClass: 'config' });
        expect(env.fetcher.requests).toEqual([]);
        expect(env.store.writes).toEqual([]);
        expect(env.store.files).toEqual(before);
        expectSafeEventLog(env.sink.lines, NEEDLES);
        expectSafeFailure(failure);
      });
    });
  }

  it.effect(
    'a listing source that is configured: accepted (the neighbour of the row above)',
    () => {
      const config: EventsConfigSpec = { ...EVENTS_CONFIG_SPEC, listing_sources: ['src-notes'] };
      const env = setupEvents(configFiles(MAIN_SOURCES, config));
      return Effect.gen(function* () {
        const summary = yield* runAt(env, DAY_1);
        expect(summary.events).toBeGreaterThan(0);
      });
    },
  );
});

// ---------------------------------------------------------------------------------------
// Criterion 12 (rule 3): stored events or signals that do not decode.

/** A well-formed events file text, then broken by `patch` on its one event. */
const eventsFileWith = (patch: Readonly<Record<string, unknown>>): string => {
  const record: EventRecord = createEvent({
    evidence: {
      id: HALL_ID,
      source: asSource('src-hall'),
      authority: 'organizer_first_party',
      itemKey: HALL_KEY,
      url: null,
      title: 'Planted stored title',
      publishedAt: null,
      firstSeen: TODAY_1,
      match: 'name',
      excerpt: 'Planted stored excerpt.',
      contentHash: 'ab'.repeat(32),
    },
    facts: {
      title: 'Planted stored title',
      date: null,
      startTime: null,
      timeZone: null,
      city: null,
      venue: null,
      organizer: null,
      eventUrl: null,
      registrationUrl: null,
      livestreamUrl: null,
      eventClass: 'unknown',
      accessClass: 'unknown',
      registrationState: 'unknown',
    },
    today: TODAY_1,
  });
  const file = objectOf(eventsText([record]));
  const [event] = Array.isArray(file['events']) ? file['events'] : [];
  return canonicalText({ ...file, events: [{ ...Object(event), ...patch }] });
};

const SIGNAL = {
  attributed: false,
  content_hash: 'ab'.repeat(32),
  id: HALL_ID,
  livestream: false,
  notice: null,
  wording: 'plain',
};

const malformedCases: ReadonlyArray<readonly [string, string, string]> = [
  ['events: not JSON', EVENTS, '{"events": ['],
  ['events: an empty file', EVENTS, ''],
  ['events: version 2', EVENTS, canonicalText({ events: [], version: 2 })],
  ['events: an unknown key', EVENTS, canonicalText({ events: [], planted: 1, version: 1 })],
  ['events: an event with score 101', EVENTS, eventsFileWith({ score: 101 })],
  ['events: an event id of the wrong form', EVENTS, eventsFileWith({ id: 'evt-planted' })],
  ['signals: not JSON', SIGNALS, '{"signals": ['],
  ['signals: an empty file', SIGNALS, ''],
  ['signals: version 2', SIGNALS, canonicalText({ signals: [], version: 2 })],
  ['signals: an unknown key', SIGNALS, canonicalText({ planted: 1, signals: [], version: 1 })],
  ['signals: a repeated id', SIGNALS, canonicalText({ signals: [SIGNAL, SIGNAL], version: 1 })],
  [
    'signals: a wording outside the set',
    SIGNALS,
    canonicalText({ signals: [{ ...SIGNAL, wording: 'planted' }], version: 1 }),
  ],
  [
    'signals: an id without the evidence-id shape',
    SIGNALS,
    canonicalText({ signals: [{ ...SIGNAL, id: 'evt-planted' }], version: 1 }),
  ],
  [
    'signals: a content hash that is not 64 lower-case hex characters',
    SIGNALS,
    canonicalText({ signals: [{ ...SIGNAL, content_hash: 'AB'.repeat(32) }], version: 1 }),
  ],
  [
    'signals: an entry without its content hash',
    SIGNALS,
    canonicalText({
      signals: [Object.fromEntries(Object.entries(SIGNAL).filter(([k]) => k !== 'content_hash'))],
      version: 1,
    }),
  ],
];

/** Answers that differ from the first run's, so a run that went ahead would write. */
const changedAnswers = (): Map<string, FetchAnswer> => {
  const answers = new Map<string, FetchAnswer>();
  for (const url of [HALL_URL, LEDGER_URL, NOTES_URL]) answers.set(url, fetched('<feed/>'));
  return answers;
};

describe('criterion 12: malformed stored events or signals (C09)', () => {
  for (const [label, path, text] of malformedCases) {
    it.effect(`${label}: storage, no request, nothing written`, () => {
      return Effect.gen(function* () {
        const files = withFile(yield* afterFirstRun(), path, text);
        const env = setupEvents(files, changedAnswers());
        const before = new Map(env.store.files);
        const failure = yield* failAt(env, DAY_2);
        expect(failure).toEqual({ _tag: 'RunFailure', errorClass: 'storage' });
        expect(env.fetcher.requests).toEqual([]);
        expect(env.store.writes).toEqual([]);
        expect(env.store.files).toEqual(before);
        expect(env.store.files.get(path)).toBe(text);
        expectSafeEventLog(env.sink.lines, NEEDLES);
        expectSafeFailure(failure);
      });
    });
  }

  for (const path of [EVENTS, SIGNALS]) {
    it.effect(`a store that cannot read ${path}: storage, no request, nothing written`, () => {
      return Effect.gen(function* () {
        const env = setupEvents(yield* afterFirstRun(), changedAnswers());
        env.store.failReads.add(path);
        const failure = yield* failAt(env, DAY_2);
        expect(failure).toEqual({ _tag: 'RunFailure', errorClass: 'storage' });
        expect(env.fetcher.requests).toEqual([]);
        expect(env.store.writes).toEqual([]);
      });
    });
  }

  it.effect(
    'the files are read: a run with both absent and one with both empty both succeed',
    () => {
      const emptyEvents = canonicalText({ events: [], version: 1 });
      const emptySignals = canonicalText({ signals: [], version: 1 });
      const absent = setupEvents();
      const empty = setupEvents([...configFiles(), [EVENTS, emptyEvents], [SIGNALS, emptySignals]]);
      return Effect.gen(function* () {
        yield* runAt(absent, DAY_1);
        yield* runAt(empty, DAY_1);
        expect(absent.store.reads).toContain(EVENTS);
        expect(absent.store.reads).toContain(SIGNALS);
        for (const path of [EVENTS, SIGNALS]) {
          expect(empty.store.files.get(path), path).toBe(absent.store.files.get(path));
        }
        expect(eventsIn(empty).map((event) => event.id)).toEqual([GALA_ID]);
      });
    },
  );

  it.effect('both files are read before the first request', () => {
    const env = setupEvents();
    let readsAtFirstRequest: ReadonlyArray<string> | null = null;
    const answers = env.fetcher.answers;
    const original = answers.get.bind(answers);
    answers.get = (url: string) => {
      readsAtFirstRequest ??= [...env.store.reads];
      return original(url);
    };
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      expect(readsAtFirstRequest).toContain(EVENTS);
      expect(readsAtFirstRequest).toContain(SIGNALS);
      expect(readsAtFirstRequest).toContain(EVENTS_CONFIG);
    });
  });
});

// ---------------------------------------------------------------------------------------
// Criterion 13 (rules 10 and 11): a failed write.

const WRITE_ORDER: ReadonlyArray<string> = [
  EVIDENCE,
  HEALTH,
  EVENTS,
  SIGNALS,
  ALERTS,
  MARKERS,
  digestPath(TODAY_1),
  README,
];

/** Every file of `env` equals the file of `clean`, and both hold the same paths. */
const expectSameFiles = (env: EventsEnv, clean: EventsEnv): void => {
  const paths = [...clean.store.files.keys()].sort();
  expect([...env.store.files.keys()].sort()).toEqual(paths);
  for (const path of paths)
    expect(env.store.files.get(path), path).toBe(clean.store.files.get(path));
};

describe('criterion 13: a write that fails (rules 10 and 11, C11)', () => {
  it.effect('the events file: storage; no markers; the next run makes the events', () => {
    const env = setupEvents();
    const clean = setupEvents();
    env.store.failWrites.add(EVENTS);
    return Effect.gen(function* () {
      const failure = yield* failAt(env, DAY_1);
      expect(failure).toEqual({ _tag: 'RunFailure', errorClass: 'storage' });
      expect(env.store.failedWrites).toEqual([EVENTS]);
      expect(writtenPaths(env)).toEqual([EVIDENCE, HEALTH]);
      expect(env.store.files.has(MARKERS)).toBe(false);
      expect(env.store.files.has(EVENTS)).toBe(false);
      expect(env.store.files.has(SIGNALS)).toBe(false);
      expectSafeEventLog(env.sink.lines, NEEDLES);
      expectSafeFailure(failure);

      env.store.failWrites.clear();
      const summary = yield* runAt(env, DAY_1);
      expect(summary.events).toBe(1);
      expect(eventsIn(env).map((event) => event.id)).toEqual([GALA_ID]);
      yield* runAt(clean, DAY_1);
      expectSameFiles(env, clean);
    });
  });

  for (const path of WRITE_ORDER) {
    it.effect(`a failed write of ${path}: only the files before it; the next run ends it`, () => {
      const env = setupEvents();
      const clean = setupEvents();
      env.store.failWrites.add(path);
      return Effect.gen(function* () {
        const failure = yield* failAt(env, DAY_1);
        expect(failure.errorClass).toBe('storage');
        expect(env.store.failedWrites).toEqual([path]);
        expect(writtenPaths(env)).toEqual(WRITE_ORDER.slice(0, WRITE_ORDER.indexOf(path)));
        if (WRITE_ORDER.indexOf(path) <= WRITE_ORDER.indexOf(MARKERS)) {
          expect(env.store.files.has(MARKERS)).toBe(false);
        }

        env.store.failWrites.clear();
        yield* runAt(env, DAY_1);
        yield* runAt(clean, DAY_1);
        expectSameFiles(env, clean);
        expect(signalsIn(env).map((one) => one.id)).toContain(HALL_ID);
      });
    });
  }
});

// ---------------------------------------------------------------------------------------
// Criterion 14 (rule 13): a failed source and a "not modified" source.

const failedAnswers: ReadonlyArray<readonly [string, FetchAnswer]> = [
  ['a server error', fetchFailure('http_server_error')],
  ['a network failure', fetchFailure('network')],
  ['a page that is not a feed', fetched('<!DOCTYPE html><html><body>moved</body></html>')],
];

describe('criterion 14: a failed source and a "not modified" source leave their events untouched', () => {
  for (const [label, answer] of failedAnswers) {
    for (const [when, at] of [
      ['an hour later', DAY_1 + HOUR],
      ['the next day', DAY_2],
    ] as const) {
      it.effect(`the hall: ${label}, the ledger: not modified, ${when}`, () => {
        const env = setupEvents();
        return Effect.gen(function* () {
          yield* runAt(env, DAY_1);
          const events = fileOf(env, EVENTS);
          const signals = fileOf(env, SIGNALS);
          env.fetcher.answers.set(HALL_URL, answer);
          env.fetcher.answers.set(LEDGER_URL, NOT_MODIFIED);
          const writes = env.store.writes.length;
          const summary = yield* runAt(env, at);
          expect(summary.failed).toBe(1);
          expect(summary.events).toBe(1);
          expect(summary.eventsChanged).toBe(0);
          expect(writtenPaths(env, writes)).not.toContain(EVENTS);
          expect(writtenPaths(env, writes)).not.toContain(SIGNALS);
          expect(fileOf(env, EVENTS)).toBe(events);
          expect(fileOf(env, SIGNALS)).toBe(signals);
          const [event] = eventsIn(env);
          expect(event?.status).toBe('confirmed');
          expect(event?.score).toBe(95);
          expectSafeEventLog(env.sink.lines, NEEDLES);
        });
      });
    }
  }

  it.effect('every source not modified: nothing about events is written', () => {
    const env = setupEvents();
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      for (const url of [HALL_URL, LEDGER_URL, NOTES_URL])
        env.fetcher.answers.set(url, NOT_MODIFIED);
      const writes = env.store.writes.length;
      const summary = yield* runAt(env, DAY_1 + HOUR);
      expect(summary).toMatchObject({ items: 0, events: 1, eventsChanged: 0 });
      expect(writtenPaths(env, writes)).toEqual([MARKERS]);
    });
  });
});
