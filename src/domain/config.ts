// Source configuration and source lifecycle (docs/decisions/0001, with when a source is due
// from 0009, the page object from 0011, the render object from 0013, the extra terms from 0014,
// and the credential parameter and entry address template from 0015; contracts C01, C03, C17,
// C18, C22, C23).
//
// Pure: no IO, no clock, no environment access. The current time is always passed in.
//
// The decoder is written by hand rather than with Effect Schema. Every issue it reports is
// built here from a fixed path made of schema key names and a fixed code, so no value taken
// from the input (a URL, a pasted credential, an unknown key's name) can reach the error,
// and no library message is ever copied into it.
import { Result } from 'effect';

import { isRealDate, localDate } from './dates.js';
import {
  ABSENT,
  AUTHORITIES,
  hasUnknownKey,
  isRecord,
  Issues as IssueList,
  oneOf,
  own,
  parseHttpUrl,
  requiredString,
  sourceIdOf,
  UNKNOWN,
} from './decoding.js';
import { decodeLabel, matchKey } from './text.js';

export type SourceStatus = 'candidate' | 'active' | 'retired';
export type AdapterType = 'json-api' | 'feed' | 'page' | 'rendered-page';
export type SourceAuthority =
  | 'official_office'
  | 'subject_first_party'
  | 'organizer_first_party'
  | 'wire'
  | 'major_news'
  | 'secondary'
  | 'permit';

/**
 * A source id that came out of a decoder: `decodeSourcesConfig`, or the stored-state decoders
 * of records.ts and health.ts. All make one only through `sourceIdOf` (decoding.ts), after
 * the shape check. No other code in `src/` may create one.
 */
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
  /**
   * The NAME of an environment variable (docs/decisions/0015): only on a json-api source, and
   * only together with `credentialParam`. The value is never held here.
   */
  readonly credentialEnv?: string;
  /** The query parameter the value is sent in (docs/decisions/0015). Private configuration. */
  readonly credentialParam?: string;
  readonly json?: JsonMapping; // present exactly when the adapter is 'json-api'
  readonly page?: PageMapping; // present exactly when the adapter is 'page' or 'rendered-page'
  readonly render?: RenderMapping; // present exactly when the adapter is 'rendered-page'
  /**
   * Extra terms that keep an entry as a lead (docs/decisions/0014): 1 to 20 cleaned terms in
   * file order, only on a source whose authority is 'permit'. Private configuration: never
   * logged, never stored.
   */
  readonly alsoMatch?: ReadonlyArray<string>;
  /**
   * The age limit of the source's entries, in days of 24 hours, from 1 to 3650
   * (docs/decisions/0016): an entry published longer ago than this before the run's start is
   * dropped unsaved. Any adapter and any authority. Never logged.
   */
  readonly maxAgeDays?: number;
}

/**
 * Where a `json-api` source keeps its items and their fields (docs/decisions/0008). Each is a
 * path: property names joined by dots, followed through own properties of plain objects only.
 * `items` may be empty, meaning the document itself; the other paths name at least one field.
 */
export interface JsonMapping {
  readonly items: string;
  readonly key: string;
  readonly url?: string;
  readonly title: string;
  readonly text?: string;
  readonly publishedAt?: string;
  readonly publishedAtIsUtc: boolean;
  /**
   * The path to the address of the next page (docs/decisions/0010). Present together with
   * `maxPages` or not at all; only on a source whose address is https.
   */
  readonly next?: string;
  /** The most pages requested in one run, from 2 to 100 (docs/decisions/0010). */
  readonly maxPages?: number;
  /**
   * An entry's address built from its key (docs/decisions/0015, rule 6): an https address that
   * holds `{key}` exactly once, in its path or query. Never together with `url`.
   */
  readonly urlTemplate?: string;
}

/**
 * Which elements of a `page` source's page are its entries (docs/decisions/0011). Each is a CSS
 * selector as written in configuration; decoding checks only its length and characters, and
 * the page adapter finds out whether it can be parsed.
 */
