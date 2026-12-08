// Criterion 9 of docs/decisions/0025 (rule 10, C12, C24): hostile text in every text field of an
// event, in every history value and in every address leaves nothing live in an alert's title or
// body. The check is 0005's scan of rendered output, as the dashboard's hostile tests use it
// (tests/support/event-render-checks.ts): code spans and the fixed links removed, nothing may
// remain that starts a link, an image, a mention, a heading or HTML. The hostile cases are those
// of 0022's tests. Every user name and host is invented; hosts are under .example.
import { describe, expect, it } from '@effect/vitest';

import type { EventRecord } from '../../src/domain/events.js';
import type { Evidence } from '../../src/domain/records.js';
import {
  alertsWith,
  expectedBodyFor,
  TITLE_DATE,
  TODAY,
  type AlertShape,
} from '../support/alert-checks.js';
import { makeRecord } from '../support/dashboard-data.js';
import {
  change,
  eventIdOf,
  eventInertProblems,
  makeEvent,
  withRaw,
} from '../support/event-render-checks.js';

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
 * One event of each kind, each holding the hostile text in its title, venue, city and organizer,
 * its three addresses, and every history value of the day: the change that makes the alert and
 * entries for every text field and address.
 */
const eventsWith = (
  text: string,
  address: string,
  evidence: ReadonlyArray<Evidence>,
): ReadonlyArray<EventRecord> => {
  const history = [
    change(TODAY, 'title', text, text),
    change(TODAY, 'organizer', text, null),
    change(TODAY, 'event_url', null, address),
    change(TODAY, 'registration_url', address, address),
    change(TODAY, 'livestream_url', address, null),
    change(TODAY, 'event_class', text, text),
  ];
  const moves = [
    change(TODAY, 'venue', text, text),
    change(TODAY, 'city', null, text),
    change(TODAY, 'date', text, text),
    change(TODAY, 'start_time', text, null),
    change(TODAY, 'time_zone', null, text),
  ];
  const fields = {
    title: text,
    venue: text,
    city: text,
    organizer: text,
    eventUrl: address,
    registrationUrl: address,
    livestreamUrl: address,
    evidence: evidence.map((record) => record.id).sort(),
  };
  return [
    makeEvent('a1', {
      ...fields,
      firstSeen: TODAY,
      accessClass: 'ticketed',
      registrationState: 'open',
      changeHistory: [...history, change(TODAY, 'access_class', text, 'ticketed')],
    }),
    makeEvent('a2', {
      ...fields,
      status: 'cancelled',
      date: '2026-04',
      changeHistory: [...history, change(TODAY, 'status', 'confirmed', 'cancelled')],
    }),
    makeEvent('a3', {
      ...fields,
      status: 'postponed',
      date: null,
      changeHistory: [...history, ...moves, change(TODAY, 'status', 'probable', 'postponed')],
    }),
    makeEvent('a4', {
      ...fields,
      status: 'probable',
      accessClass: 'press_only',
      changeHistory: [...history, ...moves],
    }),
  ];
};

/** Every string in the input that holds a token: none may appear outside a code span. */
const plantedIn = (values: ReadonlyArray<string>): ReadonlyArray<string> =>
  values.filter((value) => TOKENS.some((token) => value.includes(token)));

const expectInert = (alert: AlertShape, planted: ReadonlyArray<string>): void => {
  expect(eventInertProblems(alert.title, planted), `${alert.kind} title`).toEqual([]);
  expect(eventInertProblems(alert.body, planted), `${alert.kind} body`).toEqual([]);
};

/** The title is the kind's words and a checked date, and holds no text from the record. */
const expectPlainTitle = (alert: AlertShape, texts: ReadonlyArray<string>): void => {
  const found = /^(?:Open to attend|Cancelled|Postponed|Changed): (.*)$/.exec(alert.title);
  expect(found, alert.kind).not.toBeNull();
  expect(found?.[1] ?? '').toMatch(TITLE_DATE);
  expect(alert.title).not.toMatch(/[\r\n\u{2028}\u{2029}]/u);
  for (const text of texts) {
    if (text.trim() !== '') expect(alert.title.includes(text), alert.kind).toBe(false);
  }
};

