// Shared builders and oracles for the matching tests (docs/decisions/0019). They read only the
// public interfaces of src/domain/event-match.ts and src/domain/events.ts. Expected records are
// built with 0017's real functions (createEvent, updateEvent, attachEvidence, mergeAll), so a
// test states which records a group holds and in which order, and 0017 says what that makes.
// The oracle's comparison (wordsByNote, addressByNote, likenessByNote) is written here from
// rules 1 to 4 of the note and does not call the module's own. Every value is invented; hosts
// are under .example.
import { applySightings, type Likeness, type Sighting } from '../../src/domain/event-match.js';
import {
  attachEvidence,
  createEvent,
  mergeAll,
  updateEvent,
  type EventFacts,
  type EventRecord,
} from '../../src/domain/events.js';
import type { Evidence } from '../../src/domain/records.js';
import { asSourceId } from './config-checks.js';
import { deepFreeze } from './state-checks.js';

/** Facts with nothing known but a title. */
export const BLANK_FACTS: EventFacts = deepFreeze({
  title: 'Harbor festival talk',
  date: null,
  startTime: null,
  timeZone: null,
  city: null,
  venue: null,
  organizer: null,
  eventUrl: null,
  registrationUrl: null,
  livestreamUrl: null,
  eventClass: 'unknown',
  accessClass: 'unknown',
  registrationState: 'unknown',
});

export const facts = (change: Partial<EventFacts>): EventFacts => {
  const result: EventFacts = { ...BLANK_FACTS, ...change };
  return deepFreeze(result);
};

export interface EvidenceSpec {
  readonly id: string;
  readonly source: string;
  readonly itemKey: string;
  readonly url?: string | null;
  readonly publishedAt?: string | null;
  readonly title?: string;
}

export const evidence = (spec: EvidenceSpec): Evidence => {
  const result: Evidence = {
    id: spec.id,
    source: asSourceId(spec.source),
    authority: 'major_news',
    itemKey: spec.itemKey,
    url: spec.url ?? null,
    title: spec.title ?? 'Harbor notice',
    publishedAt: spec.publishedAt ?? null,
    firstSeen: '2026-12-07',
    match: 'name',
    excerpt: 'Mara Quill will speak at the harbor.',
    contentHash: 'c'.repeat(64),
  };
  return deepFreeze(result);
};

/** A sighting, marked changed unless the test says otherwise (a new entry is changed). */
export const sighting = (
  spec: EvidenceSpec,
  change: Partial<EventFacts>,
  changed = true,
): Sighting => {
  const result: Sighting = { evidence: evidence(spec), facts: facts(change), changed };
  return deepFreeze(result);
};

/** The same sightings as a repeated run gives them: each marked not changed (rule 9). */
export const unchanged = (sightings: ReadonlyArray<Sighting>): Sighting[] => {
  return sightings.map((one) => deepFreeze({ ...one, changed: false }));
};

/** A stored event as 0017 creates it. */
export const stored = (
  spec: EvidenceSpec,
  change: Partial<EventFacts>,
  today: string,
): EventRecord => {
  const input = { evidence: evidence(spec), facts: facts(change), today };
  return deepFreeze(createEvent(deepFreeze(input)));
};

/**
 * Rule 6's second step, in the order given: a sighting not yet in the event is attached and
 * applied; one already there is applied only when it is marked changed.
 */
export const grow = (
  start: EventRecord,
  ordered: ReadonlyArray<Sighting>,
  today: string,
): EventRecord => {
  let event = deepFreeze(start);
  for (const next of ordered) {
    const known = event.evidence.includes(next.evidence.id);
    if (known && !next.changed) continue;
    const attached = deepFreeze(attachEvidence(event, next.evidence.id));
    event = deepFreeze(updateEvent(attached, next.facts, today));
  }
  return event;
};

/** What a group with no stored event becomes, its sightings in the order given. */
export const fresh = (ordered: ReadonlyArray<Sighting>, today: string): EventRecord => {
  const [first] = ordered;
  if (first === undefined) throw new Error('a group of at least one sighting expected');
  const input = { evidence: first.evidence, facts: first.facts, today };
  return grow(createEvent(deepFreeze(input)), ordered, today);
};

/** What a group with stored events becomes, its sightings in the order given. */
export const joined = (
  events: ReadonlyArray<EventRecord>,
  ordered: ReadonlyArray<Sighting>,
  today: string,
): EventRecord => {
  const merged = mergeAll(deepFreeze([...events]));
  if (merged === null) throw new Error('a group of at least one stored event expected');
  return grow(merged, ordered, today);
};

