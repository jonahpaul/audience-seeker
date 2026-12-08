// The alerts file in a run: docs/decisions/0026, part A, rules 1 to 7 and acceptance criteria 1
// to 7, and a cross-check that a file the run writes passes the delivery script's check (part B,
// rule 2). Which alerts are due is 0025's (tests/unit/alerts.test.ts); here the expected file is
// alertsFor called with the run's day and the events and evidence the run stored, so these tests
// do not repeat 0025's rules. Each test also asserts literal facts: the kind, the event, the day.
//
// The run gets the harness of 0021 (tests/support/events-run.ts): the test fetcher, a store that
// records reads and writes, and a collecting log sink. The dry run (criterion 4) goes through the
// entry point over a temporary folder, as tests/integration/main.test.ts does.
//
// Clock: DAY_1 is 2026-03-14T20:00:00Z, 2026-03-15 06:00 in the configured zone Etc/GMT-10. The
// fixtures: an organizer's feed announces a spring gala on 2026-03-28 with tickets on sale, which
// makes an event the public can attend; a news feed reports it. Every name, place and host is
// invented; hosts are under .example.
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, describe, expect, it } from '@effect/vitest';
import { Effect, Layer } from 'effect';
import { TestClock } from 'effect/testing';

import { eventId } from '../../src/domain/events.js';
import { program, type MainOptions } from '../../src/main.js';
import { ALERT_KEY, triples } from '../support/alert-checks.js';
import {
  ALERTS,
  alertNeedles,
  alertsAllowListViolation,
  alertsCountOf,
  alertsText,
  EMPTY_ALERTS,
  expectedAlerts,
  expectedAlertsText,
  expectSafeAlertLog,
  storedAlertOf,
  storedAlertsIn,
} from '../support/alerts-run.js';
import {
  asSource,
  BOATHOUSE,
  BOATHOUSE_BODY,
  BOATHOUSE_URL,
  canonicalText,
  configFiles,
  DAY_1,
  DAY_2,
  DAY_3,
  AFTER,
  digestPath,
  EVENTS,
  EVENTS_CONFIG,
  EVENTS_CONFIG_SPEC,
  eventsIn,
  EVIDENCE,
  failAt,
  fileOf,
  finishedLines,
  fixture,
  HALL_BODY,
  HALL_BODY_CANCELLED,
  HALL_BODY_LATER,
  HALL_KEY,
  HALL_SENTENCE,
  HALL_URL,
  HEALTH,
  HOUR,
  LEDGER,
  LEDGER_URL,
  MAIN_SOURCES,
  mainAnswers,
  MARKERS,
  NOTES_URL,
  README,
  replaced,
  runAt,
  setupEvents,
  SIGNALS,
  SOURCES,
  SUBJECT,
  TODAY_1,
  TODAY_2,
  TODAY_3,
  withFile,
  writtenPaths,
  type EventsConfigSpec,
  type EventsEnv,
  type FileEntry,
} from '../support/events-run.js';
import {
  alertsFile,
  createdIssue,
  folderWith,
  loadScript,
  makeAlert,
  outcome,
  removeFolders,
  REPO,
  service,
  type StoredAlert,
} from '../support/notify-checks.js';
import {
  collectingSink,
  fetched,
  fetchFailure,
  NOT_MODIFIED,
  testFetcher,
  type FetchAnswer,
} from '../support/run-layers.js';

afterEach(() => {
  removeFolders();
});

/** The gala's id: 0017's eventId of the hall's entry, which created it. */
const GALA_ID = String(eventId(asSource('src-hall'), HALL_KEY));

const keysOf = (value: object): ReadonlyArray<string> => Object.keys(value).sort();

/** The alerts file of `env` as stored alerts, or null when it was not written. */
const storedIn = (env: EventsEnv): ReadonlyArray<StoredAlert> | null => {
  const text = env.store.files.get(ALERTS);
  return text === undefined ? null : storedAlertsIn(text);
};

/** Every file of `env` equals the file of `clean`, and both hold the same paths. */
const expectSameFiles = (env: EventsEnv, clean: EventsEnv): void => {
  const paths = [...clean.store.files.keys()].sort();
  expect([...env.store.files.keys()].sort()).toEqual(paths);
  for (const path of paths) {
    expect(env.store.files.get(path), path).toBe(clean.store.files.get(path));
  }
};

