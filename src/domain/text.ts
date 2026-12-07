// Cleaning and the limits of a configured label, shared by the subject file (docs/decisions/0003)
// and the extra terms of a source (docs/decisions/0014). Internal to src/domain.
//
// Pure: no IO, no clock, no environment access. This module imports neither config.ts nor
// subject.ts at run time, so both can use it without importing each other.
import { ABSENT, type IssueSink } from './decoding.js';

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

export const codePointCount = (text: string): number => {
  let count = 0;
  for (let i = 0; i < text.length; i++) {
    if ((text.codePointAt(i) ?? 0) > 0xffff) i++;
    count++;
  }
  return count;
};

// ---------------------------------------------------------------------------------------
// Letter case
// ---------------------------------------------------------------------------------------

/**
 * Case-insensitive equality of single code points: two code points are equal when they are
 * the same, or when toUpperCase() then toLowerCase() of each alone gives the same string.
 * Since the second test holds whenever the first does, equality is equality of this key.
 */
export const caseKey = (cp: number): string => String.fromCodePoint(cp).toUpperCase().toLowerCase();

/**
 * A key equal for two well-formed texts exactly when matching treats them alike: the same
 * number of code points, each pair equal without regard to case. The per-code-point keys are
 * kept apart, so `ß` (whose key is `ss`) and `ss` stay different, as they do in matching.
 */
export const matchKey = (text: string): string =>
  JSON.stringify(Array.from(text, (char) => caseKey(char.codePointAt(0) ?? 0)));

// ---------------------------------------------------------------------------------------
// Labels
// ---------------------------------------------------------------------------------------

const MIN_LABEL_CODE_POINTS = 2;
const MAX_LABEL_CODE_POINTS = 100;
const LETTER = /\p{L}/u;

/**
 * A subject name, a role title or a source's extra term: a string with 2 to 100 code points
 * after cleaning and at least one letter. Returns the cleaned form, or undefined after
 * recording one issue at the path. The issue never holds the value.
 */
export const decodeLabel = (
  value: unknown,
  path: string,
  issues: IssueSink<'missing' | 'wrong_type' | 'invalid_value'>,
): string | undefined => {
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
