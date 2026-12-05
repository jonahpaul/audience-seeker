// The collection run and a rendered-page source: docs/decisions/0013, part A, acceptance criteria
// 2 to 4 and the extra criteria of part A (C03, C08, C12, C16, C17, C18). The browser is not here:
// a test renderer answers from a map of address to finished HTML or RenderFailure and records
// every request (tests/support/run-layers.ts). The run looks the Renderer up only when it meets a
// selected rendered-page source; each test provides one through a Layer, or none.
//
// After the render, everything is the page adapter of 0011: a rendered source stores exactly what
// a page source stores for the same HTML. A RenderFailure is the outcome `failed` with its class;
// a finished page without the container is `malformed`. A rendered source has no validators: an
// ok answer stores `checked` with null `etag` and `last_modified`. The fetcher is never called for
// it.
//
// Clock as in run.page.test.ts: DAY_1 is 2026-03-14T20:00:00Z, which is 2026-03-15 06:00 in the
// configured zone Etc/GMT-10; DAY_2 is one day later. The rendered source has a 360-minute cadence,
// so its slots start at 00:00, 06:00, 12:00 and 18:00 UTC. Every name, place and host is invented;
// hosts are under .example.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { describe, expect, it } from '@effect/vitest';
import { Effect, Layer } from 'effect';
import { TestClock } from 'effect/testing';

import type { AdapterType } from '../../src/domain/config.js';
import { run, runWith } from '../../src/pipeline/run.js';
import { Renderer } from '../../src/services/renderer.js';
import { isRecord } from '../support/config-checks.js';
import {
  allowListViolation,
  collectingSink,
  fetched,
  linesOf,
  memoryStore,
  RENDER_ERROR_CLASSES,
  renderFailure,
  testFetcher,
  testRenderer,
  type FetchAnswer,
  type RenderAnswer,
} from '../support/run-layers.js';

interface RunSummaryShape {
  readonly sources: number;
  readonly failed: number;
  readonly items: number;
  readonly matched: number;
  readonly stored: number;
}

type Selection = ReadonlyArray<AdapterType> | null;
type JsonObject = Record<string, unknown>;

const read = (path: string): string =>
  readFileSync(new URL(`../fixtures/${path}`, import.meta.url), 'utf8');

const canonicalText = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

const listOf = (value: unknown): ReadonlyArray<unknown> => (Array.isArray(value) ? value : []);

const textOf = (value: unknown): string => (typeof value === 'string' ? value : '?');

const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

/** 'ev-' and the first 24 hex characters of SHA-256 over the source id, a line feed and the key. */
const evidenceIdOf = (source: string, key: string): string =>
  `ev-${sha256(`${source}\n${key}`).slice(0, 24)}`;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY_1 = Date.UTC(2026, 2, 14, 20, 0, 0, 0);
const DAY_2 = DAY_1 + 86_400_000;
const DAY_1_TICK = '2026-03-14T20:00:00.000Z';
const DAY_2_TICK = '2026-03-15T20:00:00.000Z';

const SOURCES = 'config/sources.json';
const SUBJECT = 'config/subject.json';
const EVIDENCE = 'state/evidence.json';
const HEALTH = 'state/health.json';
const MARKERS = 'state/markers.json';
const DIGEST_2 = 'digest/2026-03-16.md';

const PERMITS_URL = 'https://permits.harborvale.example/list';
const LINKED_URL = 'https://permits.harborvale.example/list/p-2026-0141';
const WAIT_FOR = 'table.list tr.entry';
const PERMITS_BODY = read('rendered/permit-list.html.txt');

const CLUB_URL = 'https://club.varrowick.example/events/';
const CLUB_BODY = read('page/club-events.html.txt');
const NEWS_URL = 'https://ledger.harborvale.example/feed.xml';
const NEWS_BODY = read('run/feeds/news.xml.txt');

const PERMITS_MAPPING = { container: 'table.list', item: 'tr.entry', title: 'td.title', link: 'a' };

/** The rendered source of the note's example, with a 360-minute cadence. */
const RENDERED = {
  id: 'src-permits',
  status: 'active',
  adapter: 'rendered-page',
  url: PERMITS_URL,
  cadence_minutes: 360,
  authority: 'permit',
  role_titles_apply: true,
  page: PERMITS_MAPPING,
  render: { wait_for: WAIT_FOR },
};

/** The same source read by the page adapter of 0011: same id, address, mapping and cadence. */
const PAGED = {
  id: 'src-permits',
  status: 'active',
  adapter: 'page',
  url: PERMITS_URL,
  cadence_minutes: 360,
  authority: 'permit',
  role_titles_apply: true,
  page: PERMITS_MAPPING,
};