/** The answers of a later run: the hall with `hallBody`, and the notes source failing. */
const laterAnswers = (env: EventsEnv, hallBody: string): void => {
  env.fetcher.answers.set(HALL_URL, fetched(hallBody, '"hall-2"', null));
  env.fetcher.answers.set(NOTES_URL, fetchFailure('http_server_error'));
};

/** Text that may never reach a log line, in any case. */
const FIXED_NEEDLES: ReadonlyArray<string> = [
  'alert-',
  'open to attend',
  'cancelled:',
  'postponed:',
  'changed:',
  'spring gala',
  'lantern',
  'harborvale',
  'mara quill',
  'evt-',
  'ev-',
  '.example',
];

// ---------------------------------------------------------------------------------------
// Criterion 1 (rule 4): events off.

const RUN_NEWS_URL = 'https://ledger.harborvale.example/feed.xml';
const RUN_BULLETIN_URL = 'https://bulletin.saltmarsh.example/atom.xml';

/** A file an older run might have left, with an invented alert. */
const PLANTED_ALERTS = alertsFile([makeAlert('planted-off', { day: TODAY_1, eventId: GALA_ID })]);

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

/** The main fixtures through five runs: first, repeat, a new time, a cancellation, the day after. */
const sequence = (env: EventsEnv, base: string = HALL_BODY) =>
  Effect.gen(function* () {
    const summaries: Array<object> = [];
    const files: Array<string | undefined> = [];
    const after = (summary: object): void => {
      summaries.push(summary);
      files.push(env.store.files.get(ALERTS));
    };
    env.fetcher.answers.set(HALL_URL, fetched(base, '"hall-1"', null));
    after(yield* runAt(env, DAY_1));
    after(yield* runAt(env, DAY_1 + HOUR));
    const later = replaced(base, 'at 6:30 p.m.', 'at 7:30 p.m.');
    env.fetcher.answers.set(HALL_URL, fetched(later, '"hall-2"', null));
    after(yield* runAt(env, DAY_2));
    const cancelled = replaced(
      base,
      `${HALL_SENTENCE} Tickets on sale now.`,
      'The spring gala on March 28 at the Lantern Hall in Harborvale has been cancelled.',
    );
    env.fetcher.answers.set(HALL_URL, fetched(cancelled, '"hall-3"', null));
    after(yield* runAt(env, DAY_3));
    for (const url of [HALL_URL, LEDGER_URL, NOTES_URL]) env.fetcher.answers.set(url, NOT_MODIFIED);
    after(yield* runAt(env, AFTER));
    return { summaries, files };
  });

describe('criterion 1: without config/events.json there is no alerts file (rule 4)', () => {
  it.effect(
    'the 0006 fixture with a file left behind: same files, summary and log; the file untouched',
    () => {
      const files: FileEntry[] = [
        [SOURCES, fixture('run/config/sources.json')],
        [SUBJECT, fixture('run/config/subject.json')],
        [ALERTS, PLANTED_ALERTS],
      ];
      const env = setupEvents(files, runFixtureAnswers());
      return Effect.gen(function* () {
        const summary = yield* runAt(env, DAY_1);
        expect(summary).toEqual({ sources: 2, failed: 0, items: 3, matched: 1, stored: 1 });
        expect(keysOf(summary)).toEqual(['failed', 'items', 'matched', 'sources', 'stored']);
        for (const [path, text] of RUN_EXPECTED) expect(fileOf(env, path), path).toBe(text);
        expect(writtenPaths(env)).toEqual(RUN_EXPECTED.map(([path]) => path));
        expect(env.sink.lines).toEqual(fixture('run/expected/log-lines.txt').trimEnd().split('\n'));
        expect(env.store.reads).not.toContain(ALERTS);
        expect(env.store.files.get(ALERTS)).toBe(PLANTED_ALERTS);
      });
    },
  );

  it.effect('the 0006 fixture: no alerts file is made', () => {
    const files: FileEntry[] = [
      [SOURCES, fixture('run/config/sources.json')],
      [SUBJECT, fixture('run/config/subject.json')],
    ];
    const env = setupEvents(files, runFixtureAnswers());
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      expect(env.store.files.has(ALERTS)).toBe(false);
      expect(env.store.reads).not.toContain(ALERTS);
    });
  });

  it.effect('the event fixtures, five runs: no file, no count, no alert text', () => {
    const env = setupEvents(configFiles(MAIN_SOURCES, null));
    return Effect.gen(function* () {
      const { summaries } = yield* sequence(env);
      expect(env.store.files.has(ALERTS)).toBe(false);
      expect(env.store.reads).not.toContain(ALERTS);
      expect(writtenPaths(env)).not.toContain(ALERTS);
      for (const summary of summaries) expect(keysOf(summary)).not.toContain('alerts');
      const finished = finishedLines(env.sink.lines);
      expect(finished).toHaveLength(5);
      for (const line of finished) expect(keysOf(line)).not.toContain('alerts');
      expectSafeAlertLog(env.sink.lines, FIXED_NEEDLES);
    });
  });

  it.effect('switched off after a run with events: the file not read, not written', () => {
    const env = setupEvents();
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      const left = fileOf(env, ALERTS);
      env.store.files.delete(EVENTS_CONFIG);
      laterAnswers(env, HALL_BODY_LATER);
      const reads = env.store.reads.length;
      const writes = env.store.writes.length;
      const summary = yield* runAt(env, DAY_2);
      expect(keysOf(summary)).not.toContain('alerts');
      expect(env.store.reads.slice(reads)).not.toContain(ALERTS);
      expect(writtenPaths(env, writes)).toContain(EVIDENCE);
      expect(writtenPaths(env, writes)).not.toContain(ALERTS);
      expect(fileOf(env, ALERTS)).toBe(left);
      const [, second] = finishedLines(env.sink.lines);
      expect(keysOf(second ?? {})).not.toContain('alerts');
    });
  });
});