describe('hostile text stays inert (criterion 9)', () => {
  it('the scan finds a token written outside a code span in a title or a body line', () => {
    expect(eventInertProblems('Cancelled: Talk @quill-fan', ['Talk @quill-fan'])).not.toEqual([]);
    expect(eventInertProblems('Open to attend: <img src=x>', [])).not.toEqual([]);
    expect(eventInertProblems('Key: ` alert-0 `', [])).toEqual([]);
  });

  HOSTILE.forEach((text, i) => {
    const address = ADDRESSES[i % ADDRESSES.length] ?? '';
    it(`case ${String(i)}: in every text field, history value and address`, () => {
      const plain = evidenceFor(i + 50, 'https://notes.harborvale.example/n');
      const evidence = [evidenceFor(i, address), plain];
      const events = eventsWith(text, address, evidence);
      const alerts = alertsWith({ today: TODAY, events, evidence });
      // One alert of each kind, so every kind of title and body was scanned.
      expect(alerts.map((alert) => alert.kind)).toEqual([
        'actionable',
        'cancelled',
        'postponed',
        'moved',
      ]);
      const planted = plantedIn([text, address]);
      for (const alert of alerts) {
        expectInert(alert, planted);
        expectPlainTitle(alert, [text]);
        const event = events.find((candidate) => candidate.id === alert.eventId);
        if (event === undefined) throw new Error('an alert for an event that was not given');
        expect(alert.body).toBe(expectedBodyFor(alert.kind, event, alert.day, evidence));
      }
    });
  });

  it('the title never holds the record’s title, venue or city, even plain text', () => {
    const fields = { title: 'Brindle', venue: 'Fernhollow', city: 'Quayside' };
    const events = eventsWith('x', 'https://events.harborvale.example/e', []).map((event) => ({
      ...event,
      ...fields,
    }));
    const alerts = alertsWith({ today: TODAY, events, evidence: [] });
    expect(alerts).toHaveLength(4);
    for (const alert of alerts) expectPlainTitle(alert, Object.values(fields));
  });

  it('an id holding hostile text gives no alert, and nothing of it is written', () => {
    const text = 'evt-@quill-fan <b>y</b> [z](https://lure.harborvale.example/)';
    const events = eventsWith('Harbor talk', 'https://events.harborvale.example/e', []);
    const hostile = events.map((event) => withRaw(event, { id: text }));
    expect(alertsWith({ today: TODAY, events: hostile, evidence: [] })).toEqual([]);
    const mixed = [...hostile, makeEvent('b1', { firstSeen: TODAY, accessClass: 'ticketed' })];
    const alerts = alertsWith({ today: TODAY, events: mixed, evidence: [] });
    expect(alerts.map((alert) => alert.eventId)).toEqual([eventIdOf('b1')]);
    for (const alert of alerts) {
      expect(alert.body).not.toContain('quill-fan');
      expectInert(alert, [text]);
    }
  });

  it('fields cast to hostile values of the wrong kind are written unknown, never live', () => {
    const text = 'x @quill-fan <b>y</b> [z](https://lure.harborvale.example/) # w';
    const base = makeEvent('a1', {
      firstSeen: TODAY,
      accessClass: 'open_in_person',
      registrationState: 'not_applicable',
      startTime: '18:30',
      timeZone: 'Etc/UTC',
    });
    const events = [
      withRaw(base, {
        date: text,
        startTime: text,
        timeZone: text,
        score: text,
        changeHistory: [{ on: TODAY, field: text, from: text, to: text }],
        possibleDuplicateOf: [text],
        evidence: [text],
      }),
      withRaw(makeEvent('a2', { accessClass: 'press_only' }), {
        timeZone: text,
        startTime: '18:30',
        changeHistory: [
          { on: TODAY, field: 'venue', from: text, to: text },
          { on: TODAY, field: text, from: text, to: text },
        ],
      }),
      withRaw(makeEvent('a3', { status: 'cancelled' }), {
        registrationState: text,
        changeHistory: [
          { on: TODAY, field: 'status', from: 'confirmed', to: 'cancelled' },
          { on: TODAY, field: 'title', from: text, to: text },
        ],
      }),
    ];
    let alerts: ReadonlyArray<AlertShape> = [];
    expect(() => {
      alerts = alertsWith({ today: TODAY, events, evidence: [] });
    }).not.toThrow();
    expect(alerts.map((alert) => alert.kind)).toEqual(['actionable', 'cancelled', 'moved']);
    for (const alert of alerts) {
      expectInert(alert, [text]);
      expectPlainTitle(alert, [text]);
    }
    expect(alerts[0]?.title).toBe('Open to attend: date unknown');
  });
});