const CLUB = {
  id: 'src-club',
  status: 'active',
  adapter: 'page',
  url: CLUB_URL,
  cadence_minutes: 30,
  authority: 'organizer_first_party',
  role_titles_apply: false,
  page: { container: 'main .event-list', item: 'article.event', title: 'h3', link: 'a.more' },
};

const NEWS = {
  id: 'src-news',
  status: 'active',
  adapter: 'feed',
  url: NEWS_URL,
  cadence_minutes: 30,
  authority: 'major_news',
  role_titles_apply: false,
};

const configText = (sources: ReadonlyArray<unknown>): string =>
  canonicalText({ tick_minutes: 30, time_zone: 'Etc/GMT-10', sources });

// ---------------------------------------------------------------------------------------
// Harness.
// ---------------------------------------------------------------------------------------

/**
 * A store with the configuration of `sources` and the fixture subject; a fetcher that would
 * answer every address of these tests, the rendered one included, so that a fetch of the
 * rendered source shows as a request and not as a failure; a renderer that answers the rendered
 * address with the fixture page.
 */
function setup(sources: ReadonlyArray<unknown> = [RENDERED]) {
  const fetcher = testFetcher(
    new Map<string, FetchAnswer>([
      [PERMITS_URL, fetched(PERMITS_BODY)],
      [CLUB_URL, fetched(CLUB_BODY)],
      [NEWS_URL, fetched(NEWS_BODY)],
    ]),
  );
  const renderer = testRenderer(new Map<string, RenderAnswer>([[PERMITS_URL, PERMITS_BODY]]));
  const store = memoryStore([
    [SOURCES, configText(sources)],
    [SUBJECT, read('run/config/subject.json')],
  ]);
  const sink = collectingSink();
  const base = Layer.mergeAll(fetcher.layer, store.layer, sink.layer);
  const rendererLayer = Layer.succeed(Renderer, { render: renderer.render });
  const layer = Layer.mergeAll(base, rendererLayer);
  return { fetcher, renderer, store, sink, base, layer };
}
type Env = ReturnType<typeof setup>;

/** A run at `at` reading `selection` ('run' is the plain `run`), with the test renderer. */
const runAt = (
  env: Env,
  at: number,
  selection: Selection | 'run' = ['rendered-page'],
): Effect.Effect<RunSummaryShape, unknown> =>
  Effect.gen(function* () {
    yield* TestClock.setTime(at);
    const program = selection === 'run' ? run : runWith({ adapters: selection });
    return yield* Effect.provide(program, env.layer);
  });

/** As runAt, with no Renderer provided at all. */
const runWithoutRenderer = (
  env: Env,
  at: number,
  selection: Selection,
): Effect.Effect<RunSummaryShape, unknown> =>
  Effect.gen(function* () {
    yield* TestClock.setTime(at);
    return yield* Effect.provide(runWith({ adapters: selection }), env.base);
  });

const summaryOf = (
  sources: number,
  failed: number,
  items: number,
  matched: number,
  stored: number,
): RunSummaryShape => ({ sources, failed, items, matched, stored });

const fileObject = (env: Env, path: string): JsonObject => {
  const text = env.store.files.get(path);
  if (text === undefined) return {};
  const value: unknown = JSON.parse(text);
  if (!isRecord(value)) throw new Error(`${path} is not a JSON object`);
  return value;
};

/** The stored evidence records of one source, sorted by item key. */
const recordsOf = (env: Env, source: string): ReadonlyArray<JsonObject> => {
  const all = listOf(fileObject(env, EVIDENCE)['evidence']).filter(isRecord);
  const mine = all.filter((record) => record['source'] === source);
  return [...mine].sort((a, b) => textOf(a['item_key']).localeCompare(textOf(b['item_key'])));
};

/** The markers entry of one source, or undefined when it has none. */
const entryOf = (env: Env, source: string): unknown =>
  listOf(fileObject(env, MARKERS)['sources']).find(
    (entry) => isRecord(entry) && entry['source'] === source,
  );

/** The health row of one source, or undefined when it has none. */
const healthRowOf = (env: Env, source: string): unknown =>
  listOf(fileObject(env, HEALTH)['sources']).find(
    (row) => isRecord(row) && row['source'] === source,
  );

const permitsHealth = (since: string, state: string): string =>
  canonicalText({ sources: [{ since, source: 'src-permits', state }], version: 1 });

const markersEntry = (checked: string) => ({
  checked,
  etag: null,
  last_modified: null,
  source: 'src-permits',
});

