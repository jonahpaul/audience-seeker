// One collection run (docs/decisions/0006, "The run", with catch-up from 0009, paged JSON
// sources from 0010, page sources from 0011, rendered-page sources and the adapter selection
// from 0013, and keyed JSON sources from 0015; contracts C08, C09, C11, C12, C13, C14, C16,
// C17, C22, C23).
//
// Reads the configuration and the stored state, fetches the sources that are due by their
// stored check times one at a time, keeps the items that mention the subject, and writes the
// new state, the day's digest and the dashboard. Every rule lives in the domain and notify modules; this file only puts
// them in order.
//
// What it guards against:
// - Stored state is never replaced by empty state: configuration and state are read and
//   decoded before any request, and a file that exists but does not decode ends the run.
// - One source never stops the others: a fetch failure, a malformed answer or a defect in its
//   processing is that source's outcome, and the run goes on.
// - A source's check time moves only after a usable answer (`ok`), so a source that failed is
//   tried again by the next run, even in the same slot. The one exception is a source that
//   said "slow down" (`rate_limited`, docs/decisions/0012): it still fails, but its check time
//   moves with its validators kept, so it waits for its next slot.
// - A paged source is all or nothing: a listing that failed or was cut short on any page
//   keeps nothing of the run. A next address from fetched text is requested only on the
//   source's own https host and port, once per run, and at most `max_pages` pages are read,
//   within a time budget on the injected Clock.
// - A file is written only when its text changes, state first, then the digest, then the
//   dashboard; a failed write ends the run and leaves earlier files as written.
// - A run reads only the sources whose adapter it was given (docs/decisions/0013). Any other
//   source is left exactly as it is: no request, no log line, its markers entry, health row
//   and evidence kept. By default every adapter but `rendered-page` is read.
// - A rendered-page source is read through the Renderer, which the run looks up only when it
//   meets one; without a Renderer that source fails with `internal`. The fetcher is never
//   asked for it.
// - A keyed json-api source (docs/decisions/0015) gets its value from the Credentials service,
//   which the run looks up only when it meets one, and asks once per run. The value goes to
//   the fetcher beside the address, never in it. No value is `credential_missing`: no request,
//   state kept, check time not moved. Without the service the source fails with `internal`. An
//   answer that repeats the value is `malformed` and nothing of it is kept.
// - On a source with an age limit (docs/decisions/0016), an entry whose known publication
//   instant lies more than the limit before this run's start on the Clock is dropped before
//   the subject match and only counted. It can neither add nor change a record. The checks
//   that refuse a whole answer still see every entry, and a refused answer counts nothing.
// - Events (docs/decisions/0021) are made only when config/events.json is present. Without it
//   the run reads and writes no event file and is byte for byte what it was before. With it,
//   the stored events and signals are read before any request, a signal is read from each entry
//   that becomes an evidence record, and the pure events step (events-step.ts) joins matching
//   and scoring after the evidence merge. A failed or "not modified" source gives no sightings,
//   so its events and signals stay as stored, apart from rescoring by date.
// - With events on, the run also writes state/alerts.json (docs/decisions/0026, part A): the
//   alerts alertsFor gives for the day, the events and the evidence it stores, after the signals
//   file and before the markers. The stored file is only compared with the new text, never
//   decoded: whatever an older run left there is replaced, and changes nothing else.
// - Only the logger prints, and only counts, source ids, adapter types and error classes. A
//   RunFailure is a class alone. Nothing configured or fetched reaches either, and neither the
//   name of a credential's variable or parameter nor its value does. Of events and alerts, only
//   counts are logged: no id, key, title, body, date or place.
import { Clock, Effect, Option, Result } from 'effect';

import { type Malformed, parseFeed } from '../adapters/feed.js';
import { parseJsonItems, parseJsonPage } from '../adapters/json-api.js';
import { encodeAlertsFile, writableAlerts } from '../domain/alerts-file.js';
import { parsePageItems } from '../adapters/page.js';
import {
  type AdapterType,
  decodeSourcesConfig,
  type JsonMapping,
  selectSources,
  type Source,
  type SourceId,
  type SourcesConfig,
  tickStart,
} from '../domain/config.js';
import { localDate, utcInstantText } from '../domain/dates.js';
import { parseHttpUrl } from '../domain/decoding.js';
import { type EventSignal, readEventSignal, type SignalContext } from '../domain/event-signal.js';
import { decodeEventsConfig, type EventsConfig } from '../domain/events-config.js';
import { decodeEventsFile, encodeEventsFile, type EventRecord } from '../domain/events.js';
import {
  decodeHealthFile,
  encodeHealthFile,
  type RunOutcome,
  type SourceHealth,
  updateHealth,
} from '../domain/health.js';
import {
  decodeMarkersFile,
  EMPTY_MARKERS,
  encodeMarkersFile,
  type Markers,
  type SourceMarkers,
} from '../domain/markers.js';
import {
  decodeEvidenceFile,
  encodeEvidenceFile,
  type Evidence,
  type FeedItem,
  isTooOld,
  makeEvidence,
  mergeEvidence,
  type MergeResult,
} from '../domain/records.js';
import { decodeSignalsFile, encodeSignalsFile, type StoredSignal } from '../domain/signals.js';
import { decodeSubjectConfig, type SubjectConfig } from '../domain/subject.js';
import { cleanText } from '../domain/text.js';
import { alertsFor } from '../notify/alerts.js';
import { renderDashboard } from '../notify/dashboard.js';
import { renderDigest } from '../notify/digest.js';
import { Credentials, MIN_CREDENTIAL_LENGTH } from '../services/credentials.js';
import { type FetchFailure, Fetcher, type FetchRequest } from '../services/fetcher.js';
import { type ErrorClass, log, LogSink } from '../services/logger.js';
import { type RenderFailure, Renderer } from '../services/renderer.js';
import { Store } from '../services/store.js';
import { eventsStep, type ReadSignal } from './events-step.js';