export const sortedUnique = (values: ReadonlyArray<string>): string[] => {
  return [...new Set(values)].sort();
};

/** The event with these ids added to its possible duplicates. */
export const listing = (event: EventRecord, ...ids: ReadonlyArray<string>): EventRecord => {
  const possibleDuplicateOf = sortedUnique([...event.possibleDuplicateOf, ...ids]);
  return { ...event, possibleDuplicateOf };
};

const compareText = (x: string, y: string): number => {
  if (x < y) return -1;
  return x > y ? 1 : 0;
};

export const byId = (events: ReadonlyArray<EventRecord>): EventRecord[] => {
  return [...events].sort((x, y) => compareText(x.id, y.id));
};

/** Runs applySightings on frozen inputs, so a function that mutates its input throws. */
export const run = (
  events: ReadonlyArray<EventRecord>,
  sightings: ReadonlyArray<Sighting>,
  today: string,
): ReadonlyArray<EventRecord> => {
  const input = { events: [...events], sightings: [...sightings], today };
  return applySightings(deepFreeze(input));
};

const nullLast = (
  x: string | null,
  y: string | null,
  compare: (a: string, b: string) => number,
): number => {
  if (x === null && y === null) return 0;
  if (x === null) return 1;
  if (y === null) return -1;
  return compare(x, y);
};

const instant = (x: string, y: string): number => Date.parse(x) - Date.parse(y);

/** Rule 6's order: publication instant, unknown last; address, unknown last; evidence id. */
export const sightingOrder = (x: Sighting, y: Sighting): number => {
  const byInstant = nullLast(x.evidence.publishedAt, y.evidence.publishedAt, instant);
  if (byInstant !== 0) return byInstant;
  const byAddress = nullLast(x.evidence.url, y.evidence.url, compareText);
  if (byAddress !== 0) return byAddress;
  return compareText(x.evidence.id, y.evidence.id);
};

// ---------------------------------------------------------------------------------------
// Rules 1 to 4, written from the note.

/** Rule 4's function words, exactly. */
export const FUNCTION_WORDS: ReadonlyArray<string> = [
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
];

const FUNCTION_SET: ReadonlySet<string> = new Set(FUNCTION_WORDS);

/** Rule 4: compatibility form, lower case, split at anything not a letter, mark or digit. */
export const wordsByNote = (title: string): ReadonlySet<string> => {
  const plain = title.normalize('NFKC').toLowerCase();
  const pieces = plain.split(/[^\p{L}\p{M}\p{N}]+/u);
  // A word holds at least one letter or digit: a run of combining marks alone is no word.
  const real = pieces.filter((word) => /[\p{L}\p{N}]/u.test(word));
  return new Set(real.filter((word) => !FUNCTION_SET.has(word)));
};

/** 0017's longest storable address. */
export const ADDRESS_LIMIT = 2000;

/**
 * Rule 1: an http or https address an event could store, as scheme, host, path with no
 * trailing slash, and query; null for anything else.
 */
export const addressByNote = (url: string | null): string | null => {
  if (url === null || url === '' || url.length > ADDRESS_LIMIT) return null;
  if (!URL.canParse(url)) return null;
  const parsed = new URL(url);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (parsed.username !== '' || parsed.password !== '') return null;
  const path = parsed.pathname.replace(/\/+$/u, '');
  return `${parsed.protocol}//${parsed.host.toLowerCase()}${path}${parsed.search}`;
};

const titlesAlike = (x: string, y: string): boolean => {
  const a = wordsByNote(x);
  const b = wordsByNote(y);
  const shared = [...a].filter((word) => b.has(word)).length;
  return shared >= 2 && shared >= 0.6 * Math.min(a.size, b.size);
};

const fullDay = (date: string | null): date is string => date !== null && date.length === 10;

const datesContradict = (x: string | null, y: string | null): boolean => {
  if (x === null || y === null) return false;
  if (fullDay(x) === fullDay(y)) return x !== y;
  const day = fullDay(x) ? x : y;
  const month = fullDay(x) ? y : x;
  return day.slice(0, 7) !== month;
};

const shareAddress = (x: string | null, y: string | null): boolean => {
  const form = addressByNote(x);
  return form !== null && form === addressByNote(y);
};

