// An implementer's extra tests for docs/decisions/0021, on points the note settles and the test
// author's tests do not pin:
//
// 1. "Empty files": with the feature on, a first run that finds no event still writes the events
//    file and the signals file, empty, in rule 10's order. (run.events.test.ts reads an absent
//    file as an empty list, so it does not tell an empty file from none.)
//    Breakage: writing either file only when its list is not empty.
// 2. Rule 2's "cleaned text" and "no city twice": city, alias and venue texts are cleaned as a
//    subject name is (docs/decisions/0003: invisible characters removed, white space collapsed
//    and trimmed) and kept cleaned; two cities are the same when they are equal after cleaning
//    and without regard to letter case, the equality a source's extra terms use (0014). Such a
//    repeat fails the run as `config` before any request.
//    Breakage: comparing cities as written, or keeping the text uncleaned.
// 3. "A reader that throws costs one entry, not the source" (added after the review). The real
//    reader cannot be made to throw from outside, so the run is given one through runWithReader,
//    the seam runWith calls with readEventSignal. The hall's entry changes its time and its
//    reader throws: the hall's record is still stored, the hall's stored signal is untouched (old
//    hash), signals_failed is 1, and no log line holds the entry's text or the thrown message.
//    The next run, with the real reader, applies the change.
//    Breakages: the throw is not caught (the hall then fails as a source and its record is lost);
//    the entry is treated as carrying no signal (its stored signal is then deleted, the hashes
//    differ).
// 4. One evidence id twice in one answer, the last reading throwing ("Added after the reviewer
//    confirmed these fixes"): the entry is in neither list, whatever the earlier one gave. Its
//    record (the last entry's) is stored; no signal is stored and no event is made.
//    Breakage: the earlier reading is kept (an event dated by the earlier entry appears).
//
// Every name, place and host is invented; hosts are under .example.
import { describe, expect, it } from '@effect/vitest';
import { Effect, Result } from 'effect';
import { TestClock } from 'effect/testing';

import { readEventSignal } from '../../src/domain/event-signal.js';
import { decodeEventsConfig } from '../../src/domain/events-config.js';
import { runWithReader, type ReadEventSignal } from '../../src/pipeline/run.js';
import { ALERTS } from '../support/alerts-run.js';
import {
  canonicalText,
  configFiles,
  DAY_1,
  DAY_2,
  digestPath,
  EVENTS,
  EVENTS_CONFIG,
  EVENTS_CONFIG_SPEC,
  EVIDENCE,
  evidenceIdOf,
  evidenceIn,
  eventsIn,
  expectSafeEventLog,
  failAt,
  fileOf,
  finishedLines,
  HALL_BODY_LATER,
  HALL_KEY,
  HALL_URL,
  HEALTH,
  HOUR,
  recordOf,
  MAIN_SOURCES,
  MARKERS,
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
  type SourceSpec,
} from '../support/events-run.js';
import { fetched, type FetchAnswer } from '../support/run-layers.js';

const EMPTY_EVENTS = '{\n  "events": [],\n  "version": 1\n}\n';
const EMPTY_SIGNALS = '{\n  "signals": [],\n  "version": 1\n}\n';

