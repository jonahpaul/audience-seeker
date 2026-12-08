// Harness, fixtures and expected values for the run tests of docs/decisions/0021 (events in a
// run). It reads only public interfaces that are already on main: the run, the feed and page
// parsers, 0017's events file, 0018's reader, 0019's matching, 0020's scoring and the two
// renderers. It does not import the three modules 0021 adds, so the run tests load and fail on
// their assertions until the run reads config/events.json.
//
// Expected events are built with the real functions, in the order the note gives: each matched
// entry is read with readEventSignal and the context of rule 4; the read signals with their
// stored evidence records are sightings (rule 5); applySightings with the run's day (rule 6);
// then rescore with the scored entries of rule 8. Each test also asserts literal facts, so it
// does not only mirror these steps.
//
// The signals file is read here as the unit test of criterion 3 pins it (tests/unit/
// signals-file.test.ts): canonical JSON `{ "signals": [...], "version": 1 }`, each entry with the
// keys attributed, content_hash, id, livestream, notice and wording, sorted by id.
//
// Clock: DAY_1 is 2026-03-14T20:00:00Z, the start of a 30-minute tick; in the configured zone
// Etc/GMT-10 it is 2026-03-15 06:00, so the run's day is 2026-03-15. The fixtures announce an
// occasion on 2026-03-28. Every name, place and host is invented; hosts are under .example.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { expect } from '@effect/vitest';
import { Effect, Layer, Result } from 'effect';
import { TestClock } from 'effect/testing';

import { parseFeed } from '../../src/adapters/feed.js';
import { parsePageItems } from '../../src/adapters/page.js';
import type { AdapterType, SourceAuthority, SourceId } from '../../src/domain/config.js';
import { applySightings, type Sighting } from '../../src/domain/event-match.js';
import { rescore, type ScoredItem } from '../../src/domain/event-score.js';
import {
  readEventSignal,
  type EventSignal,
  type Place,
  type SignalContext,
} from '../../src/domain/event-signal.js';
import { decodeEventsFile, encodeEventsFile, type EventRecord } from '../../src/domain/events.js';
import { decodeHealthFile, type SourceHealth } from '../../src/domain/health.js';
import { decodeEvidenceFile, type Evidence, type FeedItem } from '../../src/domain/records.js';
import { run, runWith } from '../../src/pipeline/run.js';
import { Renderer } from '../../src/services/renderer.js';
import { Store } from '../../src/services/store.js';
import { asSourceId, isRecord } from './config-checks.js';
import { sectionLines } from './dashboard-data.js';
import { dashboardWith, digestWith, EVENT_HEADINGS } from './event-render-checks.js';
import {
  allowListViolation,
  collectingSink,
  fetched,
  testFetcher,
  testRenderer,
  type FetchAnswer,
  type RenderAnswer,
  type StoreFailureShape,
  type WriteRecord,
} from './run-layers.js';

// ---------------------------------------------------------------------------------------
// Files and fixtures.

export type FileEntry = readonly [path: string, text: string];
export type JsonObject = Record<string, unknown>;

export const SOURCES = 'config/sources.json';
export const SUBJECT = 'config/subject.json';
export const EVENTS_CONFIG = 'config/events.json';
export const EVIDENCE = 'state/evidence.json';
export const HEALTH = 'state/health.json';
export const SIGNALS = 'state/signals.json';
export const EVENTS = 'state/events.json';
export const MARKERS = 'state/markers.json';
export const README = 'README.md';
export const digestPath = (day: string): string => `digest/${day}.md`;

export const fixture = (path: string): string =>
  readFileSync(new URL(`../fixtures/${path}`, import.meta.url), 'utf8');

export const canonicalText = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

export const objectOf = (text: string): JsonObject => {
  const value: unknown = JSON.parse(text);
  if (!isRecord(value)) throw new Error('not a JSON object');
  return value;
};

export const listOf = (value: unknown): ReadonlyArray<unknown> =>
  Array.isArray(value) ? value : [];

/** The fixture text after a replacement that must take place. */
export const replaced = (text: string, from: string, to: string): string => {
  if (!text.includes(from)) throw new Error('the replacement does not apply to the fixture');
  return text.replace(from, to);
};