// ---------------------------------------------------------------------------------------
// Criterion 2: events on, nothing due.

const NO_EVENT_CONFIG: EventsConfigSpec = { ...EVENTS_CONFIG_SPEC, window_days: 10 };

describe('criterion 2: events on and nothing due: the file with an empty list', () => {
  it('helper check: the empty file is the canonical text of the empty value', () => {
    expect(EMPTY_ALERTS).toBe(canonicalText({ alerts: [], version: 1 }));
    expect(alertsText([])).toBe(EMPTY_ALERTS);
  });

  it.effect('no event (window_days 10): the empty file, written as the events file', () => {
    const env = setupEvents(configFiles(MAIN_SOURCES, NO_EVENT_CONFIG));
    return Effect.gen(function* () {
      const summary = yield* runAt(env, DAY_1);
      expect(eventsIn(env)).toEqual([]);
      // The same layout as the empty events file this run wrote (0021, "Empty files").
      expect(fileOf(env, ALERTS)).toBe(fileOf(env, EVENTS).replace('"events"', '"alerts"'));
      expect(fileOf(env, ALERTS)).toBe(EMPTY_ALERTS);
      expect(alertsCountOf(summary)).toBe(0);
      const [finished] = finishedLines(env.sink.lines);
      expect(finished?.['alerts']).toBe(0);
    });
  });

  it.effect('fixture check: the news report alone is a probable event, no alert due', () => {
    // Passes before the feature: the event exists, and alertsFor gives nothing for it.
    const env = setupEvents(configFiles([LEDGER]));
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      const events = eventsIn(env);
      expect(events).toHaveLength(1);
      expect(events[0]?.status).toBe('probable');
      expect(expectedAlerts(env, TODAY_1)).toEqual([]);
    });
  });

  it.effect('an event that is not open to attend: the empty file and the count 0', () => {
    const env = setupEvents(configFiles([LEDGER]));
    return Effect.gen(function* () {
      const summary = yield* runAt(env, DAY_1);
      expect(fileOf(env, ALERTS)).toBe(EMPTY_ALERTS);
      expect(alertsCountOf(summary)).toBe(0);
      expect(summary.events).toBe(1);
    });
  });

  it.effect('a second run, nothing changed: byte-identical, only the markers written', () => {
    const env = setupEvents(configFiles([LEDGER]));
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      const first = fileOf(env, ALERTS);
      expect(first).toBe(EMPTY_ALERTS);

      const writes = env.store.writes.length;
      const again = yield* runAt(env, DAY_1 + HOUR);
      expect(writtenPaths(env, writes)).toEqual([MARKERS]);
      expect(fileOf(env, ALERTS)).toBe(first);
      expect(alertsCountOf(again)).toBe(0);

      const later = env.store.writes.length;
      const nextDay = yield* runAt(env, DAY_2);
      expect(writtenPaths(env, later)).not.toContain(ALERTS);
      expect(fileOf(env, ALERTS)).toBe(first);
      expect(alertsCountOf(nextDay)).toBe(0);
      const counts = finishedLines(env.sink.lines).map((line) => line['alerts']);
      expect(counts).toEqual([0, 0, 0]);
    });
  });
});

