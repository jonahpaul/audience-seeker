// Criterion 11 of docs/decisions/0022 (rule 12, C24): the digest's `## Events` section. Every
// expected line is written out by hand from rules 3, 6 and 12. Records are built in
// tests/support/event-render-checks.ts; every name, place and host is invented.
import { describe, expect, it } from '@effect/vitest';

import type { EventRecord } from '../../src/domain/events.js';
import type { Evidence } from '../../src/domain/records.js';
import type { SourceHealth } from '../../src/domain/health.js';
import {
  digest,
  healthOf,
  makeRecord,
  RECORD_A,
  RECORD_B,
  RECORD_C,
  RECORD_D,
  sectionLines,
} from '../support/dashboard-data.js';
import {
  blocksOf,
  change,
  digestWith,
  eventIdOf,
  headingsOf,
  idsIn,
  idSpan,
  makeEvent,
  type EventDigestInput,
} from '../support/event-render-checks.js';
import { deepFreeze } from '../support/state-checks.js';

const TODAY = '2026-03-14';
const YESTERDAY = '2026-03-13';
const EVENTS = 'Events';

const inputOf = (fields: Partial<EventDigestInput>): EventDigestInput => ({
  today: TODAY,
  evidence: [],
  health: [],
  ...fields,
});

/** Records and health entries from other days only: no digest today without events. */
const QUIET_EVIDENCE: ReadonlyArray<Evidence> = [RECORD_C, makeRecord('98', YESTERDAY)];
const QUIET_HEALTH: ReadonlyArray<SourceHealth> = [
  healthOf('src-001', 'ok', TODAY),
  healthOf('src-004', 'failing', YESTERDAY),
];

/** First seen weeks ago, with history only from other days. */
const OLD_EVENT = makeEvent('c3', {
  title: 'Quay market opening',
  firstSeen: '2026-02-20',
  changeHistory: [change(YESTERDAY, 'status', 'probable', 'confirmed')],
});

/** First seen today: confirmed and actionable, one of its two records given. */
const NEW_EVENT = makeEvent('a1', {
  title: 'Harbor festival talk',
  date: '2026-03-20',
  startTime: '18:30',
  timeZone: 'Etc/UTC',
  venue: 'Lantern Hall',
  city: 'Harborvale',
  eventUrl: 'https://events.harborvale.example/festival-talk',
  accessClass: 'open_in_person',
  registrationState: 'not_applicable',
  status: 'confirmed',
  score: 95,
  firstSeen: TODAY,
  createdFrom: RECORD_A.id,
  evidence: [RECORD_A.id, RECORD_D.id],
});

const NEW_EVENT_BLOCK: ReadonlyArray<string> = [
  `- **2026-03-20** · 18:30 Etc/UTC · confirmed · score 95 · open in person · ${idSpan(NEW_EVENT.id)}`,
  '  - Title: ` Harbor festival talk `',
  '  - Venue: ` Lantern Hall `',
  '  - City: ` Harborvale `',
  '  - Links: [event](https://events.harborvale.example/festival-talk)',
  '  - Evidence: [source](https://quill.harborvale.example/notes?x=1) and 1 more',
];

describe('no events given (criterion 11)', () => {
  it('is null on a quiet day, as today', () => {
    const quiet = inputOf({ evidence: QUIET_EVIDENCE, health: QUIET_HEALTH });
    expect(digestWith(quiet)).toBeNull();
    expect(digestWith({ ...quiet, events: null })).toBeNull();
  });

  it('has no Events section when events are absent or null', () => {
    const input = inputOf({ evidence: [RECORD_A], health: QUIET_HEALTH });
    for (const out of [digestWith(input), digestWith({ ...input, events: null })]) {
      expect(headingsOf(out ?? '')).toEqual(['New records', 'Source changes']);
      expect(out).toBe(digest(input));
    }
  });
});

