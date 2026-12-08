// Shared fixtures and checks for the event-signal tests (docs/decisions/0018). They read only
// the public interface of src/domain/event-signal.ts, and of src/domain/events.ts for putting
// a signal into an event record. Every person, place, organization and host is invented;
// the configured places pair invented cities with real IANA zone names, as the note allows.
//
// Every expected date in the tests is written out by hand from a fixed context. The helpers
// below that compute days (dayIn, addDays) are used only by the seeded property's oracle and
// by sanity checks of the hand-written constants, never to produce an expected answer.
import { expect } from '@effect/vitest';

import {
  readEventSignal,
  type EventSignal,
  type Place,
  type SignalContext,
} from '../../src/domain/event-signal.js';
import { createEvent, encodeEventsFile, type EventFacts } from '../../src/domain/events.js';
import type { Evidence, FeedItem } from '../../src/domain/records.js';
import { asSourceId } from './config-checks.js';
import { decodeEventsSuccess, factsOf } from './event-checks.js';
import { deepFreeze } from './state-checks.js';

export type { EventSignal, Place, SignalContext, Wording } from '../../src/domain/event-signal.js';

// ---------------------------------------------------------------------------------------
// The fixed context.

/** The run's start: Monday 7 December 2026, 12:00 in Los Angeles (20:00 UTC). */
export const RUN_NOW = Date.UTC(2026, 11, 7, 20, 0, 0);

export const HARBORVALE: Place = {
  city: 'Harborvale',
  aliases: ['Harbourvale', 'Harbor Vale'],
  venues: ['Lantern Hall', 'Boathouse Gallery'],
  timeZone: 'America/Chicago',
};

export const OLD_QUAY: Place = {
  city: 'Old Quay',
  aliases: ['Oldquay'],
  venues: ['Tide Pavilion'],
  timeZone: 'America/New_York',
};

export const PLACES: ReadonlyArray<Place> = [HARBORVALE, OLD_QUAY];

export const SOURCE_URL = 'https://news.harborvale.example/';

/** Invented hosts of a ticket seller and a video service, as private configuration names them. */
export const TICKET_HOST = 'seatline.example';
export const VIDEO_HOST = 'streamhall.example';

/**
 * The base context: run day 2026-12-07 in Los Angeles, a window of 120 days, so the last day
 * inside is 2027-04-06 (24 days to the end of December, then 31, 28, 31 and 6) and the first
 * day outside is 2027-04-07. An ordinary (not first-party, not listing) source.
 */
export const CONTEXT: SignalContext = {
  now: RUN_NOW,
  timeZone: 'America/Los_Angeles',
  windowDays: 120,
  places: PLACES,
  firstParty: false,
  sourceUrl: SOURCE_URL,
  ticketHosts: [TICKET_HOST],
  videoHosts: [VIDEO_HOST],
  entriesAreEvents: false,
};

export const LISTING: SignalContext = { ...CONTEXT, entriesAreEvents: true };

/** Wednesday 2 December 2026, 10:00 in Los Angeles: a publication day before the run's day. */
export const PUBLISHED_DEC_2 = '2026-12-02T18:00:00.000Z';
/** Monday 7 December 2026, 08:00 in Los Angeles: published on the run's day, before the run. */
export const PUBLISHED_DEC_7 = '2026-12-07T16:00:00.000Z';

/** A text sentence and a title with no date and no word for an occasion. */
export const NEUTRAL_TITLE = 'Rowing club notes';
export const NEUTRAL_SENTENCE = 'The club meets weekly.';

export const entry = (fields: Partial<FeedItem> = {}): FeedItem => ({
  key: 'item-1',
  url: null,
  title: NEUTRAL_TITLE,
  text: NEUTRAL_SENTENCE,
  publishedAt: null,
  ...fields,
});

/** Reads an entry with frozen inputs, so a reader that changes its input throws. */
export const read = (item: FeedItem, context: SignalContext = CONTEXT): EventSignal | null =>
  readEventSignal(deepFreeze({ ...item }), deepFreeze(structuredClone(context)));

/** The signal of an entry, or a test failure that says there was none. */
export const signalOf = (item: FeedItem, context: SignalContext = CONTEXT): EventSignal => {
  const signal = read(item, context);
  if (signal === null) throw new Error('expected a signal, got null');
  return signal;
};

export const dateOf = (item: FeedItem, context: SignalContext = CONTEXT): string | null =>
  read(item, context)?.facts.date ?? null;

// ---------------------------------------------------------------------------------------
// Days, for the property's oracle and for checking hand-written constants.

const DAY_MS = 86_400_000;

/** The calendar day of an instant in a zone, as YYYY-MM-DD, from the platform's zone data. */
export const dayIn = (instant: number, timeZone: string): string => {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(instant));
  const part = (type: string): string => parts.find((p) => p.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
};

const toUtc = (day: string): number =>
  Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)));

export const addDays = (day: string, days: number): string =>
  new Date(toUtc(day) + days * DAY_MS).toISOString().slice(0, 10);

export const isRealDay = (value: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  return new Date(toUtc(value)).toISOString().slice(0, 10) === value;
};

export const isRealMonth = (value: string): boolean => {
  if (!/^\d{4}-\d{2}$/.test(value)) return false;
  const month = Number(value.slice(5, 7));
  return month >= 1 && month <= 12;
};

export const firstDayOfMonth = (month: string): string => `${month}-01`;

export const lastDayOfMonth = (month: string): string => {
  const next = Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 1);
  return new Date(next - DAY_MS).toISOString().slice(0, 10);
};

export const isZoneName = (name: string): boolean => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: name });
    return true;
  } catch {
    return false;
  }
};

// ---------------------------------------------------------------------------------------
// Putting a signal into an event record (criterion 9).

export const evidenceFor = (item: FeedItem): Evidence => ({
  id: 'ev-0123456789abcdef01234567',
  source: asSourceId('src-001'),
  authority: 'secondary',
  itemKey: item.key,
  url: null,
  title: 'Invented evidence title',
  publishedAt: null,
  firstSeen: '2026-12-07',
  match: 'name',
  excerpt: 'Invented excerpt.',
  contentHash: 'a'.repeat(64),
});

/**
 * The facts are stored unchanged by createEvent (nothing had to be dropped as unstorable),
 * and the record passes the event file's own checks in both directions.
 */
export const expectStorable = (item: FeedItem, facts: EventFacts, today: string): void => {
  const record = createEvent(deepFreeze({ evidence: evidenceFor(item), facts, today }));
  expect(factsOf(record), 'the facts are stored as read').toEqual(factsOf(facts));
  expect(decodeEventsSuccess(JSON.parse(encodeEventsFile([record])))).toEqual([record]);
};
