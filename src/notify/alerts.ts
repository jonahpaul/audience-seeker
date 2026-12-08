// Which changes become alerts, and the text of each (docs/decisions/0025; contracts C12, C13 and
// C24). Sending them is not done here.
//
// Pure: no IO, no clock, no environment access. `today` is always passed in. SHA-256 is computed
// with node:crypto, which is deterministic computation, not IO.
//
// An event record is stored state, so every value is checked again, whatever its type says. The
// block and the change lines of a body are the dashboard's own (0022), from
// src/notify/event-entries.ts, and the key line uses the dashboard's code span. Everything else
// written is this module's fixed words, a checked date or a computed key: no record text reaches
// the title, and record text reaches the body only through those functions. Nothing here throws
// on a malformed record.
import { isActionable } from '../domain/event-score.js';
import type { EventRecord } from '../domain/events.js';
import { isRecord } from '../domain/decoding.js';
import { sha256Hex, type Evidence } from '../domain/records.js';
import { checkedDate, dayNumber } from './entries.js';
import {
  changeLines,
  dateLabel,
  eventViews,
  fieldOf,
  limitedBlocks,
  listOf,
  stringOf,
  type EventView,
} from './event-entries.js';
import { codeSpan } from './markdown.js';

export type AlertKind = 'actionable' | 'cancelled' | 'postponed' | 'moved';

export interface Alert {
  readonly key: string; // 'alert-' and 24 lower-case hex characters
  readonly kind: AlertKind;
  readonly eventId: string;
  readonly day: string; // 'YYYY-MM-DD', the day of the change
  readonly title: string;
  readonly body: string; // Markdown
}

/** Rule 11: the order of kinds within a day. */
const KIND_RANK: Readonly<Record<AlertKind, number>> = {
  actionable: 0,
  cancelled: 1,
  postponed: 2,
  moved: 3,
};

/** Rule 8: the words that start each title. */
const TITLE_WORDS: Readonly<Record<AlertKind, string>> = {
  actionable: 'Open to attend',
  cancelled: 'Cancelled',
  postponed: 'Postponed',
  moved: 'Changed',
};

/** Rule 9: the first line of each body. */
const FIRST_LINE: Readonly<Record<AlertKind, string>> = {
  actionable: 'A confirmed or probable event is open to attend.',
  cancelled: 'A confirmed or probable event was cancelled.',
  postponed: 'A confirmed or probable event was postponed.',
  moved: 'A confirmed or probable event changed.',
};

/** Rule 2: entries that, with a first sighting, can make an `actionable` alert. */
const ACTIONABLE_FIELDS: ReadonlyArray<string> = ['status', 'access_class', 'registration_state'];
/** Rule 4: entries for the date, time or place, which make a `moved` alert. */
const MOVED_FIELDS: ReadonlyArray<string> = ['date', 'start_time', 'time_zone', 'city', 'venue'];
/** The statuses of an event the public may attend: rules 3 (as `from`) and 4. */
const ATTENDABLE: ReadonlyArray<string> = ['confirmed', 'probable'];
/** Rule 3: the statuses an entry to `cancelled` or `postponed` may come from. */
const NOTICE_FROM: Readonly<Record<'cancelled' | 'postponed', ReadonlyArray<string>>> = {
  cancelled: ['confirmed', 'probable', 'postponed'],
  postponed: ['confirmed', 'probable', 'cancelled'],
};
/** Rules 3 and 4: the statuses of an event called off. */
const CALLED_OFF: ReadonlyArray<string> = ['cancelled', 'postponed'];
/**
 * The change lines a body shows (0025, "Added with the alerts file"): the rest are counted in a
 * paragraph `And N more.`, so a body stays under the delivery script's size limit (0026).
 */
const CHANGE_LINE_LIMIT = 10;
/** Rule 7: the extra change of an `actionable` key on the event's first-seen day. */
const FIRST_SEEN_CHANGE = JSON.stringify('first_seen');

/** Ascending by UTF-16 code unit: the order of the `<` operator on strings. */
const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Rule 7: 'alert-' and the first 24 hex characters of SHA-256 over 'alert:<kind>', a line feed,
 * the event id, a line feed, the day, and then each change after a line feed, sorted, every
 * repeat kept: a change made, undone and made again on one day is three changes. It does not
 * depend on the title, the body or any other field.
 */
