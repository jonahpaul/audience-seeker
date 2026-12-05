// Seeded properties for docs/decisions/0005: codeSpan (criterion 2), linkDestination
// (criterion 4), stability (criterion 8) and hostile text in the dashboard and the digest
// (criteria 9 and 11). Seed and run count come from tests/support/pbt.ts. Every check on the
// Markdown goes through the independent scanner in tests/support/markdown-scan.ts. Hostile
// tokens use invented user names and hosts under .example only.
import { describe, expect, it } from '@effect/vitest';
import fc from 'fast-check';

import type { SourceAuthority } from '../../src/domain/config.js';
import type { HealthState, SourceHealth } from '../../src/domain/health.js';
import type { Evidence } from '../../src/domain/records.js';
import { cleanText } from '../../src/domain/subject.js';
import { codeSpan, linkDestination } from '../../src/notify/markdown.js';
import {
  addDays,
  dashboard,
  digest,
  evidenceId,
  healthOf,
  makeRecord,
  type DashboardInputShape,
} from '../support/dashboard-data.js';
import {
  backtickRuns,
  inertProblems,
  longestBacktickRun,
  stripCodeSpans,
} from '../support/markdown-scan.js';
import { pbtParams } from '../support/pbt.js';
import { asUnknown } from '../support/state-checks.js';

const TODAY = '2026-03-14';

const span = (text: string): string => {
  const value = asUnknown(codeSpan(text));
  if (typeof value !== 'string') throw new Error('codeSpan did not return a string');
  return value;
};

const destination = (url: string): string | null => {
  const value = asUnknown(linkDestination(url));
  if (value !== null && typeof value !== 'string') {
    throw new Error('linkDestination did not return a string or null');
  }
  return value;
};

/** Tokens that must never be live outside a code span. Each planted string holds one. */
const PLANTED_TOKENS: ReadonlyArray<string> = [
  '@quill-fan',
  '\u{FF20}lantern-crew',
  '#42',
  'GH-7',
  'a1b2c3d4e5f',
  '<img src=x>',
  '</details>',
  '<!-- x -->',
  '![pic](https://lure.example/p.png)',
  '[click](https://lure.example/)',
  '<https://lure.example>',
  'https://lure.example/x',
  'www.lure.example',
  '&#64;quill',
  '&lt;b&gt;',
  '```',
  '\\`',
  'javascript:x',
  ':lantern:',
];

const FILLER: ReadonlyArray<string> = [
  '`',
  '``',
  '````',
  '|',
  '\\',
  '\n',
  '\r\n',
  '\t',
  '  ',
  '\u{2028}',
  '\u{200B}',
  '\u{202E}',
  '\u{FEFF}',
  '\u{FF40}',
  ')',
  '](',
  '[',
  '**',
  '> ',
  '- ',
  '# ',
  '\u{0}',
  'Mara Quill',
];

/** The token with the filler after it, or before it. */
const assemble = (parts: readonly [string, ReadonlyArray<string>, boolean]): string => {
  const [token, filler, first] = parts;
  return first ? token + filler.join('') : filler.join('') + token;
};

const fillerPart = fc.oneof(fc.constantFrom(...FILLER), fc.string({ maxLength: 3 }));
const fillerParts = fc.array(fillerPart, { maxLength: 4 });
const plantedParts = fc.tuple(fc.constantFrom(...PLANTED_TOKENS), fillerParts, fc.boolean());

/** A hostile string: one planted token with filler before or after it. */
const hostileText: fc.Arbitrary<string> = plantedParts.map(assemble);

const SPAN_CHARS = fc.constantFrom('`', 'a', ' ', '\n', '|', '\\', '\u{FF40}');
const padWithX = ([n, rest]: readonly [number, string]): string => 'x'.repeat(n) + rest;
const longText = fc.tuple(fc.integer({ min: 1190, max: 1210 }), hostileText).map(padWithX);

