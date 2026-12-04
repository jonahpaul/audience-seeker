// Subject matching and excerpts (docs/decisions/0003; contracts C19, and the pure parts of
// C18 and C12).
//
// Pure: no IO, no clock, no environment access. Who the subject is comes entirely from the
// configuration passed in.
//
// Lengths and positions are counted in code points of the cleaned text. Fetched text is
// only ever compared and cut: nothing in it is interpreted.
//
// The decoder is written by hand, like the one in config.ts: every issue is built here from
// a fixed path made of schema key names and indices and a fixed code, so no value from the
// input can reach the error.
import { Result } from 'effect';

import {
  isCalendarDate,
  type ConfigError,
  type ConfigIssue,
  type ConfigIssueCode,
} from './config.js';

export interface RoleTitle {
  readonly title: string;
  readonly from?: string; // 'YYYY-MM-DD', inclusive
  readonly until?: string; // 'YYYY-MM-DD', inclusive
}

export interface SubjectConfig {
  readonly names: ReadonlyArray<string>; // the subject's name and its variants
  readonly roleTitles: ReadonlyArray<RoleTitle>; // bare titles that mean the subject only for a time
  readonly excerptChars: number;
}

export interface MatchContext {
  /** `role_titles_apply` of the source the item came from. */
  readonly roleTitlesApply: boolean;
  /** The item's date as 'YYYY-MM-DD' in the configured time zone, or null when unknown. */
  readonly referenceDate: string | null;
}

export interface SubjectHit {
  readonly kind: 'name' | 'role_title';
  readonly excerpt: string;
}

// ---------------------------------------------------------------------------------------
// Cleaning
// ---------------------------------------------------------------------------------------

/** With the `u` flag, a surrogate matches only when it is not half of a pair. */
const UNPAIRED_SURROGATE = /\p{Cs}/gu;
/**
 * Characters that show as a blank without being White_Space: Hangul fillers (U+115F,
 * U+1160, U+3164, U+FFA0) and the Braille blank (U+2800). Each becomes a space. This comes
 * before the removal below, which would otherwise drop the four fillers, which are
 * default-ignorable, and join the words on either side.
 */
const BLANK = /[\u{115F}\u{1160}\u{2800}\u{3164}\u{FFA0}]/gu;
/**
 * Characters that show as nothing: Cc, Cf or Default_Ignorable_Code_Point, unless they are
 * White_Space (U+0009–000D and U+0085 are the only such Cc characters).
 */