export const alertKey = (
  kind: AlertKind,
  eventId: string,
  day: string,
  changes: ReadonlyArray<string>,
): string => {
  const sorted = [...changes].sort(byCodeUnit);
  const text = [`alert:${kind}`, eventId, day, ...sorted].join('\n');
  return `alert-${sha256Hex(text).slice(0, 24)}`;
};

/** A history entry with its checked day; other values as text or null. */
interface Entry {
  readonly day: string;
  readonly field: string | null;
  readonly from: string | null;
  readonly to: string | null;
}

/** The history entries; one that is not a record or has no real day is skipped. */
const historyOf = (event: EventRecord): Entry[] => {
  const out: Entry[] = [];
  for (const raw of listOf(fieldOf(event, 'changeHistory'))) {
    if (!isRecord(raw)) continue;
    const day = checkedDate(raw['on']);
    if (day === null) continue;
    out.push({
      day,
      field: stringOf(raw['field']),
      from: stringOf(raw['from']),
      to: stringOf(raw['to']),
    });
  }
  return out;
};

/** The latest of a set of days, or null when it is empty. */
const latest = (days: ReadonlySet<string>): string | null =>
  [...days].sort(byCodeUnit).at(-1) ?? null;

interface Due {
  readonly kind: AlertKind;
  readonly day: string;
}

interface KeyedDue extends Due {
  readonly changes: ReadonlyArray<string>;
}

const isIn = (value: string | null, list: ReadonlyArray<string>): boolean =>
  value !== null && list.includes(value);

/** Rule 4: an entry for the date, time or place. */
const isMove = (entry: Entry): boolean => isIn(entry.field, MOVED_FIELDS);

/** Rule 4: a `status` entry from called off to confirmed or probable: the event is back on. */
const isBackOn = (entry: Entry): boolean =>
  entry.field === 'status' && isIn(entry.from, CALLED_OFF) && isIn(entry.to, ATTENDABLE);

/** Rule 7: whether a key of this kind names this entry of its day. */
const KEY_ENTRY: Readonly<Record<AlertKind, (entry: Entry) => boolean>> = {
  actionable: (entry) => isIn(entry.field, ACTIONABLE_FIELDS) || isMove(entry),
  cancelled: (entry) => entry.field === 'status',
  postponed: (entry) => entry.field === 'status',
  moved: (entry) => isMove(entry) || isBackOn(entry),
};

/**
 * Rule 7: the changes an alert is about, as its key names them: the JSON of [field, from, to] of
 * each of the day's entries its kind names, and for `actionable` on the first-seen day the JSON
 * text "first_seen".
 */
const keyChanges = (
  kind: AlertKind,
  day: string,
  entries: ReadonlyArray<Entry>,
  firstSeen: string | null,
): ReadonlyArray<string> => {
  const out = entries
    .filter((entry) => entry.day === day && KEY_ENTRY[kind](entry))
    .map((entry) => JSON.stringify([entry.field, entry.from, entry.to]));
  if (kind === 'actionable' && firstSeen === day) out.push(FIRST_SEEN_CHANGE);
  return out;
};

/**
 * Rule 3's look-back: whether the event was confirmed or probable before it was called off, as
 * seen from `day`. Days, newest first, from `day` back; never the order of entries within a day.
 * A day with a `status` entry from confirmed or probable says yes; otherwise a day with one from
 * anything but cancelled or postponed (unknown included) says no; a day whose status entries all
 * come from cancelled or postponed is passed over. With no day left, no.
 */
const wasOnBefore = (entries: ReadonlyArray<Entry>, day: string): boolean => {
  const byDay = new Map<string, Entry[]>();
  for (const entry of entries) {
    if (entry.field !== 'status' || entry.day > day) continue;
    const list = byDay.get(entry.day);
    if (list === undefined) byDay.set(entry.day, [entry]);
    else list.push(entry);
  }
  for (const on of [...byDay.keys()].sort(byCodeUnit).reverse()) {
    const list = byDay.get(on) ?? [];
    if (list.some((entry) => isIn(entry.from, ATTENDABLE))) return true;
    if (list.some((entry) => !isIn(entry.from, CALLED_OFF))) return false;
  }
  return false;
};

