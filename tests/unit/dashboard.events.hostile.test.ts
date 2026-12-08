// Criterion 9 of docs/decisions/0022 (rule 10, C12, C24): hostile text in every text field of an
// event and in every history value, and hostile addresses, leave nothing live in the dashboard
// or the digest. The check is 0005's scan of rendered output (tests/support/markdown-scan.ts):
// code spans and the fixed links removed, nothing may remain that starts a link, an image, a
// mention, a heading or HTML. The hostile cases are those of 0005's and 0014's tests. Every user
// name and host is invented; hosts are under .example.
import { describe, expect, it } from '@effect/vitest';

import type { EventRecord } from '../../src/domain/events.js';
import type { Evidence } from '../../src/domain/records.js';
import { makeRecord, sectionLines } from '../support/dashboard-data.js';
import {
  ACT,
  CHANGED,
  change,
  dashboardWith,
  destinationOf,
  digestWith,
  eventIdOf,
  eventInertProblems,
  idsIn,
  LEADS,
  linkDestinations,
  makeEvent,
  PAST,
  UPCOMING,
  WAITING,
  withRaw,
} from '../support/event-render-checks.js';
import { inertProblems } from '../support/markdown-scan.js';

const TODAY = '2026-03-14';

/** Tokens that must never be live outside a code span. */
const TOKENS: ReadonlyArray<string> = [
  '@quill-fan',
  '\u{FF20}lantern-crew',
  '#42',
  'GH-7',
  '<img src=x>',
  '</details>',
  '<!-- x -->',
  '![pic](https://lure.harborvale.example/p.png)',
  '[click](https://lure.harborvale.example/)',
  '<https://lure.harborvale.example>',
  'https://lure.harborvale.example/x',
  'www.lure.example',
  '&#64;quill',
  '&lt;b&gt;',
  '```',
  '\\`',
  'javascript:x',
  ':lantern:',
];

/** Each token inside text that also breaks lines, opens a heading or a quote, or a table cell. */
const WRAPPERS: ReadonlyArray<(token: string) => string> = [
  (token) => `Talk ${token} at the quay`,
  (token) => `\n# Heading ${token}`,
  (token) => `${token}\r\n> quoted`,
  (token) => `a | ${token} | b`,
  (token) => `\`${token}\``,
  (token) => `${token}\u{2028}## Act now`,
];

const HOSTILE: ReadonlyArray<string> = TOKENS.map((token, i) => {
  const wrap = WRAPPERS[i % WRAPPERS.length];
  return wrap === undefined ? token : wrap(token);
});

/** Addresses: hostile text inside an accepted address, and addresses the link function refuses. */
const ADDRESSES: ReadonlyArray<string> = [
  'https://lure.harborvale.example/a](https://lure.example/b)',
  'https://lure.harborvale.example/![x](https://lure.example/p.png)',
  'https://lure.harborvale.example/<b>x</b>?q=`a`&r=@quill-fan',
  'https://lure.harborvale.example/\n# Heading',
  'javascript:alert(1)',
  'https://reader@lure.harborvale.example/',
  'data:text/html,<b>x</b>',
  '[click](https://lure.harborvale.example/)',
  '@quill-fan',
];

const evidenceFor = (n: number, url: string): Evidence =>
  makeRecord(`e${String(n).padStart(2, '0')}`, TODAY, { url, title: 'Harbor notice' });

/**
 * One event in every section, each holding the hostile text in its title, venue, city and
 * organizer, its history values, and its three addresses.
 */
const eventsWith = (
  text: string,
  address: string,
  evidence: ReadonlyArray<Evidence>,
): ReadonlyArray<EventRecord> => {
  const fields = {
    title: text,
    venue: text,
    city: text,
    organizer: text,
    eventUrl: address,
    registrationUrl: address,
    livestreamUrl: address,
    firstSeen: TODAY,
    evidence: evidence.map((record) => record.id).sort(),
    changeHistory: [
      change(TODAY, 'title', text, text),
      change(TODAY, 'venue', text, null),
      change(TODAY, 'event_url', null, address),
    ],
  };
  return [
    makeEvent('a1', { ...fields, accessClass: 'ticketed', registrationState: 'open' }),
    makeEvent('a2', { ...fields, status: 'lead_only', possibleDuplicateOf: [eventIdOf('a1')] }),
    makeEvent('a3', { ...fields, status: 'past', date: '2026-03-10' }),
    makeEvent('a4', { ...fields, status: 'postponed', date: '2026-04' }),
  ];
};