describe('events given with none new and no change today (criterion 11)', () => {
  it('is null when nothing else happened, as today', () => {
    const quiet = { evidence: QUIET_EVIDENCE, health: QUIET_HEALTH };
    expect(digestWith(inputOf({ ...quiet, events: [] }))).toBeNull();
    expect(digestWith(inputOf({ ...quiet, events: [OLD_EVENT] }))).toBeNull();
  });

  it('adds an Events section that says None. when a record is new', () => {
    const input = inputOf({
      evidence: [RECORD_B, ...QUIET_EVIDENCE, RECORD_A],
      health: QUIET_HEALTH,
    });
    const before = digest(input);
    expect(before).not.toBeNull();
    const out = digestWith(deepFreeze({ ...input, events: [OLD_EVENT] }));
    expect(out).toBe(`${before ?? ''}\n## Events\n\nNone.\n`);
  });

  it('adds an Events section that says None. when only a source changed', () => {
    const input = inputOf({ health: [healthOf('src-009', 'failing', TODAY)] });
    const out = digestWith({ ...input, events: [] }) ?? '';
    expect(headingsOf(out)).toEqual(['New records', 'Source changes', EVENTS]);
    expect(sectionLines(out, EVENTS)).toEqual(['None.']);
  });
});

describe('one new event (criterion 11)', () => {
  it('writes the digest for a day whose only news is an event first seen today', () => {
    const input = inputOf({
      evidence: [RECORD_D, ...QUIET_EVIDENCE],
      health: QUIET_HEALTH,
      events: [OLD_EVENT, NEW_EVENT],
    });
    expect(digestWith(deepFreeze(input))).toBe(
      [
        '> Generated file. Hand edits are overwritten.',
        '',
        '# Digest for 2026-03-14',
        '',
        '## New records',
        '',
        'None.',
        '',
        '## Source changes',
        '',
        'None.',
        '',
        '## Events',
        '',
        ...NEW_EVENT_BLOCK,
        '',
      ].join('\n'),
    );
  });

  it('lists a new event of any status', () => {
    for (const status of ['lead_only', 'cancelled', 'past'] as const) {
      const event = makeEvent('b2', { status, firstSeen: TODAY, date: '2026-03-01' });
      const out = digestWith(inputOf({ events: [event] })) ?? '';
      const heads = blocksOf(sectionLines(out, EVENTS)).map((block) => block[0] ?? '');
      expect(heads, status).toHaveLength(1);
      expect(heads[0]?.endsWith(` · ${idSpan(event.id)}`), status).toBe(true);
    }
  });

  it('does not list an event first seen yesterday or tomorrow', () => {
    for (const firstSeen of [YESTERDAY, '2026-03-15']) {
      const event = makeEvent('b2', { firstSeen });
      expect(digestWith(inputOf({ events: [event] })), firstSeen).toBeNull();
    }
  });

  it('lists every event first seen today', () => {
    const events = [
      makeEvent('b2', { firstSeen: TODAY, date: '2026-04-02' }),
      makeEvent('b1', { firstSeen: TODAY, date: '2026-04-01' }),
      makeEvent('b3', { firstSeen: TODAY, date: null }),
    ];
    const out = digestWith(inputOf({ events })) ?? '';
    const heads = blocksOf(sectionLines(out, EVENTS)).map((block) => block[0] ?? '');
    const listed = events.filter((event) => heads.some((head) => head.endsWith(idSpan(event.id))));
    expect(listed).toHaveLength(3);
    expect(heads).toHaveLength(3);
  });

  it('orders the new events as Upcoming appearances: soonest first, month after its days', () => {
    // Dates run against the id order; a month after every day of it; unknown last; ties by id.
    const events = [
      makeEvent('a1', { firstSeen: TODAY, date: null }),
      makeEvent('a2', { firstSeen: TODAY, date: '2026-04' }),
      makeEvent('a3', { firstSeen: TODAY, date: '2026-04-30' }),
      makeEvent('a6', { firstSeen: TODAY, date: '2026-04-01' }),
      makeEvent('a4', { firstSeen: TODAY, date: '2026-04-01' }),
      makeEvent('a5', { firstSeen: TODAY, date: '2026-03-31' }),
    ];
    const expected = ['a5', 'a4', 'a6', 'a3', 'a2', 'a1'].map(eventIdOf);
    for (const order of [events, [...events].reverse()]) {
      expect(idsIn(digestWith(inputOf({ events: order })) ?? '', EVENTS)).toEqual(expected);
    }
  });
});

