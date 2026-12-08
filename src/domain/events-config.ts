// The events configuration, config/events.json (docs/decisions/0021, rule 2; contracts C01 and
// C16 for what an error may hold).
//
// Pure: no IO, no clock, no environment access. Whether a listing source is a configured source
// is decided by the run, which has both files; this decoder sees config/events.json alone.
//
// Written by hand like the sources decoder (docs/decisions/0001): every issue is a fixed path
// made of this file's own key names and indices and a fixed code, so no value taken from the
// input (a city, a host, an unknown key's name) can reach the error.
import { Result } from 'effect';

import type { ConfigError, ConfigIssueCode, SourceId } from './config.js';
import { isIanaZone, isRealDate } from './dates.js';
import {
  ABSENT,
  hasUnknownKey,
  isRecord,
  Issues as IssueList,
  own,
  requiredString,
  sourceIdOf,
  UNKNOWN,
} from './decoding.js';
import type { Place } from './event-signal.js';
import { cleanText, codePointCount, matchKey } from './text.js';

export interface EventsConfig {
  readonly windowDays: number; // 1 to 730
  readonly officeEnds: string | null; // 'YYYY-MM-DD'
  readonly places: ReadonlyArray<Place>;
  readonly ticketHosts: ReadonlyArray<string>;
  readonly videoHosts: ReadonlyArray<string>;
  readonly listingSources: ReadonlyArray<SourceId>;
}

type Issues = IssueList<ConfigIssueCode>;

const TOP_KEYS: ReadonlyArray<string> = [
  'window_days',
  'office_ends',
  'places',
  'ticket_hosts',
  'video_hosts',
  'listing_sources',
];
const PLACE_KEYS: ReadonlyArray<string> = ['city', 'aliases', 'venues', 'time_zone'];

const MAX_WINDOW_DAYS = 730;
const MAX_PLACES = 200;
const MAX_NAMES = 50; // aliases, and venues, of one place
const MAX_HOSTS = 100;
const MAX_TEXT = 100; // code points of a city, alias or venue after cleaning

/**
 * A host name as written in a URL's authority, lower case, without scheme, user information,
 * port or path: labels of letters, digits and inner hyphens, joined by dots.
 */
const HOST_SHAPE =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;
const MAX_HOST_LENGTH = 253;

const isHost = (text: string): boolean => text.length <= MAX_HOST_LENGTH && HOST_SHAPE.test(text);

const at =
  (path: string) =>
  (key: string): string =>
    `${path}.${key}`;

const indexed = (path: string, index: number): string => `${path}[${String(index)}]`;

/**
 * A list of `max` elements at most, each decoded by `element`, or undefined after recording its
 * issues. A value that is not an array, or a list that is too long, gets one issue at the list
 * and nothing else about it is checked. Elements are visited by index, so a hole is wrong_type.
 */
const decodeList = <A>(
  value: unknown,
  path: string,
  max: number,
  element: (raw: unknown, path: string) => A | undefined,
  issues: Issues,
): ReadonlyArray<A> | undefined => {
  if (value === ABSENT) {
    issues.add(path, 'missing');
    return undefined;
  }
  if (!Array.isArray(value)) {
    issues.add(path, 'wrong_type');
    return undefined;
  }
  const list: ReadonlyArray<unknown> = value;
  if (list.length > max) {
    issues.add(path, 'invalid_value');
    return undefined;
  }
  const out: A[] = [];
  let ok = true;
  for (let index = 0; index < list.length; index++) {
    const decoded = element(list[index], indexed(path, index));
    if (decoded === undefined) ok = false;
    else out.push(decoded);
  }
  return ok ? out : undefined;
};

/**
 * Cleaned text of 1 to 100 code points (docs/decisions/0021, rule 2): cleaned as a subject name
 * is (docs/decisions/0003), and stored cleaned. The issue never holds the value.
 */
const cleanedText =
  (issues: Issues) =>
  (raw: unknown, path: string): string | undefined => {
    if (typeof raw !== 'string') {
      issues.add(path, 'wrong_type');
      return undefined;
    }
    const cleaned = cleanText(raw);
    const length = codePointCount(cleaned);
    if (length < 1 || length > MAX_TEXT) {
      issues.add(path, 'invalid_value');
      return undefined;
    }
    return cleaned;
  };

/**
 * A text element that `accept` turns into a value, and whose value is not given twice: a later
 * repeat is duplicate_id at its own index. Hosts and source ids have one spelling each (lower
 * case), so equal values are equal texts.
 */
const uniqueText =
  <A extends string>(issues: Issues, seen: Set<string>, accept: (text: string) => A | null) =>
  (raw: unknown, path: string): A | undefined => {
    if (typeof raw !== 'string') {
      issues.add(path, 'wrong_type');
      return undefined;
    }
    const value = accept(raw);
    if (value === null) {
      issues.add(path, 'invalid_value');
      return undefined;
    }
    if (seen.has(value)) {
      issues.add(path, 'duplicate_id');
      return undefined;
    }
    seen.add(value);
    return value;
  };

