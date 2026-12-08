// Points of docs/decisions/0022 settled while the test author's files were written and not
// pinned there: To confirm with none of the evidence given, the singular count, a month against
// a day of that month in Recently past, an unknown FROM or TO sorted before text, a start time on
// a month-only record, and the exact unknown wording of each slot. Every name and host is
// invented.
import { describe, expect, it } from '@effect/vitest';

import type { EventRecord } from '../../src/domain/events.js';
import { sectionLines } from '../support/dashboard-data.js';
import {
  blockFor,
  CHANGED,
  change,
  dashboardWith,
  digestWith,
  eventIdOf,
  idSpan,
  idsIn,
  LEADS,
  makeEvent,
  PAST,
  sectionBlocks,
  UPCOMING,
  WAITING,
  withRaw,
} from '../support/event-render-checks.js';

const TODAY = '2026-03-14';
const NOT_GIVEN = ['ev-010000000000000000000000', 'ev-020000000000000000000000'];

const render = (events: ReadonlyArray<EventRecord>, today: string = TODAY): string =>
  dashboardWith({ today, evidence: [], health: [], latestDigest: null, events });

describe('settled points of 0022', () => {
  it('To confirm with none of the event’s evidence given reads the second line', () => {
    const event = makeEvent('a1', { status: 'lead_only', evidence: [...NOT_GIVEN] });
    expect(blockFor(render([event]), LEADS, event.id)?.at(-1)).toBe(
      '  - To confirm: a first-party announcement, or a second independent report',
    );
  });

  it('one record is counted 1 record, two are 2 records', () => {
    const one = makeEvent('a1', { evidence: [NOT_GIVEN[0] ?? ''] });
    const two = makeEvent('a2', { evidence: [...NOT_GIVEN] });
    const out = render([one, two]);
    expect(blockFor(out, UPCOMING, one.id)?.at(-1)).toBe('  - Evidence: 1 record');
    expect(blockFor(out, UPCOMING, two.id)?.at(-1)).toBe('  - Evidence: 2 records');
  });

  it('in Recently past a month counts as its last day', () => {
    // Today 2026-03-10: the span is 2026-02-24 to 2026-03-09.
    const events = [
      makeEvent('d4', { status: 'past', date: '2026-02-25' }),
      makeEvent('b2', { status: 'past', date: '2026-02' }),
      makeEvent('c3', { status: 'past', date: '2026-02-27' }),
      makeEvent('a1', { status: 'past', date: '2026-02-28' }),
    ];
    expect(idsIn(render(events, '2026-03-10'), PAST)).toEqual(
      ['a1', 'b2', 'c3', 'd4'].map(eventIdOf),
    );
  });

  it('in Changed an unknown FROM or TO sorts before any text', () => {
    const event = makeEvent('a1', {
      changeHistory: [
        change(TODAY, 'city', 'Saltmarsh', 'Harborvale'),
        change(TODAY, 'city', 'Saltmarsh', null),
        change(TODAY, 'city', null, 'Saltmarsh'),
      ],
    });
    const line = (rest: string): string => `- **${TODAY}** · ${idSpan(event.id)} · city: ${rest}`;
    expect(sectionLines(render([event]), CHANGED)).toEqual([
      line('unknown → ` Saltmarsh `'),
      line('` Saltmarsh ` → unknown'),
      line('` Saltmarsh ` → ` Harborvale `'),
    ]);
  });

  it('a start time on a record dated to the month only is time unknown', () => {
    const event = withRaw(makeEvent('a1', { date: '2026-04' }), {
      startTime: '18:30',
      timeZone: 'Etc/UTC',
    });
    expect(blockFor(render([event]), UPCOMING, event.id)?.[0]).toBe(
      `- **2026-04, day unknown** · time unknown · confirmed · score 90 · access unknown · registration unknown · ${idSpan(event.id)}`,
    );
  });

  it('each slot without its stored form takes its own unknown wording', () => {
    const odd = withRaw(makeEvent('a1', { firstSeen: TODAY }), {
      id: 'evt-123',
      date: 'soon',
      startTime: '25:00',
      status: 'rumour',
      accessClass: 'vip',
      registrationState: 'maybe',
    });
    const zoned = withRaw(makeEvent('a2', { firstSeen: TODAY, startTime: '18:30' }), {
      timeZone: '+05:00',
    });
    const day = digestWith({ today: TODAY, evidence: [], health: [], events: [odd, zoned] }) ?? '';
    const heads = sectionLines(day, 'Events').filter((line) => line.startsWith('- '));
    expect(heads).toEqual([
      `- **2026-03-20** · 18:30, zone unknown · confirmed · score 90 · access unknown · registration unknown · ${idSpan(zoned.id)}`,
      '- **date unknown** · time unknown · unknown · score 90 · access unknown · registration unknown · unknown',
    ]);
  });

  it('two copies of an id with different titles show one A line, in any input order', () => {
    const early = makeEvent('a1', { title: 'Quay market', date: '2026-04' });
    const late = makeEvent('a1', { title: 'Harbor fair', date: '2026-04' });
    const other = makeEvent('b2', { title: 'Quay market day', possibleDuplicateOf: [early.id] });
    const expected = [
      `- Possible duplicates: ${idSpan(early.id)} and ${idSpan(other.id)}`,
      '  - A: 2026-04, day unknown · ` Harbor fair `',
      '  - B: 2026-03-20 · ` Quay market day `',
    ];
    for (const events of [
      [early, late, other],
      [late, early, other],
    ]) {
      expect(sectionBlocks(render(events), WAITING)).toEqual([expected]);
    }
  });
});
