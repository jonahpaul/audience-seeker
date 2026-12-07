// Event records and the events file (docs/decisions/0017; contracts C04, C05, C06, C07 and
// C13, with C02 for unknown values and C12 for fetched text).
//
// Pure: no IO, no clock, no environment access. `today` is always passed in. SHA-256 is
// computed with node:crypto, which is deterministic computation, not IO; the time zone check
// asks the platform's built-in time zone data, which is not IO either.
//
// An event record is one occasion: its identity, the evidence that supports it, what is known
// about it, and a history of what changed. Nothing here reads facts out of an entry, matches
// entries to events, or scores them: those are later items. A value that is not known stays
// unknown (C02): `null`, or `unknown` for a class or a state. Nothing fills one in.
//
// The decoder is written by hand, like the evidence file's: every issue is a fixed path made
// of schema key names and indices and a fixed code, so no value from the file reaches the error.
import { Result } from 'effect';

import { encodeCanonical } from './canonical.js';
import type { SourceId } from './config.js';
import { isIanaZone, isLocalTime, isRealDate, isRealMonth } from './dates.js';
import {
  ABSENT,
  checkVersion,
  hasUnknownKey,
  isRecord,
  Issues,
  oneOf,
  own,
  requiredArray,
  UNKNOWN,
} from './decoding.js';
import {
  checkedString,
  cutText,
  EVIDENCE_ID_SHAPE,
  isStorableUrl,
  notAnObject,
  nullableString,
  sha256Hex,
  toStateError,
  type Evidence,
  type StateError,
  type StateIssues,
} from './records.js';
import { codePointCount } from './text.js';

export type AttendanceStatus =
  | 'confirmed'
  | 'probable'
  | 'lead_only'
  | 'cancelled'
  | 'postponed'
  | 'past';
export type EventClass =
  | 'official_government'
  | 'political'
  | 'book_media'
  | 'nonprofit_civic'
  | 'conference'
  | 'media_interview'
  | 'virtual'
  | 'unknown';
export type AccessClass =
  | 'open_in_person'
  | 'ticketed'
  | 'registration_required'
  | 'livestream_only'
  | 'press_only'
  | 'unknown';
export type RegistrationState = 'open' | 'sold_out' | 'closed' | 'not_applicable' | 'unknown';

/** What is known about one occasion. Every value may be unknown. */
export interface EventFacts {
  readonly title: string; // cleaned text, 1 to 300 characters
  readonly date: string | null; // 'YYYY-MM-DD', or 'YYYY-MM' when only the month is known
  readonly startTime: string | null; // 'HH:mm', local; only with a full date
  readonly timeZone: string | null; // IANA name; only with a start time
  readonly city: string | null; // cleaned text, up to 200 characters
  readonly venue: string | null;
  readonly organizer: string | null;
  readonly eventUrl: string | null; // the organizer's page for the occasion
  readonly registrationUrl: string | null;
  readonly livestreamUrl: string | null;
  readonly eventClass: EventClass;
  readonly accessClass: AccessClass;
  readonly registrationState: RegistrationState;
}

export type ChangedField =
  | 'title'
  | 'date'
  | 'start_time'
  | 'time_zone'
  | 'city'
  | 'venue'
  | 'organizer'
  | 'event_url'
  | 'registration_url'
  | 'livestream_url'
  | 'event_class'
  | 'access_class'
  | 'registration_state'
  | 'status';

export interface EventChange {
  readonly on: string; // 'YYYY-MM-DD', the run's date
  readonly field: ChangedField;
  readonly from: string | null;
  readonly to: string | null;
}

export interface EventRecord extends EventFacts {
  readonly id: string; // 'evt-' and 24 lowercase hex characters
  readonly createdFrom: string; // the id of the evidence record that created it
  readonly firstSeen: string; // 'YYYY-MM-DD'
  readonly evidence: ReadonlyArray<string>; // evidence ids: at least one, sorted, no repeats
  readonly status: AttendanceStatus;
  readonly score: number; // whole number, 0 to 100
  readonly mergedIds: ReadonlyArray<string>; // ids of events merged into this one, sorted
  readonly possibleDuplicateOf: ReadonlyArray<string>; // ids for a person to decide, sorted
  readonly changeHistory: ReadonlyArray<EventChange>;
}