/** Every string in the input that holds a token: none may appear outside a code span. */
const plantedIn = (values: ReadonlyArray<string>): ReadonlyArray<string> =>
  values.filter((value) => TOKENS.some((token) => value.includes(token)));

/** The dashboard for today, with no health entries and no digest yet. */
const page = (evidence: ReadonlyArray<Evidence>, events: ReadonlyArray<EventRecord>): string =>
  dashboardWith({ today: TODAY, evidence, health: [], latestDigest: null, events });

const expectInert = (markdown: string, planted: ReadonlyArray<string>): void => {
  expect(eventInertProblems(markdown, planted)).toEqual([]);
};

describe('hostile text stays inert (criterion 9)', () => {
  it('the scan finds a token written outside a code span in an event line', () => {
    // The scan itself, on a line the renderer must never write.
    const line = '- **2026-03-20** · time unknown · confirmed · score 90 · Talk @quill-fan';
    expect(eventInertProblems(line, ['Talk @quill-fan'])).not.toEqual([]);
    expect(eventInertProblems('  - Links: [event](https://a.example/a b)', [])).not.toEqual([]);
    expect(eventInertProblems('  - Links: [click](https://a.example/x)', [])).not.toEqual([]);
    expect(eventInertProblems('  - Links: [event](https://a.example/x)', [])).toEqual([]);
    expect(inertProblems('  - Links: [event](https://a.example/x)', [])).not.toEqual([]);
  });

  HOSTILE.forEach((text, i) => {
    const address = ADDRESSES[i % ADDRESSES.length] ?? '';
    it(`case ${String(i)}: in every text field, history value and address`, () => {
      const plain = evidenceFor(i + 50, 'https://notes.harborvale.example/n');
      const evidence = [evidenceFor(i, address), plain];
      const events = eventsWith(text, address, evidence);
      const planted = plantedIn([text, address]);
      const out = page(evidence, events);
      // Every section holds something, so every kind of line was scanned.
      for (const heading of [ACT, UPCOMING, LEADS, PAST]) {
        expect(idsIn(out, heading).length, heading).toBeGreaterThan(0);
      }
      expect(sectionLines(out, WAITING)).not.toEqual(['None.']);
      expect(sectionLines(out, CHANGED)).not.toEqual(['None.']);
      expectInert(out, planted);
      const day = digestWith({ today: TODAY, evidence, health: [], events });
      expect(day).not.toBeNull();
      expectInert(day ?? '', planted);
    });
  });

  for (const address of ADDRESSES) {
    it(`the address ${JSON.stringify(address)} is a link to its destination, or left out`, () => {
      const evidence = [evidenceFor(1, address)];
      const events = eventsWith('Harbor festival talk', address, evidence);
      const out = page(evidence, events);
      const allowed = destinationOf(address);
      for (const target of linkDestinations(out)) expect(target).toBe(allowed);
      if (allowed === null) {
        expect(out).toContain('  - Links: no link');
        expect(out).not.toContain('[event]');
        expect(out).not.toContain('[source]');
      } else {
        expect(out).toContain(
          `  - Links: [event](${allowed}) · [registration](${allowed}) · [livestream](${allowed})`,
        );
      }
      expectInert(out, plantedIn([address]));
    });
  }

  it('fields cast to hostile values of the wrong kind are written unknown, never live', () => {
    const text = 'x @quill-fan <b>y</b> [z](https://lure.harborvale.example/) # w';
    const valid = makeEvent('a1', { startTime: '18:30', timeZone: 'Etc/UTC', firstSeen: TODAY });
    const events = [
      withRaw(valid, {
        id: text,
        status: text,
        date: text,
        startTime: text,
        timeZone: text,
        accessClass: text,
        registrationState: text,
        score: text,
        changeHistory: [{ on: TODAY, field: text, from: text, to: text }],
        possibleDuplicateOf: [text],
        evidence: [text],
      }),
      withRaw(makeEvent('a2', { firstSeen: TODAY }), {
        timeZone: text,
        startTime: '18:30',
        accessClass: text,
        registrationState: text,
        score: text,
        changeHistory: [{ on: TODAY, field: text, from: text, to: text }],
        possibleDuplicateOf: [text, eventIdOf('a1')],
      }),
    ];
    const planted = [text];
    const out = page([], events);
    expectInert(out, planted);
    const day = digestWith({ today: TODAY, evidence: [], health: [], events });
    expectInert(day ?? '', planted);
  });
});
