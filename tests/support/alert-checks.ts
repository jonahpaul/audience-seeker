// Builders, wrappers and an independent oracle for the alert tests (docs/decisions/0025). They
// read only public interfaces: the new src/notify/alerts.ts, 0017's event functions, 0020's
// rescore, and the dashboard of 0022 (through tests/support/event-render-checks.ts). Every name,
// place and host is invented; hosts are under .example.
//
// The module's results are read through `unknown` and checked against the interface, so a wrong
// shape fails a test instead of slipping through.
import { createHash } from 'node:crypto';

import { expect } from '@effect/vitest';

import type { SourceAuthority } from '../../src/domain/config.js';
import { rescore, type ScoredItem } from '../../src/domain/event-score.js';
import {
  attachEvidence,
  createEvent,
  updateEvent,
  type EventChange,
  type EventFacts,
  type EventRecord,
} from '../../src/domain/events.js';
import type { Evidence } from '../../src/domain/records.js';
import { alertKey, alertsFor } from '../../src/notify/alerts.js';
import { isRecord } from './config-checks.js';
import { addDays, makeRecord, sectionLines } from './dashboard-data.js';
import { UNKNOWN_FACTS, factsOf } from './event-checks.js';
import { blockFor, CHANGED, dashboardWith, idSpan, UPCOMING } from './event-render-checks.js';
import { asUnknown, deepFreeze } from './state-checks.js';

export const TODAY = '2026-03-14';
export const YESTERDAY = '2026-03-13';
export const TWO_BEFORE = '2026-03-12';
export const TOMORROW = '2026-03-15';
export const EARLIER = '2026-03-01';

export type Kind = 'actionable' | 'cancelled' | 'postponed' | 'moved';

export const KINDS: ReadonlyArray<Kind> = ['actionable', 'cancelled', 'postponed', 'moved'];

/** The alert as 0025 declares it. */
export interface AlertShape {
  readonly key: string;
  readonly kind: Kind;
  readonly eventId: string;
  readonly day: string;
  readonly title: string;
  readonly body: string;
}

/** The input of alertsFor as 0025 declares it. */
export interface AlertInput {
  readonly today: string;
  readonly events: ReadonlyArray<EventRecord>;
  readonly evidence: ReadonlyArray<Evidence>;
}

const ALERT_FIELDS: ReadonlyArray<string> = ['body', 'day', 'eventId', 'key', 'kind', 'title'];

const asAlert = (value: unknown): AlertShape => {
  if (!isRecord(value)) throw new Error('an alert is not an object');
  expect(Object.keys(value).sort(), 'the fields of an alert').toEqual(ALERT_FIELDS);
  for (const field of ALERT_FIELDS) {
    if (typeof value[field] !== 'string') throw new Error(`the alert's ${field} is not text`);
  }
  const kind = value['kind'];
  if (!KINDS.some((known) => known === kind)) throw new Error('the alert has an unknown kind');
  return value as unknown as AlertShape;
};

/** alertsFor, its result checked against the interface. */
export const alertsWith = (input: AlertInput): ReadonlyArray<AlertShape> => {
  const value = asUnknown(alertsFor(input));
  if (!Array.isArray(value)) throw new Error('alertsFor did not return a list');
  const items: ReadonlyArray<unknown> = value;
  return items.map(asAlert);
};

/** alertKey, its result checked to be text. Tests pass the changes already sorted. */
export const keyOf = (
  kind: Kind,
  eventId: string,
  day: string,
  changes: ReadonlyArray<string>,
): string => {
  const value = asUnknown(alertKey(kind, eventId, day, changes));
  if (typeof value !== 'string') throw new Error('alertKey did not return text');
  return value;
};

/**
 * Rule 7, computed here: 'alert-' and the first 24 hex characters of SHA-256 over the kind, the
 * id, the day and the changes in sorted order, each on its own line.
 */
export const expectedKey = (
  kind: string,
  eventId: string,
  day: string,
  changes: ReadonlyArray<string>,
): string => {
  const text = [`alert:${kind}`, eventId, day, ...[...changes].sort()].join('\n');
  const hash = createHash('sha256').update(text, 'utf8');
  return `alert-${hash.digest('hex').slice(0, 24)}`;
};

/** One change as rule 7 writes it: the JSON of [field, from, to], null for what is not text. */
const textOrNull = (value: unknown): string | null => (typeof value === 'string' ? value : null);

export const changeText = (field: string, from: unknown, to: unknown): string =>
  JSON.stringify([field, textOrNull(from), textOrNull(to)]);

/** The extra change of an actionable alert on the event's first-seen day. */
export const FIRST_SEEN_CHANGE = '"first_seen"';