const STATUSES: ReadonlyArray<AttendanceStatus> = [
  'confirmed',
  'probable',
  'lead_only',
  'cancelled',
  'postponed',
  'past',
];
const EVENT_CLASSES: ReadonlyArray<EventClass> = [
  'official_government',
  'political',
  'book_media',
  'nonprofit_civic',
  'conference',
  'media_interview',
  'virtual',
  'unknown',
];
const ACCESS_CLASSES: ReadonlyArray<AccessClass> = [
  'open_in_person',
  'ticketed',
  'registration_required',
  'livestream_only',
  'press_only',
  'unknown',
];
const REGISTRATION_STATES: ReadonlyArray<RegistrationState> = [
  'open',
  'sold_out',
  'closed',
  'not_applicable',
  'unknown',
];
/** The states any event may have, whether or not it takes registration (rule 9). */
const STATES_WITHOUT_REGISTRATION: ReadonlyArray<RegistrationState> = ['not_applicable', 'unknown'];
const CHANGED_FIELDS: ReadonlyArray<ChangedField> = [
  'title',
  'date',
  'start_time',
  'time_zone',
  'city',
  'venue',
  'organizer',
  'event_url',
  'registration_url',
  'livestream_url',
  'event_class',
  'access_class',
  'registration_state',
  'status',
];

const MAX_TITLE_CODE_POINTS = 300;
const MAX_PLACE_CODE_POINTS = 200; // a city, a venue or an organizer
const UNTITLED = 'untitled';

/** Ascending by UTF-16 code unit: the order of the `<` operator on strings. */
const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const sortedUnique = (values: ReadonlyArray<string>): ReadonlyArray<string> =>
  [...new Set(values)].sort(byCodeUnit);

/** True for a date that names a day; false for a month. Only for dates already checked. */
const hasDay = (date: string): boolean => date.length === 'YYYY-MM-DD'.length;

const takesRegistration = (access: AccessClass): boolean =>
  access === 'ticketed' || access === 'registration_required';

// ---------------------------------------------------------------------------------------
// Identity
// ---------------------------------------------------------------------------------------

/**
 * 'evt-' followed by the first 24 hex characters of SHA-256 over 'event:', the source id, a
 * line feed, and the item key (rule 1, C04). A source id holds no ':' and no line feed, so the
 * first line feed ends it and no two pairs share an input. An evidence id's input begins with
 * a bare source id and its own line feed, so its first line never holds a ':' and the two
 * kinds of input never meet.
 */
export const eventId = (source: SourceId, itemKey: string): string =>
  `evt-${sha256Hex(`event:${source}\n${itemKey}`).slice(0, 24)}`;

// ---------------------------------------------------------------------------------------
// Facts
// ---------------------------------------------------------------------------------------

/** Text cleaned and cut to its limit; null when nothing is left. */
const cleanedText = (text: string | null, limit: number): string | null => {
  if (text === null) return null;
  const cleaned = cutText(text, limit);
  return cleaned === '' ? null : cleaned;
};

const storableUrl = (url: string | null): string | null =>
  url !== null && isStorableUrl(url) ? url : null;

const oneOfOr = <T extends string>(value: T, allowed: ReadonlyArray<T>, fallback: T): T =>
  allowed.includes(value) ? value : fallback;

/**
 * The facts as an event stores them. Text is cleaned and cut (rule 10, C12). A value that
 * cannot be stored is unknown, never guessed at: a date that is not a real day or month, a
 * time without a full date (rule 4), a zone without a time or that is not an IANA name, an
 * address that is not storable, and a registration state that an event of its access class
 * cannot have (rule 9). A title that is blank after cleaning is '', for the caller to treat:
 * createEvent falls back, updateEvent replaces nothing.
 */