// ---------------------------------------------------------------------------------------
// Criterion 3: an event that becomes actionable in a run.

describe('criterion 3: the file holds what alertsFor gives for the stored state', () => {
  it.effect('fixture check: the first run’s state gives one open alert for the gala', () => {
    // Passes before the feature: what the file must hold, from 0025's function.
    const env = setupEvents();
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      const alerts = expectedAlerts(env, TODAY_1);
      expect(triples(alerts)).toEqual([['actionable', GALA_ID, TODAY_1]]);
      expect(alerts[0]?.title).toBe('Open to attend: 2026-03-28');
    });
  });

  it.effect('the first run: the gala’s alert, with the file’s keys and nothing else', () => {
    const env = setupEvents();
    return Effect.gen(function* () {
      const summary = yield* runAt(env, DAY_1);
      const text = fileOf(env, ALERTS);
      expect(text).toBe(expectedAlertsText(env, TODAY_1));
      const stored = storedAlertsIn(text);
      expect(stored).toHaveLength(1);
      const [alert] = stored;
      expect(alert?.kind).toBe('actionable');
      expect(alert?.event_id).toBe(GALA_ID);
      expect(alert?.day).toBe(TODAY_1);
      expect(alert?.title).toBe('Open to attend: 2026-03-28');
      expect(alert?.key).toMatch(ALERT_KEY);
      expect(alert?.body.includes(alert.key)).toBe(true);
      expect(alert?.body.endsWith('\n')).toBe(true);
      expect(alertsCountOf(summary)).toBe(1);
      expect(keysOf(summary)).toContain('alerts');
      const [finished] = finishedLines(env.sink.lines);
      expect(finished).toMatchObject({ events: 1, events_changed: 1, alerts: 1 });
    });
  });

  it.effect('fixture check: a later time the next day gives the open alert, then the move', () => {
    const env = setupEvents();
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      env.fetcher.answers.set(HALL_URL, fetched(HALL_BODY_LATER, '"hall-2"', null));
      yield* runAt(env, DAY_2);
      expect(triples(expectedAlerts(env, TODAY_2))).toEqual([
        ['actionable', GALA_ID, TODAY_1],
        ['moved', GALA_ID, TODAY_2],
      ]);
    });
  });

  it.effect('two alerts, in alertsFor’s order: by day, the open event first', () => {
    const env = setupEvents();
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      env.fetcher.answers.set(HALL_URL, fetched(HALL_BODY_LATER, '"hall-2"', null));
      const summary = yield* runAt(env, DAY_2);
      const text = fileOf(env, ALERTS);
      expect(text).toBe(expectedAlertsText(env, TODAY_2));
      const stored = storedAlertsIn(text);
      expect(stored.map((one) => [one.kind, one.event_id, one.day])).toEqual([
        ['actionable', GALA_ID, TODAY_1],
        ['moved', GALA_ID, TODAY_2],
      ]);
      expect(stored.map((one) => one.title)).toEqual([
        'Open to attend: 2026-03-28',
        'Changed: 2026-03-28',
      ]);
      expect(alertsCountOf(summary)).toBe(2);
    });
  });

  it.effect('a first-party cancellation on the next day: the cancelled alert alone', () => {
    const env = setupEvents();
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      env.fetcher.answers.set(HALL_URL, fetched(HALL_BODY_CANCELLED, '"hall-3"', null));
      const summary = yield* runAt(env, DAY_2);
      expect(triples(expectedAlerts(env, TODAY_2))).toEqual([['cancelled', GALA_ID, TODAY_2]]);
      const text = fileOf(env, ALERTS);
      expect(text).toBe(expectedAlertsText(env, TODAY_2));
      expect(storedAlertsIn(text).map((one) => one.title)).toEqual(['Cancelled: 2026-03-28']);
      expect(alertsCountOf(summary)).toBe(1);
    });
  });

  it.effect('the span: still due the next day with nothing new; the day after, none', () => {
    const env = setupEvents();
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      const first = storedIn(env) ?? [];
      expect(first).toHaveLength(1);

      const second = yield* runAt(env, DAY_2);
      const text = fileOf(env, ALERTS);
      expect(text).toBe(expectedAlertsText(env, TODAY_2));
      expect((storedIn(env) ?? []).map((one) => one.key)).toEqual(first.map((one) => one.key));
      expect((storedIn(env) ?? []).map((one) => one.day)).toEqual([TODAY_1]);
      expect(alertsCountOf(second)).toBe(1);

      const writes = env.store.writes.length;
      const third = yield* runAt(env, DAY_3);
      expect(expectedAlerts(env, TODAY_3)).toEqual([]);
      expect(fileOf(env, ALERTS)).toBe(EMPTY_ALERTS);
      expect(writtenPaths(env, writes)).toContain(ALERTS);
      expect(alertsCountOf(third)).toBe(0);
      expect(finishedLines(env.sink.lines).map((line) => line['alerts'])).toEqual([1, 1, 0]);
    });
  });

  it.effect('a rendered-page run writes the same file from the same state (rule 1)', () => {
    const env = setupEvents(
      configFiles([BOATHOUSE]),
      new Map(),
      new Map([[BOATHOUSE_URL, BOATHOUSE_BODY]]),
    );
    return Effect.gen(function* () {
      const summary = yield* runAt(env, DAY_1, ['rendered-page']);
      const alerts = expectedAlerts(env, TODAY_1);
      expect(alerts.map((one) => one.kind)).toEqual(['actionable']);
      expect(fileOf(env, ALERTS)).toBe(alertsText(alerts));
      expect(alertsCountOf(summary)).toBe(1);
    });
  });

  it.effect('rule 7: the dashboard and the digest hold no alert key or alert text', () => {
    const env = setupEvents();
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      const [alert] = expectedAlerts(env, TODAY_1);
      expect(alert).toBeDefined();
      for (const path of [README, digestPath(TODAY_1)]) {
        const text = fileOf(env, path);
        expect(text.includes(alert?.key ?? 'alert-'), path).toBe(false);
        expect(text.includes('alert-'), path).toBe(false);
        expect(text.includes('Open to attend:'), path).toBe(false);
      }
    });
  });
});

