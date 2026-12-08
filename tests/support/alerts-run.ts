// Readers and expected values for the run tests of docs/decisions/0026, part A (the alerts file in
// a run). They build on tests/support/events-run.ts (the run harness of 0021) and read only public
// interfaces: alertsFor of 0025 (through tests/support/alert-checks.ts), the stored events and
// evidence the run wrote, and the delivery script's helpers (tests/support/notify-checks.ts).
//
// The expected file is alertsFor called with the run's day, the events file and the evidence file
// the run wrote, each alert written with the file's keys, then the canonical JSON every state file
// uses: keys sorted at every depth, two-space indent, a final line feed (docs/decisions/0004).
// Every name, place and host is invented; hosts are under .example.
import { expect } from '@effect/vitest';

import { alertsWith, type AlertShape } from './alert-checks.js';
import { isRecord } from './config-checks.js';
import { eventsIn, evidenceIn, objectOf, type EventsEnv, type JsonObject } from './events-run.js';
import { alertsFile, type StoredAlert } from './notify-checks.js';
import { allowListViolation } from './run-layers.js';

/** The alerts file of 0026, part A, rule 1. */
export const ALERTS = 'state/alerts.json';

/** The file with no alert due, as the other state files are written (two-space indent, sorted). */
export const EMPTY_ALERTS = '{\n  "alerts": [],\n  "version": 1\n}\n';

/** The fields of one stored alert, sorted. */
export const STORED_ALERT_FIELDS: ReadonlyArray<string> = [
  'body',
  'day',
  'event_id',
  'key',
  'kind',
  'title',
];

/** One alert of 0025 with the file's keys (rule 1's example). */
export const storedAlertOf = (alert: AlertShape): StoredAlert => ({
  body: alert.body,
  day: alert.day,
  event_id: alert.eventId,
  key: alert.key,
  kind: alert.kind,
  title: alert.title,
});

/** alertsFor over what the run stored: its events file and its evidence file, on `today`. */
export const expectedAlerts = (env: EventsEnv, today: string): ReadonlyArray<AlertShape> =>
  alertsWith({ today, events: eventsIn(env), evidence: evidenceIn(env) });

/** The text of the alerts file for these alerts, in their order. */
export const alertsText = (alerts: ReadonlyArray<AlertShape>): string =>
  alertsFile(alerts.map(storedAlertOf));

/** The text the run must leave in the alerts file on `today`, from the state it stored. */
export const expectedAlertsText = (env: EventsEnv, today: string): string =>
  alertsText(expectedAlerts(env, today));

/** The stored alerts of a file text, each checked to have exactly the six fields as text. */
export const storedAlertsIn = (text: string): ReadonlyArray<StoredAlert> => {
  const file: JsonObject = objectOf(text);
  expect(Object.keys(file).sort(), 'the keys of the alerts file').toEqual(['alerts', 'version']);
  expect(file['version']).toBe(1);
  const list = file['alerts'];
  if (!Array.isArray(list)) throw new Error('the alerts file has no list of alerts');
  const items: ReadonlyArray<unknown> = list;
  return items.map((item) => {
    if (!isRecord(item)) throw new Error('a stored alert is not an object');
    expect(Object.keys(item).sort(), 'the fields of a stored alert').toEqual(STORED_ALERT_FIELDS);
    for (const field of STORED_ALERT_FIELDS) {
      if (typeof item[field] !== 'string') throw new Error(`${field} is not text`);
    }
    return item as unknown as StoredAlert;
  });
};

/** The summary's `alerts` count, read without assuming the type has the field. */
export const alertsCountOf = (summary: object): unknown => Reflect.get(summary, 'alerts');

// ---------------------------------------------------------------------------------------
// The log (C16, 0026 part A rule 6): the counts of 0021 and `alerts`, on run_finished only.

const RUN_COUNTS: ReadonlyArray<string> = ['events', 'events_changed', 'signals_failed', 'alerts'];

/**
 * Why a line breaks the allow-list of 0002 as extended by 0021 (events, events_changed,
 * signals_failed) and 0026 (alerts), or null. The counts are allowed on run_finished only, as
 * non-negative whole numbers; the rest of the line is checked by the existing allow-list.
 */
export const alertsAllowListViolation = (line: string): string | null => {
  if (line.includes('\n') || line.includes('\r')) return 'the line holds a line break';
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return 'the line is not JSON';
  }
  if (!isRecord(parsed)) return 'the line is not a JSON object';
  const rest: JsonObject = {};
  for (const [name, value] of Object.entries(parsed)) {
    if (!RUN_COUNTS.includes(name)) {
      rest[name] = value;
      continue;
    }
    if (parsed['event'] !== 'run_finished') return `${name} on another event than run_finished`;
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
      return `${name} is not a non-negative whole number`;
    }
  }
  return allowListViolation(JSON.stringify(rest));
};

/** Every line keeps to the allow-list, and none holds any of the needles (compared in lower case). */
export const expectSafeAlertLog = (
  lines: ReadonlyArray<string>,
  needles: ReadonlyArray<string>,
): void => {
  expect(lines.length).toBeGreaterThan(0);
  for (const line of lines) {
    expect(alertsAllowListViolation(line), line).toBeNull();
    const lower = line.toLowerCase();
    for (const needle of needles) {
      expect(lower.includes(needle.toLowerCase()), `log holds ${needle}`).toBe(false);
    }
  }
};

/**
 * The text of these alerts that must reach no log line: each key, event id and title, and every
 * line of each body of at least eight characters (shorter lines are words a log line may hold).
 */
export const alertNeedles = (alerts: ReadonlyArray<StoredAlert>): ReadonlyArray<string> => {
  const out = new Set<string>();
  for (const alert of alerts) {
    out.add(alert.key);
    out.add(alert.event_id);
    out.add(alert.title);
    for (const line of alert.body.split('\n')) {
      const trimmed = line.trim();
      if (trimmed.length >= 8) out.add(trimmed);
    }
  }
  return [...out];
};