export interface RunSummary {
  readonly sources: number; // selected: fetchable and due
  readonly failed: number;
  readonly items: number; // parsed
  readonly matched: number; // mentioned the subject
  readonly stored: number; // added or changed
  readonly tooOld?: number; // dropped by an age limit (docs/decisions/0016); only when above zero
  // Only when config/events.json is present (docs/decisions/0021, rule 14):
  readonly events?: number; // events stored after the run
  readonly eventsChanged?: number; // events that are new or differ from what was stored
  // Entries whose signal could not be read ("Added after the review"); only when above zero.
  readonly signalsFailed?: number;
  // Only when config/events.json is present (docs/decisions/0026, part A, rule 6):
  readonly alerts?: number; // alerts in state/alerts.json after the run
}

export interface RunFailure {
  readonly _tag: 'RunFailure';
  readonly errorClass: 'config' | 'storage' | 'internal';
}

export interface RunOptions {
  /** The adapters this run reads. Null: every adapter except 'rendered-page'. */
  readonly adapters: ReadonlyArray<AdapterType> | null;
}

/** The adapters a run reads when it is given none (docs/decisions/0013, rule 6). */
const DEFAULT_ADAPTERS: ReadonlyArray<AdapterType> = ['json-api', 'feed', 'page'];

const SOURCES_PATH = 'config/sources.json';
const SUBJECT_PATH = 'config/subject.json';
const EVENTS_CONFIG_PATH = 'config/events.json';
const EVIDENCE_PATH = 'state/evidence.json';
const HEALTH_PATH = 'state/health.json';
const SIGNALS_PATH = 'state/signals.json';
const EVENTS_PATH = 'state/events.json';
const ALERTS_PATH = 'state/alerts.json';
const MARKERS_PATH = 'state/markers.json';
const README_PATH = 'README.md';
const digestPath = (today: string): string => `digest/${today}.md`;

const runFailure = (errorClass: RunFailure['errorClass']): RunFailure => ({
  _tag: 'RunFailure',
  errorClass,
});

type StoreService = (typeof Store)['Service'];
type FetcherService = (typeof Fetcher)['Service'];

// ---------------------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------------------

const NOT_JSON = Symbol('not JSON');

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return NOT_JSON; // the parser's message may quote the text, so it is not kept
  }
};

const readText = (store: StoreService, path: string): Effect.Effect<string | null, RunFailure> =>
  store.read(path).pipe(Effect.mapError(() => runFailure('storage')));

/** A configuration file: missing, not JSON or not valid is `config`. */
const readConfig = <A>(
  store: StoreService,
  path: string,
  decode: (input: unknown) => Result.Result<A, unknown>,
): Effect.Effect<A, RunFailure> =>
  Effect.gen(function* () {
    const text = yield* readText(store, path);
    if (text === null) return yield* Effect.fail(runFailure('config'));
    const parsed = parseJson(text);
    if (parsed === NOT_JSON) return yield* Effect.fail(runFailure('config'));
    const decoded = decode(parsed);
    if (Result.isFailure(decoded)) return yield* Effect.fail(runFailure('config'));
    return decoded.success;
  });

/**
 * config/events.json (docs/decisions/0021, rules 1 and 2): null when absent, which turns events
 * off. Present but not JSON, not valid, or naming a listing source that is not a configured
 * source is `config`.
 */
const readEventsConfig = (
  store: StoreService,
  sources: SourcesConfig,
): Effect.Effect<EventsConfig | null, RunFailure> =>
  Effect.gen(function* () {
    const text = yield* readText(store, EVENTS_CONFIG_PATH);
    if (text === null) return null;
    const parsed = parseJson(text);
    if (parsed === NOT_JSON) return yield* Effect.fail(runFailure('config'));
    const decoded = decodeEventsConfig(parsed);
    if (Result.isFailure(decoded)) return yield* Effect.fail(runFailure('config'));
    const configured = new Set<string>(sources.sources.map((source) => source.id));
    if (!decoded.success.listingSources.every((id) => configured.has(id))) {
      return yield* Effect.fail(runFailure('config'));
    }
    return decoded.success;
  });

interface StateFile<A> {
  readonly text: string | null; // as read, to compare with the new text
  readonly value: A;
}

/** A state file: missing is `empty`; present but empty, not JSON or not valid is `storage`. */
const readState = <A>(
  store: StoreService,
  path: string,
  decode: (input: unknown) => Result.Result<A, unknown>,
  empty: A,
): Effect.Effect<StateFile<A>, RunFailure> =>
  Effect.gen(function* () {
    const text = yield* readText(store, path);
    if (text === null) return { text, value: empty };
    const parsed = parseJson(text);
    if (parsed === NOT_JSON) return yield* Effect.fail(runFailure('storage'));
    const decoded = decode(parsed);
    if (Result.isFailure(decoded)) return yield* Effect.fail(runFailure('storage'));
    return { text, value: decoded.success };
  });

// ---------------------------------------------------------------------------------------
// One source
// ---------------------------------------------------------------------------------------

interface NewMarkers {
  readonly etag: string | null;
  readonly lastModified: string | null;
}

interface SourceResult {
  readonly outcome: RunOutcome;
  readonly errorClass: ErrorClass | null; // set when the outcome is not 'ok'
  readonly items: number;
  readonly tooOld: number; // of `items`, dropped by the source's age limit (0016)
  readonly records: ReadonlyArray<Evidence>;
  // With events on (docs/decisions/0021, rule 4): one per evidence id whose signal was read,
  // with that signal or null; an id whose reading threw is left out. Empty with events off.
  readonly signals: ReadonlyArray<readonly [evidenceId: string, signal: EventSignal | null]>;
  readonly signalsFailed: number; // records whose signal could not be read (the reader threw)
  // Set when the outcome is 'ok', and for a `rate_limited` failure (docs/decisions/0012):
  // the source gets this run's check time with these validators. Null: kept as is.
  readonly markers: NewMarkers | null;
}