/** Each source_failed line as 'source adapter error_class'. */
const failuresOf = (lines: ReadonlyArray<string>): ReadonlyArray<string> =>
  linesOf(lines, 'source_failed').map((line) =>
    [line['source'], line['adapter'], line['error_class']].map(textOf).join(' '),
  );

/** Text from the configuration and the page that must never reach a log line. */
const NEEDLES: ReadonlyArray<string> = [
  'harborvale',
  'varrowick',
  '.example',
  'permits.',
  'table.list',
  'tr.entry',
  'td.title',
  'mara quill',
  'quill',
  'quay market',
  'p-2026',
  'gullstone',
  'sha256:',
];

const expectSafeLog = (lines: ReadonlyArray<string>): void => {
  expect(lines.length).toBeGreaterThan(0);
  for (const line of lines) {
    expect(allowListViolation(line), line).toBeNull();
    const lower = line.toLowerCase();
    for (const needle of NEEDLES) expect(lower.includes(needle), `log: ${needle}`).toBe(false);
  }
};

/** The fixture page after a text replacement that must take place. */
const replaced = (body: string, from: string, to: string): string => {
  if (!body.includes(from)) throw new Error('the replacement does not apply to the fixture');
  return body.replace(from, to);
};

const LINKED_RECORD = {
  authority: 'permit',
  first_seen: '2026-03-15',
  id: evidenceIdOf('src-permits', LINKED_URL),
  item_key: LINKED_URL,
  match: 'name',
  published_at: null,
  source: 'src-permits',
  title: 'Quay market stalls',
  url: LINKED_URL,
};

const UNLINKED_RECORD = {
  authority: 'permit',
  first_seen: '2026-03-15',
  match: 'name',
  published_at: null,
  source: 'src-permits',
  title: 'Stage on the green',
  url: PERMITS_URL,
};

// ---------------------------------------------------------------------------------------
// Criterion 2: a finished page is read as the page adapter reads it.
// ---------------------------------------------------------------------------------------

