// An independent reading of the Markdown that the dashboard and digest write, for the checks
// of docs/decisions/0005 (criteria 2, 9 and 10). It never calls src/notify, so a property
// that uses it is not checked against the code under test.
//
// Code spans are found the way CommonMark finds them: a run of N backticks opens a span that
// closes at the next run of exactly N backticks; a run with no such closer is literal text,
// and a backslash outside a span makes the next character literal. Lines are read one at a
// time: a span that would need a line break to close is not counted, which is stricter than
// CommonMark and safe here, because every span the layout writes is one line.

/** The lengths of the runs of backticks in a text, in order. */
export const backtickRuns = (text: string): ReadonlyArray<number> =>
  (text.match(/`+/g) ?? []).map((run) => run.length);

/** The length of the longest run of backticks, or 0 when there is none. */
export const longestBacktickRun = (text: string): number => Math.max(0, ...backtickRuns(text));

const runEnd = (line: string, start: number): number => {
  let end = start;
  while (line[end] === '`') end++;
  return end;
};

/** One line with every code span removed. Unclosed runs and escaped characters stay. */
export const stripCodeSpansInLine = (line: string): string => {
  let out = '';
  let i = 0;
  while (i < line.length) {
    const c = line.charAt(i);
    if (c === '\\') {
      out += line.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (c !== '`') {
      out += c;
      i++;
      continue;
    }
    const openEnd = runEnd(line, i);
    const width = openEnd - i;
    let close = -1;
    let k = openEnd;
    while (k < line.length) {
      if (line[k] !== '`') {
        k++;
        continue;
      }
      const end = runEnd(line, k);
      if (end - k === width) {
        close = k;
        break;
      }
      k = end;
    }
    if (close === -1) {
      out += line.slice(i, openEnd);
      i = openEnd;
    } else {
      i = close + width;
    }
  }
  return out;
};

/** The line endings CommonMark knows: a carriage return ends a line as a line feed does. */
const LINE_ENDING = /\r\n|\r|\n/;

/** The text with every code span removed, line by line; line endings become line feeds. */
export const stripCodeSpans = (markdown: string): string =>
  markdown.split(LINE_ENDING).map(stripCodeSpansInLine).join('\n');

// The characters linkDestination keeps, plus the one entity it writes.
const KEPT = String.raw`[A-Za-z0-9\-._~/?#=%:+,;@]`;
const LINK_GROUP = new RegExp(String.raw`\[(?:source|Latest digest)\]\((?:${KEPT}|&amp;)*\)`, 'g');

/** The text with every `[source](…)` and `[Latest digest](…)` group removed. */
export const stripLinkGroups = (markdown: string): string => markdown.replace(LINK_GROUP, '');

/** What is left once code spans, then the two fixed link groups, are removed. */
export const inertRemainder = (markdown: string): string =>
  stripLinkGroups(stripCodeSpans(markdown));

const FORBIDDEN: ReadonlyArray<readonly [string, RegExp]> = [
  ['a backtick', /`/],
  ['an @', /@/],
  ['a <', /</],
  ['a !', /!/],
  ['an &', /&/],
  ['http', /http/i],
  ['www.', /www\./i],
];

/**
 * The problems criterion 9 looks for in the remainder: a forbidden character or word, a `#`
 * anywhere but a heading marker at the start of a line, or one of the planted strings. Each
 * problem names its kind and a line or index, never the offending text.
 */
export const inertProblems = (
  markdown: string,
  planted: ReadonlyArray<string> = [],
): ReadonlyArray<string> => {
  const rest = inertRemainder(markdown);
  const problems: string[] = [];
  for (const [label, pattern] of FORBIDDEN) {
    if (pattern.test(rest)) problems.push(`the remainder holds ${label}`);
  }
  rest.split('\n').forEach((line, index) => {
    if (line.replace(/^#{1,6} /, '').includes('#')) {
      problems.push(`line ${String(index + 1)} holds a # that is not a heading marker`);
    }
  });
  planted.forEach((value, index) => {
    if (value.trim() !== '' && rest.includes(value)) {
      problems.push(`planted string ${String(index)} is outside a code span`);
    }
  });
  return problems;
};
