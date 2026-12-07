// Shared checks for the source-configuration tests (docs/decisions/0001).
// They read only the public interface of src/domain/config.ts.
import { expect } from '@effect/vitest';
import { Result } from 'effect';

import {
  decodeSourcesConfig,
  type ConfigError,
  type ConfigIssueCode,
  type SourceId,
  type SourcesConfig,
} from '../../src/domain/config.js';

/**
 * Brands a plain string as a SourceId. Only the decoder produces one in production code;
 * tests use this helper to build a Source by hand.
 */
export const asSourceId = (value: string): SourceId => value as SourceId;

export const TOP_LEVEL_KEYS: ReadonlyArray<string> = ['tick_minutes', 'time_zone', 'sources'];

export const SOURCE_KEYS: ReadonlyArray<string> = [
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
  // 'credential_param' since docs/decisions/0015.
  'credential_param',
  'json',
  'page',
  // 'render' since docs/decisions/0013.
  'render',
  // 'also_match' since docs/decisions/0014.
  'also_match',
  // 'max_age_days' since docs/decisions/0016.
  'max_age_days',
];

/** The keys of the `json` object of a json-api source (docs/decisions/0008 and 0010). */
export const JSON_KEYS: ReadonlyArray<string> = [
  'items',
  'key',
  'url',
  'title',
  'text',
  'published_at',
  'published_at_is_utc',
  'next',
  'max_pages',
  // 'url_template' since docs/decisions/0015, rule 6.
  'url_template',
];

/** The keys of the `page` object of a page source (docs/decisions/0011). */
export const PAGE_KEYS: ReadonlyArray<string> = ['container', 'item', 'title', 'link'];

/** The keys of the `render` object of a rendered-page source (docs/decisions/0013). */
export const RENDER_KEYS: ReadonlyArray<string> = ['wait_for'];

export const ISSUE_CODES: ReadonlyArray<ConfigIssueCode> = [
  'missing',
  'wrong_type',
  'unknown_key',
  'invalid_value',
  'duplicate_id',
  'not_http_url',
  'url_has_credentials',
  'not_env_var_name',
  'invalid_date',
  'date_range_reversed',
  'invalid_time_zone',
  'cadence_not_multiple_of_tick',
];

const ENUM_VALUES: ReadonlyArray<string> = [
  'candidate',
  'active',
  'retired',
  'json-api',
  'feed',
  'page',
  'rendered-page',
  'official_office',
  'subject_first_party',
  'organizer_first_party',
  'wire',
  'major_news',
  'secondary',
  'permit',
];

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The failure of a Result, or a test failure when the Result is a success. */
export const failureOf = <A, E>(result: Result.Result<A, E>): E => {
  if (Result.isFailure(result)) return result.failure;
  throw new Error('expected the configuration to be rejected, but it decoded');
};

/** The success of a Result, or a test failure that shows the issues (paths and codes only). */
export const successOf = <A, E>(result: Result.Result<A, E>): A => {
  if (Result.isSuccess(result)) return result.success;
  throw new Error(`expected the configuration to decode, got ${JSON.stringify(result.failure)}`);
};

export const decodeFailure = (input: unknown): ConfigError => failureOf(decodeSourcesConfig(input));

export const decodeSuccess = (input: unknown): SourcesConfig =>
  successOf(decodeSourcesConfig(input));

/**
 * A random-looking token built at run time from a fixed seed, so that no file in the
 * repository holds a credential-shaped literal. The same seed always gives the same token.
 */
export const inventToken = (seed: number, length = 32): string => {
  const alphabet = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  let state = seed >>> 0;
  let out = '';
  for (let i = 0; i < length; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    out += alphabet.charAt((state >>> 16) % alphabet.length);
  }
  return out;
};

const collectStrings = (value: unknown, out: string[], seen: Set<object>): void => {
  if (typeof value === 'string') {
    out.push(value);
    return;
  }
  if (typeof value !== 'object' || value === null || seen.has(value)) return;
  seen.add(value);
  for (const name of Object.getOwnPropertyNames(value)) {
    // A stack trace holds file paths, not error content; the message is checked.
    if (name === 'stack') continue;
    out.push(name);
    const child: unknown = Reflect.get(value, name);
    collectStrings(child, out, seen);
  }
};

/** Every textual form of an error: its JSON, its String form and every string inside it. */
export const renderingsOf = (error: unknown): ReadonlyArray<string> => {
  const out: string[] = [JSON.stringify(error), String(error)];
  collectStrings(error, out, new Set());
  return out;
};

