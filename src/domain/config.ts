// Source configuration and source lifecycle (docs/decisions/0001; contracts C01, C17, C23).
//
// Pure: no IO, no clock, no environment access. The current time is always passed in.
//
// The decoder is written by hand rather than with Effect Schema. Every issue it reports is
// built here from a fixed path made of schema key names and a fixed code, so no value taken
// from the input (a URL, a pasted credential, an unknown key's name) can reach the error,
// and no library message is ever copied into it.
import { Result } from 'effect';

export type SourceStatus = 'candidate' | 'active' | 'retired';
export type AdapterType = 'json-api' | 'feed';
export type SourceAuthority =
  | 'official_office'
  | 'subject_first_party'
  | 'organizer_first_party'
  | 'wire'
  | 'major_news'
  | 'secondary'
  | 'permit';

/** A source id that came out of `decodeSourcesConfig`. No other code in `src/` may create one. */
export type SourceId = string & { readonly __brand: 'SourceId' };

export interface Source {
  readonly id: SourceId;
  readonly status: SourceStatus;
  readonly adapter: AdapterType;
  readonly url: string;
  readonly cadenceMinutes: number;
  readonly authority: SourceAuthority;
  readonly roleTitlesApply: boolean;
  readonly activeFrom?: string; // 'YYYY-MM-DD', inclusive
  readonly activeUntil?: string; // 'YYYY-MM-DD', inclusive
  readonly credentialEnv?: string; // the NAME of an environment variable
}

export interface SourcesConfig {
  readonly tickMinutes: number;
  readonly timeZone: string;
  readonly sources: ReadonlyArray<Source>;
}

export type ConfigIssueCode =
  | 'missing'
  | 'wrong_type'
  | 'unknown_key'
  | 'invalid_value'
  | 'duplicate_id'
  | 'not_http_url'
  | 'url_has_credentials'
  | 'not_env_var_name'
  | 'invalid_date'
  | 'date_range_reversed'
  | 'invalid_time_zone'
  | 'cadence_not_multiple_of_tick';

export interface ConfigIssue {
  readonly path: string; // for example 'sources[2].active_until' or 'tick_minutes'
  readonly code: ConfigIssueCode;
}

export interface ConfigError {
  readonly _tag: 'ConfigError';
  readonly issues: ReadonlyArray<ConfigIssue>; // never empty; sorted by path, then code
}

// ---------------------------------------------------------------------------------------
// Value sets and shapes
// ---------------------------------------------------------------------------------------

const STATUSES: ReadonlyArray<SourceStatus> = ['candidate', 'active', 'retired'];
const ADAPTERS: ReadonlyArray<AdapterType> = ['json-api', 'feed'];
const AUTHORITIES: ReadonlyArray<SourceAuthority> = [
  'official_office',
  'subject_first_party',
  'organizer_first_party',
  'wire',
  'major_news',
  'secondary',
  'permit',
];

const TOP_LEVEL_KEYS: ReadonlyArray<string> = ['tick_minutes', 'time_zone', 'sources'];
const SOURCE_KEYS: ReadonlyArray<string> = [
  'id',
  'status',
  'adapter',
  'url',
  'cadence_minutes',
  'authority',
  'role_titles_apply',
  'active_from',
  'active_until',
  'credential_env',
];

const UNKNOWN = '<unknown>';
const ID_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const ID_MIN = 2;
const ID_MAX = 32;
const ENV_VAR_PATTERN = /^[A-Z][A-Z0-9_]{1,63}$/;
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const MAX_TICK_MINUTES = 1440;
const MAX_CADENCE_MINUTES = 10080;

/** Words of a query parameter name that mark it as carrying a credential. */
const CREDENTIAL_WORDS: ReadonlySet<string> = new Set([
  'key',
  'apikey',
  'token',
  'secret',
  'password',
  'passwd',
  'pwd',
  'auth',
  'authorization',
  'sig',
  'signature',
  'credential',
  'credentials',
]);

// ---------------------------------------------------------------------------------------
// Issue collection
// ---------------------------------------------------------------------------------------

