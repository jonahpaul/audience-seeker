// Shared checks for the subject tests (docs/decisions/0003). They read only the public
// interface of src/domain/subject.ts and src/domain/config.ts.
//
// The error shape is the one of docs/decisions/0001, but the paths are this file's own
// (`names[2]`, `role_titles[0].until`), so expectWellFormedConfigError in config-checks.ts,
// which knows only the sources file's key names, cannot be reused for them.
import { expect } from '@effect/vitest';

import type { ConfigError, ConfigIssueCode } from '../../src/domain/config.js';
import { decodeSubjectConfig, type SubjectConfig } from '../../src/domain/subject.js';
import { failureOf, isRecord, renderingsOf, successOf } from './config-checks.js';

export const SUBJECT_KEYS: ReadonlyArray<string> = ['names', 'role_titles', 'excerpt_chars'];

export const ROLE_TITLE_KEYS: ReadonlyArray<string> = ['title', 'from', 'until'];

/** The codes the note lists for this file. Any other code is a defect. */
export const SUBJECT_ISSUE_CODES: ReadonlyArray<ConfigIssueCode> = [
  'missing',
  'wrong_type',
  'unknown_key',
  'invalid_value',
  'invalid_date',
  'date_range_reversed',
];

export const decodeSubjectFailure = (input: unknown): ConfigError =>
  failureOf(decodeSubjectConfig(input));

export const decodeSubjectSuccess = (input: unknown): SubjectConfig =>
  successOf(decodeSubjectConfig(input));

const INDEX = '(?:0|[1-9][0-9]*)';
const ROLE_FIELD = `(?:${[...ROLE_TITLE_KEYS, '<unknown>'].join('|')})`;
const SUBJECT_PATH = new RegExp(
  `^(?:|<unknown>|names|names\\[${INDEX}\\]|excerpt_chars|role_titles|role_titles\\[${INDEX}\\](?:\\.${ROLE_FIELD})?)$`,
);

/**
 * The shape every ConfigError from decodeSubjectConfig must have: the tag, a non-empty list
 * of issues, each exactly a path built from this file's key names and indices plus one of
 * the listed codes, unique by path and code, and sorted by path then code (plain string
 * order, so names[10] < names[2]).
 */
export const expectWellFormedSubjectError = (error: ConfigError): void => {
  expect(error._tag).toBe('ConfigError');
  expect(error.issues.length).toBeGreaterThan(0);
  for (const issue of error.issues) {
    expect(Object.keys(issue).sort()).toEqual(['code', 'path']);
    expect(SUBJECT_ISSUE_CODES).toContain(issue.code);
    expect(SUBJECT_PATH.test(issue.path), 'path is built from schema key names only').toBe(true);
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
 * Text a well-formed error may legitimately contain: key names, paths, codes and the tag.
 * An input fragment found only inside this text is not counted as an echo.
 */
const ALLOWED_TEXT = [
  ...SUBJECT_KEYS,
  ...ROLE_TITLE_KEYS,
  ...SUBJECT_ISSUE_CODES,
  '<unknown>',
  '{"_tag":"ConfigError","issues":[{"path":"","code":""}]}',
  ...Array.from({ length: 60 }, (_, index) =>
    [
      `names[${String(index)}]`,
      ...[...ROLE_TITLE_KEYS, '<unknown>'].map((key) => `role_titles[${String(index)}].${key}`),
    ].join(' '),
  ),
].join('\n');

/** All strings of the input: string values, and object keys that are not schema keys. */
export const subjectInputStrings = (value: unknown, out: string[] = []): string[] => {
  if (typeof value === 'string') {
    out.push(value);
  } else if (Array.isArray(value)) {
    const items: ReadonlyArray<unknown> = value;
    for (const item of items) subjectInputStrings(item, out);
  } else if (isRecord(value)) {
    for (const [key, child] of Object.entries(value)) {
      if (!SUBJECT_KEYS.includes(key) && !ROLE_TITLE_KEYS.includes(key)) out.push(key);
      subjectInputStrings(child, out);
    }
  }
  return out;
};

/**
 * The 8-character fragments of the input's strings that appear in some rendering of the
 * error. Any echoed substring of 8 or more characters contains such a fragment.
 */
export const subjectEchoedFragments = (input: unknown, error: unknown): ReadonlyArray<string> => {
  const renderings = renderingsOf(error);
  const found = new Set<string>();
  for (const text of subjectInputStrings(input)) {
    for (let start = 0; start + 8 <= text.length; start++) {
      const fragment = text.slice(start, start + 8);
      if (ALLOWED_TEXT.includes(fragment)) continue;
      if (renderings.some((rendering) => rendering.includes(fragment))) found.add(fragment);
    }
  }
  return [...found];
};

/** The text as a list of code points (lone surrogates count as one each). */
export const codePoints = (text: string): ReadonlyArray<string> => Array.from(text);

/** The number of code points in the text. */
export const codePointLength = (text: string): number => Array.from(text).length;

/**
 * Filler for excerpt arithmetic: block k is '[🌊 bNN 🐚]', 9 code points (11 UTF-16 units,
 * because each emoji is a surrogate pair). Inside a block: 0 '[', 1 '🌊', 2 ' ', 3 'b',
 * 4 and 5 the two digits, 6 ' ', 7 '🐚', 8 ']'.
 */
export const block = (k: number): string => `[🌊 b${String(k).padStart(2, '0')} 🐚]`;

/** Blocks from..to inclusive, joined by one space: 10n - 1 code points for n blocks. */
export const blocks = (from: number, to: number): string =>
  Array.from({ length: to - from + 1 }, (_, i) => block(from + i)).join(' ');
