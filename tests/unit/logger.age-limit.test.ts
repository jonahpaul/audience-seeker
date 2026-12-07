// Criterion 7 and rule 8 of docs/decisions/0016, the logger's side (C16): `run_finished` gains
// the optional count `too_old`. It is written like the other counts (a non-negative safe integer
// up to the bound the other counts have, keys in ascending order), it is allowed on `run_finished`
// only, and every other event rejects it. Nothing else of the allow-list changes.
//
// Not settled by the note: whether the formatter itself refuses `too_old: 0`. The note says the
// run writes the field only when above zero; the formatter's answer to a zero is not pinned here.
// Expected lines are written out by hand.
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

describe('too_old on run_finished is accepted as a count (criterion 7)', () => {
  const accepted: ReadonlyArray<readonly [number, string]> = [
    [1, '{"event":"run_finished","too_old":1}'],
    [4, '{"event":"run_finished","too_old":4}'],
    [1_000_000_000, '{"event":"run_finished","too_old":1000000000}'],
  ];
  for (const [value, line] of accepted) {
    it(`prints too_old ${String(value)}`, () => {
      expect(format({ event: 'run_finished', too_old: value })).toBe(line);
    });
  }

  it('prints it with every other field of run_finished, keys in ascending order', () => {
    const fields = {
      too_old: 7,
      stored: 2,
      sources: 3,
      matched: 2,
      items: 20,
      failed: 1,
      event: 'run_finished',
      duration_ms: 1200,
    };
    expect(format(fields)).toBe(
      '{"duration_ms":1200,"event":"run_finished","failed":1,"items":20,"matched":2,"sources":3,"stored":2,"too_old":7}',
    );
  });

  it('gives the same line for the same fields in another order', () => {
    const a = format({ event: 'run_finished', items: 14, too_old: 4, matched: 9 });
    const b = format({ matched: 9, too_old: 4, items: 14, event: 'run_finished' });
    expect(a).toBe(b);
    expect(a).toBe('{"event":"run_finished","items":14,"matched":9,"too_old":4}');
  });

  it('leaves a run_finished line without it exactly as before', () => {
    expect(format({ event: 'run_finished', sources: 3, items: 9, matched: 2, stored: 2 })).toBe(
      '{"event":"run_finished","items":9,"matched":2,"sources":3,"stored":2}',
    );
  });
});

describe('too_old that is not a count is rejected (criterion 7)', () => {
  const bad: ReadonlyArray<readonly [string, unknown]> = [
    ['negative', -1],
    ['fractional', 1.5],
    ['above the upper bound', 1_000_000_001],
    ['the largest safe integer', Number.MAX_SAFE_INTEGER],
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
    ['a date', '2026-02-12T20:00:00.000Z'],
    ['a source id', 'src-wren'],
  ];
  for (const [label, value] of bad) {
    it(`rejects too_old ${label}`, () => {
      expect(format({ event: 'run_finished', too_old: value })).toBe(REJECTED);
      expect(format({ event: 'run_finished', items: 3, too_old: value })).toBe(REJECTED);
    });
  }
});

describe('too_old is allowed on run_finished only (criterion 7)', () => {
  const misplaced: ReadonlyArray<readonly [string, Readonly<Record<string, unknown>>]> = [
    ['run_started', { event: 'run_started' }],
    ['run_started with sources', { event: 'run_started', sources: 3 }],
    ['source_failed', SOURCE_FAILED],
    ['source_failed with duration_ms', { ...SOURCE_FAILED, duration_ms: 12 }],
    ['log_rejected', { event: 'log_rejected' }],
  ];
  for (const [name, base] of misplaced) {
    it(`${name} rejects too_old`, () => {
      expect(format({ ...base, too_old: 2 })).toBe(REJECTED);
    });
  }

  const otherSpellings: ReadonlyArray<string> = [
    'tooOld',
    'too-old',
    'Too_old',
    'too_old ',
    'old',
    'dropped',
    'max_age_days',
  ];
  for (const key of otherSpellings) {
    it(`run_finished rejects ${JSON.stringify(key)}, not the allowed name`, () => {
      expect(format({ event: 'run_finished', [key]: 2 })).toBe(REJECTED);
    });
  }

  it('rejects too_old present as undefined', () => {
    expect(format({ event: 'run_finished', items: 3, too_old: undefined })).toBe(REJECTED);
  });
});