/** The files with `path` given new text, or removed when the text is null. */
export const withFile = (
  files: ReadonlyArray<FileEntry>,
  path: string,
  text: string | null,
): FileEntry[] => {
  const others = files.filter(([name]) => name !== path);
  return text === null ? others : [...others, [path, text]];
};

// ---------------------------------------------------------------------------------------
// Clock.

export const ZONE = 'Etc/GMT-10';
export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 86_400_000;
/** 2026-03-14T20:00:00Z: 2026-03-15 06:00 in the configured zone. */
export const DAY_1 = Date.UTC(2026, 2, 14, 20, 0, 0, 0);
export const DAY_2 = DAY_1 + DAY;
export const DAY_3 = DAY_1 + 2 * DAY;
export const TODAY_1 = '2026-03-15';
export const TODAY_2 = '2026-03-16';
export const TODAY_3 = '2026-03-17';
/** The day of the occasion the fixtures announce. */
export const EVENT_DAY = '2026-03-28';
/** 2026-03-28T20:00:00Z: 2026-03-29 06:00 in the configured zone, the day after the occasion. */
export const AFTER = Date.UTC(2026, 2, 28, 20, 0, 0, 0);
export const TODAY_AFTER = '2026-03-29';

// ---------------------------------------------------------------------------------------
// Sources.

export interface SourceSpec {
  readonly id: string;
  readonly status: string;
  readonly adapter: string;
  readonly url: string;
  readonly cadence_minutes: number;
  readonly authority: SourceAuthority;
  readonly role_titles_apply: boolean;
  readonly [extra: string]: unknown;
}

const feedSource = (id: string, url: string, authority: SourceAuthority): SourceSpec => ({
  id,
  status: 'active',
  adapter: 'feed',
  url,
  cadence_minutes: 30,
  authority,
  role_titles_apply: false,
});

export const HALL_URL = 'https://hall.harborvale.example/events.atom';
export const LEDGER_URL = 'https://ledger.harborvale.example/feed.atom';
export const NOTES_URL = 'https://notes.saltmarsh.example/feed.atom';
export const LISTING_URL = 'https://listings.harborvale.example/pilots.atom';
export const MIRROR_URL = 'https://mirror.saltmarsh.example/pilots.atom';
export const BOATHOUSE_URL = 'https://boathouse.harborvale.example/events/';

export const HALL = feedSource('src-hall', HALL_URL, 'organizer_first_party');
export const LEDGER = feedSource('src-ledger', LEDGER_URL, 'major_news');
export const NOTES = feedSource('src-notes', NOTES_URL, 'secondary');
export const LISTING = feedSource('src-listing', LISTING_URL, 'organizer_first_party');
export const MIRROR = feedSource('src-mirror', MIRROR_URL, 'secondary');

export const BOATHOUSE_MAPPING = {
  container: 'main .event-list',
  item: 'article.event',
  title: 'h3',
  link: 'a.more',
};
export const BOATHOUSE: SourceSpec = {
  id: 'src-boathouse',
  status: 'active',
  adapter: 'rendered-page',
  url: BOATHOUSE_URL,
  cadence_minutes: 360,
  authority: 'organizer_first_party',
  role_titles_apply: false,
  page: BOATHOUSE_MAPPING,
  render: { wait_for: 'main .event-list article.event' },
};

export const MAIN_SOURCES: ReadonlyArray<SourceSpec> = [HALL, LEDGER, NOTES];

export const sourcesText = (sources: ReadonlyArray<SourceSpec>): string =>
  canonicalText({ tick_minutes: 30, time_zone: ZONE, sources });

// ---------------------------------------------------------------------------------------
// Bodies, entries and evidence ids.

export const HALL_BODY = fixture('run-events/feeds/hall.atom.txt');
export const LEDGER_BODY = fixture('run-events/feeds/ledger.atom.txt');
export const NOTES_BODY = fixture('run-events/feeds/notes.atom.txt');
export const PILOTS_BODY = fixture('run-events/feeds/pilots.atom.txt');
export const BOATHOUSE_BODY = fixture('run-events/pages/boathouse-events.html.txt');

/** The hall's announcement, as written in the fixture. */
export const HALL_SENTENCE =
  'Mara Quill will speak at the spring gala on March 28 at 6:30 p.m. at the Lantern Hall in Harborvale.';
