// Events on the dashboard and in the digest (docs/decisions/0022; contracts C24, and the
// rendering parts of C02 and C12): the block of an event, the sections built from blocks, the
// change lines, and their order.
//
// Pure: no IO, no clock, no environment access. `today` is always passed in.
//
// An event record is stored state, and stored state is only as good as the code that wrote
// it, so every value is checked again here, whatever its type says. A value without its
// stored form takes its slot's unknown wording. Fetched text goes out only through
// `codeSpan`, addresses only through `linkDestination`, and everything else written is fixed
// text or a value that passed its check. Nothing here throws on a malformed record.
import { isActionable } from '../domain/event-score.js';
import type { AttendanceStatus, EventRecord } from '../domain/events.js';
import { isIanaZone, isLocalTime, isRealMonth } from '../domain/dates.js';
import { isRecord } from '../domain/decoding.js';
import { EVIDENCE_ID_SHAPE, type Evidence } from '../domain/records.js';
import { checkedDate, dayNumber, entryOf, sortEntries, UNKNOWN, type Entry } from './entries.js';
import { codeSpan, linkDestination } from './markdown.js';

/** Each section shows at most this many blocks or lines (rule 8). */
export const SECTION_LIMIT = 100;
/** A change dated this many days before today, or fewer, is listed (rule 6). */
const CHANGED_DAYS = 6;
/** A past event that ended this many days before today, or fewer, is listed (rule 7). */
const PAST_DAYS = 14;
/** Evidence links shown in a block before `and N more` (rule 3). */
const EVIDENCE_LINKS = 3;

const EVENT_ID_SHAPE = /^evt-[0-9a-f]{24}$/;

const STATUSES: ReadonlyArray<AttendanceStatus> = [
  'confirmed',
  'probable',
  'lead_only',
  'cancelled',
  'postponed',
  'past',
];
const UPCOMING_STATUSES: ReadonlyArray<AttendanceStatus> = [
  'confirmed',
  'probable',
  'cancelled',
  'postponed',
];
const ACCESS_CLASSES: ReadonlyArray<string> = [
  'open_in_person',
  'ticketed',
  'registration_required',
  'livestream_only',
  'press_only',
];
const REGISTRATION_LABELS: ReadonlyMap<string, string> = new Map([
  ['open', 'registration open'],
  ['sold_out', 'registration sold out'],
  ['closed', 'registration closed'],
]);
const CHANGED_FIELDS: ReadonlyArray<string> = [
  'title',
  'date',
  'start_time',
  'time_zone',
  'city',
  'venue',
  'organizer',
  'event_url',
  'registration_url',
  'livestream_url',
  'event_class',
  'access_class',
  'registration_state',
  'status',
];

const PERMIT_ONLY = 'any announcement besides the permit';
const NOT_PERMIT_ONLY = 'a first-party announcement, or a second independent report';

/** Ascending by UTF-16 code unit: the order of the `<` operator on strings. */
const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Known values first, ascending; unknown (null) last. */
const knownFirst = (a: string | null, b: string | null): number => {
  if (a === null || b === null) return (a === null ? 1 : 0) - (b === null ? 1 : 0);
  return byCodeUnit(a, b);
};

/** Unknown (null) first, then ascending. */
const unknownFirst = (a: string | null, b: string | null): number => {
  if (a === null || b === null) return (a === null ? 0 : 1) - (b === null ? 0 : 1);
  return byCodeUnit(a, b);
};

export const stringOf = (value: unknown): string | null =>
  typeof value === 'string' ? value : null;

/** Underscores written as spaces: `lead_only` is `lead only`. */
const spaced = (name: string): string => name.replaceAll('_', ' ');

export const fieldOf = (event: EventRecord, key: string): unknown =>
  isRecord(event) ? (event as unknown as Readonly<Record<string, unknown>>)[key] : undefined;

export const listOf = (value: unknown): ReadonlyArray<unknown> =>
  Array.isArray(value) ? value : [];