/** Rules 1 to 3. */
export const likenessByNote = (a: EventFacts, b: EventFacts): Likeness => {
  const byAddress =
    shareAddress(a.registrationUrl, b.registrationUrl) ||
    shareAddress(a.livestreamUrl, b.livestreamUrl) ||
    shareAddress(a.eventUrl, b.eventUrl);
  if (byAddress) return 'same';
  const alike = titlesAlike(a.title, b.title);
  const bothCities = a.city !== null && b.city !== null;
  const cityEqual = bothCities && a.city?.toLowerCase() === b.city?.toLowerCase();
  const bothDays = fullDay(a.date) && fullDay(b.date);
  if (bothDays && a.date === b.date && cityEqual && alike) return 'same';
  const contradicts = datesContradict(a.date, b.date) || (bothCities && !cityEqual);
  if (alike && !contradicts && (!bothDays || !bothCities)) return 'possible';
  return 'different';
};

// ---------------------------------------------------------------------------------------
// Rules 5 to 8, written from the note.

interface Group {
  readonly events: EventRecord[];
  readonly sightings: Sighting[];
}

/**
 * Rule 5's groups, as connected components over: a sighting and the stored event that holds
 * its evidence id; a live sighting and a stored event it is `same` with; two live sightings
 * that are `same`. A sighting is live when no stored event holds it, or it is marked changed.
 */
const groupsOf = (
  events: ReadonlyArray<EventRecord>,
  sightings: ReadonlyArray<Sighting>,
): Group[] => {
  const count = events.length + sightings.length;
  const parent = Array.from({ length: count }, (_, index) => index);
  const root = (index: number): number => {
    let at = index;
    while (parent[at] !== at) at = parent[at] ?? at;
    return at;
  };
  const link = (x: number, y: number): void => {
    parent[root(x)] = root(y);
  };
  const held = new Set(events.flatMap((event) => event.evidence));
  const live = (one: Sighting): boolean => one.changed || !held.has(one.evidence.id);
  const base = events.length;
  sightings.forEach((one, i) => {
    events.forEach((event, j) => {
      if (event.evidence.includes(one.evidence.id)) link(base + i, j);
      else if (live(one) && likenessByNote(one.facts, event) === 'same') link(base + i, j);
    });
    sightings.forEach((other, k) => {
      if (k <= i || !live(one) || !live(other)) return;
      if (likenessByNote(one.facts, other.facts) === 'same') link(base + i, base + k);
    });
  });
  const groups = new Map<number, Group>();
  for (let index = 0; index < count; index++) {
    const group = groups.get(root(index)) ?? { events: [], sightings: [] };
    const event = events[index];
    const one = sightings[index - base];
    if (index < base && event !== undefined) group.events.push(event);
    else if (one !== undefined) group.sightings.push(one);
    groups.set(root(index), group);
  }
  return [...groups.values()];
};

/**
 * Rule 6's last line: a listing that names a merged-away event names its survivor instead,
 * and no event lists itself.
 */
export const rewriteListings = (events: ReadonlyArray<EventRecord>): EventRecord[] => {
  const survivor = new Map<string, string>();
  for (const event of events) {
    for (const merged of event.mergedIds) survivor.set(merged, event.id);
  }
  return events.map((event) => {
    const named = event.possibleDuplicateOf.map((id) => survivor.get(id) ?? id);
    const possibleDuplicateOf = sortedUnique(named.filter((id) => id !== event.id));
    return { ...event, possibleDuplicateOf };
  });
};

/**
 * Rules 5 to 8 and 10 worked out by the test, in one round: groups as above, each built by
 * rule 6 from 0017's functions; listings rewritten to survivors; then every two resulting
 * events that are not `different` list each other (rule 7); sorted by id.
 */
export const expectedResult = (
  events: ReadonlyArray<EventRecord>,
  sightings: ReadonlyArray<Sighting>,
  today: string,
): EventRecord[] => {
  const built = groupsOf(events, sightings).map((group) => {
    const ordered = [...group.sightings].sort(sightingOrder);
    if (group.events.length === 0) return fresh(ordered, today);
    return joined(group.events, ordered, today);
  });
  const settled = rewriteListings(built);
  const result = settled.map((event) => {
    const partners = settled
      .filter((other) => other.id !== event.id && likenessByNote(event, other) !== 'different')
      .map((other) => other.id);
    return listing(event, ...partners);
  });
  return byId(result);
};
