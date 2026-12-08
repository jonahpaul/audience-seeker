// The bounds of the alerts file: docs/decisions/0026, "Added after the review (part A)". An alert
// whose body is over 60,000 characters is left out, and at most 200 alerts are written, the first
// 200 in the order given. A body that long cannot come from a run once 0025 caps the change lines,
// so the bound is pinned here, on the pure function. Every value is invented.
import { describe, expect, it } from '@effect/vitest';

import { type AlertEntry, writableAlerts } from '../../src/domain/alerts-file.js';

const alertOf = (n: number, bodyLength = 40): AlertEntry => {
  const key = `alert-${n.toString(16).padStart(24, '0')}`;
  return {
    key,
    kind: 'actionable',
    eventId: `evt-${String(n)}`,
    day: '2031-07-01',
    title: 'Open to attend: 2031-07-04',
    body: `Key: ${key}\n`.padEnd(bodyLength, 'x'),
  };
};

const keysOf = (alerts: ReadonlyArray<AlertEntry>): ReadonlyArray<string> =>
  alerts.map((alert) => alert.key);

describe('writableAlerts', () => {
  // Catches a size check that is missing, or that drops the alerts after the long one too.
  it('leaves out a body of 60,001 characters and keeps the others in their order', () => {
    const long = alertOf(2, 60_001);
    expect(long.body).toHaveLength(60_001);
    const input = [alertOf(1), long, alertOf(3), alertOf(4)];
    expect(keysOf(writableAlerts(input))).toEqual(keysOf([alertOf(1), alertOf(3), alertOf(4)]));
  });

  // Catches an off-by-one: `<` where `<=` is meant.
  it('keeps a body of exactly 60,000 characters', () => {
    const edge = alertOf(1, 60_000);
    expect(edge.body).toHaveLength(60_000);
    expect(writableAlerts([edge])).toEqual([edge]);
  });

  // Catches a missing count bound, an off-by-one in it, and keeping the last 200 instead.
  it('of 201 alerts keeps the first 200, in their order', () => {
    const input = Array.from({ length: 201 }, (_, i) => alertOf(i));
    const kept = writableAlerts(input);
    expect(kept).toHaveLength(200);
    expect(keysOf(kept)).toEqual(keysOf(input.slice(0, 200)));
  });

  // Catches a count bound applied before the size check, which would write fewer than it may.
  it('counts the 200 after leaving out a long body', () => {
    const input = [alertOf(0, 60_001), ...Array.from({ length: 200 }, (_, i) => alertOf(i + 1))];
    expect(keysOf(writableAlerts(input))).toEqual(keysOf(input.slice(1)));
  });

  // Catches a function that changes or copies what it keeps rather than passing it through.
  it('keeps every field of each alert as given', () => {
    const input = [alertOf(1), alertOf(2)];
    const kept = writableAlerts(input);
    expect(kept[0]).toBe(input[0]);
    expect(kept[1]).toBe(input[1]);
  });
});