const failedWith = (errorClass: ErrorClass): SourceResult => ({
  outcome: errorClass === 'malformed' ? 'malformed' : 'failed',
  errorClass,
  items: 0,
  tooOld: 0,
  records: [],
  signals: [],
  signalsFailed: 0,
  markers: null,
});

const FETCH_CLASSES: ReadonlyArray<FetchFailure['errorClass']> = [
  'network',
  'timeout',
  'http_client_error',
  'rate_limited',
  'http_server_error',
  'too_large',
];

/** The class of a fetch failure; anything a fetcher should not have given is `internal`. */
const fetchClassOf = (failure: FetchFailure): ErrorClass =>
  FETCH_CLASSES.find((errorClass) => errorClass === failure.errorClass) ?? 'internal';

interface SourceContext {
  readonly fetcher: FetcherService;
  readonly config: SourcesConfig;
  readonly subject: SubjectConfig;
  readonly today: string;
  readonly startedAt: number; // the run's start on the injected Clock, for the age limit (0016)
  readonly stored: SourceMarkers | undefined;
  // Reads an entry's event signal; null when events are off (docs/decisions/0021, rule 4).
  readonly readSignal: SignalReader | null;
}

type SignalReader = (item: FeedItem, source: Source) => EventSignal | null;

/** How an entry's event signal is read: readEventSignal (0018), unless a test gives another. */
export type ReadEventSignal = (item: FeedItem, context: SignalContext) => EventSignal | null;

/** The authorities that speak for the subject, the office or the organizer (0021, rule 4). */
const FIRST_PARTY: ReadonlySet<string> = new Set([
  'official_office',
  'subject_first_party',
  'organizer_first_party',
]);

/** Rule 4 of docs/decisions/0021: an entry's signal, read with the run's own context. */
const signalReader = (
  read: ReadEventSignal,
  events: EventsConfig,
  sources: SourcesConfig,
  startedAt: number,
): SignalReader => {
  const listing = new Set<string>(events.listingSources);
  return (item, source) =>
    read(item, {
      now: startedAt,
      timeZone: sources.timeZone,
      windowDays: events.windowDays,
      places: events.places,
      firstParty: FIRST_PARTY.has(source.authority),
      sourceUrl: source.url,
      ticketHosts: events.ticketHosts,
      videoHosts: events.videoHosts,
      entriesAreEvents: listing.has(source.id),
    });
};

/** The source's stored validators, unchanged: both null when it has no entry. */
const keptMarkers = (context: SourceContext): NewMarkers => ({
  etag: context.stored?.etag ?? null,
  lastModified: context.stored?.lastModified ?? null,
});

/**
 * The result of a failed fetch. A source that said "slow down" (`rate_limited`) is still a
 * failure, but it gets this run's check time with its stored validators kept, so it is not
 * asked again before its next cadence slot (docs/decisions/0012, rule 4). Every other class
 * keeps the whole entry, and the source is tried again by the next run.
 */
const fetchFailed = (failure: FetchFailure, context: SourceContext): SourceResult => {
  const errorClass = fetchClassOf(failure);
  const result = failedWith(errorClass);
  return errorClass === 'rate_limited' ? { ...result, markers: keptMarkers(context) } : result;
};

type Parse = (body: string) => Result.Result<ReadonlyArray<FeedItem>, Malformed>;

/** How a source is read: one answer through a parser, or page after page (0010). */
type Reading =
  | { readonly _tag: 'Single'; readonly parse: Parse }
  | { readonly _tag: 'Paged'; readonly mapping: JsonMapping; readonly maxPages: number };

/** The decoder's upper bound for `max_pages`; a hand-built mapping is held to it as well. */
const MAX_PAGES_LIMIT = 100;

/** How the source's adapter reads it, or null when the source cannot be read. */
const readingOf = (source: Source): Reading | null => {
  if (source.adapter === 'feed') return { _tag: 'Single', parse: parseFeed };
  if (source.adapter === 'page') {
    // A page is read like a feed, through its mapping, with the source's own address as the
    // address its links resolve against (docs/decisions/0011). A decoded page source always
    // carries its mapping; a hand-built one may not.
    const page = source.page;
    if (page === undefined) return null;
    return { _tag: 'Single', parse: (body) => parsePageItems(body, page, source.url) };
  }
  // A json-api source always carries its mapping once decoded; a hand-built one may not.
  const mapping = source.json;
  if (mapping === undefined) return null;
  if (mapping.next === undefined) {
    return { _tag: 'Single', parse: (body) => parseJsonItems(body, mapping) };
  }
  // Decoding gives `next` only together with a limit from 2 to 100; a hand-built one may not.
  const maxPages = mapping.maxPages;
  if (
    maxPages === undefined ||
    !Number.isInteger(maxPages) ||
    maxPages < 1 ||
    maxPages > MAX_PAGES_LIMIT
  ) {
    return null;
  }
  return { _tag: 'Paged', mapping, maxPages };
};

/** The record of an item, or null when it does not mention the subject. */
const recordOf = (item: FeedItem, source: Source, context: SourceContext): Evidence | null =>
  makeEvidence({
    item,
    source,
    subject: context.subject,
    timeZone: context.config.timeZone,
    today: context.today,
  });

/**
 * The result of a usable answer: the records of the items that mention the subject. An item
 * that is too old for the source's age limit is dropped first, before the subject match, and
 * only counted (docs/decisions/0016, rule 4); so it can neither add nor change a record. With
 * events on, the signal of each item that became a record is read here, the one place the
 * item's text is in hand (docs/decisions/0021, rule 4); an item that is not kept is never read.
 * A reader that throws costs that one entry ("Added after the review"): its record is kept, it
 * is in neither list of the events step, so its stored signal stays, and it is only counted.
 * What was thrown may hold fetched text, so it is dropped unread.
 */
