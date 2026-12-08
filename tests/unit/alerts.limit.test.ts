// The cap on a body's change lines: docs/decisions/0025, "Added with the alerts file (0026, part
// A)". A body shows at most ten change lines, in their order, then a paragraph of its own,
// `And N more.`, as the dashboard writes it (0022, "Lists"); the key still holds every change of
// the day. The delivery script refuses a body over 60,000 characters (0026, part B, rule 2), so a
// body of long values must stay under that.
//
// The expected bodies come from the shared helper (tests/support/alert-checks.ts), which builds
// them from the dashboard's own block and change lines. Each test also counts the change lines
// and reads the more-line literally. Every name, place and host is invented.
import { describe, expect, it } from '@effect/vitest';

import type { EventRecord } from '../../src/domain/events.js';
import {
  alertsWith,
  CHANGE_LINE_LIMIT,
  changesFor,
  dashboardChangeLines,
  EARLIER,
  expectedBodyFor,
  expectedKey,
  keyLine,
  TODAY,
  type AlertShape,
} from '../support/alert-checks.js';
import { change, idSpan, makeEvent } from '../support/event-render-checks.js';
import { deepFreeze } from '../support/state-checks.js';

/** A short venue name, numbered so that the dashboard's order is the order of the entries. */
const shortVenue = (i: number): string => `Pier shelter ${String(i).padStart(3, '0')}`;

/** A 2,000-character address, numbered likewise. */
const longAddress = (i: number): string =>
  `https://hall.harborvale.example/rooms/${String(i).padStart(3, '0')}/`.padEnd(2000, 'a');

/**
 * A confirmed event open to attend, first seen long before the span, whose venue changed `count`
 * times today: one `moved` alert today, whose body lists the day's entries.
 */
const movedTimes = (count: number, valueOf: (i: number) => string = shortVenue): EventRecord => {
  const history = Array.from({ length: count }, (_, i) =>
    change(TODAY, 'venue', valueOf(i), valueOf(i + 1)),
  );
  return makeEvent('c1', {
    accessClass: 'open_in_person',
    registrationState: 'not_applicable',
    firstSeen: EARLIER,
    venue: valueOf(count),
    changeHistory: history,
  });
};

const onlyAlert = (event: EventRecord): AlertShape => {
  const alerts = alertsWith(deepFreeze({ today: TODAY, events: [event], evidence: [] }));
  expect(alerts).toHaveLength(1);
  const [alert] = alerts;
  if (alert === undefined) throw new Error('expected one alert');
  expect(alert.kind).toBe('moved');
  return alert;
};

/** The change lines of the event's day in a body: list items that start with the day. */
const changeLinesIn = (body: string, event: EventRecord): ReadonlyArray<string> => {
  const head = `- **${TODAY}** · ${idSpan(event.id)} · `;
  return body.split('\n').filter((line) => line.startsWith(head));
};

describe('a body shows at most ten change lines', () => {
  it('helper check: the limit is ten, and the dashboard lists all eleven entries', () => {
    expect(CHANGE_LINE_LIMIT).toBe(10);
    expect(dashboardChangeLines(movedTimes(11), TODAY)).toHaveLength(11);
  });

  it('ten entries on the day: ten change lines, and no more-line', () => {
    const event = movedTimes(10);
    const alert = onlyAlert(event);
    expect(alert.body).toBe(expectedBodyFor('moved', event, TODAY, []));
    expect(changeLinesIn(alert.body, event)).toEqual(dashboardChangeLines(event, TODAY));
    expect(changeLinesIn(alert.body, event)).toHaveLength(10);
    expect(alert.body).not.toContain('more.');
    expect(alert.body.endsWith(`\n\n${keyLine(alert.key)}\n`)).toBe(true);
  });

  it('eleven entries: the first ten lines in their order, then `And 1 more.` on its own', () => {
    const event = movedTimes(11);
    const alert = onlyAlert(event);
    const all = dashboardChangeLines(event, TODAY);
    expect(alert.body).toBe(expectedBodyFor('moved', event, TODAY, []));
    expect(changeLinesIn(alert.body, event)).toEqual(all.slice(0, 10));
    expect(alert.body).not.toContain(all[10] ?? 'the eleventh line');
    expect(alert.body).toContain(`${all[9] ?? ''}\n\nAnd 1 more.\n\n${keyLine(alert.key)}\n`);
    expect(alert.body.endsWith(`\n\nAnd 1 more.\n\n${keyLine(alert.key)}\n`)).toBe(true);
  });

  it('twenty-five entries: ten lines, then `And 15 more.`', () => {
    const event = movedTimes(25);
    const alert = onlyAlert(event);
    expect(alert.body).toBe(expectedBodyFor('moved', event, TODAY, []));
    expect(changeLinesIn(alert.body, event)).toHaveLength(10);
    expect(alert.body.endsWith(`\n\nAnd 15 more.\n\n${keyLine(alert.key)}\n`)).toBe(true);
  });

  it('the key is the same recipe over every entry of the day, the hidden ones included', () => {
    const event = movedTimes(11);
    const alert = onlyAlert(event);
    const changes = changesFor('moved', event, TODAY);
    expect(changes).toHaveLength(11);
    expect(alert.key).toBe(expectedKey('moved', event.id, TODAY, changes));
    const shownOnly = expectedKey('moved', event.id, TODAY, changes.slice(0, 10));
    expect(alert.key).not.toBe(shownOnly);
  });
});

describe('a body of long values stays under the delivery script’s limit', () => {
  for (const count of [11, 30]) {
    it(`${String(count)} entries of 2,000-character addresses: under 60,000 characters`, () => {
      const event = movedTimes(count, longAddress);
      expect(longAddress(0)).toHaveLength(2000);
      const alert = onlyAlert(event);
      expect(alert.body).toBe(expectedBodyFor('moved', event, TODAY, []));
      expect(alert.body.length).toBeLessThan(60_000);
      expect(changeLinesIn(alert.body, event)).toHaveLength(10);
      const more = `And ${String(count - 10)} more.`;
      expect(alert.body.endsWith(`\n\n${more}\n\n${keyLine(alert.key)}\n`)).toBe(true);
    });
  }
});
