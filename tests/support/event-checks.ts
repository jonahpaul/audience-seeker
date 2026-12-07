// Shared checks for the event-record tests (docs/decisions/0017). They read only the public
// interface of src/domain/events.ts and reuse the stored-state error shape of 0004.
import { expect } from '@effect/vitest';

import {
  decodeEventsFile,
  type EventChange,
  type EventFacts,
  type EventRecord,
} from '../../src/domain/events.js';
import type { StateError } from '../../src/domain/records.js';
import { failureOf, isRecord, renderingsOf, successOf } from './config-checks.js';
import { expectWellFormedStateError, plainIssues, STATE_ISSUE_CODES } from './state-checks.js';

export const EVENT_FILE_KEYS: ReadonlyArray<string> = ['events', 'version'];

/** The keys of one event in the file, in ascending order. */
export const EVENT_KEYS: ReadonlyArray<string> = [
  'access_class',
  'change_history',
  'city',
  'created_from',
  'date',
  'event_class',
  'event_url',
  'evidence',
  'first_seen',
  'id',
  'livestream_url',
  'merged_ids',
  'organizer',
  'possible_duplicate_of',
  'registration_state',
  'registration_url',
  'score',
  'start_time',
  'status',
  'time_zone',
  'title',
  'venue',
];

/** The keys of one event in memory, in ascending order. */
export const EVENT_MEMORY_KEYS: ReadonlyArray<string> = [
  'accessClass',
  'changeHistory',
  'city',
  'createdFrom',
  'date',
  'eventClass',
  'eventUrl',
  'evidence',
  'firstSeen',
  'id',
  'livestreamUrl',
  'mergedIds',
  'organizer',
  'possibleDuplicateOf',
  'registrationState',
  'registrationUrl',
  'score',
  'startTime',
  'status',
  'timeZone',
  'title',
  'venue',
];

/** The keys of one change_history entry, in the file and in memory. */
export const CHANGE_KEYS: ReadonlyArray<string> = ['field', 'from', 'on', 'to'];

const LIST_KEYS: ReadonlyArray<string> = ['evidence', 'merged_ids', 'possible_duplicate_of'];

const ENUM_VALUES: ReadonlyArray<string> = [
  'confirmed',
  'probable',
  'lead_only',
  'cancelled',
  'postponed',
  'past',
  'official_government',
  'political',
  'book_media',
  'nonprofit_civic',
  'conference',
  'media_interview',
  'virtual',
  'unknown',
  'open_in_person',
  'ticketed',
  'registration_required',
  'livestream_only',
  'press_only',
  'open',
  'sold_out',
  'closed',
  'not_applicable',
];

export const EVENT_ID = /^evt-[0-9a-f]{24}$/;

export const decodeEventsFailure = (input: unknown): StateError =>
  failureOf(decodeEventsFile(input));

export const decodeEventsSuccess = (input: unknown): ReadonlyArray<EventRecord> =>
  successOf(decodeEventsFile(input));

const INDEX = '(?:0|[1-9][0-9]*)';
const alternatives = (keys: ReadonlyArray<string>): string =>
  `(?:${[...keys, '<unknown>'].join('|')})`;

/**
 * Paths of the events file: '', a top-level key, `events[i]`, `events[i].key`, an element of
 * one of the id lists (`events[i].evidence[j]`), or a history entry and its keys
 * (`events[i].change_history[j].on`). The note fixes only the `events[i].key` form; the
 * element forms are allowed so that a list-level and an element-level report both fit.
 */
export const EVENTS_PATH = new RegExp(
  `^(?:|${alternatives(EVENT_FILE_KEYS)}|events\\[${INDEX}\\]` +
    `(?:\\.${alternatives(EVENT_KEYS)}` +
    `|\\.(?:${LIST_KEYS.join('|')})\\[${INDEX}\\]` +
    `|\\.change_history\\[${INDEX}\\](?:\\.${alternatives(CHANGE_KEYS)})?)?)$`,
);

const SCHEMA_KEYS: ReadonlyArray<string> = [...EVENT_FILE_KEYS, ...EVENT_KEYS, ...CHANGE_KEYS];

