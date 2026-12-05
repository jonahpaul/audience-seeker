// Helpers shared by the hand-written decoders of config.ts, subject.ts, records.ts and
// health.ts (docs/decisions/0001, 0003, 0004). Internal to src/domain.
//
// Every issue is a fixed path made of schema key names and indices plus a fixed code, so no
// value taken from the input can reach an error built from these helpers.
import type { SourceAuthority, SourceId } from './config.js';

/** The path segment that stands for any key the schema does not know. */
export const UNKNOWN = '<unknown>';

export interface Issue<Code extends string> {
  readonly path: string;
  readonly code: Code;
}

/** Where a field check records its issue. */
export interface IssueSink<Code extends string> {
  add(path: string, code: Code): void;
}

/** Issues unique by path and code; `sorted` lists them by path, then code. */
export class Issues<Code extends string> implements IssueSink<Code> {
  private readonly seen = new Set<string>();
  private readonly list: Issue<Code>[] = [];

  add(path: string, code: Code): void {
    const key = `${path}\u0000${code}`;
    if (this.seen.has(key)) return;
    this.seen.add(key);
    this.list.push({ path, code });
  }

  get isEmpty(): boolean {
    return this.list.length === 0;
  }

  sorted(): ReadonlyArray<Issue<Code>> {
    return [...this.list].sort((a, b) =>
      a.path < b.path ? -1 : a.path > b.path ? 1 : a.code < b.code ? -1 : a.code > b.code ? 1 : 0,
    );
  }
}

export const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The own value of `key`, or ABSENT when the object has no such own key. */
export const ABSENT = Symbol('absent');
export const own = (record: Readonly<Record<string, unknown>>, key: string): unknown =>
  Object.hasOwn(record, key) ? record[key] : ABSENT;

export const hasUnknownKey = (
  record: Readonly<Record<string, unknown>>,
  known: ReadonlyArray<string>,
): boolean => Object.keys(record).some((key) => !known.includes(key));

// ---------------------------------------------------------------------------------------
// Field checks. Each returns the decoded value, or undefined after recording one issue.
// ---------------------------------------------------------------------------------------

export const requiredString = (
  value: unknown,
  path: string,
  issues: IssueSink<'missing' | 'wrong_type'>,
): string | undefined => {
  if (value === ABSENT) issues.add(path, 'missing');
  else if (typeof value !== 'string') issues.add(path, 'wrong_type');
  else return value;
  return undefined;
};

/** A required array, or undefined after recording one issue at the path. */
export const requiredArray = (
  value: unknown,
  path: string,
  issues: IssueSink<'missing' | 'wrong_type'>,
): ReadonlyArray<unknown> | undefined => {
  if (value === ABSENT) issues.add(path, 'missing');
  else if (!Array.isArray(value)) issues.add(path, 'wrong_type');
  else return value;
  return undefined;
};

export const oneOf = <T extends string>(
  value: unknown,
  allowed: ReadonlyArray<T>,
  path: string,
  issues: IssueSink<'missing' | 'wrong_type' | 'invalid_value'>,
): T | undefined => {
  const text = requiredString(value, path, issues);
  if (text === undefined) return undefined;
  const match = allowed.find((candidate) => candidate === text);
  if (match === undefined) issues.add(path, 'invalid_value');
  return match;
};

/** A file's `version`: a number equal to `expected`. */
export const checkVersion = (
  value: unknown,
  path: string,
  expected: number,
  issues: IssueSink<'missing' | 'wrong_type' | 'invalid_value'>,
): void => {
  if (value === ABSENT) issues.add(path, 'missing');
  else if (typeof value !== 'number') issues.add(path, 'wrong_type');
  else if (value !== expected) issues.add(path, 'invalid_value');
};

// ---------------------------------------------------------------------------------------
// Value sets and shapes
// ---------------------------------------------------------------------------------------

export const AUTHORITIES: ReadonlyArray<SourceAuthority> = [
  'official_office',
  'subject_first_party',
  'organizer_first_party',
  'wire',
  'major_news',
  'secondary',
  'permit',
];

const ID_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const ID_MIN = 2;
const ID_MAX = 32;

/**
 * The text as a SourceId when it has the source id shape, else null. The one place in src/
 * that makes a SourceId: every decoder that reads a source id comes through here after its
 * own structural checks.
 */
export const sourceIdOf = (text: string): SourceId | null =>
  text.length >= ID_MIN && text.length <= ID_MAX && ID_PATTERN.test(text)
    ? (text as SourceId)
    : null;

const HTTP_SCHEME = /^https?:\/\//i;
const NO_WHITESPACE_OR_CONTROL = /^[^\s\p{Cc}]+$/u;

/** The parsed URL when the text is an absolute http or https URL, else null. */
export const parseHttpUrl = (text: string): URL | null =>
  HTTP_SCHEME.test(text) && NO_WHITESPACE_OR_CONTROL.test(text) ? URL.parse(text) : null;