describe('no limit in the digest (rule 12, added after the review)', () => {
  it('101 new events give 101 blocks and no And N more. line', () => {
    const heads = Array.from({ length: 101 }, (_, i) => i.toString(16).padStart(3, '0'));
    const events = heads.map((head) => makeEvent(head, { firstSeen: TODAY }));
    const out = digestWith(inputOf({ events: [...events].reverse() })) ?? '';
    expect(idsIn(out, EVENTS)).toEqual(events.map((event) => event.id));
    expect(out).not.toMatch(/^And \d+ more\.$/m);
  });
});

describe('changes (criterion 11)', () => {
  const changed = (history: EventRecord['changeHistory']): EventRecord =>
    makeEvent('c3', { firstSeen: '2026-02-20', changeHistory: history });

  it('one change today: the Events section holds its change line', () => {
    const event = changed([change(TODAY, 'venue', 'Lantern Hall', 'Quay Pavilion')]);
    const out = digestWith(inputOf({ events: [event] }));
    expect(out).not.toBeNull();
    expect(sectionLines(out ?? '', 'New records')).toEqual(['None.']);
    expect(sectionLines(out ?? '', 'Source changes')).toEqual(['None.']);
    expect(sectionLines(out ?? '', EVENTS)).toEqual([
      `- **${TODAY}** · ${idSpan(event.id)} · venue: \` Lantern Hall \` → \` Quay Pavilion \``,
    ]);
  });

  it('a change yesterday is not in today’s digest', () => {
    const event = changed([change(YESTERDAY, 'venue', 'Lantern Hall', 'Quay Pavilion')]);
    expect(digestWith(inputOf({ events: [event] }))).toBeNull();
    const withRecord = digestWith(inputOf({ evidence: [RECORD_A], events: [event] })) ?? '';
    expect(sectionLines(withRecord, EVENTS)).toEqual(['None.']);
  });

  it('only the changes dated today, a null side written unknown', () => {
    const event = changed([
      change('2026-03-08', 'city', null, 'Saltmarsh'),
      change(TODAY, 'city', 'Saltmarsh', null),
      change(YESTERDAY, 'title', 'Quay market', 'Quay market opening'),
    ]);
    const out = digestWith(inputOf({ events: [event] })) ?? '';
    expect(sectionLines(out, EVENTS)).toEqual([
      `- **${TODAY}** · ${idSpan(event.id)} · city: \` Saltmarsh \` → unknown`,
    ]);
  });

  it('the blocks of new events come first, then the change lines', () => {
    const fresh = makeEvent('a1', {
      firstSeen: TODAY,
      changeHistory: [change(TODAY, 'status', 'lead_only', 'confirmed')],
    });
    const old = changed([change(TODAY, 'title', 'Quay market', 'Quay market opening')]);
    const lines = sectionLines(digestWith(inputOf({ events: [old, fresh] })) ?? '', EVENTS);
    const firstChange = lines.findIndex((line) => line.startsWith(`- **${TODAY}** · `));
    expect(lines[0]?.endsWith(` · ${idSpan(fresh.id)}`)).toBe(true);
    expect(lines[0]?.startsWith('- **2026-03-20** · ')).toBe(true);
    expect(lines.slice(firstChange)).toEqual([
      `- **${TODAY}** · ${idSpan(fresh.id)} · status: \` lead_only \` → \` confirmed \``,
      `- **${TODAY}** · ${idSpan(old.id)} · title: \` Quay market \` → \` Quay market opening \``,
    ]);
    expect(lines.slice(1, firstChange).every((line) => line.startsWith('  - '))).toBe(true);
  });
});