const pathsFor = (index: number): string => {
  const event = `events[${String(index)}]`;
  const nested = Array.from({ length: 6 }, (_, j) => [
    ...LIST_KEYS.map((key) => `${event}.${key}[${String(j)}]`),
    ...[...CHANGE_KEYS, '<unknown>'].map((key) => `${event}.change_history[${String(j)}].${key}`),
  ]).flat();
  return [...[...EVENT_KEYS, '<unknown>'].map((key) => `${event}.${key}`), ...nested].join(' ');
};

/** Text a well-formed error may contain: key names, paths, codes, the tag and value sets. */
const ALLOWED_TEXT = [
  ...SCHEMA_KEYS,
  ...STATE_ISSUE_CODES,
  ...ENUM_VALUES,
  '<unknown>',
  '{"_tag":"StateError","issues":[{"path":"","code":""}]}',
  ...Array.from({ length: 12 }, (_, index) => pathsFor(index)),
].join('\n');

const inputStrings = (value: unknown, out: string[] = []): string[] => {
  if (typeof value === 'string') {
    out.push(value);
  } else if (Array.isArray(value)) {
    const items: ReadonlyArray<unknown> = value;
    for (const item of items) inputStrings(item, out);
  } else if (isRecord(value)) {
    for (const [key, child] of Object.entries(value)) {
      if (!SCHEMA_KEYS.includes(key)) out.push(key);
      inputStrings(child, out);
    }
  }
  return out;
};

/** The 8-character fragments of the input's strings that appear in a rendering of the error. */
export const eventEchoedFragments = (input: unknown, error: unknown): ReadonlyArray<string> => {
  const renderings = renderingsOf(error);
  const found = new Set<string>();
  for (const text of inputStrings(input)) {
    for (let start = 0; start + 8 <= text.length; start++) {
      const fragment = text.slice(start, start + 8);
      if (ALLOWED_TEXT.includes(fragment)) continue;
      if (renderings.some((rendering) => rendering.includes(fragment))) found.add(fragment);
    }
  }
  return [...found];
};

/** The decoder refuses the input with exactly these issues, and repeats none of its text. */
export const expectEventsRejected = (
  input: unknown,
  issues: ReadonlyArray<{ readonly path: string; readonly code: string }>,
): void => {
  const error = decodeEventsFailure(input);
  expectWellFormedStateError(error, EVENTS_PATH);
  expect(plainIssues(error)).toEqual(issues);
  expect(eventEchoedFragments(input, error), 'the error repeats input text').toEqual([]);
};

/**
 * The decoder refuses the input, and every issue it reports is one of the given paths with
 * one of the given codes. Used only where the note leaves the path or the code open.
 */
export const expectEventsRejectedAmong = (
  input: unknown,
  paths: ReadonlyArray<string>,
  codes: ReadonlyArray<string>,
): void => {
  const error = decodeEventsFailure(input);
  expectWellFormedStateError(error, EVENTS_PATH);
  for (const issue of plainIssues(error)) {
    expect(paths, `path ${issue.path}`).toContain(issue.path);
    expect(codes, `code ${issue.code} at ${issue.path}`).toContain(issue.code);
  }
  expect(eventEchoedFragments(input, error), 'the error repeats input text').toEqual([]);
};

/** Facts with nothing known but the title. */
export const UNKNOWN_FACTS: EventFacts = {
  title: 'Quay lantern walk',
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
};

/** The facts part of a record, as plain data. */
export const factsOf = (event: EventFacts): EventFacts => ({
  title: event.title,
  date: event.date,
  startTime: event.startTime,
  timeZone: event.timeZone,
  city: event.city,
  venue: event.venue,
  organizer: event.organizer,
  eventUrl: event.eventUrl,
  registrationUrl: event.registrationUrl,
  livestreamUrl: event.livestreamUrl,
  eventClass: event.eventClass,
  accessClass: event.accessClass,
  registrationState: event.registrationState,
});

/** A history list in a fixed order of the test's own, for comparing as a set. */
export const historySet = (changes: ReadonlyArray<EventChange>): ReadonlyArray<EventChange> =>
  [...changes]
    .map((change) => ({ on: change.on, field: change.field, from: change.from, to: change.to }))
    .sort((x, y) => {
      const kx = JSON.stringify([x.on, x.field, x.from, x.to]);
      const ky = JSON.stringify([y.on, y.field, y.from, y.to]);
      return kx < ky ? -1 : kx > ky ? 1 : 0;
    });

export const strictlyAscending = (values: ReadonlyArray<string>): boolean =>
  values.every((value, index) => index === 0 || (values[index - 1] ?? '') < value);