const storedFacts = (facts: EventFacts): EventFacts => {
  const date =
    facts.date !== null && (isRealDate(facts.date) || isRealMonth(facts.date)) ? facts.date : null;
  const startTime =
    date !== null && hasDay(date) && facts.startTime !== null && isLocalTime(facts.startTime)
      ? facts.startTime
      : null;
  const timeZone =
    startTime !== null && facts.timeZone !== null && isIanaZone(facts.timeZone)
      ? facts.timeZone
      : null;
  const accessClass = oneOfOr(facts.accessClass, ACCESS_CLASSES, 'unknown');
  const state = oneOfOr(facts.registrationState, REGISTRATION_STATES, 'unknown');
  const registrationState =
    takesRegistration(accessClass) || STATES_WITHOUT_REGISTRATION.includes(state)
      ? state
      : 'unknown';
  return {
    title: cutText(facts.title, MAX_TITLE_CODE_POINTS),
    date,
    startTime,
    timeZone,
    city: cleanedText(facts.city, MAX_PLACE_CODE_POINTS),
    venue: cleanedText(facts.venue, MAX_PLACE_CODE_POINTS),
    organizer: cleanedText(facts.organizer, MAX_PLACE_CODE_POINTS),
    eventUrl: storableUrl(facts.eventUrl),
    registrationUrl: storableUrl(facts.registrationUrl),
    livestreamUrl: storableUrl(facts.livestreamUrl),
    eventClass: oneOfOr(facts.eventClass, EVENT_CLASSES, 'unknown'),
    accessClass,
    registrationState,
  };
};

// ---------------------------------------------------------------------------------------
// Creating, updating, attaching
// ---------------------------------------------------------------------------------------

/** The record for an occasion first described by one evidence record (rule 2). */
export const createEvent = (input: {
  readonly evidence: Evidence;
  readonly facts: EventFacts;
  readonly today: string;
}): EventRecord => {
  const facts = storedFacts(input.facts);
  // A blank title falls back to the evidence record's title, then to a fixed word.
  const title =
    facts.title !== '' ? facts.title : cutText(input.evidence.title, MAX_TITLE_CODE_POINTS);
  return {
    id: eventId(input.evidence.source, input.evidence.itemKey),
    createdFrom: input.evidence.id,
    firstSeen: input.today,
    evidence: [input.evidence.id],
    status: 'lead_only',
    score: 0,
    mergedIds: [],
    possibleDuplicateOf: [],
    changeHistory: [],
    ...facts,
    title: title === '' ? UNTITLED : title,
  };
};

/** History entries in one fixed order: by date, field, old value, new value (null first). */
const byChange = (x: EventChange, y: EventChange): number =>
  byCodeUnit(x.on, y.on) ||
  byCodeUnit(x.field, y.field) ||
  byNullable(x.from, y.from) ||
  byNullable(x.to, y.to);

const byNullable = (x: string | null, y: string | null): number =>
  x === y ? 0 : x === null ? -1 : y === null ? 1 : byCodeUnit(x, y);

/** A class or state as a history entry writes it: null for `unknown`. */
const classText = (value: string): string | null => (value === 'unknown' ? null : value);

/**
 * The record with newer facts applied (rule 5, C05). A known value that differs replaces the
 * old one and adds one history entry dated `today`; an unknown value replaces nothing. The
 * identity, evidence, merged ids, status, score and possible duplicates are left as they are.
 */
export const updateEvent = (event: EventRecord, facts: EventFacts, today: string): EventRecord => {
  const incoming = storedFacts(facts);
  const added: EventChange[] = [];

  const take = <T extends string | null>(
    field: ChangedField,
    old: T,
    value: T,
    asText: (value: T) => string | null,
  ): T => {
    if (value === old) return old;
    added.push({ on: today, field, from: asText(old), to: asText(value) });
    return value;
  };
  const asIs = (value: string | null): string | null => value;
  const text = (field: ChangedField, old: string | null, value: string | null): string | null =>
    value === null ? old : take(field, old, value, asIs);
  const known = <T extends string>(field: ChangedField, old: T, value: T): T =>
    value === 'unknown' ? old : take(field, old, value, classText);

  const title =
    incoming.title === '' ? event.title : take('title', event.title, incoming.title, asIs);

  let date = event.date;
  let startTime = event.startTime;
  let timeZone = event.timeZone;
  const newDate = incoming.date;
  // A month that agrees with the known day's month changes nothing.
  const agrees =
    newDate !== null &&
    !hasDay(newDate) &&
    date !== null &&
    hasDay(date) &&
    date.startsWith(`${newDate}-`);
  if (newDate !== null && !agrees) {
    date = take('date', date, newDate, asIs);
    // A date without a day clears the time and the zone, each recorded.
    if (!hasDay(newDate)) {
      startTime = take('start_time', startTime, null, asIs);
      timeZone = take('time_zone', timeZone, null, asIs);
    }
  }
  startTime = text('start_time', startTime, incoming.startTime);
  timeZone = text('time_zone', timeZone, incoming.timeZone);

  const accessClass = known('access_class', event.accessClass, incoming.accessClass);
  let registrationState = known(
    'registration_state',
    event.registrationState,
    incoming.registrationState,
  );
  // Registration follows access: a move to a class that takes no registration makes the
  // state not_applicable, with its own entry. This holds for any such move, including one
  // from another class that takes none.
  if (accessClass !== event.accessClass && !takesRegistration(accessClass)) {
    registrationState = take('registration_state', registrationState, 'not_applicable', classText);
  }

  const result: EventRecord = {
    ...event,
    title,
    date,
    startTime,
    timeZone,
    city: text('city', event.city, incoming.city),
    venue: text('venue', event.venue, incoming.venue),
    organizer: text('organizer', event.organizer, incoming.organizer),
    eventUrl: text('event_url', event.eventUrl, incoming.eventUrl),
    registrationUrl: text('registration_url', event.registrationUrl, incoming.registrationUrl),
    livestreamUrl: text('livestream_url', event.livestreamUrl, incoming.livestreamUrl),
    eventClass: known('event_class', event.eventClass, incoming.eventClass),
    accessClass,
    registrationState,
  };
  if (added.length === 0) return event;
  return { ...result, changeHistory: [...event.changeHistory, ...added.sort(byChange)] };
};