const PLACE_FIELDS: ReadonlyArray<string> = ['date', 'start_time', 'time_zone', 'city', 'venue'];

/** Rule 7's fields, by kind. A moved key holds only the back-on status entries. */
export const KEY_FIELDS: Readonly<Record<Kind, ReadonlyArray<string>>> = {
  actionable: ['status', 'access_class', 'registration_state', ...PLACE_FIELDS],
  cancelled: ['status'],
  postponed: ['status'],
  moved: [...PLACE_FIELDS, 'status'],
};

const inKey = (kind: Kind, entry: EventChange): boolean =>
  KEY_FIELDS[kind].includes(entry.field) &&
  (kind !== 'moved' || entry.field !== 'status' || isBackOn(entry, entry.on));

/** Rule 7's changes of an alert of this kind for this event and day, sorted, repeats kept. */
export const changesFor = (kind: Kind, event: EventRecord, day: string): ReadonlyArray<string> => {
  const entries = event.changeHistory.filter((e) => e.on === day && inKey(kind, e));
  const out = entries.map((e) => changeText(e.field, e.from, e.to));
  if (kind === 'actionable' && event.firstSeen === day) out.push(FIRST_SEEN_CHANGE);
  return out.sort();
};

/** The key rule 7 gives for an alert of this kind, event and day. */
export const keyFor = (kind: Kind, event: EventRecord, day: string): string =>
  expectedKey(kind, event.id, day, changesFor(kind, event, day));

export const ALERT_KEY = /^alert-[0-9a-f]{24}$/;

/** The alerts as (kind, event id, day) triples, in the order given. */
export const triples = (
  alerts: ReadonlyArray<AlertShape>,
): ReadonlyArray<readonly [Kind, string, string]> =>
  alerts.map((alert) => [alert.kind, alert.eventId, alert.day] as const);

// ---------------------------------------------------------------------------------------
// The body, as settled while the tests were written.

/** The first line of the body for each kind: this item's own words. */
export const FIRST_LINE: Readonly<Record<Kind, string>> = {
  actionable: 'A confirmed or probable event is open to attend.',
  cancelled: 'A confirmed or probable event was cancelled.',
  postponed: 'A confirmed or probable event was postponed.',
  moved: 'A confirmed or probable event changed.',
};

/** The word that starts the title of each kind (rule 8). */
export const TITLE_WORDS: Readonly<Record<Kind, string>> = {
  actionable: 'Open to attend',
  cancelled: 'Cancelled',
  postponed: 'Postponed',
  moved: 'Changed',
};

/** The last line of the body: the key in a code span, written as the dashboard writes ids. */
export const keyLine = (key: string): string => `Key: ${idSpan(key)}`;

/** The block the dashboard writes for this event, given this evidence (0022, rule 3). */
export const dashboardBlock = (
  event: EventRecord,
  evidence: ReadonlyArray<Evidence>,
  today: string = TODAY,
): ReadonlyArray<string> => {
  const out = dashboardWith({ today, evidence, health: [], latestDigest: null, events: [event] });
  const block = blockFor(out, UPCOMING, event.id);
  if (block === null) throw new Error('the event is not listed in Upcoming appearances');
  return block;
};

/** The lines the dashboard's Changed section writes for this event on this day (0022, rule 6). */
export const dashboardChangeLines = (
  event: EventRecord,
  day: string,
  today: string = TODAY,
): ReadonlyArray<string> => {
  const out = dashboardWith({
    today,
    evidence: [],
    health: [],
    latestDigest: null,
    events: [event],
  });
  const head = `- **${day}** · ${idSpan(event.id)} · `;
  return sectionLines(out, CHANGED).filter((line) => line.startsWith(head));
};

/** The most change lines a body shows (0025, "Added with the alerts file (0026, part A)"). */
export const CHANGE_LINE_LIMIT = 10;

/**
 * Rule 9: the first line, the block, the change lines when there are any, the key line. At most
 * ten change lines are shown, in their order; the rest are counted in a paragraph of their own,
 * `And N more.`, as the dashboard writes it (0022, "Lists").
 */
export const bodyOf = (
  kind: Kind,
  block: ReadonlyArray<string>,
  changes: ReadonlyArray<string>,
  key: string,
): string => {
  const shown = changes.slice(0, CHANGE_LINE_LIMIT);
  const rest = changes.length - shown.length;
  const more = rest > 0 ? [`And ${String(rest)} more.`] : [];
  const parts = [[FIRST_LINE[kind]], block, shown, more, [keyLine(key)]].filter(
    (part) => part.length,
  );
  return `${parts.map((part) => part.join('\n')).join('\n\n')}\n`;
};