/** The distinct strings of a list that have a shape, sorted. */
const idsOf = (value: unknown, shape: RegExp): ReadonlyArray<string> => {
  const ids = new Set<string>();
  for (const item of listOf(value)) {
    if (typeof item === 'string' && shape.test(item)) ids.add(item);
  }
  return [...ids].sort(byCodeUnit);
};

/** Fetched text as a code span, or `unknown` when it is not text or nothing is left of it. */
const textLabel = (value: unknown): string => {
  const text = stringOf(value);
  return text === null ? UNKNOWN : codeSpan(text);
};

/** The last day of a checked 'YYYY-MM', as a day number. */
const lastDayOfMonth = (month: string): number => {
  const year = Number(month.slice(0, 4));
  const number = Number(month.slice(5, 7));
  const next =
    number === 12
      ? `${String(year + 1).padStart(4, '0')}-01-01`
      : `${month.slice(0, 4)}-${String(number + 1).padStart(2, '0')}-01`;
  return dayNumber(next) - 1;
};

export type EventDate =
  | { readonly kind: 'day'; readonly day: string }
  | { readonly kind: 'month'; readonly month: string };

const eventDateOf = (value: unknown): EventDate | null => {
  const day = checkedDate(value);
  if (day !== null) return { kind: 'day', day };
  const text = stringOf(value);
  return text !== null && isRealMonth(text) ? { kind: 'month', month: text } : null;
};

/** DATE as a block writes it, without the bold: the day, `YYYY-MM, day unknown` or `date unknown`. */
export const dateLabel = (date: EventDate | null): string =>
  date === null ? `date ${UNKNOWN}` : date.kind === 'day' ? date.day : `${date.month}, day unknown`;

/** A time only on a full day; a zone only with a time (C02: nothing is filled in). */
const timeLabel = (event: EventRecord, date: EventDate | null): string => {
  const time = stringOf(fieldOf(event, 'startTime'));
  if (date?.kind !== 'day' || time === null || !isLocalTime(time)) return `time ${UNKNOWN}`;
  const zone = stringOf(fieldOf(event, 'timeZone'));
  return zone !== null && isIanaZone(zone) ? `${time} ${zone}` : `${time}, zone ${UNKNOWN}`;
};

const scoreLabel = (value: unknown): string =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 100
    ? `score ${String(value === 0 ? 0 : value)}`
    : `score ${UNKNOWN}`;

const accessLabel = (value: unknown): string => {
  const text = stringOf(value);
  return text !== null && ACCESS_CLASSES.includes(text) ? spaced(text) : `access ${UNKNOWN}`;
};

/** Null when the state is not_applicable: the part is left out with its separator. */
const registrationLabel = (value: unknown): string | null => {
  const text = stringOf(value);
  if (text === 'not_applicable') return null;
  return REGISTRATION_LABELS.get(text ?? '') ?? `registration ${UNKNOWN}`;
};

const LINK_FIELDS: ReadonlyArray<readonly [string, string]> = [
  ['eventUrl', 'event'],
  ['registrationUrl', 'registration'],
  ['livestreamUrl', 'livestream'],
];

const linksLabel = (event: EventRecord): string => {
  const links: string[] = [];
  for (const [key, label] of LINK_FIELDS) {
    const url = stringOf(fieldOf(event, key));
    const destination = url === null ? null : linkDestination(url);
    if (destination !== null) links.push(`[${label}](${destination})`);
  }
  return links.length === 0 ? 'no link' : links.join(' · ');
};

const recordCount = (count: number): string =>
  `${String(count)} ${count === 1 ? 'record' : 'records'}`;

/** The given evidence records, by id. */
export type EvidenceIndex = ReadonlyMap<string, ReadonlyArray<Evidence>>;

export const evidenceIndex = (evidence: ReadonlyArray<Evidence>): EvidenceIndex => {
  const index = new Map<string, Evidence[]>();
  for (const record of evidence) {
    const id = isRecord(record) ? stringOf(record.id) : null;
    if (id === null) continue;
    const list = index.get(id);
    if (list === undefined) index.set(id, [record]);
    else list.push(record);
  }
  return index;
};

/**
 * The event's records that are among the given evidence, one per id, in the order of evidence
 * entries (0005): newest first seen, then newest published, then id.
 */