/**
 * The record with one more evidence id, kept sorted and without repeats (rule 6). A string
 * that is not an evidence id changes nothing, so the record stays one the decoder accepts.
 */
export const attachEvidence = (event: EventRecord, evidenceId: string): EventRecord =>
  !EVIDENCE_ID_SHAPE.test(evidenceId) || event.evidence.includes(evidenceId)
    ? event
    : { ...event, evidence: sortedUnique([...event.evidence, evidenceId]) };

// ---------------------------------------------------------------------------------------
// Merging
// ---------------------------------------------------------------------------------------

/**
 * The order in which records survive a merge (rule 7): earlier `firstSeen` first, then the id
 * that sorts first. Two records with one id and one date are ordered by their canonical text,
 * so that even then the result does not depend on argument order.
 */
const mergeOrder = (x: EventRecord, y: EventRecord): number =>
  byCodeUnit(x.firstSeen, y.firstSeen) ||
  byCodeUnit(x.id, y.id) ||
  byCodeUnit(encodeCanonical(toFileRecord(x)), encodeCanonical(toFileRecord(y)));

const changeKey = (change: EventChange): string =>
  JSON.stringify([change.on, change.field, change.from, change.to]);

const joinedHistory = (
  a: ReadonlyArray<EventChange>,
  b: ReadonlyArray<EventChange>,
): ReadonlyArray<EventChange> => {
  const byKey = new Map<string, EventChange>();
  for (const change of [...a, ...b]) {
    const key = changeKey(change);
    if (!byKey.has(key)) {
      byKey.set(key, { on: change.on, field: change.field, from: change.from, to: change.to });
    }
  }
  return [...byKey.values()].sort(byChange);
};

/**
 * Date, time and zone of a merge (settled with rule 7). An unknown date is filled; a day in
 * the survivor's month is taken, since it is more knowledge; otherwise the survivor's date
 * stays. The time comes from the other record only when its full date is the merged date, and
 * the zone only with that record's own time: when the merged time is the other's time.
 */
const mergedTiming = (
  s: EventRecord,
  o: EventRecord,
): Pick<EventFacts, 'date' | 'startTime' | 'timeZone'> => {
  let date = s.date ?? o.date;
  if (
    s.date !== null &&
    !hasDay(s.date) &&
    o.date !== null &&
    hasDay(o.date) &&
    o.date.startsWith(`${s.date}-`)
  ) {
    date = o.date;
  }
  const sameDay = o.date !== null && hasDay(o.date) && o.date === date;
  const startTime = s.startTime ?? (sameDay ? o.startTime : null);
  const zoneTravels = sameDay && o.startTime !== null && o.startTime === startTime;
  return {
    date,
    startTime,
    timeZone: s.timeZone ?? (zoneTravels ? o.timeZone : null),
  };
};

const knownClass = <T extends string>(own: T, other: T): T => (own === 'unknown' ? other : own);