/** The body rule 9 gives for an alert of this kind, event and day, built from the dashboard. */
export const expectedBodyFor = (
  kind: Kind,
  event: EventRecord,
  day: string,
  evidence: ReadonlyArray<Evidence>,
  today: string = TODAY,
): string =>
  bodyOf(
    kind,
    dashboardBlock(event, evidence, today),
    dashboardChangeLines(event, day, today),
    keyFor(kind, event, day),
  );

/** The DATE of the title, as the dashboard writes it, without the bold. */
export const TITLE_DATE = /^(?:\d{4}-\d{2}-\d{2}|\d{4}-\d{2}, day unknown|date unknown)$/;

// ---------------------------------------------------------------------------------------
// Records built with the real functions, so that their history is the history a run writes.

/** Facts of an event the public can attend: confirmed later by a first-party record. */
export const OPEN_FACTS: EventFacts = deepFreeze({
  ...UNKNOWN_FACTS,
  title: 'Harbor festival talk',
  date: '2026-03-20',
  startTime: '18:30',
  timeZone: 'Etc/UTC',
  venue: 'Lantern Hall',
  city: 'Harborvale',
  eventUrl: 'https://events.harborvale.example/festival-talk',
  eventClass: 'nonprofit_civic',
  accessClass: 'open_in_person',
  registrationState: 'not_applicable',
});

/** An event built step by step, with the scoring items given so far. */
export interface Story {
  readonly event: EventRecord;
  readonly items: ReadonlyArray<ScoredItem>;
  readonly evidence: ReadonlyArray<Evidence>;
}

export interface ReportFields {
  readonly authority: SourceAuthority;
  readonly notice?: 'cancelled' | 'postponed' | null;
  readonly wording?: 'plain' | 'hedged' | 'hypothetical';
  /** The publication hour, so that a later report is the latest; defaults to 09. */
  readonly hour?: string;
}

const recordOf = (head: string, day: string, fields: ReportFields): Evidence =>
  deepFreeze(
    makeRecord(head, day, {
      source: `src-${head}`,
      authority: fields.authority,
      url: `https://notes.harborvale.example/${head}`,
      publishedAt: `${day}T${fields.hour ?? '09'}:00:00.000Z`,
      title: 'Harbor notice',
    }),
  );

const itemOf = (record: Evidence, fields: ReportFields): ScoredItem =>
  deepFreeze({
    id: record.id,
    source: record.source,
    authority: record.authority,
    host: `${record.itemKey}.harborvale.example`,
    contentHash: record.id.slice(3).padStart(64, '0'),
    publishedAt: record.publishedAt,
    firstSeen: record.firstSeen,
    wording: fields.wording ?? 'plain',
    attributed: false,
    livestream: false,
    notice: fields.notice ?? null,
  });

const scoreOn = (event: EventRecord, items: ReadonlyArray<ScoredItem>, day: string): EventRecord =>
  deepFreeze(rescore(event, items, { today: day, officeEnds: null }));

/** createEvent from a new record on `day`, then rescore on that day. */
export const begin = (
  head: string,
  facts: EventFacts,
  day: string,
  fields: ReportFields,
): Story => {
  const record = recordOf(head, day, fields);
  const item = itemOf(record, fields);
  const created = deepFreeze(createEvent(deepFreeze({ evidence: record, facts, today: day })));
  return { event: scoreOn(created, [item], day), items: [item], evidence: [record] };
};

/** A new record for the event on `day`: attachEvidence, then rescore on that day. */
export const report = (story: Story, head: string, day: string, fields: ReportFields): Story => {
  const record = recordOf(head, day, fields);
  const items = [...story.items, itemOf(record, fields)];
  const attached = deepFreeze(attachEvidence(story.event, record.id));
  return { event: scoreOn(attached, items, day), items, evidence: [...story.evidence, record] };
};

/** updateEvent with the stored facts and these changes, on `day`. */
export const amend = (story: Story, changes: Partial<EventFacts>, day: string): Story => ({
  ...story,
  event: deepFreeze(updateEvent(story.event, { ...factsOf(story.event), ...changes }, day)),
});

// ---------------------------------------------------------------------------------------
// An independent oracle for which alerts are due (rules 1 to 6 and 10, with the points settled in
// the note), for the properties. It never calls src/. One actionable, cancelled or postponed
// alert per event, on the latest qualifying day; no moved alert on a day with an actionable
// trigger of an event that is actionable now.

const ID = /^evt-[0-9a-f]{24}$/;
const ACTIONABLE_FIELDS: ReadonlyArray<string> = ['status', 'access_class', 'registration_state'];
const MOVED_FIELDS: ReadonlyArray<string> = ['date', 'start_time', 'time_zone', 'city', 'venue'];

