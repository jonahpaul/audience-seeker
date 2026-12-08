// Criterion 10 of docs/decisions/0018, rule 13 (C12): a text of 200,000 characters built to
// stress the patterns is read within the suite's normal time, and only its first 20,000
// characters can change the answer.
//
// The cut-off tests use ASCII text with single spaces and no line breaks, so the first 20,000
// characters are the same before and after the text is cleaned. The stress texts measure the
// elapsed time of each reading against a generous bound; a pattern that backtracks on a
// crafted text takes seconds or never returns. Every name is invented.
import { describe, expect, it } from '@effect/vitest';

import {
  CONTEXT,
  dateOf,
  entry,
  LISTING,
  NEUTRAL_TITLE,
  PUBLISHED_DEC_7,
  read,
  signalOf,
  type SignalContext,
} from '../support/signal-checks.js';

const LIMIT = 20_000;
const LENGTH = 200_000;

/** The unit repeated, cut to exactly the given length. */
const fill = (unit: string, length: number): string =>
  unit.repeat(Math.ceil(length / unit.length)).slice(0, length);

const FILLER = 'Boats rest by the pier. ';
const SENTENCE = 'Ilse Varrow will speak at the gala on December 14, 2026.';

/** FILLER up to `start`, then the sentence, then FILLER up to the full length. */
const planted = (start: number, sentence = SENTENCE, length = LENGTH): string => {
  const head = `${fill(FILLER, start - 1)} `;
  const body = `${head}${sentence} `;
  return `${body}${fill(FILLER, length - body.length)}`;
};

describe('only the first 20,000 characters can change the answer', () => {
  it('builds the planted texts as intended', () => {
    // A check of the test's own construction.
    const inside = planted(LIMIT - SENTENCE.length);
    expect(inside.length).toBe(LENGTH);
    expect(inside.slice(LIMIT - SENTENCE.length, LIMIT)).toBe(SENTENCE);
    const outside = planted(LIMIT);
    expect(outside.slice(LIMIT, LIMIT + SENTENCE.length)).toBe(SENTENCE);
  });

  it('reads a date that ends at the 20,000th character', () => {
    expect(dateOf(entry({ text: planted(LIMIT - SENTENCE.length) }))).toBe('2026-12-14');
    expect(dateOf(entry({ text: planted(5_000) }))).toBe('2026-12-14');
  });

  it('does not read the same date when it starts at the 20,001st character or later', () => {
    for (const start of [LIMIT, LIMIT + 1, 20_500, 150_000, LENGTH - SENTENCE.length - 1]) {
      expect(read(entry({ text: planted(start) })), `start ${String(start)}`).toBeNull();
      expect(read(entry({ text: planted(start) }), LISTING), `start ${String(start)}`).toBeNull();
    }
  });

  it('counts the 20,000 characters on the text as given, before cleaning', () => {
    // Runs of white space shrink when the text is cleaned; they still count here.
    const spaced = (start: number) => `x${' '.repeat(start - 1)}${SENTENCE}`;
    expect(read(entry({ text: spaced(LIMIT) }))).toBeNull();
    expect(read(entry({ text: spaced(30_000) }), LISTING)).toBeNull();
    expect(dateOf(entry({ text: spaced(LIMIT - SENTENCE.length) }))).toBe('2026-12-14');
  });

  it('does not let an earlier date after the cut change the chosen date', () => {
    const earlier = 'The reception is on December 9, 2026.';
    const head = `${SENTENCE} `;
    const after = `${head}${fill(FILLER, 24_000)}${earlier} ${fill(FILLER, 96_000)}`;
    expect(dateOf(entry({ text: after }))).toBe('2026-12-14');
    const before = `${head}${fill(FILLER, 9_600)}${earlier} ${fill(FILLER, 96_000)}`;
    expect(dateOf(entry({ text: before }))).toBe('2026-12-09');
  });

  it('does not let an access phrase after the cut change the access class', () => {
    const late = `${SENTENCE} ${fill(FILLER, 30_000)}Seating is press only. Please register now.`;
    expect(signalOf(entry({ text: late })).facts.accessClass).toBe('unknown');
    const early = `${SENTENCE} ${fill(FILLER, 960)}Seating is press only. ${fill(FILLER, 30_000)}`;
    expect(signalOf(entry({ text: early })).facts.accessClass).toBe('press_only');
  });

  it('gives the same answer for a long text and for its first 20,000 characters', () => {
    const texts = [
      planted(LIMIT - SENTENCE.length),
      planted(LIMIT - 10),
      `${SENTENCE} ${fill(`${FILLER}The dinner is on December 9, 2026. Seating is press only. `, LENGTH)}`,
      fill('The gala on December 14, 2026 at 7 pm ET in Harborvale is ticketed. ', LENGTH),
      fill('Ilse Varrow will speak at the gala on Dec. 14 and January 9 in Old Quay. ', LENGTH),
    ];
    for (const [index, text] of texts.entries()) {
      for (const context of [CONTEXT, LISTING]) {
        const full = read(entry({ text }), context);
        const cut = read(entry({ text: text.slice(0, LIMIT) }), context);
        expect(full, `text ${String(index)}`).toEqual(cut);
      }
    }
  });
});

