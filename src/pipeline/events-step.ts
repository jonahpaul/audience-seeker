// Events in a run, the pure part (docs/decisions/0021, rules 5 to 8 and 16; contracts C02 to C07
// and C13).
//
// Pure: no clock, environment or store. The run supplies the configuration, its day, the stored
// events and signals, the evidence after this run's merge, and the signals it read from this
// run's matched entries. This step only puts 0019's matching and 0020's scoring in order and
// decides which signals are kept.
//
// "Changed" is decided here, not by the merge ("Added after the review"): an entry is changed
// when it has no stored signal or its stored signal was read from other content (the hashes
// differ). So a change that a failed run, or a run with the feature off, already put in the
// evidence file is still applied by the next run.
//
// The result does not depend on the order of any input list: matching and scoring do not, the
// signals are keyed by evidence id, and both lists come back sorted by id.
import { applySightings, type Sighting } from '../domain/event-match.js';
import { rescore, type ScoredItem, statusFor } from '../domain/event-score.js';
import type { EventSignal } from '../domain/event-signal.js';
import type { EventsConfig } from '../domain/events-config.js';
import { isRealDate } from '../domain/dates.js';
import type { EventRecord } from '../domain/events.js';
import type { Evidence } from '../domain/records.js';
import { encodeSignalsFile, type StoredSignal } from '../domain/signals.js';

export interface ReadSignal {
  readonly evidenceId: string;
  readonly signal: EventSignal;
}

export interface EventsStepInput {
  readonly config: EventsConfig;
  readonly today: string; // 'YYYY-MM-DD', the run's day
  readonly events: ReadonlyArray<EventRecord>; // stored
  readonly signals: ReadonlyArray<StoredSignal>; // stored
  readonly evidence: ReadonlyArray<Evidence>; // after this run's merge
  readonly read: ReadonlyArray<ReadSignal>; // one per matched entry of this run that carries a signal
  readonly unread: ReadonlyArray<string>; // evidence ids of matched entries of this run that carry none
}

export interface EventsStepResult {
  readonly events: ReadonlyArray<EventRecord>; // sorted by id
  readonly signals: ReadonlyArray<StoredSignal>; // sorted by id
}

/** Ascending by UTF-16 code unit: the order of the `<` operator on strings. */
const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** One signal's canonical text, to choose between two with one id whatever their order. */
const signalText = (signal: StoredSignal): string => encodeSignalsFile([signal]);

/**
 * The stored signals by id. Two with one id (never in a decoded file) keep the one whose text
 * sorts first, so the order of the list does not matter.
 */
const storedById = (signals: ReadonlyArray<StoredSignal>): Map<string, StoredSignal> => {
  const byId = new Map<string, StoredSignal>();
  for (const signal of signals) {
    const other = byId.get(signal.id);
    if (other === undefined || byCodeUnit(signalText(signal), signalText(other)) < 0) {
      byId.set(signal.id, signal);
    }
  }
  return byId;
};

/** What is stored of a read signal (rule 7): with its record's present content hash. */
const toStored = (record: Evidence, signal: EventSignal): StoredSignal => ({
  id: record.id,
  contentHash: record.contentHash,
  wording: signal.wording,
  attributed: signal.attributed,
  livestream: signal.facts.livestreamUrl !== null,
  notice: signal.notice,
});

/** The host of an entry's address, lower case, or null when there is none (rule 8). */
const hostOf = (url: string | null): string | null => {
  if (url === null) return null;
  const parsed = URL.parse(url);
  if (parsed === null) return null;
  const host = parsed.hostname.toLowerCase();
  return host === '' ? null : host;
};

/** Rule 8: the record's source, authority, instants, hash and host; the rest from the signal. */
const scoredItemOf = (record: Evidence, signal: StoredSignal): ScoredItem => ({
  id: record.id,
  source: record.source,
  authority: record.authority,
  host: hostOf(record.url),
  contentHash: record.contentHash,
  publishedAt: record.publishedAt,
  firstSeen: record.firstSeen,
  wording: signal.wording,
  attributed: signal.attributed,
  livestream: signal.livestream,
  notice: signal.notice,
});