describe('criterion 2: a finished page gives what the page adapter gives for that HTML', () => {
  it.effect('every stored file is byte-identical to a page source run over the same body', () => {
    const rendered = setup([RENDERED]);
    const paged = setup([PAGED]);
    return Effect.gen(function* () {
      const a = yield* runAt(rendered, DAY_1, ['rendered-page']);
      const b = yield* runAt(paged, DAY_1, 'run');
      // Three entries in the table, two mention the subject; the heading row is not an entry.
      expect(b).toEqual(summaryOf(1, 0, 3, 2, 2));
      expect(a).toEqual(b);
      const paths = [...paged.store.files.keys()].filter((path) => path !== SOURCES).sort();
      expect([...rendered.store.files.keys()].filter((path) => path !== SOURCES).sort()).toEqual(
        paths,
      );
      for (const path of paths) {
        expect(rendered.store.files.get(path), path).toBe(paged.store.files.get(path));
      }
      expect(rendered.sink.lines).toEqual(paged.sink.lines);
    });
  });

  it.effect('the same holds on the next day with an edited page that adds an entry', () => {
    const rendered = setup([RENDERED]);
    const paged = setup([PAGED]);
    const row = [
      '<tr class="entry">',
      '<td class="ref">P-2026-0150</td>',
      '<td class="title">Harbour swim</td>',
      '<td>Mara Quill swims across the harbour.</td>',
      '<td><a href="p-2026-0150">Details</a></td>',
      '</tr>',
      '</tbody>',
    ].join('\n');
    const edited = replaced(PERMITS_BODY, '</tbody>', row);
    return Effect.gen(function* () {
      yield* runAt(rendered, DAY_1, ['rendered-page']);
      yield* runAt(paged, DAY_1, 'run');
      rendered.renderer.answers.set(PERMITS_URL, edited);
      paged.fetcher.answers.set(PERMITS_URL, fetched(edited));
      const a = yield* runAt(rendered, DAY_2, ['rendered-page']);
      const b = yield* runAt(paged, DAY_2, 'run');
      expect(b).toEqual(summaryOf(1, 0, 4, 3, 1));
      expect(a).toEqual(b);
      for (const path of [EVIDENCE, HEALTH, MARKERS, DIGEST_2, 'README.md']) {
        expect(rendered.store.files.get(path), path).toBe(paged.store.files.get(path));
      }
      expect(recordsOf(rendered, 'src-permits')).toHaveLength(3);
    });
  });

  it.effect('its records carry the entry link, the title and the permit authority', () => {
    const env = setup();
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      const records = recordsOf(env, 'src-permits');
      expect(records).toHaveLength(2);
      // Sorted by item key: the https link sorts before 'sha256:'.
      expect(records).toMatchObject([LINKED_RECORD, UNLINKED_RECORD]);
      const unlinkedKey = textOf(records[1]?.['item_key']);
      expect(unlinkedKey).toMatch(/^sha256:[0-9a-f]{64}$/);
      expect(records[1]?.['id']).toBe(evidenceIdOf('src-permits', unlinkedKey));
      for (const record of records) {
        expect(textOf(record['content_hash'])).toMatch(/^[0-9a-f]{64}$/);
      }
    });
  });

  it.effect('one render call per run, with the source address and its wait_for', () => {
    const env = setup();
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      expect(env.renderer.requests).toEqual([{ url: PERMITS_URL, waitFor: WAIT_FOR }]);
      yield* runAt(env, DAY_2);
      expect(env.renderer.requests).toEqual([
        { url: PERMITS_URL, waitFor: WAIT_FOR },
        { url: PERMITS_URL, waitFor: WAIT_FOR },
      ]);
    });
  });

  it.effect('the fetcher is never asked for the rendered source', () => {
    const env = setup();
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      yield* runAt(env, DAY_2, null);
      yield* runAt(env, DAY_2 + 6 * HOUR, ['json-api', 'feed', 'page', 'rendered-page']);
      expect(env.fetcher.requests).toEqual([]);
      expect(env.renderer.requests).toHaveLength(2);
    });
  });

  it.effect('a candidate or retired rendered source is never rendered, even when selected', () => {
    const candidate = { ...RENDERED, status: 'candidate' };
    const retired = { ...RENDERED, id: 'src-old-permits', status: 'retired' };
    const env = setup([candidate, retired]);
    return Effect.gen(function* () {
      const summary = yield* runAt(env, DAY_1);
      expect(summary).toEqual(summaryOf(0, 0, 0, 0, 0));
      expect(env.renderer.requests).toEqual([]);
      expect(env.fetcher.requests).toEqual([]);
    });
  });

  it.effect('stores nothing of the entry that does not match, nor of the page', () => {
    const env = setup();
    const absent = [
      'Road closure',
      'lantern parade',
      'Gullstone',
      'P-2026-0142',
      'p-2026-0142',
      'Street and event permits',
      'Applications received',
      'permit desk',
      'Pier Lane',
      'list.js',
      '<tr',
      '<td',
      'class="entry"',
    ];
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      expect(env.store.writes.length).toBeGreaterThan(0);
      const written = [...env.store.files.values()].join('\n');
      for (const text of absent) expect(written.includes(text), text).toBe(false);
    });
  });

  it.effect('an entry with a script, an image, a frame and a form causes no request', () => {
    const flag = 'PLANTEDrenderedflag';
    const relay = 'https://relay.harborvale.example';
    const row = [
      '<tr class="entry">',
      '<td class="title">Mara Quill hosts the quiz night</td>',
      `<td><script>globalThis.${flag} = true; fetch("${relay}/script");</script>`,
      `<img src="${relay}/pixel.png" onerror="globalThis.${flag} = true">`,
      `<iframe src="${relay}/frame"></iframe>`,
      `<form action="${relay}/submit" method="post"><input name="team" value="gulls"></form>`,
      'Teams of four.</td>',
      '</tr>',
      '</tbody>',
    ].join('\n');
    const env = setup();
    env.renderer.answers.set(PERMITS_URL, replaced(PERMITS_BODY, '</tbody>', row));
    return Effect.gen(function* () {
      const summary = yield* runAt(env, DAY_1);
      expect(summary).toEqual(summaryOf(1, 0, 4, 3, 3));
      expect(env.renderer.requests).toEqual([{ url: PERMITS_URL, waitFor: WAIT_FOR }]);
      expect(env.fetcher.requests).toEqual([]);
      expect(Reflect.get(globalThis, flag)).toBeUndefined();
      const written = [...env.store.files.values()].join('\n');
      for (const text of ['relay.harborvale', 'pixel.png', 'gulls', flag]) {
        expect(written.includes(text), text).toBe(false);
      }
    });
  });

  it.effect('the run log is the allow-listed lines only, with no address or selector', () => {
    const env = setup();
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      expect(failuresOf(env.sink.lines)).toEqual([]);
      expectSafeLog(env.sink.lines);
    });
  });
});

// ---------------------------------------------------------------------------------------
// An ok answer: checked with no validators, once per cadence slot (0009).
// ---------------------------------------------------------------------------------------