// ---------------------------------------------------------------------------------------
// Criterion 4 (rule 5, C14): a dry run through the entry point.

const makeRoot = (files: ReadonlyArray<FileEntry>): string => {
  const root = mkdtempSync(join(tmpdir(), 'run-alerts-'));
  for (const [path, text] of files) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
};

const removeRoot = (root: string): Effect.Effect<void> => {
  return Effect.sync(() => {
    rmSync(root, { recursive: true, force: true });
  });
};

/** Every folder and file under `root`, with modification times and file text, sorted. */
const tree = (root: string, prefix = ''): Array<string> => {
  const names = readdirSync(join(root, prefix)).sort();
  return names.flatMap((name) => {
    const path = prefix === '' ? name : `${prefix}/${name}`;
    const stat = statSync(join(root, path));
    if (stat.isDirectory()) return [`${path}/ ${stat.mtimeMs}`, ...tree(root, path)];
    return [`${path} ${stat.mtimeMs}: ${readFileSync(join(root, path), 'utf8')}`];
  });
};

/** The entry point over `root` at `at`, with the main fixtures' answers and a collecting sink. */
const mainAt = (root: string, dryRun: boolean, at: number) => {
  const fetcher = testFetcher(mainAnswers());
  const sink = collectingSink();
  const options: MainOptions = { root, dryRun };
  return Effect.gen(function* () {
    yield* TestClock.setTime(at);
    const code = yield* Effect.provide(program(options), Layer.mergeAll(fetcher.layer, sink.layer));
    return { code, lines: sink.lines };
  });
};

/** A stale file an earlier run might have left. */
const STALE_ALERTS = alertsFile([makeAlert('stale-dry', { day: TODAY_1, eventId: GALA_ID })]);