class Issues {
  private readonly seen = new Set<string>();
  private readonly list: ConfigIssue[] = [];

  add(path: string, code: ConfigIssueCode): void {
    const key = `${path}\u0000${code}`;
    if (this.seen.has(key)) return;
    this.seen.add(key);
    this.list.push({ path, code });
  }

  get isEmpty(): boolean {
    return this.list.length === 0;
  }

  toError(): ConfigError {
    const issues = [...this.list].sort((a, b) =>
      a.path < b.path ? -1 : a.path > b.path ? 1 : a.code < b.code ? -1 : a.code > b.code ? 1 : 0,
    );
    return { _tag: 'ConfigError', issues };
  }
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The own value of `key`, or ABSENT when the object has no such own key. */
const ABSENT = Symbol('absent');
const own = (record: Readonly<Record<string, unknown>>, key: string): unknown =>
  Object.hasOwn(record, key) ? record[key] : ABSENT;

const hasUnknownKey = (
  record: Readonly<Record<string, unknown>>,
  known: ReadonlyArray<string>,
): boolean => Object.keys(record).some((key) => !known.includes(key));

// ---------------------------------------------------------------------------------------
// Field checks. Each returns the decoded value, or undefined after recording one issue.
// ---------------------------------------------------------------------------------------

const isPositiveIntegerUpTo = (value: number, max: number): boolean =>
  Number.isInteger(value) && value >= 1 && value <= max;

const requiredNumber = (value: unknown, path: string, issues: Issues): number | undefined => {
  if (value === ABSENT) issues.add(path, 'missing');
  else if (typeof value !== 'number') issues.add(path, 'wrong_type');
  else return value;
  return undefined;
};

const requiredString = (value: unknown, path: string, issues: Issues): string | undefined => {
  if (value === ABSENT) issues.add(path, 'missing');
  else if (typeof value !== 'string') issues.add(path, 'wrong_type');
  else return value;
  return undefined;
};

/** An optional string: ABSENT stays absent (undefined, no issue); null is wrong_type. */
const optionalString = (
  value: unknown,
  path: string,
  issues: Issues,
): { readonly ok: boolean; readonly value: string | undefined } => {
  if (value === ABSENT) return { ok: true, value: undefined };
  if (typeof value !== 'string') {
    issues.add(path, 'wrong_type');
    return { ok: false, value: undefined };
  }
  return { ok: true, value };
};

const oneOf = <T extends string>(
  value: unknown,
  allowed: ReadonlyArray<T>,
  path: string,
  issues: Issues,
): T | undefined => {
  const text = requiredString(value, path, issues);
  if (text === undefined) return undefined;
  const match = allowed.find((candidate) => candidate === text);
  if (match === undefined) issues.add(path, 'invalid_value');
  return match;
};

const isTimeZone = (value: string): boolean => {
  // An IANA name, not an offset such as "+05:00", which Intl would also accept.
  if (value === '' || value.startsWith('+') || value.startsWith('-')) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    // The runtime's message is discarded: it may repeat the rejected value.
    return false;
  }
};