/** Rules 2 to 6: the alerts one event with a checked id makes due in the span. */
const dueFor = (view: EventView, inSpan: (day: string) => boolean): ReadonlyArray<KeyedDue> => {
  const history = historyOf(view.record);
  const entries = history.filter((entry) => inSpan(entry.day));
  const daysWith = (test: (entry: Entry) => boolean): ReadonlySet<string> =>
    new Set(entries.filter(test).map((entry) => entry.day));

  const triggers = new Set(daysWith((entry) => isIn(entry.field, ACTIONABLE_FIELDS)));
  if (view.firstSeen !== null && inSpan(view.firstSeen)) triggers.add(view.firstSeen);

  const due: Due[] = [];
  const actionable = view.status !== null && isActionable(view.record);
  const actionableDay = actionable ? latest(triggers) : null;
  if (actionableDay !== null) due.push({ kind: 'actionable', day: actionableDay });

  const status = view.status;
  if (status === 'cancelled' || status === 'postponed') {
    const notices = daysWith(
      (entry) =>
        entry.field === 'status' && entry.to === status && isIn(entry.from, NOTICE_FROM[status]),
    );
    // A day's notice counts when, looking back from that day, the event had been on.
    const day = latest(new Set([...notices].filter((on) => wasOnBefore(history, on))));
    if (day !== null) due.push({ kind: status, day });
  }

  if (status !== null && ATTENDABLE.includes(status)) {
    const moved = daysWith(KEY_ENTRY.moved);
    for (const day of moved) {
      // A day with a trigger of an event actionable now: its alert carries the same lines.
      if (!(actionable && triggers.has(day))) due.push({ kind: 'moved', day });
    }
  }
  return due.map(({ kind, day }) => ({
    kind,
    day,
    changes: keyChanges(kind, day, entries, view.firstSeen),
  }));
};

/**
 * Rule 9: the first line, the block, the change lines of the day when it has any history entry
 * for the event (at most ten, then `And N more.`), and the key line. The key names every change.
 */
const alertOf = (view: EventView, id: string, { kind, day, changes: named }: KeyedDue): Alert => {
  const key = alertKey(kind, id, day, named);
  const changes = changeLines([view], day, 0);
  const parts = [
    FIRST_LINE[kind],
    view.block,
    ...(changes.length === 0 ? [] : limitedBlocks(changes, CHANGE_LINE_LIMIT)),
    `Key: ${codeSpan(key)}`,
  ];
  return {
    key,
    kind,
    eventId: id,
    day,
    title: `${TITLE_WORDS[kind]}: ${dateLabel(view.date)}`,
    body: `${parts.join('\n\n')}\n`,
  };
};

/**
 * The alerts due on `today` (rules 1 to 12): changes dated today or the day before, at most one
 * per event, kind and day, ordered by day, kind and event id. A `today` that is not a real date
 * gives none; so does an event whose id does not have its stored form.
 */
export const alertsFor = (input: {
  readonly today: string;
  readonly events: ReadonlyArray<EventRecord>;
  readonly evidence: ReadonlyArray<Evidence>;
}): ReadonlyArray<Alert> => {
  const today = checkedDate(input.today);
  if (today === null) return [];
  const last = dayNumber(today);
  const inSpan = (day: string): boolean => {
    const number = dayNumber(day);
    return number === last || number === last - 1;
  };

  const alerts: Alert[] = [];
  for (const view of eventViews(input.events, listOf(input.evidence) as ReadonlyArray<Evidence>)) {
    const id = view.id;
    if (id === null) continue;
    for (const due of dueFor(view, inSpan)) alerts.push(alertOf(view, id, due));
  }
  // The last tie-breaks are the text written, so the order of the input never shows.
  return alerts.sort(
    (a, b) =>
      byCodeUnit(a.day, b.day) ||
      KIND_RANK[a.kind] - KIND_RANK[b.kind] ||
      byCodeUnit(a.eventId, b.eventId) ||
      byCodeUnit(a.title, b.title) ||
      byCodeUnit(a.body, b.body),
  );
};