describe('a first run that finds no event writes both files, empty', () => {
  it.effect('window_days 10 puts the gala out of reach: empty files, in rule 10’s order', () => {
    const config: EventsConfigSpec = { ...EVENTS_CONFIG_SPEC, window_days: 10 };
    const env = setupEvents(configFiles(MAIN_SOURCES, config));
    return Effect.gen(function* () {
      const summary = yield* runAt(env, DAY_1);
      expect(summary).toMatchObject({ events: 0, eventsChanged: 0 });
      expect(fileOf(env, EVENTS)).toBe(EMPTY_EVENTS);
      expect(fileOf(env, SIGNALS)).toBe(EMPTY_SIGNALS);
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
});

const PLACE = {
  city: 'Harborvale',
  aliases: ['Harbourvale'],
  venues: ['Lantern Hall'],
  time_zone: 'Etc/GMT-10',
};

describe('configured place texts are cleaned, and a city is not given twice in another form', () => {
  it('white space and invisible characters are cleaned away, and the cleaned text is kept', () => {
    const decoded = decodeEventsConfig({
      ...EVENTS_CONFIG_SPEC,
      places: [
        {
          city: '  Harbor​vale\t',
          aliases: ['Harbour   vale'],
          venues: ['\nLantern  Hall '],
          time_zone: 'Etc/GMT-10',
        },
      ],
    });
    expect(Result.isSuccess(decoded)).toBe(true);
    if (Result.isFailure(decoded)) return;
    expect(decoded.success.places).toEqual([
      {
        city: 'Harborvale',
        aliases: ['Harbour vale'],
        venues: ['Lantern Hall'],
        timeZone: 'Etc/GMT-10',
      },
    ]);
  });

  it('a city repeated in another letter case and white space: refused at the later city', () => {
    const decoded = decodeEventsConfig({
      ...EVENTS_CONFIG_SPEC,
      places: [PLACE, { ...PLACE, city: ' HARBORVALE  ' }],
    });
    expect(Result.isFailure(decoded)).toBe(true);
    if (Result.isSuccess(decoded)) return;
    expect(decoded.failure.issues).toEqual([{ path: 'places[1].city', code: 'duplicate_id' }]);
  });

  it.effect('the run fails as config with no request and nothing written', () => {
    const config = canonicalText({
      ...EVENTS_CONFIG_SPEC,
      places: [PLACE, { ...PLACE, city: 'harborVALE' }],
    });
    const files = withFile(configFiles(), EVENTS_CONFIG, config);
    const env = setupEvents(files);
    return Effect.gen(function* () {
      const failure = yield* failAt(env, DAY_1);
      expect(failure).toEqual({ _tag: 'RunFailure', errorClass: 'config' });
      expect(env.fetcher.requests).toEqual([]);
      expect(env.store.writes).toEqual([]);
    });
  });
});

// ---------------------------------------------------------------------------------------

const HALL_ID = evidenceIdOf('src-hall', HALL_KEY);
const PLANTED_MESSAGE = 'plantedReaderFailure: Spring gala with Mara Quill at Harborvale';

/** The real reader, except that it throws for the hall's entry. */
const throwsForHall: ReadEventSignal = (item, context) => {
  if (item.key === HALL_KEY) throw new Error(PLANTED_MESSAGE);
  return readEventSignal(item, context);
};

const runWithReaderAt = (env: EventsEnv, at: number, read: ReadEventSignal) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(at);
    return yield* Effect.provide(runWithReader({ adapters: null }, read), env.layer);
  });

describe('a reader that throws costs one entry, not the source ("Added after the review")', () => {
  it.effect('record stored, stored signal untouched, signals_failed 1, nothing logged', () => {
    const env = setupEvents();
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      const oldHash = recordOf(evidenceIn(env), HALL_ID).contentHash;
      const hallSignal = signalsIn(env).find((one) => one.id === HALL_ID);
      expect(hallSignal?.contentHash).toBe(oldHash);
      const lines = env.sink.lines.length;

      env.fetcher.answers.set(HALL_URL, fetched(HALL_BODY_LATER, '"hall-2"', null));
      const summary = yield* runWithReaderAt(env, DAY_2, throwsForHall);
      expect(summary).toMatchObject({ failed: 0, signalsFailed: 1, events: 1 });
      expect(recordOf(evidenceIn(env), HALL_ID).contentHash).not.toBe(oldHash);
      expect(signalsIn(env).find((one) => one.id === HALL_ID)).toEqual(hallSignal);
      expect(eventsIn(env)[0]?.startTime).toBe('18:30');
      const later = env.sink.lines.slice(lines);
      expect(finishedLines(later)[0]).toMatchObject({ signals_failed: 1, failed: 0 });
      expectSafeEventLog(later, [
        'planted',
        'spring gala',
        'mara quill',
        'harborvale',
        'error',
        'ev-',
        'evt-',
      ]);

      // The stored hash is still the old one, so the next run sees the change and applies it.
      yield* runAt(env, DAY_2 + HOUR);
      expect(eventsIn(env)[0]?.startTime).toBe('19:30');
      expect(signalsIn(env).find((one) => one.id === HALL_ID)?.contentHash).toBe(
        recordOf(evidenceIn(env), HALL_ID).contentHash,
      );
    });
  });
});

// ---------------------------------------------------------------------------------------

const BOARD_URL = 'https://board.harborvale.example/feed.atom';
const BOARD_KEY = 'tag:board.harborvale.example,2026:b1';

/** One answer holding the same entry twice: a forum on March 20, then on March 22. */
const TWICE = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<feed xmlns="http://www.w3.org/2005/Atom">',
  '<title>Invented feed</title>',
  '<id>tag:board.harborvale.example,2026:feed</id>',
  '<updated>2026-03-14T00:00:00Z</updated>',
  ...['March 20', 'March 22'].map((day) =>
    [
      '<entry>',
      `<id>${BOARD_KEY}</id>`,
      '<link rel="alternate" href="https://board.harborvale.example/2026/forum"/>',
      '<title>Harbour forum with Mara Quill</title>',
      '<updated>2026-03-14T06:00:00Z</updated>',
      `<summary>The harbour forum with Mara Quill is ${day} in Harborvale.</summary>`,
      '</entry>',
    ].join('\n'),
  ),
  '</feed>',
  '',
].join('\n');

/** The real reader, except that it throws for the later of the two entries. */
const throwsForLater: ReadEventSignal = (item, context) => {
  if (item.text?.includes('March 22') === true) throw new Error(PLANTED_MESSAGE);
  return readEventSignal(item, context);
};

describe('an id twice in one answer, the last reading throwing: in neither list', () => {
  it.effect('the record is stored; no signal, no event, signals_failed 1', () => {
    const board: SourceSpec = {
      id: 'src-board',
      status: 'active',
      adapter: 'feed',
      url: BOARD_URL,
      cadence_minutes: 30,
      authority: 'organizer_first_party',
      role_titles_apply: false,
    };
    const env = setupEvents(
      configFiles([board]),
      new Map<string, FetchAnswer>([[BOARD_URL, fetched(TWICE)]]),
    );
    return Effect.gen(function* () {
      const summary = yield* runWithReaderAt(env, DAY_1, throwsForLater);
      expect(summary).toMatchObject({ failed: 0, stored: 1, signalsFailed: 1, events: 0 });
      const [stored] = evidenceIn(env);
      expect(stored?.excerpt).toContain('March 22');
      expect(signalsIn(env)).toEqual([]);
      expect(eventsIn(env)).toEqual([]);
    });
  });
});