const okWith = (
  source: Source,
  items: ReadonlyArray<FeedItem>,
  context: SourceContext,
  markers: NewMarkers,
): SourceResult => {
  const limit = source.maxAgeDays;
  const records: Array<Evidence> = [];
  // By evidence id: a later entry with the same id replaces an earlier one, as its record does.
  const signals = new Map<string, EventSignal | null>();
  // Ids whose signal could not be read in this run: left out of both lists of the events step,
  // whatever another entry with the same id gave, before or after ("Added after the reviewer
  // confirmed these fixes").
  const unreadable = new Set<string>();
  let signalsFailed = 0;
  let tooOld = 0;
  for (const item of items) {
    if (limit !== undefined && isTooOld(item.publishedAt, limit, context.startedAt)) {
      tooOld += 1;
      continue;
    }
    const record = recordOf(item, source, context);
    if (record === null) continue;
    records.push(record);
    if (context.readSignal === null) continue;
    try {
      const signal = context.readSignal(item, source);
      if (!unreadable.has(record.id)) signals.set(record.id, signal);
    } catch {
      signalsFailed += 1;
      unreadable.add(record.id);
      signals.delete(record.id);
    }
  }
  return {
    outcome: 'ok',
    errorClass: null,
    items: items.length,
    tooOld,
    records,
    signals: [...signals],
    signalsFailed,
    markers,
  };
};

type Credential = NonNullable<FetchRequest['credential']>;

/** One run of percent escapes, in either letter case of the hex digits. */
const PERCENT_RUN = /(?:%[0-9A-Fa-f]{2})+/g;

/** Not fatal: a byte sequence that is not UTF-8 becomes U+FFFD and the rest is kept. */
const UTF8 = new TextDecoder('utf-8');

/**
 * The text with every well-formed percent escape decoded once, as UTF-8. A `%` that does not
 * start an escape stays as it is. One pass, linear in the length of the text.
 */
const percentDecodeOnce = (text: string): string =>
  text.replace(PERCENT_RUN, (run) => {
    const bytes = new Uint8Array(run.length / 3);
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Number.parseInt(run.slice(3 * i + 1, 3 * i + 3), 16);
    }
    return UTF8.decode(bytes);
  });

/** The rounds of percent-decoding looked through (docs/decisions/0015, "Added after the review"). */
const DECODE_ROUNDS = 3;

/**
 * A test for text that repeats the credential's value (docs/decisions/0015, rule 5 and "Added
 * after the review"). The text is looked at as it is and as cleaning would store it (0003: NFKC,
 * invisible characters removed), and each of the two after up to three rounds of
 * percent-decoding. In each, the value is looked for as it is, as encodeURIComponent writes it,
 * and as the URL parser sends that (`'` as `%27`). Every round is one linear pass over the text.
 */
const repeatsValue = (credential: Credential): ((text: string | null) => boolean) => {
  const value = credential.value;
  const forms = new Set<string>([value]);
  try {
    const encoded = encodeURIComponent(value);
    forms.add(encoded);
    forms.add(encoded.replaceAll("'", '%27'));
  } catch {
    // A lone surrogate: the fetcher cannot send it either.
  }
  const holdsAForm = (text: string): boolean => {
    for (const form of forms) if (text.includes(form)) return true;
    return false;
  };
  const decodedHolds = (text: string): boolean => {
    let current = text;
    for (let round = 0; ; round += 1) {
      if (holdsAForm(current)) return true;
      if (round === DECODE_ROUNDS) return false;
      const next = percentDecodeOnce(current);
      if (next === current) return false;
      current = next;
    }
  };
  return (text) => {
    if (text === null) return false;
    if (decodedHolds(text)) return true;
    const cleaned = cleanText(text);
    return cleaned !== text && decodedHolds(cleaned);
  };
};

/** True when any field of any item, as the adapter read it, satisfies `repeats`. */
const anyItemRepeats = (
  items: ReadonlyArray<FeedItem>,
  repeats: (text: string | null) => boolean,
): boolean =>
  items.some(
    (item) =>
      repeats(item.key) ||
      repeats(item.url) ||
      repeats(item.title) ||
      repeats(item.text) ||
      repeats(item.publishedAt),
  );

/** True when any text field of any record that would be stored satisfies `repeats`. */
const anyRecordRepeats = (
  records: ReadonlyArray<Evidence>,
  repeats: (text: string | null) => boolean,
): boolean =>
  records.some((record) =>
    Object.values(record).some((field) => typeof field === 'string' && repeats(field)),
  );

const processAnswer = (
  source: Source,
  parse: Parse,
  context: SourceContext,
  credential: Credential | null,
): Effect.Effect<SourceResult> =>
  Effect.gen(function* () {
    const answer = yield* Effect.result(
      context.fetcher.fetch({
        url: source.url,
        etag: context.stored?.etag ?? null,
        lastModified: context.stored?.lastModified ?? null,
        // Only the fetcher puts it in the address (docs/decisions/0015, rule 4).
        ...(credential === null ? {} : { credential }),
      }),
    );
    if (Result.isFailure(answer)) return fetchFailed(answer.failure, context);
    const response = answer.success;
    if (response._tag === 'NotModified') {
      // The stored validators stay; the check time still moves.
      const markers = keptMarkers(context);
      return {
        outcome: 'ok',
        errorClass: null,
        items: 0,
        tooOld: 0,
        records: [],
        signals: [],
        signalsFailed: 0,
        markers,
      };
    }
    // An answer that repeats the credential is refused whole, its validators included, so the
    // value can reach no record, marker, digest or dashboard (docs/decisions/0015, rule 5).
    const repeats = credential === null ? null : repeatsValue(credential);
    if (
      repeats !== null &&
      (repeats(response.body) || repeats(response.etag) || repeats(response.lastModified))
    ) {
      return failedWith('malformed');
    }
    const parsed = parse(response.body);
    // A malformed answer keeps the stored markers, even when it carries new ones.
    if (Result.isFailure(parsed)) return failedWith('malformed');
    // The fields as read, after JSON escapes and entities are decoded, are checked as well.
    if (repeats !== null && anyItemRepeats(parsed.success, repeats)) return failedWith('malformed');
    // And every field of every record exactly as it would be stored, after cleaning. The records
    // of entries that the age limit drops are looked at too (docs/decisions/0016, rule 7).
    if (repeats !== null) {
      const all = parsed.success.map((item) => recordOf(item, source, context));
      if (
        anyRecordRepeats(
          all.filter((record) => record !== null),
          repeats,
        )
      ) {
        return failedWith('malformed');
      }
    }
    return okWith(source, parsed.success, context, {
      etag: response.etag,
      lastModified: response.lastModified,
    });
  });

