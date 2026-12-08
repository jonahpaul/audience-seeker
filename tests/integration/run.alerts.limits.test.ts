// The limits of the alerts file in a run: docs/decisions/0026, "Added after the review (part A)".
// At most 200 alerts are written, the first 200 in alertsFor's order, and the count in the
// summary and the log is the number written; a read error of the file with events on fails the
// run before any request, and with events off the file is never read. Also the cross-check with
// the delivery script for a file holding more than five alerts (part B, rule 5).
//
// More than 200 alerts cannot come from feeds in one run here, so the state is planted, as the
// events tests plant it: evidence records of an organizer's source, their stored signals, and
// events built with 0017's createEvent and scored with 0020's rescore, each confirmed, open to
// attend and first seen on the run's day. The organizer's feed fails, so nothing is read and the
// run only rescores the planted events. Every name, place and host is invented.
import { afterEach, describe, expect, it } from '@effect/vitest';
import { Effect } from 'effect';

import { rescore } from '../../src/domain/event-score.js';
import { createEvent, type EventRecord } from '../../src/domain/events.js';
import { encodeEvidenceFile, type Evidence } from '../../src/domain/records.js';
import {
  ALERTS,
  alertsCountOf,
  alertsText,
  expectedAlerts,
  storedAlertsIn,
} from '../support/alerts-run.js';
import { makeRecord } from '../support/dashboard-data.js';
import { UNKNOWN_FACTS } from '../support/event-checks.js';
import {
  configFiles,
  DAY_1,
  EVENT_DAY,
  EVENTS,
  eventsIn,
  eventsText,
  EVIDENCE,
  evidenceIn,
  failAt,
  fileOf,
  finishedLines,
  HALL,
  HALL_URL,
  MAIN_SOURCES,
  runAt,
  scoredItemOf,
  setupEvents,
  SIGNALS,
  signalsText,
  TODAY_1,
  ZONE,
  type FileEntry,
  type StoredSignalShape,
} from '../support/events-run.js';
import {
  createdIssue,
  folderWith,
  loadScript,
  outcome,
  removeFolders,
  REPO,
  service,
} from '../support/notify-checks.js';
import { fetchFailure, type FetchAnswer } from '../support/run-layers.js';

afterEach(() => {
  removeFolders();
});

const LIMIT = 200;

const textOf = (value: unknown, what: string): string => {
  if (typeof value !== 'string') throw new Error(`${what} is not text`);
  return value;
};

/** The planted records, signals and events: `count` confirmed events, each open to attend. */
const plantedState = (count: number): FileEntry[] => {
  const records: Evidence[] = [];
  const signals: StoredSignalShape[] = [];
  const events: EventRecord[] = [];
  for (let i = 0; i < count; i += 1) {
    const head = `b${i.toString(16).padStart(3, '0')}`;
    const record = makeRecord(head, TODAY_1, {
      source: 'src-hall',
      authority: 'organizer_first_party',
      itemKey: `tag:hall.harborvale.example,2026:gathering-${head}`,
      url: `https://hall.harborvale.example/events/gathering-${head}`,
      title: `Harbour gathering ${head} with Mara Quill`,
      publishedAt: '2026-03-14T08:00:00.000Z',
      contentHash: 'c4'.repeat(32),
    });
    const signal: StoredSignalShape = {
      id: record.id,
      contentHash: record.contentHash,
      wording: 'plain',
      attributed: false,
      livestream: false,
      notice: null,
    };
    const created = createEvent({
      evidence: record,
      facts: {
        ...UNKNOWN_FACTS,
        title: record.title,
        date: EVENT_DAY,
        startTime: '18:30',
        timeZone: ZONE,
        city: 'Harborvale',
        venue: 'Lantern Hall',
        eventUrl: record.url,
        accessClass: 'open_in_person',
        registrationState: 'not_applicable',
      },
      today: TODAY_1,
    });
    const context = { today: TODAY_1, officeEnds: null };
    events.push(rescore(created, [scoredItemOf(record, signal)], context));
    records.push(record);
    signals.push(signal);
  }
  return [
    ...configFiles([HALL]),
    [EVIDENCE, textOf(encodeEvidenceFile(records), 'the evidence file')],
    [SIGNALS, signalsText(signals)],
    [EVENTS, eventsText(events)],
  ];
};

/** The organizer's feed fails, so the run reads nothing and rescores the planted events. */
const failingHall = (): Map<string, FetchAnswer> =>
  new Map<string, FetchAnswer>([[HALL_URL, fetchFailure('http_server_error')]]);

const plantedRun = (count: number) => setupEvents(plantedState(count), failingHall());

// ---------------------------------------------------------------------------------------
// At most 200 alerts.

