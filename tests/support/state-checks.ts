// Shared checks for the stored-state tests (docs/decisions/0004). They read only the public
// interface of src/domain/records.ts and src/domain/health.ts.
//
// The error shape follows docs/decisions/0001 (a path and a code, never an input value), but
// the paths and codes are this note's own, so the config and subject checks cannot be reused.
import { expect } from '@effect/vitest';

import { decodeHealthFile, type SourceHealth } from '../../src/domain/health.js';
import { decodeEvidenceFile, type Evidence, type StateError } from '../../src/domain/records.js';
import { failureOf, isRecord, renderingsOf, successOf } from './config-checks.js';

export const STATE_ISSUE_CODES: ReadonlyArray<string> = [
  'missing',
  'wrong_type',
  'unknown_key',
  'invalid_value',
  'duplicate_id',
];

export const EVIDENCE_FILE_KEYS: ReadonlyArray<string> = ['evidence', 'version'];

/** The keys of one record in the evidence file, in ascending order. */
export const EVIDENCE_KEYS: ReadonlyArray<string> = [
  'authority',
  'content_hash',
  'excerpt',
  'first_seen',
  'id',
  'item_key',
  'match',
  'published_at',
  'source',
  'title',
  'url',
];

/** The keys of one record in memory, in ascending order. */
export const EVIDENCE_MEMORY_KEYS: ReadonlyArray<string> = [
  'authority',
  'contentHash',
  'excerpt',
  'firstSeen',
  'id',
  'itemKey',
  'match',
  'publishedAt',
  'source',
  'title',
  'url',
];

export const HEALTH_FILE_KEYS: ReadonlyArray<string> = ['sources', 'version'];

export const HEALTH_KEYS: ReadonlyArray<string> = ['since', 'source', 'state'];

const ENUM_VALUES: ReadonlyArray<string> = [
  'official_office',
  'subject_first_party',
  'organizer_first_party',
  'wire',
  'major_news',
  'secondary',
  'permit',
  'name',
  'role_title',
  'ok',
  'failing',
  'format_changed',
];

/** A value that is `any` while a module is missing, seen as unknown. */
export const asUnknown = (value: unknown): unknown => value;

export const decodeEvidenceFailure = (input: unknown): StateError =>
  failureOf(decodeEvidenceFile(input));

export const decodeEvidenceSuccess = (input: unknown): ReadonlyArray<Evidence> =>
  successOf(decodeEvidenceFile(input));

export const decodeHealthFailure = (input: unknown): StateError =>
  failureOf(decodeHealthFile(input));

export const decodeHealthSuccess = (input: unknown): ReadonlyArray<SourceHealth> =>
  successOf(decodeHealthFile(input));

const INDEX = '(?:0|[1-9][0-9]*)';
const alternatives = (keys: ReadonlyArray<string>): string =>
  `(?:${[...keys, '<unknown>'].join('|')})`;

/** Paths of one file: '', a top-level key, `list[i]` or `list[i].key`. */
const pathPattern = (
  list: string,
  topKeys: ReadonlyArray<string>,
  keys: ReadonlyArray<string>,
): RegExp => {
  const element = `${list}\\[${INDEX}\\](?:\\.${alternatives(keys)})?`;
  return new RegExp(`^(?:|${alternatives(topKeys)}|${element})$`);
};

export const EVIDENCE_PATH = pathPattern('evidence', EVIDENCE_FILE_KEYS, EVIDENCE_KEYS);

export const HEALTH_PATH = pathPattern('sources', HEALTH_FILE_KEYS, HEALTH_KEYS);

interface IssueLike {
  readonly path: string;
  readonly code: string;
}

const issuesOf = (error: unknown): ReadonlyArray<IssueLike> => {
  const raw: unknown = isRecord(error) ? error['issues'] : undefined;
  if (!Array.isArray(raw)) throw new Error('expected a StateError with an issues array');
  const issues: ReadonlyArray<unknown> = raw;
  return issues.map((issue) => {
    const path: unknown = isRecord(issue) ? issue['path'] : undefined;
    const code: unknown = isRecord(issue) ? issue['code'] : undefined;
    if (typeof path !== 'string' || typeof code !== 'string') {
      throw new Error('expected every issue to hold a string path and a string code');
    }
    return { path, code };
  });
};

