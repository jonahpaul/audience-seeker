// The dashboard: one generated Markdown file at the root of the private repository
// (docs/decisions/0005; contracts C24, and the rendering parts of C02 and C12).
//
// Pure: no IO, no clock, no environment access. The output is a function of the input
// alone, and not of the order of its lists, so a run that changes nothing leaves the file
// byte-identical. The only time of day written is the minute of `publishedAt`.
import type { EventRecord } from '../domain/events.js';
import type { SourceHealth } from '../domain/health.js';
import type { Evidence } from '../domain/records.js';
import {
  checkedDate,
  dateLabel,
  dayNumber,
  entryOf,
  healthLines,
  isOk,
  joinBlocks,
  sortEntries,
  type Entry,
} from './entries.js';
import { eventSectionsAfter, eventSectionsBefore, eventViews } from './event-entries.js';

export interface DashboardInput {
  readonly today: string; // 'YYYY-MM-DD' in the configured time zone
  readonly evidence: ReadonlyArray<Evidence>;
  readonly health: ReadonlyArray<SourceHealth>;
  readonly latestDigest: string | null; // 'YYYY-MM-DD' of the newest digest file
  /** Absent or null: no event sections, and the file is as it was before 0022. */
  readonly events?: ReadonlyArray<EventRecord> | null;
}

const NOTICE = '> Generated file. Hand edits are overwritten. Notes go in `docs/`.';
const SECTION_LIMIT = 100;
/** A record first seen this many days before today, or fewer, is new. */
const NEW_DAYS = 6;
/** A record first seen this many days before today, or fewer, is an earlier lead. */
const EARLIER_DAYS = 89;

type Placement = 'new' | 'earlier' | 'older';

/** Where a record goes. One whose `firstSeen` is not a real date is an earlier lead. */
const placementOf = (entry: Entry, today: number | null): Placement => {
  if (entry.firstSeen === null || today === null) return 'earlier';
  const age = today - dayNumber(entry.firstSeen);
  if (age <= NEW_DAYS) return 'new';
  return age <= EARLIER_DAYS ? 'earlier' : 'older';
};

const plural = (count: number, one: string, many: string): string =>
  `${String(count)} ${count === 1 ? one : many}`;

const sectionBlocks = (
  entries: ReadonlyArray<Entry>,
  olderCount: number,
): ReadonlyArray<string> => {
  const sorted = sortEntries(entries);
  const shown = sorted.slice(0, SECTION_LIMIT);
  const blocks: string[] = [shown.length === 0 ? 'None.' : shown.map((e) => e.text).join('\n')];
  const hidden = sorted.length - shown.length;
  if (hidden > 0) blocks.push(`And ${String(hidden)} more.`);
  if (olderCount > 0) {
    blocks.push(
      `${plural(olderCount, 'older record is', 'older records are')} in state/evidence.json.`,
    );
  }
  return blocks;
};

const healthBlocks = (health: ReadonlyArray<SourceHealth>): ReadonlyArray<string> => {
  if (health.length === 0) return ['No source has run yet.'];
  const okCount = health.filter(isOk).length;
  const lines = healthLines(health);
  const summary = `${plural(okCount, 'source', 'sources')} ok.`;
  return lines.length === 0 ? [summary] : [summary, lines.join('\n')];
};

export const renderDashboard = (input: DashboardInput): string => {
  const today = checkedDate(input.today);
  const todayNumber = today === null ? null : dayNumber(today);
  const sections: Record<Placement, Entry[]> = { new: [], earlier: [], older: [] };
  for (const record of input.evidence) {
    const entry = entryOf(record);
    sections[placementOf(entry, todayNumber)].push(entry);
  }

  const digest = checkedDate(input.latestDigest);
  const digestLink = digest === null ? 'No digest yet.' : `[Latest digest](digest/${digest}.md)`;

  // docs/decisions/0022: with events given, their sections come around today's (rule 2).
  const events = input.events ?? null;
  const views = events === null ? null : eventViews(events, input.evidence);

  return joinBlocks([
    NOTICE,
    '# Dashboard',
    `As of ${dateLabel(input.today)}. ${digestLink}`,
    ...(views === null ? [] : eventSectionsBefore(views, today)),
    '## New in the last seven days',
    ...sectionBlocks(sections.new, 0),
    '## Earlier leads',
    ...sectionBlocks(sections.earlier, sections.older.length),
    '## Source health',
    ...healthBlocks(input.health),
    ...(views === null ? [] : eventSectionsAfter(views, today)),
  ]);
};