describe('an ok answer stores checked with null validators (part A, "Reading")', () => {
  it.effect('the markers entry is checked at the tick start, etag and last_modified null', () => {
    const env = setup();
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1 + 17 * MINUTE);
      expect(entryOf(env, 'src-permits')).toEqual(markersEntry(DAY_1_TICK));
      expect(env.store.files.get(HEALTH)).toBe(permitsHealth('2026-03-15', 'ok'));
    });
  });

  it.effect('not rendered again in the same slot; rendered again in the next', () => {
    const env = setup();
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      const files = new Map(env.store.files);
      const writes = env.store.writes.length;
      // 20:00Z to 23:59Z is one 360-minute slot.
      for (const at of [DAY_1 + 30 * MINUTE, DAY_1 + 3 * HOUR, DAY_1 + 4 * HOUR - 1]) {
        const summary = yield* runAt(env, at);
        expect(summary).toEqual(summaryOf(0, 0, 0, 0, 0));
      }
      expect(env.renderer.requests).toHaveLength(1);
      expect(env.store.writes.length).toBe(writes);
      expect(env.store.files).toEqual(files);

      const summary = yield* runAt(env, DAY_1 + 4 * HOUR);
      expect(summary).toEqual(summaryOf(1, 0, 3, 2, 0));
      expect(env.renderer.requests).toHaveLength(2);
      expect(entryOf(env, 'src-permits')).toEqual(markersEntry('2026-03-15T00:00:00.000Z'));
    });
  });

  it.effect('the same page rendered the next day changes no evidence byte', () => {
    const env = setup();
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      const evidence = env.store.files.get(EVIDENCE);
      const summary = yield* runAt(env, DAY_2);
      expect(summary).toEqual(summaryOf(1, 0, 3, 2, 0));
      expect(env.store.files.get(EVIDENCE)).toBe(evidence);
      expect(entryOf(env, 'src-permits')).toEqual(markersEntry(DAY_2_TICK));
    });
  });

  it.effect('a table without entries the next day is a quiet success, not a failure', () => {
    const env = setup();
    const start = PERMITS_BODY.indexOf('<tbody>');
    const end = PERMITS_BODY.indexOf('</tbody>');
    const quiet = replaced(PERMITS_BODY, PERMITS_BODY.slice(start, end), '<tbody>');
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      const evidence = env.store.files.get(EVIDENCE);
      env.renderer.answers.set(PERMITS_URL, quiet);
      const summary = yield* runAt(env, DAY_2);
      expect(summary).toEqual(summaryOf(1, 0, 0, 0, 0));
      expect(env.store.files.get(EVIDENCE)).toBe(evidence);
      expect(env.store.files.get(HEALTH)).toBe(permitsHealth('2026-03-15', 'ok'));
      expect(entryOf(env, 'src-permits')).toEqual(markersEntry(DAY_2_TICK));
      expect(failuresOf(env.sink.lines)).toEqual([]);
    });
  });
});

// ---------------------------------------------------------------------------------------
// Criterion 3: failures reach the log and health; stored evidence is untouched.
// ---------------------------------------------------------------------------------------

