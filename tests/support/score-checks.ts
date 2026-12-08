// Shared builders for the event-score tests (docs/decisions/0020). They read only the public
// interface of src/domain/event-score.ts and src/domain/events.ts. Every value is invented;
// hosts are under .example.
import type { SourceAuthority } from '../../src/domain/config.js';
import type { ScoreContext, ScoredItem } from '../../src/domain/event-score.js';
import {
  attachEvidence,
  createEvent,
  type EventChange,
  type EventFacts,
  type EventRecord,
} from '../../src/domain/events.js';
import type { Evidence } from '../../src/domain/records.js';
import { asSourceId } from './config-checks.js';
import { UNKNOWN_FACTS } from './event-checks.js';
import { deepFreeze } from './state-checks.js';

export const TODAY = '2026-12-07';

/** A day after TODAY, so no event dated with it is past. */
export const LATER_DAY = '2026-12-14';

/** No office end: the office's word always counts. */
export const CONTEXT: ScoreContext = deepFreeze({ today: TODAY, officeEnds: null });

export const ALL_AUTHORITIES: ReadonlyArray<SourceAuthority> = [
  'official_office',
  'subject_first_party',
  'organizer_first_party',
  'wire',
  'major_news',
  'secondary',
  'permit',
];

export const FIRST_PARTY: ReadonlyArray<SourceAuthority> = [
  'official_office',
  'subject_first_party',
  'organizer_first_party',
];

/** An evidence id: 'ev-' and 24 lowercase hex digits. Larger n sorts later. */
export const evId = (n: number): string => `ev-${n.toString(16).padStart(24, '0')}`;

/** A content hash: 64 lowercase hex digits. */
export const hashOf = (n: number): string => n.toString(16).padStart(64, '0');

/** A wire entry, plain, published on 2026-12-01; every test changes what it needs. */
const ITEM_DEFAULTS: ScoredItem = {
  id: evId(1),
  source: asSourceId('src-wire-1'),
  authority: 'wire',
  host: 'wire.harborvale.example',
  contentHash: hashOf(1),
  publishedAt: '2026-12-01T09:00:00.000Z',
  firstSeen: '2026-12-01',
  wording: 'plain',
  attributed: false,
  livestream: false,
  notice: null,
};

export const scored = (overrides: Partial<ScoredItem> = {}): ScoredItem =>
  deepFreeze({ ...ITEM_DEFAULTS, ...overrides });

/**
 * The n-th of a set of entries that are pairwise independent: each its own id, source,
 * host and content hash.
 */
export const distinctItem = (n: number, overrides: Partial<ScoredItem> = {}): ScoredItem =>
  scored({
    id: evId(n),
    source: asSourceId(`src-${String(n)}`),
    host: `feed${String(n)}.harborvale.example`,
    contentHash: hashOf(n),
    ...overrides,
  });

/** A major_news entry that does not say the organizer announced it: 55 when plain. */
export const report = (n: number, overrides: Partial<ScoredItem> = {}): ScoredItem =>
  distinctItem(n, { authority: 'major_news', attributed: false, ...overrides });

/** A permit entry: 20 when plain. */
export const permit = (n: number, overrides: Partial<ScoredItem> = {}): ScoredItem =>
  distinctItem(n, { authority: 'permit', ...overrides });

const evidenceFor = (id: string): Evidence => ({
  id,
  source: asSourceId('src-1'),
  authority: 'major_news',
  itemKey: `item-${id}`,
  url: null,
  title: 'Harbor festival talk',
  publishedAt: null,
  firstSeen: '2026-11-30',
  match: 'name',
  excerpt: 'Mara Quill will speak at the Lantern Hall.',
  contentHash: hashOf(0),
});

/** The id of the evidence that creates an event when it has no items of its own. */
export const LONE_EVIDENCE = evId(0xfff);

/**
 * A record built with the real functions: created from the first item (or LONE_EVIDENCE when
 * there are none), with every item's id attached, then given the stored fields.
 */
export const eventFor = (
  items: ReadonlyArray<ScoredItem>,
  facts: Partial<EventFacts> = {},
  stored: Partial<Pick<EventRecord, 'status' | 'score' | 'changeHistory'>> = {},
): EventRecord => {
  const [first, ...rest] = items;
  const created = createEvent(
    deepFreeze({
      evidence: evidenceFor(first === undefined ? LONE_EVIDENCE : first.id),
      facts: { ...UNKNOWN_FACTS, ...facts },
      today: '2026-11-30',
    }),
  );
  let event = deepFreeze(created);
  for (const item of rest) event = deepFreeze(attachEvidence(event, item.id));
  return deepFreeze({ ...event, ...stored });
};

/** The one history entry a change of status adds. */
export const statusChange = (on: string, from: string, to: string): EventChange => ({
  on,
  field: 'status',
  from,
  to,
});