/**
 * The shape every StateError must have: the tag, a non-empty list of issues, each exactly a
 * path built from the file's key names and indices plus a known code, unique by path and
 * code, and sorted by path then code (plain string order, as in 0001).
 */
export const expectWellFormedStateError = (error: unknown, pattern: RegExp): void => {
  expect(isRecord(error) ? error['_tag'] : undefined).toBe('StateError');
  if (!isRecord(error)) return;
  const issues = issuesOf(error);
  expect(issues.length).toBeGreaterThan(0);
  const raw: ReadonlyArray<unknown> = Array.isArray(error['issues']) ? error['issues'] : [];
  for (const issue of raw) {
    expect(isRecord(issue) ? Object.keys(issue).sort() : []).toEqual(['code', 'path']);
  }
  for (const issue of issues) {
    expect(STATE_ISSUE_CODES).toContain(issue.code);
    expect(pattern.test(issue.path), 'path is built from schema key names only').toBe(true);
  }
  for (let i = 1; i < issues.length; i++) {
    const before = issues[i - 1];
    const after = issues[i];
    if (before === undefined || after === undefined) continue;
    const ordered =
      before.path < after.path || (before.path === after.path && before.code < after.code);
    expect(ordered, 'issues are unique and sorted by path, then code').toBe(true);
  }
};

/** The issues of a StateError as plain data, so a mismatch prints both sides. */
export const plainIssues = (error: unknown): ReadonlyArray<IssueLike> => issuesOf(error);

const SCHEMA_KEYS: ReadonlyArray<string> = [
  ...EVIDENCE_FILE_KEYS,
  ...EVIDENCE_KEYS,
  ...HEALTH_FILE_KEYS,
  ...HEALTH_KEYS,
];

/**
 * Text a well-formed error may legitimately contain: key names, paths, codes, the tag and
 * the documented value sets. An input fragment found only inside this text is not an echo.
 */
const ALLOWED_TEXT = [
  ...SCHEMA_KEYS,
  ...STATE_ISSUE_CODES,
  ...ENUM_VALUES,
  '<unknown>',
  '{"_tag":"StateError","issues":[{"path":"","code":""}]}',
  ...Array.from({ length: 12 }, (_, index) =>
    [
      ...[...EVIDENCE_KEYS, '<unknown>'].map((key) => `evidence[${String(index)}].${key}`),
      ...[...HEALTH_KEYS, '<unknown>'].map((key) => `sources[${String(index)}].${key}`),
    ].join(' '),
  ),
].join('\n');

/** All strings of the input: string values, and object keys that are not schema keys. */
export const stateInputStrings = (value: unknown, out: string[] = []): string[] => {
  if (typeof value === 'string') {
    out.push(value);
  } else if (Array.isArray(value)) {
    const items: ReadonlyArray<unknown> = value;
    for (const item of items) stateInputStrings(item, out);
  } else if (isRecord(value)) {
    for (const [key, child] of Object.entries(value)) {
      if (!SCHEMA_KEYS.includes(key)) out.push(key);
      stateInputStrings(child, out);
    }
  }
  return out;
};

/**
 * The 8-character fragments of the input's strings that appear in some rendering of the
 * error. Any echoed substring of 8 or more characters contains such a fragment.
 */
export const stateEchoedFragments = (input: unknown, error: unknown): ReadonlyArray<string> => {
  const renderings = renderingsOf(error);
  const found = new Set<string>();
  for (const text of stateInputStrings(input)) {
    for (let start = 0; start + 8 <= text.length; start++) {
      const fragment = text.slice(start, start + 8);
      if (ALLOWED_TEXT.includes(fragment)) continue;
      if (renderings.some((rendering) => rendering.includes(fragment))) found.add(fragment);
    }
  }
  return [...found];
};

/** Freezes a value and everything inside it, so a function that mutates its input throws. */
export const deepFreeze = <T>(value: T): T => {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const name of Object.getOwnPropertyNames(value)) {
      deepFreeze(Reflect.get(value, name));
    }
  }
  return value;
};
