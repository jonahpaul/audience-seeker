// Matching sightings to events (docs/decisions/0019; contracts C04, C05 and C06, with C02 for
// unknown values and C12 for fetched text).
//
// Pure: no IO, no clock, no environment access. `today` is always passed in. Fetched text is
// only compared, never read for meaning: a title is split into words, an address is parsed by
// the platform's URL parser, and a city is compared without regard to letter case. Every step
// is linear in the length of the text.
//
// A sighting is one entry that announces an occasion. applySightings groups the stored events
// and a run's sightings (rule 5), turns each group into one event with 0017's functions
// (rule 6), and lists the pairs a person has to decide (rule 7). It reads no facts out of an
// entry, scores nothing and stores nothing.
import { encodeCanonical } from './canonical.js';
import { isRealDate, isRealMonth, isUtcInstant } from './dates.js';
import { parseHttpUrl } from './decoding.js';
import {
  attachEvidence,
  createEvent,
  encodeEventsFile,
  mergeAll,
  updateEvent,
  type EventFacts,
  type EventRecord,
} from './events.js';
import { EVIDENCE_ID_SHAPE, isStorableUrl, type Evidence } from './records.js';
import { cleanText } from './text.js';

/** One entry that announces an occasion: its stored evidence record and the facts read from it. */
export interface Sighting {
  readonly evidence: Evidence;
  readonly facts: EventFacts;
  readonly changed: boolean; // the entry is new, or its content differs from what was stored for it
}

export type Likeness = 'same' | 'possible' | 'different';

/** The share of the smaller set of title words that two alike titles must share (rule 4). */
export const TITLE_OVERLAP = 0.6;
/** The fewest words two alike titles share, whatever the share (rule 4). */
const MIN_SHARED_WORDS = 2;

/** Ascending by UTF-16 code unit: the order of the `<` operator on strings. */
const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const sortedUnique = (values: ReadonlyArray<string>): ReadonlyArray<string> =>
  [...new Set(values)].sort(byCodeUnit);

// ---------------------------------------------------------------------------------------
// Titles and addresses
// ---------------------------------------------------------------------------------------

const FUNCTION_WORDS: ReadonlySet<string> = new Set([
  'a',
  'an',
  'and',
  'at',
  'by',
  'for',
  'from',
  'in',
  'of',
  'on',
  'the',
  'to',
  'with',
]);

/**
 * A run of characters that are not letters, combining marks or digits. A single class, so
 * splitting is linear.
 */
const NOT_IN_A_WORD = /[^\p{L}\p{M}\p{N}]+/u;
/** A word holds at least one letter or digit; a run of combining marks alone is not a word. */
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;

/**
 * The words of a title that count when two titles are compared (rule 4). The title is cleaned
 * as an event's title is stored (compatibility form, invisible characters removed), put in
 * lower case, split at anything that is not a letter, a combining mark or a digit, and stripped
 * of the function words. Cleaning first means a sighting's title is compared as it would be
 * stored.
 */
export const titleWords = (title: string): ReadonlySet<string> => {
  const words = new Set<string>();
  for (const word of cleanText(title).toLowerCase().split(NOT_IN_A_WORD)) {
    if (LETTER_OR_DIGIT.test(word) && !FUNCTION_WORDS.has(word)) words.add(word);
  }
  return words;
};

/** The path without its trailing slashes. A loop, so a long run of slashes costs its length. */
const withoutTrailingSlashes = (path: string): string => {
  let end = path.length;
  while (end > 0 && path.charCodeAt(end - 1) === 0x2f) end--;
  return path.slice(0, end);
};

/**
 * The form in which two addresses are compared (rule 1), or null for one that cannot be
 * compared: null, and any text an event could not store as an address (0017's isStorableUrl:
 * not an absolute `http` or `https` address, a user name or password, more than 2000
 * characters). The parser puts the scheme and host in lower case; the fragment is dropped,
 * trailing slashes are cut from the path, and the query is kept.
 */
export const comparableUrl = (url: string | null): string | null => {
  if (url === null || !isStorableUrl(url)) return null;
  const parsed = parseHttpUrl(url);
  if (parsed === null) return null;
  return `${parsed.protocol}//${parsed.host}${withoutTrailingSlashes(parsed.pathname)}${parsed.search}`;
};

// ---------------------------------------------------------------------------------------
// Likeness
// ---------------------------------------------------------------------------------------

