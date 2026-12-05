// Fetched text and addresses in Markdown (docs/decisions/0005; contracts C12 and C24).
//
// Pure: no IO, no clock, no environment access.
//
// The hosting service adds mentions and issue or commit references after the Markdown is
// rendered, and escapes do not stop them; a code span does. So every piece of fetched text
// goes out as a code span and nowhere else, and an address goes out only as the destination
// of a fixed link, in characters that cannot end the destination or start anything new.
import { cleanText } from '../domain/subject.js';

const MAX_SPAN_CODE_POINTS = 1200;
const MAX_URL_LENGTH = 2000;
const ELLIPSIS = '\u{2026}';
const UNKNOWN = 'unknown';

/** The length of the longest run of backticks in a text, or 0. */
const longestBacktickRun = (text: string): number => {
  let longest = 0;
  let run = 0;
  for (const c of text) {
    run = c === '`' ? run + 1 : 0;
    if (run > longest) longest = run;
  }
  return longest;
};

/** The cleaned text, cut to 1200 code points with an ellipsis as the last one when longer. */
const cutText = (cleaned: string): string => {
  const codePoints = Array.from(cleaned);
  if (codePoints.length <= MAX_SPAN_CODE_POINTS) return cleaned;
  return `${codePoints.slice(0, MAX_SPAN_CODE_POINTS - 1).join('')}${ELLIPSIS}`;
};

/** Untrusted text as an inert Markdown code span, or the plain word `unknown` when nothing is left after cleaning. */
export const codeSpan = (text: string): string => {
  // Cleaning turns every line break into a space, so the span is always one line.
  const cleaned = cleanText(text);
  if (cleaned === '') return UNKNOWN;
  const written = cutText(cleaned);
  // The fence is chosen from the text as written, after the cut.
  const fence = '`'.repeat(longestBacktickRun(written) + 1);
  return `${fence} ${written} ${fence}`;
};

/** The characters a destination keeps as they are; `&` is written as `&amp;`. */
const KEPT = /^[A-Za-z0-9\-._~/?#=%:+,;@]$/;

const utf8 = new TextEncoder();

const percentEncoded = (codePoint: string): string =>
  Array.from(
    utf8.encode(codePoint),
    (byte) => `%${byte.toString(16).toUpperCase().padStart(2, '0')}`,
  ).join('');

/** A link destination that cannot leave its parentheses, or null when the address is not an acceptable http(s) URL. */
export const linkDestination = (url: string): string | null => {
  const parsed = URL.parse(url);
  if (parsed === null) return null;
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (parsed.username !== '' || parsed.password !== '') return null;
  // An IPv6 host is written in brackets, which could not be kept.
  if (parsed.hostname.startsWith('[')) return null;
  const serialized = parsed.href;
  if (serialized.length > MAX_URL_LENGTH) return null;
  let out = '';
  for (const c of serialized) {
    if (KEPT.test(c)) out += c;
    else if (c === '&') out += '&amp;';
    else out += percentEncoded(c);
  }
  return out;
};