const givenRecords = (
  ids: ReadonlyArray<string>,
  index: EvidenceIndex,
): ReadonlyArray<{ readonly entry: Entry; readonly record: Evidence }> => {
  const byEntry = new Map<Entry, Evidence>();
  for (const id of ids) {
    for (const record of index.get(id) ?? []) byEntry.set(entryOf(record), record);
  }
  const seen = new Set<string>();
  const out: Array<{ readonly entry: Entry; readonly record: Evidence }> = [];
  for (const entry of sortEntries([...byEntry.keys()])) {
    const record = byEntry.get(entry);
    if (record === undefined || seen.has(entry.id)) continue;
    seen.add(entry.id);
    out.push({ entry, record });
  }
  return out;
};

const evidenceLabel = (ids: ReadonlyArray<string>, index: EvidenceIndex): string => {
  const links: string[] = [];
  for (const { record } of givenRecords(ids, index)) {
    const url = stringOf(record.url);
    const destination = url === null ? null : linkDestination(url);
    if (destination !== null) links.push(`[source](${destination})`);
  }
  if (links.length === 0) return recordCount(ids.length);
  const shown = links.slice(0, EVIDENCE_LINKS);
  const rest = ids.length - shown.length;
  return rest > 0 ? `${shown.join(' · ')} and ${String(rest)} more` : shown.join(' · ');
};

/** Rule 4: only permits among the given records, and at least one given. */
const toConfirmLabel = (ids: ReadonlyArray<string>, index: EvidenceIndex): string => {
  const given = givenRecords(ids, index);
  const permitsOnly =
    given.length > 0 && given.every(({ record }) => stringOf(record.authority) === 'permit');
  return permitsOnly ? PERMIT_ONLY : NOT_PERMIT_ONLY;
};

/** An event with its checked values and its rendered block. */
export interface EventView {
  readonly record: EventRecord;
  readonly id: string | null;
  readonly status: AttendanceStatus | null;
  readonly firstSeen: string | null;
  readonly date: EventDate | null;
  readonly block: string;
  readonly toConfirm: string;
}

export const eventViewOf = (event: EventRecord, index: EvidenceIndex): EventView => {
  const rawId = stringOf(fieldOf(event, 'id'));
  const id = rawId !== null && EVENT_ID_SHAPE.test(rawId) ? rawId : null;
  const rawStatus = stringOf(fieldOf(event, 'status'));
  const status = STATUSES.find((s) => s === rawStatus) ?? null;
  const date = eventDateOf(fieldOf(event, 'date'));
  const evidence = idsOf(fieldOf(event, 'evidence'), EVIDENCE_ID_SHAPE);
  const registration = registrationLabel(fieldOf(event, 'registrationState'));
  const head = [
    `- **${dateLabel(date)}**`,
    timeLabel(event, date),
    status === null ? UNKNOWN : spaced(status),
    scoreLabel(fieldOf(event, 'score')),
    accessLabel(fieldOf(event, 'accessClass')),
    ...(registration === null ? [] : [registration]),
    id === null ? UNKNOWN : codeSpan(id),
  ].join(' · ');
  return {
    record: event,
    id,
    status,
    firstSeen: checkedDate(fieldOf(event, 'firstSeen')),
    date,
    block: [
      head,
      `  - Title: ${textLabel(fieldOf(event, 'title'))}`,
      `  - Venue: ${textLabel(fieldOf(event, 'venue'))}`,
      `  - City: ${textLabel(fieldOf(event, 'city'))}`,
      `  - Links: ${linksLabel(event)}`,
      `  - Evidence: ${evidenceLabel(evidence, index)}`,
    ].join('\n'),
    toConfirm: `  - To confirm: ${toConfirmLabel(evidence, index)}`,
  };
};

/** The views of the given events; an entry that is not an object is skipped. */
export const eventViews = (
  events: ReadonlyArray<EventRecord>,
  evidence: ReadonlyArray<Evidence>,
): ReadonlyArray<EventView> => {
  const index = evidenceIndex(evidence);
  return listOf(events)
    .filter((event): event is EventRecord => isRecord(event))
    .map((event) => eventViewOf(event, index));
};