/** What two sets of facts are compared by, worked out once per record rather than per pair. */
interface Profile {
  readonly words: ReadonlySet<string>;
  readonly eventUrl: string | null;
  readonly registrationUrl: string | null;
  readonly livestreamUrl: string | null;
  readonly day: string | null; // a real 'YYYY-MM-DD', else null
  readonly month: string | null; // the date's month: the month itself, or the day's month
  readonly city: string | null; // cleaned and in lower case; null when unknown or blank
}

/** A date that is neither a real day nor a real month is unknown (C02), never guessed at. */
const profileOf = (facts: EventFacts): Profile => {
  const { date } = facts;
  const day = date !== null && isRealDate(date) ? date : null;
  const month =
    day !== null
      ? day.slice(0, 'YYYY-MM'.length)
      : date !== null && isRealMonth(date)
        ? date
        : null;
  const city = facts.city === null ? '' : cleanText(facts.city).toLowerCase();
  return {
    words: titleWords(facts.title),
    eventUrl: comparableUrl(facts.eventUrl),
    registrationUrl: comparableUrl(facts.registrationUrl),
    livestreamUrl: comparableUrl(facts.livestreamUrl),
    day,
    month,
    city: city === '' ? null : city,
  };
};

const shared = (x: string | null, y: string | null): boolean => x !== null && x === y;

/** At least two shared words, and at least TITLE_OVERLAP of the smaller set (rule 4). */
const titlesAlike = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean => {
  const [smaller, larger] = a.size <= b.size ? [a, b] : [b, a];
  if (smaller.size < MIN_SHARED_WORDS) return false;
  let common = 0;
  for (const word of smaller) if (larger.has(word)) common++;
  // A quotient of whole numbers is correctly rounded, so exactly 0.6 compares equal.
  return common >= MIN_SHARED_WORDS && common / smaller.size >= TITLE_OVERLAP;
};

/**
 * Rules 1 to 3 over two profiles. A contradiction rules out both `same` by rule 2 and
 * `possible`, so it is checked before the titles. Every test is symmetric.
 */
const compareProfiles = (a: Profile, b: Profile): Likeness => {
  if (
    shared(a.registrationUrl, b.registrationUrl) ||
    shared(a.livestreamUrl, b.livestreamUrl) ||
    shared(a.eventUrl, b.eventUrl)
  ) {
    return 'same';
  }
  // Two days differ, a day is not in the month, or two months differ: a contradiction. An
  // unknown date contradicts nothing.
  if (a.month !== null && b.month !== null) {
    if (a.month !== b.month) return 'different';
    if (a.day !== null && b.day !== null && a.day !== b.day) return 'different';
  }
  if (a.city !== null && b.city !== null && a.city !== b.city) return 'different';
  if (!titlesAlike(a.words, b.words)) return 'different';
  // With no contradiction, two full days and two known cities are equal ones: rule 2.
  const full = a.day !== null && b.day !== null && a.city !== null && b.city !== null;
  return full ? 'same' : 'possible';
};

export const likeness = (a: EventFacts, b: EventFacts): Likeness =>
  compareProfiles(profileOf(a), profileOf(b));

// ---------------------------------------------------------------------------------------
// Groups
// ---------------------------------------------------------------------------------------

/** A sighting with what it is ordered and compared by, worked out once per call. */
interface Seen {
  readonly sighting: Sighting;
  readonly profile: Profile;
  readonly instant: number | null;
}

const seenOf = (sighting: Sighting): Seen => {
  const { publishedAt } = sighting.evidence;
  // Only a stored instant is read, so that no local time zone can enter (rule 12).
  const instant =
    publishedAt !== null && isUtcInstant(publishedAt) ? Date.parse(publishedAt) : null;
  return { sighting, profile: profileOf(sighting.facts), instant };
};

const nullLast = <T>(x: T | null, y: T | null, compare: (a: T, b: T) => number): number =>
  x === null ? (y === null ? 0 : 1) : y === null ? -1 : compare(x, y);

/** The whole sighting as canonical text: the last tie-break, for a broken precondition only. */
const sightingText = (seen: Seen): string => {
  const { evidence, facts, changed } = seen.sighting;
  return encodeCanonical({
    changed,
    evidence: {
      authority: evidence.authority,
      contentHash: evidence.contentHash,
      excerpt: evidence.excerpt,
      firstSeen: evidence.firstSeen,
      id: evidence.id,
      itemKey: evidence.itemKey,
      match: evidence.match,
      publishedAt: evidence.publishedAt,
      source: evidence.source,
      title: evidence.title,
      url: evidence.url,
    },
    facts: {
      accessClass: facts.accessClass,
      city: facts.city,
      date: facts.date,
      eventClass: facts.eventClass,
      eventUrl: facts.eventUrl,
      livestreamUrl: facts.livestreamUrl,
      organizer: facts.organizer,
      registrationState: facts.registrationState,
      registrationUrl: facts.registrationUrl,
      startTime: facts.startTime,
      timeZone: facts.timeZone,
      title: facts.title,
      venue: facts.venue,
    },
  });
};