/** Fails the test when any rendering of the error contains one of the needles. */
export const expectNoEcho = (error: unknown, needles: ReadonlyArray<string>): void => {
  expect(JSON.stringify(error).length).toBeGreaterThan(0);
  const renderings = renderingsOf(error);
  for (const needle of needles) {
    expect(needle.length, 'a planted value is long enough to be meaningful').toBeGreaterThan(5);
    const echoed = renderings.some((rendering) => rendering.includes(needle));
    expect(echoed, 'the error repeats a value taken from the input').toBe(false);
  }
};

const FIELD = `(?:${[...SOURCE_KEYS, '<unknown>'].join('|')})`;
const JSON_FIELD = `(?:${[...JSON_KEYS, '<unknown>'].join('|')})`;
const PAGE_FIELD = `(?:${[...PAGE_KEYS, '<unknown>'].join('|')})`;
const RENDER_FIELD = `(?:${[...RENDER_KEYS, '<unknown>'].join('|')})`;
const TOP = `(?:${[...TOP_LEVEL_KEYS, '<unknown>'].join('|')})`;
// One term of `also_match` (docs/decisions/0014) may be reported at its index, as names[2] is (0003).
const TERM = '\\.also_match\\[(?:0|[1-9][0-9]*)\\]';
const PATH_PATTERN = new RegExp(
  `^(?:|${TOP}|sources\\[(?:0|[1-9][0-9]*)\\]` +
    `(?:\\.${FIELD}|\\.json\\.${JSON_FIELD}|\\.page\\.${PAGE_FIELD}|\\.render\\.${RENDER_FIELD}|${TERM})?)$`,
);

/**
 * The shape every ConfigError must have: the tag, a non-empty list of issues, each issue
 * exactly a path built from schema key names and indices plus a known code, unique by path
 * and code, and sorted by path then code (plain string order, so sources[10] < sources[2]).
 */
export const expectWellFormedConfigError = (error: ConfigError): void => {
  expect(error._tag).toBe('ConfigError');
  expect(error.issues.length).toBeGreaterThan(0);
  for (const issue of error.issues) {
    expect(Object.keys(issue).sort()).toEqual(['code', 'path']);
    expect(ISSUE_CODES).toContain(issue.code);
    expect(PATH_PATTERN.test(issue.path), 'path is built from schema key names only').toBe(true);
  }
  for (let i = 1; i < error.issues.length; i++) {
    const before = error.issues[i - 1];
    const after = error.issues[i];
    if (before === undefined || after === undefined) continue;
    const ordered =
      before.path < after.path || (before.path === after.path && before.code < after.code);
    expect(ordered, 'issues are unique and sorted by path, then code').toBe(true);
  }
};

/**
 * Text that a well-formed error may legitimately contain: schema key names, paths, codes,
 * the tag and the documented value sets. An input fragment found only inside this text is
 * not counted as an echo.
 */
const ALLOWED_TEXT = [
  ...TOP_LEVEL_KEYS,
  ...SOURCE_KEYS,
  ...JSON_KEYS,
  ...PAGE_KEYS,
  ...RENDER_KEYS,
  ...ISSUE_CODES,
  ...ENUM_VALUES,
  '<unknown>',
  '{"_tag":"ConfigError","issues":[{"path":"","code":""}]}',
  ...Array.from({ length: 10 }, (_, index) =>
    [
      ...[...SOURCE_KEYS, '<unknown>'].map((key) => `sources[${index}].${key}`),
      ...[...JSON_KEYS, '<unknown>'].map((key) => `sources[${index}].json.${key}`),
      ...[...PAGE_KEYS, '<unknown>'].map((key) => `sources[${index}].page.${key}`),
      ...[...RENDER_KEYS, '<unknown>'].map((key) => `sources[${index}].render.${key}`),
    ].join(' '),
  ),
].join('\n');

/** All strings of the input: string values, and object keys that are not schema keys. */
export const inputStrings = (value: unknown, out: string[] = []): string[] => {
  if (typeof value === 'string') {
    out.push(value);
  } else if (Array.isArray(value)) {
    const items: ReadonlyArray<unknown> = value;
    for (const item of items) inputStrings(item, out);
  } else if (isRecord(value)) {
    for (const [key, child] of Object.entries(value)) {
      const schemaKey =
        TOP_LEVEL_KEYS.includes(key) ||
        SOURCE_KEYS.includes(key) ||
        JSON_KEYS.includes(key) ||
        PAGE_KEYS.includes(key) ||
        RENDER_KEYS.includes(key);
      if (!schemaKey) out.push(key);
      inputStrings(child, out);
    }
  }
  return out;
};

/**
 * The 8-character fragments of the input's strings that appear in some rendering of the
 * error. Any echoed substring of 8 or more characters contains such a fragment.
 */
export const echoedFragments = (input: unknown, error: unknown): ReadonlyArray<string> => {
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