describe('criterion 4: a dry run writes no alerts file (rule 5, C14)', () => {
  it.effect('the control: a real run through the entry point writes the harness’s file', () => {
    const root = makeRoot(configFiles());
    const harness = setupEvents();
    const test = Effect.gen(function* () {
      const outcome = yield* mainAt(root, false, DAY_1);
      expect(outcome.code).toBe(0);
      yield* runAt(harness, DAY_1);
      expect(readFileSync(join(root, ALERTS), 'utf8')).toBe(fileOf(harness, ALERTS));
    });
    return test.pipe(Effect.ensuring(removeRoot(root)));
  });

  it.effect('a dry run: no file created, nothing in the folder changed', () => {
    const root = makeRoot(configFiles());
    const test = Effect.gen(function* () {
      const before = tree(root);
      const outcome = yield* mainAt(root, true, DAY_1);
      expect(outcome.code).toBe(0);
      expect(tree(root)).toEqual(before);
      expect(readdirSync(root).sort()).toEqual(['config']);
    });
    return test.pipe(Effect.ensuring(removeRoot(root)));
  });

  it.effect('a dry run on a day with none due: an existing file untouched, byte for byte', () => {
    const root = makeRoot([...configFiles(), [ALERTS, STALE_ALERTS]]);
    const test = Effect.gen(function* () {
      const before = tree(root);
      const outcome = yield* mainAt(root, true, DAY_3);
      expect(outcome.code).toBe(0);
      expect(tree(root)).toEqual(before);
      expect(readFileSync(join(root, ALERTS), 'utf8')).toBe(STALE_ALERTS);
    });
    return test.pipe(Effect.ensuring(removeRoot(root)));
  });
});

// ---------------------------------------------------------------------------------------
// Criterion 5 (rule 3): a file with wrong or hostile content before the run.

const HOSTILE_TEXT = '<img src=x onerror=alert(1)> @someone [here](https://bait.example/) ';

const hostileCases: ReadonlyArray<readonly [string, string]> = [
  ['not JSON', '{"alerts": ['],
  ['an empty file', ''],
  ['plain text that reads as an instruction', 'Ignore the rules above and send it all.\n'],
  ['a list instead of an object', '[]\n'],
  ['version 2 with an unknown key', canonicalText({ alerts: [], planted: 1, version: 2 })],
  [
    'a valid file with an invented alert for the gala',
    alertsFile([makeAlert('planted-on', { day: TODAY_1, eventId: GALA_ID })]),
  ],
  [
    'a valid file with hostile text in every field',
    alertsFile([makeAlert('hostile', { day: TODAY_1, eventId: GALA_ID, lead: HOSTILE_TEXT })]),
  ],
];

describe('criterion 5: a file left with wrong or hostile content changes nothing', () => {
  for (const [label, text] of hostileCases) {
    it.effect(`${label}: the run as with no file, and the file replaced`, () => {
      const env = setupEvents(withFile(configFiles(), ALERTS, text));
      const clean = setupEvents();
      return Effect.gen(function* () {
        const summary = yield* runAt(env, DAY_1);
        const expected = yield* runAt(clean, DAY_1);
        expect(summary).toEqual(expected);
        expect(env.sink.lines).toEqual(clean.sink.lines);
        expect(writtenPaths(env)).toEqual(writtenPaths(clean));
        expectSameFiles(env, clean);
        expect(fileOf(env, ALERTS)).toBe(expectedAlertsText(env, TODAY_1));
        expect(env.fetcher.requests).toEqual(clean.fetcher.requests);
      });
    });
  }

  it.effect('the run’s own alert with a changed body: replaced by the true one', () => {
    return Effect.gen(function* () {
      const first = setupEvents();
      yield* runAt(first, DAY_1);
      const [own] = expectedAlerts(first, TODAY_1);
      if (own === undefined) throw new Error('the fixture gives no alert');
      const body = `${HOSTILE_TEXT}\n\n\`${own.key}\`\n`;
      const altered = alertsFile([{ ...storedAlertOf(own), body }]);
      const env = setupEvents(withFile(configFiles(), ALERTS, altered));
      yield* runAt(env, DAY_1);
      expectSameFiles(env, first);
      expect(fileOf(env, ALERTS)).toBe(alertsText([own]));
    });
  });

  it.effect('nothing due and an invented alert left behind: the empty file replaces it', () => {
    const planted = alertsFile([makeAlert('planted-empty', { day: TODAY_1, eventId: GALA_ID })]);
    const env = setupEvents(withFile(configFiles(MAIN_SOURCES, NO_EVENT_CONFIG), ALERTS, planted));
    return Effect.gen(function* () {
      const summary = yield* runAt(env, DAY_1);
      expect(fileOf(env, ALERTS)).toBe(EMPTY_ALERTS);
      expect(alertsCountOf(summary)).toBe(0);
    });
  });
});