export interface PageMapping {
  readonly container: string;
  readonly item: string;
  readonly title?: string;
  readonly link?: string;
}

/**
 * How a `rendered-page` source's page is finished before it is read (docs/decisions/0013): a
 * CSS selector that must appear first, checked like the selectors of PageMapping.
 */
export interface RenderMapping {
  readonly waitFor: string;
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
/** Every adapter type, in a fixed order. */
export const ADAPTER_TYPES: ReadonlyArray<AdapterType> = [
  'json-api',
  'feed',
  'page',
  'rendered-page',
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
  'credential_param',
  'json',
  'page',
  'render',
  'also_match',
  'max_age_days',
];
const JSON_KEYS: ReadonlyArray<string> = [
  'items',
  'key',
  'url',
  'title',
  'text',
  'published_at',
  'published_at_is_utc',
  'next',
  'max_pages',
  'url_template',
];

const PAGE_KEYS: ReadonlyArray<string> = ['container', 'item', 'title', 'link'];

const RENDER_KEYS: ReadonlyArray<string> = ['wait_for'];

/** The number of extra terms a source may have (docs/decisions/0014). */
const MIN_TERMS = 1;
const MAX_TERMS = 20;

/** The page limit of a paged json-api source (docs/decisions/0010). */
const MIN_MAX_PAGES = 2;
const MAX_MAX_PAGES = 100;

/** One name of a JSON path; names that lead to a prototype are refused separately. */
const PATH_NAME_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_PATH_NAMES = 8;
const PROTOTYPE_NAMES: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

const ENV_VAR_PATTERN = /^[A-Z][A-Z0-9_]{1,63}$/;
/** A query parameter name for a credential (docs/decisions/0015, rule 2): 1 to 32 characters. */
const CREDENTIAL_PARAM_PATTERN = /^[A-Za-z][A-Za-z0-9_-]{0,31}$/;
/** The placeholder a `url_template` holds exactly once (docs/decisions/0015, rule 6). */
const KEY_PLACEHOLDER = '{key}';
const MAX_TICK_MINUTES = 1440;
const MAX_CADENCE_MINUTES = 10080;
/** The longest age limit of a source's entries, in days (docs/decisions/0016, rule 1). */
export const MAX_AGE_DAYS_LIMIT = 3650;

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

type Issues = IssueList<ConfigIssueCode>;

const toConfigError = (issues: Issues): ConfigError => ({
  _tag: 'ConfigError',
  issues: issues.sorted(),
});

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

const checkUrl = (value: string, path: string, issues: Issues): void => {
  const parsed = parseHttpUrl(value);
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

/**
 * True when the address already carries a query parameter of this name, compared after
 * percent-decoding the names as written and without regard to letter case (docs/decisions/0015,
 * rule 2 and "Added after the review"). The parameter is ASCII, so only ASCII letters can match.
 */
const carriesParameter = (url: string, param: string): boolean => {
  const wanted = param.toLowerCase();
  return queryParameterNames(url).some((name) => percentDecode(name).toLowerCase() === wanted);
};

/** A scheme and the slashes after it; the authority, if any, starts where this ends. */
const SCHEME_AND_SLASHES = /^[A-Za-z][A-Za-z0-9+.-]*:[/\\]*/;

/**
 * The authority of an address as written: after the scheme and its slashes, up to the first
 * `/`, `\`, `?` or `#`, where the URL parser ends it for http and https.
 */
const writtenAuthority = (text: string): string => {
  const rest = text.replace(SCHEME_AND_SLASHES, '');
  const end = rest.search(/[/\\?#]/);
  return end === -1 ? rest : rest.slice(0, end);
};

/**
 * True when the text may be a `url_template` (docs/decisions/0015, rule 6 and "Settled"): an
 * https address with `{key}` exactly once, no fragment, no user information (not even an empty
 * one), and no brace in its authority, so the key goes in the path or the query and can never
 * change the host.
 */
const isUrlTemplate = (text: string): boolean => {
  if (text.split(KEY_PLACEHOLDER).length !== 2) return false;
  if (text.includes('#')) return false;
  const parsed = parseHttpUrl(text);
  if (parsed === null || parsed.protocol !== 'https:') return false;
  if (parsed.username !== '' || parsed.password !== '') return false;
  const authority = writtenAuthority(text);
  return !authority.includes('@') && !authority.includes('{') && !authority.includes('}');
};

// ---------------------------------------------------------------------------------------
// JSON mapping (docs/decisions/0008, with paging from 0010)
// ---------------------------------------------------------------------------------------

/** A dot-joined path of 1 to 8 names, none of which can reach a prototype; '' when allowed. */
const isJsonPath = (path: string, emptyAllowed: boolean): boolean => {
  if (path === '') return emptyAllowed;
  const names = path.split('.');
  return (
    names.length <= MAX_PATH_NAMES &&
    names.every((name) => PATH_NAME_PATTERN.test(name) && !PROTOTYPE_NAMES.has(name))
  );
};

/** A path field of the json object; undefined when absent or after recording one issue. */
const decodeJsonPath = (
  raw: Readonly<Record<string, unknown>>,
  key: string,
  path: string,
  options: { readonly required: boolean; readonly emptyAllowed: boolean },
  issues: Issues,
): string | undefined => {
  const value = own(raw, key);
  const text = options.required
    ? requiredString(value, path, issues)
    : optionalString(value, path, issues).value;
  if (text === undefined) return undefined;
  if (!isJsonPath(text, options.emptyAllowed)) {
    issues.add(path, 'invalid_value');
    return undefined;
  }
  return text;
};

interface Paging {
  readonly ok: boolean;
  readonly next: string | undefined;
  readonly maxPages: number | undefined;
}

/**
 * `next` and `max_pages` (docs/decisions/0010): both or neither, `next` a path that is never
 * empty, `max_pages` an integer from 2 to 100, and `next` only on a source whose address is
 * https. `sourceIsHttp` is true only when the address decoded as a plain http address, so an
 * address that is already refused adds no second issue here. A source that names a credential
 * has no `next` either (docs/decisions/0015, rule 2): `keyed` is true when it names either key.
 */
const decodePaging = (
  raw: Readonly<Record<string, unknown>>,
  at: (key: string) => string,
  sourceIsHttp: boolean,
  keyed: boolean,
  issues: Issues,
): Paging => {
  const rawNext = own(raw, 'next');
  const rawMaxPages = own(raw, 'max_pages');
  let ok = true;

  const next = decodeJsonPath(
    raw,
    'next',
    at('next'),
    { required: false, emptyAllowed: false },
    issues,
  );
  if (rawNext !== ABSENT && next === undefined) ok = false;

  let maxPages: number | undefined;
  if (rawMaxPages !== ABSENT) {
    if (typeof rawMaxPages !== 'number') {
      issues.add(at('max_pages'), 'wrong_type');
      ok = false;
    } else if (
      !Number.isInteger(rawMaxPages) ||
      rawMaxPages < MIN_MAX_PAGES ||
      rawMaxPages > MAX_MAX_PAGES
    ) {
      issues.add(at('max_pages'), 'invalid_value');
      ok = false;
    } else {
      maxPages = rawMaxPages;
    }
  }

  // One of the pair without the other: the absent one is missing.
  if (rawNext !== ABSENT && rawMaxPages === ABSENT) {
    issues.add(at('max_pages'), 'missing');
    ok = false;
  }
  if (rawMaxPages !== ABSENT && rawNext === ABSENT) {
    issues.add(at('next'), 'missing');
    ok = false;
  }

  // A next address is followed only on the source's own https host (docs/decisions/0010), and
  // never for a keyed source (docs/decisions/0015, rule 2).
  if (next !== undefined && (sourceIsHttp || keyed)) {
    issues.add(at('next'), 'invalid_value');
    ok = false;
  }

  return ok ? { ok, next, maxPages } : { ok, next: undefined, maxPages: undefined };
};

/** The json object of a json-api source, or undefined after recording its issues. */
const decodeJsonMapping = (
  raw: unknown,
  path: string,
  sourceIsHttp: boolean,
  keyed: boolean,
  issues: Issues,
): JsonMapping | undefined => {
  if (!isRecord(raw)) {
    issues.add(path, 'wrong_type');
    return undefined;
  }
  const at = (key: string): string => `${path}.${key}`;
  if (hasUnknownKey(raw, JSON_KEYS)) issues.add(at(UNKNOWN), 'unknown_key');

  const required = { required: true, emptyAllowed: false };
  const optional = { required: false, emptyAllowed: false };
  const items = decodeJsonPath(
    raw,
    'items',
    at('items'),
    { ...required, emptyAllowed: true },
    issues,
  );
  const key = decodeJsonPath(raw, 'key', at('key'), required, issues);
  const url = decodeJsonPath(raw, 'url', at('url'), optional, issues);
  const title = decodeJsonPath(raw, 'title', at('title'), required, issues);
  const text = decodeJsonPath(raw, 'text', at('text'), optional, issues);
  const publishedAt = decodeJsonPath(raw, 'published_at', at('published_at'), optional, issues);

  const isUtc = own(raw, 'published_at_is_utc');
  let publishedAtIsUtc: boolean | undefined = false;
  if (isUtc !== ABSENT) {
    if (typeof isUtc === 'boolean') publishedAtIsUtc = isUtc;
    else {
      issues.add(at('published_at_is_utc'), 'wrong_type');
      publishedAtIsUtc = undefined;
    }
  }

  const paging = decodePaging(raw, at, sourceIsHttp, keyed, issues);

  // An entry's address built from its key (docs/decisions/0015, rule 6), never beside `url`.
  // Every refusal is invalid_value at url_template, and none repeats the template.
  const rawTemplate = own(raw, 'url_template');
  const template = optionalString(rawTemplate, at('url_template'), issues);
  let urlTemplate: string | undefined;
  if (template.value !== undefined) {
    if (!isUrlTemplate(template.value) || own(raw, 'url') !== ABSENT) {
      issues.add(at('url_template'), 'invalid_value');
    } else if (queryParameterNames(template.value).some(isCredentialName)) {
      // The same rule as for a source's address (checkUrl): a built address is stored, so it
      // must not name a credential. `{key}` is a value here, never a name.
      issues.add(at('url_template'), 'url_has_credentials');
    } else {
      urlTemplate = template.value;
    }
  }

  if (
    items === undefined ||
    key === undefined ||
    title === undefined ||
    publishedAtIsUtc === undefined ||
    !paging.ok ||
    !template.ok ||
    (rawTemplate !== ABSENT && urlTemplate === undefined)
  ) {
    return undefined;
  }
  return {
    items,
    key,
    ...(url === undefined ? {} : { url }),
    title,
    ...(text === undefined ? {} : { text }),
    ...(publishedAt === undefined ? {} : { publishedAt }),
    publishedAtIsUtc,
    ...(paging.next === undefined ? {} : { next: paging.next }),
    ...(paging.maxPages === undefined ? {} : { maxPages: paging.maxPages }),
    ...(urlTemplate === undefined ? {} : { urlTemplate }),
  };
};

// ---------------------------------------------------------------------------------------
// Page mapping (docs/decisions/0011)
// ---------------------------------------------------------------------------------------

/** The longest selector accepted, in characters (code points). */
const MAX_SELECTOR_LENGTH = 200;

/** A control character (general category Cc): U+0000 to U+001F and U+007F to U+009F. */
const CONTROL_CHARACTER = /\p{Cc}/u;

/** True when the text has 1 to 200 code points. Never walks past the 201st. */
const hasSelectorLength = (text: string): boolean => {
  if (text === '') return false;
  // Every code point is one or two UTF-16 units, so these bounds are decided without a count.
  if (text.length <= MAX_SELECTOR_LENGTH) return true;
  if (text.length > 2 * MAX_SELECTOR_LENGTH) return false;
  let count = 0;
  for (const _ of text) {
    count += 1;
    if (count > MAX_SELECTOR_LENGTH) return false;
  }
  return true;
};

/**
 * A selector field of the page object; undefined when absent or after recording one issue.
 * The selector is not parsed here: a selector that cannot be parsed is found when the page
 * is read, and makes that page Malformed.
 */
const decodeSelector = (
  raw: Readonly<Record<string, unknown>>,
  key: string,
  path: string,
  required: boolean,
  issues: Issues,
): string | undefined => {
  const value = own(raw, key);
  const text = required
    ? requiredString(value, path, issues)
    : optionalString(value, path, issues).value;
  if (text === undefined) return undefined;
  if (!hasSelectorLength(text) || CONTROL_CHARACTER.test(text)) {
    issues.add(path, 'invalid_value');
    return undefined;
  }
  return text;
};

/** The page object of a page source, or undefined after recording its issues. */
const decodePageMapping = (raw: unknown, path: string, issues: Issues): PageMapping | undefined => {
  if (!isRecord(raw)) {
    issues.add(path, 'wrong_type');
    return undefined;
  }
  const at = (key: string): string => `${path}.${key}`;
  if (hasUnknownKey(raw, PAGE_KEYS)) issues.add(at(UNKNOWN), 'unknown_key');

  const container = decodeSelector(raw, 'container', at('container'), true, issues);
  const item = decodeSelector(raw, 'item', at('item'), true, issues);
  const title = decodeSelector(raw, 'title', at('title'), false, issues);
  const link = decodeSelector(raw, 'link', at('link'), false, issues);
  // Any other issue recorded here (a refused optional selector, an unknown key) refuses the
  // whole source in decodeSource, as for the json object.
  if (container === undefined || item === undefined) return undefined;
  return {
    container,
    item,
    ...(title === undefined ? {} : { title }),
    ...(link === undefined ? {} : { link }),
  };
};

// ---------------------------------------------------------------------------------------
// Render mapping (docs/decisions/0013)
// ---------------------------------------------------------------------------------------

/** The render object of a rendered-page source, or undefined after recording its issues. */
const decodeRenderMapping = (
  raw: unknown,
  path: string,
  issues: Issues,
): RenderMapping | undefined => {
  if (!isRecord(raw)) {
    issues.add(path, 'wrong_type');
    return undefined;
  }
  const at = (key: string): string => `${path}.${key}`;
  if (hasUnknownKey(raw, RENDER_KEYS)) issues.add(at(UNKNOWN), 'unknown_key');
  // The same limits as the selectors of the page object (docs/decisions/0011).
  const waitFor = decodeSelector(raw, 'wait_for', at('wait_for'), true, issues);
  if (waitFor === undefined) return undefined;
  return { waitFor };
};

// ---------------------------------------------------------------------------------------
// Extra terms (docs/decisions/0014)
// ---------------------------------------------------------------------------------------

/**
 * The `also_match` list of a source whose authority allows it, or undefined after recording
 * its issues. A list that is not an array, or whose count is out of range, gets one issue at
 * the list. Each term is decoded as a subject name is (decodeLabel, docs/decisions/0003), with
 * its issue at its own index; a term equal to an earlier one after cleaning and letter-case
 * folding (the equality matching uses) is invalid_value at the later term. No issue holds a term.
 */
const decodeAlsoMatch = (
  raw: unknown,
  path: string,
  issues: Issues,
): ReadonlyArray<string> | undefined => {
  if (!Array.isArray(raw)) {
    issues.add(path, 'wrong_type');
    return undefined;
  }
  const list: ReadonlyArray<unknown> = raw;
  if (list.length < MIN_TERMS || list.length > MAX_TERMS) {
    // An out-of-range count is the only issue reported for the list.
    issues.add(path, 'invalid_value');
    return undefined;
  }
  const terms: string[] = [];
  const seen = new Set<string>();
  let ok = true;
  // An indexed loop, not forEach, so that a hole is visited: it reads as undefined, which is
  // wrong_type at its own path, as for a subject name.
  for (let index = 0; index < list.length; index++) {
    const at = `${path}[${String(index)}]`;
    const term = decodeLabel(list[index], at, issues);
    if (term === undefined) {
      ok = false;
      continue;
    }
    const key = matchKey(term);
    if (seen.has(key)) {
      issues.add(at, 'invalid_value');
      ok = false;
      continue;
    }
    seen.add(key);
    terms.push(term);
  }
  return ok ? terms : undefined;
};

// ---------------------------------------------------------------------------------------
// Credential names (docs/decisions/0015, rule 2)
// ---------------------------------------------------------------------------------------

interface CredentialNames {
  /** True when the source names either key, whether or not it decoded. */
  readonly keyed: boolean;
  /** Both names, or neither: set only when both decoded and nothing about them was refused. */
  readonly env: string | undefined;
  readonly param: string | undefined;
}

/**
 * `credential_env` and `credential_param`: allowed only on a json-api source, and only together.
 * On a source of another adapter each one present is invalid_value at its own key, and nothing
 * else about it is checked. Otherwise each is checked for its shape, one without the other makes
 * the absent one missing, the source's address must be https, and it must not already carry a
 * parameter of that name. With an adapter that did not decode, the keys are checked as for a
 * json-api source. Every issue is a fixed path and code: no name, value or address is repeated.
 */
const decodeCredential = (
  raw: Readonly<Record<string, unknown>>,
  at: (key: string) => string,
  adapter: AdapterType | undefined,
  url: string | undefined,
  urlIsHttp: boolean,
  issues: Issues,
): CredentialNames => {
  const rawEnv = own(raw, 'credential_env');
  const rawParam = own(raw, 'credential_param');
  const keyed = rawEnv !== ABSENT || rawParam !== ABSENT;
  const none: CredentialNames = { keyed, env: undefined, param: undefined };
  if (!keyed) return none;

  if (adapter !== undefined && adapter !== 'json-api') {
    if (rawEnv !== ABSENT) issues.add(at('credential_env'), 'invalid_value');
    if (rawParam !== ABSENT) issues.add(at('credential_param'), 'invalid_value');
    return none;
  }

  let ok = true;
  const env = optionalString(rawEnv, at('credential_env'), issues);
  if (!env.ok) ok = false;
  else if (env.value !== undefined && !ENV_VAR_PATTERN.test(env.value)) {
    issues.add(at('credential_env'), 'not_env_var_name');
    ok = false;
  }

  const param = optionalString(rawParam, at('credential_param'), issues);
  if (!param.ok) ok = false;
  else if (param.value !== undefined) {
    if (!CREDENTIAL_PARAM_PATTERN.test(param.value)) {
      issues.add(at('credential_param'), 'invalid_value');
      ok = false;
    } else if (url !== undefined && carriesParameter(url, param.value)) {
      // The address already names the parameter: the request would carry it twice.
      issues.add(at('credential_param'), 'invalid_value');
      ok = false;
    }
  }

  if (rawEnv !== ABSENT && rawParam === ABSENT) {
    issues.add(at('credential_param'), 'missing');
    ok = false;
  }
  if (rawParam !== ABSENT && rawEnv === ABSENT) {
    issues.add(at('credential_env'), 'missing');
    ok = false;
  }

  // The value travels only over https.
  if (urlIsHttp) {
    issues.add(at('url'), 'invalid_value');
    ok = false;
  }

  if (!ok || env.value === undefined || param.value === undefined) return none;
  return { keyed, env: env.value, param: param.value };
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
  const local: Issues = new IssueList();

  if (hasUnknownKey(raw, SOURCE_KEYS)) local.add(at(UNKNOWN), 'unknown_key');

  const rawId = requiredString(own(raw, 'id'), at('id'), local);
  let id: SourceId | undefined;
  if (rawId !== undefined) {
    const shaped = sourceIdOf(rawId);
    if (shaped === null) {
      local.add(at('id'), 'invalid_value');
    } else if (seenIds.has(shaped)) {
      local.add(at('id'), 'duplicate_id');
    } else {
      seenIds.add(shaped);
      id = shaped;
    }
  }

  const status = oneOf(own(raw, 'status'), STATUSES, at('status'), local);
  const adapter = oneOf(own(raw, 'adapter'), ADAPTER_TYPES, at('adapter'), local);
  const authority = oneOf(own(raw, 'authority'), AUTHORITIES, at('authority'), local);

  const url = requiredString(own(raw, 'url'), at('url'), local);
  if (url !== undefined) checkUrl(url, at('url'), local);
  // A plain http address: a paged json object may not follow next addresses from it (0010).
  const urlIsHttp = url !== undefined && parseHttpUrl(url)?.protocol === 'http:';
  // A rendered page is opened only over https (docs/decisions/0013, rule 1).
  if (urlIsHttp && adapter === 'rendered-page') local.add(at('url'), 'invalid_value');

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
    if (!isRealDate(value)) {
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

  const credential = decodeCredential(raw, at, adapter, url, urlIsHttp, local);

  // A json-api source carries its mapping and other sources do not. With an adapter that
  // did not decode, a json object that is present is still checked; an absent one is not.
  const rawJson = own(raw, 'json');
  let json: JsonMapping | undefined;
  if (rawJson === ABSENT) {
    if (adapter === 'json-api') local.add(at('json'), 'missing');
  } else if (adapter === 'feed' || adapter === 'page' || adapter === 'rendered-page') {
    local.add(at('json'), 'invalid_value');
  } else {
    json = decodeJsonMapping(rawJson, at('json'), urlIsHttp, credential.keyed, local);
  }

  // Likewise a page source carries its page object (docs/decisions/0011), as does a
  // rendered-page source (docs/decisions/0013), and no other does.
  const rawPage = own(raw, 'page');
  let page: PageMapping | undefined;
  if (rawPage === ABSENT) {
    if (adapter === 'page' || adapter === 'rendered-page') local.add(at('page'), 'missing');
  } else if (adapter === 'feed' || adapter === 'json-api') {
    local.add(at('page'), 'invalid_value');
  } else {
    page = decodePageMapping(rawPage, at('page'), local);
  }

  // A rendered-page source carries its render object (docs/decisions/0013) and no other does.
  const rawRender = own(raw, 'render');
  let render: RenderMapping | undefined;
  if (rawRender === ABSENT) {
    if (adapter === 'rendered-page') local.add(at('render'), 'missing');
  } else if (adapter === 'feed' || adapter === 'json-api' || adapter === 'page') {
    local.add(at('render'), 'invalid_value');
  } else {
    render = decodeRenderMapping(rawRender, at('render'), local);
  }

  // Extra terms are accepted only on a lead source (docs/decisions/0014, rule 1). With an
  // authority that did not decode, a list that is present is still checked.
  const rawAlsoMatch = own(raw, 'also_match');
  let alsoMatch: ReadonlyArray<string> | undefined;
  if (rawAlsoMatch !== ABSENT) {
    if (authority !== undefined && authority !== 'permit') {
      local.add(at('also_match'), 'invalid_value');
    } else {
      alsoMatch = decodeAlsoMatch(rawAlsoMatch, at('also_match'), local);
    }
  }

  // An age limit for the source's entries (docs/decisions/0016, rule 1): optional, on any
  // adapter and authority, a whole number of days from 1 to 3650.
  const rawMaxAge = own(raw, 'max_age_days');
  let maxAgeDays: number | undefined;
  if (rawMaxAge !== ABSENT) {
    if (typeof rawMaxAge !== 'number') local.add(at('max_age_days'), 'wrong_type');
    else if (!isPositiveIntegerUpTo(rawMaxAge, MAX_AGE_DAYS_LIMIT)) {
      local.add(at('max_age_days'), 'invalid_value');
    } else maxAgeDays = rawMaxAge;
  }

  for (const issue of local.sorted()) issues.add(issue.path, issue.code);
  if (
    !local.isEmpty ||
    id === undefined ||
    status === undefined ||
    adapter === undefined ||
    authority === undefined ||
    url === undefined ||
    cadence === undefined ||
    typeof roleTitles !== 'boolean' ||
    (adapter === 'json-api' && json === undefined) ||
    (adapter === 'page' && page === undefined) ||
    (adapter === 'rendered-page' && (page === undefined || render === undefined))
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
    ...(credential.env === undefined ? {} : { credentialEnv: credential.env }),
    ...(credential.param === undefined ? {} : { credentialParam: credential.param }),
    ...(json === undefined ? {} : { json }),
    ...(page === undefined ? {} : { page }),
    ...(render === undefined ? {} : { render }),
    ...(alsoMatch === undefined ? {} : { alsoMatch }),
    ...(maxAgeDays === undefined ? {} : { maxAgeDays }),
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
  const issues: Issues = new IssueList();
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
    return Result.fail(toConfigError(issues));
  }
  return Result.succeed({ tickMinutes, timeZone, sources });
};

// ---------------------------------------------------------------------------------------
// Lifecycle (C17)
// ---------------------------------------------------------------------------------------

/** True when the source may be fetched at this instant: active, and inside its dates. */
export const isFetchable = (source: Source, config: SourcesConfig, nowMillis: number): boolean => {
  if (source.status !== 'active') return false;
  // The date comes first: an unknown date is not inside any range, not even an open one.
  const today = localDate(nowMillis, config.timeZone);
  if (today === null) return false;
  const { activeFrom, activeUntil } = source;
  // A hand-built source may carry a date that decoding would reject; it is never fetched.
  if (activeFrom !== undefined && !isRealDate(activeFrom)) return false;
  if (activeUntil !== undefined && !isRealDate(activeUntil)) return false;
  // Both sides are real 'YYYY-MM-DD' dates here, so string order is calendar order.
  if (activeFrom !== undefined && today < activeFrom) return false;
  if (activeUntil !== undefined && today > activeUntil) return false;
  return true;
};

const MINUTE_MILLIS = 60_000;

/** The start, in epoch milliseconds, of the tick that contains this instant. */
export const tickStart = (config: SourcesConfig, nowMillis: number): number => {
  const length = config.tickMinutes * MINUTE_MILLIS;
  return Math.floor(nowMillis / length) * length;
};

/**
 * True when the instant is in a later slot of the source's cadence than `checkedMillis`
 * (docs/decisions/0009). Slots are as long as the cadence and counted from the Unix epoch.
 * Never checked is due; a check later than now is not trusted, so it is due too. A cadence
 * that is not a positive finite number is never due. Status and dates play no part.
 */
export const isDue = (source: Source, nowMillis: number, checkedMillis: number | null): boolean => {
  const length = source.cadenceMinutes * MINUTE_MILLIS;
  if (!Number.isFinite(length) || length <= 0) return false;
  if (checkedMillis === null || checkedMillis > nowMillis) return true;
  return Math.floor(nowMillis / length) > Math.floor(checkedMillis / length);
};

/** The sources to fetch in this run: fetchable and due, in configuration order. */
export const selectSources = (
  config: SourcesConfig,
  nowMillis: number,
  checked: ReadonlyMap<SourceId, number>,
): ReadonlyArray<Source> =>
  config.sources.filter(
    (source) =>
      isFetchable(source, config, nowMillis) &&
      isDue(source, nowMillis, checked.get(source.id) ?? null),
  );