/** A day sorts by itself; a month after its days ('-99'); unknown is null. */
const soonKey = (date: EventDate | null): string | null =>
  date === null ? null : date.kind === 'day' ? date.day : `${date.month}-99`;

/**
 * The last tie-break of every order of views: the full text written for the view, its To
 * confirm line included. Two views that tie on it write the same text, so two copies of one
 * id can never make the order of the input show (0022, added after the review).
 */
const byWrittenText = (a: EventView, b: EventView): number =>
  byCodeUnit(a.block, b.block) || byCodeUnit(a.toConfirm, b.toConfirm);

/** Rule 9: soonest first, unknown last, ties by event id, then by the text written. */
export const soonestFirst = (views: ReadonlyArray<EventView>): ReadonlyArray<EventView> =>
  [...views].sort(
    (a, b) =>
      knownFirst(soonKey(a.date), soonKey(b.date)) || knownFirst(a.id, b.id) || byWrittenText(a, b),
  );

/** The day number of the last day of an event's date, or null when the date is unknown. */
const endDay = (date: EventDate | null): number | null =>
  date === null ? null : date.kind === 'day' ? dayNumber(date.day) : lastDayOfMonth(date.month);

/**
 * The lines of a section: one list, then `And N more.`, or `None.` (rule 8). The limit is the
 * dashboard's unless given; an alert's body gives its own (0025, "Added with the alerts file").
 */
export const limitedBlocks = (
  blocks: ReadonlyArray<string>,
  limit: number = SECTION_LIMIT,
): ReadonlyArray<string> => {
  if (blocks.length === 0) return ['None.'];
  const shown = blocks.slice(0, limit);
  const hidden = blocks.length - shown.length;
  return hidden > 0 ? [shown.join('\n'), `And ${String(hidden)} more.`] : [shown.join('\n')];
};

export const actNow = (views: ReadonlyArray<EventView>): ReadonlyArray<string> =>
  soonestFirst(views.filter((v) => v.status !== null && isActionable(v.record))).map(
    (v) => v.block,
  );

export const upcoming = (views: ReadonlyArray<EventView>): ReadonlyArray<string> =>
  soonestFirst(views.filter((v) => v.status !== null && UPCOMING_STATUSES.includes(v.status))).map(
    (v) => v.block,
  );

export const leads = (views: ReadonlyArray<EventView>): ReadonlyArray<string> =>
  soonestFirst(views.filter((v) => v.status === 'lead_only')).map(
    (v) => `${v.block}\n${v.toConfirm}`,
  );

/** Rule 7: past events that ended within the fourteen days before today, latest first. */
export const recentlyPast = (
  views: ReadonlyArray<EventView>,
  today: string | null,
): ReadonlyArray<string> => {
  if (today === null) return [];
  const todayNumber = dayNumber(today);
  return views
    .flatMap((view) => {
      const end = endDay(view.date);
      if (view.status !== 'past' || end === null) return [];
      return end >= todayNumber - PAST_DAYS && end < todayNumber ? [{ view, end }] : [];
    })
    .sort(
      (a, b) => b.end - a.end || knownFirst(a.view.id, b.view.id) || byWrittenText(a.view, b.view),
    )
    .map(({ view }) => view.block);
};

/** The date and title of an event, as the A and B lines of a pair write them. */
const pairSide = (view: EventView): string =>
  `${dateLabel(view.date)} · ${textLabel(fieldOf(view.record, 'title'))}`;

/**
 * Rule 5: each pair of given events of which one names the other, once, by first id. Every
 * copy of an id counts: the listings of all its copies are joined, and its A or B line is the
 * one of its copies that sorts first, so duplicated ids cannot make the input order show
 * (0022, added after the review).
 */