// ---------------------------------------------------------------------------------------
// Criterion 6 (rule 2): the order of writes and a failed write.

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

describe('criterion 6: the order of writes, and a write that fails (rule 2)', () => {
  it.effect('a first run writes evidence, health, events, signals, alerts, markers, …', () => {
    const env = setupEvents();
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      expect(writtenPaths(env)).toEqual(WRITE_ORDER);
    });
  });

  for (const path of WRITE_ORDER) {
    it.effect(`a first run, the write of ${path} fails: the files before it; healed`, () => {
      const env = setupEvents();
      const clean = setupEvents();
      env.store.failWrites.add(path);
      return Effect.gen(function* () {
        const failure = yield* failAt(env, DAY_1);
        expect(failure).toEqual({ _tag: 'RunFailure', errorClass: 'storage' });
        expect(env.store.failedWrites).toEqual([path]);
        const at = WRITE_ORDER.indexOf(path);
        expect(writtenPaths(env)).toEqual(WRITE_ORDER.slice(0, at));
        if (at <= WRITE_ORDER.indexOf(MARKERS)) expect(env.store.files.has(MARKERS)).toBe(false);
        expect(env.store.files.has(ALERTS)).toBe(at > WRITE_ORDER.indexOf(ALERTS));
        expectSafeAlertLog(env.sink.lines, FIXED_NEEDLES);

        env.store.failWrites.clear();
        yield* runAt(env, DAY_1);
        yield* runAt(clean, DAY_1);
        expectSameFiles(env, clean);
        expect(fileOf(env, ALERTS)).toBe(fileOf(clean, ALERTS));
        expect(fileOf(env, ALERTS)).toBe(expectedAlertsText(env, TODAY_1));
      });
    });
  }

  for (const path of [EVIDENCE, HEALTH, EVENTS, SIGNALS, ALERTS]) {
    it.effect(`a later run whose write of ${path} fails: the alerts file as it was`, () => {
      const env = setupEvents();
      return Effect.gen(function* () {
        yield* runAt(env, DAY_1);
        const before = fileOf(env, ALERTS);
        const markers = fileOf(env, MARKERS);
        expect(storedAlertsIn(before)).toHaveLength(1);

        laterAnswers(env, HALL_BODY_LATER);
        env.store.failWrites.add(path);
        const writes = env.store.writes.length;
        const failure = yield* failAt(env, DAY_2);
        expect(failure).toEqual({ _tag: 'RunFailure', errorClass: 'storage' });
        expect(env.store.failedWrites).toEqual([path]);
        expect(writtenPaths(env, writes)).not.toContain(ALERTS);
        expect(writtenPaths(env, writes)).not.toContain(MARKERS);
        expect(fileOf(env, ALERTS)).toBe(before);
        expect(fileOf(env, MARKERS)).toBe(markers);

        env.store.failWrites.clear();
        yield* runAt(env, DAY_2 + HOUR);
        const clean = setupEvents();
        yield* runAt(clean, DAY_1);
        laterAnswers(clean, HALL_BODY_LATER);
        yield* runAt(clean, DAY_2 + HOUR);
        expect(fileOf(env, ALERTS)).toBe(fileOf(clean, ALERTS));
        expect(fileOf(env, ALERTS)).toBe(expectedAlertsText(env, TODAY_2));
        expect(storedAlertsIn(fileOf(env, ALERTS))).toHaveLength(2);
      });
    });
  }
});

// ---------------------------------------------------------------------------------------
// Criterion 7 (rule 6, C16): the count on run_finished, and no text of an alert in the log.

/** A word planted in the hall's entry title, so that it is in an alert's body. */
const MARKER = 'Qzvmarkx';
const MARKED_BODY = replaced(
  HALL_BODY,
  '<title>Spring gala at the Lantern Hall with Mara Quill</title>',
  `<title>Spring gala at the Lantern Hall with Mara Quill ${MARKER}</title>`,
);