/** The same announcement an hour later in the evening. */
export const HALL_BODY_LATER = replaced(HALL_BODY, 'at 6:30 p.m.', 'at 7:30 p.m.');
/** The hall's entry turned into a notice of cancellation; title, key and address unchanged. */
export const HALL_BODY_CANCELLED = replaced(
  HALL_BODY,
  `${HALL_SENTENCE} Tickets on sale now.`,
  'The spring gala on March 28 at the Lantern Hall in Harborvale has been cancelled.',
);
/** The ledger's report rewritten so that it no longer announces anything. */
export const LEDGER_BODY_NO_SIGNAL = replaced(
  LEDGER_BODY,
  'Organizers said Mara Quill will headline the spring gala in Harborvale on March 28.',
  'Mara Quill spoke about the harbour budget at the council.',
);

export const HALL_KEY = 'tag:hall.harborvale.example,2026:spring-gala';
export const HALL_LINK = 'https://hall.harborvale.example/events/spring-gala';
export const LEDGER_KEY = 'tag:ledger.harborvale.example,2026:7001';
export const LEDGER_OTHER_KEY = 'tag:ledger.harborvale.example,2026:7002';
export const NOTES_ORCHARD_KEY = 'tag:notes.saltmarsh.example,2026:n1';
export const NOTES_PARADE_KEY = 'tag:notes.saltmarsh.example,2026:n2';
export const NOTES_DINNER_KEY = 'tag:notes.saltmarsh.example,2026:n3';
export const PILOTS_KEY = 'tag:pilots.harborvale.example,2026:p1';
export const PILOTS_LINK = 'https://pilots.harborvale.example/2026/quill-pilots';
export const BOATHOUSE_LINK = 'https://boathouse.harborvale.example/events/boathouse-reception/';

/** The title the hall and the ledger both give the occasion. */
export const GALA_TITLE = 'Spring gala at the Lantern Hall with Mara Quill';

const sha256Hex = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

/** 'ev-' and the first 24 hex characters of SHA-256 over the source id, a line feed and the key. */
export const evidenceIdOf = (source: string, key: string): string =>
  `ev-${sha256Hex(`${source}\n${key}`).slice(0, 24)}`;

export const feedItems = (body: string): ReadonlyArray<FeedItem> => {
  const result = parseFeed(body);
  if (Result.isFailure(result)) throw new Error('the fixture feed does not parse');
  return result.success;
};

export const pageItems = (body: string): ReadonlyArray<FeedItem> => {
  const result = parsePageItems(body, BOATHOUSE_MAPPING, BOATHOUSE_URL);
  if (Result.isFailure(result)) throw new Error('the fixture page does not parse');
  return result.success;
};

export const itemByKey = (items: ReadonlyArray<FeedItem>, key: string): FeedItem => {
  const found = items.find((item) => item.key === key);
  if (found === undefined) throw new Error(`no fixture item ${key}`);
  return found;
};

// ---------------------------------------------------------------------------------------
// The events configuration.

export interface PlaceSpec {
  readonly city: string;
  readonly aliases: ReadonlyArray<string>;
  readonly venues: ReadonlyArray<string>;
  readonly time_zone: string;
}

export interface EventsConfigSpec {
  readonly window_days: number;
  readonly office_ends: string | null;
  readonly places: ReadonlyArray<PlaceSpec>;
  readonly ticket_hosts: ReadonlyArray<string>;
  readonly video_hosts: ReadonlyArray<string>;
  readonly listing_sources: ReadonlyArray<string>;
}

const readEventsConfig = (): EventsConfigSpec => {
  const value = objectOf(fixture('run-events/config/events.json'));
  const places = listOf(value['places']).filter(isRecord);
  const strings = (key: string): ReadonlyArray<string> =>
    listOf(value[key]).filter((one): one is string => typeof one === 'string');
  const officeEnds = value['office_ends'];
  return {
    window_days: Number(value['window_days']),
    office_ends: typeof officeEnds === 'string' ? officeEnds : null,
    places: places.map((place) => ({
      city: String(place['city']),
      aliases: listOf(place['aliases']).map(String),
      venues: listOf(place['venues']).map(String),
      time_zone: String(place['time_zone']),
    })),
    ticket_hosts: strings('ticket_hosts'),
    video_hosts: strings('video_hosts'),
    listing_sources: strings('listing_sources'),
  };
};

