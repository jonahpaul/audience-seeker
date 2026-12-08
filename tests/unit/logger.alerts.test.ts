// Rule 6 of docs/decisions/0026, part A, the logger's side (C16): `run_finished` gains the
// optional count `alerts`, the number of alerts in the file. It is written like the other counts
// (a non-negative whole number, keys in ascending order), allowed on `run_finished` only, and
// every other event rejects it. A run with events on and nothing due writes `alerts: 0`, so a zero
// is a count here. The upper bound is the one every other count has (0016's tests pin it for
// `too_old`). Expected lines are written out by hand.
import { describe, expect, it } from '@effect/vitest';

import { formatLogLine } from '../../src/services/logger.js';

const REJECTED = '{"event":"log_rejected"}';

const format = (fields: unknown): string => formatLogLine(fields);

const SOURCE_FAILED: Readonly<Record<string, unknown>> = {
  event: 'source_failed',
  source: 'src-wren',
  adapter: 'feed',
  error_class: 'network',
};

describe('alerts on run_finished is accepted as a count', () => {
  const accepted: ReadonlyArray<readonly [number, string]> = [
    [0, '{"alerts":0,"event":"run_finished"}'],
    [1, '{"alerts":1,"event":"run_finished"}'],
    [200, '{"alerts":200,"event":"run_finished"}'],
    [1_000_000_000, '{"alerts":1000000000,"event":"run_finished"}'],
  ];
  for (const [value, line] of accepted) {
    it(`prints alerts ${String(value)}`, () => {
      expect(format({ event: 'run_finished', alerts: value })).toBe(line);
    });
  }

  it('prints it with the other counts of run_finished, keys in ascending order', () => {
    const fields = {
      stored: 2,
      events_changed: 1,
      sources: 3,
      alerts: 4,
      matched: 2,
      items: 20,
      failed: 1,
      events: 6,
      event: 'run_finished',
      duration_ms: 1200,
    };
    expect(format(fields)).toBe(
      '{"alerts":4,"duration_ms":1200,"event":"run_finished","events":6,"events_changed":1,"failed":1,"items":20,"matched":2,"sources":3,"stored":2}',
    );
  });

  it('gives the same line for the same fields in another order', () => {
    const a = format({ event: 'run_finished', items: 14, alerts: 2, matched: 9 });
    const b = format({ matched: 9, alerts: 2, items: 14, event: 'run_finished' });
    expect(a).toBe(b);
    expect(a).toBe('{"alerts":2,"event":"run_finished","items":14,"matched":9}');
  });

  it('leaves a run_finished line without it exactly as before', () => {
    expect(format({ event: 'run_finished', sources: 3, items: 9, matched: 2, stored: 2 })).toBe(
      '{"event":"run_finished","items":9,"matched":2,"sources":3,"stored":2}',
    );
  });
});

describe('alerts that is not a non-negative whole number is rejected', () => {
  const bad: ReadonlyArray<readonly [string, unknown]> = [
    ['negative', -1],
    ['fractional', 1.5],
    ['above the upper bound of the other counts', 1_000_000_001],
    ['an unsafe integer', 2 ** 53],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['-Infinity', Number.NEGATIVE_INFINITY],
    ['a numeric string', '4'],
    ['a bigint', 4n],
    ['null', null],
    ['undefined', undefined],
    ['a boolean', true],
    ['an array', [4]],
    ['an object with valueOf', { valueOf: () => 4 }],
    ['an alert key', 'alert-0123456789abcdef01234567'],
    ['an alert title', 'Open to attend: 2026-03-28'],
  ];
  for (const [label, value] of bad) {
    it(`rejects alerts ${label}`, () => {
      expect(format({ event: 'run_finished', alerts: value })).toBe(REJECTED);
      expect(format({ event: 'run_finished', items: 3, alerts: value })).toBe(REJECTED);
    });
  }
});

describe('alerts is allowed on run_finished only', () => {
  const misplaced: ReadonlyArray<readonly [string, Readonly<Record<string, unknown>>]> = [
    ['run_started', { event: 'run_started' }],
    ['run_started with sources', { event: 'run_started', sources: 3 }],
    ['source_failed', SOURCE_FAILED],
    ['source_failed with duration_ms', { ...SOURCE_FAILED, duration_ms: 12 }],
    ['log_rejected', { event: 'log_rejected' }],
  ];
  for (const [name, base] of misplaced) {
    it(`${name} rejects alerts`, () => {
      expect(format({ ...base, alerts: 2 })).toBe(REJECTED);
    });
  }

  const otherSpellings: ReadonlyArray<string> = [
    'Alerts',
    'alert',
    'alerts ',
    'alerts_sent',
    'alert_count',
    'alertsCount',
  ];
  for (const name of otherSpellings) {
    it(`run_finished rejects ${JSON.stringify(name)}, not the allowed name`, () => {
      expect(format({ event: 'run_finished', [name]: 2 })).toBe(REJECTED);
    });
  }
});