/** Two records that describe one occasion, joined into one (rule 7, C06). */
export const mergeEvents = (a: EventRecord, b: EventRecord): EventRecord => {
  const order = mergeOrder(a, b);
  // A record merged with itself, or with an equal copy, is returned unchanged.
  if (order === 0) return a;
  const [s, o] = order < 0 ? [a, b] : [b, a];
  const mergedIds = sortedUnique([...s.mergedIds, ...o.mergedIds, o.id]).filter(
    (id) => id !== s.id,
  );
  const removed = new Set([s.id, ...mergedIds]);
  const accessClass = knownClass(s.accessClass, o.accessClass);
  // Registration follows access: the other's state is taken only when the merged access class
  // takes registration, so a state never lands on an event that cannot have it.
  const registrationState =
    s.registrationState === 'unknown' && takesRegistration(accessClass)
      ? o.registrationState
      : s.registrationState;
  return {
    id: s.id,
    createdFrom: s.createdFrom,
    firstSeen: s.firstSeen,
    evidence: sortedUnique([...s.evidence, ...o.evidence]),
    status: s.status,
    score: s.score,
    mergedIds,
    possibleDuplicateOf: sortedUnique([...s.possibleDuplicateOf, ...o.possibleDuplicateOf]).filter(
      (id) => !removed.has(id),
    ),
    changeHistory: joinedHistory(s.changeHistory, o.changeHistory),
    title: s.title,
    ...mergedTiming(s, o),
    city: s.city ?? o.city,
    venue: s.venue ?? o.venue,
    organizer: s.organizer ?? o.organizer,
    eventUrl: s.eventUrl ?? o.eventUrl,
    registrationUrl: s.registrationUrl ?? o.registrationUrl,
    livestreamUrl: s.livestreamUrl ?? o.livestreamUrl,
    eventClass: knownClass(s.eventClass, o.eventClass),
    accessClass,
    registrationState,
  };
};

/**
 * A whole group merged into one record (rule 7, C06): sorted by `firstSeen` and then by id,
 * and merged from the first to the last, so each value comes from the earliest record that
 * knows it and the order of the list does not matter. Null for an empty list.
 */
export const mergeAll = (events: ReadonlyArray<EventRecord>): EventRecord | null => {
  const [head, ...rest] = [...events].sort(mergeOrder);
  if (head === undefined) return null;
  return rest.reduce((merged, next) => mergeEvents(merged, next), head);
};

// ---------------------------------------------------------------------------------------
// The events file
// ---------------------------------------------------------------------------------------