/**
 * Rule 6's order: publication instant with unknown last, then the evidence record's address
 * with unknown last, then evidence id. Evidence ids are unique among a call's sightings; should
 * two share one anyway, the whole sighting's canonical text decides, so the order is total and
 * no input order shows through.
 */
const sightingOrder = (x: Seen, y: Seen): number =>
  nullLast(x.instant, y.instant, (a, b) => a - b) ||
  nullLast(x.sighting.evidence.url, y.sighting.evidence.url, byCodeUnit) ||
  byCodeUnit(x.sighting.evidence.id, y.sighting.evidence.id) ||
  byCodeUnit(sightingText(x), sightingText(y));

/** Disjoint sets over 0..size-1, with path halving and union by size. */
const disjointSets = (size: number) => {
  const parent = Array.from({ length: size }, (_, index) => index);
  const weight: number[] = Array.from({ length: size }, () => 1);
  const find = (index: number): number => {
    let at = index;
    for (;;) {
      const up = parent[at] ?? at;
      if (up === at) return at;
      const grand = parent[up] ?? up;
      parent[at] = grand;
      at = grand;
    }
  };
  const union = (x: number, y: number): void => {
    const rx = find(x);
    const ry = find(y);
    if (rx === ry) return;
    const [big, small] = (weight[rx] ?? 1) >= (weight[ry] ?? 1) ? [rx, ry] : [ry, rx];
    parent[small] = big;
    weight[big] = (weight[big] ?? 1) + (weight[small] ?? 1);
  };
  return { find, union };
};

interface Group {
  readonly events: EventRecord[];
  readonly seen: Seen[];
}

/**
 * Rule 5's groups over the stored events and the run's sightings. Every sighting belongs with
 * each stored event that holds its evidence id. A sighting is live when no stored event holds
 * it, or it is marked changed; only live sightings are compared. A live sighting belongs with
 * every stored event and every other live sighting it is `same` with. An attached, unchanged
 * sighting is compared with nothing: what it said is already in its event and may since have
 * been replaced. Two stored events are joined only through a sighting. Belonging is followed
 * through by the disjoint sets.
 */
const groupsOf = (events: ReadonlyArray<EventRecord>, seen: ReadonlyArray<Seen>): Group[] => {
  const base = events.length;
  const sets = disjointSets(base + seen.length);
  const holders = new Map<string, number[]>();
  events.forEach((event, j) => {
    for (const id of event.evidence) {
      const list = holders.get(id);
      if (list === undefined) holders.set(id, [j]);
      else list.push(j);
    }
  });
  const live = seen.map((one) => one.sighting.changed || !holders.has(one.sighting.evidence.id));
  // Stored events are compared only with live sightings, so their profiles are worked out
  // only when there is one.
  const eventProfiles = live.includes(true) ? events.map(profileOf) : [];

  const firstWithId = new Map<string, number>();
  seen.forEach((one, i) => {
    const node = base + i;
    const id = one.sighting.evidence.id;
    for (const j of holders.get(id) ?? []) sets.union(node, j);
    // Two sightings of one evidence id are one entry (a broken precondition): one group.
    const earlier = firstWithId.get(id);
    if (earlier === undefined) firstWithId.set(id, node);
    else sets.union(node, earlier);
    if (live[i] !== true) return;
    eventProfiles.forEach((profile, j) => {
      if (sets.find(node) !== sets.find(j) && compareProfiles(one.profile, profile) === 'same') {
        sets.union(node, j);
      }
    });
    for (let k = 0; k < i; k++) {
      const other = base + k;
      const before = seen[k];
      if (
        before !== undefined &&
        live[k] === true &&
        sets.find(node) !== sets.find(other) &&
        compareProfiles(one.profile, before.profile) === 'same'
      ) {
        sets.union(node, other);
      }
    }
  });

  const groups = new Map<number, Group>();
  const groupAt = (node: number): Group => {
    const root = sets.find(node);
    const found = groups.get(root);
    if (found !== undefined) return found;
    const group: Group = { events: [], seen: [] };
    groups.set(root, group);
    return group;
  };
  events.forEach((event, j) => groupAt(j).events.push(event));
  seen.forEach((one, i) => groupAt(base + i).seen.push(one));
  return [...groups.values()];
};