export const duplicatePairs = (views: ReadonlyArray<EventView>): ReadonlyArray<string> => {
  const sideOf = new Map<string, string>();
  const listed = new Map<string, Set<string>>();
  for (const view of views) {
    if (view.id === null) continue;
    const side = pairSide(view);
    const known = sideOf.get(view.id);
    if (known === undefined || side < known) sideOf.set(view.id, side);
    const others = listed.get(view.id) ?? new Set<string>();
    for (const other of idsOf(fieldOf(view.record, 'possibleDuplicateOf'), EVENT_ID_SHAPE)) {
      others.add(other);
    }
    listed.set(view.id, others);
  }
  const pairs = new Map<string, readonly [string, string]>();
  for (const [own, others] of listed) {
    for (const other of others) {
      if (other === own || !sideOf.has(other)) continue;
      const [a, b] = own < other ? [own, other] : [other, own];
      pairs.set(`${a}\n${b}`, [a, b]);
    }
  }
  return [...pairs.entries()]
    .sort(([x], [y]) => byCodeUnit(x, y))
    .map(([, [a, b]]) =>
      [
        `- Possible duplicates: ${codeSpan(a)} and ${codeSpan(b)}`,
        `  - A: ${sideOf.get(a) ?? UNKNOWN}`,
        `  - B: ${sideOf.get(b) ?? UNKNOWN}`,
      ].join('\n'),
    );
};

interface ChangeLine {
  readonly day: string;
  readonly id: string | null;
  readonly field: string;
  readonly from: string | null;
  readonly to: string | null;
  readonly text: string;
}

/**
 * Rule 6: the history entries dated from `daysBefore` days before today to today, latest day
 * first, then event id, field, FROM and TO (unknown before any text). An entry whose day is not
 * a real date cannot be placed, so it is not listed.
 */
export const changeLines = (
  views: ReadonlyArray<EventView>,
  today: string | null,
  daysBefore: number = CHANGED_DAYS,
): ReadonlyArray<string> => {
  if (today === null) return [];
  const last = dayNumber(today);
  const first = last - daysBefore;
  const lines: ChangeLine[] = [];
  for (const view of views) {
    for (const raw of listOf(fieldOf(view.record, 'changeHistory'))) {
      if (!isRecord(raw)) continue;
      const day = checkedDate(raw['on']);
      if (day === null) continue;
      const number = dayNumber(day);
      if (number < first || number > last) continue;
      const rawField = stringOf(raw['field']);
      const field =
        rawField !== null && CHANGED_FIELDS.includes(rawField) ? spaced(rawField) : UNKNOWN;
      const from = stringOf(raw['from']);
      const to = stringOf(raw['to']);
      const text = `- **${day}** · ${view.id === null ? UNKNOWN : codeSpan(view.id)} · ${field}: ${textLabel(from)} → ${textLabel(to)}`;
      lines.push({ day, id: view.id, field, from, to, text });
    }
  }
  return lines
    .sort(
      (a, b) =>
        byCodeUnit(b.day, a.day) ||
        knownFirst(a.id, b.id) ||
        byCodeUnit(a.field, b.field) ||
        unknownFirst(a.from, b.from) ||
        unknownFirst(a.to, b.to) ||
        byCodeUnit(a.text, b.text),
    )
    .map((line) => line.text);
};

/** The six event sections of the dashboard, headings included, in the order of rule 2. */
export const eventSectionsBefore = (
  views: ReadonlyArray<EventView>,
  today: string | null,
): ReadonlyArray<string> => [
  '## Act now',
  ...limitedBlocks(actNow(views)),
  '## Upcoming appearances',
  ...limitedBlocks(upcoming(views)),
  '## Leads',
  ...limitedBlocks(leads(views)),
  '## Waiting for you',
  ...limitedBlocks(duplicatePairs(views)),
  '## Changed in the last seven days',
  ...limitedBlocks(changeLines(views, today)),
];

export const eventSectionsAfter = (
  views: ReadonlyArray<EventView>,
  today: string | null,
): ReadonlyArray<string> => ['## Recently past', ...limitedBlocks(recentlyPast(views, today))];

/** Rule 12: the blocks of events first seen today, then the change lines dated today. */
export const digestEventLines = (
  views: ReadonlyArray<EventView>,
  today: string,
): ReadonlyArray<string> => [
  ...soonestFirst(views.filter((view) => view.firstSeen === today)).map((view) => view.block),
  ...changeLines(views, today, 0),
];