describe('criterion 3: a RenderFailure is a failed source (C08, C16)', () => {
  for (const errorClass of RENDER_ERROR_CLASSES) {
    it.effect(`${errorClass}: logged, failing, evidence and markers untouched`, () => {
      const env = setup();
      return Effect.gen(function* () {
        yield* runAt(env, DAY_1);
        const evidenceBefore = env.store.files.get(EVIDENCE);
        expect(evidenceBefore).toBeDefined();
        env.renderer.answers.set(PERMITS_URL, renderFailure(errorClass));
        const linesBefore = env.sink.lines.length;
        const summary = yield* runAt(env, DAY_2);
        expect(summary).toEqual(summaryOf(1, 1, 0, 0, 0));
        expect(env.store.files.get(EVIDENCE)).toBe(evidenceBefore);
        expect(recordsOf(env, 'src-permits')).toHaveLength(2);
        expect(env.store.files.get(HEALTH)).toBe(permitsHealth('2026-03-16', 'failing'));
        expect(entryOf(env, 'src-permits')).toEqual(markersEntry(DAY_1_TICK));
        const digest = env.store.files.get(DIGEST_2) ?? '';
        expect(digest.split('\n')).toContain('- ` src-permits `: failing since 2026-03-16');
        const failures = failuresOf(env.sink.lines.slice(linesBefore));
        expect(failures).toEqual([`src-permits rendered-page ${errorClass}`]);
        const [line] = linesOf(env.sink.lines.slice(linesBefore), 'source_failed');
        const keys = Object.keys(line ?? {}).filter((key) => key !== 'duration_ms');
        expect(keys.sort()).toEqual(['adapter', 'error_class', 'event', 'source']);
        const finished = linesOf(env.sink.lines.slice(linesBefore), 'run_finished');
        expect(finished).toHaveLength(1);
        expect(finished[0]).toMatchObject(summaryOf(1, 1, 0, 0, 0));
        expectSafeLog(env.sink.lines);
        expect(env.fetcher.requests).toEqual([]);
      });
    });

    it.effect(`${errorClass}: checked stays, so the next run in the slot asks again`, () => {
      const env = setup();
      return Effect.gen(function* () {
        yield* runAt(env, DAY_1);
        env.renderer.answers.set(PERMITS_URL, renderFailure(errorClass));
        yield* runAt(env, DAY_2);
        env.renderer.answers.set(PERMITS_URL, PERMITS_BODY);
        const summary = yield* runAt(env, DAY_2 + 30 * MINUTE);
        expect(summary).toEqual(summaryOf(1, 0, 3, 2, 0));
        expect(env.renderer.requests).toHaveLength(3);
        expect(env.store.files.get(HEALTH)).toBe(permitsHealth('2026-03-16', 'ok'));
        expect(entryOf(env, 'src-permits')).toEqual(markersEntry('2026-03-15T20:30:00.000Z'));
      });
    });
  }

  it.effect('a failure on a first run: no record, no markers entry, failing', () => {
    const env = setup();
    env.renderer.answers.set(PERMITS_URL, renderFailure('timeout'));
    return Effect.gen(function* () {
      const summary = yield* runAt(env, DAY_1);
      expect(summary).toEqual(summaryOf(1, 1, 0, 0, 0));
      expect(recordsOf(env, 'src-permits')).toEqual([]);
      expect(entryOf(env, 'src-permits')).toBeUndefined();
      expect(env.store.files.get(HEALTH)).toBe(permitsHealth('2026-03-15', 'failing'));
      expect(failuresOf(env.sink.lines)).toEqual(['src-permits rendered-page timeout']);
      expectSafeLog(env.sink.lines);
    });
  });

  const shell = [
    '<!DOCTYPE html>',
    '<html><head><script src="/static/list.js"></script></head>',
    '<body><main><h1>Street and event permits</h1>',
    '<div id="app"><p>Loading the list of Mara Quill permits</p></div>',
    '</main></body></html>',
  ].join('\n');
  const malformed: ReadonlyArray<readonly [string, string]> = [
    ['the empty shell, without the container', shell],
    ['an empty body', ''],
    ['a JSON body', '[{"ref": "P-2026-0141", "title": "Mara Quill at the quay market"}]'],
    ['a page whose list is no longer a table', PERMITS_BODY.replaceAll('table', 'section')],
  ];
  for (const [name, body] of malformed) {
    it.effect(`${name}: malformed, format_changed, earlier records kept`, () => {
      const env = setup();
      return Effect.gen(function* () {
        yield* runAt(env, DAY_1);
        const evidenceBefore = env.store.files.get(EVIDENCE);
        env.renderer.answers.set(PERMITS_URL, body);
        const linesBefore = env.sink.lines.length;
        const summary = yield* runAt(env, DAY_2);
        expect(summary).toEqual(summaryOf(1, 1, 0, 0, 0));
        expect(env.store.files.get(EVIDENCE)).toBe(evidenceBefore);
        expect(recordsOf(env, 'src-permits')).toHaveLength(2);
        expect(env.store.files.get(HEALTH)).toBe(permitsHealth('2026-03-16', 'format_changed'));
        expect(entryOf(env, 'src-permits')).toEqual(markersEntry(DAY_1_TICK));
        const digest = env.store.files.get(DIGEST_2) ?? '';
        expect(digest.split('\n')).toContain('- ` src-permits `: format changed since 2026-03-16');
        const failures = failuresOf(env.sink.lines.slice(linesBefore));
        expect(failures).toEqual(['src-permits rendered-page malformed']);
        expectSafeLog(env.sink.lines);
      });
    });
  }

  it.effect('a malformed page on a first run stores nothing and shows a format change', () => {
    const env = setup();
    env.renderer.answers.set(PERMITS_URL, shell);
    return Effect.gen(function* () {
      const summary = yield* runAt(env, DAY_1);
      expect(summary).toEqual(summaryOf(1, 1, 0, 0, 0));
      expect(recordsOf(env, 'src-permits')).toEqual([]);
      expect(entryOf(env, 'src-permits')).toBeUndefined();
      expect(env.store.files.get(HEALTH)).toBe(permitsHealth('2026-03-15', 'format_changed'));
      const written = [...env.store.files.values()].join('\n');
      expect(written.includes('Loading the list')).toBe(false);
    });
  });
});

// ---------------------------------------------------------------------------------------
// Part A: the Renderer is optional in the run.
// ---------------------------------------------------------------------------------------