/** The fixture tests/fixtures/run-events/config/events.json. */
export const EVENTS_CONFIG_SPEC: EventsConfigSpec = readEventsConfig();

export const eventsConfigText = (config: EventsConfigSpec): string => canonicalText(config);

const placesOf = (config: EventsConfigSpec): ReadonlyArray<Place> =>
  config.places.map((place) => ({
    city: place.city,
    aliases: [...place.aliases],
    venues: [...place.venues],
    timeZone: place.time_zone,
  }));

const FIRST_PARTY: ReadonlyArray<SourceAuthority> = [
  'official_office',
  'subject_first_party',
  'organizer_first_party',
];

/** Rule 4's context for reading one entry of `source` in a run that starts at `now`. */
export const signalContextFor = (
  source: SourceSpec,
  config: EventsConfigSpec,
  now: number,
): SignalContext => ({
  now,
  timeZone: ZONE,
  windowDays: config.window_days,
  places: placesOf(config),
  firstParty: FIRST_PARTY.includes(source.authority),
  sourceUrl: source.url,
  ticketHosts: [...config.ticket_hosts],
  videoHosts: [...config.video_hosts],
  entriesAreEvents: config.listing_sources.includes(source.id),
});

/** The signal rule 4 reads from an entry, or a test failure when the fixture carries none. */
export const signalOf = (
  item: FeedItem,
  source: SourceSpec,
  config: EventsConfigSpec,
  now: number,
): EventSignal => {
  const signal = readEventSignal(item, signalContextFor(source, config, now));
  if (signal === null) throw new Error(`the fixture entry ${item.key} carries no signal`);
  return signal;
};

// ---------------------------------------------------------------------------------------
// Stored signals, as the file holds them.

export interface StoredSignalShape {
  readonly id: string;
  readonly contentHash: string;
  readonly wording: 'plain' | 'hedged' | 'hypothetical';
  readonly attributed: boolean;
  readonly livestream: boolean;
  readonly notice: 'cancelled' | 'postponed' | null;
}

/** Rule 7 as amended after the review: a read signal is stored with its record's present hash. */
export const storedSignalOf = (record: Evidence, signal: EventSignal): StoredSignalShape => ({
  id: record.id,
  contentHash: record.contentHash,
  wording: signal.wording,
  attributed: signal.attributed,
  livestream: signal.facts.livestreamUrl !== null,
  notice: signal.notice,
});

/** The signals file text, as criterion 3's unit test pins it. */
export const signalsText = (signals: ReadonlyArray<StoredSignalShape>): string => {
  const sorted = [...signals].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const entries = sorted.map((one) => ({
    attributed: one.attributed,
    content_hash: one.contentHash,
    id: one.id,
    livestream: one.livestream,
    notice: one.notice,
    wording: one.wording,
  }));
  return canonicalText({ signals: entries, version: 1 });
};

// ---------------------------------------------------------------------------------------
// Expected events: rules 5, 6 and 8 with the real functions.

export const sightingOf = (
  evidence: Evidence,
  signal: EventSignal,
  changed: boolean,
): Sighting => ({
  evidence,
  facts: signal.facts,
  changed,
});

/** The host of an address, lower case, or null. */
export const hostOf = (url: string | null): string | null => {
  if (url === null || !URL.canParse(url)) return null;
  const host = new URL(url).hostname.toLowerCase();
  return host === '' ? null : host;
};