const INVISIBLE = /(?!\p{White_Space})[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;
/** A run of Unicode White_Space characters; deliberately not the `\s` of regular expressions. */
const WHITE_SPACE_RUN = /\p{White_Space}+/gu;

/**
 * The cleaned form of a text: what matching runs on and what excerpts are cut from.
 *
 * Idempotent: across all code points, NFKC never produces a blank or an invisible character
 * from one that is neither, and its output is well-formed, so a second pass changes nothing.
 */
export const cleanText = (text: string): string => {
  const collapsed = text
    .replace(UNPAIRED_SURROGATE, '\u{FFFD}')
    .replace(BLANK, ' ')
    .replace(INVISIBLE, '')
    .normalize('NFKC')
    .replace(WHITE_SPACE_RUN, ' ');
  // After the step above the only whitespace left is single spaces, so trimming is
  // removing at most one space at each end.
  const start = collapsed.startsWith(' ') ? 1 : 0;
  const end =
    collapsed.length > start && collapsed.endsWith(' ') ? collapsed.length - 1 : collapsed.length;
  return collapsed.slice(start, end);
};

/** The code points of a well-formed string. */
const codePointsOf = (text: string): Int32Array => {
  const out = new Int32Array(text.length);
  let count = 0;
  for (let i = 0; i < text.length; i++) {
    const cp = text.codePointAt(i) ?? 0;
    out[count++] = cp;
    if (cp > 0xffff) i++;
  }
  return out.subarray(0, count);
};

const codePointCount = (text: string): number => {
  let count = 0;
  for (let i = 0; i < text.length; i++) {
    if ((text.codePointAt(i) ?? 0) > 0xffff) i++;
    count++;
  }
  return count;
};

// ---------------------------------------------------------------------------------------
// Decoding
// ---------------------------------------------------------------------------------------

const TOP_LEVEL_KEYS: ReadonlyArray<string> = ['names', 'role_titles', 'excerpt_chars'];
const ROLE_TITLE_KEYS: ReadonlyArray<string> = ['title', 'from', 'until'];

const UNKNOWN = '<unknown>';
const MIN_NAMES = 1;
const MAX_NAMES = 50;
const MAX_ROLE_TITLES = 20;
const MIN_LABEL_CODE_POINTS = 2;
const MAX_LABEL_CODE_POINTS = 100;
const MIN_EXCERPT_CHARS = 120;
const MAX_EXCERPT_CHARS = 1000;
const LETTER = /\p{L}/u;

/** Issues unique by path and code; the error lists them sorted by path, then code. */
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

/** A required array, or undefined after recording one issue at the path. */
const requiredArray = (
  value: unknown,
  path: string,
  issues: Issues,
): ReadonlyArray<unknown> | undefined => {
  if (value === ABSENT) issues.add(path, 'missing');
  else if (!Array.isArray(value)) issues.add(path, 'wrong_type');
  else return value;
  return undefined;
};

/**
 * A name or a title: a string with 2 to 100 code points after cleaning and at least one
 * letter. Returns the cleaned form, or undefined after recording one issue.
 */
const decodeLabel = (value: unknown, path: string, issues: Issues): string | undefined => {
  if (value === ABSENT) {
    issues.add(path, 'missing');
    return undefined;
  }
  if (typeof value !== 'string') {
    issues.add(path, 'wrong_type');
    return undefined;
  }
  const cleaned = cleanText(value);
  const length = codePointCount(cleaned);
  if (length < MIN_LABEL_CODE_POINTS || length > MAX_LABEL_CODE_POINTS || !LETTER.test(cleaned)) {
    issues.add(path, 'invalid_value');
    return undefined;
  }
  return cleaned;
};

/** An optional real 'YYYY-MM-DD' date: absent is fine, null is wrong_type. */
const decodeOptionalDate = (value: unknown, path: string, issues: Issues): string | undefined => {
  if (value === ABSENT) return undefined;
  if (typeof value !== 'string') {
    issues.add(path, 'wrong_type');
    return undefined;
  }
  if (!isCalendarDate(value)) {
    issues.add(path, 'invalid_date');
    return undefined;
  }
  return value;
};

const decodeNames = (value: unknown, issues: Issues): ReadonlyArray<string> | undefined => {
  const list = requiredArray(value, 'names', issues);
  if (list === undefined) return undefined;
  if (list.length < MIN_NAMES || list.length > MAX_NAMES) {
    // An out-of-range count is the only issue reported for names.
    issues.add('names', 'invalid_value');
    return undefined;
  }
  const names: string[] = [];
  // An indexed loop, not forEach, so that a hole is visited: it reads as undefined, which
  // is wrong_type at its own path.
  for (let index = 0; index < list.length; index++) {
    const name = decodeLabel(list[index], `names[${String(index)}]`, issues);
    if (name !== undefined) names.push(name);
  }
  return names.length === list.length ? names : undefined;
};

const decodeRoleTitle = (raw: unknown, path: string, issues: Issues): RoleTitle | undefined => {
  if (!isRecord(raw)) {
    issues.add(path, 'wrong_type');
    return undefined;
  }
  const at = (key: string): string => `${path}.${key}`;
  const local = new Issues();
  if (hasUnknownKey(raw, ROLE_TITLE_KEYS)) local.add(at(UNKNOWN), 'unknown_key');
  const title = decodeLabel(own(raw, 'title'), at('title'), local);
  const from = decodeOptionalDate(own(raw, 'from'), at('from'), local);
  const until = decodeOptionalDate(own(raw, 'until'), at('until'), local);
  // Both are real 'YYYY-MM-DD' dates here, so string order is calendar order.
  if (from !== undefined && until !== undefined && from > until) {
    local.add(at('from'), 'date_range_reversed');
  }
  for (const issue of local.toError().issues) issues.add(issue.path, issue.code);
  if (!local.isEmpty || title === undefined) return undefined;
  return {
    title,
    ...(from === undefined ? {} : { from }),
    ...(until === undefined ? {} : { until }),
  };
};

const decodeRoleTitles = (value: unknown, issues: Issues): ReadonlyArray<RoleTitle> | undefined => {
  const list = requiredArray(value, 'role_titles', issues);
  if (list === undefined) return undefined;
  if (list.length > MAX_ROLE_TITLES) {
    // An out-of-range count is the only issue reported for role_titles.
    issues.add('role_titles', 'invalid_value');
    return undefined;
  }
  const titles: RoleTitle[] = [];
  // An indexed loop, so that a hole is visited and reported as wrong_type.
  for (let index = 0; index < list.length; index++) {
    const title = decodeRoleTitle(list[index], `role_titles[${String(index)}]`, issues);
    if (title !== undefined) titles.push(title);
  }
  return titles.length === list.length ? titles : undefined;
};

const decodeExcerptChars = (value: unknown, issues: Issues): number | undefined => {
  if (value === ABSENT) issues.add('excerpt_chars', 'missing');
  else if (typeof value !== 'number') issues.add('excerpt_chars', 'wrong_type');
  else if (!Number.isInteger(value) || value < MIN_EXCERPT_CHARS || value > MAX_EXCERPT_CHARS) {
    issues.add('excerpt_chars', 'invalid_value');
  } else return value;
  return undefined;
};

/** The error for input that is not an object, and for input that makes decoding fail. */
const notAnObject = (): ConfigError => ({
  _tag: 'ConfigError',
  issues: [{ path: '', code: 'wrong_type' }],
});

const decodeRecord = (input: unknown): Result.Result<SubjectConfig, ConfigError> => {
  if (!isRecord(input)) return Result.fail(notAnObject());
  const issues = new Issues();
  if (hasUnknownKey(input, TOP_LEVEL_KEYS)) issues.add(UNKNOWN, 'unknown_key');
  const names = decodeNames(own(input, 'names'), issues);
  const roleTitles = decodeRoleTitles(own(input, 'role_titles'), issues);
  const excerptChars = decodeExcerptChars(own(input, 'excerpt_chars'), issues);
  if (
    !issues.isEmpty ||
    names === undefined ||
    roleTitles === undefined ||
    excerptChars === undefined
  ) {
    return Result.fail(issues.toError());
  }
  return Result.succeed({ names, roleTitles, excerptChars });
};

/** Decodes the parsed JSON of a subject file. Never throws. Same error shape and rules as 0001. */
export const decodeSubjectConfig = (input: unknown): Result.Result<SubjectConfig, ConfigError> => {
  try {
    return decodeRecord(input);
  } catch {
    // Not the output of JSON.parse (a revoked proxy, a throwing getter). The thrown value
    // may hold input text, so nothing from it is kept.
    return Result.fail(notAnObject());
  }
};

// ---------------------------------------------------------------------------------------
// Matching
// ---------------------------------------------------------------------------------------

/**
 * Letters for the boundary rule: category L, except U+02BB and U+02BC, which are used as
 * apostrophes. Digits and the underscore are not letters and do not block a mention.
 */
const LETTER_CLASS = /^(?![\u{2BB}\u{2BC}])\p{L}$/u;
/** Combining marks (category M). */
const MARK_CLASS = /^\p{M}$/u;

const IS_LETTER = 1;
const IS_MARK = 2;

const classOf = (cp: number): number => {
  const char = String.fromCodePoint(cp);
  return (LETTER_CLASS.test(char) ? IS_LETTER : 0) | (MARK_CLASS.test(char) ? IS_MARK : 0);
};

/**
 * Case-insensitive equality of single code points: two code points are equal when they are
 * the same, or when toUpperCase() then toLowerCase() of each alone gives the same string.
 * Since the second test holds whenever the first does, equality is equality of this key.
 */
const caseKey = (cp: number): string => String.fromCodePoint(cp).toUpperCase().toLowerCase();

/**
 * Gives each case key of the configured phrases a small integer, so that comparing a text
 * code point with a phrase code point is comparing two integers. A text code point whose
 * key no phrase uses gets NO_KEY, which equals nothing.
 *
 * All phrases are interned before any text code point is looked up.
 */
const NO_KEY = -1;

class KeyTable {
  private readonly byKey = new Map<string, number>();
  private readonly internedCodePoints = new Map<number, number>();
  /** Per text code point: its key id and its boundary class, worked out once per call. */
  private readonly textCodePoints = new Map<
    number,
    { readonly id: number; readonly cls: number }
  >();

  /** The id of the code point's key, assigning a new one when the key is new. */
  intern(cp: number): number {
    const cached = this.internedCodePoints.get(cp);
    if (cached !== undefined) return cached;
    const key = caseKey(cp);
    let id = this.byKey.get(key);
    if (id === undefined) {
      id = this.byKey.size;
      this.byKey.set(key, id);
    }
    this.internedCodePoints.set(cp, id);
    return id;
  }

  /** The key id (NO_KEY when no phrase uses the key) and the boundary class of a text code point. */
  lookup(cp: number): { readonly id: number; readonly cls: number } {
    const cached = this.textCodePoints.get(cp);
    if (cached !== undefined) return cached;
    const info = { id: this.byKey.get(caseKey(cp)) ?? NO_KEY, cls: classOf(cp) };
    this.textCodePoints.set(cp, info);
    return info;
  }
}

interface Phrase {
  readonly ids: Int32Array;
  /** KMP failure function: for each prefix, the length of its longest proper border. */
  readonly border: Int32Array;
}

const borderOf = (ids: Int32Array): Int32Array => {
  const border = new Int32Array(ids.length);
  let k = 0;
  for (let i = 1; i < ids.length; i++) {
    while (k > 0 && ids[i] !== ids[k]) k = border[k - 1] ?? 0;
    if (ids[i] === ids[k]) k++;
    border[i] = k;
  }
  return border;
};

/**
 * The phrases to search, each once: phrases with the same case-key sequence match at
 * exactly the same places, so repeats are dropped. An empty phrase is skipped.
 */
const phrasesOf = (texts: ReadonlyArray<string>, keys: KeyTable): ReadonlyArray<Phrase> => {
  const seen = new Set<string>();
  const phrases: Phrase[] = [];
  for (const text of texts) {
    const cps = codePointsOf(text);
    if (cps.length === 0) continue;
    const ids = new Int32Array(cps.length);
    for (let i = 0; i < cps.length; i++) ids[i] = keys.intern(cps[i] ?? 0);
    const signature = ids.join(',');
    if (seen.has(signature)) continue;
    seen.add(signature);
    phrases.push({ ids, border: borderOf(ids) });
  }
  return phrases;
};

/** The cleaned text as case-key ids and boundary classes, one entry per code point. */
interface Haystack {
  readonly ids: Int32Array;
  readonly classes: Uint8Array;
}

/**
 * True when the occurrence at m of length L is not directly preceded by a letter and not
 * directly followed by a letter or a combining mark. Two array reads per candidate.
 */
const isMention = (classes: Uint8Array, m: number, length: number): boolean =>
  ((classes[m - 1] ?? 0) & IS_LETTER) === 0 &&
  ((classes[m + length] ?? 0) & (IS_LETTER | IS_MARK)) === 0;

/**
 * The start of the first mention of the phrase that starts at or before `lastStart`, or -1.
 * Knuth–Morris–Pratt over the id sequence: time proportional to the text length.
 */
const firstMention = (haystack: Haystack, phrase: Phrase, lastStart: number): number => {
  const { ids: text, classes } = haystack;
  const { ids, border } = phrase;
  const length = ids.length;
  const stop = Math.min(text.length, lastStart + length);
  let k = 0;
  for (let i = 0; i < stop; i++) {
    const id = text[i];
    while (k > 0 && id !== ids[k]) k = border[k - 1] ?? 0;
    if (id === ids[k]) k++;
    if (k === length) {
      const m = i - length + 1;
      if (isMention(classes, m, length)) return m;
      k = border[k - 1] ?? 0;
    }
  }
  return -1;
};

interface Occurrence {
  readonly start: number;
  readonly length: number;
}

/** The earliest mention of any of the phrases; the longest one when two start together. */
const earliestMention = (haystack: Haystack, phrases: ReadonlyArray<Phrase>): Occurrence | null => {
  let best: Occurrence | null = null;
  for (const phrase of phrases) {
    const length = phrase.ids.length;
    const lastStart = best === null ? haystack.ids.length : best.start;
    const start = firstMention(haystack, phrase, lastStart);
    if (start === -1) continue;
    if (best === null || start < best.start || (start === best.start && length > best.length)) {
      best = { start, length };
    }
  }
  return best;
};

/** C19: a bare title counts only for a flagged source, with a known real date in range. */
const isTitleAllowed = (title: RoleTitle, context: MatchContext): boolean => {
  const date = context.referenceDate;
  if (!context.roleTitlesApply || date === null || !isCalendarDate(date)) return false;
  const { from, until } = title;
  // A hand-built title with a date that decoding would reject never matches.
  if (from !== undefined && !isCalendarDate(from)) return false;
  if (until !== undefined && !isCalendarDate(until)) return false;
  // All are real 'YYYY-MM-DD' dates here, so string order is calendar order.
  return (from === undefined || from <= date) && (until === undefined || date <= until);
};

/**
 * A hand-built excerptChars, rounded down and held to 120..1000. NaN gives 120; infinity
 * is held to the nearer end. A decoded value is already an integer in range.
 */
const excerptLimit = (excerptChars: number): number =>
  Number.isNaN(excerptChars)
    ? MIN_EXCERPT_CHARS
    : Math.min(MAX_EXCERPT_CHARS, Math.max(MIN_EXCERPT_CHARS, Math.floor(excerptChars)));

const ELLIPSIS = '…';

/** C18: at most `max` code points of the cleaned text around the mention. */
const excerptOf = (cleaned: string, cps: Int32Array, mention: Occurrence, max: number): string => {
  const total = cps.length;
  if (total <= max) return cleaned;
  let start = Math.max(0, mention.start - Math.floor((max - mention.length) / 2));
  const end = Math.min(total, start + max);
  start = Math.max(0, end - max);
  const parts: string[] = [];
  for (let i = start; i < end; i++) parts.push(String.fromCodePoint(cps[i] ?? 0));
  if (start > 0) parts[0] = ELLIPSIS;
  if (end < total) parts[parts.length - 1] = ELLIPSIS;
  return parts.join('');
};

/** Null when the text does not mention the subject under this context. Never throws. */
export const findSubject = (
  text: string,
  subject: SubjectConfig,
  context: MatchContext,
): SubjectHit | null => {
  // Names and titles are used as they are: the decoder has already cleaned them.
  const keys = new KeyTable();
  const names = phrasesOf(subject.names, keys);
  const titles = phrasesOf(
    subject.roleTitles
      .filter((title) => isTitleAllowed(title, context))
      .map((title) => title.title),
    keys,
  );
  if (names.length === 0 && titles.length === 0) return null;

  const cleaned = cleanText(text);
  const cps = codePointsOf(cleaned);
  const ids = new Int32Array(cps.length);
  const classes = new Uint8Array(cps.length);
  for (let i = 0; i < cps.length; i++) {
    const info = keys.lookup(cps[i] ?? 0);
    ids[i] = info.id;
    classes[i] = info.cls;
  }
  const haystack: Haystack = { ids, classes };
  const max = excerptLimit(subject.excerptChars);

  const name = earliestMention(haystack, names);
  if (name !== null) return { kind: 'name', excerpt: excerptOf(cleaned, cps, name, max) };
  const title = earliestMention(haystack, titles);
  if (title !== null) return { kind: 'role_title', excerpt: excerptOf(cleaned, cps, title, max) };
  return null;
};