/** 0020's rule 11, written here from the note. */
export const actionableOracle = (event: EventRecord): boolean =>
  (event.status === 'confirmed' || event.status === 'probable') &&
  ['open_in_person', 'ticketed', 'registration_required'].includes(event.accessClass) &&
  event.registrationState !== 'sold_out' &&
  event.registrationState !== 'closed';

export const tripleOf = (kind: string, id: string, day: string): string => `${kind} ${id} ${day}`;

const ATTENDABLE: ReadonlyArray<string> = ['confirmed', 'probable'];
const STOPPED: ReadonlyArray<string> = ['cancelled', 'postponed'];

/**
 * Rule 3's look-back, day by day, never by the order within a day: from the entry's own day to
 * earlier days, newest first, each day's status entries together. A `from` of confirmed or
 * probable settles it as yes; else a `from` that is neither cancelled nor postponed settles it
 * as no; a day of called-off `from`s only is passed over; no day left is no.
 */
const wasAttendable = (history: ReadonlyArray<EventChange>, entry: EventChange): boolean => {
  const statuses = history.filter((e) => e.field === 'status' && e.on <= entry.on);
  const days = [...new Set(statuses.map((e) => e.on))].sort().reverse();
  for (const day of days) {
    const froms = statuses.filter((e) => e.on === day).map((e) => e.from ?? '');
    if (froms.some((from) => ATTENDABLE.includes(from))) return true;
    if (froms.some((from) => !STOPPED.includes(from))) return false;
  }
  return false;
};

/** Rule 3: a status entry on this day, to this status, from confirmed, probable or the other. */
const isNotice = (
  history: ReadonlyArray<EventChange>,
  entry: EventChange,
  day: string,
  kind: string,
): boolean =>
  entry.on === day &&
  entry.field === 'status' &&
  entry.to === kind &&
  [...ATTENDABLE, ...STOPPED].includes(entry.from ?? '') &&
  entry.from !== kind &&
  wasAttendable(history, entry);

/** Rule 4: a status entry on this day from cancelled or postponed to confirmed or probable. */
function isBackOn(entry: EventChange, day: string): boolean {
  return (
    entry.on === day &&
    entry.field === 'status' &&
    STOPPED.includes(entry.from ?? '') &&
    ATTENDABLE.includes(entry.to ?? '')
  );
}

/** The alerts the oracle finds due, as tripleOf texts. */
export const dueAlerts = (
  today: string,
  events: ReadonlyArray<EventRecord>,
): ReadonlySet<string> => {
  const due = new Set<string>();
  const span = [addDays(today, -1), today];
  for (const event of events) {
    if (!ID.test(event.id)) continue;
    const on = (day: string, fields: ReadonlyArray<string>): boolean =>
      event.changeHistory.some((entry) => entry.on === day && fields.includes(entry.field));
    const triggers = span.filter((day) => event.firstSeen === day || on(day, ACTIONABLE_FIELDS));
    const actionable = actionableOracle(event);
    const latest = triggers.at(-1) ?? null;
    const actionableDay = actionable ? latest : null;
    if (actionableDay !== null) due.add(tripleOf('actionable', event.id, actionableDay));
    for (const kind of ['cancelled', 'postponed'] as const) {
      if (event.status !== kind) continue;
      const history = event.changeHistory;
      const days = span.filter((day) => history.some((e) => isNotice(history, e, day, kind)));
      const day = days.at(-1);
      if (day !== undefined) due.add(tripleOf(kind, event.id, day));
    }
    if (event.status === 'confirmed' || event.status === 'probable') {
      for (const day of span) {
        const backOn = event.changeHistory.some((e) => isBackOn(e, day));
        if (!(on(day, MOVED_FIELDS) || backOn) || (actionable && triggers.includes(day))) continue;
        due.add(tripleOf('moved', event.id, day));
      }
    }
  }
  return due;
};

const KIND_RANK: Readonly<Record<Kind, number>> = {
  actionable: 0,
  cancelled: 1,
  postponed: 2,
  moved: 3,
};

/** Rule 11: by day, then kind, then event id; true when the list is in that order. */
export const inAlertOrder = (alerts: ReadonlyArray<AlertShape>): boolean =>
  alerts.every((alert, i) => {
    const before = alerts[i - 1];
    if (before === undefined) return true;
    if (before.day !== alert.day) return before.day < alert.day;
    if (before.kind !== alert.kind) return KIND_RANK[before.kind] < KIND_RANK[alert.kind];
    return before.eventId < alert.eventId;
  });