export const scoredItemOf = (record: Evidence, signal: StoredSignalShape): ScoredItem => ({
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

/** Rule 8 for every event: its scored entries are its evidence that has a stored signal. */
export const rescoreAll = (
  events: ReadonlyArray<EventRecord>,
  evidence: ReadonlyArray<Evidence>,
  signals: ReadonlyArray<StoredSignalShape>,
  today: string,
  officeEnds: string | null,
): ReadonlyArray<EventRecord> => {
  const records = new Map(evidence.map((record) => [record.id, record]));
  const stored = new Map(signals.map((signal) => [signal.id, signal]));
  return events.map((event) => {
    const items: ScoredItem[] = [];
    for (const id of event.evidence) {
      const record = records.get(id);
      const signal = stored.get(id);
      if (record !== undefined && signal !== undefined) items.push(scoredItemOf(record, signal));
    }
    return rescore(event, items, { today, officeEnds });
  });
};

/** Rules 6 and 8 from the stored events and this run's sightings. */
export const expectedEvents = (input: {
  readonly stored: ReadonlyArray<EventRecord>;
  readonly sightings: ReadonlyArray<Sighting>;
  readonly evidence: ReadonlyArray<Evidence>;
  readonly signals: ReadonlyArray<StoredSignalShape>;
  readonly today: string;
  readonly officeEnds?: string | null;
}): ReadonlyArray<EventRecord> => {
  const today = input.today;
  const applied = applySightings({ events: input.stored, sightings: input.sightings, today });
  return rescoreAll(applied, input.evidence, input.signals, today, input.officeEnds ?? null);
};

export const eventsText = (events: ReadonlyArray<EventRecord>): string => {
  const text: unknown = encodeEventsFile(events);
  if (typeof text !== 'string') throw new Error('the events encoder did not return text');
  return text;
};

// ---------------------------------------------------------------------------------------
// A store that records reads as well as writes.

type StoreEffect<A> = Effect.Effect<A, StoreFailureShape>;

/**
 * As memoryStore in run-layers.ts, and every read is recorded, in order, failed ones included.
 * A write to a path in `failWrites` (or a read of a path in `failReads`) fails with a
 * StoreFailure and leaves the map unchanged.
 */
export function recordingStore(initial: Iterable<FileEntry> = []) {
  const files = new Map<string, string>(initial);
  const reads: Array<string> = [];
  const writes: Array<WriteRecord> = [];
  const failedWrites: Array<string> = [];
  const failWrites = new Set<string>();
  const failReads = new Set<string>();
  const failure: StoreFailureShape = { _tag: 'StoreFailure' };
  const readNow = (path: string): StoreEffect<string | null> => {
    reads.push(path);
    if (failReads.has(path)) return Effect.fail(failure);
    return Effect.succeed(files.get(path) ?? null);
  };
  const writeNow = (path: string, text: string): StoreEffect<void> => {
    if (failWrites.has(path)) {
      failedWrites.push(path);
      return Effect.fail(failure);
    }
    files.set(path, text);
    writes.push({ path, text });
    return Effect.void;
  };
  const read = (path: string): StoreEffect<string | null> => Effect.suspend(() => readNow(path));
  const write = (path: string, text: string): StoreEffect<void> =>
    Effect.suspend(() => writeNow(path, text));
  const layer = Layer.succeed(Store, { read, write });
  return { files, reads, writes, failedWrites, failWrites, failReads, layer };
}

// ---------------------------------------------------------------------------------------
// The harness.

export interface RunSummaryShape {
  readonly sources: number;
  readonly failed: number;
  readonly items: number;
  readonly matched: number;
  readonly stored: number;
  readonly tooOld?: number;
  readonly events?: number;
  readonly eventsChanged?: number;
  readonly signalsFailed?: number;
}

export interface RunFailureShape {
  readonly _tag: 'RunFailure';
  readonly errorClass: 'config' | 'storage' | 'internal';
}

export const ETAGS: ReadonlyMap<string, string> = new Map([
  [HALL_URL, '"hall-1"'],
  [LEDGER_URL, '"ledger-1"'],
  [NOTES_URL, '"notes-1"'],
  [LISTING_URL, '"listing-1"'],
  [MIRROR_URL, '"mirror-1"'],
]);

/** The answers of the main fixtures, each with an ETag so that the next request is conditional. */
export const mainAnswers = (): Map<string, FetchAnswer> =>
  new Map<string, FetchAnswer>([
    [HALL_URL, fetched(HALL_BODY, ETAGS.get(HALL_URL) ?? null, null)],
    [LEDGER_URL, fetched(LEDGER_BODY, ETAGS.get(LEDGER_URL) ?? null, null)],
    [NOTES_URL, fetched(NOTES_BODY, ETAGS.get(NOTES_URL) ?? null, null)],
  ]);

/** The private repository before a first run: sources, subject and, unless null, events. */
export const configFiles = (
  sources: ReadonlyArray<SourceSpec> = MAIN_SOURCES,
  events: EventsConfigSpec | null = EVENTS_CONFIG_SPEC,
): FileEntry[] => {
  const files: FileEntry[] = [
    [SOURCES, sourcesText(sources)],
    [SUBJECT, fixture('run/config/subject.json')],
  ];
  if (events !== null) files.push([EVENTS_CONFIG, eventsConfigText(events)]);
  return files;
};

export function setupEvents(
  files: Iterable<FileEntry> = configFiles(),
  answers: Map<string, FetchAnswer> = mainAnswers(),
  renders: Map<string, RenderAnswer> = new Map(),
) {
  const fetcher = testFetcher(answers);
  const renderer = testRenderer(renders);
  const store = recordingStore(files);
  const sink = collectingSink();
  const rendererLayer = Layer.succeed(Renderer, { render: renderer.render });
  const layer = Layer.mergeAll(fetcher.layer, store.layer, sink.layer, rendererLayer);
  return { fetcher, renderer, store, sink, layer };
}
export type EventsEnv = ReturnType<typeof setupEvents>;

export type Selection = ReadonlyArray<AdapterType> | null | 'run';

const programFor = (selection: Selection) =>
  selection === 'run' ? run : runWith({ adapters: selection });

export const runAt = (
  env: EventsEnv,
  at: number,
  selection: Selection = 'run',
): Effect.Effect<RunSummaryShape, RunFailureShape> =>
  Effect.gen(function* () {
    yield* TestClock.setTime(at);
    return yield* Effect.provide(programFor(selection), env.layer);
  });

/** The typed failure of a run that must fail. A run that succeeds fails the test. */
export const failAt = (
  env: EventsEnv,
  at: number,
  selection: Selection = 'run',
): Effect.Effect<RunFailureShape, RunSummaryShape> =>
  Effect.gen(function* () {
    yield* TestClock.setTime(at);
    return yield* Effect.flip(Effect.provide(programFor(selection), env.layer));
  });

// ---------------------------------------------------------------------------------------
// Reading the store.

export const fileOf = (env: EventsEnv, path: string): string => {
  const text = env.store.files.get(path);
  if (text === undefined) throw new Error(`${path} was not written`);
  return text;
};

const successOrThrow = <A, E>(result: Result.Result<A, E>, what: string): A => {
  if (Result.isSuccess(result)) return result.success;
  throw new Error(`${what} does not decode: ${JSON.stringify(result.failure)}`);
};

export const evidenceIn = (env: EventsEnv): ReadonlyArray<Evidence> =>
  successOrThrow(decodeEvidenceFile(JSON.parse(fileOf(env, EVIDENCE))), EVIDENCE);

export const healthIn = (env: EventsEnv): ReadonlyArray<SourceHealth> =>
  successOrThrow(decodeHealthFile(JSON.parse(fileOf(env, HEALTH))), HEALTH);

/** The stored events, or an empty list when the file is absent (rule 3). */
export const eventsIn = (env: EventsEnv): ReadonlyArray<EventRecord> => {
  const text = env.store.files.get(EVENTS);
  if (text === undefined) return [];
  return successOrThrow(decodeEventsFile(JSON.parse(text)), EVENTS);
};

const isWording = (value: unknown): value is StoredSignalShape['wording'] =>
  value === 'plain' || value === 'hedged' || value === 'hypothetical';

const isNotice = (value: unknown): value is StoredSignalShape['notice'] =>
  value === null || value === 'cancelled' || value === 'postponed';

const storedSignalFrom = (value: unknown): StoredSignalShape => {
  if (!isRecord(value)) throw new Error('a stored signal is not an object');
  const { id, wording, attributed, livestream, notice } = value;
  const contentHash = value['content_hash'];
  if (
    typeof id !== 'string' ||
    typeof contentHash !== 'string' ||
    !isWording(wording) ||
    typeof attributed !== 'boolean' ||
    typeof livestream !== 'boolean' ||
    !isNotice(notice)
  ) {
    throw new Error('a stored signal has the wrong shape');
  }
  return { id, contentHash, wording, attributed, livestream, notice };
};

/** The stored signals, or an empty list when the file is absent (rule 3). */
export const signalsIn = (env: EventsEnv): ReadonlyArray<StoredSignalShape> => {
  const text = env.store.files.get(SIGNALS);
  if (text === undefined) return [];
  return listOf(objectOf(text)['signals']).map(storedSignalFrom);
};

export const recordOf = (evidence: ReadonlyArray<Evidence>, id: string): Evidence => {
  const found = evidence.find((record) => record.id === id);
  if (found === undefined) throw new Error(`no evidence record ${id}`);
  return found;
};

export const writtenPaths = (env: EventsEnv, from = 0): ReadonlyArray<string> =>
  env.store.writes.slice(from).map((write) => write.path);

export const asSource = (id: string): SourceId => asSourceId(id);

// ---------------------------------------------------------------------------------------
// The dashboard and the digest.

/** The output with one `## ` section removed, as withoutEventSections removes six. */
export const withoutSection = (markdown: string, heading: string): string =>
  markdown
    .split(/\n(?=## )/)
    .filter((part) => !part.startsWith(`## ${heading}\n`))
    .join('\n');

/** The lines of each event section of a dashboard, keyed by heading. */
export const eventSections = (markdown: string): ReadonlyArray<readonly [string, unknown]> =>
  EVENT_HEADINGS.map((heading) => [heading, sectionLines(markdown, heading)] as const);

/** The event sections the renderer gives for these events and this evidence. */
export const expectedEventSections = (input: {
  readonly today: string;
  readonly evidence: ReadonlyArray<Evidence>;
  readonly health: ReadonlyArray<SourceHealth>;
  readonly events: ReadonlyArray<EventRecord>;
}): ReadonlyArray<readonly [string, unknown]> =>
  eventSections(dashboardWith({ ...input, latestDigest: null }));

/** The digest's Events section the renderer gives for these events. */
export const expectedDigestEvents = (input: {
  readonly today: string;
  readonly evidence: ReadonlyArray<Evidence>;
  readonly health: ReadonlyArray<SourceHealth>;
  readonly events: ReadonlyArray<EventRecord>;
}): ReadonlyArray<string> => {
  const text = digestWith(input);
  if (text === null) throw new Error('the expected digest is empty');
  return sectionLines(text, 'Events');
};

// ---------------------------------------------------------------------------------------
// The log (C16, rule 14).

// 'alerts' since docs/decisions/0026, part A, rule 6.
const EVENT_COUNTS: ReadonlyArray<string> = [
  'events',
  'events_changed',
  'signals_failed',
  'alerts',
];

/**
 * Why a line breaks the allow-list of 0002 as extended by rule 14 and the review (signals_failed),
 * or null. The counts are allowed on run_finished only, as non-negative whole numbers; the rest of
 * the line is checked by the existing allow-list.
 */
export const eventsAllowListViolation = (line: string): string | null => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return 'the line is not JSON';
  }
  if (!isRecord(parsed)) return 'the line is not a JSON object';
  const rest: JsonObject = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (!EVENT_COUNTS.includes(key)) {
      rest[key] = value;
      continue;
    }
    if (parsed['event'] !== 'run_finished') return `${key} on another event than run_finished`;
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
      return `${key} is not a non-negative whole number`;
    }
  }
  if (line.includes('\n') || line.includes('\r')) return 'the line holds a line break';
  return allowListViolation(JSON.stringify(rest));
};

/** Every line keeps to the allow-list, and none holds any of the needles (lower case). */
export const expectSafeEventLog = (
  lines: ReadonlyArray<string>,
  needles: ReadonlyArray<string>,
): void => {
  expect(lines.length).toBeGreaterThan(0);
  for (const line of lines) {
    expect(eventsAllowListViolation(line), line).toBeNull();
    const lower = line.toLowerCase();
    for (const needle of needles) {
      expect(lower.includes(needle.toLowerCase()), `log holds ${needle}`).toBe(false);
    }
  }
};

/** The run_finished lines, parsed. */
export const finishedLines = (lines: ReadonlyArray<string>): ReadonlyArray<JsonObject> =>
  lines.map((line) => objectOf(line)).filter((line) => line['event'] === 'run_finished');