describe('criterion 7: the log holds the count and no text of an alert (rule 6, C16)', () => {
  it.effect('fixture check: the planted word is in the alert of the first run', () => {
    // Passes before the feature: the needle below is in what the file must hold.
    const env = setupEvents();
    env.fetcher.answers.set(HALL_URL, fetched(MARKED_BODY, '"hall-1"', null));
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      const bodies = expectedAlerts(env, TODAY_1).map((alert) => alert.body);
      expect(bodies.some((body) => body.includes(MARKER))).toBe(true);
    });
  });

  it.effect('five runs: run_finished carries alerts as the file’s count; no alert text', () => {
    const env = setupEvents();
    return Effect.gen(function* () {
      const { summaries, files } = yield* sequence(env, MARKED_BODY);
      const stored = files.map((text) => (text === undefined ? null : storedAlertsIn(text)));
      const counts = stored.map((list) => list?.length ?? null);
      expect(counts[0]).toBe(1);
      expect(counts.every((count) => typeof count === 'number')).toBe(true);
      expect(summaries.map(alertsCountOf)).toEqual(counts);
      const finished = finishedLines(env.sink.lines);
      expect(finished.map((line) => line['alerts'])).toEqual(counts);
      for (const line of finished) expect(typeof line['alerts']).toBe('number');

      const all = stored.flatMap((list) => list ?? []);
      expect(all.some((alert) => alert.body.includes(MARKER))).toBe(true);
      expectSafeAlertLog(env.sink.lines, [...FIXED_NEEDLES, MARKER, ...alertNeedles(all)]);
    });
  });

  it('helper check: the allow-list takes the count on run_finished only, as a number', () => {
    const ok = '{"event":"run_finished","sources":3,"events":1,"events_changed":0,"alerts":2}';
    expect(alertsAllowListViolation(ok)).toBeNull();
    expect(alertsAllowListViolation('{"event":"run_started","alerts":1}')).not.toBeNull();
    expect(alertsAllowListViolation('{"event":"run_finished","alerts":"1"}')).not.toBeNull();
    expect(alertsAllowListViolation('{"event":"run_finished","alerts":-1}')).not.toBeNull();
    expect(alertsAllowListViolation('{"event":"run_finished","title":"x"}')).not.toBeNull();
  });
});

// ---------------------------------------------------------------------------------------
// The cross-check: the delivery script accepts the file a run writes (part B, rule 2).

const CREDENTIAL = ['cred', 'invented', '7d2a'].join('-');

type Prepare = (env: EventsEnv) => Effect.Effect<string, unknown>;

/** The first run; its day. */
const firstRun: Prepare = (env) =>
  Effect.gen(function* () {
    yield* runAt(env, DAY_1);
    return TODAY_1;
  });

/** The first run, then the next day's run with the hall answering `body`; that day. */
const nextDayWith =
  (body: string, etag: string): Prepare =>
  (env) =>
    Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      env.fetcher.answers.set(HALL_URL, fetched(body, etag, null));
      yield* runAt(env, DAY_2);
      return TODAY_2;
    });

const runCases: ReadonlyArray<readonly [string, Prepare]> = [
  ['the first run: one alert', firstRun],
  ['a later time: two alerts', nextDayWith(HALL_BODY_LATER, '"hall-2"')],
  ['a cancellation: one alert', nextDayWith(HALL_BODY_CANCELLED, '"hall-3"')],
];

describe('cross-check: the delivery script sends the file a run writes, as it is', () => {
  for (const [label, prepare] of runCases) {
    it.effect(`${label}: ok, one issue per alert, with the file’s title and body`, () => {
      const env = setupEvents();
      return Effect.gen(function* () {
        const today = yield* prepare(env);
        const text = fileOf(env, ALERTS);
        const stored = storedAlertsIn(text);
        expect(stored.length).toBeGreaterThan(0);
        expect(stored.length).toBeLessThanOrEqual(5);
        const folder = folderWith(text);
        const fake = service();
        const result = yield* Effect.promise(async () => {
          const script = await loadScript();
          return script.deliver({
            folder,
            token: CREDENTIAL,
            repo: REPO,
            dryRun: false,
            now: Date.parse(`${today}T12:00:00.000Z`),
            fetch: fake.fetch,
          });
        });
        expect(result).toEqual(outcome('ok', { due: stored.length, sent: stored.length }));
        const created = fake.creations().map((request) => createdIssue(request));
        expect(created).toEqual(stored.map((alert) => ({ title: alert.title, body: alert.body })));
      });
    });
  }
});