// ---------------------------------------------------------------------------------------
// Paged sources (docs/decisions/0010)
// ---------------------------------------------------------------------------------------

/** `https://`, `HTTP://` and the like, with any further slashes the URL parser skips. */
const SCHEME_AND_SLASHES = /^[A-Za-z]+:[/\\]*/;

/**
 * True when the authority of the address as written holds an `@`, even with empty user
 * information (`https://@host/`), which the parsed URL no longer shows. The authority ends
 * where the URL parser ends it for http and https: at `/`, `\`, `?` or `#`.
 */
const writtenWithUserInfo = (text: string): boolean => {
  const rest = text.replace(SCHEME_AND_SLASHES, '');
  const end = rest.search(/[/\\?#]/);
  return (end === -1 ? rest : rest.slice(0, end)).includes('@');
};

/**
 * The next address as a parsed URL when it may be requested, else null: an absolute https
 * address, never resolved against another, with no user information and the same host and
 * port as the source's address. The parser drops a default port, so `:443` equals none.
 */
const followable = (next: string, origin: URL): URL | null => {
  const target = parseHttpUrl(next);
  if (target === null || target.protocol !== 'https:' || origin.protocol !== 'https:') return null;
  if (target.username !== '' || target.password !== '' || writtenWithUserInfo(next)) return null;
  if (target.hostname !== origin.hostname || target.port !== origin.port) return null;
  return target;
};

/**
 * The time a paged source may spend (docs/decisions/0010, rule 8). The scheduled job has a
 * fixed limit and state is written only at the end, so one slow listing must not use it up.
 */
const PAGED_BUDGET_MILLIS = 180_000;

/** The address a request goes to, for telling whether it was requested before. */
const requestKey = (url: URL): string => {
  const copy = new URL(url.href);
  copy.hash = ''; // a fragment is never sent
  return copy.href;
};

/**
 * A paged source, page after page from its configured address, one request at a time. All
 * or nothing: the result is `ok` only when every page was read, and any failure, malformed
 * page, refused or repeated next address, a listing longer than `maxPages`, or a used-up time
 * budget gives a result with no items, no records and no markers, so nothing of this run is
 * kept for the source.
 */
const processPages = (
  source: Source,
  mapping: JsonMapping,
  maxPages: number,
  context: SourceContext,
): Effect.Effect<SourceResult> =>
  Effect.gen(function* () {
    const origin = parseHttpUrl(source.url);
    // A decoded source's address always parses; a hand-built one may not.
    if (origin === null) return failedWith('internal');
    const requested = new Set<string>([requestKey(origin)]);
    const items: Array<FeedItem> = [];
    const earlierKeys = new Set<string>();
    let url = source.url;
    // The budget is measured on the injected Clock from just before the first request.
    const startedAt = yield* Clock.currentTimeMillis;
    for (let pages = 1; ; pages += 1) {
      // No conditional headers: an unchanged first page says nothing about the others.
      const answer = yield* Effect.result(
        context.fetcher.fetch({ url, etag: null, lastModified: null }),
      );
      // Whichever page failed, nothing of the listing is kept; a 429 still sets the check time.
      if (Result.isFailure(answer)) return fetchFailed(answer.failure, context);
      const response = answer.success;
      // "Not modified" only answers a conditional request, and none was made.
      if (response._tag === 'NotModified') return failedWith('internal');
      const parsed = parseJsonPage(response.body, mapping);
      if (Result.isFailure(parsed)) return failedWith('malformed');
      // An item whose key appeared on an earlier page is ignored and not counted.
      const page = parsed.success;
      for (const item of page.items) if (!earlierKeys.has(item.key)) items.push(item);
      for (const item of page.items) earlierKeys.add(item.key);

      if (page.next === null) break;
      // A listing cut short by the limit must not look complete (C08).
      if (pages >= maxPages) return failedWith('malformed');
      const target = followable(page.next, origin);
      if (target === null) return failedWith('malformed');
      const key = requestKey(target);
      if (requested.has(key)) return failedWith('malformed'); // a loop
      requested.add(key);
      // The time budget (0010, rule 8): a source that has used it requests no further page.
      const elapsed = (yield* Clock.currentTimeMillis) - startedAt;
      if (elapsed >= PAGED_BUDGET_MILLIS) return failedWith('timeout');
      url = target.href;
    }
    // No validators are stored for a paged source; ones stored earlier are dropped.
    return okWith(source, items, context, { etag: null, lastModified: null });
  });

// ---------------------------------------------------------------------------------------
// Rendered-page sources (docs/decisions/0013)
// ---------------------------------------------------------------------------------------

const RENDER_CLASSES: ReadonlyArray<RenderFailure['errorClass']> = [
  'network',
  'timeout',
  'too_large',
  'internal',
];

/**
 * The run's own limits on a render (docs/decisions/0013, part A), whatever the renderer does:
 * the longest finished page read, in UTF-16 code units (the string's length), and the time a
 * render may take on the injected Clock before it is interrupted.
 */
const MAX_RENDERED_LENGTH = 2_000_000;
const RENDER_TIME_LIMIT_MILLIS = 60_000;

const renderTimedOut: RenderFailure = { _tag: 'RenderFailure', errorClass: 'timeout' };

/** The class of a render failure; anything a renderer should not have given is `internal`. */
const renderClassOf = (failure: RenderFailure): ErrorClass =>
  RENDER_CLASSES.find((errorClass) => errorClass === failure.errorClass) ?? 'internal';

/**
 * A rendered-page source: one render of its https address, the finished page read by the page
 * adapter of 0011 with the source's mapping and address. No validators are kept, so an `ok`
 * answer stores `checked` alone. Without a Renderer, the source fails with `internal`. A render
 * that has not answered within the time limit is interrupted and is `timeout`; a page longer
 * than the size limit is `too_large` and is not parsed.
 */
const processRendered = (source: Source, context: SourceContext): Effect.Effect<SourceResult> =>
  Effect.gen(function* () {
    // A decoded rendered source always carries both mappings and an https address; a
    // hand-built one may not, and is never rendered.
    const page = source.page;
    const render = source.render;
    if (page === undefined || render === undefined) return failedWith('internal');
    if (parseHttpUrl(source.url)?.protocol !== 'https:') return failedWith('internal');
    const renderer = yield* Effect.serviceOption(Renderer);
    if (Option.isNone(renderer)) return failedWith('internal');
    const answer = yield* Effect.result(
      renderer.value.render({ url: source.url, waitFor: render.waitFor }).pipe(
        // The timer runs on the injected Clock; when it wins, the render's fibre is interrupted.
        Effect.timeoutOrElse({
          duration: RENDER_TIME_LIMIT_MILLIS,
          orElse: () => Effect.fail(renderTimedOut),
        }),
      ),
    );
    if (Result.isFailure(answer)) return failedWith(renderClassOf(answer.failure));
    if (answer.success.length > MAX_RENDERED_LENGTH) return failedWith('too_large');
    const parsed = parsePageItems(answer.success, page, source.url);
    if (Result.isFailure(parsed)) return failedWith('malformed');
    return okWith(source, parsed.success, context, { etag: null, lastModified: null });
  });

// ---------------------------------------------------------------------------------------
// Keyed sources (docs/decisions/0015)
// ---------------------------------------------------------------------------------------

/** True when the source names either half of a credential. */
const namesCredential = (source: Source): boolean =>
  source.credentialEnv !== undefined || source.credentialParam !== undefined;

/**
 * A keyed json-api source: one request with the value the Credentials service gives for the
 * named variable, asked once, here, for a source the run has selected. Null, or a value shorter
 * than 8 characters, is `credential_missing`, with no request and nothing of the source's state
 * changed. Without a Credentials service the source fails with `internal`, as does a hand-built
 * source that breaks a rule decoding holds: both names, a json-api adapter, an https address and
 * no paging.
 */
const processKeyed = (
  source: Source,
  reading: Reading,
  context: SourceContext,
): Effect.Effect<SourceResult> =>
  Effect.gen(function* () {
    const variable = source.credentialEnv;
    const param = source.credentialParam;
    if (
      variable === undefined ||
      param === undefined ||
      source.adapter !== 'json-api' ||
      reading._tag !== 'Single' ||
      parseHttpUrl(source.url)?.protocol !== 'https:'
    ) {
      return failedWith('internal');
    }
    const credentials = yield* Effect.serviceOption(Credentials);
    if (Option.isNone(credentials)) return failedWith('internal');
    const value = yield* credentials.value.get(variable);
    // A value shorter than 8 characters is never used, whichever service gave it.
    if (value === null || value.length < MIN_CREDENTIAL_LENGTH) {
      return failedWith('credential_missing');
    }
    return yield* processAnswer(source, reading.parse, context, { param, value });
  });

/** A source that is fetched: every adapter but rendered-page. */
const processFetched = (source: Source, context: SourceContext): Effect.Effect<SourceResult> => {
  const reading = readingOf(source);
  if (reading === null) return Effect.succeed(failedWith('internal'));
  if (namesCredential(source)) return processKeyed(source, reading, context);
  return reading._tag === 'Single'
    ? processAnswer(source, reading.parse, context, null)
    : processPages(source, reading.mapping, reading.maxPages, context);
};

/** One source's result. Never fails: a defect in its processing is its own `internal`. */
const processSource = (source: Source, context: SourceContext): Effect.Effect<SourceResult> => {
  // Every adapter but rendered-page is fetched the same way and differs only in how the body
  // is read (docs/decisions/0008 replaces 0006's rule for json-api sources, and 0011 adds page
  // sources); a paged json-api source is read page after page (docs/decisions/0010). A
  // rendered-page source is rendered instead (docs/decisions/0013).
  // Only a json-api source may name a credential (docs/decisions/0015, rule 2); a hand-built
  // rendered source that names one is never rendered.
  const work =
    source.adapter !== 'rendered-page'
      ? processFetched(source, context)
      : namesCredential(source)
        ? Effect.succeed(failedWith('internal'))
        : processRendered(source, context);
  // The defect itself may hold fetched or configured text, so it is dropped unread.
  return work.pipe(Effect.catchDefect(() => Effect.succeed(failedWith('internal'))));
};

// ---------------------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------------------

/** True when the entry holds something: a check time or a validator. */
const hasContent = (entry: SourceMarkers): boolean =>
  entry.checked !== null || entry.etag !== null || entry.lastModified !== null;

/**
 * The markers of configured sources only, with this run's updates applied (`ok` answers, and
 * `rate_limited` failures with their stored validators, 0012): each gets its validators and
 * `checked`, the start of this run's tick. Every other entry of a configured source is kept
 * as it was (docs/decisions/0009).
 */
const nextMarkers = (
  stored: Markers,
  config: SourcesConfig,
  updates: ReadonlyArray<readonly [SourceId, NewMarkers]>,
  checked: string,
  latestDigest: string | null,
): Markers => {
  const configured = new Set<string>(config.sources.map((source) => source.id));
  const bySource = new Map<SourceId, SourceMarkers>();
  for (const entry of stored.sources) {
    if (configured.has(entry.source)) bySource.set(entry.source, entry);
  }
  for (const [source, markers] of updates) bySource.set(source, { source, ...markers, checked });
  // encodeMarkersFile sorts by source, so the Map's order never reaches the file.
  return { latestDigest, sources: [...bySource.values()].filter(hasContent) };
};

// ---------------------------------------------------------------------------------------
// Events (docs/decisions/0021)
// ---------------------------------------------------------------------------------------

/** What the run holds of events when config/events.json is present. */
interface EventState {
  readonly config: EventsConfig;
  readonly events: StateFile<ReadonlyArray<EventRecord>>;
  readonly signals: StateFile<ReadonlyArray<StoredSignal>>;
  // The stored alerts file as text, or null when absent (docs/decisions/0026, part A, rule 3):
  // only compared with the new text, never decoded.
  readonly alertsText: string | null;
}

type FileWrite = readonly [path: string, next: string, previous: string | null];

/** The events after a run, the writes of the event files, rule 14's counts and the alerts. */
interface EventsOutcome {
  readonly events: ReadonlyArray<EventRecord>;
  // The events file, then the signals file (rule 10 as amended): a failed events write leaves
  // the old content hashes stored, so the next run still sees the change. Then the alerts file
  // (docs/decisions/0026, part A, rule 2).
  readonly writes: ReadonlyArray<FileWrite>;
  readonly count: number; // events stored after the run
  readonly changed: number; // events that are new or differ from what was stored
  readonly alerts: number; // alerts written to the alerts file (0026, part A, rule 6)
}

/** The events that are new or whose stored text differs from what was stored (rule 14). */
const countChanged = (
  stored: ReadonlyArray<EventRecord>,
  next: ReadonlyArray<EventRecord>,
): number => {
  const before = new Map<string, string>();
  for (const event of stored) before.set(event.id, encodeEventsFile([event]));
  return next.filter((event) => before.get(event.id) !== encodeEventsFile([event])).length;
};

/**
 * Rules 5 to 8 through the pure step, after the evidence merge. `entrySignals` holds each
 * matched entry of this run, by evidence id, with the signal read from it or null.
 */
const stepEvents = (
  state: EventState,
  today: string,
  merged: MergeResult,
  entrySignals: ReadonlyMap<string, EventSignal | null>,
): EventsOutcome => {
  const read: Array<ReadSignal> = [];
  const unread: Array<string> = [];
  for (const [evidenceId, signal] of entrySignals) {
    if (signal === null) unread.push(evidenceId);
    else read.push({ evidenceId, signal });
  }
  const result = eventsStep({
    config: state.config,
    today,
    events: state.events.value,
    signals: state.signals.value,
    evidence: merged.evidence,
    read,
    unread,
  });
  // The alerts due for what this run stores: its day, its events and its evidence (0026, part A),
  // within the bounds the delivery script holds the file to ("Added after the review").
  const alerts = writableAlerts(
    alertsFor({ today, events: result.events, evidence: merged.evidence }),
  );
  return {
    events: result.events,
    writes: [
      [EVENTS_PATH, encodeEventsFile(result.events), state.events.text],
      [SIGNALS_PATH, encodeSignalsFile(result.signals), state.signals.text],
      [ALERTS_PATH, encodeAlertsFile(alerts), state.alertsText],
    ],
    count: result.events.length,
    changed: countChanged(state.events.value, result.events),
    alerts: alerts.length,
  };
};

const safeDuration = (millis: number): number =>
  Number.isSafeInteger(millis) && millis > 0 ? Math.min(millis, 1_000_000_000) : 0;

const collect = (
  adapters: ReadonlySet<AdapterType>,
  read: ReadEventSignal,
): Effect.Effect<RunSummary, RunFailure, Fetcher | Store | LogSink> =>
  Effect.gen(function* () {
    const startedAt = yield* Clock.currentTimeMillis;
    yield* log({ event: 'run_started' });
    const store = yield* Store;
    const fetcher = yield* Fetcher;

    // 1. Configuration.
    const config = yield* readConfig(store, SOURCES_PATH, decodeSourcesConfig);
    const subject = yield* readConfig(store, SUBJECT_PATH, decodeSubjectConfig);
    // Absent: events are off, and no event file is read or written (docs/decisions/0021, rule 1).
    const eventsConfig = yield* readEventsConfig(store, config);

    // 2. Stored state, before any request.
    const evidenceFile = yield* readState(store, EVIDENCE_PATH, decodeEvidenceFile, []);
    const healthFile = yield* readState<ReadonlyArray<SourceHealth>>(
      store,
      HEALTH_PATH,
      decodeHealthFile,
      [],
    );
    const markersFile = yield* readState(store, MARKERS_PATH, decodeMarkersFile, EMPTY_MARKERS);
    let eventState: EventState | null = null;
    if (eventsConfig !== null) {
      const events = yield* readState(store, EVENTS_PATH, decodeEventsFile, []);
      const signals = yield* readState(store, SIGNALS_PATH, decodeSignalsFile, []);
      // Read as text only, to be compared with the new text (0026, part A, rule 3).
      const alertsText = yield* readText(store, ALERTS_PATH);
      eventState = { config: eventsConfig, events, signals, alertsText };
    }

    // 3. The date, and the outputs it names.
    const today = localDate(startedAt, config.timeZone);
    if (today === null) return yield* Effect.fail(runFailure('internal'));
    // The check time this run gives a source with a usable answer, or one that said "slow
    // down" (`rate_limited`, docs/decisions/0012): the start of its tick.
    const checked = utcInstantText(tickStart(config, startedAt));
    if (checked === null) return yield* Effect.fail(runFailure('internal'));
    const readmeText = yield* readText(store, README_PATH);
    const digestText = yield* readText(store, digestPath(today));

    // 4. The sources of this run's adapters that are due by their stored check times, each
    // one at a time. Every other source is left as it is.
    const storedMarkers = new Map<string, SourceMarkers>();
    const checkedMillis = new Map<SourceId, number>();
    for (const entry of markersFile.value.sources) {
      storedMarkers.set(entry.source, entry);
      // The decoder admits only instants that exist, so the parse gives a finite number.
      if (entry.checked !== null) checkedMillis.set(entry.source, Date.parse(entry.checked));
    }
    const selected = selectSources(config, startedAt, checkedMillis).filter((source) =>
      adapters.has(source.adapter),
    );
    const incoming: Array<Evidence> = [];
    const outcomes: Array<{ readonly source: SourceId; readonly outcome: RunOutcome }> = [];
    const markerUpdates: Array<readonly [SourceId, NewMarkers]> = [];
    // Each matched entry's signal by evidence id; a later one for an id replaces an earlier one,
    // as the later record does in the merge (docs/decisions/0021, rule 4).
    const entrySignals = new Map<string, EventSignal | null>();
    const readSignal =
      eventState === null ? null : signalReader(read, eventState.config, config, startedAt);
    let failed = 0;
    let items = 0;
    let matched = 0;
    let tooOld = 0;
    let signalsFailed = 0;
    for (const source of selected) {
      const result = yield* processSource(source, {
        fetcher,
        config,
        subject,
        today,
        startedAt,
        stored: storedMarkers.get(source.id),
        readSignal,
      });
      outcomes.push({ source: source.id, outcome: result.outcome });
      if (result.errorClass !== null) {
        failed += 1;
        yield* log({
          event: 'source_failed',
          source: source.id,
          adapter: source.adapter,
          error_class: result.errorClass,
        });
      }
      items += result.items;
      tooOld += result.tooOld;
      signalsFailed += result.signalsFailed;
      matched += result.records.length;
      incoming.push(...result.records);
      for (const [id, signal] of result.signals) entrySignals.set(id, signal);
      if (result.markers !== null) markerUpdates.push([source.id, result.markers]);
    }

    // 5. The new state.
    const merged = mergeEvidence(evidenceFile.value, incoming);
    const health = updateHealth({
      stored: healthFile.value,
      outcomes,
      activeSources: config.sources
        .filter((source) => source.status === 'active')
        .map((source) => source.id),
      today,
    });

    // The events (docs/decisions/0021, rules 5 to 8), after the evidence merge. With events
    // off, the renderers are given none and give what they gave before 0022.
    const outcome =
      eventState === null ? null : stepEvents(eventState, today, merged, entrySignals);
    const eventsInput = outcome === null ? {} : { events: outcome.events };

    // 6. The digest and the dashboard.
    const digest = renderDigest({ today, evidence: merged.evidence, health, ...eventsInput });
    const latestDigest = digest === null ? markersFile.value.latestDigest : today;
    const markers = nextMarkers(markersFile.value, config, markerUpdates, checked, latestDigest);
    const dashboard = renderDashboard({
      today,
      evidence: merged.evidence,
      health,
      latestDigest,
      ...eventsInput,
    });

    // 7. Each file whose text changed: the state files, then the digest, then README.md.
    // Markers go last among the state files: a stored marker makes the next request
    // conditional, so markers saved ahead of a failed evidence, signals or events write would
    // let the source answer "not modified" and its items would never be stored, nor their
    // events made (docs/decisions/0021, rules 10 and 11).
    const writes: Array<FileWrite> = [
      [EVIDENCE_PATH, encodeEvidenceFile(merged.evidence), evidenceFile.text],
      [HEALTH_PATH, encodeHealthFile(health), healthFile.text],
      ...(outcome === null ? [] : outcome.writes),
      [MARKERS_PATH, encodeMarkersFile(markers), markersFile.text],
    ];
    if (digest !== null) writes.push([digestPath(today), digest, digestText]);
    writes.push([README_PATH, dashboard, readmeText]);
    for (const [path, next, previous] of writes) {
      if (next === previous) continue;
      yield* store.write(path, next).pipe(Effect.mapError(() => runFailure('storage')));
    }

    // 8. The summary. The event counts and the alerts count only when events are on
    // (docs/decisions/0021, rule 14, and 0026, part A, rule 6).
    const summary: RunSummary = {
      sources: selected.length,
      failed,
      items,
      matched,
      stored: merged.added.length + merged.changed.length,
      // Only when an entry was dropped, so a run without one is as before (0016, rule 8).
      ...(tooOld > 0 ? { tooOld } : {}),
      ...(outcome === null ? {} : { events: outcome.count, eventsChanged: outcome.changed }),
      ...(outcome !== null && signalsFailed > 0 ? { signalsFailed } : {}),
      ...(outcome === null ? {} : { alerts: outcome.alerts }),
    };
    const finishedAt = yield* Clock.currentTimeMillis;
    yield* log({
      event: 'run_finished',
      sources: summary.sources,
      failed: summary.failed,
      items: summary.items,
      matched: summary.matched,
      stored: summary.stored,
      ...(tooOld > 0 ? { too_old: tooOld } : {}),
      ...(outcome === null ? {} : { events: outcome.count, events_changed: outcome.changed }),
      ...(outcome !== null && signalsFailed > 0 ? { signals_failed: signalsFailed } : {}),
      ...(outcome === null ? {} : { alerts: outcome.alerts }),
      duration_ms: safeDuration(finishedAt - startedAt),
    });
    return summary;
  });

/**
 * One collection run over the sources of `options.adapters`. Fails only with a RunFailure:
 * `config` or `storage` before anything is fetched or written, `storage` when a write fails,
 * and `internal` for a defect outside the processing of a single source, whose message is
 * dropped unread. A Renderer and a Credentials service are used when provided; neither is
 * required.
 */
export const runWith = (
  options: RunOptions,
): Effect.Effect<RunSummary, RunFailure, Fetcher | Store | LogSink> =>
  runWithReader(options, readEventSignal);

/**
 * runWith with the event signal reader given. Only tests call it, to show what a reader that
 * throws costs; the run itself always uses readEventSignal.
 */
export const runWithReader = (
  options: RunOptions,
  read: ReadEventSignal,
): Effect.Effect<RunSummary, RunFailure, Fetcher | Store | LogSink> =>
  Effect.suspend(() =>
    collect(new Set<AdapterType>(options.adapters ?? DEFAULT_ADAPTERS), read),
  ).pipe(Effect.catchDefect(() => Effect.fail(runFailure('internal'))));

/** One collection run over every adapter except `rendered-page`: runWith({ adapters: null }). */
export const run: Effect.Effect<RunSummary, RunFailure, Fetcher | Store | LogSink> = runWith({
  adapters: null,
});