/**
 * What a group becomes (rule 6): its stored events merged with mergeAll, or a new event from
 * its first sighting; then each sighting in order, attached and applied when it is new to the
 * event, applied again only when it is marked changed. A group with no stored event holds only
 * sightings no stored event holds, which are all live, so its first sighting is its first live
 * one. A sighting that is not live is held by a stored event of its group and unchanged, so it
 * changes nothing. Null for a group with neither.
 */
const buildGroup = (group: Group, today: string): EventRecord | null => {
  const ordered = [...group.seen].sort(sightingOrder);
  const first = ordered[0]?.sighting;
  let event =
    group.events.length > 0
      ? mergeAll(group.events)
      : first === undefined
        ? null
        : createEvent({ evidence: first.evidence, facts: first.facts, today });
  if (event === null) return null;
  for (const { sighting } of ordered) {
    if (event.evidence.includes(sighting.evidence.id) && !sighting.changed) continue;
    event = updateEvent(attachEvidence(event, sighting.evidence.id), sighting.facts, today);
  }
  return event;
};

// ---------------------------------------------------------------------------------------
// Listings and the result
// ---------------------------------------------------------------------------------------

const sameList = (x: ReadonlyArray<string>, y: ReadonlyArray<string>): boolean =>
  x.length === y.length && x.every((value, index) => value === y[index]);

/** The event listing exactly these ids, sorted and once each, never itself. */
const withListings = (event: EventRecord, ids: ReadonlyArray<string>): EventRecord => {
  const possibleDuplicateOf = sortedUnique(ids.filter((id) => id !== event.id));
  return sameList(possibleDuplicateOf, event.possibleDuplicateOf)
    ? event
    : { ...event, possibleDuplicateOf };
};

/**
 * Rule 6's last line, then rule 7. A listing that names a merged-away event names the event
 * that holds it among its merged ids. Then every two resulting events whose facts, after the
 * updates, are a `possible` pair or are `same` (and so were not merged: there is one round)
 * list each other. A listing is never removed except one of the event itself, which the merge
 * made.
 */
const settleListings = (events: ReadonlyArray<EventRecord>): EventRecord[] => {
  const survivorOf = new Map<string, string>();
  for (const event of events) {
    for (const merged of event.mergedIds) survivorOf.set(merged, event.id);
  }
  const profiles = events.map(profileOf);
  const partners: string[][] = events.map((event) =>
    event.possibleDuplicateOf.map((id) => survivorOf.get(id) ?? id),
  );
  for (let i = 0; i < events.length; i++) {
    for (let j = i + 1; j < events.length; j++) {
      const a = events[i];
      const b = events[j];
      const pa = profiles[i];
      const pb = profiles[j];
      if (a === undefined || b === undefined || pa === undefined || pb === undefined) continue;
      if (a.id === b.id || compareProfiles(pa, pb) === 'different') continue;
      partners[i]?.push(b.id);
      partners[j]?.push(a.id);
    }
  }
  return events.map((event, index) => withListings(event, partners[index] ?? []));
};

/** By id; two records with one id (a broken precondition) by their encoded text. */
const byIdThenText = (x: EventRecord, y: EventRecord): number =>
  byCodeUnit(x.id, y.id) || byCodeUnit(encodeEventsFile([x]), encodeEventsFile([y]));

/**
 * The stored events with a run's sightings applied (rules 5 to 11), sorted by id. The result
 * is the same for any order of either list.
 *
 * Preconditions, handled safely when broken: `today` that is not a real 'YYYY-MM-DD' applies
 * nothing and returns the stored events as they were, sorted by id, since every new record
 * and history entry would carry it. A sighting whose evidence id does not have the evidence id
 * form is left out, since no event could hold it. Two sightings with one evidence id are one
 * entry: they join one group and are both applied, in rule 6's order with the whole
 * sighting's canonical text as the last tie-break.
 */
export const applySightings = (input: {
  readonly events: ReadonlyArray<EventRecord>;
  readonly sightings: ReadonlyArray<Sighting>;
  readonly today: string; // 'YYYY-MM-DD', the run's day
}): ReadonlyArray<EventRecord> => {
  const { today } = input;
  if (!isRealDate(today)) return [...input.events].sort(byIdThenText);
  const seen = input.sightings
    .filter((sighting) => EVIDENCE_ID_SHAPE.test(sighting.evidence.id))
    .map(seenOf);

  // One round (rule 6): events that only look the same once built are listed by rule 7, not
  // merged.
  const events = groupsOf(input.events, seen).flatMap((group) => buildGroup(group, today) ?? []);
  return settleListings(events).sort(byIdThenText);
};
