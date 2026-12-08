// An event's score and status (docs/decisions/0020; contracts C02 and C03, with C13).
//
// Pure: no IO, no clock, no environment access. `today` is always passed in. Nothing here
// reads an entry's text: the wording, attribution, stream and notice of a ScoredItem are
// decided elsewhere (0018) and only counted here. Nothing fills in a date, a place or a class
// (C02): a value that cannot be read counts as unknown.
import type { SourceAuthority, SourceId } from './config.js';
import { isRealDate, isRealMonth, isUtcInstant } from './dates.js';
import type { AttendanceStatus, EventChange, EventRecord } from './events.js';

/** What scoring needs to know about one piece of an event's evidence. */
export interface ScoredItem {
  readonly id: string; // evidence id
  readonly source: SourceId;
  readonly authority: SourceAuthority;
  readonly host: string | null; // host of the entry's address, lower case
  readonly contentHash: string;
  readonly publishedAt: string | null; // an instant
  readonly firstSeen: string; // 'YYYY-MM-DD'
  readonly wording: 'plain' | 'hedged' | 'hypothetical';
  readonly attributed: boolean; // the entry says the organizer announced it
  readonly livestream: boolean; // the entry is a scheduled stream
  readonly notice: 'cancelled' | 'postponed' | null;
}

export interface ScoreContext {
  readonly today: string; // 'YYYY-MM-DD', the run's day
  readonly officeEnds: string | null; // 'YYYY-MM-DD': the first day the office's word no longer counts, or null
}

const CONFIRMED_FROM = 85;
const PROBABLE_FROM = 60;
const CORROBORATED = 70;
const CORROBORATES_FROM = 55;
const MAX_SCORE = 100;

/** Ascending by UTF-16 code unit: the order of the `<` operator on strings. */
const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

// ---------------------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------------------

/**
 * True when the event's date lies wholly before `day` (a real 'YYYY-MM-DD'). A full date
 * counts when it is earlier than `day`. A month counts when its last day is earlier than
 * `day`, which holds exactly when the month is earlier than the month of `day`: 'YYYY-MM'
 * texts sort as their months do, so no month length, year end or leap day comes into it.
 * A date that is neither a real day nor a real month is unknown, and never lies before.
 */
const whollyBefore = (date: string | null, day: string): boolean => {
  if (date === null) return false;
  if (isRealDate(date)) return date < day;
  if (isRealMonth(date)) return date < day.slice(0, 'YYYY-MM'.length);
  return false;
};

/**
 * Rule 2. With no office end the word always counts. Otherwise only an event whose known date
 * lies wholly before the end. An end that is not a real date cannot be placed, so the word
 * does not count: a caller's mistake never raises a score.
 */
const officeCounts = (date: string | null, officeEnds: string | null): boolean => {
  if (officeEnds === null) return true;
  if (!isRealDate(officeEnds)) return false;
  return whollyBefore(date, officeEnds);
};

/** Rule 9. A `today` that is not a real date makes nothing past. */
const isPast = (date: string | null, today: string): boolean =>
  isRealDate(today) && whollyBefore(date, today);

// ---------------------------------------------------------------------------------------
// Scores
// ---------------------------------------------------------------------------------------

/** Rule 1. An authority outside the table (never type-valid) scores 0. */
const baseScore = (item: ScoredItem, date: string | null, context: ScoreContext): number => {
  switch (item.authority) {
    case 'official_office':
      return officeCounts(date, context.officeEnds) ? 100 : 55;
    case 'subject_first_party':
    case 'organizer_first_party':
      return item.livestream ? 90 : 95;
    case 'wire':
      return 75;
    case 'major_news':
      return item.attributed ? 75 : 55;
    case 'permit':
      return 20;
    case 'secondary':
      return 15;
    default:
      return 0;
  }
};

/** Rule 3. Any wording but `hedged` and `hypothetical` takes nothing off. */
const wordingCut = (wording: ScoredItem['wording']): number =>
  wording === 'hedged' ? 30 : wording === 'hypothetical' ? 50 : 0;

/** One entry's score: a whole number from 0 to 100 (rules 1 to 3). */
export const itemScore = (
  item: ScoredItem,
  eventDate: string | null,
  context: ScoreContext,
): number =>
  Math.min(MAX_SCORE, Math.max(0, baseScore(item, eventDate, context) - wordingCut(item.wording)));

/**
 * A host as two entries are compared by it: lower case and without one final dot, so that two
 * spellings of one host are one host. A blank host (empty or only spaces) names no address,
 * so it is unknown, like null (rule 12).
 */
const knownHost = (host: string | null): string | null =>
  host === null || host.trim() === '' ? null : host.toLowerCase().replace(/\.$/, '');

/**
 * Rule 5 with rule 12: different sources, different hosts that are both known, and different
 * content hashes. Symmetric; an entry is never independent of itself.
 */
export const independent = (a: ScoredItem, b: ScoredItem): boolean => {
  const hostA = knownHost(a.host);
  const hostB = knownHost(b.host);
  return (
    a.source !== b.source &&
    hostA !== null &&
    hostB !== null &&
    hostA !== hostB &&
    a.contentHash !== b.contentHash
  );
};

/**
 * Rules 4 to 6: the highest entry score, or 0 with no entries; 70 when it is below 70 and two
 * independent entries that are not permits each score at least 55.
 */
