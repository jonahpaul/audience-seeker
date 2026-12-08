// The date library's caveats in docs/decisions/0018 ("The date library and its caveats", and
// "Added after the review") that the tables in event-signal.{dates,details,bounds}.test.ts do
// not already guard: the exact pin, the English entry point only, proposals that are not
// passed through (an assumed day, a day computed from the reference, a swapped day and
// month), the reference it is always given, and the limits on what reaches it: one sentence,
// the first 20,000 characters, and at most 20,000 characters after cleaning. Every name is
// invented.
import { readFileSync } from 'node:fs';

import { afterEach, describe, expect, it, vi } from '@effect/vitest';
import { strict } from 'chrono-node/en';

import {
  CONTEXT,
  entry,
  LISTING,
  PUBLISHED_DEC_7,
  read,
  RUN_NOW,
  signalOf,
  type SignalContext,
} from '../support/signal-checks.js';

const source = (path: string): string =>
  readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

const WIDE: SignalContext = { ...CONTEXT, windowDays: 730 };

/** Every call the reader makes to the strict reader while `run` runs. */
const callsDuring = (run: () => void): ReadonlyArray<ReadonlyArray<unknown>> => {
  const spy = vi.spyOn(strict, 'parse');
  try {
    run();
    return [...spy.mock.calls];
  } finally {
    spy.mockRestore();
  }
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the pin and the entry point', () => {
  it('pins chrono-node at exactly 2.10.3 in dependencies', () => {
    const manifest = JSON.parse(source('package.json')) as {
      readonly dependencies: Readonly<Record<string, string>>;
    };
    expect(manifest.dependencies['chrono-node']).toBe('2.10.3');
  });

  it('imports the English entry point and nothing else from the package', () => {
    const text = source('src/domain/event-signal.ts');
    const specifiers = Array.from(
      text.matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g),
      (match) => match[1],
    ).filter((specifier) => specifier?.startsWith('chrono-node'));
    expect(specifiers).toEqual(['chrono-node/en']);
  });
});

describe('a proposal of the library is never passed through', () => {
  const sentence = (tail: string) =>
    entry({ text: `Ilse Varrow will speak at the gala ${tail}.`, publishedAt: PUBLISHED_DEC_7 });

  it('gives no date when the library assumed the day ("2027 January")', () => {
    expect(read(sentence('in 2027 January'), WIDE)).toBeNull();
  });

  it('drops a day the library computed from another ("3 days after December 20, 2026")', () => {
    expect(read(sentence('3 days after December 20, 2026'), WIDE)).toBeNull();
    expect(read(sentence('2 weeks after December 14, 2026'), WIDE)).toBeNull();
  });

  it('drops a day the library read before a short year in typographic quotes', () => {
    // The library reads "December 14" and leaves "’27" aside; the year it names is not read.
    expect(read(sentence('on December 14 \u201927'), WIDE)).toBeNull();
    expect(read(sentence('on Dec. 14, \u201827'), WIDE)).toBeNull();
  });

  it('never surfaces a day and month the library swapped, for any a/b with a above 12', () => {
    for (let a = 13; a <= 31; a++) {
      for (let b = 1; b <= 12; b++) {
        for (const written of [`${a}/${b}`, `${a}/${b}/2027`]) {
          expect(read(sentence(`on ${written}`), WIDE), written).toBeNull();
        }
      }
    }
  });
});

describe('abbreviated weekday names are day words (added after the second review)', () => {
  // The rows of event-signal.details.test.ts pin "Sat." and "Thurs"; this is the note's full list.
  const ABBREVIATIONS = ['Mon', 'Tue', 'Tues', 'Wed', 'Thu', 'Thur', 'Thurs', 'Fri', 'Sat', 'Sun'];
  for (const name of ABBREVIATIONS) {
    it(`gives no time when "${name}" names another day, with or without a full stop`, () => {
      for (const written of [name, `${name}.`]) {
        const text = `The gala is December 14; a rehearsal is ${written} at 2 p.m.`;
        expect(signalOf(entry({ text })).facts.startTime, written).toBeNull();
      }
    });
  }
});

describe('what reaches the library', () => {
  it('is always given the reference instant and the configured zone as an offset', () => {
    const text = 'Ilse Varrow will speak at the gala on December 14, 2026.';
    const published = callsDuring(() => read(entry({ text, publishedAt: PUBLISHED_DEC_7 })));
    const unknown = callsDuring(() => read(entry({ text, publishedAt: null })));
    const tokyo = callsDuring(() => read(entry({ text }), { ...CONTEXT, timeZone: 'Asia/Tokyo' }));
    const references = (calls: ReadonlyArray<ReadonlyArray<unknown>>) =>
      calls.map(([, reference]) => {
        const { instant, timezone } = reference as { instant: Date; timezone: unknown };
        return [instant.getTime(), timezone];
      });
    expect(references(published)).toEqual([[Date.parse(PUBLISHED_DEC_7), -480]]);
    expect(references(unknown)).toEqual([[RUN_NOW, -480]]);
    expect(references(tokyo)).toEqual([[RUN_NOW, 540]]);
  });

  it('is given one sentence per call', () => {
    const text =
      'The gala is on December 14, 2026. The reception is on December 20.\n' +
      'Doors open at 6:30 p.m. Harborvale hosts the dinner on Dec. 21.';
    const calls = callsDuring(() => read(entry({ text }), LISTING));
    expect(calls.map(([piece]) => piece)).toEqual([
      'The gala is on December 14, 2026.',
      'The reception is on December 20.',
      'Doors open at 6:30 p.m. Harborvale hosts the dinner on Dec. 21.',
    ]);
  });

  it('never sees a character past the 20,000th, even inside one long sentence', () => {
    // Double spaces shrink under cleaning, so only the cut before cleaning keeps it out.
    const head = 'Ilse Varrow will speak at the gala on December 14, 2026 and ';
    const filler = 'then  the  boats  rest  by  the  pier  and  '.repeat(1_000);
    const text = `${head}${filler.slice(0, 20_000 - head.length)}Zebrafin on January 9 ${filler}`;
    expect(text.indexOf('Zebrafin')).toBe(20_000);
    const calls = callsDuring(() => read(entry({ text }), LISTING));
    expect(calls.length).toBeGreaterThan(0);
    for (const [piece] of calls) {
      expect(typeof piece === 'string' && piece.length <= 20_000).toBe(true);
      expect(String(piece)).not.toContain('Zebrafin');
    }
  });

  it('never gets a sentence whole that grows past 20,000 characters under cleaning', () => {
    // U+FDFA becomes 18 characters in compatibility form: 1,200 of them become 21,600.
    const head = 'Ilse Varrow will speak at the gala on December 14, 2026 ';
    const text = `${head}${'\u{FDFA}'.repeat(1_200)} Zebrafin on January 9.`;
    expect(text.length).toBeLessThan(20_000);
    const calls = callsDuring(() => read(entry({ text }), LISTING));
    expect(calls.length).toBeGreaterThan(0);
    for (const [piece] of calls) {
      expect(typeof piece === 'string' && piece.length <= 20_000).toBe(true);
      expect(String(piece)).not.toContain('Zebrafin');
    }
  });
});