const isLeapYear = (year: number): boolean =>
  (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;

const daysInMonth = (year: number, month: number): number =>
  month === 2 ? (isLeapYear(year) ? 29 : 28) : [4, 6, 9, 11].includes(month) ? 30 : 31;

/** True when the value is a real calendar date written 'YYYY-MM-DD'. Also used by subject.ts. */
export const isCalendarDate = (value: string): boolean => {
  const match = DATE_PATTERN.exec(value);
  if (match === null) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  return month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(year, month);
};

// ---------------------------------------------------------------------------------------
// URL checks
// ---------------------------------------------------------------------------------------

/** Percent-decodes the valid %XX escapes of a parameter name; anything else stays as is. */
const percentDecode = (text: string): string => {
  try {
    return decodeURIComponent(text);
  } catch {
    // A malformed escape somewhere: decode each well-formed byte escape on its own.
    return text.replace(/%[0-9A-Fa-f]{2}/g, (escape) =>
      String.fromCharCode(Number.parseInt(escape.slice(1), 16)),
    );
  }
};

/**
 * The words of a decoded parameter name: split at `_`, `-`, `.`, digits, `+`, whitespace,
 * `[` and `]`, at each change from a lowercase letter to an uppercase one, and before the
 * capital that starts a lowercase word after a run of capitals (`APIKey` is `API` and `Key`).
 */
const wordsOf = (name: string): ReadonlyArray<string> =>
  name
    .split(/[_\-.0-9+\s[\]]+/)
    .flatMap((segment) =>
      segment
        .replace(/([a-z])([A-Z])/g, '$1 $2')
        .replace(/([A-Z])([A-Z][a-z])/g, '$1 $2')
        .split(' '),
    )
    .filter((word) => word !== '');

/** Strings that make a word credential-like when the word contains them (`clientsecret`). */
const CREDENTIAL_SUBSTRINGS: ReadonlyArray<string> = [
  'password',
  'passwd',
  'secret',
  'apikey',
  'accesstoken',
  'authtoken',
  'apitoken',
  'sessiontoken',
  'privatekey',
  'oauth',
  'credential',
];

/**
 * A word is credential-like when it is a credential word, or when it contains one of the
 * credential strings. The containment check stays inside the word, never across a
 * separator, so `demo_author` is accepted; a word like `secretary` is rejected on purpose.
 */
const isCredentialWord = (word: string): boolean => {
  const lower = word.toLowerCase();
  return CREDENTIAL_WORDS.has(lower) || CREDENTIAL_SUBSTRINGS.some((part) => lower.includes(part));
};

const isCredentialName = (name: string): boolean =>
  wordsOf(percentDecode(name)).some(isCredentialWord);

/** Parameter names of the raw query, as written; a parameter without `=` still has a name. */
const queryParameterNames = (url: string): ReadonlyArray<string> => {
  const beforeFragment = url.split('#', 1)[0] ?? '';
  const start = beforeFragment.indexOf('?');
  if (start === -1) return [];
  return beforeFragment
    .slice(start + 1)
    .split(/[&;]/)
    .map((parameter) => parameter.split('=', 1)[0] ?? '');
};

const HTTP_SCHEME = /^https?:\/\//i;
const NO_WHITESPACE_OR_CONTROL = /^[^\s\p{Cc}]+$/u;

const checkUrl = (value: string, path: string, issues: Issues): void => {
  const parsed =
    HTTP_SCHEME.test(value) && NO_WHITESPACE_OR_CONTROL.test(value) ? URL.parse(value) : null;
  if (parsed === null) {
    // Not an absolute http or https URL: nothing else about it is reported.
    issues.add(path, 'not_http_url');
    return;
  }
  // Any '#' starts a fragment, including an empty one at the very end.
  if (value.includes('#')) issues.add(path, 'invalid_value');
  const hasUserInfo = parsed.username !== '' || parsed.password !== '';
  if (hasUserInfo || queryParameterNames(value).some(isCredentialName)) {
    issues.add(path, 'url_has_credentials');
  }
};

// ---------------------------------------------------------------------------------------
// Decoding
// ---------------------------------------------------------------------------------------

interface DecodedTop {
  readonly tickMinutes: number | undefined;
  readonly timeZone: string | undefined;
}

const decodeTop = (input: Readonly<Record<string, unknown>>, issues: Issues): DecodedTop => {
  if (hasUnknownKey(input, TOP_LEVEL_KEYS)) issues.add(UNKNOWN, 'unknown_key');

  let tickMinutes = requiredNumber(own(input, 'tick_minutes'), 'tick_minutes', issues);
  if (tickMinutes !== undefined && !isPositiveIntegerUpTo(tickMinutes, MAX_TICK_MINUTES)) {
    issues.add('tick_minutes', 'invalid_value');
    tickMinutes = undefined;
  }

  let timeZone = requiredString(own(input, 'time_zone'), 'time_zone', issues);
  if (timeZone !== undefined && !isTimeZone(timeZone)) {
    issues.add('time_zone', 'invalid_time_zone');
    timeZone = undefined;
  }

  return { tickMinutes, timeZone };
};

const decodeSource = (
  raw: unknown,
  path: string,
  tickMinutes: number | undefined,
  seenIds: Set<string>,
  issues: Issues,
): Source | undefined => {
  if (!isRecord(raw)) {
    issues.add(path, 'wrong_type');
    return undefined;
  }
  const at = (key: string): string => `${path}.${key}`;
  // A collector of this source's own issues, so that "did this source decode" is local.
  const local = new Issues();

  if (hasUnknownKey(raw, SOURCE_KEYS)) local.add(at(UNKNOWN), 'unknown_key');

  const rawId = requiredString(own(raw, 'id'), at('id'), local);
  let id: SourceId | undefined;
  if (rawId !== undefined) {
    if (rawId.length < ID_MIN || rawId.length > ID_MAX || !ID_PATTERN.test(rawId)) {
      local.add(at('id'), 'invalid_value');
    } else if (seenIds.has(rawId)) {
      local.add(at('id'), 'duplicate_id');
    } else {
      seenIds.add(rawId);
      // The one place in src/ that makes a SourceId: the shape check above has just passed.
      id = rawId as SourceId;
    }
  }

  const status = oneOf(own(raw, 'status'), STATUSES, at('status'), local);
  const adapter = oneOf(own(raw, 'adapter'), ADAPTERS, at('adapter'), local);
  const authority = oneOf(own(raw, 'authority'), AUTHORITIES, at('authority'), local);

  const url = requiredString(own(raw, 'url'), at('url'), local);
  if (url !== undefined) checkUrl(url, at('url'), local);

  const cadence = requiredNumber(own(raw, 'cadence_minutes'), at('cadence_minutes'), local);
  if (cadence !== undefined) {
    if (!isPositiveIntegerUpTo(cadence, MAX_CADENCE_MINUTES)) {
      local.add(at('cadence_minutes'), 'invalid_value');
    } else if (tickMinutes !== undefined && cadence % tickMinutes !== 0) {
      local.add(at('cadence_minutes'), 'cadence_not_multiple_of_tick');
    }
  }

  const roleTitles = own(raw, 'role_titles_apply');
  if (roleTitles === ABSENT) local.add(at('role_titles_apply'), 'missing');
  else if (typeof roleTitles !== 'boolean') local.add(at('role_titles_apply'), 'wrong_type');

  const decodeDate = (key: string): string | undefined => {
    const { ok, value } = optionalString(own(raw, key), at(key), local);
    if (!ok || value === undefined) return undefined;
    if (!isCalendarDate(value)) {
      local.add(at(key), 'invalid_date');
      return undefined;
    }
    return value;
  };
  const activeFrom = decodeDate('active_from');
  const activeUntil = decodeDate('active_until');
  if (activeFrom !== undefined && activeUntil !== undefined && activeFrom > activeUntil) {
    local.add(at('active_from'), 'date_range_reversed');
  }

  const env = optionalString(own(raw, 'credential_env'), at('credential_env'), local);
  if (env.value !== undefined && !ENV_VAR_PATTERN.test(env.value)) {
    local.add(at('credential_env'), 'not_env_var_name');
  }

  for (const issue of local.toError().issues) issues.add(issue.path, issue.code);
  if (
    !local.isEmpty ||
    id === undefined ||
    status === undefined ||
    adapter === undefined ||
    authority === undefined ||
    url === undefined ||
    cadence === undefined ||
    typeof roleTitles !== 'boolean'
  ) {
    return undefined;
  }
  return {
    id,
    status,
    adapter,
    url,
    cadenceMinutes: cadence,
    authority,
    roleTitlesApply: roleTitles,
    ...(activeFrom === undefined ? {} : { activeFrom }),
    ...(activeUntil === undefined ? {} : { activeUntil }),
    ...(env.value === undefined ? {} : { credentialEnv: env.value }),
  };
};

/** The error for input that is not an object, and for input that makes decoding fail. */
const notAnObject = (): ConfigError => ({
  _tag: 'ConfigError',
  issues: [{ path: '', code: 'wrong_type' }],
});

/** Decodes the parsed JSON of a sources file. Never throws. */
export const decodeSourcesConfig = (input: unknown): Result.Result<SourcesConfig, ConfigError> => {
  try {
    return decodeRecord(input);
  } catch {
    // Not the output of JSON.parse (a revoked proxy, a throwing getter). The thrown value
    // may hold input text, so nothing from it is kept.
    return Result.fail(notAnObject());
  }
};

const decodeRecord = (input: unknown): Result.Result<SourcesConfig, ConfigError> => {
  const issues = new Issues();
  if (!isRecord(input)) return Result.fail(notAnObject());

  const { tickMinutes, timeZone } = decodeTop(input, issues);

  const rawSources = own(input, 'sources');
  const sources: Source[] = [];
  if (rawSources === ABSENT) {
    issues.add('sources', 'missing');
  } else if (!Array.isArray(rawSources)) {
    issues.add('sources', 'wrong_type');
  } else {
    const list: ReadonlyArray<unknown> = rawSources;
    const seenIds = new Set<string>();
    list.forEach((raw, index) => {
      const source = decodeSource(raw, `sources[${index}]`, tickMinutes, seenIds, issues);
      if (source !== undefined) sources.push(source);
    });
  }

  if (!issues.isEmpty || tickMinutes === undefined || timeZone === undefined) {
    return Result.fail(issues.toError());
  }
  return Result.succeed({ tickMinutes, timeZone, sources });
};

// ---------------------------------------------------------------------------------------
// Lifecycle (C17)
// ---------------------------------------------------------------------------------------

const dateFormatters = new Map<string, Intl.DateTimeFormat>();

const formatterFor = (timeZone: string): Intl.DateTimeFormat => {
  const cached = dateFormatters.get(timeZone);
  if (cached !== undefined) return cached;
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    calendar: 'iso8601',
    numberingSystem: 'latn',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  dateFormatters.set(timeZone, formatter);
  return formatter;
};

/** The calendar date of the instant in the zone, as 'YYYY-MM-DD'; undefined if unknown. */
const localDate = (nowMillis: number, timeZone: string): string | undefined => {
  if (!Number.isFinite(nowMillis)) return undefined;
  try {
    const parts = formatterFor(timeZone).formatToParts(nowMillis);
    const part = (type: Intl.DateTimeFormatPartTypes): string =>
      parts.find((p) => p.type === type)?.value ?? '';
    const year = part('year').padStart(4, '0');
    const date = `${year}-${part('month')}-${part('day')}`;
    return DATE_PATTERN.test(date) ? date : undefined;
  } catch {
    // An unusable zone or instant: the date is unknown.
    return undefined;
  }
};

/** True when the source may be fetched at this instant: active, and inside its dates. */
export const isFetchable = (source: Source, config: SourcesConfig, nowMillis: number): boolean => {
  if (source.status !== 'active') return false;
  // The date comes first: an unknown date is not inside any range, not even an open one.
  const today = localDate(nowMillis, config.timeZone);
  if (today === undefined) return false;
  const { activeFrom, activeUntil } = source;
  // A hand-built source may carry a date that decoding would reject; it is never fetched.
  if (activeFrom !== undefined && !isCalendarDate(activeFrom)) return false;
  if (activeUntil !== undefined && !isCalendarDate(activeUntil)) return false;
  // Both sides are real 'YYYY-MM-DD' dates here, so string order is calendar order.
  if (activeFrom !== undefined && today < activeFrom) return false;
  if (activeUntil !== undefined && today > activeUntil) return false;
  return true;
};

/** True when the source's cadence falls on the tick that contains this instant. */
export const isDue = (source: Source, config: SourcesConfig, nowMillis: number): boolean => {
  const tick = Math.floor(nowMillis / (config.tickMinutes * 60_000));
  const every = source.cadenceMinutes / config.tickMinutes;
  return tick % every === 0;
};

/** The sources to fetch on this tick: fetchable and due, in configuration order. */
export const selectSources = (config: SourcesConfig, nowMillis: number): ReadonlyArray<Source> =>
  config.sources.filter(
    (source) => isFetchable(source, config, nowMillis) && isDue(source, config, nowMillis),
  );