/**
 * A frozen event ("Added after the reviewer confirmed these fixes"): its score and status stay
 * as stored, except that it becomes `past` once its date has passed (rule 8), with the score as
 * stored and the change dated `today` in its history, as rescore records one.
 */
const frozen = (event: EventRecord, today: string): EventRecord => {
  if (!isRealDate(today) || event.status === 'past') return event;
  // With no items, statusFor answers `past` exactly when the date lies before today.
  const past = statusFor({ score: event.score, items: [], date: event.date, today }) === 'past';
  if (!past) return event;
  return {
    ...event,
    status: 'past',
    changeHistory: [
      ...event.changeHistory,
      { on: today, field: 'status', from: event.status, to: 'past' },
    ],
  };
};

/**
 * The events and signals after this run (rules 5 to 8, with "Added after the review").
 *
 * Preconditions, as the run gives them: evidence ids are unique; `read` and `unread` are
 * disjoint and name one entry each. A read signal whose id is not in the evidence is no
 * sighting and is not stored. Two read signals with one id (the run never gives them) count as
 * the last one.
 */
export const eventsStep = (input: EventsStepInput): EventsStepResult => {
  const records = new Map<string, Evidence>();
  for (const record of input.evidence) records.set(record.id, record);

  // A stored signal whose id is not in the evidence file is dropped.
  const signals = new Map<string, StoredSignal>();
  for (const [id, signal] of storedById(input.signals)) {
    if (records.has(id)) signals.set(id, signal);
  }
  /** Changed: no stored signal, or one read from other content than the record holds now. */
  const isChanged = (record: Evidence): boolean =>
    signals.get(record.id)?.contentHash !== record.contentHash;

  // Rules 5 and 6, as amended: each read signal with its record is a sighting, marked changed
  // by the hashes. Decided against the stored signals before any is replaced.
  const sightings: Sighting[] = [];
  const replaced: StoredSignal[] = [];
  const read = new Map<string, EventSignal>();
  for (const one of input.read) read.set(one.evidenceId, one.signal);
  for (const [id, signal] of read) {
    const record = records.get(id);
    if (record === undefined) continue;
    const changed = isChanged(record);
    sightings.push({ evidence: record, facts: signal.facts, changed });
    // A read signal replaces the stored one exactly when the sighting is changed.
    if (changed) replaced.push(toStored(record, signal));
  }
  // An entry read with no signal loses its stored signal when the hashes differ (it stays in its
  // event's evidence) and keeps it when they are equal. An entry not read keeps what it has.
  const lost: string[] = [];
  for (const id of input.unread) {
    const record = records.get(id);
    if (record !== undefined && signals.has(id) && isChanged(record)) lost.push(id);
  }
  for (const signal of replaced) signals.set(signal.id, signal);
  for (const id of lost) signals.delete(id);
  const applied = applySightings({ events: input.events, sightings, today: input.today });

  // Rule 8: every event, touched or not, is rescored from its evidence that has a stored signal,
  // unless one of those signals is stale after this run's reads (its hash differs from the
  // record's): then the event's score and status stay as stored, since the stale signal may
  // contradict what the event already shows (a failed signals write, or a reader that threw).
  const context = { today: input.today, officeEnds: input.config.officeEnds };
  const events = applied
    .map((event) => {
      const items: ScoredItem[] = [];
      let stale = false;
      for (const id of event.evidence) {
        const record = records.get(id);
        const signal = signals.get(id);
        if (record === undefined || signal === undefined) continue;
        if (signal.contentHash !== record.contentHash) stale = true;
        items.push(scoredItemOf(record, signal));
      }
      return stale ? frozen(event, input.today) : rescore(event, items, context);
    })
    .sort((x, y) => byCodeUnit(x.id, y.id));

  return {
    events,
    signals: [...signals.values()].sort((x, y) => byCodeUnit(x.id, y.id)),
  };
};