describe('no Renderer provided: that source fails with internal, the others go on', () => {
  it.effect('the rendered source before a page source: internal, and the page is stored', () => {
    const env = setup([RENDERED, CLUB]);
    return Effect.gen(function* () {
      const summary = yield* runWithoutRenderer(env, DAY_1, ['page', 'rendered-page']);
      expect(summary.sources).toBe(2);
      expect(summary.failed).toBe(1);
      expect(summary.stored).toBe(2);
      expect(failuresOf(env.sink.lines)).toEqual(['src-permits rendered-page internal']);
      expect(env.fetcher.requests.map((request) => request.url)).toEqual([CLUB_URL]);
      expect(env.renderer.requests).toEqual([]);
      expect(recordsOf(env, 'src-club')).toHaveLength(2);
      expect(recordsOf(env, 'src-permits')).toEqual([]);
      expect(healthRowOf(env, 'src-club')).toEqual({
        since: '2026-03-15',
        source: 'src-club',
        state: 'ok',
      });
      expect(healthRowOf(env, 'src-permits')).toEqual({
        since: '2026-03-15',
        source: 'src-permits',
        state: 'failing',
      });
      expect(entryOf(env, 'src-permits')).toBeUndefined();
      expectSafeLog(env.sink.lines);
    });
  });

  it.effect('after an earlier ok render: evidence and markers entry kept, failing', () => {
    const env = setup([RENDERED, CLUB]);
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1, ['page', 'rendered-page']);
      const permitsBefore = recordsOf(env, 'src-permits');
      expect(permitsBefore).toHaveLength(2);
      const summary = yield* runWithoutRenderer(env, DAY_2, ['page', 'rendered-page']);
      expect(summary.failed).toBe(1);
      expect(recordsOf(env, 'src-permits')).toEqual(permitsBefore);
      expect(entryOf(env, 'src-permits')).toEqual(markersEntry(DAY_1_TICK));
      expect(healthRowOf(env, 'src-permits')).toEqual({
        since: '2026-03-16',
        source: 'src-permits',
        state: 'failing',
      });
      expect(healthRowOf(env, 'src-club')).toEqual({
        since: '2026-03-15',
        source: 'src-club',
        state: 'ok',
      });
    });
  });

  it.effect('a renderer that dies is that source failing with internal; nothing is printed', () => {
    // As a defect inside one source's fetch is that source failing (docs/decisions/0006).
    const planted = 'PLANTEDrendererdefect at https://permits.harborvale.example/list';
    const env = setup([RENDERED, CLUB]);
    const dying = Layer.succeed(Renderer, { render: () => Effect.die(new Error(planted)) });
    return Effect.gen(function* () {
      yield* TestClock.setTime(DAY_1);
      const program = runWith({ adapters: ['page', 'rendered-page'] });
      const summary = yield* Effect.provide(program, Layer.mergeAll(env.base, dying));
      expect(summary.sources).toBe(2);
      expect(summary.failed).toBe(1);
      expect(failuresOf(env.sink.lines)).toEqual(['src-permits rendered-page internal']);
      expect(recordsOf(env, 'src-club')).toHaveLength(2);
      expectSafeLog(env.sink.lines);
      expect(env.sink.lines.join('\n').includes('PLANTED')).toBe(false);
    });
  });
});

// ---------------------------------------------------------------------------------------
// Criterion 4 with a renderer present: selection decides, not the presence of a Renderer.
// ---------------------------------------------------------------------------------------