describe('the run writes at most 200 alerts, the first in alertsFor’s order', () => {
  it.effect('fixture check: 205 planted events give 205 alerts due, one per event', () => {
    // Passes before the limit exists: what alertsFor gives for the state the run stores.
    const env = plantedRun(205);
    return Effect.gen(function* () {
      const summary = yield* runAt(env, DAY_1);
      expect(summary.failed).toBe(1);
      const events = eventsIn(env);
      expect(events).toHaveLength(205);
      for (const event of events) expect(event.status).toBe('confirmed');
      const alerts = expectedAlerts(env, TODAY_1);
      expect(alerts).toHaveLength(205);
      expect(new Set(alerts.map((alert) => alert.eventId)).size).toBe(205);
      for (const alert of alerts) {
        expect(alert.kind).toBe('actionable');
        expect(alert.day).toBe(TODAY_1);
      }
      expect(evidenceIn(env)).toHaveLength(205);
    });
  });

  it.effect('205 due: the first 200, and 200 in the summary and on run_finished', () => {
    const env = plantedRun(205);
    return Effect.gen(function* () {
      const summary = yield* runAt(env, DAY_1);
      const alerts = expectedAlerts(env, TODAY_1);
      const text = fileOf(env, ALERTS);
      expect(text).toBe(alertsText(alerts.slice(0, LIMIT)));
      const stored = storedAlertsIn(text);
      expect(stored).toHaveLength(LIMIT);
      expect(stored.map((alert) => alert.key)).toEqual(
        alerts.slice(0, LIMIT).map((alert) => alert.key),
      );
      expect(alertsCountOf(summary)).toBe(LIMIT);
      const [finished] = finishedLines(env.sink.lines);
      expect(finished?.['alerts']).toBe(LIMIT);
    });
  });

  it.effect('exactly 200 due: all of them', () => {
    const env = plantedRun(LIMIT);
    return Effect.gen(function* () {
      const summary = yield* runAt(env, DAY_1);
      const alerts = expectedAlerts(env, TODAY_1);
      expect(alerts).toHaveLength(LIMIT);
      expect(fileOf(env, ALERTS)).toBe(alertsText(alerts));
      expect(alertsCountOf(summary)).toBe(LIMIT);
    });
  });

  it.effect('201 due: the last in alertsFor’s order is the one left out', () => {
    const env = plantedRun(201);
    return Effect.gen(function* () {
      const summary = yield* runAt(env, DAY_1);
      const alerts = expectedAlerts(env, TODAY_1);
      expect(alerts).toHaveLength(201);
      const keys = storedAlertsIn(fileOf(env, ALERTS)).map((alert) => alert.key);
      expect(keys).toHaveLength(LIMIT);
      expect(keys).not.toContain(alerts[LIMIT]?.key);
      expect(alertsCountOf(summary)).toBe(LIMIT);
    });
  });
});

// ---------------------------------------------------------------------------------------
// A read error of the file.

describe('a read error of state/alerts.json', () => {
  it.effect('events on, a first run: storage, before any request, nothing written', () => {
    const env = setupEvents();
    env.store.failReads.add(ALERTS);
    return Effect.gen(function* () {
      const failure = yield* failAt(env, DAY_1);
      expect(failure).toEqual({ _tag: 'RunFailure', errorClass: 'storage' });
      expect(env.fetcher.requests).toEqual([]);
      expect(env.store.writes).toEqual([]);
    });
  });

  it.effect('events on, after a run: storage, before any request, nothing written', () => {
    return Effect.gen(function* () {
      const first = setupEvents();
      yield* runAt(first, DAY_1);
      const env = setupEvents([...first.store.files.entries()]);
      env.store.failReads.add(ALERTS);
      const before = new Map(env.store.files);
      const failure = yield* failAt(env, DAY_1 + 3_600_000);
      expect(failure).toEqual({ _tag: 'RunFailure', errorClass: 'storage' });
      expect(env.fetcher.requests).toEqual([]);
      expect(env.store.writes).toEqual([]);
      expect(env.store.files).toEqual(before);
    });
  });

  it.effect('events off: the file is not read, and the run is as without the error', () => {
    const env = setupEvents(configFiles(MAIN_SOURCES, null));
    const clean = setupEvents(configFiles(MAIN_SOURCES, null));
    env.store.failReads.add(ALERTS);
    return Effect.gen(function* () {
      const summary = yield* runAt(env, DAY_1);
      const expected = yield* runAt(clean, DAY_1);
      expect(summary).toEqual(expected);
      expect(env.store.reads).not.toContain(ALERTS);
      expect(env.store.writes).toEqual(clean.store.writes);
      expect(env.sink.lines).toEqual(clean.sink.lines);
      expect(env.store.files.has(ALERTS)).toBe(false);
    });
  });
});

// ---------------------------------------------------------------------------------------
// The cross-check: more than five alerts in a file a run wrote.

const CREDENTIAL = ['cred', 'invented', '91be'].join('-');

const deliverAt = (text: string, today: string, fake: ReturnType<typeof service>) =>
  Effect.promise(async () => {
    const script = await loadScript();
    return script.deliver({
      folder: folderWith(text),
      token: CREDENTIAL,
      repo: REPO,
      dryRun: false,
      now: Date.parse(`${today}T12:00:00.000Z`),
      fetch: fake.fetch,
    });
  });

describe('cross-check: the delivery script sends five of a run’s file, defers the rest', () => {
  for (const [count, written] of [
    [7, 7],
    [205, LIMIT],
  ] as const) {
    it.effect(`${String(count)} due: sent 5, deferred ${String(written - 5)}`, () => {
      const env = plantedRun(count);
      return Effect.gen(function* () {
        yield* runAt(env, DAY_1);
        const text = fileOf(env, ALERTS);
        const stored = storedAlertsIn(text);
        expect(stored).toHaveLength(written);
        const fake = service();
        const result = yield* deliverAt(text, TODAY_1, fake);
        expect(result).toEqual(outcome('ok', { due: written, sent: 5, deferred: written - 5 }));
        const created = fake.creations().map((request) => createdIssue(request));
        const firstFive = stored.slice(0, 5).map(({ title, body }) => ({ title, body }));
        expect(created).toEqual(firstFive);
      });
    });
  }
});
