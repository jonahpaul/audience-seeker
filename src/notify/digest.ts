// The day's digest, `digest/YYYY-MM-DD.md` (docs/decisions/0005; contracts C24, and the
// rendering parts of C02 and C12).
//
// Pure: no IO, no clock, no environment access. It depends on the stored state and `today`
// alone, so rendering it again on the same day with unchanged state gives the same bytes.
import type { SourceHealth } from '../domain/health.js';
import type { Evidence } from '../domain/records.js';
import { checkedDate, entryOf, healthLines, joinBlocks, sortEntries } from './entries.js';

const NOTICE = '> Generated file. Hand edits are overwritten.';

/** The day's digest, or null when nothing changed that day. */
export const renderDigest = (input: {
  readonly today: string;
  readonly evidence: ReadonlyArray<Evidence>;
  readonly health: ReadonlyArray<SourceHealth>;
}): string | null => {
  // A `today` that is not a real date names no day, so there is nothing to write.
  const today = checkedDate(input.today);
  if (today === null) return null;

  const entries = sortEntries(
    input.evidence.map(entryOf).filter((entry) => entry.firstSeen === today),
  );
  const changes = healthLines(input.health.filter((entry) => checkedDate(entry.since) === today));
  if (entries.length === 0 && changes.length === 0) return null;

  return joinBlocks([
    NOTICE,
    `# Digest for ${today}`,
    '## New records',
    entries.length === 0 ? 'None.' : entries.map((entry) => entry.text).join('\n'),
    '## Source changes',
    changes.length === 0 ? 'None.' : changes.join('\n'),
  ]);
};