describe('criterion 4: selection with a Renderer present', () => {
  /** The three adapters side by side: a feed, a page and the rendered source. */
  const ALL = [NEWS, CLUB, RENDERED];

  it.effect('run and runWith(null) never render, even with a Renderer provided', () => {
    const env = setup(ALL);
    return Effect.gen(function* () {
      const first = yield* runAt(env, DAY_1, 'run');
      const second = yield* runAt(env, DAY_2, null);
      expect(first.sources).toBe(2);
      expect(second.sources).toBe(2);
      expect(env.renderer.requests).toEqual([]);
      expect(env.fetcher.requests.map((request) => request.url)).toEqual([
        NEWS_URL,
        CLUB_URL,
        NEWS_URL,
        CLUB_URL,
      ]);
      expect(entryOf(env, 'src-permits')).toBeUndefined();
      expect(healthRowOf(env, 'src-permits')).toBeUndefined();
      expect(recordsOf(env, 'src-permits')).toEqual([]);
      const named = env.sink.lines.filter((line) => line.includes('src-permits'));
      expect(named).toEqual([]);
    });
  });

  it.effect('a rendered-only run after a default run: one render, no fetch, others kept', () => {
    const env = setup(ALL);
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1, 'run');
      const others = ['src-news', 'src-club'].map((source) => ({
        entry: entryOf(env, source),
        health: healthRowOf(env, source),
        records: recordsOf(env, source),
      }));
      expect(others.every((other) => other.records.length > 0)).toBe(true);
      const fetchesBefore = env.fetcher.requests.length;

      const summary = yield* runAt(env, DAY_2, ['rendered-page']);
      expect(summary).toEqual(summaryOf(1, 0, 3, 2, 2));
      expect(env.fetcher.requests.length).toBe(fetchesBefore);
      expect(env.renderer.requests).toEqual([{ url: PERMITS_URL, waitFor: WAIT_FOR }]);
      ['src-news', 'src-club'].forEach((source, index) => {
        expect(entryOf(env, source), source).toEqual(others[index]?.entry);
        expect(healthRowOf(env, source), source).toEqual(others[index]?.health);
        expect(recordsOf(env, source), source).toEqual(others[index]?.records);
      });
      expect(recordsOf(env, 'src-permits')).toHaveLength(2);
      expect(entryOf(env, 'src-permits')).toEqual(markersEntry(DAY_2_TICK));
    });
  });

  it.effect('a default run after a rendered run leaves the rendered source as it was', () => {
    const env = setup(ALL);
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1, ['rendered-page']);
      const entry = entryOf(env, 'src-permits');
      const health = healthRowOf(env, 'src-permits');
      const records = recordsOf(env, 'src-permits');
      expect(records).toHaveLength(2);
      const linesBefore = env.sink.lines.length;

      // DAY_2 is a later slot: the rendered source would be due if it were selected.
      yield* runAt(env, DAY_2, 'run');
      expect(env.renderer.requests).toHaveLength(1);
      expect(entryOf(env, 'src-permits')).toEqual(entry);
      expect(healthRowOf(env, 'src-permits')).toEqual(health);
      expect(recordsOf(env, 'src-permits')).toEqual(records);
      const named = env.sink.lines.slice(linesBefore).filter((l) => l.includes('src-permits'));
      expect(named).toEqual([]);
    });
  });

  it.effect('a list of several adapters reads each of them', () => {
    const env = setup(ALL);
    return Effect.gen(function* () {
      const summary = yield* runAt(env, DAY_1, ['feed', 'rendered-page']);
      expect(summary.sources).toBe(2);
      expect(env.fetcher.requests.map((request) => request.url)).toEqual([NEWS_URL]);
      expect(env.renderer.requests).toHaveLength(1);
      expect(entryOf(env, 'src-club')).toBeUndefined();
      expect(healthRowOf(env, 'src-club')).toBeUndefined();
      expect(recordsOf(env, 'src-club')).toEqual([]);
      expect(recordsOf(env, 'src-permits')).toHaveLength(2);
    });
  });
});

// ---------------------------------------------------------------------------------------
// Determinism (C13).
// ---------------------------------------------------------------------------------------

describe('determinism (C13)', () => {
  const ALL = [NEWS, CLUB, RENDERED];

  /** A rendered run on DAY_1, a default run and a failing rendered run on DAY_2. */
  const days = (env: Env) =>
    Effect.gen(function* () {
      yield* runAt(env, DAY_1, ['rendered-page']);
      yield* runAt(env, DAY_1 + 7 * MINUTE, 'run');
      env.renderer.answers.set(PERMITS_URL, renderFailure('timeout'));
      yield* runAt(env, DAY_2, ['rendered-page']);
      yield* runAt(env, DAY_2 + 7 * MINUTE, null);
    });

  it.effect('the same inputs and Clock give byte-identical files, writes and lines', () => {
    const first = setup(ALL);
    const second = setup(ALL);
    return Effect.gen(function* () {
      yield* days(first);
      yield* days(second);
      const paths = [...first.store.files.keys()].sort();
      expect([...second.store.files.keys()].sort()).toEqual(paths);
      for (const path of paths) {
        expect(second.store.files.get(path), path).toBe(first.store.files.get(path));
      }
      expect(second.store.writes).toEqual(first.store.writes);
      expect(second.sink.lines).toEqual(first.sink.lines);
      expect(second.renderer.requests).toEqual(first.renderer.requests);
      expect(second.fetcher.requests).toEqual(first.fetcher.requests);
    });
  });

  it.effect('a rendered run over the state it left, in the same slot, writes nothing', () => {
    const env = setup();
    return Effect.gen(function* () {
      yield* runAt(env, DAY_1);
      const files = new Map(env.store.files);
      const writes = env.store.writes.length;
      yield* runAt(env, DAY_1);
      expect(env.store.writes.length).toBe(writes);
      expect(env.store.files).toEqual(files);
      expect(env.renderer.requests).toHaveLength(1);
    });
  });
});