const FILE_VERSION = 1;
const FILE_KEYS: ReadonlyArray<string> = ['events', 'version'];
const EVENT_KEYS: ReadonlyArray<string> = [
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
const CHANGE_KEYS: ReadonlyArray<string> = ['field', 'from', 'on', 'to'];

const EVENT_ID_SHAPE = /^evt-[0-9a-f]{24}$/;
const MAX_SCORE = 100;

const toFileRecord = (event: EventRecord): Readonly<Record<string, unknown>> => ({
  access_class: event.accessClass,
  change_history: event.changeHistory.map((change) => ({
    field: change.field,
    from: change.from,
    on: change.on,
    to: change.to,
  })),
  city: event.city,
  created_from: event.createdFrom,
  date: event.date,
  event_class: event.eventClass,
  event_url: event.eventUrl,
  evidence: [...event.evidence],
  first_seen: event.firstSeen,
  id: event.id,
  livestream_url: event.livestreamUrl,
  merged_ids: [...event.mergedIds],
  organizer: event.organizer,
  possible_duplicate_of: [...event.possibleDuplicateOf],
  registration_state: event.registrationState,
  registration_url: event.registrationUrl,
  score: event.score,
  start_time: event.startTime,
  status: event.status,
  time_zone: event.timeZone,
  title: event.title,
  venue: event.venue,
});

/** The canonical text of the events file (rule 8, C07, C13): version 1, events sorted by id. */
export const encodeEventsFile = (events: ReadonlyArray<EventRecord>): string => {
  const written = events.map((event) => {
    const record = toFileRecord(event);
    return { id: event.id, record, text: encodeCanonical(record) };
  });
  // Ties on the id (never in a decoded file) are broken by the text, so order never matters.
  written.sort((x, y) => byCodeUnit(x.id, y.id) || byCodeUnit(x.text, y.text));
  return encodeCanonical({ events: written.map((entry) => entry.record), version: FILE_VERSION });
};

/** Stored text: 1 to `limit` code points. */
const isStoredText =
  (limit: number) =>
  (text: string): boolean => {
    const length = codePointCount(text);
    return length >= 1 && length <= limit;
  };

const isEventDate = (text: string): boolean => isRealDate(text) || isRealMonth(text);

const decodeScore = (value: unknown, path: string, issues: StateIssues): number | undefined => {
  if (value === ABSENT) issues.add(path, 'missing');
  else if (typeof value !== 'number') issues.add(path, 'wrong_type');
  else if (!Number.isInteger(value) || value < 0 || value > MAX_SCORE) {
    issues.add(path, 'invalid_value');
  } else return value === 0 ? 0 : value; // -0 is stored as 0
  return undefined;
};

interface IdEntry {
  readonly id: string;
  readonly path: string;
}

/**
 * A list of ids of one shape, sorted and without repeats, with at least `minLength` of them.
 * Every id that has the shape is returned with its path, even when the list is refused, so
 * that the ids can still be checked across events.
 */
const decodeIdList = (
  value: unknown,
  path: string,
  shape: RegExp,
  minLength: number,
  issues: StateIssues,
): { readonly ok: boolean; readonly entries: ReadonlyArray<IdEntry> } => {
  const list = requiredArray(value, path, issues);
  if (list === undefined) return { ok: false, entries: [] };
  let ok = true;
  if (list.length < minLength) {
    issues.add(path, 'invalid_value');
    ok = false;
  }
  const entries: IdEntry[] = [];
  let highest: string | undefined;
  // An indexed loop, so that a hole is visited and reported as wrong_type.
  for (let index = 0; index < list.length; index++) {
    const at = `${path}[${String(index)}]`;
    const id = checkedString(list[index], at, (text) => shape.test(text), issues);
    if (id === undefined) {
      ok = false;
      continue;
    }
    if (highest !== undefined && id <= highest) {
      issues.add(at, id === highest ? 'duplicate_id' : 'invalid_value');
      ok = false;
    } else {
      highest = id;
    }
    entries.push({ id, path: at });
  }
  return { ok, entries };
};

const ADDRESS_FIELDS: ReadonlyArray<ChangedField> = [
  'event_url',
  'registration_url',
  'livestream_url',
];
const MAX_CHANGE_CODE_POINTS = 300;
const MAX_ADDRESS_LENGTH = 2000;

/**
 * A history value that is not null: text of 1 to 300 code points, or 1 to 2000 characters for
 * an address field (as isStorableUrl counts). Everything updateEvent writes fits: cut text of
 * at most 300 code points, short dates, times, zones and value names, and stored addresses.
 * When the field itself is not valid, only the address limit is applied, so that the entry is
 * reported once, at its field.
 */
const isChangeValue =
  (field: ChangedField | undefined) =>
  (text: string): boolean =>
    field === undefined || ADDRESS_FIELDS.includes(field)
      ? text.length >= 1 && text.length <= MAX_ADDRESS_LENGTH
      : isStoredText(MAX_CHANGE_CODE_POINTS)(text);

const decodeChange = (raw: unknown, path: string, issues: StateIssues): EventChange | undefined => {
  if (!isRecord(raw)) {
    issues.add(path, 'wrong_type');
    return undefined;
  }
  const at = (key: string): string => `${path}.${key}`;
  const local: StateIssues = new Issues();
  if (hasUnknownKey(raw, CHANGE_KEYS)) local.add(at(UNKNOWN), 'unknown_key');
  const on = checkedString(own(raw, 'on'), at('on'), isRealDate, local);
  const field = oneOf(own(raw, 'field'), CHANGED_FIELDS, at('field'), local);
  const isValue = isChangeValue(field);
  const from = nullableString(own(raw, 'from'), at('from'), isValue, local);
  const to = nullableString(own(raw, 'to'), at('to'), isValue, local);
  for (const issue of local.sorted()) issues.add(issue.path, issue.code);
  if (!local.isEmpty || on === undefined || field === undefined || !from.ok || !to.ok) {
    return undefined;
  }
  return { on, field, from: from.value, to: to.value };
};

interface DecodedEvent {
  readonly record: EventRecord | undefined;
  readonly merged: ReadonlyArray<IdEntry>;
}

const decodeEvent = (
  raw: unknown,
  path: string,
  seenIds: Set<string>,
  issues: StateIssues,
): DecodedEvent => {
  if (!isRecord(raw)) {
    issues.add(path, 'wrong_type');
    return { record: undefined, merged: [] };
  }
  const at = (key: string): string => `${path}.${key}`;
  const field = (key: string): unknown => own(raw, key);
  const local: StateIssues = new Issues();

  if (hasUnknownKey(raw, EVENT_KEYS)) local.add(at(UNKNOWN), 'unknown_key');

  let id = checkedString(field('id'), at('id'), (text) => EVENT_ID_SHAPE.test(text), local);
  if (id !== undefined) {
    if (seenIds.has(id)) {
      local.add(at('id'), 'duplicate_id');
      id = undefined;
    } else {
      seenIds.add(id);
    }
  }

  const createdFrom = checkedString(
    field('created_from'),
    at('created_from'),
    (text) => EVIDENCE_ID_SHAPE.test(text),
    local,
  );
  const firstSeen = checkedString(field('first_seen'), at('first_seen'), isRealDate, local);
  const evidence = decodeIdList(field('evidence'), at('evidence'), EVIDENCE_ID_SHAPE, 1, local);
  const status = oneOf(field('status'), STATUSES, at('status'), local);
  const score = decodeScore(field('score'), at('score'), local);
  const merged = decodeIdList(field('merged_ids'), at('merged_ids'), EVENT_ID_SHAPE, 0, local);
  const possible = decodeIdList(
    field('possible_duplicate_of'),
    at('possible_duplicate_of'),
    EVENT_ID_SHAPE,
    0,
    local,
  );
  // The record was created from one of its own evidence records.
  if (
    createdFrom !== undefined &&
    evidence.ok &&
    !evidence.entries.some((entry) => entry.id === createdFrom)
  ) {
    local.add(at('created_from'), 'invalid_value');
  }
  // A record never lists itself, or an event merged into it, as a possible duplicate. Listing
  // itself as merged is found with the other merged ids, across the file.
  const mergedHere = new Set(merged.entries.map((entry) => entry.id));
  for (const entry of possible.entries) {
    if (entry.id === id || mergedHere.has(entry.id)) local.add(entry.path, 'invalid_value');
  }

  const historyList = requiredArray(field('change_history'), at('change_history'), local);
  const history: EventChange[] = [];
  if (historyList !== undefined) {
    for (let index = 0; index < historyList.length; index++) {
      const entryPath = `${at('change_history')}[${String(index)}]`;
      const change = decodeChange(historyList[index], entryPath, local);
      if (change !== undefined) history.push(change);
    }
  }

  const title = checkedString(
    field('title'),
    at('title'),
    isStoredText(MAX_TITLE_CODE_POINTS),
    local,
  );
  const date = nullableString(field('date'), at('date'), isEventDate, local);
  const startTime = nullableString(field('start_time'), at('start_time'), isLocalTime, local);
  const timeZone = nullableString(field('time_zone'), at('time_zone'), isIanaZone, local);
  // Rule 4: a time needs a full date, and a zone needs a time.
  if (startTime.ok && startTime.value !== null && date.ok) {
    if (date.value === null || !hasDay(date.value)) local.add(at('start_time'), 'invalid_value');
  }
  if (timeZone.ok && timeZone.value !== null && startTime.ok && startTime.value === null) {
    local.add(at('time_zone'), 'invalid_value');
  }
  const place = isStoredText(MAX_PLACE_CODE_POINTS);
  const city = nullableString(field('city'), at('city'), place, local);
  const venue = nullableString(field('venue'), at('venue'), place, local);
  const organizer = nullableString(field('organizer'), at('organizer'), place, local);
  const eventUrl = nullableString(field('event_url'), at('event_url'), isStorableUrl, local);
  const registrationUrl = nullableString(
    field('registration_url'),
    at('registration_url'),
    isStorableUrl,
    local,
  );
  const livestreamUrl = nullableString(
    field('livestream_url'),
    at('livestream_url'),
    isStorableUrl,
    local,
  );
  const eventClass = oneOf(field('event_class'), EVENT_CLASSES, at('event_class'), local);
  const accessClass = oneOf(field('access_class'), ACCESS_CLASSES, at('access_class'), local);
  const registrationState = oneOf(
    field('registration_state'),
    REGISTRATION_STATES,
    at('registration_state'),
    local,
  );
  // Rule 9: only an event that takes registration has an open, sold out or closed state.
  if (
    accessClass !== undefined &&
    registrationState !== undefined &&
    !takesRegistration(accessClass) &&
    !STATES_WITHOUT_REGISTRATION.includes(registrationState)
  ) {
    local.add(at('registration_state'), 'invalid_value');
  }

  for (const issue of local.sorted()) issues.add(issue.path, issue.code);
  if (
    !local.isEmpty ||
    id === undefined ||
    createdFrom === undefined ||
    firstSeen === undefined ||
    !evidence.ok ||
    status === undefined ||
    score === undefined ||
    !merged.ok ||
    !possible.ok ||
    historyList === undefined ||
    title === undefined ||
    !date.ok ||
    !startTime.ok ||
    !timeZone.ok ||
    !city.ok ||
    !venue.ok ||
    !organizer.ok ||
    !eventUrl.ok ||
    !registrationUrl.ok ||
    !livestreamUrl.ok ||
    eventClass === undefined ||
    accessClass === undefined ||
    registrationState === undefined
  ) {
    return { record: undefined, merged: merged.entries };
  }
  const ids = (entries: ReadonlyArray<IdEntry>): ReadonlyArray<string> =>
    entries.map((entry) => entry.id);
  return {
    record: {
      id,
      createdFrom,
      firstSeen,
      evidence: ids(evidence.entries),
      status,
      score,
      mergedIds: ids(merged.entries),
      possibleDuplicateOf: ids(possible.entries),
      changeHistory: history,
      title,
      date: date.value,
      startTime: startTime.value,
      timeZone: timeZone.value,
      city: city.value,
      venue: venue.value,
      organizer: organizer.value,
      eventUrl: eventUrl.value,
      registrationUrl: registrationUrl.value,
      livestreamUrl: livestreamUrl.value,
      eventClass,
      accessClass,
      registrationState,
    },
    merged: merged.entries,
  };
};

const decodeFile = (input: unknown): Result.Result<ReadonlyArray<EventRecord>, StateError> => {
  if (!isRecord(input)) return Result.fail(notAnObject());
  const issues: StateIssues = new Issues();
  if (hasUnknownKey(input, FILE_KEYS)) issues.add(UNKNOWN, 'unknown_key');
  checkVersion(own(input, 'version'), 'version', FILE_VERSION, issues);

  const list = requiredArray(own(input, 'events'), 'events', issues);
  const events: EventRecord[] = [];
  if (list !== undefined) {
    const seenIds = new Set<string>();
    const merged: IdEntry[] = [];
    // An indexed loop, so that a hole is visited and reported as wrong_type.
    for (let index = 0; index < list.length; index++) {
      const decoded = decodeEvent(list[index], `events[${String(index)}]`, seenIds, issues);
      if (decoded.record !== undefined) events.push(decoded.record);
      for (const entry of decoded.merged) merged.push(entry);
    }
    // An event's id never appears among merged ids, its own or another event's (rule 9), and
    // a merged id belongs to one event only: a later listing is a duplicate.
    const mergedSeen = new Set<string>();
    for (const entry of merged) {
      if (seenIds.has(entry.id)) issues.add(entry.path, 'invalid_value');
      else if (mergedSeen.has(entry.id)) issues.add(entry.path, 'duplicate_id');
      mergedSeen.add(entry.id);
    }
  }

  if (!issues.isEmpty) return Result.fail(toStateError(issues));
  return Result.succeed(events.sort((x, y) => byCodeUnit(x.id, y.id)));
};

/** Decodes the parsed JSON of the events file (rule 9). Never throws. */
export const decodeEventsFile = (
  input: unknown,
): Result.Result<ReadonlyArray<EventRecord>, StateError> => {
  try {
    return decodeFile(input);
  } catch {
    // Not the output of JSON.parse (a revoked proxy, a throwing getter). The thrown value
    // may hold input text, so nothing from it is kept.
    return Result.fail(notAnObject());
  }
};
