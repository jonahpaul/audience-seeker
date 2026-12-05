// Allow-listed logger and the `rate_limited` class (C16): docs/decisions/0012, rule 2 and
// acceptance criterion 2. The oracle in logger.property.test.ts writes out the 0002 list and so
// never generates `rate_limited`; this property covers it. A `source_failed` line with
// `error_class: "rate_limited"` and any valid other fields is printed exactly, keys in ascending
// order, and passes the run tests' allow-list check.
// Seed and run count come from tests/support/pbt.ts; fast-check prints both on failure.
import { describe, expect, it } from '@effect/vitest';
import fc from 'fast-check';

import { formatLogLine } from '../../src/services/logger.js';
import { pbtParams } from '../support/pbt.js';
import { allowListViolation } from '../support/run-layers.js';

const SOURCE_ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const MAX_COUNT = 1_000_000_000;
const ID_32 = 'abcdefghij-abcdefghij-abcdefghij';

const isSourceId = (value: string): boolean =>
  value.length >= 2 && value.length <= 32 && SOURCE_ID.test(value);

const idPartArb = fc.stringMatching(/^[a-z0-9]{1,6}$/);
const sourceIdArb = fc
  .oneof(
    fc.constantFrom('ab', 'src-001', ID_32),
    fc.array(idPartArb, { minLength: 1, maxLength: 4 }).map((parts) => parts.join('-')),
  )
  .filter(isSourceId);
const countArb = fc.oneof(fc.integer({ min: 0, max: MAX_COUNT }), fc.constantFrom(0, 1, MAX_COUNT));

const rateLimitedArb = fc.record(
  {
    event: fc.constant('source_failed'),
    source: sourceIdArb,
    adapter: fc.constantFrom('json-api', 'feed', 'page'),
    error_class: fc.constant('rate_limited'),
    duration_ms: countArb,
  },
  { requiredKeys: ['event', 'source', 'adapter', 'error_class'] },
);

/** The expected line: sorted keys, no whitespace. */
const canonicalLine = (record: Readonly<Record<string, unknown>>): string => {
  const keys = Object.keys(record).sort();
  const parts = keys.map((key) => `${JSON.stringify(key)}:${JSON.stringify(record[key])}`);
  return `{${parts.join(',')}}`;
};

describe('formatLogLine and rate_limited (0012, criterion 2)', () => {
  it('prints a source_failed line with rate_limited exactly, and it passes the allow-list', () => {
    fc.assert(
      fc.property(rateLimitedArb, (record) => {
        const line = formatLogLine(record);
        expect(line).toBe(canonicalLine(record));
        expect(line).toContain('"error_class":"rate_limited"');
        expect(allowListViolation(line)).toBeNull();
      }),
      pbtParams(),
    );
  });
});