describe('codeSpan (criterion 2)', () => {
  const anyText = fc.oneof(
    fc.string({ unit: 'binary', maxLength: 40 }),
    hostileText,
    fc.string({ unit: SPAN_CHARS, maxLength: 30 }),
    longText,
  );

  it('is unknown, or one inert span holding the cleaned text', () => {
    fc.assert(
      fc.property(anyText, (text) => {
        const out = span(text);
        const cleaned = cleanText(text);
        if (cleaned === '') {
          expect(out).toBe('unknown');
          return;
        }
        expect(out).not.toMatch(/[\n\r]/);
        const fence = /^`+/.exec(out)?.[0] ?? '';
        expect(fence.length).toBeGreaterThan(0);
        expect(out.startsWith(`${fence} `)).toBe(true);
        expect(out.endsWith(` ${fence}`)).toBe(true);
        const inner = out.slice(fence.length + 1, out.length - fence.length - 1);
        expect(backtickRuns(inner)).not.toContain(fence.length);
        expect(fence.length).toBe(longestBacktickRun(inner) + 1);
        expect(stripCodeSpans(out)).toBe('');
        const points = Array.from(cleaned);
        const cut = `${points.slice(0, 1199).join('')}\u{2026}`;
        expect(inner).toBe(points.length <= 1200 ? cleaned : cut);
      }),
      pbtParams(),
    );
  });
});

const KEPT_CHAR = /^[A-Za-z0-9\-._~/?#=%:+,;@]$/;
const KEPT_OR_AMP = /^(?:[A-Za-z0-9\-._~/?#=%:+,;@]|&amp;)*$/;

const parse = (url: string): URL | null => {
  try {
    return new URL(url);
  } catch {
    return null;
  }
};

// Encoding a character the parser leaves alone, such as '(', changes the serialized text
// but not the address. Both sides are compared with every escape of a printable ASCII
// character outside the kept set decoded, so only such escapes are treated as equal.
const decodeAdded = (href: string): string =>
  href.replace(/%([0-9A-Fa-f]{2})/g, (sequence, hex: string) => {
    const c = String.fromCharCode(Number.parseInt(hex, 16));
    return /^[\x20-\x7E]$/.test(c) && !KEPT_CHAR.test(c) ? c : sequence;
  });

const URL_CHARS: ReadonlyArray<string> = [
  ...'()[]`"\'<>!& |*_\\%#?@:;=+,~{}$aZ0-./'.split(''),
  '\u{E9}',
  '\u{1F30A}',
  '\n',
  '\t',
];

const urlChar = fc.oneof(
  fc.constantFrom(...URL_CHARS),
  fc.string({ unit: 'binary', minLength: 1, maxLength: 1 }),
);
const part = fc.string({ unit: urlChar, maxLength: 30 });

interface AddressParts {
  readonly scheme: string;
  readonly host: string;
  readonly path: string;
  readonly query: string;
  readonly hash: string;
}

const joinAddress = (p: AddressParts): string =>
  `${p.scheme}://${p.host}/${p.path}?${p.query}#${p.hash}`;

const addressParts = fc.record({
  scheme: fc.constantFrom('http', 'https', 'HTTPS'),
  host: fc.constantFrom(
    'news.harborvale.example',
    'News.Harborvale.EXAMPLE',
    'caf\u{E9}.example',
    'lantern.example:8080',
  ),
  path: part,
  query: part,
  hash: part,
});

const longPath = (n: number): string => `https://news.harborvale.example/${'a'.repeat(n)}(`;
const longAddress = fc.integer({ min: 1950, max: 2050 }).map(longPath);
const address = fc.oneof(addressParts.map(joinAddress), longAddress);

describe('linkDestination (criterion 4)', () => {
  it('accepts exactly the acceptable addresses and keeps them, in kept characters', () => {
    fc.assert(
      fc.property(address, (input) => {
        const out = destination(input);
        const parsed = parse(input);
        const acceptable =
          parsed !== null &&
          (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
          parsed.username === '' &&
          parsed.password === '' &&
          parsed.href.length <= 2000;
        expect(out !== null).toBe(acceptable);
        if (out === null || parsed === null) return;
        expect(out).toMatch(KEPT_OR_AMP);
        const back = parse(out.replaceAll('&amp;', '&'));
        expect(back).not.toBeNull();
        expect(decodeAdded(back?.href ?? '')).toBe(decodeAdded(parsed.href));
      }),
      pbtParams(),
    );
  });
});

// Valid records and health entries for the stability properties.
const SOURCES: ReadonlyArray<string> = ['src-001', 'src-002', 'src-010', 'src-9'];
const AUTHORITIES: ReadonlyArray<SourceAuthority> = [
  'official_office',
  'subject_first_party',
  'organizer_first_party',
  'wire',
  'major_news',
  'secondary',
  'permit',
];
const STATES: ReadonlyArray<HealthState> = ['ok', 'failing', 'format_changed'];

const dateRange = (from: number, to: number): ReadonlyArray<string> =>
  Array.from({ length: to - from + 1 }, (_, i) => addDays(TODAY, from + i));

// Four instants only, so equal publishedAt values, and the id tie-break, are common.
const atHour = (hour: number): string =>
  new Date(Date.UTC(2026, 2, 8) + hour * 3_600_000).toISOString();
const PUBLISHED = fc.option(fc.integer({ min: 0, max: 3 }).map(atHour), { nil: null });

const hex6 = (n: number): string => n.toString(16).padStart(6, '0');

/** Records with distinct ids, first seen on one of the given dates. */
const recordsOn = (dates: ReadonlyArray<string>): fc.Arbitrary<ReadonlyArray<Evidence>> => {
  const body = fc.record({
    source: fc.constantFrom(...SOURCES),
    authority: fc.constantFrom(...AUTHORITIES),
    match: fc.constantFrom<Evidence['match']>('name', 'role_title'),
    url: fc.constantFrom(
      null,
      'https://news.harborvale.example/a',
      'https://news.harborvale.example/b?x=1&y=2',
      'http://club.harborvale.example/(c)',
    ),
    title: fc.constantFrom('Harbor festival', 'Quill`s visit', '', 'A | B', '@quill-fan #4'),
    excerpt: fc.constantFrom('Mara Quill spoke.', 'Mara ```Quill```', '<b>Mara Quill</b>'),
    publishedAt: PUBLISHED,
    firstSeen: fc.constantFrom(...dates),
  });
  const pair = fc.tuple(fc.integer({ min: 0, max: 0xffffff }), body);
  const entries = fc.uniqueArray(pair, { selector: ([n]) => n, maxLength: 25 });
  return entries.map((list) =>
    list.map(([n, { firstSeen, ...fields }]) => makeRecord(hex6(n), firstSeen, fields)),
  );
};

const healthEntry = fc.record({
  source: fc.constantFrom(...SOURCES, 'src-003'),
  state: fc.constantFrom(...STATES),
  since: fc.constantFrom(...dateRange(-20, 0)),
});
const healthEntries = fc.uniqueArray(healthEntry, { selector: (e) => e.source, maxLength: 5 });
const healthList: fc.Arbitrary<ReadonlyArray<SourceHealth>> = healthEntries.map((list) =>
  list.map((e) => healthOf(e.source, e.state, e.since)),
);

const latest = fc.constantFrom(null, TODAY, '2026-03-13');

/** A permutation of the items driven by generated keys; equal keys reverse the order. */
const permute = <T>(items: ReadonlyArray<T>, keys: ReadonlyArray<number>): ReadonlyArray<T> =>
  items
    .map((item, i) => ({ item, i, key: keys[i] ?? 0 }))
    .sort((a, b) => a.key - b.key || b.i - a.i)
    .map((entry) => entry.item);

const keys = fc.array(fc.integer({ min: 0, max: 5 }), { maxLength: 30 });

// Few dates, on and around the section boundaries, so records often share a firstSeen.
const FEW_DATES = [3, 0, -3, -6, -7, -50, -89, -90, -120].map((days) => addDays(TODAY, days));

describe('stability (criterion 8)', () => {
  it('the same input gives the same bytes, in any order of evidence and health', () => {
    fc.assert(
      fc.property(
        recordsOn(FEW_DATES),
        healthList,
        latest,
        keys,
        keys,
        (evidence, health, latestDigest, evidenceKeys, healthKeys) => {
          const input: DashboardInputShape = { today: TODAY, evidence, health, latestDigest };
          const out = dashboard(input);
          expect(dashboard(input)).toBe(out);
          const shuffled = {
            ...input,
            evidence: permute(evidence, evidenceKeys),
            health: permute(health, healthKeys),
          };
          expect(dashboard(shuffled)).toBe(out);
          expect(digest(shuffled)).toBe(digest(input));
          expect(out.endsWith('\n')).toBe(true);
          expect(out.endsWith('\n\n')).toBe(false);
          expect(out).not.toMatch(/[ \t]$/m);
        },
      ),
      pbtParams(),
    );
  });

  it('moving today by a day inside the same boundaries changes only the As of line', () => {
    // With today 2026-03-14 and then 2026-03-15, each pool stays in one section for both:
    // new from today-5 on (03-09 is six days before 03-15), earlier from today-88 to today-7,
    // older up to today-90.
    const pools = [...dateRange(-5, 4), ...dateRange(-88, -7), ...dateRange(-200, -90)];
    fc.assert(
      fc.property(recordsOn(pools), healthList, latest, (evidence, health, latestDigest) => {
        const before = dashboard({ today: TODAY, evidence, health, latestDigest }).split('\n');
        const after = dashboard({ today: '2026-03-15', evidence, health, latestDigest });
        const afterLines = after.split('\n');
        expect(afterLines.length).toBe(before.length);
        const asOf = before.findIndex((line) => line.startsWith('As of '));
        const differing = before.flatMap((line, i) => (line === afterLines[i] ? [] : [i]));
        expect(differing).toEqual([asOf]);
        const expected = before[asOf]?.replace('As of 2026-03-14. ', 'As of 2026-03-15. ');
        expect(afterLines[asOf]).toBe(expected);
      }),
      pbtParams(),
    );
  });
});

const KNOWN_INSTANT = '2026-03-13T18:30:00.000Z';

const hostileDate = fc.oneof(
  hostileText,
  hostileText.map((h) => `2026-03-14${h}`),
  hostileText.map((h) => `${h}2026-03-14`),
);
const hostileUrl = fc.oneof(
  hostileText,
  hostileText.map((h) => `https://lure.example/${h}`),
  hostileText.map((h) => `https://news.harborvale.example/?q=${h}`),
);
const either = <T>(valid: fc.Arbitrary<T>): fc.Arbitrary<T | string> =>
  fc.oneof(valid, hostileText);

// Every field may be hostile, cast past the types where they are narrower.
const hostileRecord = fc.record({
  id: either(fc.constant(evidenceId('77'))),
  source: either(fc.constantFrom(...SOURCES)),
  authority: either(fc.constantFrom(...AUTHORITIES)),
  itemKey: hostileText,
  url: fc.oneof(fc.constant(null), hostileUrl),
  title: hostileText,
  publishedAt: fc.oneof(fc.constant(null), fc.constant(KNOWN_INSTANT), hostileDate),
  firstSeen: fc.oneof(fc.constant(TODAY), fc.constant('2026-03-01'), hostileDate),
  match: either(fc.constantFrom('name', 'role_title')),
  excerpt: hostileText,
  contentHash: either(fc.constant('5e'.repeat(32))),
});
const hostileHealth = fc.record({
  source: either(fc.constantFrom(...SOURCES)),
  state: either(fc.constantFrom(...STATES)),
  since: fc.oneof(fc.constant(TODAY), hostileDate),
});

/** Every string in the input that holds a planted token. */
const plantedIn = (value: unknown, out: string[] = []): string[] => {
  if (typeof value === 'string') {
    if (PLANTED_TOKENS.some((token) => value.includes(token))) out.push(value);
  } else if (Array.isArray(value)) {
    const items: ReadonlyArray<unknown> = value;
    for (const item of items) plantedIn(item, out);
  } else if (typeof value === 'object' && value !== null) {
    for (const child of Object.values(value)) plantedIn(child, out);
  }
  return out;
};

describe('hostile text stays inert (criteria 9 and 11)', () => {
  it('leaves nothing live outside code spans and the fixed links', () => {
    fc.assert(
      fc.property(
        fc.array(hostileRecord, { maxLength: 6 }),
        fc.array(hostileHealth, { maxLength: 4 }),
        fc.oneof(fc.constant(null), fc.constant(TODAY), hostileDate),
        (records, entries, latestDigest) => {
          const evidence = records as unknown as ReadonlyArray<Evidence>;
          const health = entries as unknown as ReadonlyArray<SourceHealth>;
          const planted = plantedIn([records, entries, latestDigest]);
          const out = dashboard({ today: TODAY, evidence, health, latestDigest });
          expect(inertProblems(out, planted)).toEqual([]);
          const day = digest({ today: TODAY, evidence, health });
          if (day !== null) expect(inertProblems(day, planted)).toEqual([]);
        },
      ),
      pbtParams(),
    );
  });
});