// Texts of exactly 200,000 characters that try to make a pattern backtrack.
const STRESS: ReadonlyArray<readonly [string, string]> = [
  ['digits', fill('0123456789', LENGTH)],
  ['one long number', fill('7', LENGTH)],
  ['slashes and digits', fill('12/', LENGTH)],
  ['dashes and digits', fill('2026-12-', LENGTH)],
  ['dots and digits', fill('3.12.', LENGTH)],
  ['month names', fill('December ', LENGTH)],
  ['month names without spaces', fill('December', LENGTH)],
  ['abbreviated months', fill('Dec. ', LENGTH)],
  ['months and numbers', fill('December 14, ', LENGTH)],
  ['days before months', fill('14 December ', LENGTH)],
  ['ordinals', fill('14th ', LENGTH)],
  ['ranges', fill('14-', LENGTH)],
  ['weekdays and commas', fill('Saturday, ', LENGTH)],
  ['relative words', fill('this next tomorrow ', LENGTH)],
  ['spaces', `gala on December${' '.repeat(LENGTH - 21)} 14 x`],
  ['tabs and line breaks', fill('gala \t\n\r ', LENGTH)],
  ['at at at', fill('at ', LENGTH)],
  ['times', fill('7:30 ', LENGTH)],
  ['colons', fill('7:', LENGTH)],
  ['p.m.', fill('p.m.', LENGTH)],
  ['pm and zones', fill('7 pm ET ', LENGTH)],
  ['nested punctuation', fill('(([[{{<<', LENGTH)],
  ['closing punctuation', fill('.,;:!?)]}>', LENGTH)],
  ['dots', fill('.', LENGTH)],
  ['one letter', fill('a', LENGTH)],
  ['words for an occasion', fill('will speak at the gala ', LENGTH)],
  ['place names', fill('Harborvale Harbor Vale Lantern Hall ', LENGTH)],
  ['place names without spaces', fill('HarborvaleLantern', LENGTH)],
  ['phrases', fill('according to organizers registration closed if she may ', LENGTH)],
  ['many dates', fill('the gala on December 14, 2026 at 7 pm ET in Harborvale. ', LENGTH)],
  ['no sentence end', fill('gala December 14 ', LENGTH)],
];

// A linear reading of 20,000 characters takes a few milliseconds; one pattern that rescans
// the rest of the text from every position takes seconds.
const BOUND_MS = 1_000;

describe('a crafted text of 200,000 characters is read in bounded time', () => {
  for (const [name, text] of STRESS) {
    it(`reads ${name} in bounded time`, () => {
      expect(text.length).toBe(LENGTH);
      for (const context of [CONTEXT, LISTING] as ReadonlyArray<SignalContext>) {
        const item = entry({ title: NEUTRAL_TITLE, text, publishedAt: PUBLISHED_DEC_7 });
        const start = performance.now();
        read(item, context);
        const elapsed = performance.now() - start;
        expect(elapsed, `${name}: ${elapsed.toFixed(0)} ms`).toBeLessThan(BOUND_MS);
      }
    });
  }

  it('reads a text that grows under cleaning in bounded time (added after the review)', () => {
    // U+FDFA becomes 18 characters in compatibility form: 19,900 of them become about
    // 358,000 characters in one sentence. Whether a date at the end of such a sentence is
    // read is not pinned; one at its start is.
    const text = `${SENTENCE.slice(0, -1)} ${'\u{FDFA}'.repeat(19_900)}.`;
    expect(text.length).toBeLessThan(LIMIT);
    const start = performance.now();
    const date = dateOf(entry({ text }));
    const elapsed = performance.now() - start;
    expect(date).toBe('2026-12-14');
    expect(elapsed, `${elapsed.toFixed(0)} ms`).toBeLessThan(BOUND_MS);
  });

  it('reads a crafted title in bounded time', () => {
    for (const [name, text] of STRESS.slice(0, 12)) {
      const item = entry({ title: text.slice(0, LIMIT), text: '' });
      const start = performance.now();
      read(item, LISTING);
      const elapsed = performance.now() - start;
      expect(elapsed, `${name}: ${elapsed.toFixed(0)} ms`).toBeLessThan(BOUND_MS);
    }
  });
});