export const eventScore = (
  items: ReadonlyArray<ScoredItem>,
  eventDate: string | null,
  context: ScoreContext,
): number => {
  const scores = items.map((item) => itemScore(item, eventDate, context));
  const highest = scores.reduce((max, value) => Math.max(max, value), 0);
  if (highest >= CORROBORATED) return highest;
  // Rule 6: a permit never corroborates, whatever its score.
  const strong = items.filter(
    (item, index) => item.authority !== 'permit' && (scores[index] ?? 0) >= CORROBORATES_FROM,
  );
  for (let i = 0; i < strong.length; i++) {
    for (let j = i + 1; j < strong.length; j++) {
      const a = strong[i];
      const b = strong[j];
      if (a !== undefined && b !== undefined && independent(a, b)) return CORROBORATED;
    }
  }
  return highest;
};

// ---------------------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------------------

const FIRST_PARTY: ReadonlyArray<SourceAuthority> = [
  'official_office',
  'subject_first_party',
  'organizer_first_party',
];

/**
 * When an entry was published, in milliseconds (rule 8): its instant when that is a UTC
 * instant as evidence stores it ('YYYY-MM-DDTHH:mm:ss.sssZ'); otherwise the start of its
 * first-seen day, midnight UTC. Any other text is not read as an instant, since the platform
 * would read some forms in the local zone. An entry with neither sorts before every other.
 */
const publishedMillis = (item: ScoredItem): number => {
  if (item.publishedAt !== null && isUtcInstant(item.publishedAt)) {
    return Date.parse(item.publishedAt);
  }
  if (isRealDate(item.firstSeen)) return Date.parse(`${item.firstSeen}T00:00:00.000Z`);
  return Number.NEGATIVE_INFINITY;
};

const noticeRank = (notice: ScoredItem['notice']): number =>
  notice === 'postponed' ? 2 : notice === 'cancelled' ? 1 : 0;

/**
 * Rule 8's order: by time, then by evidence id. Two entries with one time and one id (never
 * in an event's evidence) are ordered by notice, so that even then the order of the list does
 * not matter; an entry with a notice counts as the later one.
 */
const byPublication = (x: ScoredItem, y: ScoredItem): number => {
  const tx = publishedMillis(x);
  const ty = publishedMillis(y);
  if (tx !== ty) return tx < ty ? -1 : 1;
  return byCodeUnit(x.id, y.id) || noticeRank(x.notice) - noticeRank(y.notice);
};

/**
 * True for an entry that rule 8 looks at: a first-party entry that carries a notice or is
 * plainly worded. A hedged or hypothetical one without a notice can neither reopen an event
 * nor hide a notice; it still counts toward the score.
 */
const speaksToStatus = (item: ScoredItem): boolean =>
  FIRST_PARTY.includes(item.authority) && (item.notice !== null || item.wording === 'plain');

/** The latest entry rule 8 looks at, or undefined when there is none. */
const latestFirstParty = (items: ReadonlyArray<ScoredItem>): ScoredItem | undefined => {
  let latest: ScoredItem | undefined;
  for (const item of items) {
    if (!speaksToStatus(item)) continue;
    if (latest === undefined || byPublication(item, latest) > 0) latest = item;
  }
  return latest;
};

/**
 * Rules 6 to 9, in their order of precedence: past; the notice of the latest first-party
 * entry that is plain or carries one; lead_only for an event with no entries other than
 * permits (no entries at all included: evidence is required, C03); then the thresholds,
 * applied to the score as given.
 */
export const statusFor = (input: {
  readonly score: number;
  readonly items: ReadonlyArray<ScoredItem>;
  readonly date: string | null;
  readonly today: string;
}): AttendanceStatus => {
  if (isPast(input.date, input.today)) return 'past';
  const notice = latestFirstParty(input.items)?.notice ?? null;
  if (notice !== null) return notice;
  if (input.items.every((item) => item.authority === 'permit')) return 'lead_only';
  if (input.score >= CONFIRMED_FROM) return 'confirmed';
  if (input.score >= PROBABLE_FROM) return 'probable';
  return 'lead_only';
};

/**
 * The event with its score and status brought up to date (rule 10); a change of status is
 * recorded in its history, dated `today`. Only the entries whose id is in the event's evidence
 * count. A `today` that is not a real date could not date the change, and a record holding
 * it could not be stored, so the event comes back unchanged.
 */
export const rescore = (
  event: EventRecord,
  items: ReadonlyArray<ScoredItem>,
  context: ScoreContext,
): EventRecord => {
  if (!isRealDate(context.today)) return event;
  const own = items.filter((item) => event.evidence.includes(item.id));
  const score = eventScore(own, event.date, context);
  const status = statusFor({ score, items: own, date: event.date, today: context.today });
  if (score === event.score && status === event.status) return event;
  if (status === event.status) return { ...event, score };
  const change: EventChange = {
    on: context.today,
    field: 'status',
    from: event.status,
    to: status,
  };
  return { ...event, score, status, changeHistory: [...event.changeHistory, change] };
};

/** True when a person can act on the event now (rule 11). */
export const isActionable = (event: EventRecord): boolean =>
  (event.status === 'confirmed' || event.status === 'probable') &&
  (event.accessClass === 'open_in_person' ||
    event.accessClass === 'ticketed' ||
    event.accessClass === 'registration_required') &&
  event.registrationState !== 'sold_out' &&
  event.registrationState !== 'closed';
