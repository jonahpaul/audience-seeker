// Allow-listed logger, cases of the rules on `-0` and on non-enumerable allowed keys that the
// main formatter tests do not name one by one (C16, spec §3.4).
// Target: docs/decisions/0002-allow-listed-logger.md, the rules "Every own property counts…"
// and "A count of `-0` is accepted and printed as `0`".
// Every value below is invented. Expected lines are written out by hand, not computed.
import { describe, expect, it } from '@effect/vitest';

import { formatLogLine } from '../../src/services/logger.js';

const REJECTED = '{"event":"log_rejected"}';

const SOURCE_FAILED: Readonly<Record<string, unknown>> = {
  event: 'source_failed',
  source: 'src-001',
  adapter: 'feed',
  error_class: 'network',
};

function withHiddenField(base: object, key: string, value: unknown): object {
  return Object.defineProperty(base, key, {
    value,
    enumerable: false,
    writable: true,
    configurable: true,
  });
}

describe('formatLogLine: a count of -0 is accepted and printed as 0', () => {
  // `items` and `duration_ms` on run_finished are covered in logger.format.test.ts.
  const rows: ReadonlyArray<readonly [name: string, input: object, expected: string]> = [
    [
      'sources on run_finished',
      { event: 'run_finished', sources: -0 },
      '{"event":"run_finished","sources":0}',
    ],
    [
      'failed on run_finished',
      { event: 'run_finished', failed: -0 },
      '{"event":"run_finished","failed":0}',
    ],
    [
      'matched on run_finished',
      { event: 'run_finished', matched: -0 },
      '{"event":"run_finished","matched":0}',
    ],
    [
      'stored on run_finished',
      { event: 'run_finished', stored: -0 },
      '{"event":"run_finished","stored":0}',
    ],
    [
      'sources on run_started',
      { event: 'run_started', sources: -0 },
      '{"event":"run_started","sources":0}',
    ],
    [
      'duration_ms on source_failed',
      { ...SOURCE_FAILED, duration_ms: -0 },
      '{"adapter":"feed","duration_ms":0,"error_class":"network","event":"source_failed","source":"src-001"}',
    ],
  ];

  it.each(rows)('accepts %s', (_name, input, expected) => {
    const line = formatLogLine(input);
    expect(line).toBe(expected);
    expect(line).not.toMatch(/:-/);
  });
});

describe('formatLogLine: an allow-listed key defined as non-enumerable is a rule break', () => {
  // A non-enumerable `items` and a non-enumerable `event` are covered in logger.format.test.ts.
  it.each(['source', 'adapter', 'error_class'] as const)(
    'rejects source_failed with a non-enumerable %s holding its valid value',
    (key) => {
      const base = Object.fromEntries(
        Object.entries(SOURCE_FAILED).filter(([name]) => name !== key),
      );
      expect(formatLogLine(withHiddenField(base, key, SOURCE_FAILED[key]))).toBe(REJECTED);
    },
  );

  it('rejects source_failed with a non-enumerable duration_ms', () => {
    expect(formatLogLine(withHiddenField({ ...SOURCE_FAILED }, 'duration_ms', 5))).toBe(REJECTED);
  });

  it('rejects run_started with a non-enumerable sources', () => {
    expect(formatLogLine(withHiddenField({ event: 'run_started' }, 'sources', 4))).toBe(REJECTED);
  });

  it.each(['sources', 'failed', 'matched', 'stored', 'duration_ms'] as const)(
    'rejects run_finished with a non-enumerable %s',
    (key) => {
      expect(formatLogLine(withHiddenField({ event: 'run_finished' }, key, 4))).toBe(REJECTED);
    },
  );

  it('rejects a non-enumerable event on a null-prototype object', () => {
    const fields = withHiddenField(Object.create(null) as object, 'event', 'run_started');
    expect(formatLogLine(fields)).toBe(REJECTED);
  });
});