const decodePlace = (
  raw: unknown,
  path: string,
  cities: Set<string>,
  issues: Issues,
): Place | undefined => {
  if (!isRecord(raw)) {
    issues.add(path, 'wrong_type');
    return undefined;
  }
  const key = at(path);
  if (hasUnknownKey(raw, PLACE_KEYS)) issues.add(key(UNKNOWN), 'unknown_key');
  const text = cleanedText(issues);

  const rawCity = own(raw, 'city');
  let city: string | undefined;
  if (rawCity === ABSENT) issues.add(key('city'), 'missing');
  else city = text(rawCity, key('city'));
  // A city is the same as another when matching would treat them alike: cleaned, then compared
  // without regard to letter case (as a source's extra terms are, docs/decisions/0014).
  if (city !== undefined) {
    const cityKey = matchKey(city);
    if (cities.has(cityKey)) {
      issues.add(key('city'), 'duplicate_id');
      city = undefined;
    } else {
      cities.add(cityKey);
    }
  }

  const aliases = decodeList(own(raw, 'aliases'), key('aliases'), MAX_NAMES, text, issues);
  const venues = decodeList(own(raw, 'venues'), key('venues'), MAX_NAMES, text, issues);

  let timeZone = requiredString(own(raw, 'time_zone'), key('time_zone'), issues);
  if (timeZone !== undefined && !isIanaZone(timeZone)) {
    issues.add(key('time_zone'), 'invalid_time_zone');
    timeZone = undefined;
  }

  if (
    city === undefined ||
    aliases === undefined ||
    venues === undefined ||
    timeZone === undefined
  ) {
    return undefined;
  }
  return { city, aliases, venues, timeZone };
};

const decodeWindowDays = (value: unknown, issues: Issues): number | undefined => {
  if (value === ABSENT) issues.add('window_days', 'missing');
  else if (typeof value !== 'number') issues.add('window_days', 'wrong_type');
  else if (!Number.isInteger(value) || value < 1 || value > MAX_WINDOW_DAYS) {
    issues.add('window_days', 'invalid_value');
  } else return value;
  return undefined;
};

/** `office_ends`: a real date or null; `ok` is false after recording one issue. */
const decodeOfficeEnds = (
  value: unknown,
  issues: Issues,
): { readonly ok: boolean; readonly value: string | null } => {
  if (value === ABSENT) issues.add('office_ends', 'missing');
  else if (value === null) return { ok: true, value: null };
  else if (typeof value !== 'string') issues.add('office_ends', 'wrong_type');
  else if (!isRealDate(value)) issues.add('office_ends', 'invalid_date');
  else return { ok: true, value };
  return { ok: false, value: null };
};

const decodeHosts = (
  input: Readonly<Record<string, unknown>>,
  key: 'ticket_hosts' | 'video_hosts',
  issues: Issues,
): ReadonlyArray<string> | undefined => {
  const seen = new Set<string>();
  const host = uniqueText(issues, seen, (text) => (isHost(text) ? text : null));
  return decodeList(own(input, key), key, MAX_HOSTS, host, issues);
};

const decodeRecord = (input: unknown): Result.Result<EventsConfig, ConfigError> => {
  if (!isRecord(input)) return Result.fail(notAnObject());
  const issues: Issues = new IssueList();
  if (hasUnknownKey(input, TOP_KEYS)) issues.add(UNKNOWN, 'unknown_key');

  const windowDays = decodeWindowDays(own(input, 'window_days'), issues);
  const officeEnds = decodeOfficeEnds(own(input, 'office_ends'), issues);

  const cities = new Set<string>();
  const places = decodeList(
    own(input, 'places'),
    'places',
    MAX_PLACES,
    (raw, path) => decodePlace(raw, path, cities, issues),
    issues,
  );

  const ticketHosts = decodeHosts(input, 'ticket_hosts', issues);
  const videoHosts = decodeHosts(input, 'video_hosts', issues);

  const sourceIds = new Set<string>();
  const listingSource = uniqueText(issues, sourceIds, sourceIdOf);
  // No count limit is set for this list: each id must be a configured source, which the run
  // checks, and the sources file bounds them.
  const listingSources = decodeList(
    own(input, 'listing_sources'),
    'listing_sources',
    Number.MAX_SAFE_INTEGER,
    listingSource,
    issues,
  );

  if (
    !issues.isEmpty ||
    windowDays === undefined ||
    !officeEnds.ok ||
    places === undefined ||
    ticketHosts === undefined ||
    videoHosts === undefined ||
    listingSources === undefined
  ) {
    return Result.fail({ _tag: 'ConfigError', issues: issues.sorted() });
  }
  return Result.succeed({
    windowDays,
    officeEnds: officeEnds.value,
    places,
    ticketHosts,
    videoHosts,
    listingSources,
  });
};

/** The error for input that is not an object, and for input that makes decoding fail. */
const notAnObject = (): ConfigError => ({
  _tag: 'ConfigError',
  issues: [{ path: '', code: 'wrong_type' }],
});

/** Decodes the parsed JSON of config/events.json. Never throws. */
export const decodeEventsConfig = (input: unknown): Result.Result<EventsConfig, ConfigError> => {
  try {
    return decodeRecord(input);
  } catch {
    // Not the output of JSON.parse (a revoked proxy, a throwing getter). The thrown value may
    // hold input text, so nothing from it is kept.
    return Result.fail(notAnObject());
  }
};
